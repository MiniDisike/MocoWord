'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const MARKER_NAME = 'desktop-shortcut.json';


function markerPath(userData) {
  return path.join(userData, MARKER_NAME);
}

function shortcutPath(desktop, name) {
  return path.join(desktop, `${name || 'MoCoWord'}.lnk`);
}

function hasMarker(userData) {
  try {
    fs.accessSync(markerPath(userData));
    return true;
  } catch (_) {
    return false;
  }
}

function readMarker(userData) {
  try {
    return JSON.parse(fs.readFileSync(markerPath(userData), 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeMarker(userData, info) {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(
    markerPath(userData),
    JSON.stringify({ ...info, at: new Date().toISOString() }, null, 2)
  );
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function createShortcut({ exePath, lnkPath }) {
  const script = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$sc = $ws.CreateShortcut(${psQuote(lnkPath)})`,
    `$sc.TargetPath = ${psQuote(exePath)}`,
    `$sc.WorkingDirectory = ${psQuote(path.dirname(exePath))}`,
    `$sc.IconLocation = ${psQuote(`${exePath},0`)}`,
    '$sc.Save()',
  ].join('; ');
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true }
  );
  return lnkPath;
}


const updater = require('./updater');


async function readShortcutTarget(lnkPath) {
  try {
    const script = [
      '$ws = New-Object -ComObject WScript.Shell',
      `$sc = $ws.CreateShortcut(${psQuote(lnkPath)})`,
      '$sc.TargetPath',
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, encoding: 'utf8' }
    );
    return String(stdout || '').trim();
  } catch (_) {
    return '';
  }
}


async function ensure(app) {
  if (process.platform !== 'win32' || !app) return { supported: false, created: false };
  if (app.isPackaged !== true) return { supported: true, created: false, skipped: 'dev' };
  if (process.argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))) {
    return { supported: true, created: false, skipped: 'user-data-dir' };
  }
  const userData = app.getPath('userData');
  const name = (typeof app.getName === 'function' && app.getName()) || 'MoCoWord';
  const lnkPath = shortcutPath(app.getPath('desktop'), name);

  if (!hasMarker(userData)) {
    if (fs.existsSync(lnkPath)) {
      writeMarker(userData, { shortcut: lnkPath, created: false, reason: 'exists' });
      return { supported: true, created: false, skipped: 'exists' };
    }
    try {
      await createShortcut({ exePath: app.getPath('exe'), lnkPath });
    } catch (err) {
      return { supported: true, created: false, error: err && err.message };
    }
    writeMarker(userData, { shortcut: lnkPath, created: true, target: app.getPath('exe') });
    return { supported: true, created: true, shortcut: lnkPath };
  }

  const marker = readMarker(userData) || {};
  const existing = marker.shortcut || lnkPath;
  // 用户手动删除过快捷方式就不重建。
  if (!fs.existsSync(existing)) return { supported: true, created: false, skipped: 'already-handled' };

  const current = app.getPath('exe');
  let target = typeof marker.target === 'string' && marker.target ? marker.target : '';
  if (!target) {
    target = await readShortcutTarget(existing);
    if (target) writeMarker(userData, { ...marker, shortcut: existing, target });
  }
  if (!target || path.resolve(target) === path.resolve(current)) {
    return { supported: true, created: false, skipped: 'already-handled' };
  }

  // 快捷方式指向别的（通常是旧的）安装：仅当目标不存在或比当前运行版本旧时才改指当前程序。
  const targetExists = fs.existsSync(target);
  const targetVersion = targetExists ? updater.readPackagedVersion(target) : '';
  const currentVersion = updater.readPackagedVersion(current);
  const stale =
    !targetExists ||
    (!!targetVersion && !!currentVersion && updater.compareVersions(targetVersion, currentVersion) < 0);
  if (!stale) return { supported: true, created: false, skipped: 'already-handled' };

  try {
    await createShortcut({ exePath: current, lnkPath: existing });
  } catch (err) {
    return { supported: true, created: false, skipped: 'repair-failed', error: err && err.message };
  }
  writeMarker(userData, { ...marker, shortcut: existing, target: current, repaired: true });
  return { supported: true, created: false, repaired: true, shortcut: existing };
}

module.exports = { ensure, hasMarker, readMarker, markerPath, shortcutPath, createShortcut, readShortcutTarget };
