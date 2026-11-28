'use strict';

/**
 * Kiln desktop.
 *
 * The app is the deployed Kiln in its own window: same origin, same session,
 * same service worker, so a chat, a build or a published site behaves exactly as
 * it does on the web. There is no second copy of the model or of the data, and
 * nothing is injected into the page — the window is a browser window that
 * happens to be an app.
 *
 * Two details matter more than they look:
 *
 *   1. The user agent loses the `Electron/…` and app tokens. Google refuses
 *      OAuth from a client it can identify as an embedded browser, and Google is
 *      Kiln's only sign-in.
 *   2. Only links that leave Kiln's origin are handed to the system browser. The
 *      OAuth round trip is a top-level navigation through Google and back, so it
 *      has to stay in this window.
 */

const { app, BrowserWindow, Menu, shell, session } = require('electron');
const path = require('node:path');

const APP_URL = process.env.KILN_DESKTOP_URL || 'https://kiln.zaidthaersaadeh.workers.dev/app';
const ORIGIN = new URL(APP_URL).origin;
const SMOKE = process.argv.includes('--smoke-test');

/** Chrome's own token, without Electron's, so Google treats this as Chrome. */
function browserUserAgent() {
  const chrome = process.versions.chrome || '131.0.0.0';
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#141518',
    title: 'Kiln',
    show: !SMOKE,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Anything that is not Kiln opens in the user's browser, not in the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN)) return { action: 'allow' };
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      // Trusted: Kiln itself, and the Google consent screens it redirects to.
      const trusted =
        target.origin === ORIGIN ||
        target.hostname === 'accounts.google.com' ||
        target.hostname.endsWith('.google.com');
      if (trusted) return;
    } catch {
      // A malformed URL is not navigable.
    }
    event.preventDefault();
    shell.openExternal(url).catch(() => {});
  });

  window.webContents.on('did-fail-load', (_event, code, description, url) => {
    if (SMOKE) {
      console.error(JSON.stringify({ ok: false, code, description, url }));
      app.exit(1);
    }
  });

  window.loadURL(APP_URL).catch((error) => {
    if (SMOKE) {
      console.error(JSON.stringify({ ok: false, error: String(error) }));
      app.exit(1);
    }
  });

  if (SMOKE) {
    window.webContents.once('did-finish-load', async () => {
      const report = {
        ok: true,
        url: window.webContents.getURL(),
        title: window.webContents.getTitle(),
        userAgent: window.webContents.getUserAgent(),
      };
      console.log(JSON.stringify(report));
      app.exit(report.url.startsWith(ORIGIN) ? 0 : 1);
    });
    setTimeout(() => {
      console.error(JSON.stringify({ ok: false, error: 'smoke test timed out' }));
      app.exit(1);
    }, 45_000).unref?.();
  }

  return window;
}

function menu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open Kiln in the browser',
          click: () => shell.openExternal(ORIGIN).catch(() => {}),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  // A second launch focuses the window that already exists.
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.setAppUserModelId('dev.zaidthaersaadeh.kiln.desktop');

  app.whenReady().then(() => {
    session.defaultSession.setUserAgent(browserUserAgent());
    menu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
