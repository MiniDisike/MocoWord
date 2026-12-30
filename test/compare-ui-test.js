'use strict';


const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');

const PROJECT_ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `inkwell-ui-compare-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) {
      throw new Error(`EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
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
      await sleep(140);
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
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
  };
  return { child, ws, send, evaluate, waitFor, screenshot, setViewport, errors, output: () => output };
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
      await sleep(350);
    }
  }
  return false;
}

async function main() {
  const base = tmpDir('main');
  const userData = path.join(base, 'ud');
  await fsp.mkdir(userData, { recursive: true });

  const ws = await createProject({ mode: 'normal', parentPath: base, name: 'Compare UI' });
  await ws.createDoc({
    parent: '正文/第一卷',
    name: '对照甲.md',
    type: 'chapter',
    content: '# 对照甲\n\n甲章的内容用于分屏对照。\n',
  });
  await ws.createDoc({
    parent: '正文/第一卷',
    name: '对照乙.md',
    type: 'chapter',
    content: '# 对照乙\n\n乙章的内容用于分屏对照。\n',
  });
  const chapters = Object.values(ws.manifest.docs).filter((doc) => doc.type === 'chapter' && /对照/.test(doc.name || doc.title || ''));
  assert.ok(chapters.length >= 2, 'workspace should contain two compare chapters');
  const first = chapters[0];
  const second = chapters[1];

  const port = 9520 + Math.floor(Math.random() * 100);
  let app = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(
      "typeof window.openDoc === 'function' && typeof window.applyLanguage === 'function' && document.querySelector('#btn-compare')",
      15000,
      'renderer ready'
    );

    console.log('--- credits brand follows language ---');
    const zhBrand = await app.evaluate("document.querySelector('#app-credits-brand')?.textContent");
    assert.strictEqual(zhBrand, '墨Co Word', `zh-CN credits brand: ${zhBrand}`);
    await app.evaluate("applyLanguage('en').then(() => true)");
    await app.waitFor("document.querySelector('#app-credits-brand')?.textContent === 'MocoWord'", 5000, 'en credits brand');
    await app.evaluate("applyLanguage('zh-CN').then(() => true)");
    await app.waitFor("document.querySelector('#app-credits-brand')?.textContent === '墨Co Word'", 5000, 'zh-CN credits brand back');

    console.log('--- open workspace and two tabs ---');
    const opened = await app
      .evaluate(`(async () => {
        const result = await window.ink.openWorkspacePath(${JSON.stringify(ws.root)});
        if (result && result.error) throw new Error(result.message || 'open failed');
        // 本测试显式打开两篇对照文档；跳过自动打开默认章节，避免多出第三个标签。
        window.applyWorkspace(result, { skipAutoOpen: true });
        return 'ok';
      })()`)
      .catch((e) => 'EVAL-ERR: ' + e.message);
    console.log('openWorkspacePath:', opened);
    assert.strictEqual(opened, 'ok', `workspace opens: ${opened}`);
    await app.waitFor("state.workspace && Object.keys(state.docs).length >= 2", 15000, 'workspace docs loaded');
    await app.evaluate(`openDoc(${JSON.stringify(first.id)}).then(() => true)`);
    await app.evaluate(`openDoc(${JSON.stringify(second.id)}).then(() => true)`);
    await app.waitFor('state.tabs.length >= 2', 6000, 'two tabs open');

    const disabledAfterTwo = await app.evaluate("document.querySelector('#btn-compare').disabled");
    assert.strictEqual(disabledAfterTwo, false, 'compare button enables with two open tabs');

    console.log('--- open split compare ---');
    await app.evaluate("document.querySelector('#btn-compare').click(); true");
    await app.waitFor("!document.querySelector('#compare-pane').hidden", 5000, 'compare pane opens');
    await app.waitFor("document.querySelector('#editor-host-2 .cm-editor')", 5000, 'second editor mounted');
    const optionCount = await app.evaluate("document.querySelector('#compare-doc').options.length");
    assert.strictEqual(optionCount, 2, `compare dropdown lists open tabs (${optionCount})`);
    const compareId = await app.evaluate('state.compareId');
    assert(compareId, 'compare doc selected');
    await app.waitFor(
      "document.querySelector('#editor-host-2').textContent.length > 0",
      5000,
      'compare pane shows content'
    );
    const pressed = await app.evaluate("document.querySelector('#btn-compare').getAttribute('aria-pressed')");
    assert.strictEqual(pressed, 'true', 'button reports pressed state');
    await app.screenshot('compare-01-split.png');

    console.log('--- narrow window: sidebar + inspector + split stay usable ---');
    await app.setViewport(1120, 800);
    await app.evaluate("(() => { showInspector('appearance'); return true; })()");
    await app.waitFor(
      "(() => { const el = document.querySelector('.inspector'); return el && getComputedStyle(el).display !== 'none'; })()",
      5000,
      'inspector visible'
    );
    const narrow = await app.evaluate(`(() => {
      const wrap = document.querySelector('.editor-wrap');
      const main = document.querySelector('#editor-host').getBoundingClientRect().width;
      const cmp = document.querySelector('#compare-pane').getBoundingClientRect().width;
      return { main, cmp, overflow: wrap.scrollWidth - wrap.clientWidth };
    })()`);
    assert(narrow.main >= 240, `main editor keeps usable width at 1120px (${Math.round(narrow.main)}px)`);
    assert(narrow.cmp >= 200, `compare pane keeps usable width at 1120px (${Math.round(narrow.cmp)}px)`);
    assert(narrow.overflow <= 1, `no horizontal overflow at 1120px (${narrow.overflow}px)`);
    await app.screenshot('compare-02-narrow-1120.png');
    await app.evaluate("(() => { if (typeof hideInspector === 'function') hideInspector(); return true; })()");
    await app.setViewport(1440, 900);

    console.log('--- drag divider adjusts split width ---');
    const dividerPos = await app.evaluate(`(() => {
      const r = document.querySelector('#compare-divider').getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    assert(dividerPos.y > 0, 'divider visible for dragging');
    const widthBefore = await app.evaluate("document.querySelector('#compare-pane').getBoundingClientRect().width");
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dividerPos.x, y: dividerPos.y, button: 'left', clickCount: 1 });
    await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerPos.x - 60, y: dividerPos.y, button: 'left', buttons: 1 });
    const midDrag = await app.evaluate(
      "({ resizing: document.body.classList.contains('resizing-compare'), width: document.querySelector('#compare-pane').getBoundingClientRect().width })"
    );
    assert(midDrag.resizing, 'resizing state active while dragging');
    await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerPos.x - 120, y: dividerPos.y, button: 'left', buttons: 1 });
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dividerPos.x - 120, y: dividerPos.y, button: 'left', clickCount: 1 });
    const widthAfter = await app.evaluate(`(() => ({
      width: document.querySelector('#compare-pane').getBoundingClientRect().width,
      resizing: document.body.classList.contains('resizing-compare'),
      basis: document.querySelector('#compare-pane').style.flexBasis,
      stored: localStorage.getItem('ink-compare-basis'),
    }))()`);
    assert(!widthAfter.resizing, 'resizing state cleared after drag');
    assert(
      Math.abs(widthAfter.width - (widthBefore + 120)) <= 4,
      `pane widens with drag (${Math.round(widthBefore)} -> ${Math.round(widthAfter.width)}, expect ~${Math.round(widthBefore + 120)})`
    );
    assert(widthAfter.stored, 'dragged width persisted for next time');
    await app.screenshot('compare-03-dragged.png');

    console.log('--- double-click resets split width ---');
    await app.evaluate(
      "(() => { document.querySelector('#compare-divider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; })()"
    );
    await app.waitFor("!document.querySelector('#compare-pane').style.flexBasis", 3000, 'split width reset');
    assert.strictEqual(
      await app.evaluate("localStorage.getItem('ink-compare-basis')"),
      null,
      'stored width cleared on reset'
    );

    console.log('--- switch compared document ---');
    const other = compareId === first.id ? second.id : first.id;
    const switched = await app.evaluate(`(() => {
      const select = document.querySelector('#compare-doc');
      select.value = ${JSON.stringify(other)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`);
    assert.strictEqual(switched, other, 'compare select accepts other doc');
    await app.waitFor(`state.compareId === ${JSON.stringify(other)}`, 4000, 'state follows select');
    const marker = other === first.id ? '甲章的内容' : '乙章的内容';
    await app.waitFor(
      `document.querySelector('#editor-host-2').textContent.includes(${JSON.stringify(marker)})`,
      5000,
      'compare pane switched content'
    );

    console.log('--- closing compared tab keeps pane consistent ---');
    const closing = compareId === first.id ? first.id : second.id;
    await app.evaluate(`closeTab(${JSON.stringify(closing)}).then(() => true)`);
    await app.waitFor('state.tabs.length === 1', 6000, 'tab closed');
    await app.waitFor(
      "state.compareId && state.tabs.some((t) => t.docId === state.compareId)",
      5000,
      'compare pane re-pointed at an open tab'
    );

    console.log('--- close compare ---');
    await app.evaluate("document.querySelector('#compare-close').click(); true");
    await app.waitFor("document.querySelector('#compare-pane').hidden", 4000, 'compare pane closes');
    const disabledAfterOne = await app.evaluate("document.querySelector('#btn-compare').disabled");
    assert.strictEqual(disabledAfterOne, true, 'button disables again with a single tab');

    assert.deepStrictEqual(app.errors, [], `no renderer exceptions: ${JSON.stringify(app.errors)}`);
    console.log('COMPARE UI TEST PASSED');
  } catch (err) {
    if (app) {
      try {
        console.error('output tail:', app.output().split('\n').slice(-30).join('\n'));
      } catch (_) {
        
      }
    }
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (app) await closeApp(app);
    await removeDirWithRetry(base);
  }
}

main();
