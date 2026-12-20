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
    `inkwell-ui-sprint1-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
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
  const waitFor = async (expression, timeoutMs = 8000, label = expression) => {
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
  const click = async (selector, { button = 'left', clickCount = 1 } = {}) => {
    const rect = await rectOf(selector);
    await mouse('mouseMoved', rect.x, rect.y, 'none');
    await mouse('mousePressed', rect.x, rect.y, button, clickCount);
    await mouse('mouseReleased', rect.x, rect.y, button, clickCount);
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
    await sleep(120);
  };
  const key = async (keyName, modifiers = 0) => {
    const map = {
      Escape: { code: 'Escape', vk: 27 },
      Enter: { code: 'Enter', vk: 13, text: '\r' },
      Home: { code: 'Home', vk: 36 },
      End: { code: 'End', vk: 35 },
      'ArrowUp': { code: 'ArrowUp', vk: 38 },
      'ArrowDown': { code: 'ArrowDown', vk: 40 },
      z: { code: 'KeyZ', vk: 90 },
      s: { code: 'KeyS', vk: 83 },
    };
    const info = map[keyName] || { code: keyName, vk: 0 };
    const base = {
      key: keyName,
      code: info.code,
      windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk,
      modifiers,
    };
    await send('Input.dispatchKeyEvent', {
      type: info.text && !modifiers ? 'keyDown' : 'rawKeyDown',
      ...base,
      ...(info.text && !modifiers ? { text: info.text } : {}),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(180);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOTS, name);
    await fsp.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${file}`);
    return file;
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
    key,
    screenshot,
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
    try {
      await new Promise((resolve) => {
        execFile('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], () => resolve());
      });
    } catch (_) {
      
    }
    await sleep(800);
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
  await sleep(350);
}

async function prepareWorkspace(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: 'Sprint1 UI' });
  const root = ws.root;
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const research = Object.values(ws.manifest.docs).find((doc) => doc.type === 'research');
  const chapter = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '甲章',
    type: 'chapter',
    content: [
      '# 甲章 文本工具',
      '',
      '第一段没有空行。',
      '第二段紧跟着。',
      '',
      '',
      '',
      '第三段前面有空行。',
      '',
      '雾港的灯。雾港的船。',
      '',
      '另一处雾港在选区之外。',
      '',
    ].join('\n'),
  })).doc;
  await ws.createDoc({
    parent: '正文/第一卷',
    name: '乙章.md',
    type: 'chapter',
    content: '# 乙章\n\n乙章内容。\n',
  });
  await ws.createDoc({
    parent: '正文/第一卷',
    name: '丙章.md',
    type: 'chapter',
    content: '# 丙章\n\n丙章内容。\n',
  });
  await ws.createDoc({
    parent: '正文/第二卷',
    name: '丁章.md',
    type: 'chapter',
    content: '# 丁章\n\n丁章内容。\n',
  });
  await ws.createDoc({
    parent: '正文/第二卷',
    name: '戊章.md',
    type: 'chapter',
    content: '# 戊章\n\n戊章内容。\n',
  });
  await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 5,
    sourceQuote: '沈砚',
    researchDocId: research.id,
  });
  const note = await ws.createNote({
    title: 'UI 回收便签',
    sourceDocId: chapter.id,
    sourceQuote: '第一段没有空行。',
    sourceLine: 3,
    targetResearchDocId: research.id,
  });
  await ws.writeDoc({ docId: chapter.id, content: '# 甲章 文本工具\n\n第一段没有空行。\n第二段紧跟着。\n\n\n\n第三段前面有空行。\n\n雾港的灯。雾港的船。\n\n另一处雾港在选区之外。\n' });
  await ws.saveManifest();
  return { root, chapterId: chapter.id, researchId: research.id, noteId: note.note.id, vol2 };
}

async function phaseA(app, workspace) {
  console.log('--- UI Phase A：工作区 / 章节 / 文本工具 / 回收站 / 草稿 ---');
  await app.waitFor(
    "typeof window.applyWorkspace === 'function' && typeof window.activeTab === 'function'",
    12000,
    'renderer 加载完成'
  );
  await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
    if (result.error) throw new Error(result.message);
    window.applyWorkspace(result);
    return result.name;
  })()`);
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('Sprint1 UI')", 8000, '工作区打开');
  await sleep(400);

  
  await app.click('#side-tabs .side-tab[data-side="chapters"]');
  await app.waitFor("document.querySelectorAll('#chapter-list .chapter-row').length >= 6", 5000, '章节列表');
  const beforeOrder = await app.evaluate(
    "[...document.querySelectorAll('#chapter-list .chapter-row')].map((el) => el.querySelector('.chapter-name').textContent)"
  );
  await app.click('#chapter-list .chapter-row');
  await app.click('#btn-chapter-down');
  await sleep(500);
  const afterDown = await app.evaluate(
    "[...document.querySelectorAll('#chapter-list .chapter-row')].map((el) => el.querySelector('.chapter-name').textContent)"
  );
  assert.notDeepStrictEqual(afterDown, beforeOrder, '按钮下移改变顺序');
  const publicState = await app.evaluate('window.ink.currentWorkspace()');
  assert.strictEqual(publicState.orderMode, 'manual', '按钮排序写入 manual');
  await app.screenshot('sprint1-01-chapters.png');

  
  const dragged = await app.evaluate(`(() => {
    const groups = [...document.querySelectorAll('#chapter-list .chapter-group')];
    const rows = [...groups[0].querySelectorAll('.chapter-row')];
    if (rows.length < 2) return false;
    const source = rows[0];
    const target = rows[rows.length - 1];
    const dt = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: rect.left + 8, clientY: rect.top + rect.height - 2,
    }));
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: rect.left + 8, clientY: rect.top + rect.height - 2,
    }));
    source.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return true;
  })()`);
  assert(dragged, '拖拽事件已派发');
  await sleep(900);
  await app.screenshot('sprint1-02-chapter-drag.png');

  
  await app.clickText('#chapter-list .chapter-row', '甲章');
  await app.click('#btn-chapter-move');
  await app.waitFor("document.querySelector('#modal-root .modal')", 3000, '移动弹窗');
  await app.evaluate(`(() => {
    const select = document.querySelector('#modal-root .modal-backdrop:last-child .modal-body select');
    const target = ${JSON.stringify(workspace.vol2.id)};
    select.value = target;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '移动', { contains: false, last: true });
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('移动到')",
    3000,
    '移动确认'
  );
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '移动', { contains: false, last: true });
  await sleep(1100);
  const movedState = await app.evaluate('window.ink.currentWorkspace()');
  const movedChapter = Object.values(movedState.docs).find((doc) => doc.title.includes('甲章') || doc.path.includes('甲章'));
  assert(movedChapter, '移动后章节仍存在');
  assert(movedChapter.path.startsWith('正文/第二卷/'), '跨卷移动更新路径');
  await app.screenshot('sprint1-03-cross-volume.png');

  
  const orderBeforeReopen = await app.evaluate(
    "[...document.querySelectorAll('#chapter-list .chapter-row')].map((el) => el.querySelector('.chapter-name').textContent)"
  );
  await app.evaluate(`(async () => {
    await window.ink.closeWorkspace();
    const state = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
    if (state.error) throw new Error(state.message);
    window.applyWorkspace(state);
    return true;
  })()`);
  await sleep(900);
  await app.click('#side-tabs .side-tab[data-side="chapters"]');
  await app.waitFor("document.querySelectorAll('#chapter-list .chapter-row').length >= 6", 5000, '重开章节列表');
  const orderAfterReopen = await app.evaluate(
    "[...document.querySelectorAll('#chapter-list .chapter-row')].map((el) => el.querySelector('.chapter-name').textContent)"
  );
  assert.deepStrictEqual(orderAfterReopen, orderBeforeReopen, '重开后顺序保持');
  await app.screenshot('sprint1-04-reopen-order.png');

  
  await app.clickText('#chapter-list .chapter-row', '甲章');
  await app.waitFor("window.activeTab() && window.activeTab().title.includes('甲章')", 5000, '打开甲章');
  const beforeTidy = await app.evaluate('window.activeTab().content');
  await app.click('#btn-more-doc');
  await app.waitFor("document.querySelector('#context-menu') && !document.querySelector('#context-menu').hidden", 3000, '文档菜单');
  await app.clickText('#context-menu .ctx-item', '文本整理与替换…');
  await app.waitFor("document.querySelector('#tidy-apply')", 3000, '文本工具弹窗');
  await app.screenshot('sprint1-05-text-tools.png');
  await app.click('#tidy-apply');
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('应用文本整理')",
    3000,
    '整理确认'
  );
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '应用整理', { contains: false, last: true });
  await sleep(1200);
  const afterTidy = await app.evaluate('window.activeTab().content');
  assert(afterTidy.includes('第一段没有空行。\n\n第二段紧跟着。'), '自动隔行插入空行');
  assert(!afterTidy.includes('\n\n\n\n第三段'), '压缩连续空行');
  const docId = await app.evaluate('window.activeTab().docId');
  const versions = await app.evaluate(`window.ink.listVersions(${JSON.stringify(docId)})`);
  assert(
    versions.some((version) => String(version.label).includes('文本整理前快照')),
    '应用前创建版本快照'
  );
  await app.screenshot('sprint1-06-tidy-applied.png');
  await app.key('z', 2);
  await sleep(500);
  const undoneTidy = await app.evaluate('window.activeTab().content');
  assert.strictEqual(undoneTidy, beforeTidy, 'Ctrl+Z 单步撤销整理');

  
  await app.evaluate('window.openTextToolsModal()');
  await app.waitFor("document.querySelector('#text-tab-replace')", 3000, '替换标签');
  await app.evaluate("document.querySelector('#text-tab-replace').click()");
  await app.fill('#find-query', '雾港');
  await app.fill('#find-replacement', '雾都');
  await app.evaluate("document.querySelector('#find-preview').click()");
  await sleep(500);
  const previewText = await app.evaluate(
    "document.querySelector('#find-apply').closest('.text-tool-section').querySelector('.tool-stat').textContent"
  );
  assert(/命中\s*3/.test(previewText.replace(/\s+/g, ' ')), `预览命中 3 处：${previewText}`);
  await app.screenshot('sprint1-07-replace-preview.png');
  await app.evaluate("document.querySelector('#find-apply').click()");
  await sleep(1100);
  const afterLiteral = await app.evaluate('window.activeTab().content');
  assert(afterLiteral.includes('雾都的灯。雾都的船。'), '普通替换按字面执行');
  await app.key('z', 2);
  await sleep(500);
  assert.strictEqual(await app.evaluate('window.activeTab().content'), beforeTidy, 'Ctrl+Z 撤销普通替换');

  
  await app.evaluate('window.openTextToolsModal()');
  await app.waitFor("document.querySelector('#text-tab-replace')", 3000, '替换标签 2');
  await app.evaluate("document.querySelector('#text-tab-replace').click()");
  await app.fill('#find-query', '雾(.)');
  await app.fill('#find-replacement', '雾[$1]');
  await app.evaluate(`(() => { const el = document.querySelector('#find-mode'); el.value = 'regex'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await app.evaluate("document.querySelector('#find-preview').click()");
  await sleep(500);
  await app.evaluate("document.querySelector('#find-apply').click()");
  await sleep(1100);
  const afterRegex = await app.evaluate('window.activeTab().content');
  assert(afterRegex.includes('雾[港]的灯。雾[港]的船。'), '正则捕获组替换');
  await app.key('z', 2);
  await sleep(400);

  
  await app.evaluate(`(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => (el.textContent || '').includes('雾港的灯'));
    if (!line) return false;
    line.setAttribute('data-ui-line', '1');
    return true;
  })()`);
  await app.click('[data-ui-line="1"]');
  await app.key('Home');
  await app.key('End', 8);
  const selectedText = await app.evaluate(
    "(() => { const tab = window.activeTab(); if (!tab || !tab.selection) return ''; return tab.content.slice(tab.selection.from, tab.selection.to); })()"
  );
  assert(selectedText.includes('雾港的灯'), '键盘选中当前行');
  await app.evaluate('window.openTextToolsModal()');
  await app.waitFor("document.querySelector('#text-tool-scope')", 3000, '选区范围弹窗');
  const scopeValue = await app.evaluate("document.querySelector('#text-tool-scope').value");
  assert.strictEqual(scopeValue, 'selection', '有选区时默认作用范围是选区');
  const scopeHintText = await app.evaluate(
    "document.querySelector('#text-tool-scope').closest('.tool-scope').textContent"
  );
  assert(scopeHintText.includes('当前选区'), '选区范围清楚显示');
  await app.evaluate("document.querySelector('#text-tab-replace').click()");
  await app.fill('#find-query', '雾港');
  await app.fill('#find-replacement', '雾都');
  await app.evaluate("document.querySelector('#find-preview').click()");
  await sleep(500);
  const selectionStat = await app.evaluate(
    "document.querySelector('#find-apply').closest('.text-tool-section').querySelector('.tool-stat').textContent"
  );
  assert(/命中\s*2/.test(selectionStat.replace(/\s+/g, ' ')), `选区内命中 2 处：${selectionStat}`);
  await app.evaluate("document.querySelector('#find-apply').click()");
  await sleep(1100);
  const afterSelection = await app.evaluate('window.activeTab().content');
  assert(afterSelection.includes('雾都的灯。雾都的船。'), '选区替换成功');
  assert(afterSelection.includes('另一处雾港在选区之外。'), '选区外内容未被替换');
  await app.key('z', 2);
  await sleep(400);
  await app.key('Escape');
  await sleep(300);

  
  await app.evaluate('window.openTextToolsModal()');
  await app.waitFor("document.querySelector('#find-mode')", 3000, '替换面板 3');
  await app.evaluate("document.querySelector('#text-tab-replace').click()");
  await app.fill('#find-query', '([ ');
  await app.evaluate(`(() => { const el = document.querySelector('#find-mode'); el.value = 'regex'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await app.evaluate("document.querySelector('#find-preview').click()");
  await sleep(400);
  const badRegexError = await app.evaluate(
    "document.querySelector('#find-apply').closest('.text-tool-section').querySelector('.form-error').textContent"
  );
  assert(badRegexError.includes('正则表达式无效'), '非法正则提示');
  await app.fill('#find-query', '');
  await app.evaluate("document.querySelector('#find-preview').click()");
  await sleep(300);
  const emptyError = await app.evaluate(
    "document.querySelector('#find-apply').closest('.text-tool-section').querySelector('.form-error').textContent"
  );
  assert(emptyError.includes('不能为空'), '空查找词拒绝');
  await app.key('Escape');

  
  await app.click('#side-tabs .side-tab[data-side="files"]');
  await app.waitFor("document.querySelectorAll('#file-tree .tree-row').length > 3", 4000, '文件树');
  await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('#file-tree .tree-row')];
    const row = rows.find((el) => (el.textContent || '').includes('甲章'));
    if (!row) return false;
    row.setAttribute('data-ui-target', '1');
    return true;
  })()`);
  await app.click('[data-ui-target="1"]', { button: 'right' });
  await app.clickText('#context-menu .ctx-item', '删除', { contains: false });
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('删除这篇文档')", 3000, '删除确认');
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '移到回收站', { contains: false, last: true });
  await sleep(900);
  const afterDelete = await app.evaluate('window.ink.currentWorkspace()');
  assert(!Object.values(afterDelete.docs).some((doc) => doc.id === workspace.chapterId), '删除后文档从 manifest 移除');
  await app.click('#btn-open-trash');
  await app.waitFor("document.querySelectorAll('#modal-root .trash-item').length >= 1", 5000, '回收站列表');
  await app.screenshot('sprint1-08-trash.png');
  await app.click('#modal-root .trash-item .trash-actions .mini-btn.accent');
  await sleep(1400);
  const afterRestore = await app.evaluate('window.ink.currentWorkspace()');
  assert(afterRestore.docs[workspace.chapterId], '恢复后 docId 回到 manifest');
  const treeHasRestored = await app.evaluate(`(() => [...document.querySelectorAll('#file-tree .tree-row')].some((el) => (el.textContent || '').includes('甲章')))()`);
  assert(treeHasRestored, '恢复后文件树出现文档');
  const researchAfterRestore = await app.evaluate(`window.ink.readDoc(${JSON.stringify(workspace.researchId)})`);
  assert(!researchAfterRestore.error && researchAfterRestore.content.includes(workspace.noteId), '恢复后便签回链仍在');
  await app.screenshot('sprint1-09-restored.png');
  await app.key('Escape');
  await sleep(300);

  
  await app.click('#side-tabs .side-tab[data-side="search"]');
  await app.fill('#search-input', '雾港的灯');
  await sleep(1000);
  const searchResultsText = await app.evaluate("document.querySelector('#search-results').textContent");
  assert(searchResultsText.includes('甲章'), '恢复后检索能命中文档');
  await app.screenshot('sprint1-09b-search-after-restore.png');

  
  const purgeDocId = await app.evaluate(`(async () => {
    const created = await window.ink.createDoc({ parent: '正文/第一卷', name: 'UI彻底删除.md', type: 'chapter' });
    if (created.error) throw new Error(created.message);
    const deleted = await window.ink.deleteDoc({ docId: created.doc.id });
    if (deleted.error) throw new Error(deleted.message);
    window.syncWorkspaceData(deleted);
    return created.doc.id;
  })()`);
  assert(purgeDocId, '创建并删除待彻底删除文档');
  await app.evaluate('window.openTrashModal()');
  await app.waitFor(
    "[...document.querySelectorAll('#modal-root .trash-item')].some((el) => el.textContent.includes('UI彻底删除'))",
    5000,
    '待彻底删除记录'
  );
  const purgeButtonFound = await app.evaluate(`(() => {
    const item = [...document.querySelectorAll('#modal-root .trash-item')].find((el) => el.textContent.includes('UI彻底删除'));
    if (!item) return false;
    const button = [...item.querySelectorAll('button')].find((el) => el.textContent.includes('彻底删除'));
    if (!button) return false;
    button.setAttribute('data-ui-click', '1');
    return true;
  })()`);
  assert(purgeButtonFound, '彻底删除按钮');
  await app.click('[data-ui-click="1"]');
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('彻底删除')",
    3000,
    '彻底删除确认'
  );
  await domClickLastModalButton(app, '永久删除');
  await sleep(900);
  const afterPurge = await app.evaluate("document.querySelector('#modal-root .modal').textContent");
  assert(!afterPurge.includes('UI彻底删除'), '彻底删除后记录消失');
  await app.key('Escape');
  await sleep(300);

  
  await app.evaluate(`(async () => {
    const created = await window.ink.createDoc({ parent: '正文/第一卷', name: 'UI清空.md', type: 'chapter' });
    if (created.error) throw new Error(created.message);
    const deleted = await window.ink.deleteDoc({ docId: created.doc.id });
    if (deleted.error) throw new Error(deleted.message);
    window.syncWorkspaceData(deleted);
    return true;
  })()`);
  await app.evaluate('window.openTrashModal()');
  await app.waitFor(
    "[...document.querySelectorAll('#modal-root .trash-item')].some((el) => el.textContent.includes('UI清空'))",
    5000,
    '待清空记录'
  );
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '清空回收站', { contains: false, last: true });
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('清空回收站')",
    3000,
    '清空第一次确认'
  );
  await domClickLastModalButton(app, '继续');
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('再次确认')",
    3000,
    '清空第二次确认'
  );
  await domClickLastModalButton(app, '永久清空');
  await sleep(900);
  const emptyText = await app.evaluate("document.querySelector('#modal-root .trash-empty')?.textContent || ''");
  assert(emptyText.includes('回收站是空的'), '清空后回收站为空');
  await app.screenshot('sprint1-09c-trash-empty.png');
  await app.key('Escape');
  await sleep(300);
  await app.click('#side-tabs .side-tab[data-side="chapters"]');
  await app.clickText('#chapter-list .chapter-row', '乙章');
  await app.waitFor("window.activeTab() && window.activeTab().title.includes('乙章')", 5000, '打开乙章');
  await app.click('.cm-content');
  for (let i = 0; i < 24; i += 1) {
    await app.send('Input.insertText', { text: '字' });
    await sleep(250);
  }
  const editingDocId = await app.evaluate('window.activeTab().docId');
  const draftPath = path.join(workspace.root, '.inkwell', 'recovery', `${editingDocId}.json`);
  assert(fs.existsSync(draftPath), '连续输入 6 秒后应写入恢复草稿');
  await sleep(1800);
  assert(!fs.existsSync(draftPath), '停止输入并自动保存后应清理草稿');
  
  const crashContent = await app.evaluate(`(async () => {
    await window.saveTab(window.activeTab(), { force: true, silent: true });
    const tab = window.activeTab();
    const content = tab.content + '\\n\\n崩溃前未保存的草稿内容。\\n';
    const result = await window.ink.writeRecovery({
      docId: tab.docId,
      content,
      title: tab.title,
      path: tab.meta.path,
      type: tab.meta.type || 'chapter',
      encoding: tab.encoding,
      eol: tab.eol,
      bom: tab.bom,
    });
    if (result.error) throw new Error(result.message);
    return content;
  })()`);
  assert(fs.existsSync(draftPath), '崩溃草稿已写入');
  await closeApp(app);
  return { draftPath, crashContent, editingDocId };
}

async function phaseB(app, workspace, previous) {
  console.log('--- UI Phase B：重启后恢复中心 ---');
  await app.waitFor(
    "typeof window.applyWorkspace === 'function' && typeof window.activeTab === 'function'",
    12000,
    'renderer 加载完成（B）'
  );
  await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
    if (result.error) throw new Error(result.message);
    window.applyWorkspace(result);
    return result.name;
  })()`);
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('Sprint1 UI')", 8000, '工作区重开');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('恢复中心')", 6000, '恢复中心弹窗');
  await app.screenshot('sprint1-10-recovery.png');
  await app.click('#modal-root .recovery-item .recovery-actions .mini-btn.accent');
  await sleep(700);
  const restored = await app.evaluate('({ content: window.activeTab().content, dirty: window.activeTab().dirty })');
  assert(restored.content.includes('崩溃前未保存的草稿内容'), '恢复草稿载入编辑器');
  assert.strictEqual(restored.dirty, true, '恢复草稿标记为未保存');
  await app.clickText('.toast .toast-action', '立即保存', { contains: false, last: true });
  await sleep(1200);
  assert(!fs.existsSync(previous.draftPath), '保存后草稿文件清理');
  const saved = await app.evaluate(`window.ink.readDoc(${JSON.stringify(previous.editingDocId)})`);
  assert(!saved.error && saved.content.includes('崩溃前未保存的草稿内容'), '草稿已写入正式文档');
  await app.screenshot('sprint1-11-recovered-saved.png');
  
  await app.evaluate(`(async () => {
    await window.ink.closeWorkspace();
    const state = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
    window.applyWorkspace(state);
    return true;
  })()`);
  await sleep(1600);
  const hasRecoveryModal = await app.evaluate(
    "Boolean(document.querySelector('#modal-root .modal-title')?.textContent.includes('恢复中心'))"
  );
  assert.strictEqual(hasRecoveryModal, false, '保存后不再提示恢复');
  await app.screenshot('sprint1-12-no-recovery.png');

  
  const laterDocId = await app.evaluate('window.activeTab().docId');
  const laterPath = path.join(workspace.root, '.inkwell', 'recovery', `${laterDocId}.json`);
  await app.evaluate(`(async () => {
    const tab = window.activeTab();
    const result = await window.ink.writeRecovery({
      docId: tab.docId,
      content: tab.content + '\\n\\n稍后处理与丢弃测试草稿。\\n',
      title: tab.title,
      path: tab.meta.path,
      type: tab.meta.type || 'chapter',
    });
    if (result.error) throw new Error(result.message);
    return true;
  })()`);
  assert(fs.existsSync(laterPath), '稍后处理草稿已写入');
  await app.evaluate('window.checkRecovery({ manual: true })');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('恢复中心')", 5000, '恢复中心（稍后）');
  await app.clickText('#modal-root .modal-backdrop:last-child .modal-foot button', '稍后处理', { contains: false, last: true });
  await sleep(400);
  assert(fs.existsSync(laterPath), '稍后处理后草稿保留');
  await app.evaluate('window.checkRecovery({ manual: true })');
  await app.waitFor("document.querySelector('#modal-root .recovery-item')", 5000, '恢复中心（丢弃）');
  await app.clickText('#modal-root .recovery-item .recovery-actions button', '丢弃草稿', { contains: false, last: true });
  await app.waitFor(
    "document.querySelector('#modal-root .modal-backdrop:last-child .modal-title')?.textContent.includes('丢弃这份草稿')",
    3000,
    '丢弃确认'
  );
  await domClickLastModalButton(app, '丢弃');
  await sleep(500);
  assert(!fs.existsSync(laterPath), '丢弃后草稿文件删除');
  await closeApp(app);
}

(async () => {
  const base = tmpDir('workspace');
  const userDataA = tmpDir('userdata');
  const userDataB = tmpDir('userdata');
  await fsp.mkdir(base, { recursive: true });
  await fsp.mkdir(userDataA, { recursive: true });
  await fsp.mkdir(userDataB, { recursive: true });
  const workspace = await prepareWorkspace(base);
  const portA = 9410 + Math.floor(Math.random() * 100);
  const portB = portA + 120;
  let appA = null;
  let appB = null;
  try {
    appA = await launch(portA, userDataA);
    const previous = await phaseA(appA, workspace);
    appA = null;

    appB = await launch(portB, userDataB);
    await phaseB(appB, workspace, previous);
    appB = null;
    console.log('SPRINT 1 UI TESTS PASSED');
  } finally {
    try {
      if (appA) await closeApp(appA);
    } catch (_) {
      
    }
    try {
      if (appB) await closeApp(appB);
    } catch (_) {
      
    }
    await removeDirWithRetry(base);
    await removeDirWithRetry(userDataA);
    await removeDirWithRetry(userDataB);
  }
})().catch((err) => {
  console.error('SPRINT 1 UI TEST FAILED', err);
  process.exit(1);
});

