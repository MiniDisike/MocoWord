'use strict';

// CDP smoke test for TXT rich copy and the configurable thesaurus shortcut.
// Uses temp workspaces and a fresh user-data dir; never touches user fixtures.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');

const PROJECT_ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPage(port, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error('Electron debug page did not appear before timeout');
}

async function launch(port, userData) {
  const child = spawn(
    electronPath,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
    { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const page = await findPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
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
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  await send('Runtime.enable');
  await send('Page.enable');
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
  const waitFor = async (expression, timeoutMs = 8000, label = expression) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch (_) {}
      await sleep(100);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };
  const close = async () => {
    try {
      ws.close();
    } catch (_) {}
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) {}
  };
  return { evaluate, waitFor, close, errors, logs };
}

function readSettings(userData) {
  return JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
}

(async () => {
  const port = 9363;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-copy-shortcut-ui-'));
  const userData = path.join(base, 'user-data');
  const workspace = await createProject({ mode: 'normal', parentPath: base, name: '复制与快捷键检查' });
  const txtResult = await workspace.createDoc({
    parent: '',
    name: 'sample.txt',
    type: 'note',
    content: 'Hello world\nSecond line\n',
  });
  assert(!txtResult.error, `create txt doc: ${txtResult.error || 'ok'}`);
  const chapter = Object.values(workspace.manifest.docs).find((doc) => doc.type === 'chapter');
  const txtDoc = Object.values(workspace.manifest.docs).find((doc) => /\.txt$/i.test(doc.path || ''));
  assert(chapter && txtDoc, 'workspace has md chapter and txt doc');
  let app = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof openDoc === 'function' && typeof showEditorContextMenu === 'function' && !!state.editor",
      12000,
      'renderer loaded'
    );
    await app.evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return result.name;
    })()`);
    await app.waitFor(
      `document.querySelector('#workspace-name').textContent.includes('复制与快捷键检查')`,
      8000,
      'workspace opened'
    );
    await sleep(500);

    console.log('--- TXT rich copy context menu ---');
    await app.evaluate(`(async () => {
      await openDoc(${JSON.stringify(txtDoc.id)});
      state.suppressChange = true;
      state.editor.setDoc('Hello world\\nSecond line\\n');
      state.suppressChange = false;
    })()`);
    await app.waitFor(`state.activeId === ${JSON.stringify(txtDoc.id)}`, 6000, 'txt doc active');
    await app.evaluate(`(() => {
      state.editor.setStyles([
        { id: 's1', from: 0, to: 5, style: { color: '#c8402f', 'font-weight': 'bold' } },
        { id: 's2', from: 6, to: 11, style: { 'background-color': '#ffee88', 'text-decoration': 'underline' } },
      ]);
    })()`);
    await app.waitFor(
      `Array.isArray(activeTab().styles) && activeTab().styles.length === 2 && activeTab().content === 'Hello world\\nSecond line\\n'`,
      5000,
      'styles applied to tab'
    );

    const txtMenu = await app.evaluate(`(() => {
      state.editor.setSelection(0, 5, false);
      showEditorContextMenu({ text: 'Hello', line: 1, x: 120, y: 120, from: 0, to: 5, pos: 5 });
      const items = [...document.querySelectorAll('#context-menu .ctx-item')];
      return {
        hidden: document.querySelector('#context-menu').hidden,
        labels: items.map((el) => el.querySelector('span')?.textContent || ''),
        disabled: items.map((el) => el.disabled),
      };
    })()`);
    assert.strictEqual(txtMenu.hidden, false, 'context menu opens');
    const copyIndex = txtMenu.labels.indexOf('复制');
    const richIndex = txtMenu.labels.indexOf('复制全部格式');
    assert(copyIndex >= 0 && richIndex === copyIndex + 1, `复制全部格式 directly after 复制: ${txtMenu.labels.join(',')}`);
    assert.strictEqual(txtMenu.disabled[richIndex], false, '复制全部格式 enabled for non-empty txt');

    await app.evaluate(`(() => {
      const item = [...document.querySelectorAll('#context-menu .ctx-item')].find(
        (el) => el.querySelector('span')?.textContent === '复制全部格式'
      );
      item.click();
    })()`);
    await app.waitFor(
      `window.ink.readClipboard().then((r) => r.text === 'Hello')`,
      5000,
      'selected formatted copy text'
    );
    const selectedToast = await app.evaluate(`document.querySelector('#toast-root')?.textContent || ''`);
    assert(selectedToast.includes('已复制所选内容的全部格式'), `selection toast: ${selectedToast}`);

    const richPayload = await app.evaluate(`(() => {
      const tab = activeTab();
      const payload = window.InkRichCopy.buildFormattedClipboard(
        { content: tab.content, styles: tab.styles, from: 0, to: 5 },
        { layer: window.InkStyleLayer }
      );
      return payload;
    })()`);
    assert.strictEqual(richPayload.text, 'Hello');
    assert.strictEqual(richPayload.selected, true);
    assert(richPayload.html.includes('color:#c8402f'), 'clipboard html carries text color');
    assert(richPayload.html.includes('font-weight:bold'), 'clipboard html carries bold');
    assert(richPayload.html.startsWith('<div>') && richPayload.html.endsWith('</div>'), 'clipboard html wrapper');

    await app.evaluate(`(() => {
      hideContextMenu();
      state.editor.setSelection(0, 0, false);
      showEditorContextMenu({ text: '', line: 1, x: 120, y: 120 });
      const item = [...document.querySelectorAll('#context-menu .ctx-item')].find(
        (el) => el.querySelector('span')?.textContent === '复制全部格式'
      );
      item.click();
    })()`);
    let fullCopyText = '';
    for (let i = 0; i < 30 && !fullCopyText; i += 1) {
      await sleep(100);
      fullCopyText = await app.evaluate(`window.ink.readClipboard().then((r) => r.text)`);
    }
    assert.strictEqual(fullCopyText.replace(/\r\n/g, '\n'), 'Hello world\nSecond line\n', 'no selection copies whole document');
    const fullCopyToast = await app.evaluate(`document.querySelector('#toast-root')?.textContent || ''`);
    assert(fullCopyToast.includes('已复制全部格式'), `full copy toast: ${fullCopyToast}`);

    console.log('--- MD context menu does not show TXT rich copy ---');
    await app.evaluate(`(async () => {
      hideContextMenu();
      await openDoc(${JSON.stringify(chapter.id)});
    })()`);
    await app.waitFor(`state.activeId === ${JSON.stringify(chapter.id)}`, 6000, 'md chapter active');
    const mdMenu = await app.evaluate(`(() => {
      showEditorContextMenu({ text: '', line: 1, x: 120, y: 120, from: 0, to: 1, pos: 1 });
      const labels = [...document.querySelectorAll('#context-menu .ctx-item')].map(
        (el) => el.querySelector('span')?.textContent || ''
      );
      hideContextMenu();
      return labels;
    })()`);
    assert(!mdMenu.includes('复制全部格式'), `md menu has no TXT rich copy: ${mdMenu.join(',')}`);

    console.log('--- configurable thesaurus shortcut ---');
    const initial = await app.evaluate(`(() => {
      syncAppearanceControls();
      const btn = document.querySelector('#btn-thesaurus-shortcut');
      return { shortcut: state.settings.thesaurus.shortcut, text: btn.textContent.trim(), title: btn.title };
    })()`);
    assert.strictEqual(initial.shortcut, 'Ctrl+Q', 'default shortcut Ctrl+Q');
    assert.strictEqual(initial.text, 'Ctrl+Q', 'settings button shows Ctrl+Q');
    assert(initial.title.includes('点击后按下新的快捷键'), `button title: ${initial.title}`);

    const recording = await app.evaluate(`(async () => {
      document.querySelector('#btn-thesaurus-shortcut').click();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const btn = document.querySelector('#btn-thesaurus-shortcut');
      return {
        recording: state.shortcutRecording,
        text: btn.textContent.trim(),
        cls: btn.className,
        toast: document.querySelector('#toast-root')?.textContent || '',
      };
    })()`);
    assert.strictEqual(recording.recording, true, 'click enters recording mode');
    assert.strictEqual(recording.text, '请按快捷键…', 'recording label');
    assert(recording.cls.includes('recording'), 'recording style class');
    assert(recording.toast.includes('请按下 2 键或 3 键组合'), `recording toast: ${recording.toast}`);

    const changed = await app.evaluate(`(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      const btn = document.querySelector('#btn-thesaurus-shortcut');
      return {
        recording: state.shortcutRecording,
        shortcut: state.settings.thesaurus.shortcut,
        text: btn.textContent.trim(),
        toast: document.querySelector('#toast-root')?.textContent || '',
      };
    })()`);
    assert.strictEqual(changed.recording, false, 'recording ends after valid combination');
    assert.strictEqual(changed.shortcut, 'Ctrl+Alt+K', '3-key combination recorded');
    assert.strictEqual(changed.text, 'Ctrl+Alt+K', 'button shows recorded combination');
    assert(changed.toast.includes('近义词快捷键已设为 Ctrl+Alt+K'), `changed toast: ${changed.toast}`);
    await sleep(900);
    assert.strictEqual(readSettings(userData).thesaurus.shortcut, 'Ctrl+Alt+K', 'recorded shortcut persisted');

    const oldHotkey = await app.evaluate(`(async () => {
      hideThesaurus();
      state.suppressChange = true;
      state.editor.setDoc('夜色温柔');
      state.suppressChange = false;
      state.editor.setSelection(0, 2, false);
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Y',
          code: 'KeyY',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 350));
      return { open: state.thesaurus.open };
    })()`);
    assert.strictEqual(oldHotkey.open, false, 'old Ctrl+Shift+Y no longer opens thesaurus');

    const newHotkey = await app.evaluate(`(async () => {
      hideThesaurus();
      state.editor.setSelection(0, 2, false);
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 550));
      return { open: state.thesaurus.open, word: state.thesaurus.word };
    })()`);
    assert.strictEqual(newHotkey.open, true, 'new Ctrl+Alt+K opens thesaurus');
    assert.strictEqual(newHotkey.word, '夜色', 'new hotkey uses current selection');

    const menuLabel = await app.evaluate(`(() => {
      hideThesaurus();
      state.editor.setSelection(0, 2, false);
      showEditorContextMenu({ text: '夜色', line: 1, x: 140, y: 140, from: 0, to: 2, pos: 2 });
      const row = [...document.querySelectorAll('#context-menu .ctx-item')].find(
        (el) => el.querySelector('span')?.textContent === '近义词 / 成语推荐'
      );
      const shortcut = row?.querySelector('.shortcut')?.textContent || '';
      hideContextMenu();
      return shortcut;
    })()`);
    assert.strictEqual(menuLabel, 'Ctrl+Alt+K', 'context menu shows configured shortcut');

    const reset = await app.evaluate(`(async () => {
      document.querySelector('#btn-reset-thesaurus-shortcut').click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return {
        shortcut: state.settings.thesaurus.shortcut,
        text: document.querySelector('#btn-thesaurus-shortcut').textContent.trim(),
        toast: document.querySelector('#toast-root')?.textContent || '',
      };
    })()`);
    assert.strictEqual(reset.shortcut, 'Ctrl+Q', 'reset restores default');
    assert.strictEqual(reset.text, 'Ctrl+Q', 'reset updates button label');
    assert(reset.toast.includes('近义词快捷键已恢复为 Ctrl+Q'), `reset toast: ${reset.toast}`);
    await sleep(900);
    assert.strictEqual(readSettings(userData).thesaurus.shortcut, 'Ctrl+Q', 'reset persisted');

    const defaultHotkey = await app.evaluate(`(async () => {
      hideThesaurus();
      state.editor.setSelection(0, 2, false);
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', ctrlKey: true, bubbles: true, cancelable: true })
      );
      await new Promise((resolve) => setTimeout(resolve, 550));
      return { open: state.thesaurus.open, word: state.thesaurus.word };
    })()`);
    assert.strictEqual(defaultHotkey.open, true, 'default Ctrl+Q opens thesaurus after reset');
    assert.strictEqual(defaultHotkey.word, '夜色', 'default hotkey selection');

    const oldAfterReset = await app.evaluate(`(async () => {
      hideThesaurus();
      state.editor.setSelection(0, 2, false);
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      return state.thesaurus.open;
    })()`);
    assert.strictEqual(oldAfterReset, false, 'old custom hotkey stops working after reset');

    const badShortcut = await app.evaluate(`(async () => {
      document.querySelector('#btn-thesaurus-shortcut').click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F13', code: 'F13', bubbles: true, cancelable: true })
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        recording: state.shortcutRecording,
        shortcut: state.settings.thesaurus.shortcut,
        toast: document.querySelector('#toast-root')?.textContent || '',
      };
    })()`);
    assert.strictEqual(badShortcut.recording, true, 'invalid combination keeps recording mode');
    assert.strictEqual(badShortcut.shortcut, 'Ctrl+Q', 'invalid combination does not change setting');
    assert(badShortcut.toast.includes('请输入 2 键或 3 键组合'), `invalid toast: ${badShortcut.toast}`);
    const cancelled = await app.evaluate(`(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      return state.shortcutRecording;
    })()`);
    assert.strictEqual(cancelled, false, 'Esc cancels recording without changing shortcut');

    assert.deepStrictEqual(app.errors, [], 'no renderer exceptions');
    assert(
      !app.logs.join('').includes('Invalid accelerator'),
      `no invalid accelerator in main log: ${app.logs.join('').slice(-800)}`
    );
    console.log('COPY / SHORTCUT UI TESTS PASSED');
  } finally {
    if (app) await app.close();
    await sleep(400);
    try {
      await fsp.rm(base, { recursive: true, force: true });
    } catch (_) {}
  }
})().catch((err) => {
  console.error('COPY / SHORTCUT UI TEST FAILED', err);
  process.exit(1);
});
