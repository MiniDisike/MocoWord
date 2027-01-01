'use strict';

// CDP smoke test: opening one TXT in a large folder should show the document first,
// then hydrate the full sidebar without disturbing the open tab.
// Uses temp workspaces and a fresh user-data dir; never touches user fixtures.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn } = require('child_process');
const electronPath = require('electron');

const PROJECT_ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getJson(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json', timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function removeDir(dir) {
  for (let i = 0; i < 15; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await sleep(300);
    }
  }
}

async function main() {
  const base = path.join(os.tmpdir(), `moco-quick-ui-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  const root = path.join(base, 'Desktop');
  const userData = path.join(base, 'user-data');
  await fsp.mkdir(path.join(root, '正文', '第一卷'), { recursive: true });
  await fsp.mkdir(path.join(root, '资料'), { recursive: true });
  await fsp.mkdir(userData, { recursive: true });
  const fileCount = 500;
  await Promise.all(
    Array.from({ length: fileCount }, (_, i) =>
      fsp.writeFile(path.join(root, '正文', '第一卷', `章${String(i).padStart(3, '0')}.txt`), `正文 ${i}`, 'utf8')
    )
  );
  await fsp.writeFile(path.join(root, '资料', '设定.md'), '# 设定\n', 'utf8');
  const target = path.join(root, '无标题.txt');
  const targetContent = '大逃杀一样的地图。\n但是又';
  await fsp.writeFile(target, targetContent, 'utf8');

  const port = 9400 + Math.floor(Math.random() * 300);
  const startedAt = Date.now();
  const child = spawn(
    electronPath,
    [
      '.',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userData}`,
      '--disable-gpu',
      target,
    ],
    { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    output += String(chunk);
  });

  let ws = null;
  try {
    let page = null;
    const pageDeadline = Date.now() + 30000;
    while (Date.now() < pageDeadline) {
      try {
        const pages = await getJson(port);
        page = pages.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
        if (page) break;
      } catch (_) {
        
      }
      await sleep(40);
    }
    if (!page) throw new Error(`Electron debug page did not appear:\n${output}`);

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const exceptions = [];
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
      } else if (data.method === 'Runtime.exceptionThrown') {
        exceptions.push(
          `${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`
        );
      }
    };
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    await send('Runtime.enable');
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text || 'evaluate failed');
      }
      return result.result?.value;
    };

    const stateExpr = `(() => ({
      hasWorkspace: typeof state !== 'undefined' && !!state.workspace,
      quick: typeof state !== 'undefined' && state.workspace?.quick === true,
      docs: typeof state !== 'undefined' ? Object.keys(state.docs || {}).length : 0,
      tabs: typeof state !== 'undefined' ? (state.tabs || []).length : 0,
      title: typeof state !== 'undefined' ? (state.tabs?.[0]?.title || '') : '',
      content: typeof state !== 'undefined' ? (state.tabs?.[0]?.content || '') : '',
      activePath: typeof state !== 'undefined' ? (state.tabs?.[0]?.meta?.path || '') : '',
    }))()`;

    let targetShownAt = 0;
    let quickObserved = false;
    let quickDocs = 0;
    let hydratedAt = 0;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      let info = null;
      try {
        info = await evaluate(stateExpr);
      } catch (_) {
        info = null;
      }
      if (info?.hasWorkspace && info.quick) {
        quickObserved = true;
        quickDocs = info.docs;
      }
      if (!targetShownAt && info?.tabs >= 1 && info.activePath === '无标题.txt' && info.content === targetContent) {
        targetShownAt = Date.now();
      }
      if (info?.hasWorkspace && !info.quick && info.docs === fileCount + 2 && info.tabs >= 1) {
        hydratedAt = Date.now();
        assert.strictEqual(info.title, '无标题', '补全工作区后标签标题应保持正确');
        assert.strictEqual(info.content, targetContent, '补全工作区后正文不应被改动');
        assert.strictEqual(info.activePath, '无标题.txt', '补全工作区后仍打开目标文档');
        break;
      }
      await sleep(25);
    }
    assert(targetShownAt > 0, '目标 TXT 应在超时前显示出来');
    assert(hydratedAt > 0, '后台补扫应完成并恢复完整工作区状态');
    if (quickObserved) {
      assert.strictEqual(quickDocs, 1, '快速打开首屏只应包含目标文档');
    }
    // 在直接打开的单文件工作区点击 +：新文件必须自动成为当前标签，而不是只出现在文件树里。
    await evaluate(`document.querySelector('#btn-new-doc').click(); true`);
    let addedTxt = null;
    const addDeadline = Date.now() + 12000;
    while (Date.now() < addDeadline) {
      try {
        const info = await evaluate(`(() => {
          const active = state.tabs.find((tab) => tab.docId === state.activeId);
          return active ? { path: active.meta?.path || '', content: active.content, tabs: state.tabs.length } : null;
        })()`);
        if (info && info.path !== '无标题.txt' && /无标题[^/]*\.txt$/.test(info.path) && info.content === '') {
          addedTxt = info;
          break;
        }
      } catch (_) {}
      await sleep(50);
    }
    assert(addedTxt, '点击 + 新建 txt 后应自动打开新文档');
    assert(addedTxt.tabs >= 2, '新建 txt 后应新增标签并处于激活状态');
    assert.strictEqual(exceptions.length, 0, `渲染进程不应抛异常：${exceptions.join('\n')}`);
    console.log(
      `QUICK OPEN UI TEST PASSED · target ${targetShownAt - startedAt}ms · hydrated ${
        hydratedAt - startedAt
      }ms · quick observed=${quickObserved}`
    );
  } finally {
    try {
      ws?.close();
    } catch (_) {
      
    }
    try {
      child.kill();
    } catch (_) {
      
    }
    await sleep(500);
    await removeDir(base);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
