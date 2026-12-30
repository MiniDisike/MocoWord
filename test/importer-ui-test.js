'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const iconv = require('iconv-lite');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');
const { ACCESS_CANARIES } = require('../main/access-watch');
const vaultCrypto = require('../main/crypto');

const PROJECT_ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(
    os.tmpdir(),
    `inkwell-ui-import-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
  );
}

async function findPage(port, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {
      
    }
    await sleep(250);
  }
  throw new Error('Electron 调试页面在超时前没有出现');
}

async function launch(port, userData) {
  const child = spawn(
    electronPath,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
    { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  child.stdout.on('data', (data) => {
    output += String(data);
  });
  child.stderr.on('data', (data) => {
    output += String(data);
  });
  const page = await findPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const logs = [];
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const callId = ++id;
      pending.set(callId, { resolve, reject });
      ws.send(JSON.stringify({ id: callId, method, params }));
    });
  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const item = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) item.reject(new Error(JSON.stringify(data.error)));
      else item.resolve(data.result);
      return;
    }
    if (data.method === 'Runtime.exceptionThrown') {
      const details = data.params.exceptionDetails;
      errors.push(`${details.text} ${details.exception?.description || ''}`);
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      logs.push(data.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
    if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') {
      logs.push(data.params.entry.text);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `EVAL-EXCEPTION: ${result.exceptionDetails.text} ${
          result.exceptionDetails.exception?.description || ''
        }`
      );
    }
    return result.result?.value;
  };
  const waitFor = async (expression, timeoutMs = 10000, label = expression) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch (_) {
        
      }
      await sleep(120);
    }
    throw new Error(`等待超时：${label}`);
  };
  const rectOf = async (selector) => {
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!rect) throw new Error(`找不到可见元素：${selector}`);
    return rect;
  };
  const mouse = async (type, x, y, button = 'left', clickCount = 1) => {
    await send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button,
      clickCount,
      buttons: type === 'mouseMoved' ? 0 : button === 'left' ? 1 : button === 'right' ? 2 : 0,
    });
  };
  const click = async (selector, { button = 'left' } = {}) => {
    const rect = await rectOf(selector);
    await mouse('mouseMoved', rect.x, rect.y, 'none');
    await mouse('mousePressed', rect.x, rect.y, button, 1);
    await mouse('mouseReleased', rect.x, rect.y, button, 1);
    await sleep(220);
  };
  const clickText = async (selector, text, { contains = true, last = false } = {}) => {
    const found = await evaluate(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const matches = items.filter((el) => {
        const value = (el.textContent || '').trim();
        return ${contains ? 'value.includes(' + JSON.stringify(text) + ')' : 'value === ' + JSON.stringify(text)};
      });
      const el = ${last ? 'matches[matches.length - 1]' : 'matches[0]'};
      if (!el) return false;
      document.querySelectorAll('[data-ui-click]').forEach((n) => n.removeAttribute('data-ui-click'));
      el.setAttribute('data-ui-click', '1');
      return true;
    })()`);
    if (!found) throw new Error(`找不到文字按钮：${text}（${selector}）`);
    await click('[data-ui-click="1"]');
    await evaluate(`document.querySelector('[data-ui-click="1"]')?.removeAttribute('data-ui-click')`);
  };
  const fill = async (selector, value) => {
    await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(100);
  };
  const pressKey = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
    if (key === 'Enter') {
      await send('Input.dispatchKeyEvent', { type: 'char', text: '\r' });
    }
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
    await sleep(120);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOTS, name);
    await fsp.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${file}`);
    return file;
  };
  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(320);
  };
  const clearViewport = async () => {
    await send('Emulation.clearDeviceMetricsOverride');
    await sleep(220);
  };
  return {
    child,
    ws,
    send,
    evaluate,
    waitFor,
    click,
    clickText,
    fill,
    pressKey,
    screenshot,
    setViewport,
    clearViewport,
    errors,
    logs,
    output: () => output,
  };
}

async function closeApp(app) {
  try {
    await app.evaluate('window.close()');
  } catch (_) {
    
  }
  const started = Date.now();
  while (Date.now() - started < 5000) {
    if (app.child.exitCode !== null) break;
    await sleep(200);
  }
  if (app.child.exitCode === null) {
    await new Promise((resolve) => execFile('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], () => resolve()));
    await sleep(900);
  }
  try {
    app.ws.close();
  } catch (_) {
    
  }
}

async function removeDirWithRetry(dir) {
  for (let i = 0; i < 15; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return true;
    } catch (_) {
      await sleep(350);
    }
  }
  console.warn(`cleanup warning: 无法删除临时目录 ${dir}`);
  return false;
}

async function domClickLastModalButton(app, text) {
  const clicked = await app.evaluate(`(() => {
    const modals = [...document.querySelectorAll('#modal-root .modal-backdrop')];
    const last = modals[modals.length - 1];
    if (!last) return false;
    const button = [...last.querySelectorAll('.modal-foot button')].find(
      (el) => (el.textContent || '').trim() === ${JSON.stringify(text)}
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(clicked, `找不到弹窗按钮：${text}`);
  await sleep(320);
}

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  await walk(root);
  return out;
}

function decryptVaultManifest(root, password) {
  const header = JSON.parse(fs.readFileSync(path.join(root, '.inkwell', 'vault.json'), 'utf8'));
  const env = JSON.parse(fs.readFileSync(path.join(root, '.inkwell', 'manifest.enc'), 'utf8'));
  const key = vaultCrypto.keyFromHeader(password, header);
  const manifest = vaultCrypto.decryptJson(key, env, `manifest:${header.vaultId || root}`);
  vaultCrypto.wipe(key);
  return manifest;
}

async function assertVaultCiphertextOnly(root, markers, password, manifestForbidden = []) {
  const files = await walkFiles(root);
  const accessCanaries = new Set(ACCESS_CANARIES);
  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    // 外部访问监控会在保险箱内外放置随机字节诱饵文件；它们不含用户内容，
    // 但其余文件仍必须严格位于 .inkwell/ 且为密文。
    const isAccessCanary = accessCanaries.has(rel);
    if (!isAccessCanary) {
      assert(rel.startsWith('.inkwell/'), `保险箱顶层出现明文文件：${rel}`);
      assert(rel === '.inkwell/vault.json' || rel.endsWith('.enc'), `保险箱内出现非密文文件：${rel}`);
      assert(!/\.(md|markdown|txt|tmp)$/i.test(rel), `保险箱内出现明文/临时文件：${rel}`);
    }
    const bytes = await fsp.readFile(abs);
    for (const marker of markers) {
      assert(!bytes.includes(Buffer.from(marker, 'utf8')), `保险箱磁盘泄露明文「${marker}」：${rel}`);
      assert(!bytes.includes(iconv.encode(marker, 'gb18030')), `保险箱磁盘泄露 GBK 明文「${marker}」：${rel}`);
    }
  }
  const manifest = decryptVaultManifest(root, password);
  const json = JSON.stringify(manifest);
  for (const marker of manifestForbidden) {
    if (marker && marker.length >= 3) assert(!json.includes(marker), `manifest 泄露来源信息「${marker}」`);
  }
  return { files: files.length, manifest };
}



async function prepareData(base) {
  const password = 'correct horse battery';
  const normal = await createProject({ mode: 'normal', parentPath: base, name: '普通 UI 工作区' });
  const vault = await createProject({ mode: 'vault', parentPath: base, name: '导入 UI 保险箱', password });
  const vol1 = vault.manifest.volumes[0];
  const vol2 = (await vault.createVolume({ name: '第二卷' })).volume;
  const vaultRoot = vault.root;

  const src = path.join(base, '导入源 目录');
  const sub = path.join(src, '子目录');
  await fsp.mkdir(sub, { recursive: true });
  const write = async (name, data, dir = src) => {
    const full = path.join(dir, name);
    await fsp.writeFile(full, data);
    return full;
  };
  const text = {
    kaipian: '这是开篇的正文，来自外部文件。\r\n第二行。\r\n',
    gbk: '设定：雾港位于北境。\r\n第二行内容。',
    existing: '# 已有标题\n\n正文保持不变。\n',
    xss: '<img src=x onerror="window.__inkXss=1">\n\n没有标题的富文本。\n',
    tempFail: '临时失败文档。\n',
    sub: '# 秘密章节\n\n子目录内容。\n',
  };
  await write('开篇.md', Buffer.from(text.kaipian, 'utf8'));
  await write('设定笔记.txt', iconv.encode(text.gbk, 'gb18030'));
  await write('已有标题.md', Buffer.from(text.existing, 'utf8'));
  await write('xss.md', Buffer.from(text.xss, 'utf8'));
  await write('临时失败.md', Buffer.from(text.tempFail, 'utf8'));
  await write('资料.docx', Buffer.from('PK\x03\x04docx-dummy'));
  await write('网页.html', Buffer.from('<html><body>dummy</body></html>'));
  await write('手册.pdf', Buffer.from('%PDF-1.4 dummy'));
  await write('二进制.txt', Buffer.from([0x00, 0x01, 0x02, 0x41, 0x00, 0x00, 0x62]));
  await write('.hidden-import.md', Buffer.from('# 隐藏文件\n', 'utf8'));
  await write('秘密章节.md', Buffer.from(text.sub, 'utf8'), sub);

  const backupsDir = path.join(base, 'backups');
  await fsp.mkdir(backupsDir, { recursive: true });
  return {
    password,
    normalRoot: normal.root,
    vaultRoot,
    vol1Id: vol1.id,
    vol2Id: vol2.id,
    srcDir: src,
    subDir: sub,
    backupsDir,
    text,
    originalFiles: {
      '开篇.md': fs.readFileSync(path.join(src, '开篇.md')),
      '设定笔记.txt': fs.readFileSync(path.join(src, '设定笔记.txt')),
      '已有标题.md': fs.readFileSync(path.join(src, '已有标题.md')),
      'xss.md': fs.readFileSync(path.join(src, 'xss.md')),
      '子目录/秘密章节.md': fs.readFileSync(path.join(sub, '秘密章节.md')),
    },
  };
}



function submitAddress(app, value) {
  return (async () => {
    await app.fill('#imp-address', value);
    await app.evaluate("document.querySelector('.imp-address-form').requestSubmit()");
    await sleep(220);
  })();
}

async function markRow(app, name, part = '.imp-cell-name') {
  const ok = await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.imp-row')];
    const row = rows.find((r) => (r.querySelector('.imp-cell-name')?.textContent || '') === ${JSON.stringify(name)});
    if (!row) return false;
    const target = row.querySelector(${JSON.stringify(part)});
    if (!target) return false;
    document.querySelectorAll('[data-ui-click]').forEach((n) => n.removeAttribute('data-ui-click'));
    target.setAttribute('data-ui-click', '1');
    return true;
  })()`);
  assert(ok, `找不到文件行/部件：${name} ${part}`);
  await app.click('[data-ui-click="1"]');
  await sleep(180);
}

async function waitModalLoaded(app) {
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent === '导入文档到保险箱'", 6000, '导入弹窗出现');
  await app.waitFor(
    "!!document.querySelector('#imp-address') && document.querySelector('#imp-address').value.length > 0 && document.querySelectorAll('.imp-side-btn').length >= 1 && !document.querySelector('.imp-list-status')?.textContent.includes('正在读取')",
    10000,
    '弹窗初始位置加载完成'
  );
}

async function waitRows(app, predicateExpr, label) {
  await app.waitFor(`(() => { const rows = [...document.querySelectorAll('.imp-row')]; return rows.length > 0 && (${predicateExpr}); })()`, 8000, label);
}

async function measureModal(app) {
  return app.evaluate(`(() => {
    const modal = document.querySelector('.modal.importer');
    if (!modal) return null;
    const r = modal.getBoundingClientRect();
    const body = modal.querySelector('.modal-body');
    const main = modal.querySelector('.importer-main');
    const list = modal.querySelector('.imp-list-scroll');
    const side = modal.querySelector('.importer-side');
    const right = modal.querySelector('.importer-right');
    const listPane = modal.querySelector('.importer-listpane');
    const foot = modal.querySelector('.modal-foot');
    const sr = side.getBoundingClientRect();
    const rr = right.getBoundingClientRect();
    const lr = listPane.getBoundingClientRect();
    const fr = foot ? foot.getBoundingClientRect() : { top: 0, bottom: 0, left: 0, right: 0 };
    const impBtn = foot ? foot.querySelector('button.btn-primary') : null;
    const br = impBtn ? impBtn.getBoundingClientRect() : { top: 0, bottom: 0, left: 0, right: 0, width: 0 };
    return {
      footTop: fr.top,
      footBottom: fr.bottom,
      footLeft: fr.left,
      footRight: fr.right,
      importBtnTop: br.top,
      importBtnBottom: br.bottom,
      importBtnLeft: br.left,
      importBtnRight: br.right,
      vw: window.innerWidth,
      vh: window.innerHeight,
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      bodyScrollW: body.scrollWidth,
      bodyClientW: body.clientWidth,
      mainScrollW: main.scrollWidth,
      mainClientW: main.clientWidth,
      listScrollW: list.scrollWidth,
      listClientW: list.clientWidth,
      sideFlex: getComputedStyle(side).flexDirection,
      sideWidth: sr.width,
      sideTop: sr.top,
      sideRight: sr.right,
      listTop: lr.top,
      listBottom: lr.bottom,
      rightTop: rr.top,
      rightLeft: rr.left,
      rightWidth: rr.width,
      rightHeight: rr.height,
    };
  })()`);
}

function assertNoOverflow(m, label) {
  assert(m, `${label}: modal measured`);
  assert(m.left >= -1 && m.right <= m.vw + 1, `${label}: modal horizontal within viewport (${m.left}..${m.right} of ${m.vw})`);
  assert(m.top >= -1 && m.bottom <= m.vh + 1, `${label}: modal vertical within viewport (${m.top}..${m.bottom} of ${m.vh})`);
  assert(m.docScrollW <= m.docClientW + 1, `${label}: page has no horizontal overflow (${m.docScrollW} > ${m.docClientW})`);
  assert(m.bodyScrollW <= m.bodyClientW + 1, `${label}: modal body has no horizontal overflow (${m.bodyScrollW} > ${m.bodyClientW})`);
  assert(m.mainScrollW <= m.mainClientW + 1, `${label}: modal main has no horizontal overflow (${m.mainScrollW} > ${m.mainClientW})`);
  assert(m.listScrollW <= m.listClientW + 1, `${label}: file list has no horizontal overflow (${m.listScrollW} > ${m.listClientW})`);
  assert(m.footTop >= m.top && m.footBottom <= m.bottom + 1, `${label}: modal footer stays inside modal (${m.footTop}..${m.footBottom} in ${m.top}..${m.bottom})`);
  assert(m.importBtnTop >= m.footTop - 1 && m.importBtnBottom <= m.footBottom + 1, `${label}: import button inside footer`);
  assert(m.importBtnLeft >= m.left && m.importBtnRight <= m.right + 1, `${label}: import button horizontal within modal`);
}



async function phaseWelcomeAndNormal(app, data) {
  console.log('--- phase 1: welcome / normal workspace (no import entry) ---');
  await app.waitFor("typeof window.applyWorkspace === 'function'", 12000, 'renderer ready');
  await app.setViewport(1440, 900);

  assert.strictEqual(await app.evaluate("document.querySelector('#btn-import-docs').hidden"), true, 'welcome: sidebar import hidden');
  assert.strictEqual(await app.evaluate("document.querySelector('#btn-security-import').hidden"), true, 'welcome: security import hidden');
  const noSession = await app.evaluate(
    `window.ink.importDocuments({ paths: [${JSON.stringify(path.join(data.srcDir, '开篇.md'))}], targetType: 'chapter', volumeId: ${JSON.stringify(data.vol2Id)} })`
  );
  assert(noSession.error, 'import without session rejected');
  assert(/保险箱/.test(noSession.message), `no-session message: ${noSession.message}`);

  const opened = await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.normalRoot)});
    if (result.error) throw new Error(result.message);
    window.applyWorkspace(result);
    return result.name;
  })()`);
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('普通 UI 工作区')", 8000);
  assert.strictEqual(await app.evaluate("document.querySelector('#btn-import-docs').hidden"), true, 'normal: sidebar import hidden');
  assert.strictEqual(await app.evaluate("document.querySelector('#btn-import-docs').offsetParent === null"), true, 'normal: sidebar import not visible');
  await app.evaluate("window.showInspector('security')");
  await app.waitFor("document.querySelector('#insp-security:not([hidden])')", 4000);
  assert.strictEqual(await app.evaluate("document.querySelector('#btn-security-import').hidden"), true, 'normal: security import hidden');
  
  await app.evaluate("window.openDoc(Object.values(state.docs).find((d) => d.type === 'chapter').id)");
  await app.waitFor("!!window.activeTab()", 5000);
  await app.evaluate("document.querySelector('#btn-more-doc').click()");
  const menuText = await app.evaluate("document.querySelector('#context-menu').innerText || ''");
  assert(!menuText.includes('导入外部文档'), 'normal: more-menu has no import entry');
  await app.evaluate('window.hideContextMenu()');
  const normalReject = await app.evaluate(
    `window.ink.importDocuments({ paths: [${JSON.stringify(path.join(data.srcDir, '开篇.md'))}], targetType: 'chapter', volumeId: ${JSON.stringify(data.vol2Id)} })`
  );
  assert(normalReject.error, 'normal workspace IPC import rejected');
  assert(/保险箱/.test(normalReject.message), `normal reject message: ${normalReject.message}`);
  await app.evaluate('window.toggleInspector(false)');
}



async function phaseUnlockVault(app, data) {
  console.log('--- phase 2: locked vault / unlock / entries ---');
  const opened = await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.vaultRoot)});
    if (result.error) return result;
    await window.handleWorkspaceResult(result);
    return { ...result, handled: true };
  })()`);
  assert(opened.locked, 'vault opens locked');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('解锁保险箱')", 5000, 'unlock modal');
  const lockedReject = await app.evaluate(
    `window.ink.importDocuments({ paths: [${JSON.stringify(path.join(data.srcDir, '开篇.md'))}], targetType: 'chapter', volumeId: ${JSON.stringify(data.vol2Id)} })`
  );
  assert(lockedReject.error, 'locked vault import rejected');
  assert(/解锁|保险箱/.test(lockedReject.message), `locked message: ${lockedReject.message}`);

  await app.evaluate(`(() => {
    const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
    const input = modal.querySelector('input[type=password]');
    input.value = ${JSON.stringify(data.password)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await domClickLastModalButton(app, '解锁');
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('导入 UI 保险箱')", 10000, 'vault unlocked');
  await app.waitFor("!!window.activeTab()", 8000, 'vault initial doc opened');

  const entry = await app.evaluate(`(() => {
    const sidebar = document.querySelector('#btn-import-docs');
    const r = sidebar.getBoundingClientRect();
    return { hidden: sidebar.hidden, text: sidebar.textContent.trim(), disabled: sidebar.disabled, visible: r.width > 0 && r.height > 0 };
  })()`);
  assert.strictEqual(entry.hidden, false, 'vault: sidebar import visible');
  assert.strictEqual(entry.visible, true, 'vault: sidebar import has size');
  assert.strictEqual(entry.text, '导入文档…');
  assert.strictEqual(entry.disabled, false);
  await app.evaluate("window.showInspector('security')");
  await app.waitFor("document.querySelector('#insp-security:not([hidden])')", 4000);
  const sec = await app.evaluate(`(() => {
    const btn = document.querySelector('#btn-security-import');
    const r = btn.getBoundingClientRect();
    return { hidden: btn.hidden, text: btn.textContent.trim(), disabled: btn.disabled, visible: r.width > 0 && r.height > 0 };
  })()`);
  assert.strictEqual(sec.hidden, false, 'vault: security import visible');
  assert.strictEqual(sec.visible, true);
  assert.strictEqual(sec.text, '导入外部文档…');
  assert.strictEqual(sec.disabled, false);
  await app.evaluate("document.querySelector('#btn-security-import').scrollIntoView({ block: 'center' })");
  await sleep(160);
  await app.screenshot('import-01-entry.png');
  await app.evaluate('window.toggleInspector(false)');
  await app.evaluate("document.querySelector('#insp-security').scrollTop = 0");
  await sleep(180);
}



async function phaseChapterImport(app, data) {
  console.log('--- phase 3: modal / browse / preview / chapter import ---');
  await app.click('#btn-import-docs');
  await waitModalLoaded(app);
  const basics = await app.evaluate(`(() => {
    const modal = document.querySelector('.modal.importer');
    const title = modal.querySelector('.modal-title').textContent.trim();
    const sub = modal.querySelector('.modal-sub').textContent.trim();
    const sideText = modal.querySelector('.importer-side').innerText;
    const vols = [...modal.querySelectorAll('#imp-volume option')].map((o) => ({ value: o.value, text: o.textContent }));
    const btn = [...modal.querySelectorAll('.modal-foot button')].pop();
    return {
      title, sub, sideText, vols,
      btnText: btn.textContent.trim(), btnDisabled: btn.disabled,
      addH1: modal.querySelector('#imp-add-h1').checked,
      radioChapter: modal.querySelector('#imp-settings input[type=radio][value=chapter]').checked,
      previewText: modal.querySelector('#imp-preview').innerText,
      headerCols: [...modal.querySelectorAll('.imp-list-head span')].map((s) => s.textContent),
    };
  })()`);
  assert.strictEqual(basics.title, '导入文档到保险箱');
  assert(basics.sub.includes('从本机选择 Markdown / TXT 文档') && basics.sub.includes('加密保存') && basics.sub.includes('源文件不会被修改或删除'), 'subtitle');
  assert(basics.sideText.includes('快速访问') && basics.sideText.includes('桌面') && basics.sideText.includes('此电脑'), 'sidebar quick access');
  if (process.platform === 'win32') assert(basics.sideText.includes('本地磁盘 (C:)'), 'sidebar drive C:');
  assert.deepStrictEqual(basics.vols.map((v) => v.text).sort(), ['第一卷', '第二卷'].sort(), 'volume options');
  assert.strictEqual(basics.btnDisabled, true, 'import disabled at 0 selected');
  assert.strictEqual(basics.btnText, '导入 0 篇到保险箱');
  assert.strictEqual(basics.addH1, true, 'addH1 default checked');
  assert.strictEqual(basics.radioChapter, true, 'chapter default');
  assert(basics.previewText.includes('选择要导入的文档'), 'preview guide');
  assert(basics.headerCols.join('|').includes('名称') && basics.headerCols.includes('修改时间') && basics.headerCols.includes('大小') && basics.headerCols.includes('类型'), 'list headers');

  
  let m = await measureModal(app);
  assertNoOverflow(m, '1440x900 initial');
  assert(m.sideWidth > 100 && m.sideWidth <= 170, `wide layout: sidebar is a left column (width=${m.sideWidth})`);
  await app.screenshot('import-02-modal-1440x900.png');

  
  await app.setViewport(1024, 700);
  m = await measureModal(app);
  assertNoOverflow(m, '1024x700');
  assert(m.rightWidth > 200, '1024x700: right panel visible');
  await app.screenshot('import-03-modal-1024x700.png');

  
  await app.setViewport(820, 700);
  m = await measureModal(app);
  assertNoOverflow(m, '820x700');
  assert.strictEqual(m.sideFlex, 'row', 'narrow layout: sidebar becomes horizontal strip');
  assert(m.sideWidth >= m.mainClientW - 2, `narrow layout: sidebar strip spans modal width (${m.sideWidth}/${m.mainClientW})`);
  assert(m.rightTop >= m.listBottom - 2, 'narrow layout: right panel stacked below file list');
  const sideOverflow = await app.evaluate(`(() => {
    const side = document.querySelector('.importer-side');
    return { ok: side.scrollWidth >= side.clientWidth, visible: side.getBoundingClientRect().height > 0 };
  })()`);
  assert(sideOverflow.visible, 'narrow: sidebar strip visible');
  await app.screenshot('import-04-modal-820x700.png');
  await app.evaluate("document.querySelector('.importer-main').scrollTop = document.querySelector('.importer-main').scrollHeight");
  await sleep(160);
  const panelVisible = await app.evaluate(`(() => {
    const r = document.querySelector('#imp-settings').getBoundingClientRect();
    return r.height > 0 && r.bottom <= window.innerHeight + 1 && r.top >= 0;
  })()`);
  assert(panelVisible, 'narrow: settings panel reachable by scrolling');
  await app.screenshot('import-04b-modal-820x700-panel.png');

  
  await app.setViewport(1440, 900);
  m = await measureModal(app);
  assertNoOverflow(m, 'restored 1440x900');
  assert(m.sideWidth > 100 && m.sideWidth <= 170, `restored wide layout: sidebar column (width=${m.sideWidth})`);

  
  const badPath = `C:\\不存在-MoCoWord导入-${Date.now()}`;
  await submitAddress(app, badPath);
  await app.waitFor("!document.querySelector('#imp-path-error').hidden", 5000, 'inline path error');
  const pathError = await app.evaluate("document.querySelector('#imp-path-error').textContent");
  assert(pathError.includes('文件夹不存在'), `inline path error text: ${pathError}`);
  assert.strictEqual(await app.evaluate("document.querySelectorAll('#modal-root .modal-backdrop').length"), 1, 'modal stays open after bad path');
  assert.strictEqual(await app.evaluate("document.querySelector('#imp-address').value"), badPath, 'address bar keeps typed invalid path');

  
  await app.fill('#imp-address', data.srcDir);
  await app.evaluate("document.querySelector('#imp-address').focus()");
  await app.pressKey('Enter', 'Enter', 13);
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", '源目录列表出现且文件夹在前');
  assert.strictEqual(await app.evaluate("document.querySelector('#imp-path-error').hidden"), true, 'path error cleared after valid dir');
  const addrAfter = await app.evaluate("document.querySelector('#imp-address').value");
  assert.strictEqual(path.resolve(addrAfter).toLowerCase(), path.resolve(data.srcDir).toLowerCase(), 'address bar synced');
  const listState = await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.imp-row')];
    return {
      names: rows.map((r) => r.querySelector('.imp-cell-name').textContent),
      firstIsDir: rows[0]?.classList.contains('is-dir'),
      unsupported: rows.filter((r) => r.classList.contains('is-unsupported')).map((r) => ({
        name: r.querySelector('.imp-cell-name').textContent,
        checkDisabled: r.querySelector('.imp-check')?.disabled === true,
        checkTitle: r.querySelector('.imp-check')?.title || '',
        type: r.querySelector('.imp-cell-type').textContent,
      })),
      supportedChecks: rows.filter((r) => r.classList.contains('is-supported')).every((r) => r.querySelector('.imp-check') && !r.querySelector('.imp-check').disabled),
      status: document.querySelector('.imp-list-status').textContent,
      truncatedHidden: document.querySelector('.imp-truncated').hidden,
    };
  })()`);
  assert.strictEqual(listState.firstIsDir, true, 'folders first');
  assert(listState.names.includes('开篇.md') && listState.names.includes('设定笔记.txt'));
  assert(!listState.names.includes('.hidden-import.md'), 'hidden file filtered');
  const unsupportedNames = listState.unsupported.map((u) => u.name).sort();
  assert.deepStrictEqual(unsupportedNames, ['手册.pdf', '网页.html', '资料.docx'].sort(), 'unsupported files listed greyed');
  for (const item of listState.unsupported) {
    assert.strictEqual(item.checkDisabled, true, `unsupported checkbox disabled: ${item.name}`);
    assert.strictEqual(item.checkTitle, '暂不支持，当前支持 Markdown / TXT');
    assert.strictEqual(item.type, '暂不支持');
  }
  assert.strictEqual(listState.supportedChecks, true, 'supported files selectable');
  assert(listState.status.includes('显示 10 项') && listState.status.includes('可导入 6 篇'), `list status: ${listState.status}`);
  assert.strictEqual(listState.truncatedHidden, true);

  
  assert.strictEqual(await app.evaluate("document.querySelector('#imp-only-supported').checked"), false);
  await app.evaluate("document.querySelector('#imp-only-supported').click()");
  await app.waitFor("document.querySelectorAll('.imp-row.is-unsupported').length === 0", 3000, 'filter hides unsupported');
  assert.strictEqual(await app.evaluate("document.querySelectorAll('.imp-row.is-dir').length"), 1, 'filter keeps folders');
  assert.strictEqual(await app.evaluate("document.querySelectorAll('.imp-row.is-supported').length"), 6, 'filter keeps supported');
  await app.evaluate("document.querySelector('#imp-only-supported').click()");
  await app.waitFor("document.querySelectorAll('.imp-row.is-unsupported').length === 3", 3000, 'filter restored');

  
  const navState = async () =>
    app.evaluate(`(() => ({
      addr: document.querySelector('#imp-address').value,
      names: [...document.querySelectorAll('.imp-row .imp-cell-name')].map((n) => n.textContent),
      back: document.querySelector('#imp-back')?.disabled,
    }))()`);
  const navDisabled = async () =>
    app.evaluate(`(() => {
      const btns = [...document.querySelectorAll('.imp-nav-btns button')];
      return { back: btns[0].disabled, forward: btns[1].disabled, up: btns[2].disabled, refresh: btns[3].disabled };
    })()`);
  let nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: true, up: false, refresh: false }, 'nav buttons at source dir');

  await markRow(app, '子目录');
  await waitRows(app, "document.querySelector('.imp-row .imp-cell-name')?.textContent === '秘密章节.md'", '进入子目录');
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: true, up: false, refresh: false }, 'nav in subfolder');

  
  await app.click('#imp-back');
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", '后退到源目录');
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: false, up: false, refresh: false }, 'after back to source: back & forward enabled');
  await app.click('#imp-back');
  await app.waitFor(
    `document.querySelector('#imp-address').value.toLowerCase() !== ${JSON.stringify(path.resolve(data.srcDir).toLowerCase())}`,
    5000,
    '后退到默认位置'
  );
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: true, forward: false, up: false, refresh: false }, 'at history start: back disabled, forward enabled');
  await app.click('#imp-forward');
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", '前进回源目录');
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: false, up: false, refresh: false }, 'middle of history: back & forward enabled');
  await app.click('#imp-forward');
  await waitRows(app, "document.querySelector('.imp-row .imp-cell-name')?.textContent === '秘密章节.md'", '前进到子目录');
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: true, up: false, refresh: false }, 'at history end: forward disabled');
  await app.click('#imp-up');
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", '上一级到源目录');
  nav = await navDisabled();
  assert.deepStrictEqual(nav, { back: false, forward: true, up: false, refresh: false }, 'after up: forward history truncated');

  
  await app.evaluate("document.querySelector('.imp-list-scroll').focus()");
  await app.pressKey('ArrowDown', 'ArrowDown', 40);
  await app.pressKey('Enter', 'Enter', 13);
  await waitRows(app, "document.querySelector('.imp-row .imp-cell-name')?.textContent === '秘密章节.md'", '键盘 Enter 进入文件夹');
  await app.evaluate("document.querySelector('.imp-list-scroll').focus()");
  await app.pressKey('Backspace', 'Backspace', 8);
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", '键盘 Backspace 上一级');

  
  await markRow(app, '开篇.md');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('这是开篇的正文')", 6000, 'preview 开篇');
  let preview = await app.evaluate(`(() => ({
    meta: document.querySelector('.imp-preview-meta').innerText,
    text: document.querySelector('.imp-preview-text').textContent,
    badge: document.querySelector('.imp-badge')?.textContent,
    btnText: [...document.querySelectorAll('.modal-foot button')].pop().textContent.trim(),
    btnDisabled: [...document.querySelectorAll('.modal-foot button')].pop().disabled,
    summary: document.querySelector('#imp-summary-text').textContent,
    selected: document.querySelectorAll('.imp-row.selected').length,
  }))()`);
  assert(preview.meta.includes('UTF-8') && preview.meta.includes('开篇'), 'preview meta utf8/title');
  assert(preview.text.startsWith('# 开篇\n\n这是开篇的正文'), 'preview shows auto H1 + normalized content');
  assert.strictEqual(preview.badge, '将自动补一级标题');
  assert.strictEqual(preview.btnText, '导入 1 篇到保险箱');
  assert.strictEqual(preview.btnDisabled, false);
  assert.strictEqual(preview.selected, 1);
  assert(preview.summary.includes('已选 1 篇'), 'summary selected count');

  
  await markRow(app, '开篇.md');
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().disabled === true", 3000, 'deselect disables import');
  assert.strictEqual(await app.evaluate("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim()"), '导入 0 篇到保险箱');
  assert.strictEqual(await app.evaluate("document.querySelectorAll('.imp-row.selected').length"), 0);

  
  await markRow(app, '开篇.md');
  await markRow(app, '设定笔记.txt', '.imp-check');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('雾港位于北境')", 6000, 'GBK preview loaded');
  preview = await app.evaluate(`(() => ({
    meta: document.querySelector('.imp-preview-meta').innerText,
    text: document.querySelector('.imp-preview-text').textContent,
    btnText: [...document.querySelectorAll('.modal-foot button')].pop().textContent.trim(),
    selectedNames: [...document.querySelectorAll('.imp-row.selected .imp-cell-name')].map((n) => n.textContent),
  }))()`);
  assert(preview.meta.includes('GB18030'), `GBK encoding shown: ${preview.meta}`);
  assert(preview.text.startsWith('# 设定笔记\n\n设定：雾港位于北境。\n第二行内容。'), 'GBK decoded preview');
  assert.strictEqual(preview.btnText, '导入 2 篇到保险箱');
  assert.deepStrictEqual(preview.selectedNames.sort(), ['开篇.md', '设定笔记.txt'].sort(), 'two files selected');

  
  await app.evaluate("document.querySelector('#imp-add-h1').click()");
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.startsWith('设定：雾港位于北境')", 6000, 'addH1 off preview');
  let badgeOff = await app.evaluate("document.querySelector('.imp-badge')?.textContent");
  assert.strictEqual(badgeOff, '不补一级标题');
  await app.evaluate("document.querySelector('#imp-add-h1').click()");
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.startsWith('# 设定笔记')", 6000, 'addH1 on preview again');

  
  await markRow(app, 'xss.md');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('<img src=x')", 6000, 'xss literal preview');
  assert.strictEqual(await app.evaluate("document.querySelector('.imp-preview-text img') === null"), true, 'preview does not render HTML');
  assert.strictEqual(await app.evaluate('window.__inkXss === undefined'), true, 'preview does not execute HTML');
  assert.strictEqual(await app.evaluate("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim()"), '导入 3 篇到保险箱');
  await markRow(app, 'xss.md'); 
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim() === '导入 2 篇到保险箱'", 3000, 'xss deselected');

  
  await markRow(app, '资料.docx');
  await app.waitFor("document.querySelector('.imp-preview-error')?.textContent.includes('暂不支持，当前支持 Markdown / TXT')", 4000, 'unsupported preview reason');
  assert.strictEqual(await app.evaluate("document.querySelectorAll('.imp-row.selected').length"), 2, 'unsupported file click does not change selection');
  
  await markRow(app, '设定笔记.txt', '.imp-check');
  await markRow(app, '设定笔记.txt', '.imp-check');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('雾港位于北境')", 6000, 'GBK preview refocused');

  
  await markRow(app, '二进制.txt');
  await app.waitFor("document.querySelector('.imp-preview-error')?.textContent.includes('二进制文件')", 5000, 'binary preview rejected');
  assert.strictEqual(await app.evaluate("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim()"), '导入 3 篇到保险箱');
  await markRow(app, '二进制.txt');
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim() === '导入 2 篇到保险箱'", 3000, 'binary file deselected');

  
  await app.evaluate("document.querySelector('#imp-select-all').click()");
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim() === '导入 6 篇到保险箱'", 3000, 'select all supported');
  assert.strictEqual(await app.evaluate("document.querySelector('#imp-select-all').textContent"), '取消全选');
  await app.evaluate("document.querySelector('#imp-select-all').click()");
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim() === '导入 0 篇到保险箱'", 3000, 'clear select all');

  
  await markRow(app, '开篇.md');
  await markRow(app, '设定笔记.txt', '.imp-check');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('雾港位于北境')", 6000, 'GBK preview final');
  await app.evaluate(`(() => {
    const select = document.querySelector('#imp-volume');
    select.value = ${JSON.stringify(data.vol2Id)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(150);
  assert(await app.evaluate("document.querySelector('#imp-summary-text').textContent.includes('正文/第二卷/')"), 'summary target volume');
  m = await measureModal(app);
  assertNoOverflow(m, '1440x900 selected');
  await app.screenshot('import-05-files-selected.png');

  
  await app.evaluate("window.__impProgress = []; window.__offImpProgress = window.ink.onImportProgress((info) => window.__impProgress.push(info));");
  await app.clickText('.modal-foot button', '导入 2 篇到保险箱');
  await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 12000, 'import success closes modal');
  const progressEvents = await app.evaluate(
    "(() => { const list = window.__impProgress || []; if (window.__offImpProgress) window.__offImpProgress(); delete window.__impProgress; return list; })()"
  );
  assert(
    progressEvents.some((e) => e.phase === 'writing' && e.done === 0 && e.total === 2) &&
      progressEvents.some((e) => e.phase === 'writing' && e.done === 1 && e.total === 2) &&
      progressEvents.some((e) => e.phase === 'saving' && e.done === 2 && e.total === 2),
    `progress events received: ${JSON.stringify(progressEvents)}`
  );
  await app.waitFor(
    "[...document.querySelectorAll('#toast-root .toast')].some((t) => t.textContent.includes('已导入 2 篇到保险箱（已加密）'))",
    5000,
    'import success toast'
  );
  await app.waitFor(
    "state.activeId && state.docs[state.activeId] && state.editor.getContent().includes('这是开篇的正文，来自外部文件。')",
    8000,
    'first imported doc opened'
  );
  const after = await app.evaluate(`(() => {
    const docs = Object.values(state.docs);
    const a = docs.find((d) => d.path === '正文/第二卷/开篇.md');
    const b = docs.find((d) => d.path === '正文/第二卷/设定笔记.txt');
    return {
      a: a ? { id: a.id, title: a.title, type: a.type, volumeId: a.volumeId, wordCount: a.wordCount } : null,
      b: b ? { id: b.id, title: b.title, type: b.type, volumeId: b.volumeId, wordCount: b.wordCount } : null,
      activeId: state.activeId,
      activeContent: state.editor.getContent(),
      treeHasA: !!document.querySelector('#file-tree .tree-row[title="正文/第二卷/开篇.md"]'),
      treeHasB: !!document.querySelector('#file-tree .tree-row[title="正文/第二卷/设定笔记.txt"]'),
    };
  })()`);
  assert(after.a && after.b, 'imported docs present in state');
  assert.strictEqual(after.a.title, '开篇');
  assert.strictEqual(after.a.type, 'chapter');
  assert.strictEqual(after.a.volumeId, data.vol2Id, 'imported chapter in selected volume');
  assert(after.a.wordCount > 0 && after.b.wordCount > 0, 'word counts computed');
  assert.strictEqual(after.b.volumeId, data.vol2Id);
  assert.strictEqual(after.activeId, after.a.id, 'first imported doc active');
  assert.strictEqual(after.activeContent, '# 开篇\n\n这是开篇的正文，来自外部文件。\n第二行。\n', 'imported content decrypted & H1 rule');
  assert(after.treeHasA && after.treeHasB, 'imported files visible in tree');
  await app.screenshot('import-06-imported.png');

  
  await app.evaluate(`window.openDoc(${JSON.stringify(after.b.id)})`);
  await app.waitFor("state.activeId && state.editor.getContent().startsWith('# 设定笔记')", 6000, 'second imported doc opened');
  const secondContent = await app.evaluate('state.editor.getContent()');
  assert.strictEqual(secondContent, '# 设定笔记\n\n设定：雾港位于北境。\n第二行内容。', 'GBK txt decoded & normalized');

  
  const scan = await assertVaultCiphertextOnly(
    data.vaultRoot,
    ['这是开篇的正文，来自外部文件', '设定：雾港位于北境', '开篇的正文', '雾港位于北境', '开篇.md', '设定笔记.txt', '导入源 目录'],
    data.password,
    [data.srcDir, path.basename(data.srcDir), os.userInfo().username]
  );
  const manifest = scan.manifest;
  const manifestJson = JSON.stringify(manifest);
  assert(!manifestJson.includes(data.srcDir) && !manifestJson.includes(path.basename(data.srcDir)), 'manifest has no source path/dir');
  assert(manifest.docs[after.a.id] && manifest.docs[after.b.id], 'manifest persisted imported docs');
  console.log('vault ciphertext scan (phase chapter)', scan.files, 'files clean');
  return { docA: after.a, docB: after.b };
}



async function phaseReimportAndResearch(app, data, ctx) {
  console.log('--- phase 4: duplicate rename + research target ---');
  
  await app.evaluate("window.showInspector('security')");
  await app.waitFor("document.querySelector('#insp-security:not([hidden])')", 4000);
  await app.click('#btn-security-import');
  await waitModalLoaded(app);
  
  assert.strictEqual(await app.evaluate("document.querySelector('#imp-volume').value"), data.vol2Id, 'default volume follows active chapter');
  await submitAddress(app, data.srcDir);
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", 'second import rows');
  await markRow(app, '开篇.md');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('这是开篇的正文')", 6000, 'second import preview');
  
  assert(await app.evaluate("document.querySelector('#imp-summary-text').textContent.includes('正文/第二卷/')"), 'summary uses default volume');
  await app.clickText('.modal-foot button', '导入 1 篇到保险箱');
  await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 12000, 'duplicate import done');
  await app.waitFor(
    "[...document.querySelectorAll('#toast-root .toast')].some((t) => t.textContent.includes('已导入 1 篇到保险箱（已加密）') && t.textContent.includes('同名已自动改名'))",
    5000,
    'duplicate rename toast'
  );
  await app.waitFor("Object.values(state.docs).some((d) => d.path === '正文/第二卷/开篇 (2).md')", 6000, 'renamed doc (2) exists');
  const dup = await app.evaluate(`(() => {
    const doc = Object.values(state.docs).find((d) => d.path === '正文/第二卷/开篇 (2).md');
    return doc ? { id: doc.id, title: doc.title, volumeId: doc.volumeId, path: doc.path } : null;
  })()`);
  assert(dup && dup.volumeId === data.vol2Id && dup.title === '开篇');
  await app.waitFor("state.editor.getContent().startsWith('# 开篇')", 6000, 'renamed doc content');
  assert.strictEqual(await app.evaluate('state.editor.getContent()'), '# 开篇\n\n这是开篇的正文，来自外部文件。\n第二行。\n');

  
  await app.evaluate('window.toggleInspector(false)');
  await app.click('#btn-more-doc');
  await app.waitFor("!document.querySelector('#context-menu').hidden", 3000, 'more menu open');
  const menuText = await app.evaluate("document.querySelector('#context-menu').innerText");
  assert(menuText.includes('导入外部文档…'), 'more menu has import entry in vault');
  await app.clickText('#context-menu .ctx-item', '导入外部文档…');
  await waitModalLoaded(app);
  await submitAddress(app, data.srcDir);
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", 'research import rows');
  await markRow(app, '已有标题.md');
  await markRow(app, 'xss.md', '.imp-check');
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.includes('<img src=x')", 6000, 'xss preview before research import');
  
  await app.evaluate("document.querySelector('#imp-settings input[type=radio][value=research]').click()");
  await app.waitFor("!document.querySelector('#imp-research-target').hidden && document.querySelector('#imp-volume-field').hidden", 3000, 'research target shown');
  const targetText = await app.evaluate("document.querySelector('#imp-research-target').innerText");
  assert(targetText.includes('资料/（自动）'), 'research target label');
  assert(await app.evaluate("document.querySelector('#imp-summary-text').textContent.includes('资料/（自动）')"), 'research summary target');
  
  await app.evaluate("document.querySelector('#imp-add-h1').click()");
  await app.waitFor("document.querySelector('.imp-preview-text')?.textContent.startsWith('<img src=x')", 6000, 'addH1 off for research');
  assert.strictEqual(await app.evaluate("document.querySelector('.imp-badge')?.textContent"), '不补一级标题');
  await app.clickText('.modal-foot button', '导入 2 篇到保险箱');
  await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 12000, 'research import closes modal');
  await app.waitFor(
    "[...document.querySelectorAll('#toast-root .toast')].some((t) => t.textContent.includes('已导入 2 篇到保险箱（已加密）'))",
    5000,
    'research import toast'
  );
  await app.waitFor("state.researchDocs.length >= 3", 6000, 'research docs registered');
  const research = await app.evaluate(`(() => {
    const docs = Object.values(state.docs);
    const existing = docs.find((d) => d.path === '资料/已有标题.md');
    const xss = docs.find((d) => d.path === '资料/xss.md');
    return {
      existing: existing ? { id: existing.id, title: existing.title, type: existing.type } : null,
      xss: xss ? { id: xss.id, title: xss.title, type: xss.type } : null,
      researchPaths: state.researchDocs.map((d) => d.path),
      activeId: state.activeId,
      activeContent: state.editor.getContent(),
      xssScript: window.__inkXss === undefined ? 'undefined' : String(window.__inkXss),
    };
  })()`);
  assert(research.existing && research.xss, 'research docs in state');
  assert.strictEqual(research.existing.type, 'research');
  assert.strictEqual(research.existing.title, '已有标题');
  assert.strictEqual(research.xss.type, 'research');
  assert.strictEqual(research.xss.title, 'xss', 'fallback title from filename when addH1 off');
  assert(research.researchPaths.includes('资料/已有标题.md') && research.researchPaths.includes('资料/xss.md'), 'researchDocs registered');
  assert.strictEqual(research.activeId, research.existing.id, 'first research imported doc active');
  assert.strictEqual(research.activeContent, '# 已有标题\n\n正文保持不变。\n', 'existing H1 preserved');
  assert.strictEqual(research.xssScript, 'undefined', 'XSS payload never executed');
  
  await app.evaluate(`window.openDoc(${JSON.stringify(research.xss.id)})`);
  await app.waitFor("state.activeId === " + JSON.stringify(research.xss.id), 5000, 'xss doc active');
  assert.strictEqual(await app.evaluate('state.editor.getContent()'), data.text.xss, 'xss doc content untouched with addH1 off');
  assert.strictEqual(await app.evaluate('window.__inkXss === undefined'), true, 'XSS still not executed in editor');
  await app.evaluate("window.showInspector('library')");
  await app.waitFor("document.querySelector('#insp-library:not([hidden])')", 4000, 'library tab visible');
  const tabsText = await app.evaluate("document.querySelector('#research-tabs').innerText");
  assert(tabsText.includes('已有标题') && tabsText.includes('xss'), 'research tabs show imported docs');
  await app.screenshot('import-07-research-imported.png');

  
  const scan = await assertVaultCiphertextOnly(
    data.vaultRoot,
    ['没有标题的富文本', '正文保持不变', '这是开篇的正文，来自外部文件', '导入源 目录'],
    data.password,
    [data.srcDir, path.basename(data.srcDir), os.userInfo().username]
  );
  assert(scan.manifest.docs[research.xss.id] && scan.manifest.docs[research.existing.id] && scan.manifest.docs[dup.id]);
  console.log('vault ciphertext scan (phase research)', scan.files, 'files clean');
  return { research };
}



async function phaseErrorsAndInlineVolume(app, data) {
  console.log('--- phase 5: inline volume / import error state ---');
  await app.evaluate('window.toggleInspector(false)');
  await app.click('#btn-import-docs');
  await waitModalLoaded(app);

  
  await app.click('#imp-toggle-new-volume');
  await app.waitFor("!document.querySelector('#imp-new-volume-name').closest('.imp-new-volume').hidden", 3000, 'inline volume input visible');
  const volumesBefore = await app.evaluate('state.volumes.length');
  const optionsBefore = await app.evaluate("[...document.querySelectorAll('#imp-volume option')].map((o) => o.textContent)");
  await app.fill('#imp-new-volume-name', 'CON');
  await app.click('#imp-new-volume-create');
  await app.waitFor("!document.querySelector('.imp-volume-error').hidden", 5000, 'invalid volume name error');
  const volErr = await app.evaluate("document.querySelector('.imp-volume-error').textContent");
  assert(volErr.includes('保留名称'), `invalid volume name message: ${volErr}`);
  assert.strictEqual(await app.evaluate('state.volumes.length'), volumesBefore, 'no volume created on failure');
  assert.deepStrictEqual(await app.evaluate("[...document.querySelectorAll('#imp-volume option')].map((o) => o.textContent)"), optionsBefore, 'select unchanged on failure');
  
  await app.fill('#imp-new-volume-name', '不该残留');
  await app.click('#imp-toggle-new-volume');
  await app.waitFor("document.querySelector('#imp-new-volume-name').closest('.imp-new-volume').hidden && document.querySelector('#imp-new-volume-name').value === ''", 3000, 'cancel clears inline volume');
  
  await app.click('#imp-toggle-new-volume');
  await app.fill('#imp-new-volume-name', '第三卷 白塔');
  await app.click('#imp-new-volume-create');
  await app.waitFor(
    "[...document.querySelectorAll('#imp-volume option')].some((o) => o.textContent === '第三卷 白塔') && !!state.volumes.find((v) => v.title === '第三卷 白塔')",
    8000,
    'new volume created and listed'
  );
  const created = await app.evaluate(`(() => {
    const select = document.querySelector('#imp-volume');
    const vol = state.volumes.find((v) => v.title === '第三卷 白塔');
    return {
      selected: select.value,
      volId: vol?.id,
      inlineHidden: document.querySelector('#imp-new-volume-name').closest('.imp-new-volume').hidden,
      inputValue: document.querySelector('#imp-new-volume-name').value,
      summary: document.querySelector('#imp-summary-text').textContent,
      treeHas: document.querySelector('#file-tree').innerText.includes('第三卷 白塔'),
    };
  })()`);
  assert.strictEqual(created.selected, created.volId, 'new volume auto-selected');
  assert.strictEqual(created.inlineHidden, true, 'inline box closed after create');
  assert.strictEqual(created.inputValue, '');
  assert(created.summary.includes('正文/第三卷 白塔/'), 'summary uses new volume');
  assert.strictEqual(created.treeHas, true, 'file tree updated with new volume');
  await app.screenshot('import-08-new-volume.png');

  
  await submitAddress(app, data.srcDir);
  await waitRows(app, "document.querySelector('.imp-row.is-dir .imp-cell-name')?.textContent === '子目录'", 'error test rows');
  await markRow(app, '临时失败.md');
  await app.waitFor("[...document.querySelectorAll('.modal-foot button')].pop().textContent.trim() === '导入 1 篇到保险箱'", 3000, 'tempFail selected');
  const docsBefore = await app.evaluate('Object.keys(state.docs).length');
  fs.unlinkSync(path.join(data.srcDir, '临时失败.md'));
  await app.clickText('.modal-foot button', '导入 1 篇到保险箱');
  await app.waitFor("!document.querySelector('#imp-import-errors').hidden", 10000, 'import failure shown in modal');
  const failState = await app.evaluate(`(() => {
    const box = document.querySelector('#imp-import-errors');
    const popBtn = [...document.querySelectorAll('.modal-foot button')].pop();
    const cancelBtn = [...document.querySelectorAll('.modal-foot button')][0];
    return {
      modalOpen: !!document.querySelector('.modal.importer'),
      errorText: box.innerText,
      btnText: popBtn.textContent.trim(),
      btnDisabled: popBtn.disabled,
      cancelDisabled: cancelBtn.disabled,
      selected: document.querySelectorAll('.imp-row.selected').length,
      volumeValue: document.querySelector('#imp-volume').value,
      newVolId: state.volumes.find((v) => v.title === '第三卷 白塔')?.id,
      addr: document.querySelector('#imp-address').value,
      summary: document.querySelector('#imp-summary-text').textContent,
      docsCount: Object.keys(state.docs).length,
    };
  })()`);
  assert.strictEqual(failState.modalOpen, true, 'modal stays open on failure');
  assert(/临时失败\.md/.test(failState.errorText) && /文件不存在/.test(failState.errorText), `backend error list in modal: ${failState.errorText}`);
  assert.strictEqual(failState.btnText, '导入 1 篇到保险箱', 'selection retained after failure');
  assert.strictEqual(failState.btnDisabled, false, 'import re-enabled after failure');
  assert.strictEqual(failState.cancelDisabled, false, 'cancel re-enabled after failure');
  assert.strictEqual(failState.selected, 1, 'selected row retained');
  assert.strictEqual(failState.volumeValue, failState.newVolId, 'settings retained (new volume)');
  assert.strictEqual(path.resolve(failState.addr).toLowerCase(), path.resolve(data.srcDir).toLowerCase());
  assert(failState.summary.includes('已选 1 篇'), 'summary retained');
  assert.strictEqual(failState.docsCount, docsBefore, 'no docs written on failed import');
  await app.screenshot('import-09-import-error.png');
  
  await app.clickText('.modal-foot button', '取消');
  await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 4000, 'cancel closes modal');
}



async function phaseReadOnly(app, data, ctx) {
  console.log('--- phase 6: read-only backup disables entry ---');
  const backup = await app.evaluate(`window.ink.backupTo({ parentDir: ${JSON.stringify(data.backupsDir)}, keepGenerations: 3 })`);
  assert(!backup.error && backup.path, `vault backup: ${backup.message || ''}`);
  const roState = await app.evaluate(
    `window.ink.restoreBackupReadOnly({ path: ${JSON.stringify(backup.path)}, password: ${JSON.stringify(data.password)} })`
  );
  assert(roState && !roState.error && roState.readOnly === true, `readonly state: ${roState?.message || ''}`);
  await app.evaluate(`(state => window.applyWorkspace(state))(${JSON.stringify(roState)})`);
  await app.waitFor("state.readOnly === true && !document.querySelector('#readonly-banner').hidden", 6000, 'readonly banner');
  const ro = await app.evaluate(`(() => {
    const side = document.querySelector('#btn-import-docs');
    return { sideHidden: side.hidden, sideDisabled: side.disabled, sideTitle: side.title };
  })()`);
  assert.strictEqual(ro.sideHidden, false, 'readonly: sidebar import visible');
  assert.strictEqual(ro.sideDisabled, true, 'readonly: sidebar import disabled');
  assert(ro.sideTitle.includes('只读备份不能导入文档'), 'readonly: sidebar title hint');
  
  await app.evaluate("window.showInspector('security')");
  await app.waitFor("document.querySelector('#insp-security:not([hidden])')", 4000);
  const roSec = await app.evaluate(`(() => {
    const btn = document.querySelector('#btn-security-import');
    return { hidden: btn.hidden, disabled: btn.disabled, title: btn.title };
  })()`);
  assert.strictEqual(roSec.hidden, false, 'readonly: security import visible');
  assert.strictEqual(roSec.disabled, true, 'readonly: security import disabled');
  assert(roSec.title.includes('只读备份不能导入文档'));
  const roIpc = await app.evaluate(
    `window.ink.importDocuments({ paths: [${JSON.stringify(path.join(data.srcDir, '开篇.md'))}], targetType: 'chapter', volumeId: ${JSON.stringify(data.vol2Id)} })`
  );
  assert.strictEqual(roIpc.error, 'read-only', 'readonly IPC rejected with read-only');
  assert(roIpc.message.includes('只读备份不能导入文档'), `readonly IPC message: ${roIpc.message}`);
  await app.evaluate("document.querySelector('#btn-security-import').scrollIntoView({ block: 'center' })");
  await sleep(160);
  await app.screenshot('import-10-readonly-disabled.png');
  await app.evaluate('window.toggleInspector(false)');
}



async function phaseLockedSafety(app, data) {
  console.log('--- phase 7: vault lock closes modal safely ---');
  const opened = await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.vaultRoot)});
    if (result.error) return result;
    await window.handleWorkspaceResult(result);
    return { ...result, handled: true };
  })()`);
  assert(opened.locked, 'vault locked again');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('解锁保险箱')", 5000, 'unlock modal again');
  await app.evaluate(`(() => {
    const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
    const input = modal.querySelector('input[type=password]');
    input.value = ${JSON.stringify(data.password)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await domClickLastModalButton(app, '解锁');
  await app.waitFor("!state.readOnly && state.workspace && state.workspace.type === 'vault' && !state.vaultLocked", 10000, 'vault unlocked again');
  await app.waitFor("document.querySelector('#btn-import-docs').hidden === false", 5000, 'sidebar import visible again');
  const persisted = await app.evaluate(`(() => {
    const paths = Object.values(state.docs).map((d) => d.path);
    return {
      hasChapter: paths.includes('正文/第二卷/开篇.md') && paths.includes('正文/第二卷/设定笔记.txt') && paths.includes('正文/第二卷/开篇 (2).md'),
      hasResearch: paths.includes('资料/已有标题.md') && paths.includes('资料/xss.md'),
      volumes: state.volumes.map((v) => v.title),
    };
  })()`);
  assert(persisted.hasChapter && persisted.hasResearch, `imported docs persisted after re-unlock: ${JSON.stringify(persisted)}`);
  assert(persisted.volumes.includes('第三卷 白塔'), 'new volume persisted');
  await app.click('#btn-import-docs');
  await waitModalLoaded(app);
  
  const fresh = await app.evaluate(`(() => ({
    radio: document.querySelector('#imp-settings input[type=radio][value=chapter]').checked,
    addH1: document.querySelector('#imp-add-h1').checked,
    errorsHidden: document.querySelector('#imp-import-errors').hidden,
    btnText: [...document.querySelectorAll('.modal-foot button')].pop().textContent.trim(),
  }))()`);
  assert.deepStrictEqual(fresh, { radio: true, addH1: true, errorsHidden: true, btnText: '导入 0 篇到保险箱' }, 'fresh modal defaults');
  
  await app.evaluate("window.lockVaultNow('manual')");
  await app.waitFor("!document.querySelector('#vault-lock-screen').hidden && state.vaultLocked === true", 8000, 'vault locked screen');
  assert.strictEqual(await app.evaluate("document.querySelectorAll('#modal-root .modal-backdrop').length"), 0, 'import modal auto-closed on vault lock');
  assert.strictEqual(await app.evaluate("document.querySelector('#btn-import-docs').hidden"), true, 'sidebar import hidden after lock');
  const lockedAgain = await app.evaluate(
    `window.ink.importDocuments({ paths: [${JSON.stringify(path.join(data.srcDir, '开篇.md'))}], targetType: 'chapter', volumeId: ${JSON.stringify(data.vol2Id)} })`
  );
  assert(lockedAgain.error && /解锁|保险箱/.test(lockedAgain.message), 'locked IPC rejected after lock');
  await app.screenshot('import-11-locked.png');
}



function listResidualApps() {
  return new Promise((resolve) => {
    const script =
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe' OR Name='MoCoWord.exe'\" | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress";
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000 },
      (err, stdout) => {
        if (err) return resolve([]);
        const text = String(stdout || '').trim();
        if (!text) return resolve([]);
        try {
          const parsed = JSON.parse(text);
          return resolve(Array.isArray(parsed) ? parsed : [parsed]);
        } catch (_) {
          return resolve([]);
        }
      }
    );
  });
}



(async () => {
  const base = tmpDir('main');
  const userData = path.join(base, 'userData');
  await fsp.mkdir(userData, { recursive: true });
  const data = await prepareData(base);
  const port = 9357;
  const app = await launch(port, userData);
  let failed = false;
  let failure = null;
  try {
    await phaseWelcomeAndNormal(app, data);
    await phaseUnlockVault(app, data);
    const ctx = {};
    ctx.chapter = await phaseChapterImport(app, data);
    ctx.research = await phaseReimportAndResearch(app, data, ctx);
    await phaseErrorsAndInlineVolume(app, data);
    await phaseReadOnly(app, data, ctx);
    await phaseLockedSafety(app, data);

    
    for (const [rel, buffer] of Object.entries(data.originalFiles)) {
      const current = await fsp.readFile(path.join(data.srcDir, ...rel.split('/')));
      assert(current.equals(buffer), `source file unchanged: ${rel}`);
    }
    if (app.errors.length) {
      throw new Error(`renderer exceptions: ${app.errors.slice(0, 5).join(' | ')}`);
    }
    const badLogs = app.logs.filter((line) => !/Fetch API cannot load inkasset|connect-src|net::ERR/i.test(line));
    if (badLogs.length) console.log('console errors (non-fatal):', badLogs.slice(0, 10));
    console.log('IMPORTER UI TESTS PASSED');
  } catch (err) {
    failed = true;
    failure = err;
    console.error('IMPORTER UI TEST FAILURE:', err && err.stack ? err.stack : err);
    try {
      console.error('renderer errors:', app.errors.slice(0, 5));
      console.error('app output tail:', app.output().slice(-2500));
    } catch (_) {
      
    }
  } finally {
    await closeApp(app);
    await removeDirWithRetry(base);
  }
  if (failed) {
    process.exit(1);
  }
  
  await sleep(500);
  const residual = (await listResidualApps()).filter((item) => {
    const text = `${item.CommandLine || ''} ${item.ExecutablePath || ''}`.toLowerCase();
    return text.includes('md文档编辑器') || text.includes('inkwell') || text.includes('导入源 目录') || text.includes('userdata');
  });
  if (residual.length) {
    console.error('residual processes found:', residual);
    process.exit(1);
  }
  console.log('no residual electron/MoCoWord processes');
})().catch((err) => {
  console.error('IMPORTER UI TESTS FAILED', err);
  process.exit(1);
});
