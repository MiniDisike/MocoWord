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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `inkwell-ui-format-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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

async function launch(port, userData, extraEnv = {}) {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: PROJECT_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
  });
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
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(`EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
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
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`找不到可见元素：${selector}`);
    return rect;
  };
  const click = async (selector) => {
    const rect = await rectOf(selector);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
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
        return ${contains ? `value.includes(${JSON.stringify(text)})` : `value === ${JSON.stringify(text)}`};
      });
      const el = ${last ? 'matches[matches.length - 1]' : 'matches[0]'};
      if (!el) return false;
      el.setAttribute('data-ui-click', '1');
      return true;
    })()`);
    if (!found) throw new Error(`找不到文字按钮：${text}（${selector}）`);
    await click('[data-ui-click="1"]');
    await evaluate("document.querySelector('[data-ui-click=\"1\"]')?.removeAttribute('data-ui-click')");
  };
  return { child, ws, send, evaluate, waitFor, click, clickText, errors, output: () => output };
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

const READ = "window.activeTab() ? window.activeTab().content : ''";
const READ_STYLES = "window.activeTab() ? window.activeTab().styles : []";

(async () => {
  const base = tmpDir('workspace');
  const userData = tmpDir('userdata');
  await fsp.mkdir(base, { recursive: true });
  await fsp.mkdir(userData, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: 'Format UI' });
  await ws.createDoc({
    parent: '正文/第一卷',
    name: '格式章',
    type: 'chapter',
    content: '**粗体**\n普通一行\n## 二级标题\n> 引用 **重点**\n1. 有序 **第一**\n- 无序项\n[链接](https://example.com) 与【方头括号】“中文引号”《书名号》（圆括号）\n',
  });
  await ws.saveManifest();
  const port = 9710 + Math.floor(Math.random() * 100);
  let app = null;
  let defaultUserData = null;
  let defaultDocsRoot = null;
  try {
    app = await launch(port, userData);
    await app.waitFor("typeof window.applyWorkspace === 'function' && typeof window.activeTab === 'function'", 15000, 'renderer 加载');
    await app.evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(ws.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return true;
    })()`);
    await app.waitFor("document.querySelector('#workspace-name').textContent.includes('Format UI')", 8000, '工作区打开');
    await app.click('#side-tabs .side-tab[data-side="chapters"]');
    await app.waitFor("document.querySelectorAll('#chapter-list .chapter-row').length >= 1", 5000, '章节列表');
    await app.clickText('#chapter-list .chapter-row', '格式章');
    await app.waitFor("window.activeTab() && window.activeTab().title.includes('格式章')", 5000, '打开格式章');
    await app.click('.cm-content');
    await sleep(300);

    console.log('--- Markdown 标记默认隐藏，开关显示 ---');
    assert.strictEqual(await app.evaluate('state.showMdSymbols'), false, '默认不显示 Markdown 标记');
    const setCursorToEnd = async () => {
      await app.evaluate('state.editor.setSelection(state.editor.getDocLength())');
      await sleep(300);
    };
    await setCursorToEnd();
    const renderedLines = await app.evaluate("[...document.querySelectorAll('.cm-line')].map((el) => el.textContent)");
    const rendered = renderedLines.join('\n');
    assert(rendered.includes('粗体') && !rendered.includes('**'), `默认隐藏强调标记：${JSON.stringify(renderedLines)}`);
    assert(rendered.includes('二级标题') && !rendered.includes('## 二级标题'), `默认隐藏标题标记：${JSON.stringify(renderedLines)}`);
    assert(rendered.includes('引用') && !rendered.includes('> 引用'), `默认隐藏引用标记：${JSON.stringify(renderedLines)}`);
    assert(rendered.includes('1.') && rendered.includes('有序'), `有序列表保留序号：${JSON.stringify(renderedLines)}`);
    assert(rendered.includes('•') && rendered.includes('无序项') && !rendered.includes('- 无序项'), `无序列表渲染为圆点：${JSON.stringify(renderedLines)}`);
    assert(rendered.includes('链接') && !rendered.includes('https://example.com'), `链接只显示文字：${JSON.stringify(renderedLines)}`);
    assert(
      rendered.includes('【方头括号】') &&
        rendered.includes('“中文引号”') &&
        rendered.includes('《书名号》') &&
        rendered.includes('（圆括号）'),
      `正文标点不被隐藏：${JSON.stringify(renderedLines)}`
    );

    await app.click('#set-show-symbols');
    await sleep(300);
    assert.strictEqual(await app.evaluate('state.showMdSymbols'), true, '开关可以显示 Markdown 标记');
    const shownLines = await app.evaluate("[...document.querySelectorAll('.cm-line')].map((el) => el.textContent)");
    const shown = shownLines.join('\n');
    assert(shown.includes('**粗体**'), `显示强调标记：${JSON.stringify(shownLines)}`);
    assert(shown.includes('## 二级标题'), `显示标题标记：${JSON.stringify(shownLines)}`);
    assert(shown.includes('https://example.com'), `显示链接地址：${JSON.stringify(shownLines)}`);
    await app.click('#set-show-symbols');
    await sleep(300);
    assert.strictEqual(await app.evaluate('state.showMdSymbols'), false, '开关可以再次隐藏 Markdown 标记');

    console.log('--- 光标邻接才显示标记 ---');
    await setCursorToEnd();
    const away = await app.evaluate("[...document.querySelectorAll('.cm-line')].map((el) => el.textContent)");
    assert(away[0].includes('粗体') && !away[0].includes('**'), `光标不在粗体行时隐藏标记：${JSON.stringify(away)}`);
    await app.evaluate('state.editor.setSelection(2)');
    await sleep(300);
    const near = await app.evaluate("[...document.querySelectorAll('.cm-line')].map((el) => el.textContent)");
    assert(near[0].includes('**'), `光标接触标记时显示：${JSON.stringify(near)}`);

    console.log('--- 粗体 / 颜色 / 对齐 / 清除（样式进资料库，正文不写标记） ---');
    let content = '';
    const readStyles = async () => app.evaluate(READ_STYLES);
    const styleHas = (styles, prop, value) =>
      styles.some((range) => range.style && range.style[prop] === value);

    const selectQuote = async () => {
      await app.evaluate(`(() => {
        const content = window.activeTab().content;
        const from = content.indexOf('粗体');
        if (from < 0) throw new Error('找不到目标文字');
        state.editor.setSelection(from, from + 2);
      })()`);
    };

    await selectQuote();
    await app.click('#fmt-bold');
    await sleep(300);
    content = await app.evaluate(READ);
    let styles = await readStyles();
    assert(content.includes('**粗体**'), '正文保留原有 Markdown 标记');
    assert(styleHas(styles, 'font-weight', 'bold'), '点击粗体写入资料库样式');
    await app.click('#fmt-bold');
    await sleep(300);
    styles = await readStyles();
    assert(!styleHas(styles, 'font-weight', 'bold'), '再次点击移除粗体样式');

    await selectQuote();
    await app.click('#fmt-color');
    await app.waitFor("!document.querySelector('#fmt-popover').hidden", 3000, '颜色弹层');
    await app.click('#fmt-popover .fmt-swatch');
    await sleep(300);
    content = await app.evaluate(READ);
    assert(!content.includes('style="color:'), `颜色不写入正文：${content}`);
    styles = await readStyles();
    assert(styles.some((range) => range.style && range.style.color), '颜色写入资料库样式');

    await app.click('#fmt-align');
    await app.waitFor("!document.querySelector('#fmt-popover').hidden", 3000, '对齐弹层');
    await app.click('#fmt-popover .fmt-align-item[data-align="center"]');
    await sleep(300);
    content = await app.evaluate(READ);
    assert(!content.includes('text-align'), `居中对齐不写入正文：${content}`);
    styles = await readStyles();
    assert(styles.some((range) => range.style && range.style['text-align'] === 'center'), '对齐写入资料库样式');

    await app.evaluate(`(() => {
      const font = document.querySelector('#fmt-font');
      font.value = 'Segoe UI';
      font.dispatchEvent(new Event('change', { bubbles: true }));
      const size = document.querySelector('#fmt-size');
      size.value = '19';
      size.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(350);
    content = await app.evaluate(READ);
    assert(!content.includes('font-family') && !content.includes('font-size:19px'), `字体/字号不写入正文：${content}`);
    styles = await readStyles();
    assert(styles.some((range) => range.style && range.style['font-size'] === '19px'), '字号写入资料库样式');

    await app.click('#btn-format-toggle');
    assert(await app.evaluate("document.querySelector('#format-tools').hidden"), '格式工具栏可折叠');
    await app.click('#btn-format-toggle');
    assert(!(await app.evaluate("document.querySelector('#format-tools').hidden")), '格式工具栏可展开');

    await selectQuote();
    await app.click('#fmt-clear');
    await sleep(300);
    content = await app.evaluate(READ);
    styles = await readStyles();
    assert(!styles.some((range) => range.style && (range.style.color || range.style['font-weight'] || range.style['text-align'] || range.style['font-size'])), '清除资料库样式');
    assert(content.includes('粗体'), '正文文本保留');

    console.log('--- 右键菜单：剪切 / 复制 / 粘贴 / 全选 ---');
    const openEditorMenu = async () => {
      await app.evaluate(`(() => {
        const sel = state.editor.getSelection();
        window.showEditorContextMenu({ text: sel.text, line: sel.line, x: 120, y: 120, from: sel.from, to: sel.to, pos: sel.to });
      })()`);
      await app.waitFor(
        "document.querySelector('#context-menu .ctx-item') && !document.querySelector('#context-menu').hidden",
        3000,
        '右键菜单'
      );
    };
    await selectQuote();
    await openEditorMenu();
    const labels = await app.evaluate("[...document.querySelectorAll('#context-menu .ctx-item')].map((el) => el.textContent)");
    assert(labels.some((label) => label.includes('剪切')) && labels.some((label) => label.includes('粘贴')), '菜单包含剪切/粘贴');
    await app.clickText('#context-menu .ctx-item', '复制');
    await sleep(400);
    assert.strictEqual(await app.evaluate('window.ink.readClipboard()').then((r) => r.text), '粗体', '复制写入剪贴板');

    await openEditorMenu();
    await app.clickText('#context-menu .ctx-item', '剪切');
    await sleep(400);
    content = await app.evaluate(READ);
    assert(!content.includes('粗体'), `剪切删除选区：${content}`);
    assert.strictEqual(await app.evaluate('window.ink.readClipboard()').then((r) => r.text), '粗体', '剪切写入剪贴板');

    await app.evaluate("window.ink.writeClipboard('粘贴进来的文字')");
    await app.waitFor("document.querySelector('#context-menu') && document.querySelector('#context-menu').hidden", 3000, '菜单已关闭');
    await app.evaluate('state.editor.setSelection(0)');
    await openEditorMenu();
    await app.clickText('#context-menu .ctx-item', '粘贴');
    await sleep(600);
    content = await app.evaluate(READ);
    assert(content.startsWith('粘贴进来的文字'), `粘贴插入光标处：${content}`);

    await app.evaluate('state.editor.undo()');
    await sleep(300);
    content = await app.evaluate(READ);
    assert(!content.startsWith('粘贴进来的文字'), `粘贴可撤销：${content}`);

    await openEditorMenu();
    await app.clickText('#context-menu .ctx-item', '全选');
    await sleep(300);
    const sel = await app.evaluate('state.editor.getSelection()');
    assert(sel.from === 0 && sel.to === (await app.evaluate('state.editor.getDocLength()')), '全选覆盖全文');

    console.log('--- 保存外观副本（打开方式面板） ---');
    const chapter = Object.values(ws.manifest.docs).find((item) => /格式章\.md$/i.test(item.path));
    assert(chapter, '格式章 exists');
    await app.evaluate(`(() => {
      const nl = String.fromCharCode(10);
      state.editor.setDoc('# Title' + nl + nl + '**bold** text.' + nl);
      state.editor.setStyles([]);
      const from = window.activeTab().content.indexOf('bold');
      state.editor.setSelection(from, from + 4);
      return true;
    })()`);
    await sleep(300);
    await app.click('#fmt-color');
    await app.waitFor("!document.querySelector('#fmt-popover').hidden", 3000, '颜色弹层');
    await app.click('#fmt-popover .fmt-swatch');
    await sleep(400);
    await app.evaluate(`document.querySelector('button[data-inspector="associations"]')?.click()`);
    await sleep(300);
    const dualTxtLabel = await app.evaluate(`document.querySelector('#dual-txt')?.closest('label')?.textContent || ''`);
    assert(/MD 排版/.test(dualTxtLabel), 'txt 外观副本应改为 MD 排版');
    assert(!/HTML/.test(dualTxtLabel), 'txt 外观副本不应写 HTML');
    await app.evaluate(`(() => {
      const el = document.querySelector('#dual-md');
      el.checked = true;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(200);
    await app.evaluate(`(() => {
      state.editor.setSelection(0);
      state.editor.insertText(' ');
      return true;
    })()`);
    await app.evaluate(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      return true;
    })()`);
    const stem = chapter.path.replace(/\.md$/i, '');
    const cleanPath = path.join(ws.root, ...`${stem}.txt`.split('/'));
    const styledPath = path.join(ws.root, ...`${stem}-styled.md`.split('/'));
    let copiesReady = false;
    for (let i = 0; i < 50; i += 1) {
      if (fs.existsSync(cleanPath) && fs.existsSync(styledPath)) {
        copiesReady = true;
        break;
      }
      await sleep(150);
    }
    assert(copiesReady, `外观副本应在保存后生成：${cleanPath} / ${styledPath}`);
    const cleanCopy = await fsp.readFile(cleanPath, 'utf8');
    const styledCopy = await fsp.readFile(styledPath, 'utf8');
    assert(!cleanCopy.includes('<span'), 'dual clean txt has no spans');
    assert(!cleanCopy.includes('**'), 'dual clean txt has no markdown emphasis');
    assert(!styledCopy.includes('<span'), 'dual styled md has no html spans');
    assert(styledCopy.includes('**'), 'dual styled md keeps formatting');
    let persistedDualCopies = null;
    for (let i = 0; i < 40; i += 1) {
      try {
        const saved = JSON.parse(await fsp.readFile(path.join(userData, 'settings.json'), 'utf8'));
        if (saved.dualCopies?.md === true && saved.dualCopies?.txt === false) {
          persistedDualCopies = saved.dualCopies;
          break;
        }
      } catch (_) {
        
      }
      await sleep(150);
    }
    assert.deepStrictEqual(
      persistedDualCopies,
      { txt: false, md: true },
      'dualCopies setting must be persisted to settings.json (not dropped by normalizeSettings)'
    );

    console.log('--- 新建 txt：自动命名、无命名弹窗 ---');
    await app.click('#btn-new-doc');
    await app.waitFor(
      "window.activeTab() && /无标题\\.txt$/.test(window.activeTab().meta.path || '')",
      8000,
      '新建 txt'
    );
    assert.strictEqual(
      await app.evaluate(`!!document.querySelector('input[placeholder="例如：第三章 雪夜"]')`),
      false,
      '新建文件不应弹出命名弹窗'
    );
    const firstTxt = await app.evaluate('window.activeTab()');
    assert.strictEqual(firstTxt.content, '', '新建 txt 应为空正文');
    assert.match(firstTxt.meta.path, /无标题\.txt$/, '新建 txt 应自动命名');
    assert(!/\.md$/.test(firstTxt.meta.path), '新建文件默认应为 txt');

    await app.evaluate('(async () => { for (const tab of [...state.tabs]) await closeTab(tab.docId); return true; })()');
    await sleep(300);
    await app.waitFor("!!document.querySelector('#btn-empty-new') && document.querySelector('#btn-empty-new').offsetParent !== null", 3000, '空区域');
    await app.click('#btn-empty-new');
    await app.waitFor(
      "window.activeTab() && /无标题[^/]*\\.txt$/.test(window.activeTab().meta.path || '')",
      8000,
      '空区域新建 txt'
    );
    const secondTxt = await app.evaluate('window.activeTab()');
    assert.strictEqual(secondTxt.content, '', '空区域新建 txt 应为空正文');
    assert.notStrictEqual(secondTxt.meta.path, firstTxt.meta.path, '同名应自动编号');
    assert.match(secondTxt.meta.path, /\.txt$/, '空区域新建文件默认应为 txt');

    await app.click('#btn-tool-new');
    await app.waitFor(
      "window.activeTab() && /无标题[^/]*\\.txt$/.test(window.activeTab().meta.path || '') && window.activeTab().meta.path !== " + JSON.stringify(firstTxt.meta.path) + " && window.activeTab().meta.path !== " + JSON.stringify(secondTxt.meta.path),
      8000,
      '编辑区工具栏新建 txt'
    );
    const thirdTxt = await app.evaluate('window.activeTab()');
    assert.strictEqual(thirdTxt.content, '', '工具栏新建 txt 应为空正文');
    assert.match(thirdTxt.meta.path, /\.txt$/, '工具栏新建文件默认应为 txt');
    assert.strictEqual(
      await app.evaluate(`!!document.querySelector('input[placeholder="例如：第三章 雪夜"]')`),
      false,
      '工具栏新建文件也不应弹出命名弹窗'
    );

    const targetId = secondTxt.docId;
    await app.evaluate(`closeTab(${JSON.stringify(targetId)})`);
    await sleep(200);
    await app.click('#side-tabs .side-tab[data-side="files"]');
    await sleep(300);
    const progress = await app.evaluate(`(async () => {
      const row = document.querySelector('.tree-row[data-doc-id="${targetId}"]');
      if (!row) return { ok: false, reason: 'row missing' };
      const promise = openDocTracked(${JSON.stringify(targetId)});
      const immediate = !!row.querySelector('.tree-progress');
      await promise;
      return { ok: immediate && !row.querySelector('.tree-progress'), active: window.activeTab()?.docId };
    })()`);
    assert(progress.ok, `点击文件后应在文件名下方显示并移除进度条：${JSON.stringify(progress)}`);
    assert.strictEqual(progress.active, targetId, '文件应正常打开');
    assert.deepStrictEqual(app.errors, [], `渲染层异常：${app.errors.join('\n')}`);

    console.log('--- 无工作区启动：新建文档直接落到隔离 Documents/MoCoWord，不弹窗 ---');
    await closeApp(app);
    app = null;
    const userData2 = tmpDir('userdata-default');
    const docsRoot = tmpDir('documents');
    await fsp.mkdir(userData2, { recursive: true });
    await fsp.mkdir(docsRoot, { recursive: true });
    defaultUserData = userData2;
    defaultDocsRoot = docsRoot;
    app = await launch(port + 1, userData2, { MOCO_DOCUMENTS_DIR: docsRoot });
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof window.createUntitledTxt === 'function' && !!state.settings && !document.querySelector('#boot-veil')",
      15000,
      '欢迎页就绪'
    );
    await app.waitFor("document.querySelector('#welcome')?.hidden === false", 5000, '欢迎页可见');
    let startupLog = '';
    for (let i = 0; i < 30; i += 1) {
      try {
        startupLog = fs.readFileSync(path.join(userData2, 'startup.log'), 'utf8');
        if (startupLog.includes('window-shown')) break;
      } catch (_) {
        
      }
      await sleep(150);
    }
    const shownLine = startupLog.split(/\r?\n/).find((line) => line.includes('window-shown')) || '';
    assert(shownLine.includes('renderer-first-frame'), `窗口应在首帧绘制后显示：${shownLine}`);
    assert(!startupLog.includes('reveal-timeout-fallback'), '首帧信号正常时不应走超时兜底');
    const welcomeSmall = await app.evaluate(
      `document.querySelector('#welcome-new-doc small')?.textContent || ''`
    );
    assert.strictEqual(welcomeSmall, '立即新建，自动保存到“文档”', '欢迎页新建文档文案说明默认位置');

    await app.click('#welcome-new-doc');
    await app.waitFor(
      "!!window.activeTab() && /\\.txt$/.test(window.activeTab().meta.path || '')",
      12000,
      '欢迎页新建默认 txt'
    );
    const defaultRoot = path.join(docsRoot, 'MoCoWord');
    const firstDefault = await app.evaluate('window.activeTab()');
    assert.strictEqual(firstDefault.meta.path, '无标题.txt', '默认文档名为 无标题.txt');
    assert.strictEqual(firstDefault.content, '', '新建 txt 为空正文');
    assert(fs.existsSync(path.join(defaultRoot, firstDefault.meta.path)), '文件实际创建在隔离 Documents/MoCoWord');
    assert(fs.existsSync(path.join(defaultRoot, '.inkwell', 'project.json')), '默认工作区已初始化');
    assert.strictEqual(
      await app.evaluate(`!!document.querySelector('input[placeholder="例如：第三章 雪夜"]')`),
      false,
      '默认新建不应弹出命名弹窗'
    );
    assert.strictEqual(
      await app.evaluate(`!document.querySelector('.modal-overlay, .modal-backdrop')`),
      true,
      '默认新建不应弹出任何工作区/类型/位置弹窗'
    );

    await app.click('#btn-new-doc');
    await app.waitFor(
      `!!window.activeTab() && window.activeTab().meta.path !== ${JSON.stringify(firstDefault.meta.path)} && /无标题.*\\.txt$/.test(window.activeTab().meta.path || '')`,
      10000,
      '已有工作区时继续一键新建'
    );
    await app.evaluate(`handleMenuCommand('new-doc')`);
    await app.waitFor(
      `(() => { const tabs = state.tabs.filter((tab) => /\\.txt$/.test(tab.meta.path || '')); return tabs.length >= 3 && window.activeTab()?.meta?.path !== ${JSON.stringify(firstDefault.meta.path)}; })()`,
      10000,
      '菜单新建文档一键创建'
    );
    // 文件列表空白处右键：新建 txt / md / 文件夹 / 分卷与打开文件。
    await app.evaluate(`(() => {
      const target = document.querySelector('#file-tree') || document.querySelector('#tree-empty');
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 12,
        clientY: rect.top + 12,
      }));
      return true;
    })()`);
    await app.waitFor("!document.querySelector('#context-menu').hidden", 3000, '文件列表右键菜单');
    const treeMenu = await app.evaluate(`[...document.querySelectorAll('#context-menu .ctx-item')].map((el) => el.textContent.trim())`);
    for (const label of ['新建 txt', '新建 md', '新建文件夹', '新建分卷', '打开文件']) {
      assert(treeMenu.some((item) => item === label), `文件列表右键菜单缺少「${label}」：${treeMenu.join(' / ')}`);
    }
    await app.clickText('#context-menu .ctx-item', '新建 txt');
    await app.waitFor(
      `state.tabs.filter((tab) => /\\.txt$/.test(tab.meta.path || '')).length >= 4 && !!window.activeTab()`,
      10000,
      '文件列表右键新建 txt 自动打开'
    );
    assert.match(await app.evaluate('window.activeTab().meta.path'), /无标题[^/]*\.txt$/, '右键新建 txt 自动命名并打开');
    assert.strictEqual(
      await app.evaluate(`!document.querySelector('input[placeholder="例如：第三章 雪夜"]')`),
      true,
      '右键新建 txt 不应弹出命名弹窗'
    );
    const defaultFiles = fs.readdirSync(defaultRoot).filter((name) => /\.txt$/.test(name));
    assert(defaultFiles.length >= 4, `默认目录应有多个新建 txt：${JSON.stringify(defaultFiles)}`);

    await app.evaluate(`(() => {
      const target = document.querySelector('#file-tree');
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 12,
        clientY: rect.top + 12,
      }));
      return true;
    })()`);
    await app.waitFor("!document.querySelector('#context-menu').hidden", 3000, '文件列表右键菜单再次打开');
    await app.clickText('#context-menu .ctx-item', '新建 md');
    await app.waitFor(
      `!!window.activeTab() && /\\.md$/.test(window.activeTab().meta.path || '') && window.activeTab().content.includes('#')`,
      10000,
      '右键新建 md 自动打开'
    );

    console.log('--- 灵感便签：新建为空正文 + placeholder，兼容旧“正文草稿……” ---');
    const freshNote = await app.evaluate(`(async () => {
      const result = await window.ink.createNote({ title: '新便签' });
      if (result.error) throw new Error(result.message);
      const doc = await window.ink.readDoc(result.note.docId);
      syncWorkspaceData(result.state);
      await openNote(result.note.id);
      return {
        content: doc.content,
        body: document.querySelector('#note-body').value,
        placeholder: document.querySelector('#note-body').placeholder,
        visible: !document.querySelector('#note-editor').hidden,
      };
    })()`);
    assert(!freshNote.content.includes('正文草稿'), `新便签不应写入占位正文：${JSON.stringify(freshNote.content)}`);
    assert.strictEqual(freshNote.body, '', '新便签正文为空');
    assert.strictEqual(freshNote.placeholder, '写下这一刻的想法…', '新便签使用 textarea placeholder');
    assert.strictEqual(freshNote.visible, true, '便签编辑器已打开');

    const legacyNote = await app.evaluate(`(async () => {
      const result = await window.ink.createNote({ title: '旧便签' });
      if (result.error) throw new Error(result.message);
      await window.ink.writeDoc({
        docId: result.note.docId,
        content: '# 旧便签' + String.fromCharCode(10) + String.fromCharCode(10) + '正文草稿……' + String.fromCharCode(10),
        encoding: 'utf8',
        eol: '\\n',
        bom: false,
      });
      syncWorkspaceData(result.state);
      await openNote(result.note.id);
      const opened = document.querySelector('#note-body').value;
      document.querySelector('#note-body').value = '真正的想法';
      document.querySelector('#note-body').dispatchEvent(new Event('input', { bubbles: true }));
      await saveNoteNow();
      const saved = await window.ink.readDoc(result.note.docId);
      return { opened, saved: saved.content, status: document.querySelector('#note-save-status').textContent };
    })()`);
    assert.strictEqual(legacyNote.opened, '', '旧默认正文应按空正文展示');
    assert(!legacyNote.saved.includes('正文草稿'), `保存后应清掉旧占位：${JSON.stringify(legacyNote.saved)}`);
    assert(legacyNote.saved.includes('真正的想法'), '真实输入正常保存');
    assert.strictEqual(legacyNote.status, '已保存', '保存状态正常');

    console.log('--- 工作区菜单：打开文件 / 另存为资料集 ---');
    await app.evaluate(`(() => { hideContextMenu(); document.querySelector('#workspace-chip').click(); return true; })()`);
    await app.waitFor("!document.querySelector('#context-menu').hidden", 3000, '工作区菜单打开');
    const workspaceMenu = await app.evaluate(`[...document.querySelectorAll('#context-menu .ctx-item')].map((el) => el.textContent.trim())`);
    assert(workspaceMenu.some((item) => item === '打开文件'), `工作区菜单应包含打开文件：${workspaceMenu.join(' / ')}`);
    assert(workspaceMenu.some((item) => item.startsWith('另存为')), `工作区菜单应包含另存为：${workspaceMenu.join(' / ')}`);
    await app.clickText('#context-menu .ctx-item', '另存为');
    await app.waitFor(
      "document.querySelector('#modal-root .modal-title')?.textContent === '另存为'",
      3000,
      '另存为弹窗'
    );
    const saveAsText = await app.evaluate(`document.querySelector('#modal-root .modal-body')?.innerText || ''`);
    assert(saveAsText.includes('保存当前文档') && saveAsText.includes('保存资料集'), `另存为应提供当前文档与资料集选项：${saveAsText}`);
    await app.clickText('#modal-root .modal-foot button', '取消');
    await app.waitFor("!document.querySelector('#modal-root .modal-backdrop')", 3000, '关闭另存为弹窗');

    assert.deepStrictEqual(app.errors, [], `渲染层异常：${app.errors.join('\n')}`);
    console.log('FORMAT UI TESTS PASSED');
  } finally {
    if (app) await closeApp(app);
    if (defaultUserData) await removeDirWithRetry(defaultUserData);
    if (defaultDocsRoot) await removeDirWithRetry(defaultDocsRoot);
    await removeDirWithRetry(base);
    await removeDirWithRetry(userData);
  }
})().catch((err) => {
  console.error('FORMAT UI TEST FAILED', err);
  process.exit(1);
});
