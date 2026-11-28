const { app, BrowserWindow, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const isDev = process.env.NODE_ENV === 'development';
const APP_URL = process.env.MELODY_APP_URL || (isDev ? 'http://localhost:5173' : 'http://localhost:4310');
const PROJECT_DIR = path.resolve(__dirname, '..');
const ICON_PATH = path.resolve(PROJECT_DIR, 'public', 'mac-icon.png');
const SERVER_ENTRY = path.resolve(PROJECT_DIR, 'dist-server', 'server', 'index.js');
const SERVER_LOG = '/tmp/melody-planner-server.log';

let serverStartPromise = null;
let managedServerChild = null;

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

app.setName('Melody Planner');

function getAppIcon() {
  if (fs.existsSync(ICON_PATH)) {
    const img = nativeImage.createFromPath(ICON_PATH);
    if (!img.isEmpty()) return img;
  }
  const fallback = path.resolve(PROJECT_DIR, 'public', 'melody-logo.png');
  if (fs.existsSync(fallback)) {
    const img = nativeImage.createFromPath(fallback);
    if (!img.isEmpty()) return img;
  }
  return undefined;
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

    // Wait up to 60s so macOS Files & Folders / Google Drive permission prompts can be accepted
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

async function createWindow() {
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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  // Prevent navigation or popups to untrusted external URLs inside Electron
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

  if (process.platform === 'darwin' && icon && app.dock) {
    app.dock.setIcon(icon);
  }

  // If the server is already up, load immediately; otherwise show a starting screen while booting it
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
    return;
  }

  win.loadURL(
    renderStatusHtml(
      'Starting Melody Planner…',
      'Starting the local server in the background. If macOS prompts for folder or Google Drive access, click Allow.'
    )
  );

  const result = await ensureLocalServerRunning();
  if (win.isDestroyed()) return;

  if (result.ok) {
    win.loadURL(APP_URL);
  } else {
    win.loadURL(
      renderStatusHtml(
        'Melody Planner server could not start',
        `${result.reason} Check <code>${SERVER_LOG}</code> for details.`,
        result.details || ''
      )
    );
  }
}

app.whenReady().then(() => {
  const icon = getAppIcon();
  if (process.platform === 'darwin' && icon && app.dock) {
    app.dock.setIcon(icon);
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  stopManagedServer();
});

app.on('will-quit', () => {
  stopManagedServer();
});

process.on('exit', () => {
  stopManagedServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
