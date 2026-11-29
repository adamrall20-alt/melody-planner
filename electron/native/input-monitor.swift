import Foundation
import CoreGraphics
import ApplicationServices

// Privacy-first global activity monitor for Melody Desktop Companion.
// Emits ONLY anonymized click coordinates and typing-speed bursts (never key characters or keycodes).
// Output: newline-delimited JSON on stdout.

setbuf(stdout, nil)

func emit(_ json: String) {
  print(json)
  fflush(stdout)
}

let args = Set(CommandLine.arguments)
let shouldPrompt = args.contains("--prompt")

let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: shouldPrompt] as CFDictionary
let trusted = AXIsProcessTrustedWithOptions(options)
emit("{\"type\":\"status\",\"trusted\":\(trusted ? "true" : "false")}")

if !trusted {
  exit(0)
}

var keyTimestamps: [TimeInterval] = []
var lastTypingEmit: TimeInterval = 0
var lastClickEmit: TimeInterval = 0

let eventMask: CGEventMask =
  (1 << CGEventType.leftMouseDown.rawValue) |
  (1 << CGEventType.rightMouseDown.rawValue) |
  (1 << CGEventType.otherMouseDown.rawValue) |
  (1 << CGEventType.keyDown.rawValue)

let callback: CGEventTapCallBack = { _, type, event, _ in
  let now = Date().timeIntervalSince1970

  switch type {
  case .leftMouseDown, .rightMouseDown, .otherMouseDown:
    if now - lastClickEmit >= 0.08 {
      lastClickEmit = now
      let loc = event.location
      let button: String
      switch type {
      case .leftMouseDown: button = "left"
      case .rightMouseDown: button = "right"
      default: button = "other"
      }
      emit("{\"type\":\"click\",\"x\":\(Int(loc.x)),\"y\":\(Int(loc.y)),\"button\":\"\(button)\"}")
    }

  case .keyDown:
    // Record timestamp only; never inspect keycode or characters
    keyTimestamps.append(now)
    let cutoff = now - 2.0
    keyTimestamps.removeAll { $0 < cutoff }
    if keyTimestamps.count >= 6 && (now - lastTypingEmit) >= 1.4 {
      lastTypingEmit = now
      let rate = Double(keyTimestamps.count) / 2.0
      emit(String(format: "{\"type\":\"typing\",\"rate\":%.1f}", rate))
    }

  case .tapDisabledByTimeout, .tapDisabledByUserInput:
    // Re-enable handled by exiting so parent can restart cleanly if needed
    break

  default:
    break
  }

  return Unmanaged.passUnretained(event)
}

guard let eventTap = CGEvent.tapCreate(
  tap: .cgSessionEventTap,
  place: .headInsertEventTap,
  options: .listenOnly,
  eventsOfInterest: eventMask,
  callback: callback,
  userInfo: nil
) else {
  emit("{\"type\":\"status\",\"trusted\":false,\"error\":\"tap_create_failed\"}")
  exit(0)
}

let runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, eventTap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), runLoopSource, .commonModes)
CGEvent.tapEnable(tap: eventTap, enable: true)
CFRunLoopRun()
