const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');
const { spawn, execFile } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const isDev = process.env.NODE_ENV === 'development';
const APP_URL = process.env.MELODY_APP_URL || (isDev ? 'http://localhost:5173' : 'http://localhost:4310');
const PROJECT_DIR = path.resolve(__dirname, '..');
const ICON_PATH = path.resolve(PROJECT_DIR, 'public', 'mac-icon.png');
const LOGO_PATH = path.resolve(PROJECT_DIR, 'public', 'melody-logo.png');
const PRELOAD_PATH = path.resolve(__dirname, 'preload.cjs');
const INPUT_MONITOR_BIN = path.resolve(__dirname, 'native', 'input-monitor');
const SERVER_ENTRY = path.resolve(PROJECT_DIR, 'dist-server', 'server', 'index.js');
const SERVER_LOG = '/tmp/melody-planner-server.log';

const SIZE_DIMENSIONS = {
  small: { width: 190, height: 230 },
  medium: { width: 250, height: 300 },
  large: { width: 320, height: 380 },
};

let serverStartPromise = null;
let managedServerChild = null;
let plannerWin = null;
let companionWin = null;
let tray = null;
let inputMonitorChild = null;
let cursorPollTimer = null;
let activeAppPollTimer = null;
let lastActiveAppKey = '';
let isQuitting = false;

let companionConfig = {
  energy: 'lively',
  size: 'medium',
  soundEnabled: true,
  accessibilityTrusted: false,
};

function getConfigPath() {
  return path.join(app.getPath('userData'), 'companion-config.json');
}

function loadCompanionConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (['calm', 'lively', 'sleepy'].includes(parsed.energy)) {
      companionConfig.energy = parsed.energy;
    }
    if (['small', 'medium', 'large'].includes(parsed.size)) {
      companionConfig.size = parsed.size;
    }
    if (typeof parsed.soundEnabled === 'boolean') {
      companionConfig.soundEnabled = parsed.soundEnabled;
    }
  } catch {
    // Use defaults
  }
}

function saveCompanionConfig() {
  try {
    const { energy, size, soundEnabled } = companionConfig;
    fs.writeFileSync(getConfigPath(), JSON.stringify({ energy, size, soundEnabled }, null, 2));
  } catch {
    // Non-fatal
  }
}

function stopManagedServer() {
  if (!managedServerChild || managedServerChild.killed) {
    managedServerChild = null;
    return;
  }
  const child = managedServerChild;
  managedServerChild = null;
  try {
    child.kill('SIGTERM');
  } catch {
    // already exited
  }
}

function stopInputMonitor() {
  if (!inputMonitorChild || inputMonitorChild.killed) {
    inputMonitorChild = null;
    return;
  }
  const child = inputMonitorChild;
  inputMonitorChild = null;
  try {
    child.kill('SIGTERM');
  } catch {
    // already exited
  }
}

function stopBackgroundPollers() {
  if (cursorPollTimer) {
    clearInterval(cursorPollTimer);
    cursorPollTimer = null;
  }
  if (activeAppPollTimer) {
    clearInterval(activeAppPollTimer);
    activeAppPollTimer = null;
  }
  stopInputMonitor();
}

app.setName('Melody Planner');

function getAppIcon() {
  if (fs.existsSync(ICON_PATH)) {
    const img = nativeImage.createFromPath(ICON_PATH);
    if (!img.isEmpty()) return img;
  }
  if (fs.existsSync(LOGO_PATH)) {
    const img = nativeImage.createFromPath(LOGO_PATH);
    if (!img.isEmpty()) return img;
  }
  return undefined;
}

function getTrayIcon() {
  const sourcePath = fs.existsSync(LOGO_PATH) ? LOGO_PATH : ICON_PATH;
  if (!fs.existsSync(sourcePath)) return nativeImage.createEmpty();
  const img = nativeImage.createFromPath(sourcePath);
  if (img.isEmpty()) return img;
  return img.resize({ width: 18, height: 18, quality: 'best' });
}

function checkHealth(healthUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(healthUrl, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function findNodeBinary() {
  const candidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node', 'node'];
  for (const candidate of candidates) {
    if (candidate === 'node' || fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'node';
}

function renderStatusHtml(title, body, details = '') {
  const escapedDetails = details
    ? `<pre style="margin:14px 0 0;padding:12px;background:#f1f5f9;border-radius:10px;font-size:12px;overflow:auto;max-height:200px;white-space:pre-wrap;">${details
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')}</pre>`
    : '';
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Melody Planner</title></head>
  <body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#d6f0fc;color:#1e293b;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;-webkit-app-region:drag;">
    <div style="max-width:520px;background:#fff;padding:28px 32px;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,0.08);-webkit-app-region:no-drag;">
      <h2 style="margin:0 0 10px;font-size:20px;">${title}</h2>
      <p style="margin:0;line-height:1.5;color:#475569;">${body}</p>
      ${escapedDetails}
    </div>
  </body>
</html>`)}`;
}

function readRecentServerLog() {
  try {
    const text = fs.readFileSync(SERVER_LOG, 'utf8').trim();
    return text.split('\n').slice(-15).join('\n');
  } catch {
    return '';
  }
}

async function ensureLocalServerRunning() {
  if (isDev) return { ok: true };

  let parsed;
  try {
    parsed = new URL(APP_URL);
  } catch {
    return { ok: true };
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (!isLocal) return { ok: true };

  const port = parsed.port || '4310';
  const healthUrl = `http://127.0.0.1:${port}/api/health`;

  if (await checkHealth(healthUrl)) {
    return { ok: true };
  }

  if (serverStartPromise) {
    return serverStartPromise;
  }

  serverStartPromise = (async () => {
    if (!fs.existsSync(SERVER_ENTRY)) {
      return {
        ok: false,
        reason: `Server build not found at ${SERVER_ENTRY}. Run "npm run build" first.`,
      };
    }

    const logFd = fs.openSync(SERVER_LOG, 'w');
    const nodeBin = findNodeBinary();
    const useArchArm64 = process.platform === 'darwin' && process.arch === 'arm64';
    const cmd = useArchArm64 ? '/usr/bin/arch' : nodeBin;
    const args = useArchArm64 ? ['-arm64', nodeBin, SERVER_ENTRY] : [SERVER_ENTRY];

    let exitedEarly = false;
    let exitCode = null;

    const child = spawn(cmd, args, {
      cwd: PROJECT_DIR,
      detached: false,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, PORT: String(port) },
    });
    managedServerChild = child;

    child.on('exit', (code) => {
      exitedEarly = true;
      exitCode = code;
      if (managedServerChild === child) {
        managedServerChild = null;
      }
    });
    child.on('error', () => {
      exitedEarly = true;
      if (managedServerChild === child) {
        managedServerChild = null;
      }
    });
    fs.closeSync(logFd);

    for (let i = 0; i < 240; i += 1) {
      if (await checkHealth(healthUrl)) {
        return { ok: true };
      }
      if (exitedEarly) {
        return {
          ok: false,
          reason: `The local server exited unexpectedly (code ${exitCode ?? 'unknown'}).`,
          details: readRecentServerLog(),
        };
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return {
      ok: false,
      reason: `Timed out waiting for the local server at ${APP_URL}. If macOS asked for folder/Google Drive permission, allow it and reopen Melody Planner.`,
      details: readRecentServerLog(),
    };
  })();

  try {
    return await serverStartPromise;
  } finally {
    serverStartPromise = null;
  }
}

function sendToCompanion(payload) {
  if (!companionWin || companionWin.isDestroyed()) return;
  companionWin.webContents.send('companion:event', payload);
}

function buildCompanionUrl() {
  const url = new URL(APP_URL);
  url.searchParams.set('mode', 'companion');
  return url.toString();
}

function getWorkAreaForCompanion(bounds) {
  if (bounds) {
    const center = {
      x: bounds.x + Math.round(bounds.width / 2),
      y: bounds.y + Math.round(bounds.height / 2),
    };
    return screen.getDisplayNearestPoint(center).workArea;
  }
  return screen.getPrimaryDisplay().workArea;
}

function applyCompanionSize(sizeKey) {
  const dims = SIZE_DIMENSIONS[sizeKey] || SIZE_DIMENSIONS.medium;
  if (!companionWin || companionWin.isDestroyed()) return;
  const oldBounds = companionWin.getBounds();
  const workArea = getWorkAreaForCompanion(oldBounds);
  // Anchor bottom-center so resizing grows upward from her feet
  const centerX = oldBounds.x + oldBounds.width / 2;
  const bottomY = oldBounds.y + oldBounds.height;
  const nextX = Math.max(
    workArea.x,
    Math.min(workArea.x + workArea.width - dims.width, Math.round(centerX - dims.width / 2))
  );
  const nextY = Math.max(
    workArea.y,
    Math.min(workArea.y + workArea.height - dims.height, Math.round(bottomY - dims.height))
  );
  companionWin.setBounds({
    x: nextX,
    y: nextY,
    width: dims.width,
    height: dims.height,
  });
}

function updateCompanionConfig(patch) {
  let sizeChanged = false;
  if (patch.energy && ['calm', 'lively', 'sleepy'].includes(patch.energy)) {
    companionConfig.energy = patch.energy;
  }
  if (patch.size && ['small', 'medium', 'large'].includes(patch.size)) {
    if (companionConfig.size !== patch.size) {
      sizeChanged = true;
    }
    companionConfig.size = patch.size;
  }
  if (typeof patch.soundEnabled === 'boolean') {
    companionConfig.soundEnabled = patch.soundEnabled;
  }
  if (typeof patch.accessibilityTrusted === 'boolean') {
    companionConfig.accessibilityTrusted = patch.accessibilityTrusted;
  }
  saveCompanionConfig();
  if (sizeChanged) {
    applyCompanionSize(companionConfig.size);
  }
  sendToCompanion({ type: 'config', config: { ...companionConfig } });
  refreshTrayMenu();
  return { ...companionConfig };
}

function startInputMonitor(promptForPermission = false) {
  if (process.platform !== 'darwin') return;
  if (!fs.existsSync(INPUT_MONITOR_BIN)) return;

  stopInputMonitor();

  const args = promptForPermission ? ['--prompt'] : [];
  const child = spawn(INPUT_MONITOR_BIN, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  inputMonitorChild = child;

  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.type === 'status') {
          const trusted = Boolean(msg.trusted);
          if (companionConfig.accessibilityTrusted !== trusted) {
            companionConfig.accessibilityTrusted = trusted;
            sendToCompanion({ type: 'config', config: { ...companionConfig } });
            refreshTrayMenu();
          }
        } else if (msg.type === 'click' || msg.type === 'typing') {
          sendToCompanion(msg);
        }
      } catch {
        // Ignore malformed line
      }
    }
  });

  child.on('exit', () => {
    if (inputMonitorChild === child) {
      inputMonitorChild = null;
    }
  });
}

function pollActiveApp() {
  if (process.platform !== 'darwin') return;
  if (!companionWin || companionWin.isDestroyed() || !companionWin.isVisible()) return;

  const script = `
    tell application "System Events"
      set frontApp to first application process whose frontmost is true
      set appName to name of frontApp
      set winTitle to ""
      try
        set winTitle to name of front window of frontApp
      end try
      return appName & "|||" & winTitle
    end tell
  `;

  execFile('osascript', ['-e', script], { timeout: 2000 }, (err, stdout) => {
    if (err || !stdout) return;
    const [appName = '', windowTitle = ''] = stdout.trim().split('|||');
    const cleanApp = appName.trim();
    const cleanTitle = windowTitle.trim();
    if (!cleanApp) return;
    const key = `${cleanApp}|||${cleanTitle}`;
    if (key === lastActiveAppKey) return;
    lastActiveAppKey = key;
    sendToCompanion({
      type: 'active-app',
      appName: cleanApp,
      windowTitle: cleanTitle,
    });
  });
}

function startBackgroundPollers() {
  if (!cursorPollTimer) {
    let lastCursorX = -1;
    let lastCursorY = -1;
    let tickCount = 0;

    cursorPollTimer = setInterval(() => {
      if (!companionWin || companionWin.isDestroyed() || !companionWin.isVisible()) return;
      const pt = screen.getCursorScreenPoint();
      tickCount += 1;
      // Send whenever cursor moved, or every ~500ms as heartbeat
      if (pt.x === lastCursorX && pt.y === lastCursorY && tickCount % 10 !== 0) {
        return;
      }
      lastCursorX = pt.x;
      lastCursorY = pt.y;
      const bounds = companionWin.getBounds();
      const workArea = getWorkAreaForCompanion(bounds);
      sendToCompanion({
        type: 'cursor',
        x: pt.x,
        y: pt.y,
        windowX: bounds.x,
        windowY: bounds.y,
        windowWidth: bounds.width,
        windowHeight: bounds.height,
        workArea,
      });
    }, 50);
  }

  if (!activeAppPollTimer) {
    pollActiveApp();
    activeAppPollTimer = setInterval(pollActiveApp, 2500);
  }

  if (!inputMonitorChild) {
    startInputMonitor(false);
  }
}

function buildActionMenuTemplate(isContextMenu = false) {
  const isVisible = Boolean(companionWin && !companionWin.isDestroyed() && companionWin.isVisible());

  const template = [];

  if (!isContextMenu) {
    template.push(
      {
        label: isVisible ? 'Hide Desktop Melody' : 'Show Desktop Melody',
        click: () => toggleCompanionWindow(),
      },
      {
        label: 'Open Melody Planner',
        click: () => openOrFocusPlannerWindow(),
      },
      { type: 'separator' }
    );
  }

  template.push(
    {
      label: 'Dance ♪',
      enabled: isVisible,
      click: () => sendToCompanion({ type: 'command', action: 'dance' }),
    },
    {
      label: 'Wave Hi!',
      enabled: isVisible,
      click: () => sendToCompanion({ type: 'command', action: 'wave' }),
    },
    {
      label: 'Come to Cursor',
      enabled: isVisible,
      click: () => sendToCompanion({ type: 'command', action: 'come-here' }),
    },
    {
      label: 'Sit & Chill',
      enabled: isVisible,
      click: () => sendToCompanion({ type: 'command', action: 'sit' }),
    },
    { type: 'separator' },
    {
      label: 'Energy',
      submenu: [
        {
          label: 'Lively',
          type: 'radio',
          checked: companionConfig.energy === 'lively',
          click: () => updateCompanionConfig({ energy: 'lively' }),
        },
        {
          label: 'Calm',
          type: 'radio',
          checked: companionConfig.energy === 'calm',
          click: () => updateCompanionConfig({ energy: 'calm' }),
        },
        {
          label: 'Sleepy',
          type: 'radio',
          checked: companionConfig.energy === 'sleepy',
          click: () => updateCompanionConfig({ energy: 'sleepy' }),
        },
      ],
    },
    {
      label: 'Size',
      submenu: [
        {
          label: 'Small',
          type: 'radio',
          checked: companionConfig.size === 'small',
          click: () => updateCompanionConfig({ size: 'small' }),
        },
        {
          label: 'Medium',
          type: 'radio',
          checked: companionConfig.size === 'medium',
          click: () => updateCompanionConfig({ size: 'medium' }),
        },
        {
          label: 'Large',
          type: 'radio',
          checked: companionConfig.size === 'large',
          click: () => updateCompanionConfig({ size: 'large' }),
        },
      ],
    },
    {
      label: 'Sound Effects',
      type: 'checkbox',
      checked: companionConfig.soundEnabled,
      click: (item) => updateCompanionConfig({ soundEnabled: item.checked }),
    }
  );

  if (process.platform === 'darwin') {
    template.push({
      label: companionConfig.accessibilityTrusted
        ? 'Global Click/Typing Reactions (Active)'
        : 'Enable Global Click/Typing Reactions…',
      enabled: !companionConfig.accessibilityTrusted,
      click: () => {
        startInputMonitor(true);
        void shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        );
      },
    });
  }

  if (isContextMenu) {
    template.push(
      { type: 'separator' },
      {
        label: 'Open Melody Planner',
        click: () => openOrFocusPlannerWindow(),
      },
      {
        label: 'Hide Melody',
        click: () => {
          if (companionWin && !companionWin.isDestroyed()) {
            companionWin.hide();
            refreshTrayMenu();
          }
        },
      }
    );
  } else {
    template.push(
      { type: 'separator' },
      {
        label: 'Quit Melody',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      }
    );
  }

  return template;
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(buildActionMenuTemplate(false)));
}

function createTray() {
  if (tray) return;
  tray = new Tray(getTrayIcon());
  tray.setToolTip('Melody Desktop Companion');
  refreshTrayMenu();
}

function createCompanionWindow() {
  if (companionWin && !companionWin.isDestroyed()) {
    companionWin.showInactive();
    refreshTrayMenu();
    return companionWin;
  }

  const dims = SIZE_DIMENSIONS[companionConfig.size] || SIZE_DIMENSIONS.medium;
  const workArea = screen.getPrimaryDisplay().workArea;
  const startX = Math.round(workArea.x + workArea.width - dims.width - 48);
  const startY = Math.round(workArea.y + workArea.height - dims.height);

  const win = new BrowserWindow({
    x: startX,
    y: startY,
    width: dims.width,
    height: dims.height,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  // Follow user across all macOS Spaces, but stay hidden over fullscreen apps/videos
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });

  const allowedOrigin = new URL(APP_URL).origin;
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('closed', () => {
    if (companionWin === win) {
      stopBackgroundPollers();
      companionWin = null;
      refreshTrayMenu();
    }
  });
  win.on('hide', stopBackgroundPollers);
  win.on('show', startBackgroundPollers);

  win.loadURL(buildCompanionUrl());
  companionWin = win;
  startBackgroundPollers();
  refreshTrayMenu();
  return win;
}

function toggleCompanionWindow() {
  if (!companionWin || companionWin.isDestroyed()) {
    createCompanionWindow();
    return true;
  }
  if (companionWin.isVisible()) {
    companionWin.hide();
    refreshTrayMenu();
    return false;
  }
  companionWin.showInactive();
  refreshTrayMenu();
  return true;
}

async function openOrFocusPlannerWindow() {
  if (plannerWin && !plannerWin.isDestroyed()) {
    if (plannerWin.isMinimized()) plannerWin.restore();
    plannerWin.show();
    plannerWin.focus();
    return plannerWin;
  }
  return createPlannerWindow();
}

async function createPlannerWindow() {
  const icon = getAppIcon();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Melody Planner',
    backgroundColor: '#d6f0fc',
    icon,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  plannerWin = win;

  const allowedOrigin = new URL(APP_URL).origin;
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('closed', () => {
    if (plannerWin === win) {
      plannerWin = null;
    }
  });

  if (process.platform === 'darwin' && icon && app.dock) {
    app.dock.setIcon(icon);
  }

  let alreadyUp = isDev;
  if (!isDev) {
    try {
      const parsed = new URL(APP_URL);
      const port = parsed.port || '4310';
      alreadyUp = await checkHealth(`http://127.0.0.1:${port}/api/health`, 500);
    } catch {
      alreadyUp = true;
    }
  }

  if (alreadyUp) {
    win.loadURL(APP_URL);
    createCompanionWindow();
    return win;
  }

  win.loadURL(
    renderStatusHtml(
      'Starting Melody Planner…',
      'Starting the local server in the background. If macOS prompts for folder or Google Drive access, click Allow.'
    )
  );

  const result = await ensureLocalServerRunning();
  if (win.isDestroyed()) return win;

  if (result.ok) {
    win.loadURL(APP_URL);
    createCompanionWindow();
  } else {
    win.loadURL(
      renderStatusHtml(
        'Melody Planner server could not start',
        `${result.reason} Check <code>${SERVER_LOG}</code> for details.`,
        result.details || ''
      )
    );
  }
  return win;
}

function registerIpcHandlers() {
  ipcMain.on('companion:set-position', (_event, { x, y }) => {
    if (!companionWin || companionWin.isDestroyed()) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    companionWin.setPosition(Math.round(x), Math.round(y), false);
  });

  ipcMain.on('companion:set-ignore-mouse', (_event, ignore) => {
    if (!companionWin || companionWin.isDestroyed()) return;
    companionWin.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
  });

  ipcMain.handle('companion:get-screen-state', () => {
    const cursor = screen.getCursorScreenPoint();
    const bounds =
      companionWin && !companionWin.isDestroyed()
        ? companionWin.getBounds()
        : null;
    const workArea = getWorkAreaForCompanion(bounds);
    return {
      windowX: bounds?.x ?? workArea.x,
      windowY: bounds?.y ?? workArea.y,
      windowWidth: bounds?.width ?? SIZE_DIMENSIONS.medium.width,
      windowHeight: bounds?.height ?? SIZE_DIMENSIONS.medium.height,
      workArea,
      cursor,
    };
  });

  ipcMain.handle('companion:get-config', () => ({ ...companionConfig }));

  ipcMain.handle('companion:update-config', (_event, patch) => {
    return updateCompanionConfig(patch || {});
  });

  ipcMain.on('companion:show-context-menu', () => {
    if (!companionWin || companionWin.isDestroyed()) return;
    const menu = Menu.buildFromTemplate(buildActionMenuTemplate(true));
    menu.popup({ window: companionWin });
  });

  ipcMain.on('planner:open', () => {
    void openOrFocusPlannerWindow();
  });

  ipcMain.handle('companion:toggle', () => toggleCompanionWindow());

  ipcMain.handle('companion:is-visible', () =>
    Boolean(companionWin && !companionWin.isDestroyed() && companionWin.isVisible())
  );

  ipcMain.on('companion:request-accessibility', () => {
    startInputMonitor(true);
    void shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    );
  });

  ipcMain.on('companion:planner-event', (_event, payload) => {
    if (!payload || !payload.kind) return;
    sendToCompanion({
      type: 'planner-event',
      kind: payload.kind,
      label: payload.label || null,
    });
  });
}

app.whenReady().then(() => {
  loadCompanionConfig();
  registerIpcHandlers();
  createTray();

  const icon = getAppIcon();
  if (process.platform === 'darwin' && icon && app.dock) {
    app.dock.setIcon(icon);
  }
  void createPlannerWindow();

  app.on('activate', () => {
    void openOrFocusPlannerWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  stopBackgroundPollers();
  stopManagedServer();
});

app.on('will-quit', () => {
  stopBackgroundPollers();
  stopManagedServer();
});

process.on('exit', () => {
  stopBackgroundPollers();
  stopManagedServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
