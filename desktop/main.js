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
 *
 * Local mode: when Kiln's own model (a .gguf in %APPDATA%\Kiln\models) and
 * llama.cpp's server (in %APPDATA%\Kiln\runtime) are installed, the app opens
 * the offline chat in local/ instead, and runs the model on this computer's GPU.
 * Install both with scripts/install-local.ps1. Set KILN_DESKTOP_ONLINE=1 to
 * force the hosted app.
 */

const { app, BrowserWindow, Menu, ipcMain, shell, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const local = require('./local-runtime');
const retrieval = require('./retrieval');
const builder = require('./builder');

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

// --- local mode ---------------------------------------------------------------

const localState = { runtime: null, error: null, modelName: null, window: null, docs: null, lastBuild: null, builds: new Map() };

function projectsDir() {
  return path.join(app.getPath('documents'), 'Kiln Projects');
}

/** Preview a built page with every network request blocked. */
function previewWindow(file) {
  const partition = 'kiln-preview';
  const previewSession = session.fromPartition(partition);
  if (!previewSession.__kilnOffline) {
    previewSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !/^(file|data|blob|devtools):/.test(details.url) });
    });
    previewSession.__kilnOffline = true;
  }
  const window = new BrowserWindow({
    width: 1200,
    height: 860,
    title: 'Kiln preview',
    autoHideMenuBar: true,
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.loadFile(file);
  return window;
}

function localInstall() {
  const { runtimeDir, modelsDir } = local.paths(app.getPath('userData'));
  const docs = path.join(modelsDir, 'kiln-docs.jsonl');
  return {
    server: local.findServer(runtimeDir),
    model: local.findModel(modelsDir),
    docs: fs.existsSync(docs) ? docs : null,
    runtimeDir,
    modelsDir,
  };
}

async function startLocalModel(server, model, docs) {
  localState.modelName = path.basename(model);
  if (docs) {
    try {
      localState.docs = retrieval.loadIndex(docs);
    } catch (error) {
      console.error(`docs index unavailable: ${error.message}`);
    }
  }
  try {
    localState.runtime = await local.start({ server, model });
  } catch (error) {
    localState.error = `The local model could not start: ${error.message}`;
  }
}

function createLocalWindow() {
  const window = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: '#141518',
    title: 'Kiln',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload-local.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The offline window never navigates anywhere; links go to the browser.
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url).catch(() => {});
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  window.loadFile(path.join(__dirname, 'local', 'index.html'));
  localState.window = window;
  return window;
}

/** Only the offline page may use the local model. */
function fromLocalPage(event) {
  const url = event.senderFrame?.url || '';
  return url.startsWith('file:') && url.replace(/\\/g, '/').endsWith('/local/index.html');
}

function validMessages(messages) {
  return (
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= 40 &&
    messages.every(
      (m) => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.length <= 20_000,
    )
  );
}

function withContext(messages, context) {
  if (messages[0]?.role === 'system') {
    return [{ role: 'system', content: `${messages[0].content}\n\n${context}` }, ...messages.slice(1)];
  }
  return [{ role: 'system', content: context }, ...messages];
}

function registerLocalIpc() {
  ipcMain.handle('kiln-local:status', (event) => {
    if (!fromLocalPage(event)) throw new Error('not allowed');
    return {
      ready: Boolean(localState.runtime),
      error: localState.error,
      modelName: localState.modelName,
      docs: localState.docs?.size || 0,
    };
  });
  ipcMain.handle('kiln-local:chat', async (event, id, messages) => {
    if (!fromLocalPage(event)) throw new Error('not allowed');
    if (!localState.runtime) throw new Error(localState.error || 'the model is still starting');
    if (!Number.isInteger(id) || !validMessages(messages)) throw new Error('bad request');
    // Look up the docs for the latest question and give the model the passages.
    const question = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
    const status = (text) => {
      if (!event.sender.isDestroyed()) event.sender.send('kiln-local:token', id, `${text}\n`);
    };

    // Build or edit a page: write → check → repair, then save and preview.
    const editing = localState.lastBuild && builder.isEditRequest(question) && !builder.isBuildRequest(question);
    if (builder.isBuildRequest(question) || editing) {
      const current = editing ? fs.readFileSync(localState.lastBuild.file, 'utf8') : null;
      const result = await builder.buildPage({
        request: question,
        currentHtml: current,
        onStatus: status,
        complete: (msgs) => local.chat(localState.runtime, msgs, { maxTokens: 3500, temperature: 0.4 }),
      });
      if (!result.html) return { text: result.issues[0], sources: [] };
      const saved = builder.savePage(projectsDir(), result.html, { dir: editing ? localState.lastBuild.dir : null });
      const buildId = localState.builds.size + 1;
      localState.lastBuild = saved;
      localState.builds.set(buildId, saved);
      previewWindow(saved.file);
      return {
        text: result.note || 'Done.',
        sources: [],
        build: {
          id: buildId,
          title: builder.titleOf(result.html),
          folder: saved.dir,
          attempts: result.attempts,
          issues: result.issues,
          edited: Boolean(editing),
        },
      };
    }

    const { context, sources } = retrieval.groundingFor(localState.docs, question);
    const grounded = context ? withContext(messages, context) : messages;
    const text = await local.chat(localState.runtime, grounded, {
      onToken: (piece) => {
        if (!event.sender.isDestroyed()) event.sender.send('kiln-local:token', id, piece);
      },
    });
    return { text, sources };
  });
  ipcMain.handle('kiln-local:preview', (event, buildId) => {
    if (!fromLocalPage(event)) throw new Error('not allowed');
    const saved = localState.builds.get(buildId);
    if (saved) previewWindow(saved.file);
  });
  ipcMain.handle('kiln-local:reveal', (event, buildId) => {
    if (!fromLocalPage(event)) throw new Error('not allowed');
    const saved = localState.builds.get(buildId);
    if (saved) shell.showItemInFolder(saved.file);
  });
  ipcMain.handle('kiln-local:open-online', (event) => {
    if (!fromLocalPage(event)) throw new Error('not allowed');
    createWindow();
  });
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
          label: 'Kiln on this computer (offline)',
          click: () => {
            const { server, model, docs } = localInstall();
            if (server && model) {
              if (!localState.runtime && !localState.error) startLocalModel(server, model, docs);
              createLocalWindow();
            } else {
              shell.openExternal('https://github.com/Nochills21/Kiln/blob/main/desktop/README-local.md').catch(() => {});
            }
          },
        },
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
    registerLocalIpc();
    const { server, model, docs } = localInstall();
    if (!SMOKE && server && model && !process.env.KILN_DESKTOP_ONLINE) {
      startLocalModel(server, model, docs);
      createLocalWindow();
    } else {
      createWindow();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    localState.runtime?.stop();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
