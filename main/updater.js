'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const REPO = 'MiniDisike/MocoWord';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const USER_AGENT = 'MoCoWord-Updater';


function parseVersion(value) {
  return String(value || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => parseInt(part, 10) || 0);
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function pickAsset(assets) {
  const zips = (Array.isArray(assets) ? assets : []).filter(
    (asset) => asset && asset.browser_download_url && /\.zip$/i.test(asset.name || '')
  );
  return (
    zips.find((asset) => /win64|win32-x64|win-x64/i.test(asset.name)) ||
    zips[0] ||
    null
  );
}

function validateAssetUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname !== 'github.com') return false;
    return parsed.pathname.startsWith(`/${REPO}/releases/download/`);
  } catch (_) {
    return false;
  }
}

function digestHex(digest) {
  const match = String(digest || '').match(/^sha256:([0-9a-f]{64})$/i);
  return match ? match[1].toLowerCase() : '';
}


async function check({ currentVersion, fetchImpl, timeoutMs = 15000 } = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch-unavailable' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(API_URL, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    const tag = String(data.tag_name || data.name || '').trim();
    const latestVersion = tag.replace(/^v/i, '');
    if (!latestVersion) return { ok: false, error: 'no-version' };
    const asset = pickAsset(data.assets);
    return {
      ok: true,
      currentVersion: String(currentVersion || ''),
      latestVersion,
      available: compareVersions(latestVersion, currentVersion) > 0,
      notes: String(data.body || ''),
      pageUrl: data.html_url || RELEASES_URL,
      asset: asset
        ? {
            name: asset.name,
            size: Number(asset.size) || 0,
            url: asset.browser_download_url,
            digest: digestHex(asset.digest),
          }
        : null,
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.name === 'AbortError' ? 'timeout' : ((err && err.message) || String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}


async function download({ asset, destDir, fetchImpl, onProgress } = {}) {
  if (!asset || !validateAssetUrl(asset.url)) throw new Error('更新下载地址无效');
  if (typeof fetchImpl !== 'function') throw new Error('网络组件不可用');
  const res = await fetchImpl(asset.url, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status}`);
  await fsp.mkdir(destDir, { recursive: true });
  const file = path.join(destDir, asset.name || 'update.zip');
  const tmp = `${file}.part`;
  const total = Number(asset.size) || Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  let received = 0;
  const out = fs.createWriteStream(tmp);
  const finished = new Promise((resolve, reject) => {
    out.on('error', reject);
    out.on('finish', resolve);
  });
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
      if (onProgress) onProgress({ phase: 'download', received, total });
    }
    out.end();
    await finished;
  } catch (err) {
    out.destroy();
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  const actual = hash.digest('hex');
  if (asset.digest && asset.digest !== actual) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw new Error('更新包校验失败（SHA-256 不匹配），已丢弃');
  }
  await fsp.rename(tmp, file);
  return { file, sha256: actual, size: received };
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function extract({ zipPath, destDir } = {}) {
  await fsp.mkdir(destDir, { recursive: true });
  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Expand-Archive -LiteralPath ${psQuote(zipPath)} -DestinationPath ${psQuote(destDir)} -Force`,
    ],
    { windowsHide: true }
  );
  return destDir;
}

function exeNameList(exeName) {
  const list = Array.isArray(exeName) ? exeName : [exeName || 'MoCoWord.exe'];
  return [...new Set(list.map((name) => String(name || '').toLowerCase()).filter(Boolean))];
}

async function findAppDir(root, exeName) {
  const targets = exeNameList(exeName);
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (depth > 4) continue;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    if (entries.some((entry) => entry.isFile() && targets.includes(entry.name.toLowerCase()))) return dir;
    for (const entry of entries) {
      if (entry.isDirectory()) queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  return null;
}

async function findExeName(dir, preferred = []) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir);
  } catch (_) {
    entries = [];
  }
  const exes = entries.filter(
    (name) => /\.exe$/i.test(name) && !/^electron\.exe$/i.test(name) && !/^unins/i.test(name)
  );
  for (const name of exeNameList(preferred)) {
    const hit = exes.find((exe) => exe.toLowerCase() === name);
    if (hit) return hit;
  }
  return exes[0] || 'MoCoWord.exe';
}


function helperScript() {
  return [
    'param([int]$AppPid, [string]$OldDir, [string]$NewDir, [string]$ExeName, [string]$LogFile)',
    '$ErrorActionPreference = "Stop"',
    'function Log($msg) { try { Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg) -Encoding UTF8 } catch {} }',
    'Log "helper start pid=$AppPid old=$OldDir new=$NewDir"',
    '$deadline = (Get-Date).AddMinutes(10)',
    'while ((Get-Date) -lt $deadline -and (Get-Process -Id $AppPid -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 500 }',
    'Start-Sleep -Milliseconds 800',
    '$parent = Split-Path -Parent $OldDir',
    '$leaf = Split-Path -Leaf $OldDir',
    'try {',
    '  Get-ChildItem -LiteralPath $parent -Directory -Filter ($leaf + ".old-*") -ErrorAction SilentlyContinue | ForEach-Object {',
    '    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue',
    '    Log ("cleaned stale backup " + $_.Name)',
    '  }',
    '} catch { Log ("stale cleanup failed: " + $_.Exception.Message) }',
    '$backup = $OldDir + ".old-" + (Get-Date -Format "yyyyMMddHHmmss")',
    'try {',
    '  if (Test-Path -LiteralPath $OldDir) {',
    '    Move-Item -LiteralPath $OldDir -Destination $backup -Force',
    '    Log "moved old -> $backup"',
    '  }',
    '  if (-not (Test-Path -LiteralPath $NewDir)) { throw "staged update missing: $NewDir" }',
    '  Copy-Item -LiteralPath $NewDir -Destination $OldDir -Recurse -Force',
    '  Log "copied new -> $OldDir"',
    '  Remove-Item -LiteralPath $NewDir -Recurse -Force -ErrorAction SilentlyContinue',
    '  Start-Process -FilePath (Join-Path $OldDir $ExeName)',
    '  Log "started app"',
    '  if (Test-Path -LiteralPath $backup) {',
    '    Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue',
    '    Log "removed backup"',
    '  }',
    '} catch {',
    '  Log ("failed: " + $_.Exception.Message)',
    '  try {',
    '    if ((Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $OldDir)) { Move-Item -LiteralPath $backup -Destination $OldDir -Force; Log "rolled back" }',
    '    if (Test-Path -LiteralPath $OldDir) { Start-Process -FilePath (Join-Path $OldDir $ExeName) }',
    '  } catch { Log ("rollback failed: " + $_.Exception.Message) }',
    '}',
    'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

function spawnInstaller({ appPid, oldDir, newDir, exeName, logFile }) {
  const scriptDir = path.dirname(logFile);
  fs.mkdirSync(scriptDir, { recursive: true });
  const scriptPath = path.join(scriptDir, `apply-update-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, helperScript(), 'utf8');
  // Launch through `cmd /c start`: a directly spawned detached powershell.exe
  // can be silently blocked (policy/AV) on some machines, which left updates
  // half-applied with no log at all.
  const child = spawn(
    'cmd.exe',
    [
      '/c',
      'start',
      '""',
      '/b',
      'powershell.exe',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      scriptPath,
      '-AppPid',
      String(appPid),
      '-OldDir',
      oldDir,
      '-NewDir',
      newDir,
      '-ExeName',
      exeName,
      '-LogFile',
      logFile,
    ],
    { detached: true, stdio: 'ignore', windowsHide: true }
  );
  child.on('error', () => {});
  child.unref();
  return { script: scriptPath, logFile };
}


async function install({ app, stagingDir, logDir } = {}) {
  if (!app) throw new Error('缺少应用信息');
  const exePath = app.getPath('exe');
  const oldDir = path.dirname(exePath);
  const currentExe = path.basename(exePath);
  const candidates = [...new Set([currentExe, 'MoCoWord.exe', 'MocoWord.exe', '墨刻.exe'].filter(Boolean))];
  const appDir = await findAppDir(stagingDir, candidates);
  if (!appDir) throw new Error('更新包里没有找到应用程序');
  if (path.resolve(appDir) === path.resolve(oldDir)) throw new Error('更新包路径无效');
  const exeName = await findExeName(appDir, candidates);
  const logFile = path.join(logDir || path.join(app.getPath('userData'), 'updates'), 'update.log');
  return spawnInstaller({ appPid: process.pid, oldDir, newDir: appDir, exeName, logFile });
}

/* ---------- 下载状态持久化（跨重启记住“已下载待安装”） ---------- */

function stateFile(userData) {
  return path.join(userData, 'updates', 'update-state.json');
}

function readUpdateState(userData) {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(userData), 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch (_) {
    return null;
  }
}

function writeUpdateState(userData, state) {
  const file = stateFile(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = { ...state, attempts: Number(state.attempts) || 0, updatedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function clearUpdateState(userData) {
  try {
    fs.rmSync(stateFile(userData), { force: true });
  } catch (_) {
    
  }
}

function recordInstallAttempt(userData) {
  const state = readUpdateState(userData);
  if (!state) return null;
  state.attempts = (Number(state.attempts) || 0) + 1;
  return writeUpdateState(userData, state);
}

async function findPendingUpdate({ userData, currentVersion, exeCandidates } = {}) {
  if (!userData) return null;
  const state = readUpdateState(userData);
  if (!state || !state.version || !state.stagingDir) return null;
  if (compareVersions(state.version, currentVersion) <= 0) {
    clearUpdateState(userData);
    return null;
  }
  if (!fs.existsSync(state.stagingDir)) {
    clearUpdateState(userData);
    return null;
  }
  const appDir = await findAppDir(state.stagingDir, exeCandidates || undefined);
  if (!appDir) {
    clearUpdateState(userData);
    return null;
  }
  return {
    ...state,
    appDir,
    logFile: path.join(userData, 'updates', 'update.log'),
  };
}

/* 读取某个安装目录里 app.asar 的 package.json 版本号（用于判断快捷方式是否过期） */
function readPackagedVersion(exePath) {
  let fd = null;
  try {
    const asar = path.join(path.dirname(exePath), 'resources', 'app.asar');
    fd = fs.openSync(asar, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const jsonSize = head.readUInt32LE(12);
    const json = Buffer.alloc(jsonSize);
    fs.readSync(fd, json, 0, jsonSize, 16);
    const header = JSON.parse(json.toString('utf8'));
    const pkg = header.files && header.files['package.json'];
    if (!pkg) return '';
    const buf = Buffer.alloc(Number(pkg.size) || 0);
    fs.readSync(fd, buf, 0, buf.length, 8 + headerSize + Number(pkg.offset));
    return String(JSON.parse(buf.toString('utf8')).version || '');
  } catch (_) {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        
      }
    }
  }
}

module.exports = {
  REPO,
  API_URL,
  RELEASES_URL,
  parseVersion,
  compareVersions,
  pickAsset,
  validateAssetUrl,
  digestHex,
  check,
  download,
  extract,
  findAppDir,
  findExeName,
  install,
  helperScript,
  stateFile,
  readUpdateState,
  writeUpdateState,
  clearUpdateState,
  recordInstallAttempt,
  findPendingUpdate,
  readPackagedVersion,
};
