'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');
const A = require('../shared/annotations');

const PROJECT_ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `moke-anno-save-ui-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

async function sidecarAnnotationCount(root, docId) {
  const payload = JSON.parse(
    await fsp.readFile(path.join(root, '.inkwell', 'sidecar', `${docId}.json`), 'utf8')
  );
  return A.countAnnotations(
    payload.markers.filter((marker) => marker.kind === 'anno').map((marker) => marker.raw).join('\n')
  );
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
  throw new Error('Electron 调试页面在超时前没有出现');
}

async function launch(port, userData) {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: PROJECT_ROOT,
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
      const details = data.params.exceptionDetails;
      errors.push(`${details.text} ${details.exception?.description || ''}`);
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      logs.push(data.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
    if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') logs.push(data.params.entry.text);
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
  const click = async (selector) => {
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`找不到可见元素：${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none', buttons: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1, buttons: 0 });
    await sleep(240);
  };
  const clickText = async (selector, text) => {
    const clicked = await evaluate(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const el = items.find((node) => (node.textContent || '').trim().includes(${JSON.stringify(text)}));
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`找不到文字按钮：${text}（${selector}）`);
    await sleep(240);
  };
  const insertText = async (text) => {
    await send('Input.insertText', { text });
    await sleep(50);
  };
  const pressModKey = async (key, code, vk, modifiers = 2) => {
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers,
      ...(key.length === 1 ? { text: key, unmodifiedText: key } : {}),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    await sleep(120);
  };
  const replacePopupText = async (text) => {
    await evaluate(`(() => {
      const ta = document.querySelector('.anno-pop-text');
      ta.focus();
      ta.select();
      return true;
    })()`);
    await insertText(text);
  };
  return { child, ws, send, evaluate, waitFor, click, clickText, replacePopupText, pressModKey, errors, logs, output: () => output };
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

function addAnno(raw, at, spec) {
  const data = A.normalizeData({ id: A.newId('ann'), createdAt: A.nowIso(), ...spec });
  return { data, ...A.insertMarkerAt(raw, at, data) };
}

async function prepareNormalFixture(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '批注保存界面测试' });
  const ch1 = ws.orderedChapters()[0];
  const ch1Clean = ['# 第一章 灯下', '', '“你迟到了。”沈砚说。', '', '沈砚把瞳中环按进掌心。', ''].join('\n');
  let ch1Mixed = ch1Clean;
  const idx1 = ch1Mixed.indexOf('沈砚') + 2;
  ch1Mixed = addAnno(ch1Mixed, idx1, {
    anchor: 'range', quote: '沈砚', lineText: '“你迟到了。”沈砚说。', line: 3, text: '旧批注一',
  }).content;
  await ws.writeDoc({ docId: ch1.id, content: ch1Mixed });
  const ch2Clean = ['# 第二章 渡口', '', '沈砚在渡口等船。', '', '“船来了。”船夫说。', ''].join('\n');
  let ch2Mixed = ch2Clean;
  ch2Mixed = addAnno(ch2Mixed, ch2Mixed.indexOf('等船') + 2, {
    anchor: 'range', quote: '等船', lineText: '沈砚在渡口等船。', line: 3, text: '旧批注二',
  }).content;
  const ch2 = (await ws.createDoc({ parent: '正文/第一卷', name: '第二章 渡口.md', type: 'chapter', content: ch2Mixed })).doc;
  return {
    root: ws.root,
    ch1Id: ch1.id,
    ch2Id: ch2.id,
    ch1Path: path.join(ws.root, ch1.path.replace(/\//g, path.sep)),
    ch2Path: path.join(ws.root, ch2.path.replace(/\//g, path.sep)),
    ch1Clean,
    ch2Clean,
  };
}

async function loadWorkspace(app, root) {
  await app.waitFor(`!!window.ink && typeof openWorkspaceByPath === 'function' && !!window.InkAnnotations && !document.querySelector('#welcome').hidden`, 15000, 'welcome ready');
  await app.evaluate(`openWorkspaceByPath(${JSON.stringify(root)}).then(() => true)`);
  await app.waitFor(`state.workspace && activeDoc()?.type === 'chapter' && document.querySelector('#editor-empty').hidden`, 12000, 'workspace opened');
}

async function testNormalSaveBarriers(base) {
  console.log('--- normal workspace: Ctrl+S / Ctrl+W / version restore / external load ---');
  const data = await prepareNormalFixture(path.join(base, 'normal'));
  const profile = tmpDir('profile-normal');
  await fsp.mkdir(profile, { recursive: true });
  const port = 9600 + Math.floor(Math.random() * 50);
  const app = await launch(port, profile);
  try {
    await loadWorkspace(app, data.root);
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true`, 3000, 'annotation mode');
    await app.click('.cm-anno-range-widget');
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'popup open focused');

    console.log('--- Ctrl+S with uncommitted popup draft ---');
    await app.replacePopupText('Ctrl+S 新批注');
    const dirtyBeforeSave = await app.evaluate(`state.annotationPopup.dirty === true && !state.editor.getContent().includes('Ctrl+S 新批注')`);
    assert.strictEqual(dirtyBeforeSave, true, 'draft not yet committed before Ctrl+S');
    await app.pressModKey('s', 'KeyS', 83);
    await app.waitFor(`!!document.querySelector('#status-save')?.textContent.includes('已保存')`, 3000, 'save status updated');
    await sleep(250);
    let disk = await fsp.readFile(data.ch1Path, 'utf8');
    assert(!disk.includes('ink:anno'), 'main document stays clean after Ctrl+S');
    assert.strictEqual(await sidecarAnnotationCount(data.root, data.ch1Id), 1, 'Ctrl+S flushed popup draft to sidecar');
    assert.strictEqual(await app.evaluate(`state.annotationPopup.dirty === false`), true, 'popup no longer dirty after Ctrl+S');

    console.log('--- Ctrl+W with uncommitted popup draft ---');
    await app.replacePopupText('Ctrl+W 新批注');
    const beforeW = await app.evaluate(`state.annotationPopup.dirty === true && !state.editor.getContent().includes('Ctrl+W 新批注')`);
    assert.strictEqual(beforeW, true, 'draft not yet committed before Ctrl+W');
    await app.pressModKey('w', 'KeyW', 87);
    await app.waitFor(`!state.tabs.some((t) => t.docId === ${JSON.stringify(data.ch1Id)})`, 4000, 'ch1 tab closed');
    disk = await fsp.readFile(data.ch1Path, 'utf8');
    assert(!disk.includes('ink:anno'), 'main document stays clean after Ctrl+W');
    const sidecarText = await fsp.readFile(path.join(data.root, '.inkwell', 'sidecar', `${data.ch1Id}.json`), 'utf8');
    assert(sidecarText.includes('Ctrl+W 新批注'), 'Ctrl+W flushed and saved popup draft to sidecar');
    assert.strictEqual(await sidecarAnnotationCount(data.root, data.ch1Id), 1);
    assert.strictEqual(await app.evaluate(`state.annotationPopup.open`), false, 'popup closed with tab');
    await app.evaluate(`openDoc(${JSON.stringify(data.ch1Id)}).then(() => true)`);
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch1Id)} && state.editor.getAnnotations().length === 1`, 5000, 'ch1 reopened with annotation');
    const reopenedNote = await app.evaluate(`state.editor.getAnnotations()[0].data.text`);
    assert.strictEqual(reopenedNote, 'Ctrl+W 新批注');

    console.log('--- version restore refreshes annotation badge & closes stale popup ---');
    await app.evaluate(`openDoc(${JSON.stringify(data.ch2Id)}).then(() => true)`);
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch2Id)} && state.editor.getAnnotations().length === 1`, 5000, 'ch2 active');
    if (!(await app.evaluate('state.annotationMode === true'))) await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true`, 3000, 'annotation mode for ch2');
    assert.strictEqual(await app.evaluate(`document.querySelector('#annotation-count').textContent`), '1');
    const version = await app.evaluate(`window.ink.saveVersion({ docId: ${JSON.stringify(data.ch2Id)}, label: 'v1-一条批注', note: 'baseline', kind: 'manual' }).then((r) => r.version || r)`);
    assert(version && (version.id || version.revId), `version saved: ${JSON.stringify(version)}`);
    const second = await app.evaluate(`(() => {
      const text = state.editor.getContent();
      const idx = text.indexOf('等船') + 2;
      const data = window.InkAnnotations.normalizeData({ id: window.InkAnnotations.newId('ann'), anchor: 'range', quote: '等船', lineText: '沈砚在渡口等船。', line: 3, text: '第二条', createdAt: window.InkAnnotations.nowIso() });
      state.editor.applyChange({ from: idx, to: idx, text: window.InkAnnotations.serializeMarker(data), focus: false });
      return state.editor.getAnnotations().length;
    })()`);
    assert.strictEqual(second, 2);
    await app.waitFor(`document.querySelector('#annotation-count').textContent === '2'`, 3000, 'badge 2');
    await app.evaluate(`saveActiveTabNow().then(() => true)`);
    assert.strictEqual(await sidecarAnnotationCount(data.root, data.ch2Id), 2);
    await app.click('.cm-anno-range-widget');
    await app.waitFor(`state.annotationPopup.open`, 3000, 'popup open before restore');
    const revArg = JSON.stringify({ ...version, id: version.id || version.revId });
    await app.evaluate(`window.__restoreDone = false; restoreVersion(${JSON.stringify(data.ch2Id)}, ${revArg}).then(() => { window.__restoreDone = true; }); true`);
    await app.waitFor(`!!document.querySelector('#modal-root .modal-title')?.textContent.includes('恢复这个版本')`, 4000, 'restore confirm modal');
    await app.clickText('#modal-root button', '恢复');
    await app.waitFor(`window.__restoreDone === true`, 6000, 'restore finished');
    await app.waitFor(`state.editor.getAnnotations().length === 1 && document.querySelector('#annotation-count').textContent === '1'`, 4000, 'badge refreshed to 1 after restore');
    assert.strictEqual(await app.evaluate(`state.annotationPopup.open`), false, 'stale popup closed on version restore');
    assert.strictEqual(await sidecarAnnotationCount(data.root, data.ch2Id), 1, 'restored version persisted');

    console.log('--- load external version closes stale popup & refreshes badge ---');
    await app.click('.cm-anno-range-widget');
    await app.waitFor(`state.annotationPopup.open`, 3000, 'popup open before external load');
    
    let externalMixed = data.ch2Clean;
    externalMixed = addAnno(externalMixed, externalMixed.indexOf('等船') + 2, {
      anchor: 'range', quote: '等船', lineText: '沈砚在渡口等船。', line: 3, text: '外部改写后的批注',
    }).content;
    externalMixed = addAnno(externalMixed, externalMixed.indexOf('船来了') + 3, {
      anchor: 'range', quote: '船来了', lineText: '“船来了。”船夫说。', line: 5, text: '外部新增第二条',
    }).content;
    await fsp.writeFile(data.ch2Path, externalMixed, 'utf8');
    await app.waitFor(`!!document.querySelector('#modal-root .modal-title')?.textContent.includes('外部文件已更新')`, 10000, 'external update modal');
    await app.clickText('#modal-root button', '载入外部版本');
    await app.waitFor(`!state.annotationPopup.open && state.editor.getAnnotations().length === 3 && document.querySelector('#annotation-count').textContent === '3'`, 6000, 'external loaded: popup closed, badge 3');
    const extTexts = await app.evaluate(`state.editor.getAnnotations().map((a) => a.data.text).sort()`);
    assert.deepStrictEqual(extTexts, ['外部改写后的批注', '外部新增第二条', '旧批注二'].sort());
    assert.strictEqual(A.countAnnotations(await fsp.readFile(data.ch2Path, 'utf8')), 2, 'external version persists');
    assert.deepStrictEqual(app.errors, [], `renderer errors: ${app.errors.join(' | ')}`);
    assert.deepStrictEqual(app.logs, [], `console errors: ${app.logs.join(' | ')}`);
  } finally {
    await closeApp(app);
    await removeDirWithRetry(profile);
  }
}

async function testVaultPreLockFlush(base) {
  console.log('--- vault: flush before lock (auto-lock / suspend path) ---');
  const password = 'correct horse battery staple';
  const ws = await createProject({ mode: 'vault', parentPath: path.join(base, 'vault'), name: '批注保存保险箱', password });
  const ch = ws.orderedChapters()[0];
  const clean = ['# 第一章', '', '沈砚在渡口等船。', ''].join('\n');
  let mixed = clean;
  mixed = addAnno(mixed, mixed.indexOf('等船') + 2, {
    anchor: 'range', quote: '等船', lineText: '沈砚在渡口等船。', line: 3, text: '锁定前的旧批注',
  }).content;
  await ws.writeDoc({ docId: ch.id, content: mixed });
  ws.lock();

  const profile = tmpDir('profile-vault');
  await fsp.mkdir(profile, { recursive: true });
  const port = 9650 + Math.floor(Math.random() * 40);
  const app = await launch(port, profile);
  try {
    await app.waitFor(`!!window.ink && typeof openWorkspaceByPath === 'function' && !document.querySelector('#welcome').hidden`, 15000, 'welcome ready');
    await app.evaluate(`openWorkspaceByPath(${JSON.stringify(ws.root)}).then(() => true)`);
    await app.waitFor(`!!document.querySelector('#modal-root .modal-title')?.textContent.includes('解锁保险箱')`, 6000, 'unlock modal');
    await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const input = modal.querySelector('input[type=password]');
      input.value = ${JSON.stringify(password)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await app.clickText('#modal-root button', '解锁');
    await app.waitFor(`!!state.workspace && state.workspace.type === 'vault' && !state.vaultLocked && activeDoc()?.type === 'chapter' && state.editor.getAnnotations().length === 1`, 12000, 'vault unlocked and doc open');
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true`, 3000, 'vault annotation mode');
    await app.click('.cm-anno-range-widget');
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'vault popup open');
    await app.replacePopupText('自动锁定前刚写的新批注');
    const pending = await app.evaluate(`state.annotationPopup.dirty === true && !state.editor.getContent().includes('自动锁定前刚写的新批注')`);
    assert.strictEqual(pending, true, 'vault draft pending before lock');
    
    await app.evaluate(`window.ink.lockVault('idle').then(() => true)`);
    await app.waitFor(`state.vaultLocked === true && document.querySelector('#vault-lock-screen').hidden === false`, 6000, 'vault locked after flush');
    assert.strictEqual(await app.evaluate(`state.annotationPopup.open`), false, 'popup closed on vault lock');
    
    await app.click('#btn-unlock');
    await app.waitFor(`!!document.querySelector('#modal-root .modal-title')?.textContent.includes('解锁保险箱')`, 5000, 'unlock modal after lock');
    await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const input = modal.querySelector('input[type=password]');
      input.value = ${JSON.stringify(password)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await app.clickText('#modal-root button', '解锁');
    await app.waitFor(`!!state.workspace && state.workspace.type === 'vault' && !state.vaultLocked`, 12000, 'vault unlocked again');
    await app.evaluate(`openDoc(${JSON.stringify(ch.id)}).then(() => true)`);
    await app.waitFor(`state.editor.getAnnotations().length === 1 && state.editor.getAnnotations()[0].data.text === '自动锁定前刚写的新批注'`, 8000, 'pre-lock draft persisted after unlock');
    assert.deepStrictEqual(app.errors, [], `renderer errors: ${app.errors.join(' | ')}`);
    assert.deepStrictEqual(app.logs, [], `console errors: ${app.logs.join(' | ')}`);
  } finally {
    await closeApp(app);
    await removeDirWithRetry(profile);
  }
}

(async () => {
  const base = tmpDir('data');
  await fsp.mkdir(base, { recursive: true });
  try {
    await testNormalSaveBarriers(base);
    await testVaultPreLockFlush(base);
    console.log('ANNOTATION SAVE UI TEST PASSED');
  } finally {
    await removeDirWithRetry(base);
  }
})().catch((err) => {
  console.error('ANNOTATION SAVE UI TEST FAILED', err);
  process.exit(1);
});
