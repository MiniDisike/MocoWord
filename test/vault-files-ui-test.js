'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HAN = /[\u3400-\u9fff]/;

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-ui-vault-files-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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
  throw new Error('Electron debug page did not appear in time');
}

async function launch(port, userData) {
  const child = spawn(
    electronPath,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  child.stdout.on('data', (d) => (output += String(d)));
  child.stderr.on('data', (d) => (output += String(d)));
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
      errors.push(
        `${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`
      );
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      logs.push(data.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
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
        `EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`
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
    await sleep(260);
  };
  return { child, ws, send, evaluate, waitFor, screenshot, setViewport, errors, logs, output: () => output };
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
  for (let i = 0; i < 12; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return true;
    } catch (_) {
      await sleep(300);
    }
  }
  return false;
}

async function clickModalButton(app, text) {
  const ok = await app.evaluate(`(() => {
    const modals = [...document.querySelectorAll('#modal-root .modal-backdrop')];
    const modal = modals[modals.length - 1];
    if (!modal) return false;
    const btn = [...modal.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === ${JSON.stringify(text)} && !el.hidden);
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
  assert(ok, `找不到可点击的弹窗按钮：${text}`);
}

async function main() {
  const base = tmpDir('main');
  const userData = path.join(base, 'ud');
  const srcDir = path.join(base, 'src');
  const vaultParent = path.join(base, 'vaults');
  const outDir = path.join(base, 'out');
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(srcDir, { recursive: true });
  await fsp.mkdir(vaultParent, { recursive: true });
  await fsp.mkdir(outDir, { recursive: true });
  const textData = Buffer.from('# Note\n\nThis is stored as an opaque encrypted file, not as a document.\nTEXT-FILE-MARKER\n', 'utf8');
  const binData = crypto.randomBytes(420 * 1024 + 77);
  const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
  const files = {
    text: path.join(srcDir, 'note.md'),
    bin: path.join(srcDir, 'package.dat'),
    image: path.join(srcDir, 'cover.png'),
    empty: path.join(srcDir, 'empty.bin'),
  };
  await fsp.writeFile(files.text, textData);
  await fsp.writeFile(files.bin, binData);
  await fsp.writeFile(files.image, imageData);
  await fsp.writeFile(files.empty, Buffer.alloc(0));

  const port = 9530 + Math.floor(Math.random() * 80);
  const app = await launch(port, userData);
  let vaultRoot = '';
  try {
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof openVaultFilesModal === 'function' && document.querySelector('#welcome-vault')",
      15000,
      'renderer ready'
    );
    await app.setViewport(1440, 920);

    console.log('--- create vault ---');
    const created = await app.evaluate(`(async () => {
      const r = await window.ink.createWorkspace({
        mode: 'vault',
        parentPath: ${JSON.stringify(vaultParent)},
        name: 'Files Vault 01',
        password: 'correct horse battery',
      });
      if (r.error) return r;
      applyWorkspace(r);
      return { type: r.type, root: r.root, name: r.name, docs: Object.keys(r.docs || {}).length };
    })()`);
    assert(!created.error, `create failed: ${created.message || ''}`);
    vaultRoot = created.root;
    const docsBefore = created.docs;
    await app.waitFor(
      "document.querySelector('#btn-vault-files') && !document.querySelector('#btn-vault-files').hidden && document.querySelector('#security-card')?.textContent.includes('Files Vault 01')",
      8000,
      'vault opened with files button'
    );
    const securityInfo = await app.evaluate('window.ink.boot().then((b) => b.security)');
    assert.strictEqual(securityInfo.keyProcess, 'utility-process', 'utility key broker active');
    assert.strictEqual(securityInfo.keyBrokerReady, true, 'key broker ready');
    assert.strictEqual(securityInfo.sandbox, true, 'sandbox reported');

    console.log('--- open modal / empty state ---');
    await app.evaluate("document.querySelector('#btn-vault-files').click()");
    await app.waitFor(
      "document.querySelector('#modal-root .modal-title')?.textContent.includes('保险箱文件')",
      6000,
      'vault files modal'
    );
    await app.waitFor(
      "document.querySelector('#modal-root .vault-files-summary')?.textContent.includes('共 0 个文件') && document.querySelector('#modal-root .vault-files-empty')",
      6000,
      'empty state'
    );
    const modalInitial = await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      return {
        title: modal.querySelector('.modal-title').textContent,
        addLabel: modal.querySelector('.vault-files-toolbar .btn-primary')?.textContent,
        addHidden: modal.querySelector('.vault-files-toolbar .btn-primary')?.hidden,
        dropHint: modal.querySelector('.vault-files-drop')?.innerText || '',
        empty: modal.querySelector('.vault-files-empty')?.textContent || '',
      };
    })()`);
    assert(modalInitial.title.includes('保险箱文件'));
    assert.strictEqual(modalInitial.addLabel, '添加任意文件…');
    assert.strictEqual(modalInitial.addHidden, false);
    assert(modalInitial.dropHint.includes('拖'), 'drop hint visible');
    await app.screenshot('vault-files-01-empty.png');

    console.log('--- import arbitrary files via preload API + changed event refresh ---');
    const importResult = await app.evaluate(`(async () => {
      const res = await window.ink.vaultFilesImportPaths(${JSON.stringify([files.text, files.bin, files.image, files.empty])});
      return res;
    })()`);
    assert.strictEqual(importResult.errors.length, 0, `import errors: ${JSON.stringify(importResult.errors)}`);
    assert.strictEqual(importResult.imported.length, 4);
    await app.waitFor(
      "document.querySelectorAll('#modal-root .vault-file-row').length === 4 && document.querySelector('#modal-root .vault-files-summary')?.textContent.includes('共 4 个文件')",
      8000,
      'modal rows refreshed via vaultfiles:changed'
    );
    const rows = await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      return [...modal.querySelectorAll('.vault-file-row')].map((row) => ({
        name: row.querySelector('.vault-file-name')?.textContent || '',
        badge: row.querySelector('.vault-file-badge')?.textContent || '',
        category: row.querySelector('.vault-file-badge')?.className || '',
        meta: row.querySelector('.vault-file-meta')?.textContent || '',
        actions: [...row.querySelectorAll('button')].map((b) => b.textContent.trim()),
      }));
    })()`);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    assert(byName['note.md'] && byName['package.dat'] && byName['cover.png'] && byName['empty.bin'], `rows: ${JSON.stringify(rows)}`);
    assert.strictEqual(byName['note.md'].badge, '文本');
    assert.strictEqual(byName['package.dat'].badge, '文件');
    assert.strictEqual(byName['cover.png'].badge, '图片');
    assert(byName['package.dat'].meta.includes('KB'), 'size shown');
    assert.deepStrictEqual(byName['note.md'].actions, ['另存为…', '移除']);
    const summaryText = await app.evaluate(
      "document.querySelector('#modal-root .vault-files-summary')?.textContent || ''"
    );
    assert(summaryText.includes('共 4 个文件') && summaryText.includes('KB'), `summary: ${summaryText}`);
    await app.screenshot('vault-files-02-list.png');

    
    const afterImport = await app.evaluate('window.ink.currentWorkspace()');
    assert.strictEqual(Object.keys(afterImport.docs || {}).length, docsBefore, 'docs count unchanged');
    const treeText = await app.evaluate("document.querySelector('#file-tree')?.innerText || ''");
    for (const name of ['note.md', 'package.dat', 'cover.png', 'empty.bin']) {
      assert(!treeText.includes(name), `vault file not in document tree: ${name}`);
    }
    for (const name of ['note', 'package', 'cover', 'empty']) {
      assert(!Object.values(afterImport.docs || {}).some((d) => String(d.path || '').includes(name)), 'no doc path for vault file');
    }

    console.log('--- encrypted blobs on disk (no plaintext) ---');
    const blobDir = path.join(vaultRoot, '.inkwell', 'files');
    const dirList = await fsp.readdir(blobDir);
    assert.strictEqual(dirList.filter((n) => /^vf_[a-f0-9]{24}\.enc$/.test(n)).length, 4, '4 blobs');
    assert(dirList.includes('index.enc'));
    for (const name of dirList) {
      const data = await fsp.readFile(path.join(blobDir, name));
      assert(!data.includes(Buffer.from('TEXT-FILE-MARKER', 'utf8')), `content leaked in ${name}`);
      assert(!data.includes(Buffer.from('note.md', 'utf8')), `filename leaked in ${name}`);
    }

    console.log('--- export to plaintext copy via API ---');
    const exportResult = await app.evaluate(`(async () => {
      const list = (await window.ink.vaultFilesList()).files;
      const bin = list.find((f) => f.name === 'package.dat');
      const text = list.find((f) => f.name === 'note.md');
      const r1 = await window.ink.vaultFilesExportTo({ id: bin.id, targetPath: ${JSON.stringify(path.join(outDir, 'exported-package.dat'))} });
      const r2 = await window.ink.vaultFilesExportTo({ id: text.id, targetPath: ${JSON.stringify(path.join(outDir, 'exported-note.txt'))} });
      const bad = await window.ink.vaultFilesExportTo({ id: text.id, targetPath: ${JSON.stringify(path.join(vaultRoot, 'plaintext-leak.txt'))} });
      return { bin, text, r1, r2, bad };
    })()`);
    assert.strictEqual(exportResult.r1.ok, true, exportResult.r1.message || 'bin export');
    assert((await fsp.readFile(path.join(outDir, 'exported-package.dat'))).equals(binData), 'binary roundtrip identical');
    assert.strictEqual(exportResult.r2.ok, true);
    assert((await fsp.readFile(path.join(outDir, 'exported-note.txt'))).equals(textData), 'text roundtrip identical');
    assert(exportResult.bad && exportResult.bad.error === 'target-inside-vault', 'export into vault rejected');
    assert(!fs.existsSync(path.join(vaultRoot, 'plaintext-leak.txt')));

    console.log('--- import error messages localized ---');
    const badImport = await app.evaluate(`window.ink.vaultFilesImportPaths([${JSON.stringify(path.join(vaultRoot, '.inkwell', 'vault.json'))}, ${JSON.stringify(srcDir)}])`);
    assert.strictEqual(badImport.imported.length, 0);
    assert.strictEqual(badImport.errors.length, 2);
    assert(badImport.errors.some((e) => e.code === 'inside-vault' && e.message.length > 0));
    assert(badImport.errors.every((e) => !String(e.name).includes(path.sep)), 'error names are basenames');

    console.log('--- remove via UI confirm ---');
    const beforeRemoveFiles = (await fsp.readdir(blobDir)).filter((n) => /^vf_/.test(n)).length;
    await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const row = [...modal.querySelectorAll('.vault-file-row')].find((r) => r.querySelector('.vault-file-name')?.textContent === 'empty.bin');
      row.querySelector('.vault-file-remove').click();
    })()`);
    await app.waitFor(
      "document.querySelector('#modal-root .modal-title:last-of-type') && [...document.querySelectorAll('#modal-root .modal-title')].some((t) => t.textContent.includes('移除保险箱文件'))",
      5000,
      'remove confirm modal'
    );
    await clickModalButton(app, '移除');
    await app.waitFor(
      "document.querySelectorAll('#modal-root .modal-backdrop').length === 1 && document.querySelectorAll('#modal-root .vault-file-row').length === 3 && document.querySelector('#modal-root .vault-files-summary')?.textContent.includes('共 3 个文件')",
      8000,
      'row removed'
    );
    const afterRemoveFiles = (await fsp.readdir(blobDir)).filter((n) => /^vf_/.test(n)).length;
    assert.strictEqual(afterRemoveFiles, beforeRemoveFiles - 1, 'blob deleted after UI remove');
    const afterRemoveNames = await app.evaluate(
      "[...document.querySelectorAll('#modal-root .vault-file-name')].map((el) => el.textContent)"
    );
    assert(!afterRemoveNames.includes('empty.bin'), 'removed file no longer listed');
    await app.screenshot('vault-files-03-after-remove.png');

    console.log('--- English locale: modal has no Han residual ---');
    await app.evaluate("applyLanguage('en')");
    await app.waitFor("document.documentElement.lang === 'en'", 6000, 'english locale');
    await app.waitFor(
      "document.querySelector('#modal-root .modal-title')?.textContent === 'Vault files'",
      6000,
      'english modal title'
    );
    const enModal = await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      return {
        text: modal.innerText || '',
        summary: modal.querySelector('.vault-files-summary')?.textContent || '',
        add: modal.querySelector('.vault-files-toolbar .btn-primary')?.textContent || '',
        badges: [...modal.querySelectorAll('.vault-file-badge')].map((b) => b.textContent),
        actions: [...modal.querySelectorAll('.vault-file-actions button')].map((b) => b.textContent.trim()),
        close: [...modal.querySelectorAll('.modal-foot button')].map((b) => b.textContent.trim()),
      };
    })()`);
    assert(!HAN.test(enModal.text), `English vault files modal has Han: ${enModal.text}`);
    assert(enModal.add === 'Add any file…', `English add label: ${enModal.add}`);
    assert(enModal.actions.includes('Save as…') && enModal.actions.includes('Remove'), `English actions: ${enModal.actions}`);
    assert(enModal.badges.includes('Text') || enModal.badges.includes('File'), `English badges: ${enModal.badges}`);
    await app.screenshot('vault-files-04-english.png');
    await app.evaluate("applyLanguage('zh-CN')");
    await app.waitFor(
      "document.documentElement.lang === 'zh-CN' && document.querySelector('#modal-root .modal-title')?.textContent === '保险箱文件'",
      6000,
      'back to Chinese'
    );

    console.log('--- lock vault closes modal safely ---');
    await app.evaluate("window.lockVaultNow('manual')");
    await app.waitFor(
      "document.querySelector('#vault-lock-screen:not([hidden])') && document.querySelectorAll('#modal-root .modal-backdrop').length === 0",
      6000,
      'locked and vault files modal closed'
    );

    if (app.errors.length) {
      throw new Error(`renderer exceptions: ${app.errors.slice(0, 5).join(' | ')}`);
    }
    console.log('UI VAULT FILES TESTS PASSED');
  } finally {
    await closeApp(app);
    await removeDirWithRetry(base);
  }
}

main().catch((err) => {
  console.error('UI VAULT FILES TESTS FAILED', err);
  process.exit(1);
});
