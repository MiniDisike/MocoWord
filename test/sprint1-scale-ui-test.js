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
  return path.join(
    os.tmpdir(),
    `inkwell-ui-scale-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
  );
}

async function prepareScaleWorkspace(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '300章压测' });
  const volumes = [];
  for (let v = 1; v <= 10; v += 1) {
    const volume = (await ws.createVolume({ name: `第${v}卷` })).volume;
    volumes.push(volume);
  }
  let count = 1;
  for (let v = 0; v < volumes.length; v += 1) {
    for (let i = 1; i <= 30; i += 1) {
      count += 1;
      await ws.createDoc({
        parent: `正文/${volumes[v].title}`,
        name: `第${v + 1}卷-第${i}章.md`,
        type: 'chapter',
        content: `# 第${v + 1}卷 第${i}章\n\n沈砚走进雾港。第 ${count} 段测试文字。\n`,
      });
    }
  }
  await ws.saveManifest();
  return { root: ws.root, count: Object.values(ws.manifest.docs).filter((doc) => doc.type === 'chapter').length };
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
  throw new Error('调试页面未出现');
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
    await new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], () => resolve());
    });
    await sleep(700);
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
  console.warn(`cleanup warning: ${dir}`);
  return false;
}

(async () => {
  const base = tmpDir('workspace');
  const userData = tmpDir('userdata');
  await fsp.mkdir(base, { recursive: true });
  await fsp.mkdir(userData, { recursive: true });
  const workspace = await prepareScaleWorkspace(base);
  assert(workspace.count >= 300, `应生成至少 300 章，实际 ${workspace.count}`);
  const port = 9600 + Math.floor(Math.random() * 100);
  let app = null;
  try {
    const child = spawn(
      electronPath,
      ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
      { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const page = await findPage(port);
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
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
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result?.value;
    };
    const waitFor = async (expression, timeoutMs = 15000, label = expression) => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        try {
          if (await evaluate(expression)) return true;
        } catch (_) {
          
        }
        await sleep(150);
      }
      throw new Error(`等待超时：${label}`);
    };
    app = { child, ws, evaluate };
    await waitFor("typeof window.applyWorkspace === 'function'", 15000, 'renderer');
    await evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return true;
    })()`);
    await waitFor("document.querySelector('#workspace-name').textContent.includes('300章压测')", 15000, '工作区');
    await evaluate("document.querySelector('#side-tabs .side-tab[data-side=\"chapters\"]').click()");
    await waitFor("document.querySelectorAll('#chapter-list .chapter-row').length >= 300", 15000, '300 章列表');
    const metrics = await evaluate(`(() => {
      const list = document.querySelector('#chapter-list');
      const t0 = performance.now();
      window.renderChapterList();
      const t1 = performance.now();
      list.scrollTop = list.scrollHeight;
      const t2 = performance.now();
      return {
        renderMs: t1 - t0,
        scrollMs: t2 - t1,
        rows: list.querySelectorAll('.chapter-row').length,
        scrollHeight: list.scrollHeight,
        scrollTop: list.scrollTop,
      };
    })()`);
    console.log('300 章 UI metrics', metrics);
    assert(metrics.rows >= 300, '章节行数');
    assert(metrics.renderMs < 200, `300 章渲染应 <200ms，实际 ${metrics.renderMs}ms`);
    assert(metrics.scrollTop > 0, '可滚动到底部');
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fsp.writeFile(path.join(SHOTS, 'sprint1-13-300-chapters.png'), Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${path.join(SHOTS, 'sprint1-13-300-chapters.png')}`);

    
    const reorder = await evaluate(`(async () => {
      const state = await window.ink.currentWorkspace();
      const ids = Object.values(state.docs).filter((doc) => doc.type === 'chapter')
        .sort((a, b) => (a.order || 0) - (b.order || 0)).map((doc) => doc.id).reverse();
      const t0 = performance.now();
      const result = await window.ink.reorderChapters({ orderedIds: ids });
      const ms = performance.now() - t0;
      if (result.error) throw new Error(result.message);
      return { ms, orderMode: result.orderMode };
    })()`);
    console.log('300 章排序 metrics', reorder);
    assert.strictEqual(reorder.orderMode, 'manual', '手动排序模式');
    assert(reorder.ms < 500, `300 章排序应 <500ms，实际 ${reorder.ms}ms`);
    console.log('SPRINT 1 SCALE UI TESTS PASSED');
  } finally {
    if (app) await closeApp(app);
    await removeDirWithRetry(base);
    await removeDirWithRetry(userData);
  }
})().catch((err) => {
  console.error('SPRINT 1 SCALE UI TEST FAILED', err);
  process.exit(1);
});
