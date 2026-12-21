'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFile, execFileSync } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');
const A = require('../shared/annotations');

const PROJECT_ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `moke-anno-int-ui-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

function readClipboardText() {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
  } catch (_) {
    return '';
  }
}

function writeClipboardText(text) {
  const encoded = Buffer.from(String(text), 'utf8').toString('base64');
  execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))`],
    { encoding: 'utf8' }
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
  const clickCoords = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
    await sleep(240);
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
    await clickCoords(rect.x, rect.y);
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
    await sleep(80);
  };
  const pressKey = async (key, code = key, vk = 0, modifiers = 0, text = undefined) => {
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers,
      ...(text ? { text, unmodifiedText: text } : {}),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    await sleep(160);
  };
  const pressMod = (key, code, vk) => pressKey(key, code, vk, 2, key.length === 1 ? key : undefined);
  const selectAllInFocused = async () => {
    await pressMod('a', 'KeyA', 65);
  };
  return { child, ws, send, evaluate, waitFor, click, clickCoords, clickText, insertText, pressKey, pressMod, selectAllInFocused, errors, logs, output: () => output };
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

async function prepareFixture(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '批注进阶交互测试' });
  const ch1 = ws.orderedChapters()[0];
  const ch1Lines = [
    '# 第一章 编辑',
    '',
    '他说：“你迟到了。”沈砚把戒指按进掌心。',
    '',
    '测试中环结束。',
    '',
    '末尾钱币测试。',
    '',
    '他在看齿轮',
    '',
    '这一行被整行批注。',
    '',
    '第三行普通文字。',
    '',
  ];
  const clean1 = ch1Lines.join('\n');
  
  const specs = [
    { quote: '沈砚', text: '人物批注', line: 3, lineText: ch1Lines[2] },
    { quote: '中环', text: '中环批注', line: 5, lineText: ch1Lines[4] },
    { quote: '钱币', text: '钱币批注', line: 7, lineText: ch1Lines[6] },
    { quote: '齿轮', text: '齿轮批注', line: 9, lineText: ch1Lines[8] },
  ];
  const insertPlan = [];
  for (const spec of specs) {
    const idx = clean1.indexOf(spec.quote);
    insertPlan.push({
      at: idx + spec.quote.length,
      data: A.normalizeData({
        id: A.newId('ann'), createdAt: A.nowIso(), anchor: 'range', quote: spec.quote,
        lineText: spec.lineText, line: spec.line, text: spec.text,
      }),
    });
  }
  const line11Text = ch1Lines[10];
  insertPlan.push({
    at: clean1.indexOf(line11Text) + line11Text.length,
    data: A.normalizeData({
      id: A.newId('ann'), createdAt: A.nowIso(), anchor: 'line', quote: line11Text,
      lineText: line11Text, line: 11, text: '整行批注',
    }),
  });
  insertPlan.sort((a, b) => b.at - a.at);
  let ch1Mixed = clean1;
  for (const plan of insertPlan) ch1Mixed = A.insertMarkerAt(ch1Mixed, plan.at, plan.data).content;
  await ws.writeDoc({ docId: ch1.id, content: ch1Mixed });

  
  const oldResearch = (await ws.createDoc({
    parent: '资料', name: '待删资料.md', type: 'research', content: '# 待删资料\n\n旧资料内容。\n',
  })).doc;
  const ch2Clean = '# 第二章 引用\n\n参考句子在这里。\n\n第三行普通文字。\n';
  let ch2Mixed = ch2Clean;
  const refData = A.normalizeData({
    id: A.newId('ann'),
    createdAt: A.nowIso(),
    anchor: 'range',
    quote: '参考句子',
    lineText: '参考句子在这里。',
    line: 3,
    text: '@[待删资料](ink:ref/ref_del)',
    refs: [{ id: 'ref_del', docId: oldResearch.id, title: '待删资料', path: oldResearch.path, quote: '' }],
  });
  ch2Mixed = A.insertMarkerAt(ch2Mixed, ch2Mixed.indexOf('参考句子') + 4, refData).content;
  const ch2 = (await ws.createDoc({ parent: '正文/第一卷', name: '第二章 引用.md', type: 'chapter', content: ch2Mixed })).doc;
  await ws.deleteEntry({ docId: oldResearch.id });
  const newResearch = (await ws.createDoc({
    parent: '资料/副本', name: '同名资料.md', type: 'research', content: '# 待删资料\n\n新同名资料内容。\n',
  })).doc;

  
  const ch3Clean = '# 第三章 杂项\n\n简单批注文字。\n\n普通行。\n';
  let ch3Mixed = addAnno(ch3Clean, ch3Clean.indexOf('简单批注文字') + 6, {
    anchor: 'range', quote: '简单批注文字', lineText: '简单批注文字。', line: 3, text: '杂项批注',
  }).content;
  const ch3 = (await ws.createDoc({ parent: '正文/第一卷', name: '第三章 杂项.md', type: 'chapter', content: ch3Mixed })).doc;

  
  const ch4Clean = '# 第四章 编号\n\n甲乙丙丁。\n';
  const lineStart = ch4Clean.indexOf('甲乙丙丁。');
  const rA = A.normalizeData({ id: A.newId('ann'), createdAt: A.nowIso(), anchor: 'range', quote: '甲', lineText: '甲乙丙丁。', line: 3, text: '甲注' });
  const cB = A.normalizeData({ id: A.newId('ann'), createdAt: A.nowIso(), anchor: 'caret', lineText: '甲乙丙丁。', line: 3, column: 2, text: '乙后字间' });
  const rC = A.normalizeData({ id: A.newId('ann'), createdAt: A.nowIso(), anchor: 'range', quote: '丙', lineText: '甲乙丙丁。', line: 3, text: '丙注' });
  let ch4Mixed = ch4Clean;
  ch4Mixed = A.insertMarkerAt(ch4Mixed, lineStart + 3, rC).content;
  ch4Mixed = A.insertMarkerAt(ch4Mixed, lineStart + 2, cB).content;
  ch4Mixed = A.insertMarkerAt(ch4Mixed, lineStart + 1, rA).content;
  const ch4 = (await ws.createDoc({ parent: '正文/第一卷', name: '第四章 编号.md', type: 'chapter', content: ch4Mixed })).doc;

  return {
    root: ws.root,
    ch1Id: ch1.id,
    ch2Id: ch2.id,
    ch3Id: ch3.id,
    ch4Id: ch4.id,
    newResearchId: newResearch.id,
    ch1Path: path.join(ws.root, ch1.path.replace(/\//g, path.sep)),
  };
}

async function testMain(base) {
  const data = await prepareFixture(path.join(base, 'data'));
  const profile = tmpDir('profile');
  await fsp.mkdir(profile, { recursive: true });
  const port = 9670 + Math.floor(Math.random() * 60);
  const app = await launch(port, profile);
  try {
    await app.waitFor(`!!window.ink && typeof openWorkspaceByPath === 'function' && !!window.InkAnnotations && !document.querySelector('#welcome').hidden`, 15000, 'welcome ready');
    await app.evaluate(`openWorkspaceByPath(${JSON.stringify(data.root)}).then(() => true)`);
    await app.waitFor(`state.workspace && activeDoc()?.type === 'chapter' && document.querySelector('#editor-empty').hidden`, 12000, 'workspace opened');
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true`, 3000, 'annotation mode');

    const annoByText = async (text) => JSON.parse(await app.evaluate(`(() => {
      const e = state.editor.getAnnotations().find((x) => x.data.text === ${JSON.stringify(text)});
      if (!e) return 'null';
      return JSON.stringify({ id: e.id, anchor: e.anchor, quote: e.currentQuote, dataQuote: e.data.quote, anchorFrom: e.anchorFrom, markerFrom: e.markerFrom, markerTo: e.markerTo, line: e.line, lineText: e.lineTextCurrent });
    })()`));

    console.log('--- delete annotated word: quote shrinks to empty, does not swallow punctuation; undo restores ---');
    let shen = await annoByText('人物批注');
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${shen.anchorFrom}, ${shen.markerFrom}, false); true`);
    await app.pressKey('Backspace', 'Backspace', 8);
    await app.waitFor(`state.editor.getAnnotations().length === 5`, 3000, 'annotations still exist');
    let afterDel = await annoByText('人物批注');
    assert.strictEqual(afterDel.quote, '', `deleted annotated word leaves empty quote, got ${JSON.stringify(afterDel.quote)}`);
    assert.strictEqual(afterDel.dataQuote, '');
    await app.pressMod('z', 'KeyZ', 90);
    await app.waitFor(`(state.editor.getAnnotations().find((x) => x.data.text === '人物批注')?.currentQuote) === '沈砚'`, 3000, 'undo restores quote');
    shen = await annoByText('人物批注');
    assert.strictEqual(shen.dataQuote, '沈砚');

    console.log('--- insert inside annotated word expands quote correctly; undo restores ---');
    const zhong = await annoByText('中环批注');
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${zhong.anchorFrom + 1}, ${zhong.anchorFrom + 1}, false); true`);
    await app.insertText('X');
    await app.waitFor(`(state.editor.getAnnotations().find((x) => x.data.text === '中环批注')?.currentQuote) === '中X环'`, 3000, 'insert inside expands quote');
    await app.pressMod('z', 'KeyZ', 90);
    await app.waitFor(`(state.editor.getAnnotations().find((x) => x.data.text === '中环批注')?.currentQuote) === '中环'`, 3000, 'undo insert restores quote');

    console.log('--- typing at end of annotated word stays outside quote ---');
    const qian = await annoByText('钱币批注');
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${qian.markerFrom}, ${qian.markerFrom}, false); true`);
    await app.insertText('内');
    await app.waitFor(`window.InkAnnotations.stripAnnotations(state.editor.getContent()).includes('钱币内')`, 3000, 'typed char after word present');
    const qianAfter = await annoByText('钱币批注');
    assert.strictEqual(qianAfter.quote, '钱币', `typing after word must not expand quote, got ${qianAfter.quote}`);
    assert.strictEqual(qianAfter.dataQuote, '钱币');
    await app.pressMod('z', 'KeyZ', 90);

    console.log('--- Enter at line-end range anchor stays on original word line ---');
    const chi = await annoByText('齿轮批注');
    const lineBeforeEnter = chi.line;
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${chi.markerFrom}, ${chi.markerFrom}, false); true`);
    await app.pressKey('Enter', 'Enter', 13, 0, '\r');
    await sleep(150);
    const chiAfter = await annoByText('齿轮批注');
    assert.strictEqual(chiAfter.quote, '齿轮', 'Enter at line end keeps range quote');
    assert.strictEqual(chiAfter.line, lineBeforeEnter, 'range marker stays on original line after Enter');
    const linesAfterEnter = await app.evaluate(`window.InkAnnotations.stripAnnotations(state.editor.getContent()).split('\\n')`);
    assert.strictEqual(linesAfterEnter[lineBeforeEnter - 1], '他在看齿轮', 'original line text preserved after Enter');
    await app.pressMod('z', 'KeyZ', 90);
    await sleep(150);

    console.log('--- Enter at line-end line anchor stays on original line ---');
    const lineAnno = await annoByText('整行批注');
    const lineNoBefore = lineAnno.line;
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${lineAnno.markerFrom}, ${lineAnno.markerFrom}, false); true`);
    await app.pressKey('Enter', 'Enter', 13, 0, '\r');
    await sleep(150);
    const lineAnnoAfter = await annoByText('整行批注');
    assert.strictEqual(lineAnnoAfter.line, lineNoBefore, 'line annotation stays on original line after Enter');
    assert.strictEqual(lineAnnoAfter.lineText, '这一行被整行批注。');
    const lines2 = await app.evaluate(`window.InkAnnotations.stripAnnotations(state.editor.getContent()).split('\\n')`);
    assert.strictEqual(lines2[lineNoBefore - 1], '这一行被整行批注。');
    await app.pressMod('z', 'KeyZ', 90);
    await sleep(150);

    console.log('--- click outside popup preserves clicked cursor ---');
    const shenNow = await annoByText('人物批注');
    await app.click(`.cm-anno-marker-widget[data-anno-id="${shenNow.id}"]`);
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'popup open');
    await app.insertText('追加');
    const clickPos = JSON.parse(await app.evaluate(`(() => {
      const text = state.editor.getContent();
      const line13 = text.split('\\n')[12];
      const lineStart = text.indexOf(line13);
      const idx = lineStart + 2;
      const c = state.editor.view.coordsAtPos(idx);
      return JSON.stringify({ x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2, idx, line13, lineStart, lineEnd: lineStart + line13.length });
    })()`));
    await app.clickCoords(clickPos.x, clickPos.y);
    await app.waitFor(`!state.annotationPopup.open`, 3000, 'popup closed by outside click');
    await sleep(150);
    const selAfterOutside = JSON.parse(await app.evaluate(`JSON.stringify(state.editor.getSelection())`));
    assert.strictEqual(selAfterOutside.line, 13, `cursor should stay on clicked line 13, got line ${selAfterOutside.line}`);
    assert(selAfterOutside.from >= clickPos.lineStart && selAfterOutside.from <= clickPos.lineEnd, `cursor stays inside clicked line range: ${selAfterOutside.from} in [${clickPos.lineStart}, ${clickPos.lineEnd}]`);
    assert.notStrictEqual(selAfterOutside.from, shenNow.markerFrom, 'cursor not pulled back to annotation marker');
    await app.waitFor(`state.editor.getAnnotations().find((x) => x.data.text === '人物批注追加')`, 3000, 'draft still saved');
    let persistedAfterOutside = '';
    const ch1Sidecar = path.join(data.root, '.inkwell', 'sidecar', `${data.ch1Id}.json`);
    for (let i = 0; i < 30; i += 1) {
      persistedAfterOutside = await fsp.readFile(ch1Sidecar, 'utf8');
      if (persistedAfterOutside.includes('人物批注追加')) break;
      await sleep(120);
    }
    assert(persistedAfterOutside.includes('人物批注追加'), 'draft saved to sidecar after outside click');

    console.log('--- Ctrl+X copies clean text; paste raw marker is stripped (no duplicate id) ---');
    const shenCut = await annoByText('人物批注追加');
    await app.evaluate(`state.editor.focus(); state.editor.setSelection(${shenCut.anchorFrom}, ${shenCut.markerTo}, false); true`);
    await app.pressMod('x', 'KeyX', 88);
    await sleep(220);
    const clip = readClipboardText();
    assert.strictEqual(clip.includes('ink:anno'), false, `cut clipboard must not leak marker JSON: ${clip.slice(0, 80)}`);
    assert(clip.includes('沈砚'), 'cut clipboard contains clean selected text');
    await app.pressMod('z', 'KeyZ', 90);
    await app.waitFor(`!!state.editor.getAnnotations().find((x) => x.data.text === '人物批注追加')`, 3000, 'undo cut restores annotation');
    const zhongForMarker = await annoByText('中环批注');
    const rawMarker = await app.evaluate(`state.editor.getContent().slice(${zhongForMarker.markerFrom}, ${zhongForMarker.markerTo})`);
    assert(rawMarker.startsWith('<!-- ink:anno '));
    const beforePasteText = await app.evaluate(`state.editor.getContent()`);
    const beforePasteCount = await app.evaluate(`state.editor.getAnnotations().length`);
    const pasteDispatched = await app.evaluate(`(() => {
      const t = state.editor.getContent();
      const idx = t.lastIndexOf('第三行');
      state.editor.focus();
      state.editor.setSelection(idx, idx, false);
      const dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(`前${rawMarker}后`)});
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      state.editor.view.contentDOM.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    assert.strictEqual(pasteDispatched, true, 'paste handler intercepted raw marker paste');
    await sleep(200);
    const pastedContent = await app.evaluate(`state.editor.getContent()`);
    assert.strictEqual(pastedContent.includes('前后第三行'), true, 'pasted clean text inserted');
    assert.strictEqual(/前\s*<!--/.test(pastedContent), false, 'pasted raw marker stripped');
    assert.strictEqual(await app.evaluate(`state.editor.getAnnotations().length`), beforePasteCount, 'no duplicate annotation created by paste');
    assert.notStrictEqual(beforePasteText, pastedContent);
    await app.pressMod('z', 'KeyZ', 90);

    console.log('--- getSelection().text clean + copyText works via main clipboard ---');
    const shenSel = await annoByText('人物批注追加');
    const selText = await app.evaluate(`(() => { state.editor.setSelection(${shenSel.anchorFrom}, ${shenSel.markerTo}, false); return state.editor.getSelection().text; })()`);
    assert.strictEqual(selText, '沈砚', `selection text clean: ${selText}`);
    await app.evaluate(`copyText('测试复制出处文本'); true`);
    await sleep(350);
    const clip2 = readClipboardText();
    assert(clip2.includes('测试复制出处文本'), `copyText wrote clipboard: ${clip2.slice(0, 60)}`);
    assert(await app.evaluate(`[...document.querySelectorAll('#toast-root .toast')].some((n) => n.textContent.includes('已复制'))`), 'copyText toast success');

    console.log('--- deleted ref target does not jump to same-title new doc ---');
    await app.evaluate(`openDoc(${JSON.stringify(data.ch2Id)}).then(() => true)`);
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch2Id)} && state.editor.getAnnotations().length === 1`, 5000, 'ch2 active');
    if (!(await app.evaluate('state.annotationMode === true'))) await app.click('#btn-annotation-mode');
    const refAnno = await app.evaluate(`(() => { const e = state.editor.getAnnotations()[0]; return JSON.stringify({ id: e.id }); })()`);
    await app.click(`.cm-anno-marker-widget[data-anno-id="${JSON.parse(refAnno).id}"]`);
    await app.waitFor(`state.annotationPopup.open`, 3000, 'ref popup open');
    assert.strictEqual(await app.evaluate(`document.querySelector('.anno-ref-chip')?.classList.contains('is-missing')`), true, 'missing ref chip styled');
    await app.click('.anno-ref-chip');
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch2Id)} && [...document.querySelectorAll('#toast-root .toast')].some((n) => n.textContent.includes('引用的文档不存在'))`, 4000, 'missing ref toast');
    assert.notStrictEqual(await app.evaluate(`state.activeId`), data.newResearchId, 'did not jump to same-title new doc');

    console.log('--- popup: insert ref undo, prune refs, selection @ picker, long text preserved ---');
    await app.evaluate(`openDoc(${JSON.stringify(data.ch3Id)}).then(() => true)`);
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch3Id)} && state.editor.getAnnotations().length === 1`, 5000, 'ch3 active');
    if (!(await app.evaluate('state.annotationMode === true'))) await app.click('#btn-annotation-mode');
    const miscAnno = await app.evaluate(`(() => { const e = state.editor.getAnnotations()[0]; return JSON.stringify({ id: e.id }); })()`);
    await app.click(`.cm-anno-marker-widget[data-anno-id="${JSON.parse(miscAnno).id}"]`);
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'misc popup open');
    const insertedRef = await app.evaluate(`(() => {
      const popup = state.annotationPopup;
      const doc = state.docs[${JSON.stringify(data.newResearchId)}];
      const text = popup.draft.text || '';
      const ok = insertInkLinkIntoPopup(doc, '', popup.id, text.length, text.length);
      return JSON.stringify({ ok, text: popup.refs.textarea.value, refs: popup.draft.refs.length, tokens: window.InkAnnotations.findRefTokens(popup.draft.text).length });
    })()`);
    const refInfo = JSON.parse(insertedRef);
    assert.strictEqual(refInfo.ok, true);
    assert.strictEqual(refInfo.refs, 1);
    assert.strictEqual(refInfo.tokens, 1);
    assert(refInfo.text.includes('@['));
    
    await app.evaluate(`document.querySelector('.anno-pop-text').focus(); true`);
    await app.pressMod('z', 'KeyZ', 90);
    await sleep(350);
    await app.waitFor(`state.annotationPopup.draft.text === '杂项批注'`, 3000, 'Ctrl+Z undoes inserted ref in popup');
    assert.strictEqual(await app.evaluate(`document.querySelector('.anno-pop-text').value`), '杂项批注');
    await app.waitFor(`state.editor.getAnnotations()[0].data.text === '杂项批注' && state.editor.getAnnotations()[0].data.refs.length === 0`, 3000, 'pruned refs persisted');

    
    await app.evaluate(`(() => { const popup = state.annotationPopup; insertInkLinkIntoPopup(state.docs[${JSON.stringify(data.newResearchId)}], '', popup.id, (popup.draft.text || '').length, (popup.draft.text || '').length); return true; })()`);
    await sleep(250);
    assert.strictEqual(await app.evaluate(`state.annotationPopup.draft.refs.length`), 1);
    await app.evaluate(`document.querySelector('.anno-pop-text').focus(); true`);
    await app.selectAllInFocused();
    await app.insertText('只剩纯文字');
    await sleep(420);
    assert.strictEqual(await app.evaluate(`state.annotationPopup.draft.refs.length`), 0, 'refs pruned when tokens removed');
    assert.strictEqual(await app.evaluate(`state.editor.getAnnotations()[0].data.refs.length`), 0);
    assert.strictEqual(await app.evaluate(`state.editor.getAnnotations()[0].data.text`), '只剩纯文字');

    
    await app.evaluate(`(() => { const ta = document.querySelector('.anno-pop-text'); ta.focus(); ta.setSelectionRange(0, 2); return true; })()`);
    await app.insertText('@');
    await app.waitFor(`state.annotationPicker.open === true`, 3000, 'replacing selection with @ opens picker');
    await app.pressKey('Escape', 'Escape', 27);
    await app.waitFor(`state.annotationPicker.open === false`, 2000, 'picker closed');

    
    const longNote = '超'.repeat(20050);
    await app.evaluate(`(() => { const ta = document.querySelector('.anno-pop-text'); ta.focus(); ta.select(); return true; })()`);
    await app.insertText(longNote);
    await sleep(500);
    const limitState = JSON.parse(await app.evaluate(`JSON.stringify({ taLen: document.querySelector('.anno-pop-text').value.length, draftLen: state.annotationPopup.draft.text.length, dataLen: state.editor.getAnnotations()[0].data.text.length })`));
    assert.strictEqual(limitState.taLen, 20050, `textarea keeps full long text: ${limitState.taLen}`);
    assert.strictEqual(limitState.draftLen, 20050, `draft keeps full long text: ${limitState.draftLen}`);
    assert.strictEqual(limitState.dataLen, 20050, `persisted keeps full long text: ${limitState.dataLen}`);
    
    await app.pressKey('Escape', 'Escape', 27);
    await app.waitFor(`!state.annotationPopup.open`, 2000, 'popup closed after long text');
    await sleep(350);
    await app.click(`.cm-anno-marker-widget[data-anno-id="${JSON.parse(miscAnno).id}"]`);
    await app.waitFor(`state.annotationPopup.open`, 3000, 'popup reopened after long text');
    const reopenedLen = await app.evaluate(`document.querySelector('.anno-pop-text').value.length`);
    assert.strictEqual(reopenedLen, 20050, 'reopened popup keeps full long text');
    await app.pressKey('Escape', 'Escape', 27);
    await app.waitFor(`!state.annotationPopup.open`, 2000, 'popup closed after limit test');
    
    await app.evaluate(`(() => { const popupOpen = state.annotationPopup.open; return true; })()`);

    console.log('--- caret uses its own visible number ---');
    await app.evaluate(`openDoc(${JSON.stringify(data.ch4Id)}).then(() => true)`);
    await app.waitFor(`state.activeId === ${JSON.stringify(data.ch4Id)} && state.editor.getAnnotations().length === 3`, 5000, 'ch4 active');
    if (!(await app.evaluate('state.annotationMode === true'))) await app.click('#btn-annotation-mode');
    await app.waitFor(`document.querySelectorAll('.cm-anno-marker-widget').length === 3`, 3000, 'ch4 widgets');
    const widgets = await app.evaluate(`[...document.querySelectorAll('.cm-anno-marker-widget')].map((n) => n.textContent.trim())`);
    assert.deepStrictEqual(widgets, ['1', '2', '3'], `visible numbers include caret: ${widgets.join(',')}`);

    console.log('--- read-only editor focus falls back to scroll container (not body) ---');
    await app.evaluate(`state.editor.setReadOnly(true); state.editor.focus(); true`);
    const activeClass = await app.evaluate(`document.activeElement?.className || ''`);
    assert(activeClass.includes('cm-scroller'), `read-only focus stays in editor scroller, got ${activeClass}`);
    await app.evaluate(`state.editor.setReadOnly(false); true`);

    assert.deepStrictEqual(app.errors, [], `renderer errors: ${app.errors.join(' | ')}`);
    assert.deepStrictEqual(app.logs, [], `console errors: ${app.logs.join(' | ')}`);
  } finally {
    await closeApp(app);
    await removeDirWithRetry(profile);
  }
}

(async () => {
  const base = tmpDir('base');
  await fsp.mkdir(base, { recursive: true });
  try {
    await testMain(base);
    console.log('ANNOTATION INTERACTION UI TEST PASSED');
  } finally {
    await removeDirWithRetry(base);
  }
})().catch((err) => {
  console.error('ANNOTATION INTERACTION UI TEST FAILED', err);
  process.exit(1);
});
