'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Menu,
  powerMonitor,
  session,
  protocol,
  safeStorage,
  screen,
  net,
  utilityProcess,
  clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { pathToFileURL, fileURLToPath } = require('url');
const { createSettingsStore } = require('./main/settings');
const { WorkspaceManager, VaultWorkspace, createProject } = require('./main/workspace');
const metaStorage = require('./main/meta-storage');
const { runExport, renderMarkdown, preflightExport } = require('./main/export');
const backupService = require('./main/backup');
const recovery = require('./main/recovery');
const { createRecoveryController } = require('./main/recovery-controller');
const { createWindowsHelloVerifier } = require('./main/windows-hello');
const { UtilityKeyBroker, setKeyBroker } = require('./main/key-broker');
const thesaurus = require('./main/thesaurus');
const { makeManager: makeDictionaryManager } = require('./main/dictionaries');
const { runTextJob } = require('./main/text-service');
const importer = require('./main/importer');
const fileAssociations = require('./main/file-associations');
const desktopShortcut = require('./main/desktop-shortcut');
const updater = require('./main/updater');
const docxImport = require('./main/docx');
const { AccessWatcher } = require('./main/access-watch');
const { safeJoin, formatTimestamp, safeFileStem } = require('./main/util');
const i18n = require('./shared/i18n');
const shortcutApi = require('./shared/shortcut');

const tr = (value) => i18n.t(value);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'inkasset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.setName('MoCoWord');
if (process.platform === 'win32') app.setAppUserModelId('studio.como.app');

// 允许用环境变量隔离默认“文档”目录（UI 测试与便携运行），避免自动新建的文档写入真实用户资料。
const documentsDirOverride = String(process.env.MOCO_DOCUMENTS_DIR || '').trim();
if (documentsDirOverride) {
  try {
    const dir = path.resolve(documentsDirOverride);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath('documents', dir);
  } catch (err) {
    console.error('[documents-dir]', err && err.message);
  }
}


function migrateLegacyProfile() {
  try {
    if (process.argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))) return;
    const appData = app.getPath('appData');
    const newDir = path.join(appData, 'MoCoWord');
    const legacyDirs = ['墨刻', '墨境'].map((name) => path.join(appData, name));
    if (!legacyDirs.some((dir) => fs.existsSync(dir))) return;
    fs.mkdirSync(newDir, { recursive: true });
    for (const oldDir of legacyDirs) {
      if (!fs.existsSync(oldDir)) continue;
      for (const name of ['settings.json', 'recents.json']) {
        const from = path.join(oldDir, name);
        const to = path.join(newDir, name);
        if (fs.existsSync(from) && !fs.existsSync(to)) fs.copyFileSync(from, to);
      }
      for (const folder of ['dictionaries', 'recovery-state']) {
        const oldFolder = path.join(oldDir, folder);
        const newFolder = path.join(newDir, folder);
        if (!fs.existsSync(oldFolder)) continue;
        if (!fs.existsSync(newFolder)) {
          fs.cpSync(oldFolder, newFolder, { recursive: true });
        } else {
          for (const entry of fs.readdirSync(oldFolder)) {
            const to = path.join(newFolder, entry);
            if (!fs.existsSync(to)) fs.cpSync(path.join(oldFolder, entry), to, { recursive: true });
          }
        }
      }
    }
  } catch (err) {
    console.error('[migrate-profile]', err && err.message);
  }
}
migrateLegacyProfile();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const isDev = process.argv.includes('--dev');
let rendererReady = false;
let pendingLaunchFiles = fileArgsFromArgv(process.argv);


function fileArgsFromArgv(argv = process.argv) {
  const out = [];
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-') || arg === '.') continue;
    try {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) out.push(resolved);
    } catch (_) {
      
    }
  }
  return out;
}

const WINDOW_THEME_COLORS = {
  ink: { bg: '#0f1217', symbol: '#a9aeb6' },
  paper: { bg: '#e8e1d3', symbol: '#6c6256' },
  teal: { bg: '#0b1516', symbol: '#9bb0ab' },
};
const windowTheme = (theme) => WINDOW_THEME_COLORS[theme] || WINDOW_THEME_COLORS.ink;


function initialWindowBounds() {
  const fallback = { width: 1440, height: 920, minWidth: 820, minHeight: 560 };
  try {
    const { workAreaSize } = screen.getPrimaryDisplay();
    if (!workAreaSize || !workAreaSize.width || !workAreaSize.height) return fallback;
    const width = Math.max(320, Math.min(1440, workAreaSize.width - 40));
    const height = Math.max(240, Math.min(920, workAreaSize.height - 40));
    return {
      width,
      height,
      minWidth: Math.min(820, width),
      minHeight: Math.min(560, height),
    };
  } catch (_) {
    return fallback;
  }
}
let win = null;
let settingsStore = null;
let manager = null;
let recoveryController = null;
let keyBroker = null;
let keyBrokerReady = false;
let helloVerifier = null;
let lastRendererActivity = Date.now();
let autoLockTimer = null;
let dictionaryManager = null;
let forceClose = false;
let closeTimer = null;
let namerShowHelp = false;
let thesaurusShortcut = shortcutApi.DEFAULT_SHORTCUT;
let shortcutRecording = false;
let updateState = { info: null, stagingDir: '', version: '', busy: false };
let pendingUpdateNotice = null;


try {
  app.enableSandbox();
} catch (_) {
  
}

if (app.isPackaged) {
  for (const sw of ['inspect', 'inspect-brk', 'remote-debugging-port', 'remote-debugging-pipe']) {
    try {
      app.commandLine.removeSwitch(sw);
    } catch (_) {
      
    }
  }
}

// 兜底只用于极端情况下避免窗口永远不可见；首帧由 ready-to-show 或渲染层绘制完成信号触发，
// 不再在页面尚未绘制时提前 show，避免露出空白/默认底色窗口。
const MAIN_REVEAL_FALLBACK_MS = 15000;
let mainRevealed = false;
let revealFallbackTimer = null;
let revealPalette = null;


function logStartup(event, detail = '') {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'startup.log');
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.writeFileSync(file, '');
    } catch (_) {
      
    }
    const suffix = detail
      ? ` ${String(detail).replace(/[\r\n]+/g, ' ').slice(0, 300)}`
      : '';
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${event}${suffix}\n`);
  } catch (_) {
    
  }
}

function applySavedZoom() {
  if (!win || win.isDestroyed() || !settingsStore) return;
  settingsStore
    .load()
    .then((settings) => {
      if (win && !win.isDestroyed()) win.webContents.setZoomFactor(settings.ui?.zoom || 1);
    })
    .catch(() => {});
}

function applyWindowThemeChrome(palette) {
  if (!win || win.isDestroyed() || !palette) return;
  try {
    win.setBackgroundColor(palette.bg);
    if (process.platform === 'win32') {
      win.setTitleBarOverlay({ color: palette.bg, symbolColor: palette.symbol, height: 46 });
    }
  } catch (_) {
    
  }
}

function revealMainWindow(source = 'manual') {
  if (mainRevealed) {
    focusMainWindow(source);
    return;
  }
  if (!win || win.isDestroyed()) return;
  mainRevealed = true;
  if (revealFallbackTimer) {
    clearTimeout(revealFallbackTimer);
    revealFallbackTimer = null;
  }
  try {
    applyWindowThemeChrome(revealPalette);
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  } catch (err) {
    logStartup('window-show-error', err && err.message);
  }
  applySavedZoom();
  logStartup('window-shown', source);
}

function focusMainWindow(source = 'manual') {
  if (!win || win.isDestroyed()) return;
  if (!mainRevealed) {
    revealMainWindow(source);
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  logStartup('window-focus', source);
}


function defaultWorkspaceMetaRoot() {
  return path.join(app.getPath('userData'), 'workspace-meta');
}

function workspaceMetaRoot(settings) {
  return metaStorage.resolveMetaRoot(settings?.storage?.metaPath, defaultWorkspaceMetaRoot());
}


async function externalWorkspaceMetaDir(dir) {
  if (fs.existsSync(path.join(dir, '.inkwell'))) return null;
  const settings = settingsStore ? await settingsStore.load() : null;
  return metaStorage.metaDirForFolder(dir, workspaceMetaRoot(settings));
}


async function openFilesFromPaths(paths) {
  const files = (Array.isArray(paths) ? paths : []).filter(
    (item) => typeof item === 'string' && item && fs.existsSync(item)
  );
  if (!files.length) return;
  if (!rendererReady) {
    pendingLaunchFiles.push(...files);
    return;
  }
  const dir = path.dirname(files[0]);
  logStartup('open-files', `count=${files.length}`);
  let state;
  const reusedWorkspace = Boolean(
    manager?.current && path.resolve(manager.current.root) === path.resolve(dir)
  );
  const quickFile =
    !reusedWorkspace && files.length === 1 && path.extname(files[0]).toLowerCase() !== '.docx'
      ? files[0]
      : null;
  try {
    if (reusedWorkspace) {
      state = manager.getState();
    } else {
      const metaDir = await externalWorkspaceMetaDir(dir);
      const openOptions = metaDir ? { metaDir } : {};
      if (quickFile) openOptions.quickFile = quickFile;
      state = await manager.open(dir, openOptions);
      if (state?.quick) logStartup('open-files-quick', `file=${path.basename(files[0])}`);
    }
  } catch (err) {
    logStartup('open-files-error', err && err.message);
    return;
  }
  let root = state?.root || dir;
  const indexed = new Set(Object.values(state?.docs || {}).map((doc) => doc.path));
  const needsRescan = files.some((file) => {
    if (path.extname(file).toLowerCase() === '.docx') return false;
    const rel = path.relative(root, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return !indexed.has(rel.split(path.sep).join('/'));
  });
  let rescanned = false;
  // 刚打开的普通工作区已经在 open() 内完成 reconcile，无需为了同目录新文件再全量扫描一次。
  if (
    needsRescan &&
    reusedWorkspace &&
    manager?.current &&
    manager.current.type === 'normal' &&
    !manager.current.readOnly
  ) {
    try {
      state = await manager.rescanCurrent();
      root = state?.root || root;
      rescanned = true;
      logStartup('open-files-rescan', `count=${files.length}`);
    } catch (err) {
      logStartup('open-files-rescan-error', err && err.message);
    }
  }
  const relative = [];
  let importedCount = 0;
  for (const file of files) {
    if (path.extname(file).toLowerCase() === '.docx') {
      
      try {
        const buffer = await fsp.readFile(file);
        const markdown = docxImport.extractMarkdown(buffer);
        const base = path.basename(file, path.extname(file));
        const name = `${base}（Word 导入）.md`;
        const existing = Object.values(state?.docs || {}).find((doc) => doc.path === name);
        if (existing) {
          relative.push(existing.path);
        } else if (manager.current && !manager.current.readOnly) {
          const created = await manager.current.createDoc({ parent: '', name, type: 'chapter', content: markdown });
          relative.push(created.doc.path);
          importedCount += 1;
        }
      } catch (err) {
        logStartup('docx-import-error', err && err.message);
      }
      continue;
    }
    const rel = path.relative(root, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      relative.push(rel.split(path.sep).join('/'));
    }
  }
  if (!relative.length) return;
  if (importedCount) state = manager.getState();
  send('app:open-files', {
    workspace: state,
    files: relative,
    note: importedCount ? 'Word 文档已转换为 Markdown 并导入' : '',
    reusedWorkspace: reusedWorkspace && !rescanned && !importedCount,
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}


async function autoCheckUpdates() {
  if (!app.isPackaged) return;
  try {
    const settings = await settingsStore.load();
    if (settings?.updates?.autoCheck === false) return;
    const result = await updater.check({ currentVersion: app.getVersion(), fetchImpl: net.fetch });
    if (!result.ok || !result.available || !result.asset) return;
    updateState.info = result;
    const pending = await updater.findPendingUpdate({
      userData: app.getPath('userData'),
      currentVersion: app.getVersion(),
      exeCandidates: updateExeCandidates(),
    });
    const ready = !!pending && updater.compareVersions(pending.version, result.latestVersion) >= 0;
    const notice = { version: result.latestVersion, pageUrl: result.pageUrl, ready };
    if (rendererReady) send('update:available', notice);
    else pendingUpdateNotice = notice;
    logStartup('update-available', `${result.latestVersion} ready=${ready}`);
  } catch (err) {
    logStartup('update-check-error', err && err.message);
  }
}

function updateExeCandidates() {
  let currentExe = '';
  try {
    currentExe = path.basename(app.getPath('exe'));
  } catch (_) {
    
  }
  return [...new Set([currentExe, 'MoCoWord.exe', 'MocoWord.exe', '墨刻.exe'].filter(Boolean))];
}

async function pendingUpdateInfo() {
  if (!app.isPackaged) return null;
  try {
    return await updater.findPendingUpdate({
      userData: app.getPath('userData'),
      currentVersion: app.getVersion(),
      exeCandidates: updateExeCandidates(),
    });
  } catch (err) {
    logStartup('update-state-error', err && err.message);
    return null;
  }
}

// 启动时若上次已下载好新版本但安装 helper没跑完（断电/被拦截等），自动补装一次，
// 避免“下载了却一直提示检查更新”。
async function maybeResumePendingUpdate() {
  if (!app.isPackaged) return { resuming: false };
  const pending = await pendingUpdateInfo();
  if (!pending) return { resuming: false };
  if (pending.attempts >= 2) {
    logStartup('update-resume-limit', `${pending.version} attempts=${pending.attempts}`);
    updater.clearUpdateState(app.getPath('userData'));
    pendingUpdateNotice = { version: pending.version, pageUrl: '', ready: true, failed: true };
    return { resuming: false, pending };
  }
  try {
    updater.recordInstallAttempt(app.getPath('userData'));
    const spawned = await updater.install({ app, stagingDir: pending.appDir });
    logStartup('update-resume', `${pending.version} log=${spawned.logFile}`);
    setTimeout(() => {
      try {
        app.quit();
      } catch (_) {
        
      }
    }, 400);
    return { resuming: true, pending };
  } catch (err) {
    logStartup('update-resume-error', err && err.message);
    updater.clearUpdateState(app.getPath('userData'));
    return { resuming: false, pending };
  }
}



let accessWatcher = null;
let accessCounts = {};

function accessWatchFile() {
  return path.join(app.getPath('userData'), 'access-watch.json');
}

function loadAccessCounts() {
  try {
    const raw = JSON.parse(fs.readFileSync(accessWatchFile(), 'utf8'));
    accessCounts = raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    accessCounts = {};
  }
}

function persistAccessCounts() {
  try {
    fs.mkdirSync(path.dirname(accessWatchFile()), { recursive: true });
    fs.writeFileSync(accessWatchFile(), JSON.stringify(accessCounts));
  } catch (_) {
    
  }
}

function activeVaultRoot() {
  if (manager?.current?.type === 'vault') return manager.current.root;
  return manager?.pendingVault?.root || manager?.lockedVault?.root || '';
}

function recordAccess({ root, at } = {}) {
  if (!root) return;
  const key = path.resolve(root);
  const entry = accessCounts[key] || { count: 0, lastAt: 0 };
  entry.count += 1;
  entry.lastAt = Number(at) || Date.now();
  accessCounts[key] = entry;
  persistAccessCounts();
  send('access:watch', { root: key, count: entry.count, lastAt: entry.lastAt });
}

function syncAccessWatch() {
  if (!accessWatcher) return;
  const root = activeVaultRoot();
  if (root) accessWatcher.start(root);
  else accessWatcher.stop();
}

function accessWatchInfo() {
  const root = activeVaultRoot();
  const key = root ? path.resolve(root) : '';
  const entry = key ? accessCounts[key] : null;
  return {
    root,
    count: Number(entry?.count) || 0,
    lastAt: Number(entry?.lastAt) || 0,
    watching: Boolean(root && accessWatcher?.watching),
  };
}

let preLockFlush = null;


function requestRendererFlushBeforeLock(reason, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
      resolve(false);
      return;
    }
    const requestId = `lock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener('app:flush-before-lock-done', onDone);
      resolve(ok);
    };
    const onDone = (event, payload) => {
      if (!win || event.sender !== win.webContents) return;
      if (!payload || payload.requestId !== requestId) return;
      finish(Boolean(payload.ok));
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    ipcMain.on('app:flush-before-lock-done', onDone);
    try {
      win.webContents.send('app:flush-before-lock-request', { requestId, reason });
    } catch (_) {
      finish(false);
    }
  });
}

async function lockVaultGracefully(reason = 'manual') {
  if (!manager || !manager.current || manager.current.type !== 'vault') return { locked: false };
  if (manager.current.readOnly) return manager.lock(reason);
  if (preLockFlush) {
    try {
      await preLockFlush;
    } catch (_) {
      
    }
    if (!manager.current || manager.current.type !== 'vault') return { locked: false };
    if (manager.current.readOnly) return manager.lock(reason);
  }
  const target = manager.current;
  const flushPromise = requestRendererFlushBeforeLock(reason);
  preLockFlush = flushPromise;
  try {
    await flushPromise;
  } finally {
    if (preLockFlush === flushPromise) preLockFlush = null;
  }
  if (manager.current === target) return manager.lock(reason);
  return { locked: false };
}

function isTrustedSenderFrame(event) {
  try {
    const frameUrl = event && event.senderFrame && event.senderFrame.url;
    if (!frameUrl) return false;
    const expected = pathToFileURL(path.join(__dirname, 'src', 'index.html')).href;
    return frameUrl === expected || frameUrl.startsWith(`${expected}#`) || frameUrl.startsWith(`${expected}?`);
  } catch (_) {
    return false;
  }
}

function wrap(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      if (!win || event.sender !== win.webContents || !isTrustedSenderFrame(event)) {
        const err = new Error('无效的窗口');
        err.code = 'invalid-sender';
        throw err;
      }
      lastRendererActivity = Date.now();
      return await fn(...args);
    } catch (err) {
      console.error(`[ipc:${channel}]`, err);
      const result = { error: err.code || 'error', message: i18n.t(err.message || String(err)) };
      if (err.details) {
        result.details = Array.isArray(err.details) ? err.details.map((item) => i18n.t(item)) : err.details;
      }
      if (typeof err.diskContent === 'string') result.diskContent = err.diskContent;
      if (typeof err.diskHash === 'string') result.diskHash = err.diskHash;
      return result;
    }
  });
}

function createWindow(theme = 'ink') {
  
  
  
  mainRevealed = false;
  const palette = windowTheme(theme);
  revealPalette = palette;
  const bounds = initialWindowBounds();
  win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.minWidth,
    minHeight: bounds.minHeight,
    show: false,
    title: i18n.getMeta().productName,
    backgroundColor: palette.bg,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay:
      process.platform === 'win32'
        ? { color: palette.bg, symbolColor: palette.symbol, height: 46 }
        : undefined,
    trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 16 } : undefined,
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      devTools: isDev || !app.isPackaged,
      allowRunningInsecureContent: false,
      webSecurity: true,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  });
  logStartup('window-created', `version=${app.getVersion()} size=${bounds.width}x${bounds.height}`);
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    logStartup('ready-to-show');
    // ready-to-show 可能在渲染层应用主题之前触发；显示窗口统一交给首帧信号，
    // 确保第一帧已经套用暗色主题的启动遮罩而不是空白底色。
  });
  win.webContents.once('dom-ready', () => logStartup('dom-ready'));
  win.webContents.once('did-finish-load', () => {
    logStartup('did-finish-load');
    if (!win || win.isDestroyed()) return;
    if (shortcutRecording) {
      shortcutRecording = false;
      buildMenu();
    }
    rendererReady = true;
    if (pendingUpdateNotice) {
      send('update:available', pendingUpdateNotice);
      pendingUpdateNotice = null;
    }
    if (pendingLaunchFiles.length) {
      const files = pendingLaunchFiles;
      pendingLaunchFiles = [];
      openFilesFromPaths(files).catch(() => {});
    }
  });
  win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) {
      logStartup('did-fail-load', `code=${code} desc=${description}`);
      
      revealMainWindow('did-fail-load');
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    logStartup('render-process-gone', `reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode}`);
    revealMainWindow('render-process-gone');
    try {
      if (manager && manager.current && manager.current.type === 'vault') manager.lock('renderer-gone');
    } catch (_) {
      
    }
  });
  win.webContents.on('unresponsive', () => logStartup('renderer-unresponsive'));
  win.on('closed', () => {
    logStartup('window-closed');
    mainRevealed = false;
    rendererReady = false;
    revealPalette = null;
    win = null;
  });
  
  revealFallbackTimer = setTimeout(() => {
    logStartup('reveal-timeout-fallback');
    applyWindowThemeChrome(revealPalette);
    revealMainWindow('startup-timeout-fallback');
  }, MAIN_REVEAL_FALLBACK_MS);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'src', 'index.html')).catch((err) => {
    logStartup('load-file-error', err && err.message);
  });
  
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (url !== win.webContents.getURL()) event.preventDefault();
    } catch (_) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  if (app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase();
      if (
        key === 'f12' ||
        (input.control && input.shift && ['i', 'j', 'c'].includes(key)) ||
        (input.meta && input.alt && ['i', 'j', 'c'].includes(key))
      ) {
        event.preventDefault();
      }
    });
  }
  win.on('focus', () => {
    lastRendererActivity = Date.now();
    send('window:focus');
  });
  win.on('blur', () => send('window:blur'));
  win.on('close', (event) => {
    if (forceClose) return;
    if (!manager || (!manager.current && !manager.lockedVault)) {
      forceClose = true;
      return;
    }
    event.preventDefault();
    send('app:flush');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      forceClose = true;
      if (win && !win.isDestroyed()) win.close();
    }, 2200);
  });
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
}

function buildMenu() {
  if (shortcutRecording) {
    Menu.setApplicationMenu(null);
    return;
  }
  const command = (name) => () => send('menu:command', name);
  const template = [
    {
      label: tr('文件'),
      submenu: [
        { label: tr('打开工作区…'), accelerator: 'CmdOrCtrl+O', click: command('open-workspace') },
        { label: tr('新建文档'), accelerator: 'CmdOrCtrl+N', click: command('new-doc') },
        { label: tr('保存'), accelerator: 'CmdOrCtrl+S', click: command('save') },
        { label: tr('导出…'), accelerator: 'CmdOrCtrl+Shift+E', click: command('export') },
        { type: 'separator' },
        { label: tr('备份工作区…'), click: command('backup') },
        { label: tr('回收站…'), click: command('open-trash') },
        { label: tr('恢复中心…'), click: command('open-recovery') },
        { label: tr('关闭工作区'), click: command('close-workspace') },
        { type: 'separator' },
        { role: 'quit', label: tr('退出墨Co') },
      ],
    },
    {
      label: tr('编辑'),
      submenu: [
        { label: tr('撤销'), click: command('undo') },
        { label: tr('重做'), click: command('redo') },
        { type: 'separator' },
        { label: tr('文本整理与替换…'), click: command('text-tools') },
        { label: tr('自动取名…'), accelerator: 'CmdOrCtrl+Shift+M', click: command('namer') },
        { type: 'separator' },
        { role: 'cut', label: tr('剪切') },
        { role: 'copy', label: tr('复制') },
        { role: 'paste', label: tr('粘贴') },
        { role: 'selectAll', label: tr('全选') },
      ],
    },
    {
      label: tr('查找'),
      submenu: [
        { label: tr('在文档中查找'), accelerator: 'CmdOrCtrl+F', click: command('find') },
        { label: tr('在文档中替换'), accelerator: 'CmdOrCtrl+H', click: command('replace') },
        { label: tr('全工作区搜索'), accelerator: 'CmdOrCtrl+Shift+F', click: command('search-workspace') },
        {
          label: tr('近义词 / 成语推荐'),
          accelerator: shortcutApi.toElectronAccelerator(thesaurusShortcut),
          click: command('thesaurus'),
        },
      ],
    },
    {
      label: tr('视图'),
      submenu: [
        { label: tr('专注模式'), accelerator: 'F10', click: command('focus') },
        { label: tr('批注模式'), accelerator: 'CmdOrCtrl+Alt+A', click: command('annotation-mode') },
        { label: tr('切换文件栏'), accelerator: 'CmdOrCtrl+Shift+B', click: command('toggle-sidebar') },
        { label: tr('切换资料坞'), accelerator: 'CmdOrCtrl+Shift+L', click: command('toggle-inspector') },
        { type: 'separator' },
        { label: tr('放大界面'), accelerator: 'CmdOrCtrl+=', click: () => changeZoom(0.1) },
        { label: tr('缩小界面'), accelerator: 'CmdOrCtrl+-', click: () => changeZoom(-0.1) },
        { label: tr('重置界面'), accelerator: 'CmdOrCtrl+0', click: () => setZoom(1) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: tr('全屏') },
      ],
    },
    {
      label: tr('帮助'),
      submenu: [
        {
          label: tr('显示取名器说明'),
          type: 'checkbox',
          checked: namerShowHelp,
          click: (item) => {
            setNamerShowHelp(item.checked === true);
          },
        },
        { type: 'separator' },
        { label: tr('功能蓝图与路线图'), click: command('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (win && !win.isDestroyed()) win.setMenuBarVisibility(false);
}

async function setNamerShowHelp(enabled) {
  const next = enabled === true;
  namerShowHelp = next;
  try {
    const settings = await settingsStore.load();
    settings.namer.showHelp = next;
    await settingsStore.save(settings);
  } catch (err) {
    console.error('[namer-help]', err && err.message);
  }
  send('namer:show-help', next);
}

async function setZoom(factor) {
  if (!win) return;
  const next = Math.min(1.6, Math.max(0.8, Number(factor) || 1));
  win.webContents.setZoomFactor(next);
  try {
    const settings = await settingsStore.load();
    settings.ui.zoom = next;
    await settingsStore.save(settings);
  } catch (_) {
    
  }
  send('zoom:changed', next);
  return next;
}

async function changeZoom(delta) {
  if (!win) return;
  const settings = await settingsStore.load();
  return setZoom((settings.ui.zoom || 1) + delta);
}

function applyVaultPrivacy() {
  if (!win) return;
  settingsStore
    .load()
    .then((settings) => {
      if (settings.privacy.contentProtection) win.setContentProtection(true);
    })
    .catch(() => {});
}


function createRecoveryDeviceBox() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
  } catch (_) {
    return null;
  }
  let kind = process.platform === 'win32' ? 'dpapi' : process.platform === 'darwin' ? 'keychain' : 'safeStorage';
  try {
    if (typeof safeStorage.getSelectedStorageBackend === 'function') {
      const backend = String(safeStorage.getSelectedStorageBackend() || '');
      if (backend === 'basic_text') return null;
      if (backend) kind = backend;
    }
  } catch (_) {
    
  }
  return {
    kind,
    seal(text) {
      return safeStorage.encryptString(String(text));
    },
    unseal(buffer) {
      return safeStorage.decryptString(Buffer.from(buffer));
    },
  };
}


function resolveRecoveryStateDir() {
  if (app.isPackaged) {
    try {
      const dir = path.join(path.dirname(app.getPath('exe')), 'recovery-state');
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.write-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dir;
    } catch (_) {
      
    }
  }
  return path.join(app.getPath('userData'), 'recovery-state');
}


async function fetchNetworkTime() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await net.fetch('https://www.microsoft.com', {
      method: 'HEAD',
      signal: controller.signal,
    });
    const header = response.headers.get('date');
    const ms = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('网络时间不可用');
    return ms;
  } finally {
    clearTimeout(timer);
  }
}

app.whenReady().then(async () => {
  logStartup(
    'app-ready',
    `version=${app.getVersion()} electron=${process.versions.electron} platform=${process.platform}`
  );
  settingsStore = createSettingsStore(app);
  keyBroker = new UtilityKeyBroker(path.join(__dirname, 'main', 'key-worker.js'), {
    onExit: () => {
      keyBrokerReady = false;
      try {
        if (manager && manager.current && manager.current.type === 'vault') {
          const current = manager.current;
          const info = { root: current.root, name: current.name, readOnly: current.readOnly === true };
          manager.stopWatcher();
          current.lock();
          manager.current = null;
          manager.pendingVault = null;
          manager.lockedVault = info;
          send('vault:locked', {
            reason: 'key-broker-lost',
            name: info.name,
            root: info.root,
            readOnly: info.readOnly === true,
          });
        }
      } catch (_) {
        
      }
      logStartup('key-broker-exit', 'locked current vault and cleared handles');
    },
  }).start(utilityProcess);
  setKeyBroker(keyBroker);
  keyBrokerReady = await keyBroker
    .ping()
    .then(() => true)
    .catch(() => false);
  logStartup('key-broker', `kind=${keyBroker.kind} ready=${keyBrokerReady}`);
  helloVerifier = createWindowsHelloVerifier();
  manager = new WorkspaceManager({ settingsStore, send });
  loadAccessCounts();
  accessWatcher = new AccessWatcher({ onAccess: recordAccess });
  const accessTimer = setInterval(syncAccessWatch, 5000);
  if (typeof accessTimer.unref === 'function') accessTimer.unref();
  syncAccessWatch();
  const deviceBox = createRecoveryDeviceBox();
  const recoveryService = recovery.configureRecovery({
    deviceBox,
    stateDir: resolveRecoveryStateDir(),
    autoStart: true,
    networkClock: fetchNetworkTime,
  });
  recoveryController = createRecoveryController({
    manager,
    service: recoveryService,
    tr: (message, params) => i18n.t(message, params),
    helloVerifier,
  });
  logStartup('recovery-ready', `device=${deviceBox ? deviceBox.kind : 'unavailable'}`);
  dictionaryManager = makeDictionaryManager(app.getPath('userData'));
  const initialSettings = await settingsStore.load();
  // 首次启动（尚无 settings.json）按系统语言自动选择界面语言，用户手动切换后不再改动。
  try {
    const settingsFile = path.join(app.getPath('userData'), 'settings.json');
    if (!fs.existsSync(settingsFile)) {
      const systemTag = app.getLocale();
      const detected = i18n.localeForSystem(systemTag);
      logStartup('language-autodetect', `${systemTag} -> ${detected} (default ${initialSettings.language})`);
      if (detected && detected !== initialSettings.language) {
        initialSettings.language = detected;
        await settingsStore.save(initialSettings);
      }
    }
  } catch (err) {
    logStartup('language-autodetect-error', err && err.message);
  }
  namerShowHelp = initialSettings.namer?.showHelp === true;
  thesaurusShortcut =
    shortcutApi.normalizeShortcut(initialSettings.thesaurus?.shortcut) || shortcutApi.DEFAULT_SHORTCUT;
  i18n.setLocale(initialSettings.language || 'zh-CN');
  fileAssociations
    .apply(initialSettings, { app })
    .catch((err) => logStartup('associations-error', err && err.message));
  desktopShortcut
    .ensure(app)
    .then((result) => logStartup('desktop-shortcut', JSON.stringify(result)))
    .catch((err) => logStartup('desktop-shortcut-error', err && err.message));
  ipcMain.on('i18n:initial-locale', (event) => {
    event.returnValue = win && event.sender === win.webContents ? i18n.getLocale() : 'zh-CN';
  });
  ipcMain.on('app:activity', (event) => {
    if (win && event.sender === win.webContents) lastRendererActivity = Date.now();
  });
  
  lastRendererActivity = Date.now();
  autoLockTimer = setInterval(async () => {
    try {
      const current = manager && manager.current;
      if (!current || current.type !== 'vault' || current.readOnly) return;
      const settings = await settingsStore.load();
      const minutes = Number(settings?.privacy?.autoLockMinutes) || 0;
      if (!minutes) return;
      if (Date.now() - lastRendererActivity >= minutes * 60 * 1000) {
        await lockVaultGracefully('idle');
      }
    } catch (_) {
      
    }
  }, 15000);
  if (typeof autoLockTimer.unref === 'function') autoLockTimer.unref();
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle('inkasset', async (request) => {
    try {
      const current = manager.current;
      if (!current || (current.readOnly && current.type === 'vault' && !current.keyHandle)) {
        return new Response('locked', { status: 404 });
      }
      const url = new URL(request.url);
      const ref = url.searchParams.get('ref') || '';
      if (!/^assets\/[^?#]+$/.test(ref) || ref.split('/').includes('..')) {
        return new Response('bad request', { status: 400 });
      }
      const { asset, data } = await current.readAssetByPath(ref);
      const body = Uint8Array.from(data).buffer;
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': asset.mime || 'application/octet-stream',
          'cache-control': 'no-store',
          'content-length': String(data.length),
        },
      });
    } catch (err) {
      console.error('[inkasset]', request.url, err);
      return new Response(String(err.message || err), { status: 404 });
    }
  });
  const resume = await maybeResumePendingUpdate();
  if (resume && resume.resuming) return;
  createWindow(initialSettings.theme);
  setTimeout(() => autoCheckUpdates().catch(() => {}), 3000);
  buildMenu();
  applyVaultPrivacy();

  powerMonitor.on('suspend', () => {
    if (manager.current && manager.current.type === 'vault') lockVaultGracefully('suspend').catch(() => {});
  });
  powerMonitor.on('lock-screen', () => {
    if (manager.current && manager.current.type === 'vault') lockVaultGracefully('lock-screen').catch(() => {});
  });

  
  app.on('second-instance', (_event, argv) => {
    focusMainWindow('second-instance');
    openFilesFromPaths(fileArgsFromArgv(argv)).catch(() => {});
  });
}).catch((err) => {
  logStartup('startup-error', err && (err.stack || err.message || err));
  try {
    dialog.showErrorBox(
      tr('墨Co启动失败'),
      i18n.t('启动时发生错误：{0}\n\n诊断日志：{1}', [
        err && err.message ? err.message : String(err),
        path.join(app.getPath('userData'), 'startup.log'),
      ])
    );
  } catch (_) {
    
  }
  app.quit();
});

app.on('before-quit', () => {
  try {
    accessWatcher?.stop();
  } catch (_) {
    
  }
  try {
    recovery.getRecoveryService()?.stop();
  } catch (_) {
    
  }
  try {
    clearInterval(autoLockTimer);
    autoLockTimer = null;
  } catch (_) {
    
  }
  try {
    keyBroker?.close();
  } catch (_) {
    
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else focusMainWindow('activate');
});

ipcMain.on('app:flush-done', (event) => {
  if (!win || event.sender !== win.webContents) return;
  clearTimeout(closeTimer);
  forceClose = true;
  if (win && !win.isDestroyed()) win.close();
});

wrap('clipboard:write', async (payload) => {
  if (payload && typeof payload === 'object') {
    const text = String(payload.text ?? '');
    const html = typeof payload.html === 'string' ? payload.html : '';
    if (html) clipboard.write({ text, html });
    else clipboard.writeText(text);
  } else {
    clipboard.writeText(String(payload ?? ''));
  }
  return { ok: true };
});

wrap('clipboard:read', async () => {
  return { text: clipboard.readText() };
});

wrap('shortcut:recording', async (active) => {
  shortcutRecording = active === true;
  if (shortcutRecording) {
    Menu.setApplicationMenu(null);
    if (win && !win.isDestroyed()) win.setMenuBarVisibility(false);
  } else {
    buildMenu();
  }
  return { ok: true, recording: shortcutRecording };
});

wrap('app:first-frame', async () => {
  revealMainWindow('renderer-first-frame');
  return { ok: true };
});

wrap('app:boot', async () => {
  const settings = await settingsStore.load();
  const recents = await settingsStore.getRecents();
  return {
    settings,
    defaults: settingsStore.defaults(),
    recents,
    presets: settingsStore.presets,
    version: app.getVersion(),
    platform: process.platform,
    storage: {
      metaRoot: workspaceMetaRoot(settings),
      defaultMetaRoot: defaultWorkspaceMetaRoot(),
    },
    workspace: manager.getBootState(),
    security: {
      keyProcess: keyBroker?.kind || 'local',
      keyBrokerReady,
      sandbox: true,
      packaged: app.isPackaged,
    },
  };
});

wrap('settings:save', async (settings) => {
  const previous = await settingsStore.load();
  const oldMetaRoot = workspaceMetaRoot(previous);
  const saved = await settingsStore.save(settings);
  const newMetaRoot = workspaceMetaRoot(saved);
  let storageMigration = null;
  if (path.resolve(oldMetaRoot) !== path.resolve(newMetaRoot)) {
    try {
      storageMigration = await metaStorage.migrateMeta(oldMetaRoot, newMetaRoot);
    } catch (err) {
      
      await settingsStore.save(previous).catch(() => {});
      throw err;
    }
    
    const current = manager?.current;
    if (current?.externalMeta) {
      const rel = path.relative(oldMetaRoot, current.metaDir);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        current.metaDir = path.join(newMetaRoot, rel);
        current.externalMeta = path.resolve(current.metaDir) !== path.resolve(current.root, '.inkwell');
        await current.saveManifest();
      }
    }
  }
  const languageChanged = i18n.getLocale() !== saved.language;
  i18n.setLocale(saved.language || 'zh-CN');
  const helpChanged = namerShowHelp !== (saved.namer?.showHelp === true);
  namerShowHelp = saved.namer?.showHelp === true;
  const nextShortcut = shortcutApi.normalizeShortcut(saved.thesaurus?.shortcut) || shortcutApi.DEFAULT_SHORTCUT;
  const shortcutChanged = thesaurusShortcut !== nextShortcut;
  thesaurusShortcut = nextShortcut;
  if (languageChanged || helpChanged || shortcutChanged) buildMenu();
  if (previous.fileAssociations?.code !== saved.fileAssociations?.code && manager?.current) {
    manager.rescanCurrent().catch(() => {});
  }
  if (JSON.stringify(previous.fileAssociations) !== JSON.stringify(saved.fileAssociations)) {
    fileAssociations.apply(saved, { app }).catch(() => {});
  }
  return {
    ...saved,
    storageRoot: newMetaRoot,
    storageDefaultRoot: defaultWorkspaceMetaRoot(),
    storageMigration,
  };
});

wrap('settings:pick-meta-dir', async () => {
  const settings = await settingsStore.load();
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择资料缓存位置'),
    defaultPath: workspaceMetaRoot(settings),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { path: result.filePaths[0] };
});
wrap('recents:remove', async (recentPath) => {
  await settingsStore.removeRecent(recentPath);
  return { ok: true };
});
wrap('recents:clear', async () => {
  await settingsStore.clearRecents();
  return { ok: true };
});

wrap('workspace:open-dialog', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('打开工作区'),
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return manager.open(result.filePaths[0]);
});

wrap('files:pick-dialog', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('打开文件'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Markdown / TXT', extensions: ['md', 'markdown', 'txt', 'docx'] }],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true, paths: [], root: '', sameWorkspace: true };
  const dir = path.dirname(result.filePaths[0]);
  const current = manager?.current;
  return {
    canceled: false,
    paths: result.filePaths,
    root: dir,
    sameWorkspace: Boolean(current && path.resolve(current.root) === path.resolve(dir)),
  };
});
wrap('files:open-paths', async (payload = {}) => {
  const paths = Array.isArray(payload.paths)
    ? payload.paths.filter((item) => typeof item === 'string' && item)
    : [];
  if (!paths.length) return { ok: false, count: 0 };
  await openFilesFromPaths(paths);
  return { ok: true, count: paths.length };
});
wrap('workspace:open-path', async (workspacePath) => manager.open(workspacePath));
wrap('workspace:open-default', async () => {
  if (manager.current) return manager.getState();
  if (manager.lockedVault) return manager.getState();
  if (manager.pendingVault) return { ...manager.pendingVault, locked: true, type: 'vault' };
  const root = path.join(app.getPath('documents'), 'MoCoWord');
  if (fs.existsSync(root)) return manager.open(root);
  return manager.create({ mode: 'normal', parentPath: path.dirname(root), name: path.basename(root) });
});
wrap('workspace:current', async () => {
  await manager.waitForHydration();
  return manager.getState();
});
wrap('workspace:rescan', async () => manager.rescanCurrent());

wrap('update:check', async () => {
  const result = await updater.check({ currentVersion: app.getVersion(), fetchImpl: net.fetch });
  if (result.ok && result.available && result.asset) updateState.info = result;
  if (result.ok) {
    const pending = await pendingUpdateInfo();
    if (pending) {
      if (result.latestVersion && updater.compareVersions(pending.version, result.latestVersion) < 0) {
        updater.clearUpdateState(app.getPath('userData'));
      } else {
        result.pending = { version: pending.version, attempts: Number(pending.attempts) || 0 };
      }
    }
  }
  return result;
});

wrap('update:status', async () => {
  const pending = await pendingUpdateInfo();
  if (!pending) return { ok: true, ready: false };
  updateState.stagingDir = pending.appDir;
  updateState.version = pending.version;
  return {
    ok: true,
    ready: true,
    version: pending.version,
    attempts: Number(pending.attempts) || 0,
  };
});

wrap('update:download', async () => {
  if (!app.isPackaged) return { ok: false, error: 'dev-mode' };
  if (updateState.busy) return { ok: false, error: 'busy' };
  updateState.busy = true;
  try {
    let info = updateState.info;
    if (!info || !info.asset) {
      const result = await updater.check({ currentVersion: app.getVersion(), fetchImpl: net.fetch });
      if (!result.ok) return { ok: false, error: result.error };
      if (!result.available) return { ok: true, upToDate: true };
      if (!result.asset) return { ok: false, error: 'no-asset' };
      updateState.info = info = result;
    }
    const destDir = path.join(app.getPath('userData'), 'updates', info.latestVersion);
    await fsp.rm(destDir, { recursive: true, force: true });
    const downloaded = await updater.download({
      asset: info.asset,
      destDir,
      fetchImpl: net.fetch,
      onProgress: (progress) => send('update:progress', progress),
    });
    send('update:progress', { phase: 'extract', received: 1, total: 1 });
    const extractDir = path.join(destDir, 'extracted');
    await updater.extract({ zipPath: downloaded.file, destDir: extractDir });
    updateState.stagingDir = extractDir;
    updateState.version = info.latestVersion;
    updater.writeUpdateState(app.getPath('userData'), {
      version: info.latestVersion,
      stagingDir: extractDir,
      sha256: downloaded.sha256,
      attempts: 0,
    });
    send('update:progress', { phase: 'ready', received: 1, total: 1 });
    logStartup('update-downloaded', `${info.latestVersion} sha256=${downloaded.sha256}`);
    return { ok: true, ready: true, version: info.latestVersion };
  } catch (err) {
    logStartup('update-download-error', err && err.message);
    return { ok: false, error: (err && err.message) || String(err) };
  } finally {
    updateState.busy = false;
  }
});

wrap('update:install', async () => {
  if (!app.isPackaged) return { ok: false, error: 'dev-mode' };
  if (updateState.installing) return { ok: false, error: 'busy' };
  if (!updateState.stagingDir) {
    const pending = await pendingUpdateInfo();
    if (pending) {
      updateState.stagingDir = pending.appDir;
      updateState.version = pending.version;
    }
  }
  if (!updateState.stagingDir) return { ok: false, error: 'not-downloaded' };
  updateState.installing = true;
  try {
    updater.recordInstallAttempt(app.getPath('userData'));
    const spawned = await updater.install({ app, stagingDir: updateState.stagingDir });
    logStartup('update-install', spawned.logFile);
    setTimeout(() => {
      try {
        if (win && !win.isDestroyed()) win.close();
        else app.quit();
      } catch (_) {
        app.quit();
      }
    }, 400);
    return { ok: true, restarting: true };
  } catch (err) {
    updateState.installing = false;
    logStartup('update-install-error', err && err.message);
    return { ok: false, error: (err && err.message) || String(err) };
  }
});
wrap('workspace:unlock', async (password) => {
  try {
    return await manager.unlock(password);
  } catch (err) {
    if (err && err.code === 'bad-password') {
      try {
        const info = manager.pendingVault || manager.lockedVault;
        let header = info?.header;
        if (!header && info?.root) header = await VaultWorkspace.readHeader(info.root);
        const vaultId = header?.vaultId;
        if (vaultId) recovery.getRecoveryService()?.recordBlockedAttempt(vaultId);
      } catch (_) {
        
      }
    }
    throw err;
  }
});
wrap('workspace:lock', async (reason) => lockVaultGracefully(reason || 'manual'));
wrap('workspace:close', async () => manager.close());
wrap('workspace:create', async (payload) => {
  if (payload?.recovery?.highSecurity === true) {
    let avail = { available: false };
    try {
      avail = await helloVerifier.available();
    } catch (_) {
      avail = { available: false };
    }
    if (!avail || avail.available !== true) {
      const err = new Error('此电脑未配置 Windows Hello（PIN / 指纹 / 人脸），无法启用高安全找回。');
      err.code = 'hello-unavailable';
      throw err;
    }
  }
  let parentPath = payload?.parentPath;
  if (!parentPath) {
    const result = await dialog.showOpenDialog(win, {
      title: tr('选择文档集保存位置'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    parentPath = result.filePaths[0];
  }
  return manager.create({ ...payload, parentPath });
});
wrap('recovery:info', async () => recoveryController.info());
wrap('recovery:configure', async (payload) => recoveryController.configure(payload || {}));
wrap('recovery:verify-answers', async (payload) => recoveryController.verifyAnswers(payload || {}));
wrap('recovery:start-wait', async (payload) => recoveryController.startWait(payload || {}));
wrap('recovery:complete-pending', async () => recoveryController.completePending());
wrap('recovery:cancel-pending', async () => recoveryController.cancelPending());


function localizeVaultFileErrors(result) {
  if (result && Array.isArray(result.errors)) {
    result.errors = result.errors.map((item) => ({
      ...item,
      message: i18n.t(item.message || '存入失败'),
    }));
  }
  return result;
}
function requireVaultFileWorkspace({ writable = false } = {}) {
  const current = manager.current;
  if (!current || current.type !== 'vault' || !current.keyHandle) {
    const err = new Error(
      manager.pendingVault || manager.lockedVault ? '保险箱已锁定，请先解锁' : '请先打开并解锁加密保险箱'
    );
    err.code = 'vault-locked';
    throw err;
  }
  if (writable && current.readOnly) {
    const err = new Error('只读备份不能修改保险箱文件');
    err.code = 'read-only';
    throw err;
  }
  return current;
}
const vaultFileJobs = new Map();
function beginVaultFileJob(payload) {
  const jobId = payload && typeof payload.jobId === 'string' && payload.jobId ? payload.jobId.slice(0, 120) : '';
  if (jobId) vaultFileJobs.set(jobId, { cancelled: false, lastProgressAt: 0 });
  return jobId;
}
function endVaultFileJob(jobId) {
  if (jobId) vaultFileJobs.delete(jobId);
}
function isVaultFileJobCancelled(jobId) {
  const job = jobId ? vaultFileJobs.get(jobId) : null;
  return Boolean(job && job.cancelled);
}
function sendVaultFileProgress(jobId, payload) {
  if (!jobId || !payload) return;
  const job = vaultFileJobs.get(jobId);
  if (job) {
    const now = Date.now();
    const isStart = !payload.processedBytes;
    if (!isStart && job.lastProgressAt && now - job.lastProgressAt < 80) return;
    if (!isStart) job.lastProgressAt = now;
  }
  send('vaultfiles:progress', { ...payload, jobId });
}
async function runVaultFileJob(payload, fn) {
  const jobId = beginVaultFileJob(payload);
  try {
    return await fn({
      jobId,
      onProgress: (progress) => sendVaultFileProgress(jobId, progress),
      isCancelled: () => isVaultFileJobCancelled(jobId),
    });
  } finally {
    endVaultFileJob(jobId);
  }
}

wrap('vault-files:list', async () => {
  const current = requireVaultFileWorkspace();
  return { files: await current.listVaultFiles() };
});
wrap('vault-files:pick-files', async () => {
  requireVaultFileWorkspace({ writable: true });
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择要存入保险箱的文件'),
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true, paths: [] };
  return { canceled: false, paths: result.filePaths };
});
wrap('vault-files:pick-folder', async () => {
  requireVaultFileWorkspace({ writable: true });
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择要存入保险箱的文件夹'),
    properties: ['openDirectory', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true, paths: [] };
  return { canceled: false, paths: result.filePaths };
});
wrap('vault-files:pick-import', async (payload = {}) => {
  const current = requireVaultFileWorkspace({ writable: true });
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择要存入保险箱的文件'),
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  const out = await runVaultFileJob(payload, (hooks) =>
    current.importVaultFiles(result.filePaths, hooks)
  );
  localizeVaultFileErrors(out);
  if (out.imported.length) send('vaultfiles:changed', { count: out.imported.length });
  return out;
});
wrap('vault-files:import-paths', async (payload = {}) => {
  const current = requireVaultFileWorkspace({ writable: true });
  const paths = Array.isArray(payload.paths) ? payload.paths.filter((p) => typeof p === 'string') : [];
  const folders = Array.isArray(payload.folders) ? payload.folders.filter((p) => typeof p === 'string') : [];
  const out = await runVaultFileJob(payload, (hooks) =>
    current.importVaultFiles(paths, { ...hooks, folders })
  );
  localizeVaultFileErrors(out);
  if (out.imported.length) send('vaultfiles:changed', { count: out.imported.length });
  return out;
});
wrap('vault-files:cancel', async (jobId) => {
  const key = String(jobId || '');
  const job = key ? vaultFileJobs.get(key) : null;
  if (job) job.cancelled = true;
  return { ok: true, cancelled: Boolean(job) };
});
wrap('vault-files:export', async (payload = {}) => {
  const current = requireVaultFileWorkspace();
  const files = await current.listVaultFiles();
  const entry = files.find((item) => item.id === payload.id);
  if (!entry) {
    const err = new Error('保险箱文件不存在或已被移除');
    err.code = 'not-found';
    throw err;
  }
  const result = await dialog.showSaveDialog(win, {
    title: tr('另存保险箱文件'),
    defaultPath: entry.name,
    buttonLabel: tr('另存为'),
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  return runVaultFileJob(payload, (hooks) =>
    current.exportVaultFile(entry.id, result.filePath, { ...hooks, overwrite: true })
  );
});
wrap('vault-files:export-to', async (payload = {}) => {
  const current = requireVaultFileWorkspace();
  return runVaultFileJob(payload, (hooks) =>
    current.exportVaultFile(String(payload.id || ''), String(payload.targetPath || ''), {
      ...hooks,
      overwrite: payload.overwrite === true,
    })
  );
});
wrap('vault-files:export-all-to', async (payload = {}) => {
  const current = requireVaultFileWorkspace();
  const out = await runVaultFileJob(payload, (hooks) =>
    current.exportAllVaultFiles(String(payload.targetDir || ''), {
      ...hooks,
      overwrite: payload.overwrite === true,
    })
  );
  localizeVaultFileErrors(out);
  return out;
});
wrap('vault-files:remove', async (id) => {
  const current = requireVaultFileWorkspace({ writable: true });
  const out = await current.removeVaultFile(String(id || ''));
  send('vaultfiles:changed', {});
  return out;
});
wrap('workspace:reveal', async (relativePath) => {
  const current = manager.require();
  if (current.type === 'normal' && relativePath) {
    shell.showItemInFolder(safeJoin(current.root, relativePath));
  } else {
    shell.openPath(current.root);
  }
  return { ok: true };
});
wrap('workspace:backup', async () => {
  const current = manager.require();
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择备份保存位置'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const backup = await current.backupTo(result.filePaths[0]);
  await rememberBackupLocation(result.filePaths[0]);
  return backup;
});
wrap('workspace:backup-to', async (payload = {}) => {
  const current = manager.require();
  if (!payload.parentDir) throw new Error('缺少备份目录');
  const backup = await current.backupTo(payload.parentDir, {
    keepGenerations: payload.keepGenerations,
  });
  await rememberBackupLocation(payload.parentDir);
  return backup;
});
wrap('backup:choose-dir', async (payload = {}) => {
  const result = await dialog.showOpenDialog(win, {
    title: payload.title || tr('选择备份目录'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { path: result.filePaths[0] };
});
wrap('backup:list', async (payload = {}) => {
  let dirs = Array.isArray(payload.dirs) ? payload.dirs.filter(Boolean) : [];
  const settings = await settingsStore.load();
  dirs = [...new Set([...dirs, ...(settings.backup?.locations || []), ...(manager.current ? [path.dirname(manager.current.root)] : [])])];
  const items = [];
  const seen = new Set();
  const current = manager.current;
  const keyOptions =
    current && current.type === 'vault' && current.keyHandle
      ? { broker: current.broker, keyHandle: current.keyHandle, header: current.header }
      : { broker: keyBroker };
  for (const dir of dirs) {
    try {
      for (const item of await backupService.scanBackups(dir, keyOptions)) {
        if (manager.current && path.resolve(item.path) === path.resolve(manager.current.root)) continue;
        if (seen.has(item.path)) continue;
        seen.add(item.path);
        items.push(item);
      }
    } catch (_) {
      
    }
  }
  items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { items, dirs };
});
wrap('backup:scan', async (dir) => {
  const current = manager.current;
  return backupService.scanBackups(
    dir,
    current && current.type === 'vault' && current.keyHandle
      ? { broker: current.broker, keyHandle: current.keyHandle, header: current.header }
      : { broker: keyBroker }
  );
});
wrap('backup:verify', async (payload = {}) => {
  const current = manager.current;
  let keyHandle = null;
  let broker = keyBroker;
  let header = null;
  if (current && current.type === 'vault' && current.keyHandle) {
    try {
      const backupHeader = JSON.parse(await fsp.readFile(path.join(payload.path, '.inkwell', 'vault.json'), 'utf8'));
      if (backupHeader.vaultId === current.header?.vaultId) {
        keyHandle = current.keyHandle;
        broker = current.broker || keyBroker;
        header = backupHeader;
      }
    } catch (_) {
      
    }
  }
  return backupService.verifyBackup(payload.path, { password: payload.password, keyHandle, broker, header });
});
wrap('backup:restore-new', async (payload = {}) => {
  return backupService.restoreBackupTo(payload.backupPath, { ...payload, broker: keyBroker });
});
wrap('backup:restore-readonly', async (payload = {}) => {
  return manager.openReadOnly(payload.path || payload.backupPath, { password: payload.password });
});
wrap('backup:overwrite', async (payload = {}) => {
  const current = manager.require();
  if (payload.confirm !== true) throw new Error('覆盖当前工作区需要明确确认');
  const currentRoot = current.root;
  const currentKeyHandle = current.type === 'vault' && current.keyHandle ? current.keyHandle : null;
  const broker = current.broker || keyBroker;
  const check = await backupService.verifyBackup(payload.backupPath, {
    password: payload.password,
    keyHandle: currentKeyHandle,
    broker,
  });
  if (!check.ok) {
    const err = new Error(check.errors[0] || '备份校验未通过，未覆盖当前工作区');
    err.code = check.status;
    err.details = check.errors;
    throw err;
  }
  await manager.close();
  try {
    const result = await backupService.overwriteFromBackup(payload.backupPath, currentRoot, {
      password: payload.password,
      broker,
      verified: check,
    });
    const state = await manager.open(currentRoot);
    return { ...result, workspace: state };
  } catch (err) {
    try {
      await manager.open(currentRoot);
    } catch (_) {
      
    }
    throw err;
  }
});
wrap('assets:import-path', async (payload = {}) =>
  manager.require().importImageFromPath({ docId: payload.docId, filePath: payload.filePath || payload.path })
);
wrap('assets:import-buffer', async (payload = {}) => {
  const data = payload.data;
  return manager.require().importImageBuffer({
    docId: payload.docId,
    name: payload.name || 'image.png',
    data: Buffer.isBuffer(data) ? data : Buffer.from(data || []),
  });
});
wrap('assets:pick-image', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择图片'),
    properties: ['openFile'],
    filters: [{ name: tr('图片（PNG / JPEG / GIF / WebP / BMP）'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { path: result.filePaths[0] };
});
wrap('assets:pick-cover', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择封面图片'),
    properties: ['openFile'],
    filters: [{ name: tr('图片（PNG / JPEG / GIF / WebP / BMP）'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { path: result.filePaths[0] };
});
wrap('assets:stats', async () => manager.require().assetStats());
wrap('assets:info', async () => manager.require().getPublicState().assets);
wrap('assets:remove', async (payload = {}) => manager.require().removeImageAsset(payload));

async function rememberBackupLocation(dir) {
  if (!dir) return;
  const settings = await settingsStore.load();
  const list = [...new Set([dir, ...(settings.backup?.locations || [])])].slice(0, 20);
  settings.backup.locations = list;
  await settingsStore.save(settings);
}
wrap('workspace:set-author', async (author) => {
  const current = manager.require();
  current.manifest.author = String(author || '').slice(0, 80);
  await current.saveManifest();
  return current.getPublicState();
});

wrap('doc:read', async (docId) => manager.require().readDoc(docId));
wrap('doc:touch-meta', async (payload) => manager.require().touchDocMeta(payload.docId, payload.content, payload.meta || {}));
wrap('doc:write', async (payload) => manager.require().writeDoc(payload));
wrap('doc:save-styled-copy', async (payload) => manager.require().saveStyledCopy(payload.docId, payload));
wrap('doc:external', async (docId) => manager.getExternalDoc(docId));
wrap('doc:adopt-external', async (docId) => manager.adoptExternalDoc(docId));
wrap('doc:save-copy', async (payload = {}) => {
  const current = manager.require();
  const source =
    current.manifest.docs[payload.docId] ||
    (payload.path
      ? {
          path: String(payload.path),
          title: String(payload.title || ''),
          type: ['research', 'note'].includes(payload.type) ? payload.type : 'chapter',
        }
      : null);
  if (!source) throw new Error('文档不存在');
  const parent = path.posix.dirname(source.path);
  const baseName = path.posix.basename(source.path).replace(/\.(md|markdown|txt)$/i, '');
  const result = await current.createDoc({
    parent: parent === '.' ? '' : parent,
    name: `${baseName}（冲突副本 ${new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}）.md`,
    type: source.type === 'research' ? 'research' : source.type === 'note' ? 'note' : 'chapter',
    content: String(payload.content ?? ''),
  });
  if (source.type === 'note') {
    const note = current.manifest.notes.find((entry) => entry.docId === result.doc.id);
    if (note) await current.updateNote({ noteId: note.id, title: result.doc.title });
  }
  return { ...result, state: current.getPublicState() };
});
wrap('workspace:refresh-external', async () => manager.refreshExternal());

wrap('bundle:export-doc', async (docId) => {
  const current = manager.require();
  const doc = current.manifest.docs[docId];
  if (!doc) throw new Error('文档不存在');
  const result = await dialog.showSaveDialog(win, {
    title: tr('导出文档资料包'),
    defaultPath: `${doc.title || 'document'}.mocoword`,
    filters: [{ name: 'MoCoWord', extensions: ['mocoword'] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  return current.exportDocumentBundle(docId, result.filePath);
});
wrap('bundle:export-collection', async (docId) => {
  const current = manager.require();
  const doc = current.manifest.docs[docId];
  if (!doc) throw new Error('文档不存在');
  const safeTitle = String(current.manifest.title || doc.title || '资料集')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .trim() || '资料集';
  const result = await dialog.showSaveDialog(win, {
    title: tr('保存资料集'),
    defaultPath: `${safeTitle}.mocoword`,
    filters: [{ name: 'MoCoWord', extensions: ['mocoword'] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  return current.exportCollectionBundle(docId, result.filePath);
});

wrap('bundle:import', async (payload = {}) => {
  let filePath = String(payload.filePath || '');
  if (!filePath) {
    const picked = await dialog.showOpenDialog(win, {
      title: tr('打开文档资料包'),
      properties: ['openFile'],
      filters: [{ name: 'MoCoWord', extensions: ['mocoword'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    filePath = picked.filePaths[0];
  }
  if (!manager.current) {
    if (manager.pendingVault || manager.lockedVault) {
      const err = new Error('保险箱已锁定，请先解锁再导入资料包');
      err.code = 'vault-locked';
      throw err;
    }
    const dir = await dialog.showOpenDialog(win, {
      title: tr('选择资料包恢复位置'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (dir.canceled || !dir.filePaths[0]) return { canceled: true };
    const title = path.basename(filePath).replace(/\.mocoword$/i, '') || 'MoCoWord';
    const workspace = await createProject({
      mode: 'normal',
      parentPath: dir.filePaths[0],
      name: title,
    });
    await manager.open(workspace.root);
  }
  const current = manager.require();
  const imported = await current.importDocumentBundle(filePath, {
    parent: payload.parent === undefined ? null : payload.parent,
    merge: payload.merge === true,
    mergeSuffix: tr('-moco导入'),
  });
  return { ...imported, workspace: current.getPublicState() };
});

wrap('importer:locations', async () =>
  importer.getImportLocations((name) => app.getPath(name))
);
wrap('importer:list-dir', async (dirPath) =>
  importer.listDirectory(typeof dirPath === 'string' ? dirPath : dirPath?.path)
);
wrap('importer:preview', async (payload) => {
  if (typeof payload === 'string') return importer.previewImportFile(payload, { addH1: true });
  const input = payload && typeof payload === 'object' ? payload : {};
  return importer.previewImportFile(input.path, { addH1: input.addH1 !== false });
});
wrap('importer:run', async (rawPayload) => {
  const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
  const current = manager.current;
  if (!current) {
    const err = new Error(manager.pendingVault || manager.lockedVault ? '保险箱已锁定，请先解锁再导入' : '请先打开并解锁加密保险箱');
    err.code = 'vault-locked';
    throw err;
  }
  if (current.type !== 'vault' || !current.keyHandle || !current.manifest) {
    const err = new Error('只支持将外部文档导入到已解锁的加密保险箱');
    err.code = 'vault-only';
    throw err;
  }
  if (current.readOnly) {
    const err = new Error('只读备份不能导入文档');
    err.code = 'read-only';
    throw err;
  }
  const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';
  const onProgress = jobId ? (info) => send('importer:progress', { jobId, ...info }) : null;
  return current.importExternalDocs({
    paths: payload.paths,
    targetType: payload.targetType,
    volumeId: payload.volumeId,
    addH1: payload.addH1,
    onProgress,
  });
});

wrap('doc:create', async (payload) => manager.require().createDoc(payload));
wrap('doc:create-folder', async (payload) => manager.require().createFolder(payload));
wrap('doc:create-volume', async (payload) => manager.require().createVolume(payload));
wrap('doc:rename', async (payload) => manager.require().renameEntry(payload));
wrap('doc:move', async (payload) => manager.require().moveDoc(payload));
wrap('doc:delete', async (payload) => manager.require().deleteEntry(payload));
wrap('doc:reorder-chapters', async (payload) =>
  manager.require().setManualOrder(payload?.orderedIds)
);
wrap('doc:move-chapter', async (payload) => manager.require().moveChapter(payload));
wrap('trash:list', async () => manager.require().listTrash());
wrap('trash:restore', async (payload) => manager.require().restoreTrash(payload));
wrap('trash:purge', async (payload) => manager.require().purgeTrash(payload));
wrap('trash:empty', async () => manager.require().emptyTrash());
wrap('recovery:write', async (payload) => manager.require().writeRecoveryDraft(payload));
wrap('recovery:clear', async (docId) => manager.require().clearRecovery(docId));
wrap('recovery:list', async () => manager.require().listRecovery());
wrap('recovery:read', async (docId) => manager.require().readRecovery(docId));
wrap('recovery:discard', async (docId) => manager.require().clearRecovery(docId));
wrap('recovery:restore-as-new', async (docId) =>
  manager.require().restoreRecoveryAsNew(docId)
);
wrap('text:preview', async (payload) =>
  runTextJob({ ...payload, action: 'find' }, { timeoutMs: 1500 })
);
wrap('text:replace', async (payload) =>
  runTextJob({ ...payload, action: 'replace' }, { timeoutMs: 1500 })
);
wrap('research:create', async (title) => manager.require().createResearchDoc(title));
wrap('research:set-default', async (docId) => manager.require().setDefaultResearch(docId));
wrap('research:set-volume', async (payload) =>
  manager.require().setVolumeResearch(payload.volumeId, payload.docId)
);

wrap('library:get', async () => manager.require().getLibrary());
wrap('library:create', async (payload) => manager.require().createEntity(payload));
wrap('library:archive', async (payload) => manager.require().archiveTerm(payload));
wrap('library:update', async (payload) => manager.require().updateEntity(payload));
wrap('library:merge', async (payload) => manager.require().mergeEntities(payload));
wrap('library:occurrences', async (payload) => manager.require().getOccurrences(payload));

wrap('notes:create', async (payload) => manager.require().createNote(payload));
wrap('notes:update', async (payload) => manager.require().updateNote(payload));
wrap('notes:delete', async (noteId) => manager.require().deleteNote(noteId));

wrap('versions:list', async (docId) => manager.require().listVersions(docId));
wrap('versions:save', async (payload) => manager.require().createVersion(payload.docId, payload));
wrap('versions:get', async (payload) =>
  manager.require().getVersion(payload.docId, payload.revId)
);
wrap('versions:restore', async (payload) =>
  manager.require().restoreVersion(payload.docId, payload.revId)
);

wrap('search:run', async (payload) => manager.require().search(payload));
wrap('markdown:render', async (content) => ({ html: await renderMarkdown(content) }));
wrap('thesaurus:lookup', async (word) => {
  const settings = await settingsStore.load();
  const value = String(word || '');
  const isZh = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(value);
  const packId = isZh ? settings.thesaurus.zhPackId : settings.thesaurus.enPackId;
  const builtinId = isZh ? 'cemo-zh' : 'wordnet';
  if (packId && packId !== builtinId) {
    const pack = await dictionaryManager.getPack(packId);
    if (pack) return dictionaryManager.lookupExternal(value, pack);
    return { ...(await thesaurus.lookup(value)), fallback: true, requestedPackId: packId };
  }
  return thesaurus.lookup(value);
});
wrap('thesaurus:packs', async () => {
  const settings = await settingsStore.load();
  return {
    packs: await dictionaryManager.listPacks(),
    activeZh: settings.thesaurus.zhPackId,
    activeEn: settings.thesaurus.enPackId,
  };
});
wrap('thesaurus:set-pack', async (payload = {}) => {
  const packs = await dictionaryManager.listPacks();
  const pack = packs.find((item) => item.id === payload.id);
  if (!pack) throw new Error('词库不存在');
  const settings = await settingsStore.load();
  if ((pack.language || 'zh') === 'en') settings.thesaurus.enPackId = pack.id;
  else settings.thesaurus.zhPackId = pack.id;
  const saved = await settingsStore.save(settings);
  return { settings: saved, ...(await wrapPackList()) };
});
wrap('thesaurus:import-pack', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('导入近义词词库'),
    properties: ['openFile'],
    filters: [
      { name: tr('词库文件（JSON / CSV / TXT）'), extensions: ['json', 'csv', 'txt'] },
      { name: tr('所有文件'), extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const pack = await dictionaryManager.importFromFile(result.filePaths[0]);
  const settings = await settingsStore.load();
  if ((pack.language || 'zh') === 'en') settings.thesaurus.enPackId = pack.id;
  else settings.thesaurus.zhPackId = pack.id;
  await settingsStore.save(settings);
  return { pack, ...(await wrapPackList()) };
});
wrap('thesaurus:remove-pack', async (id) => {
  if (!id || id === 'cemo-zh' || id === 'wordnet') throw new Error('内置词库不可删除');
  await dictionaryManager.removePack(id);
  const settings = await settingsStore.load();
  if (settings.thesaurus.zhPackId === id) settings.thesaurus.zhPackId = 'cemo-zh';
  if (settings.thesaurus.enPackId === id) settings.thesaurus.enPackId = 'wordnet';
  await settingsStore.save(settings);
  return await wrapPackList();
});

async function wrapPackList() {
  const settings = await settingsStore.load();
  return {
    packs: await dictionaryManager.listPacks(),
    activeZh: settings.thesaurus.zhPackId,
    activeEn: settings.thesaurus.enPackId,
  };
}
const activeExportJobs = new Map();
wrap('export:preflight', async (payload) =>
  preflightExport({ workspace: manager.require(), payload })
);
wrap('export:run', async (payload = {}) => {
  const current = manager.require();
  const jobId = String(payload.jobId || `job-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const token = { cancelled: false };
  activeExportJobs.set(jobId, token);
  const onProgress = (info) => send('export:progress', { jobId, ...info });
  try {
    return await runExport({
      win,
      workspace: current,
      payload,
      onProgress,
      isCancelled: () => token.cancelled,
    });
  } finally {
    activeExportJobs.delete(jobId);
  }
});
wrap('export:cancel', async (jobId) => {
  const token = activeExportJobs.get(String(jobId || ''));
  if (token) token.cancelled = true;
  return { ok: Boolean(token), jobId };
});

wrap('window:set-titlebar', async (payload) => {
  if (process.platform === 'win32' && win) {
    try {
      win.setTitleBarOverlay({
        color: payload.color || '#101317',
        symbolColor: payload.symbolColor || '#b9b1a4',
        height: 46,
      });
      if (payload.color) win.setBackgroundColor(payload.color);
    } catch (_) {
      
    }
  }
  return { ok: true };
});
wrap('access:watch-info', async () => accessWatchInfo());
wrap('associations:open-settings', async () => {
  if (process.platform === 'win32') {
    await shell.openExternal('ms-settings:defaultapps');
  }
  return { ok: true };
});
wrap('window:set-zoom', async (factor) => setZoom(factor));
wrap('privacy:content-protection', async (enabled) => {
  if (win) win.setContentProtection(enabled === true);
  return { ok: true };
});
wrap('app:flush-now', async () => ({ ok: true }));
wrap('shell:show-file', async (filePath) => {
  if (typeof filePath !== 'string' || !filePath) throw new Error('路径为空');
  shell.showItemInFolder(filePath);
  return { ok: true };
});
wrap('shell:open-external', async (rawUrl) => {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_) {
    const err = new Error('链接格式无效');
    err.code = 'invalid-url';
    throw err;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('只支持打开 http / https 网页链接');
    err.code = 'invalid-url';
    throw err;
  }
  await shell.openExternal(parsed.href);
  return { ok: true };
});

const MENTION_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif']);
const MENTION_IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};
const MENTION_TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.text', '.json', '.jsonc', '.csv', '.tsv', '.log',
  '.ini', '.cfg', '.conf', '.xml', '.yaml', '.yml', '.html', '.htm', '.css',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rs', '.go', '.java',
  '.c', '.h', '.cpp', '.hpp', '.sh', '.ps1', '.bat', '.sql', '.toml', '.env',
]);
const MAX_MENTION_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_MENTION_IMAGE_BYTES = 12 * 1024 * 1024;
const mentionApprovedFiles = new Set();

wrap('mention:pick-file', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: tr('选择要提及的文件'),
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const filePath = path.resolve(result.filePaths[0]);
  mentionApprovedFiles.add(filePath);
  return { path: filePath, name: path.basename(filePath) };
});

wrap('mention:preview-file', async (fileUrl) => {
  if (typeof fileUrl !== 'string' || !/^file:/i.test(fileUrl)) {
    const err = new Error('文件路径无效');
    err.code = 'invalid-path';
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(fileUrl);
  } catch (_) {
    const err = new Error('文件路径无效');
    err.code = 'invalid-path';
    throw err;
  }
  if (parsed.protocol !== 'file:') {
    const err = new Error('文件路径无效');
    err.code = 'invalid-path';
    throw err;
  }
  let filePath;
  try {
    filePath = fileURLToPath(parsed);
  } catch (_) {
    const err = new Error('文件路径无效');
    err.code = 'invalid-path';
    throw err;
  }
  if (!path.isAbsolute(filePath)) {
    const err = new Error('文件路径无效');
    err.code = 'invalid-path';
    throw err;
  }
  if (!mentionApprovedFiles.has(filePath)) {
    const answer = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['取消', '打开'],
      defaultId: 1,
      cancelId: 0,
      title: tr('打开本地文件'),
      message: tr('文档里链接了一个本地文件，是否读取并预览？'),
      detail: filePath,
    });
    if (answer.response !== 1) return { canceled: true, path: filePath };
    mentionApprovedFiles.add(filePath);
  }
  const stat = await fsp.stat(filePath);
  if (!stat.isFile()) {
    const err = new Error('只能预览文件');
    err.code = 'invalid-path';
    throw err;
  }
  const ext = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath);
  if (MENTION_IMAGE_EXT.has(ext)) {
    if (stat.size > MAX_MENTION_IMAGE_BYTES) {
      return { kind: 'image', name, path: filePath, size: stat.size, tooLarge: true };
    }
    const buffer = await fsp.readFile(filePath);
    return {
      kind: 'image',
      name,
      path: filePath,
      size: stat.size,
      dataUrl: `data:${MENTION_IMAGE_MIME[ext] || 'image/png'};base64,${buffer.toString('base64')}`,
    };
  }
  if (MENTION_TEXT_EXT.has(ext)) {
    const length = Math.min(stat.size, MAX_MENTION_TEXT_BYTES);
    const handle = await fsp.open(filePath, 'r');
    let text = '';
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      text = buffer.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
    } finally {
      await handle.close();
    }
    return {
      kind: 'text',
      name,
      path: filePath,
      size: stat.size,
      ext,
      text,
      truncated: stat.size > MAX_MENTION_TEXT_BYTES,
    };
  }
  return { kind: 'other', name, path: filePath, size: stat.size, ext };
});
