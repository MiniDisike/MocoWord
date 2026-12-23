'use strict';



const fsp = require('fs').promises;
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { CODE_EXTS } = require('./util');

const execFileAsync = promisify(execFile);

const APP_KEY = 'MoCoWord';
const CAPABILITIES_KEY = `Software\\${APP_KEY}\\Capabilities`;
const REGISTERED_APPS_KEY = 'Software\\RegisteredApplications';

const PROG_IDS = {
  'Moke.Markdown': { label: 'MoCoWord Markdown 文档', icon: 'md.ico' },
  'Moke.Text': { label: 'MoCoWord 文本文档', icon: 'txt.ico' },
  'Moke.Code': { label: 'MoCoWord 代码文档', icon: 'code.ico' },
  'Moke.Word': { label: 'MoCoWord Word 文档', icon: 'doc.ico' },
};

const GROUPS = {
  md: { progId: 'Moke.Markdown', exts: ['.md'] },
  markdown: { progId: 'Moke.Markdown', exts: ['.markdown'] },
  txt: { progId: 'Moke.Text', exts: ['.txt'] },
  code: { progId: 'Moke.Code', exts: [...CODE_EXTS] },
  docx: { progId: 'Moke.Word', exts: ['.docx'] },
};


function buildPlan(associations = {}) {
  const enabledExts = new Map(); 
  const disabledExts = [];
  const activeProgIds = new Set();
  for (const [groupId, group] of Object.entries(GROUPS)) {
    const on = associations[groupId] === true;
    for (const ext of group.exts) {
      if (on) {
        enabledExts.set(ext, group.progId);
        activeProgIds.add(group.progId);
      } else {
        disabledExts.push({ ext, progId: group.progId });
      }
    }
  }
  return {
    anyEnabled: enabledExts.size > 0,
    enabledExts,
    disabledExts,
    activeProgIds: [...activeProgIds],
  };
}

function quoteExe(exePath) {
  return `"${exePath}" "%1"`;
}

async function reg(args, { ignoreErrors = true } = {}) {
  try {
    return await execFileAsync('reg', args, { windowsHide: true });
  } catch (err) {
    if (!ignoreErrors) throw err;
    return null;
  }
}


async function readDefaultValue(key) {
  const out = await reg(['query', key, '/ve'], { ignoreErrors: false }).catch(() => null);
  if (!out || !out.stdout) return null;
  const line = out.stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.startsWith('REG_') || /\sREG_[A-Z_]+\s/.test(item));
  if (!line) return null;
  const match = line.match(/REG_[A-Z_]+\s+(.*)$/);
  return match ? match[1].trim() : '';
}

async function ensureIcons(app) {
  const target = path.join(app.getPath('userData'), 'file-icons');
  await fsp.mkdir(target, { recursive: true });
  const source = path.join(__dirname, '..', 'assets', 'file-icons');
  for (const name of ['md.ico', 'txt.ico', 'code.ico', 'doc.ico']) {
    try {
      const data = await fsp.readFile(path.join(source, name));
      await fsp.writeFile(path.join(target, name), data);
    } catch (_) {
      
    }
  }
  return target;
}

function refreshShell() {
  execFile('ie4uinit.exe', ['-show'], { windowsHide: true }, () => {});
}


async function apply(settings, { app } = {}) {
  if (process.platform !== 'win32' || !app) return { supported: false, applied: false };
  
  if (app.isPackaged !== true) return { supported: true, applied: false, skipped: true };
  
  if (process.argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))) {
    return { supported: true, applied: false, skipped: true };
  }
  const associations = settings?.fileAssociations || {};
  const plan = buildPlan(associations);
  const exePath = app.getPath('exe');
  const iconsDir = await ensureIcons(app);

  
  for (const progId of plan.activeProgIds) {
    const meta = PROG_IDS[progId];
    const iconPath = path.join(iconsDir, meta.icon);
    await reg(['add', `HKCU\\Software\\Classes\\${progId}`, '/ve', '/t', 'REG_SZ', '/d', meta.label, '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${progId}\\DefaultIcon`, '/ve', '/t', 'REG_SZ', '/d', `"${iconPath}",0`, '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', quoteExe(exePath), '/f']);
  }

  
  for (const [ext, progId] of plan.enabledExts) {
    const extKey = `HKCU\\Software\\Classes\\${ext}`;
    await reg(['add', `${extKey}\\OpenWithProgids`, '/v', progId, '/t', 'REG_NONE', '/f']);
    const current = (await readDefaultValue(extKey)) || '';
    if (!current || Object.prototype.hasOwnProperty.call(PROG_IDS, current)) {
      await reg(['add', extKey, '/ve', '/t', 'REG_SZ', '/d', progId, '/f']);
    }
    await reg(['add', `HKCU\\${CAPABILITIES_KEY}\\FileAssociations`, '/v', ext, '/t', 'REG_SZ', '/d', progId, '/f']);
  }

  
  for (const { ext, progId } of plan.disabledExts) {
    const extKey = `HKCU\\Software\\Classes\\${ext}`;
    await reg(['delete', `${extKey}\\OpenWithProgids`, '/v', progId, '/f']);
    const current = await readDefaultValue(extKey);
    if (current === progId) await reg(['delete', extKey, '/ve', '/f']);
    await reg(['delete', `HKCU\\${CAPABILITIES_KEY}\\FileAssociations`, '/v', ext, '/f']);
  }

  
  for (const progId of Object.keys(PROG_IDS)) {
    if (plan.activeProgIds.includes(progId)) continue;
    await reg(['delete', `HKCU\\Software\\Classes\\${progId}`, '/f']);
  }

  
  if (plan.anyEnabled) {
    await reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationName', '/t', 'REG_SZ', '/d', 'MoCoWord', '/f']);
    await reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationDescription', '/t', 'REG_SZ', '/d', '本地优先的文档资料工作台', '/f']);
    await reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationIcon', '/t', 'REG_SZ', '/d', `"${exePath}",0`, '/f']);
    await reg(['add', `HKCU\\${REGISTERED_APPS_KEY}`, '/v', APP_KEY, '/t', 'REG_SZ', '/d', CAPABILITIES_KEY, '/f']);
  } else {
    await reg(['delete', `HKCU\\${REGISTERED_APPS_KEY}`, '/v', APP_KEY, '/f']);
    await reg(['delete', `HKCU\\${CAPABILITIES_KEY}`, '/f']);
  }

  refreshShell();
  return { supported: true, applied: true, enabled: plan.enabledExts.size };
}

module.exports = { apply, buildPlan, GROUPS, PROG_IDS };
