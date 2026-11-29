const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('melodyDesktop', {
  isElectron: true,

  // Companion window positioning & hit-testing
  setWindowPosition: (x, y) => {
    ipcRenderer.send('companion:set-position', { x: Math.round(x), y: Math.round(y) });
  },
  setIgnoreMouseEvents: (ignore) => {
    ipcRenderer.send('companion:set-ignore-mouse', Boolean(ignore));
  },
  getScreenState: () => ipcRenderer.invoke('companion:get-screen-state'),
  getCompanionConfig: () => ipcRenderer.invoke('companion:get-config'),
  updateCompanionConfig: (patch) => ipcRenderer.invoke('companion:update-config', patch),

  // Context menu & planner controls
  showContextMenu: () => {
    ipcRenderer.send('companion:show-context-menu');
  },
  openPlanner: () => {
    ipcRenderer.send('planner:open');
  },
  toggleCompanion: () => ipcRenderer.invoke('companion:toggle'),
  isCompanionVisible: () => ipcRenderer.invoke('companion:is-visible'),
  requestAccessibilityPrompt: () => {
    ipcRenderer.send('companion:request-accessibility');
  },

  // Forward planner events (task complete, timer start, etc.) to desktop Melody
  notifyPlannerEvent: (kind, label) => {
    ipcRenderer.send('companion:planner-event', { kind, label: label || null });
  },

  // Subscribe to global desktop events from main process
  onGlobalEvent: (callback) => {
    const handler = (_event, payload) => {
      callback(payload);
    };
    ipcRenderer.on('companion:event', handler);
    return () => {
      ipcRenderer.removeListener('companion:event', handler);
    };
  },
});
