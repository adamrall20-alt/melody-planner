export type CompanionEnergy = 'calm' | 'lively' | 'sleepy';
export type CompanionSize = 'small' | 'medium' | 'large';

export interface CompanionConfig {
  energy: CompanionEnergy;
  size: CompanionSize;
  soundEnabled: boolean;
  accessibilityTrusted: boolean;
}

export interface CompanionScreenState {
  windowX: number;
  windowY: number;
  windowWidth: number;
  windowHeight: number;
  workArea: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  cursor: {
    x: number;
    y: number;
  };
}

export type CompanionGlobalEvent =
  | {
      type: 'cursor';
      x: number;
      y: number;
      windowX: number;
      windowY: number;
      windowWidth: number;
      windowHeight: number;
      workArea: { x: number; y: number; width: number; height: number };
    }
  | {
      type: 'click';
      x: number;
      y: number;
      button: 'left' | 'right' | 'other';
    }
  | {
      type: 'typing';
      rate: number;
    }
  | {
      type: 'active-app';
      appName: string;
      windowTitle: string;
    }
  | {
      type: 'planner-event';
      kind: 'celebrate' | 'focus' | 'relax' | 'idle';
      label?: string | null;
    }
  | {
      type: 'command';
      action: 'dance' | 'nap' | 'sit' | 'wave' | 'come-here' | 'wake';
    }
  | {
      type: 'config';
      config: CompanionConfig;
    };

export interface MelodyDesktopBridge {
  isElectron: boolean;
  setWindowPosition: (x: number, y: number) => void;
  setIgnoreMouseEvents: (ignore: boolean) => void;
  getScreenState: () => Promise<CompanionScreenState>;
  getCompanionConfig: () => Promise<CompanionConfig>;
  updateCompanionConfig: (patch: Partial<CompanionConfig>) => Promise<CompanionConfig>;
  showContextMenu: () => void;
  openPlanner: () => void;
  toggleCompanion: () => Promise<boolean>;
  isCompanionVisible: () => Promise<boolean>;
  requestAccessibilityPrompt: () => void;
  notifyPlannerEvent: (kind: 'celebrate' | 'focus' | 'relax' | 'idle', label?: string) => void;
  onGlobalEvent: (callback: (event: CompanionGlobalEvent) => void) => () => void;
}

declare global {
  interface Window {
    melodyDesktop?: MelodyDesktopBridge;
  }
}
