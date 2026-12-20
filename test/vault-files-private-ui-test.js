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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-ui-file-vault-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

async function findPage(port, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {  }
    await sleep(250);
  }
  throw new Error('Electron debug page did not appear in time');
}

async function launch(port, userData) {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += String(d); });
  child.stderr.on('data', (d) => { output += String(d); });
  const page = await findPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const logs = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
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
      errors.push(`${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`);
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      logs.push(data.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
    return result.result?.value;
  };
  const waitFor = async (expression, timeoutMs = 10000, label = expression) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try { if (await evaluate(expression)) return true; } catch (_) {  }
      await sleep(120);
    }
    throw new Error(`等待超时：${label}`);
  };
  return { child, ws, send, evaluate, waitFor, errors, logs, output: () => output };
}

async function closeApp(app) {
  try { await app.evaluate('window.close()'); } catch (_) {  }
  const started = Date.now();
  while (Date.now() - started < 5000) {
    if (app.child.exitCode !== null) break;
    await sleep(200);
  }
  if (app.child.exitCode === null) {
    await new Promise((resolve) => execFile('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], () => resolve()));
    await sleep(900);
  }
  try { app.ws.close(); } catch (_) {  }
}

async function removeDirWithRetry(dir) {
  for (let i = 0; i < 15; i += 1) {
    try { await fsp.rm(dir, { recursive: true, force: true }); return; } catch (_) { await sleep(300); }
  }
}

async function main() {
  const base = tmpDir('main');
  const userData = path.join(base, 'ud');
  const vaultParent = path.join(base, 'vaults');
  const srcDir = path.join(base, 'src');
  const folder = path.join(srcDir, 'MyGame');
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(vaultParent, { recursive: true });
  await fsp.mkdir(path.join(folder, 'bin'), { recursive: true });
  const files = {
    readme: Buffer.from('# MyGame\n\nhello folder\n', 'utf8'),
    bin: crypto.randomBytes(300 * 1024 + 5),
    big: crypto.randomBytes(32 * 1024 * 1024),
  };
  await fsp.writeFile(path.join(folder, 'README.md'), files.readme);
  await fsp.writeFile(path.join(folder, 'bin', 'data.bin'), files.bin);
  const bigPath = path.join(srcDir, 'big-video.bin');
  await fsp.writeFile(bigPath, files.big);
  const outDir = path.join(base, 'exported');
  await fsp.mkdir(outDir, { recursive: true });

  const port = 9470 + Math.floor(Math.random() * 65);
  const app = await launch(port, userData);
  try {
    await app.waitFor(`!!window.ink && typeof openCreateWorkspaceModal === 'function' && !!document.querySelector('#welcome-vault')`, 15000, 'welcome ready');
    assert.strictEqual(await app.evaluate(`document.querySelector('#welcome-vault strong')?.textContent`), '新建保险箱');
    
    await sleep(900);
    const welcomeToasts = await app.evaluate(`[...document.querySelectorAll('#toast-root .toast')].map((t) => t.textContent)`);
    assert(!welcomeToasts.some((t) => /备份/.test(t)), `no automatic backup reminder toast: ${JSON.stringify(welcomeToasts)}`);

    console.log('--- create private file vault from welcome modal ---');
    await app.evaluate(`openCreateWorkspaceModal('filevault', ${JSON.stringify(vaultParent)})`);
    await app.waitFor(`document.querySelector('#modal-root .modal-title')?.textContent.includes('新建文档集')`, 4000, 'create modal');
    const modalInfo = JSON.parse(await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const cards = [...modal.querySelectorAll('.radio-card')].map((c) => ({ text: c.innerText, selected: c.classList.contains('selected'), checked: c.querySelector('input')?.checked }));
      const inputs = [...modal.querySelectorAll('input')].map((i) => ({ type: i.type, placeholder: i.placeholder, value: i.value }));
      return JSON.stringify({ cards, inputs, label: modal.querySelector('.form-field label')?.textContent });
    })()`));
    assert.strictEqual(modalInfo.cards.length, 3, 'three workspace modes');
    assert(modalInfo.cards[2].text.includes('私人文件保险箱') && modalInfo.cards[2].selected && modalInfo.cards[2].checked, 'filevault mode preselected');
    assert.strictEqual(modalInfo.label, '保险箱名称');
    await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const text = modal.querySelector('input[type=text]');
      const passes = [...modal.querySelectorAll('input[type=password]')];
      text.value = '私人素材箱';
      text.dispatchEvent(new Event('input', { bubbles: true }));
      passes[0].value = 'correct horse battery';
      passes[0].dispatchEvent(new Event('input', { bubbles: true }));
      passes[1].value = 'correct horse battery';
      passes[1].dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await app.evaluate(`[...document.querySelectorAll('#modal-root .modal-foot button')].find((b) => b.textContent.trim() === '创建文档集').click()`);
    await app.waitFor(`state.workspace?.type === 'vault' && state.workspace?.fileOnly === true && state.workspace?.name === '私人素材箱'`, 12000, 'file-only vault created');
    await app.waitFor(`document.querySelector('#modal-root .modal-title')?.textContent.includes('保险箱文件')`, 8000, 'vault files modal auto opened');
    const openedInfo = JSON.parse(await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      return JSON.stringify({
        docs: Object.keys(state.docs || {}).length,
        toolbar: [...modal.querySelectorAll('.vault-files-toolbar button')].map((b) => ({ text: b.textContent.trim(), hidden: b.hidden })),
        progressHidden: modal.querySelector('.vault-files-progress')?.hidden,
        emptyText: document.querySelector('#editor-empty')?.innerText || '',
      });
    })()`));
    assert.strictEqual(openedInfo.docs, 0, 'no sample writing docs');
    assert(openedInfo.toolbar.some((b) => b.text === '添加任意文件…' && !b.hidden));
    assert(openedInfo.toolbar.some((b) => b.text === '添加文件夹…' && !b.hidden));
    assert(openedInfo.toolbar.some((b) => b.text === '导出全部…'));
    assert.strictEqual(openedInfo.progressHidden, true);
    assert(openedInfo.emptyText.includes('私人文件保险箱'));

    console.log('--- folder import via IPC with progress + paths displayed ---');
    const folderRes = await app.evaluate(`window.ink.vaultFilesImportPaths([], { folders: [${JSON.stringify(folder)}], jobId: 'ui-job-folder' })`);
    assert.strictEqual(folderRes.errors.length, 0, `errors: ${JSON.stringify(folderRes.errors)}`);
    assert.strictEqual(folderRes.imported.length, 2);
    await app.waitFor(`document.querySelectorAll('#modal-root .vault-file-row').length === 2`, 6000, 'folder files listed');
    const listedPaths = await app.evaluate(`[...document.querySelectorAll('#modal-root .vault-file-name')].map((n) => n.textContent).sort()`);
    assert.deepStrictEqual(listedPaths, ['MyGame/README.md', 'MyGame/bin/data.bin']);

    console.log('--- progress events + cancel a large import ---');
    const jobResult = await app.evaluate(`(async () => {
      window.__progEvents = [];
      const off = window.ink.onVaultFilesProgress((p) => {
        window.__progEvents.push({ ...p });
        if (p.jobId === 'ui-job-cancel' && (Number(p.processedBytes) || 0) > 0) {
          window.ink.vaultFilesCancel('ui-job-cancel').catch(() => {});
        }
      });
      window.__jobResult = null;
      window.ink.vaultFilesImportPaths([${JSON.stringify(bigPath)}], { jobId: 'ui-job-cancel' }).then((r) => {
        window.__jobResult = r;
        off();
      });
      return true;
    })()`);
    assert.strictEqual(jobResult, true);
    await app.waitFor(`window.__jobResult !== null`, 15000, 'cancelable import finished');
    const cancelState = JSON.parse(await app.evaluate(`JSON.stringify({ result: window.__jobResult, events: window.__progEvents.slice(0, 8), eventCount: window.__progEvents.length })`));
    assert.strictEqual(cancelState.result.cancelled, true, `cancelled result: ${JSON.stringify(cancelState.result)}`);
    assert.strictEqual(cancelState.result.imported.length, 0);
    assert(cancelState.eventCount >= 1, 'progress events received');
    assert(cancelState.events.some((e) => e.phase === 'import' && e.jobId === 'ui-job-cancel'), 'progress phase/jobId');

    console.log('--- export all preserves directory tree ---');
    const exportRes = await app.evaluate(`window.ink.vaultFilesExportAllTo({ targetDir: ${JSON.stringify(outDir)}, overwrite: false, jobId: 'ui-job-export' })`);
    assert.strictEqual(exportRes.errors.length, 0, `export errors: ${JSON.stringify(exportRes.errors)}`);
    assert.strictEqual(exportRes.exported.length, 2);
    assert((await fsp.readFile(path.join(outDir, 'MyGame', 'README.md'))).equals(files.readme));
    assert((await fsp.readFile(path.join(outDir, 'MyGame', 'bin', 'data.bin'))).equals(files.bin));

    console.log('--- close modal then empty workspace button reopens vault files ---');
    await app.evaluate(`[...document.querySelectorAll('#modal-root .modal-foot button')].find((b) => b.textContent.trim() === '关闭').click()`);
    await app.waitFor(`document.querySelectorAll('#modal-root .modal-backdrop').length === 0`, 4000, 'modal closed');
    const emptyText = await app.evaluate(`document.querySelector('#editor-empty')?.innerText || ''`);
    assert(emptyText.includes('私人文件保险箱') && emptyText.includes('打开保险箱文件'), 'empty editor hint for file vault');
    
    const secInfo = JSON.parse(await app.evaluate(`(() => {
      const card = document.querySelector('#security-card');
      if (!card) return JSON.stringify({ missing: true });
      const hint = [...card.querySelectorAll('p')].map((p) => ({ text: p.textContent, color: getComputedStyle(p).color })).find((p) => p.text.includes('备份'));
      return JSON.stringify({ className: card.className, hint });
    })()`));
    assert(!secInfo.missing && secInfo.hint && secInfo.hint.text.includes('备份完全可选') && secInfo.hint.text.includes('不影响'), `security card backup hint: ${JSON.stringify(secInfo)}`);
    assert(!/warning|danger/.test(secInfo.className), `security card neutral class: ${secInfo.className}`);
    await app.evaluate(`openBackupPanel()`);
    await app.waitFor(`(() => { const el = document.querySelector('#modal-root .backup-optional-hint'); return !!el && !el.hidden && el.textContent.includes('额外占用磁盘空间'); })()`, 8000, 'backup optional hint');
    const backupPanelInfo = JSON.parse(await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const hint = modal.querySelector('.backup-optional-hint');
      return JSON.stringify({
        text: hint?.innerText || '',
        className: hint?.className || '',
        dangerCount: modal.querySelectorAll('.danger-text, .form-error:not(:empty)').length,
        buttons: [...modal.querySelectorAll('.modal-foot button')].map((b) => b.textContent.trim()),
      });
    })()`));
    assert(backupPanelInfo.text.includes('备份只是可选建议') && backupPanelInfo.text.includes('不会自动备份'), `backup panel hint: ${JSON.stringify(backupPanelInfo)}`);
    assert(!/danger|error/.test(backupPanelInfo.className), `backup hint neutral class: ${backupPanelInfo.className}`);
    assert.strictEqual(backupPanelInfo.dangerCount, 0, `no red/danger prompt in backup panel: ${JSON.stringify(backupPanelInfo)}`);
    await app.evaluate(`[...document.querySelectorAll('#modal-root .modal-foot button')].find((b) => b.textContent.trim() === '关闭')?.click()`);
    await app.waitFor(`document.querySelectorAll('#modal-root .modal-backdrop').length === 0`, 4000, 'backup panel closed');
    await app.evaluate(`document.querySelector('#btn-empty-new').click()`);
    await app.waitFor(`document.querySelector('#modal-root .modal-title')?.textContent.includes('保险箱文件')`, 4000, 'modal reopened from empty button');
    assert.deepStrictEqual(app.errors, [], `renderer errors: ${app.errors.join(' | ')}`);
    assert.deepStrictEqual(app.logs, [], `console errors: ${app.logs.join(' | ')}`);
    console.log('UI PRIVATE FILE VAULT TESTS PASSED');
  } finally {
    await closeApp(app);
    await removeDirWithRetry(base);
  }
}

main().catch((err) => {
  console.error('UI PRIVATE FILE VAULT TESTS FAILED', err);
  process.exit(1);
});
