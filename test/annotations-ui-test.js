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
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(os.tmpdir(), `moke-anno-ui-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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
  const rectOf = async (selector) => {
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height };
    })()`);
    if (!rect) throw new Error(`找不到可见元素：${selector}`);
    return rect;
  };
  const mouse = async (type, x, y, button = 'left', clickCount = 1) => {
    await send('Input.dispatchMouseEvent', {
      type, x, y, button, clickCount,
      buttons: type === 'mouseMoved' ? 0 : button === 'left' ? 1 : button === 'right' ? 2 : 0,
    });
  };
  const click = async (selector, { button = 'left' } = {}) => {
    const rect = await rectOf(selector);
    await mouse('mouseMoved', rect.x, rect.y, 'none');
    await mouse('mousePressed', rect.x, rect.y, button, 1);
    await mouse('mouseReleased', rect.x, rect.y, button, 1);
    await sleep(220);
  };
  const clickCoords = async (x, y, button = 'left') => {
    await mouse('mouseMoved', x, y, 'none');
    await mouse('mousePressed', x, y, button, 1);
    await mouse('mouseReleased', x, y, button, 1);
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
    await sleep(230);
  };
  const insertText = async (text) => {
    await send('Input.insertText', { text });
    await sleep(150);
  };
  const pressKey = async (key) => {
    const vk = ({ Enter: 13, Escape: 27, End: 35, Home: 36, Backspace: 8, Delete: 46, ArrowDown: 40, ArrowUp: 38 }[key] || 0);
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
      ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(170);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOTS, name);
    await fsp.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${file}`);
    return file;
  };
  return { child, ws, send, evaluate, waitFor, click, clickCoords, clickText, insertText, pressKey, screenshot, mouse, errors, logs, output: () => output };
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

async function prepareFixture(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '朱砂批注界面测试' });
  const ch1 = ws.orderedChapters()[0];
  const ch1Content = [
    '# 第一章 灯下',
    '',
    '“你迟到了。”沈砚说。',
    '',
    '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。',
    '',
    '他把那只戒指按进掌心，像按住一枚不肯闭上的眼睛。',
    '',
  ].join('\n');
  await ws.writeDoc({ docId: ch1.id, content: ch1Content });
  const ch2 = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '第二章 渡口.md',
    type: 'chapter',
    content: ['# 第二章 渡口', '', '沈砚在渡口等船。', '', '“船来了。”船夫说。', '', '雾很大，渡口的灯像隔着旧纸。', ''].join('\n'),
  })).doc;
  const research = (await ws.createDoc({
    parent: '资料',
    name: '雾港设定.md',
    type: 'research',
    content: '# 雾港设定\n\n雾港位于北境，常年有雾。\n',
  })).doc;
  const note = (await ws.createNote({ title: '灵感：戒指', sourceDocId: ch1.id, sourceQuote: '戒指', sourceLine: 7 })).note;
  return { root: ws.root, ch1: ch1.id, ch2: ch2.id, research: research.id, noteId: note.id, ch1Content };
}

async function coordsOfPos(app, expr) {
  return JSON.parse(await app.evaluate(`(() => {
    const pos = ${expr};
    const c = state.editor.view.coordsAtPos(pos);
    return JSON.stringify({ x: c.left, y: (c.top + c.bottom) / 2, pos });
  })()`));
}

async function main() {
  const port = 9500 + Math.floor(Math.random() * 300);
  const base = tmpDir('data');
  await fsp.mkdir(base, { recursive: true });
  const profile = tmpDir('profile');
  await fsp.mkdir(profile, { recursive: true });
  const outDir = path.join(base, '导出结果');
  await fsp.mkdir(outDir, { recursive: true });
  const data = await prepareFixture(base);
  const app = await launch(port, profile);
  let failure = null;
  try {
    console.log('--- open workspace ---');
    await app.waitFor(`!!window.ink && typeof openWorkspaceByPath === 'function' && !!window.InkAnnotations && !document.querySelector('#welcome').hidden`, 15000, 'welcome and renderer ready');
    await app.evaluate(`openWorkspaceByPath(${JSON.stringify(data.root)}).then(() => true)`);
    await app.waitFor(`state.workspace && activeDoc()?.type === 'chapter' && document.querySelector('#editor-empty').hidden`, 12000, 'workspace opened');
    assert.strictEqual(await app.evaluate('activeDoc().title'), '第一章 灯下');
    assert.strictEqual(await app.evaluate(`document.querySelector('#btn-annotation-mode').disabled`), false);

    console.log('--- toggle annotation mode ---');
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true && document.querySelector('#btn-annotation-mode').classList.contains('active')`, 3000, 'annotation mode on');

    console.log('--- right-click selection -> range annotation popup ---');
    const selCoords = JSON.parse(await app.evaluate(`(() => { const t = state.editor.getContent(); const idx = t.indexOf('沈砚'); state.editor.focus(); state.editor.setSelection(idx, idx + 2, false); const c = state.editor.view.coordsAtPos(idx + 1); return JSON.stringify({ x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2 }); })()`));
    await sleep(150);
    await app.clickCoords(selCoords.x, selCoords.y, 'right');
    await app.waitFor(`!document.querySelector('#context-menu').hidden`, 3000, 'context menu open');
    const menu1 = await app.evaluate(`[...document.querySelectorAll('#context-menu .ctx-item')].map(el => el.textContent.trim())`);
    assert(menu1.some((item) => item.includes('批注所选文字')), `annotate selection is in menu: ${menu1.join(' / ')}`);
    await app.screenshot('annotations-01-context-menu.png');
    await app.clickText('#context-menu .ctx-item', '批注所选文字');
    await app.waitFor(`state.annotationPopup.open && !document.querySelector('#annotation-popover').hidden`, 4000, 'annotation popup open');
    await app.waitFor(`document.activeElement?.classList.contains('anno-pop-text')`, 2000, 'popup textarea focused');
    const defaults = JSON.parse(await app.evaluate(`(() => {
      const pop = document.querySelector('#annotation-popover'); const ta = document.querySelector('.anno-pop-text');
      const pcs = getComputedStyle(pop); const tcs = getComputedStyle(ta);
      const toolbarKids = [...document.querySelectorAll('.anno-pop-toolbar > *')].map(n => ({ top: Math.round(n.getBoundingClientRect().top), cls: n.className, text: (n.textContent || '').trim() }));
      return JSON.stringify({ popColor: pcs.color, popBg: pcs.backgroundColor, taColor: tcs.color, taSize: parseFloat(tcs.fontSize), bodySize: parseFloat(getComputedStyle(document.querySelector('.cm-line')).fontSize), toolbarHeight: Math.round(document.querySelector('.anno-pop-toolbar').getBoundingClientRect().height), toolbarTexts: toolbarKids.filter(k => k.text).map(k => k.text), colorInput: document.querySelector('.anno-color-input').value, bgInput: document.querySelector('.anno-bg-input').value, badge: document.querySelector('.cm-anno-range-widget')?.textContent, rangeMarks: [...document.querySelectorAll('.cm-anno-range')].map(n => n.textContent), raw: state.editor.getContent().split('\\n')[2].slice(0, 120) });
    })()`));
    assert.strictEqual(defaults.taColor, 'rgb(200, 64, 47)', 'default note font color is cinnabar red');
    assert.strictEqual(defaults.popBg, 'rgb(27, 33, 42)', 'popup chrome/background stays neutral theme panel, not all red');
    assert(defaults.taSize < defaults.bodySize, `default annotation font is smaller (${defaults.taSize} < ${defaults.bodySize})`);
    assert.strictEqual(defaults.colorInput, '#c8402f', 'font-color button defaults to cinnabar red');
    assert.strictEqual(defaults.bgInput, '#1b212a', 'background button defaults to neutral theme panel color');
    assert(defaults.toolbarHeight <= 40, `toolbar controls fit on one row (height=${defaults.toolbarHeight})`);
    assert(defaults.toolbarTexts.some((t) => t.includes('图片')) && defaults.toolbarTexts.some((t) => t.includes('画图')) && defaults.toolbarTexts.some((t) => t.includes('链接')) && defaults.toolbarTexts.some((t) => t.includes('删除')), 'toolbar buttons present');
    assert.strictEqual(defaults.badge, '1');
    assert.deepStrictEqual(defaults.rangeMarks, ['沈砚']);

    
    await app.insertText('这里语气太硬，要克制些');
    await sleep(400);
    const typed = JSON.parse(await app.evaluate(`JSON.stringify({ draft: state.annotationPopup.draft.text, data: state.editor.getAnnotation(state.annotationPopup.id).data.text, popOpen: state.annotationPopup.open, popHidden: document.querySelector('#annotation-popover').hidden, count: document.querySelector('#annotation-count').textContent })`));
    assert.strictEqual(typed.draft, '这里语气太硬，要克制些');
    assert.strictEqual(typed.data, '这里语气太硬，要克制些', 'popup edit committed into inline marker');
    assert.strictEqual(typed.popOpen, true);
    assert.strictEqual(typed.count, '1');

    console.log('--- popup toolbar: font / color / background / default ---');
    await app.evaluate(`(() => {
      const fs = document.querySelector('.anno-pop-font'); fs.value = 'Georgia, Cambria, "Times New Roman", serif'; fs.dispatchEvent(new Event('change', { bubbles: true }));
      const ci = document.querySelector('.anno-color-input'); ci.value = '#1f4f8a'; ci.dispatchEvent(new Event('input', { bubbles: true }));
      const bi = document.querySelector('.anno-bg-input'); bi.value = '#e8f0fb'; bi.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(420);
    const styled = JSON.parse(await app.evaluate(`(() => {
      const ann = state.editor.getAnnotation(state.annotationPopup.id); const pop = getComputedStyle(document.querySelector('#annotation-popover')); const ta = getComputedStyle(document.querySelector('.anno-pop-text'));
      return JSON.stringify({ style: ann.data.style, taFont: ta.fontFamily, taColor: ta.color, popBg: pop.backgroundColor, badgeBorder: getComputedStyle(document.querySelector('.cm-anno-range-widget')).borderColor });
    })()`));
    assert(styled.style.fontFamily.includes('Georgia'), 'per-note font saved');
    assert.strictEqual(styled.style.color, '#1f4f8a');
    assert.strictEqual(styled.style.background, '#e8f0fb');
    assert(styled.taFont.includes('Georgia'), 'popup textarea uses selected font');
    assert.strictEqual(styled.taColor, 'rgb(31, 79, 138)');
    assert.strictEqual(styled.popBg, 'rgb(232, 240, 251)');
    await app.screenshot('annotations-02-popup-styled.png');
    await app.clickText('.anno-tool', '默认');
    await sleep(350);
    const resetStyle = JSON.parse(await app.evaluate(`JSON.stringify({ style: state.editor.getAnnotation(state.annotationPopup.id).data.style, color: document.querySelector('.anno-color-input').value, bg: document.querySelector('.anno-bg-input').value, popColor: getComputedStyle(document.querySelector('.anno-pop-text')).color, popBg: getComputedStyle(document.querySelector('#annotation-popover')).backgroundColor })`));
    assert.deepStrictEqual(resetStyle.style, {});
    assert.strictEqual(resetStyle.color, '#c8402f');
    assert.strictEqual(resetStyle.bg, '#1b212a');
    assert.strictEqual(resetStyle.popColor, 'rgb(200, 64, 47)');
    assert.strictEqual(resetStyle.popBg, 'rgb(27, 33, 42)');
    
    await app.pressKey('Escape');
    await app.waitFor(`!state.annotationPopup.open`, 2000, 'popup closed before clicking underlined range');
    await app.click('.cm-anno-range');
    await app.waitFor(`state.annotationPopup.open && document.querySelector('.anno-pop-text').value === '这里语气太硬，要克制些'`, 3000, 'clicking annotated text reopens popup');
    await app.waitFor(`document.activeElement?.classList.contains('anno-pop-text')`, 1500, 'popup textarea focused after range click');

    console.log('--- popup attachments: web link + drawing + image ---');
    await app.clickText('.anno-tool', '链接');
    await app.waitFor(`!document.querySelector('.anno-link-form').hidden`, 2000, 'link form visible');
    await app.evaluate(`(() => {
      const u = document.querySelector('.anno-link-url'); u.value = 'example.com/ref'; u.dispatchEvent(new Event('input', { bubbles: true }));
      const t = document.querySelector('.anno-link-title'); t.value = '人物参考'; t.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.anno-link-add').click();
      return true;
    })()`);
    await sleep(380);
    const linksSaved = JSON.parse(await app.evaluate(`JSON.stringify({ links: state.editor.getAnnotation(state.annotationPopup.id).data.links, chips: [...document.querySelectorAll('.anno-web-open')].map(n => n.textContent), formHidden: document.querySelector('.anno-link-form').hidden })`));
    assert.strictEqual(linksSaved.links.length, 1);
    assert.strictEqual(linksSaved.links[0].url, 'https://example.com/ref');
    assert.strictEqual(linksSaved.links[0].title, '人物参考');
    assert.deepStrictEqual(linksSaved.chips, ['人物参考']);
    assert.strictEqual(linksSaved.formHidden, true);

    await app.clickText('.anno-tool', '画图');
    await app.waitFor(`!document.querySelector('.anno-draw-panel').hidden`, 2000, 'draw panel visible');
    const canvas = JSON.parse(await app.evaluate(`(() => { const c = document.querySelector('.anno-draw-canvas'); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
    const sx = canvas.x + canvas.w * 0.22, sy = canvas.y + canvas.h * 0.45;
    await app.mouse('mouseMoved', sx, sy, 'none');
    await app.mouse('mousePressed', sx, sy, 'left', 1);
    for (let i = 1; i <= 9; i += 1) {
      await app.mouse('mouseMoved', sx + i * 16, sy + Math.sin(i) * 16, 'left');
    }
    await app.mouse('mouseReleased', sx + 144, sy, 'left', 1);
    await sleep(200);
    assert.strictEqual(await app.evaluate(`state.annotationPopup.drawing?.strokes?.length || 0`), 1, 'drawing stroke captured');
    await app.click('.anno-draw-done');
    await sleep(420);
    const drawSaved = JSON.parse(await app.evaluate(`JSON.stringify({ images: state.editor.getAnnotation(state.annotationPopup.id).data.images.map(i => ({ kind: i.kind, prefix: i.src.slice(0, 22), len: i.src.length })), thumbs: document.querySelectorAll('.anno-thumb').length, panelHidden: document.querySelector('.anno-draw-panel').hidden })`));
    assert.strictEqual(drawSaved.images.length, 1);
    assert.strictEqual(drawSaved.images[0].kind, 'drawing');
    assert(drawSaved.images[0].prefix.startsWith('data:image/png;base64,'));
    assert.strictEqual(drawSaved.thumbs, 1);
    assert.strictEqual(drawSaved.panelHidden, true);
    
    await app.evaluate(`(async () => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 80; const ctx = c.getContext('2d');
      ctx.fillStyle = '#3a7d5c'; ctx.fillRect(0, 0, 120, 80); ctx.fillStyle = '#fff3d6'; ctx.fillRect(28, 20, 64, 36);
      const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
      await handlePopupImageFiles(state.annotationPopup, [new File([blob], '小图.png', { type: 'image/png' })]);
      return true;
    })()`);
    await sleep(450);
    const imgSaved = JSON.parse(await app.evaluate(`JSON.stringify({ images: state.editor.getAnnotation(state.annotationPopup.id).data.images.map(i => ({ kind: i.kind, name: i.name, w: i.w, h: i.h })), thumbs: document.querySelectorAll('.anno-thumb').length })`));
    assert.strictEqual(imgSaved.images.length, 2);
    assert.strictEqual(imgSaved.images[1].kind, 'image');
    assert.strictEqual(imgSaved.images[1].name, '小图.png');
    assert.strictEqual(imgSaved.thumbs, 2);
    await app.screenshot('annotations-03-popup-rich.png');

    console.log('--- @ citation picker + chapter preview + compact ref chip ---');
    await app.evaluate(`(() => { const ta = document.querySelector('.anno-pop-text'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.value += ' '; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.insertText('@');
    await app.waitFor(`state.annotationPicker.open && !document.querySelector('#annotation-picker').hidden`, 3000, 'picker opened');
    assert.strictEqual(await app.evaluate(`document.activeElement?.className || ''`), 'anno-picker-search');
    const pickerInfo = JSON.parse(await app.evaluate(`JSON.stringify({ groups: [...document.querySelectorAll('.anno-picker-group')].map(n => n.textContent), items: [...document.querySelectorAll('.anno-picker-item')].map(n => n.querySelector('.anno-picker-title').textContent), sideBySide: (() => { const p = document.querySelector('#annotation-popover').getBoundingClientRect(); const k = document.querySelector('#annotation-picker').getBoundingClientRect(); return k.right <= p.left + 2 || k.left >= p.right - 2 || k.width > 0; })() })`));
    assert.deepStrictEqual(pickerInfo.groups, ['正文', '资料', '便签']);
    assert(pickerInfo.items.includes('第一章 灯下') && pickerInfo.items.includes('第二章 渡口') && pickerInfo.items.includes('雾港设定') && pickerInfo.items.includes('灵感：戒指'));
    await app.screenshot('annotations-04-picker.png');
    await app.insertText('渡口');
    await app.waitFor(`document.querySelectorAll('.anno-picker-item').length === 1`, 2000, 'picker filters');
    await app.pressKey('Enter');
    await app.waitFor(`!!document.querySelector('.anno-preview-modal')`, 4000, 'preview modal');
    assert.strictEqual(await app.evaluate(`[...document.querySelectorAll('.modal-foot button')].find(b => b.textContent.includes('标记所选'))?.disabled`), true);
    await app.evaluate(`(() => {
      const body = document.querySelector('.anno-preview-body'); const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let node; let target = null;
      while ((node = walker.nextNode())) { if (node.nodeValue.includes('船来了。')) { target = node; break; } }
      if (!target) return false;
      const start = target.nodeValue.indexOf('船来了。'); const range = document.createRange(); range.setStart(target, start); range.setEnd(target, start + 4);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); document.dispatchEvent(new Event('selectionchange')); body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true;
    })()`);
    await app.waitFor(`(() => { const b = [...document.querySelectorAll('.modal-foot button')].find(x => x.textContent.includes('标记所选')); return b && b.disabled === false; })()`, 2500, 'mark selection enabled');
    assert((await app.evaluate(`document.querySelector('.anno-preview-quote').textContent`)).includes('船来了。'));
    await app.screenshot('annotations-05-preview.png');
    await app.clickText('.modal-foot button', '标记所选并插入');
    await app.waitFor(`!document.querySelector('.anno-preview-modal')`, 3000, 'preview closed');
    await sleep(350);
    const afterRef = JSON.parse(await app.evaluate(`(() => {
      const ann = state.editor.getAnnotation(state.annotationPopup.id);
      const tokens = window.InkAnnotations.findRefTokens(ann.data.text);
      return JSON.stringify({ popOpen: state.annotationPopup.open, text: ann.data.text, refs: ann.data.refs, tokenCount: tokens.length, chips: [...document.querySelectorAll('.anno-ref-chip')].map(n => n.textContent), legacyLinks: window.InkAnnotations.findInkLinks(ann.data.text).length });
    })()`));
    assert.strictEqual(afterRef.popOpen, true, 'popup remains open after inserting ref');
    assert.strictEqual(afterRef.tokenCount, 1);
    assert.strictEqual(afterRef.legacyLinks, 0, 'compact ref token avoids long URL in textarea');
    assert.strictEqual(afterRef.refs.length, 1);
    assert.strictEqual(afterRef.refs[0].docId, data.ch2);
    assert.strictEqual(afterRef.refs[0].quote, '船来了。');
    assert(afterRef.text.includes('@[第二章 渡口 · “船来了。”](ink:ref/'), 'compact readable token inserted');
    assert(afterRef.chips[0].includes('第二章 渡口') && afterRef.chips[0].includes('船来了。'));

    console.log('--- click chip -> jump / select / flash ---');
    await app.click('.anno-ref-chip');
    await app.waitFor(`activeDoc()?.title === '第二章 渡口' && state.editor.getSelection().text === '船来了。'`, 5000, 'jumped to cited quote');
    assert.strictEqual(await app.evaluate(`!!document.querySelector('.cm-anno-flash')`), true);
    await app.screenshot('annotations-06-jump.png');
    await sleep(1650);
    assert.strictEqual(await app.evaluate(`!!document.querySelector('.cm-anno-flash')`), false);

    console.log('--- rename target -> dynamic chip label & docId jump ---');
    const renamed = JSON.parse(await app.evaluate(`(async () => {
      const target = activeDoc(); const targetId = target.id;
      await saveAllTabs(); await closeTab(targetId);
      const res = await bridge.renameEntry({ docId: targetId, newName: '第二章 渡口新名.md' });
      if (res.error) return JSON.stringify({ error: res.message });
      syncWorkspaceData(res);
      const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.id !== targetId);
      await openDoc(ch1.id);
      if (!state.annotationMode) setAnnotationMode(true, { quiet: true });
      const first = state.editor.getAnnotations()[0];
      openAnnotationPopup(first.id);
      await new Promise(r => setTimeout(r, 120));
      return JSON.stringify({ targetId, targetTitle: state.docs[targetId]?.title, targetPath: state.docs[targetId]?.path, chips: [...document.querySelectorAll('.anno-ref-chip')].map(n => n.textContent) });
    })()`));
    assert(!renamed.error, `rename ok ${renamed.error || ''}`);
    assert.strictEqual(renamed.targetTitle, '第二章 渡口新名');
    assert(renamed.chips[0].includes('第二章 渡口新名') && renamed.chips[0].includes('船来了。'), `chip label follows renamed doc: ${renamed.chips[0]}`);
    await app.click('.anno-ref-chip');
    await app.waitFor(`activeDoc()?.title === '第二章 渡口新名' && state.editor.getSelection().text === '船来了。'`, 5000, 'jump works by docId after rename');
    
    await app.evaluate(`(() => { const t = state.editor.getContent(); const idx = t.indexOf('船来了。'); state.editor.applyChange({ from: idx, to: idx + 4, text: '船还没来。' }); return true; })()`);
    await sleep(950);
    await app.evaluate(`(async () => { await saveAllTabs(); const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.title === '第一章 灯下'); await openDoc(ch1.id); if (!state.annotationMode) setAnnotationMode(true, { quiet: true }); await new Promise(r => setTimeout(r, 80)); openAnnotationPopup(state.editor.getAnnotations()[0].id); await new Promise(r => setTimeout(r, 100)); return true; })()`);
    await app.click('.anno-ref-chip');
    await app.waitFor(`activeDoc()?.title === '第二章 渡口新名'`, 4000, 'target opened even when quote changed');
    await app.waitFor(`[...document.querySelectorAll('.toast')].some(n => n.textContent.includes('原句已被修改'))`, 3000, 'modified quote toast');
    assert.strictEqual(await app.evaluate(`!!document.querySelector('.cm-anno-flash')`), false);

    console.log('--- line annotation + caret (between characters) annotation + multiple on same word ---');
    await app.evaluate(`(async () => { const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.title === '第一章 灯下'); await openDoc(ch1.id); if (!state.annotationMode) setAnnotationMode(true, { quiet: true }); return true; })()`);
    await app.waitFor(`activeDoc()?.title === '第一章 灯下' && document.querySelectorAll('.cm-anno-marker-widget').length === 1`, 4000, 'back to chapter 1');
    
    const lastLine = JSON.parse(await app.evaluate(`(() => { const t = state.editor.getContent(); const idx = t.indexOf('他把那只戒指'); const c = state.editor.view.coordsAtPos(idx + 4); return JSON.stringify({ x: c.left, y: (c.top + c.bottom) / 2 }); })()`));
    await app.clickCoords(lastLine.x, lastLine.y, 'left');
    await app.clickCoords(lastLine.x, lastLine.y, 'right');
    await app.waitFor(`!document.querySelector('#context-menu').hidden`, 3000, 'context menu last line');
    const menuLine = await app.evaluate(`[...document.querySelectorAll('#context-menu .ctx-item')].map(el => el.textContent.trim())`);
    assert(
      menuLine.some((label) => label.includes('批注这一行')) &&
        menuLine.some((label) => label.includes('在字间插入批注')),
      `line + caret menu items: ${menuLine.join(' / ')}`
    );
    await app.clickText('#context-menu .ctx-item', '批注这一行');
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'line annotation popup');
    await app.insertText('整行批注：戒指呼应');
    await sleep(380);
    const lineInfo = JSON.parse(await app.evaluate(`JSON.stringify({ entries: state.editor.getAnnotations().map(e => ({ anchor: e.anchor, line: e.line, text: e.data.text, markerText: state.editor.getContent().slice(e.markerFrom - 2, e.markerFrom) })), lineAnchors: document.querySelectorAll('.cm-anno-line-anchor').length, badges: [...document.querySelectorAll('.cm-anno-marker-widget')].map(n => n.textContent), count: document.querySelector('#annotation-count').textContent, popOpen: state.annotationPopup.open })`));
    assert.strictEqual(lineInfo.entries.length, 2);
    assert(lineInfo.entries.some((e) => e.anchor === 'line' && e.text === '整行批注：戒指呼应' && e.line === 7));
    assert.strictEqual(lineInfo.lineAnchors, 1);
    assert.strictEqual(lineInfo.count, '2');
    await app.screenshot('annotations-07-line-and-range.png');
    
    await app.pressKey('Escape');
    await app.waitFor(`!state.annotationPopup.open && document.querySelector('#annotation-popover').hidden`, 2500, 'popup closed by Esc');

    
    const mid = JSON.parse(await app.evaluate(`(() => {
      const t = state.editor.getContent(); const base = t.indexOf('沈砚把瞳中环'); const pos = base + 3; // 文档现在只有先前那条 range 批注在第三行，行 5 未受影响
      state.editor.focus(); state.editor.setSelection(pos, pos, false);
      const c = state.editor.view.coordsAtPos(pos);
      return JSON.stringify({ x: c.left + 1, y: (c.top + c.bottom) / 2, pos, base });
    })()`));
    await app.clickCoords(mid.x, mid.y, 'left');
    const caretProps = JSON.parse(await app.evaluate(`(() => { const t = state.editor.getContent(); const base = t.indexOf('沈砚把瞳中环'); const pos = base + 3; state.editor.setSelection(pos, pos, false); const c = state.editor.view.coordsAtPos(pos); return JSON.stringify({ x: c.left + 1, y: (c.top + c.bottom) / 2 }); })()`));
    await app.clickCoords(caretProps.x, caretProps.y, 'right');
    await app.waitFor(`!document.querySelector('#context-menu').hidden`, 3000, 'context menu caret');
    await app.clickText('#context-menu .ctx-item', '在字间插入批注');
    await app.waitFor(`state.annotationPopup.open && document.activeElement?.classList.contains('anno-pop-text')`, 3000, 'caret annotation popup');
    await app.insertText('这里少一个动作');
    await sleep(400);
    const caretInfo = JSON.parse(await app.evaluate(`(() => {
      const entries = state.editor.getAnnotations(); const caret = entries.find(e => e.anchor === 'caret');
      const clean = window.InkAnnotations.stripAnnotations(state.editor.getContent()).split('\\n')[4];
      const rawLine = state.editor.getContent().split('\\n')[4];
      const widget = document.querySelector('.cm-anno-caret-widget');
      return JSON.stringify({ count: entries.length, caret: caret ? { line: caret.line, text: caret.data.text, lineText: caret.lineTextCurrent, column: caret.data.column, before: state.editor.getContent().slice(caret.markerFrom - 3, caret.markerFrom), after: state.editor.getContent().slice(caret.markerTo, caret.markerTo + 2) } : null, clean, rawBeforeMarker: rawLine.slice(0, rawLine.indexOf('<!--')), widgetText: widget?.textContent, widgetClass: widget?.className, countBadge: document.querySelector('#annotation-count').textContent });
    })()`));
    assert.strictEqual(caretInfo.count, 3);
    assert(caretInfo.caret && caretInfo.caret.line === 5 && caretInfo.caret.text === '这里少一个动作');
    assert.strictEqual(caretInfo.caret.before, '沈砚把', 'caret marker sits exactly between 把 and 瞳');
    assert.strictEqual(caretInfo.caret.after, '瞳中', 'next characters follow marker');
    assert.strictEqual(caretInfo.caret.lineText, '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。');
    assert.strictEqual(caretInfo.caret.column, 3);
    assert(/^\d+$/.test(caretInfo.widgetText), `caret shows a number, got ${caretInfo.widgetText}`);
    assert(caretInfo.widgetClass.includes('cm-anno-caret-widget'));
    await app.screenshot('annotations-08-caret.png');

    
    await app.pressKey('Escape');
    await app.waitFor(`!state.annotationPopup.open`, 2000, 'popup closed');
    const again = JSON.parse(await app.evaluate(`(() => { const t = state.editor.getContent(); const idx = t.indexOf('沈砚'); state.editor.focus(); state.editor.setSelection(idx, idx + 2, false); const c = state.editor.view.coordsAtPos(idx + 1); return JSON.stringify({ x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2 }); })()`));
    await app.clickCoords(again.x, again.y, 'right');
    await app.waitFor(`!document.querySelector('#context-menu').hidden`, 3000, 'context menu same word');
    await app.clickText('#context-menu .ctx-item', '批注所选文字');
    await app.waitFor(`state.annotationPopup.open`, 3000, 'second annotation popup');
    await app.insertText('同词第二条批注');
    await sleep(400);
    const sameWord = JSON.parse(await app.evaluate(`JSON.stringify({ entries: state.editor.getAnnotations().map(e => ({ anchor: e.anchor, quote: e.currentQuote, text: e.data.text })), badges: [...document.querySelectorAll('.cm-anno-marker-widget:not(.cm-anno-caret-widget)')].map(n => n.textContent), count: document.querySelector('#annotation-count').textContent, ranges: [...document.querySelectorAll('.cm-anno-range')].map(n => n.textContent).sort() })`));
    assert.strictEqual(sameWord.entries.length, 4);
    assert.strictEqual(sameWord.entries.filter((e) => e.anchor === 'range' && e.quote === '沈砚').length, 2, 'two separate annotations on the same word');
    assert.strictEqual(sameWord.badges.length, 3, 'range+line badges in DOM (caret widget excluded)');
    assert.deepStrictEqual(sameWord.ranges, ['沈砚', '沈砚']);
    assert.strictEqual(sameWord.count, '4');
    await app.screenshot('annotations-09-multiple.png');

    console.log('--- toggle off hides markers, clean body; toggle on restores ---');
    await app.pressKey('Escape');
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === false && document.querySelectorAll('.cm-anno-marker-widget, .cm-anno-range, .cm-anno-caret-widget, .cm-anno-line-anchor').length === 0`, 3000, 'annotation decorations hidden');
    const hidden = JSON.parse(await app.evaluate(`JSON.stringify({ raw: state.editor.getContent(), cleaned: window.InkAnnotations.stripAnnotations(state.editor.getContent()), count: window.InkAnnotations.countAnnotations(state.editor.getContent()), badge: document.querySelector('#annotation-count').textContent, badgeHidden: document.querySelector('#annotation-count').hidden, status: document.querySelector('#status-count').textContent, cleanWords: countWords(window.InkAnnotations.stripAnnotations(state.editor.getContent())), rawHasMarker: state.editor.getContent().includes('ink:anno'), bodyText: [...document.querySelectorAll('.cm-content .cm-line')].map(n => n.textContent).join('\\n') })`));
    assert.strictEqual(hidden.count, 4);
    assert.strictEqual(hidden.badge, '4');
    assert.strictEqual(hidden.badgeHidden, false);
    // 默认隐藏 Markdown 标题标记（# ），其余干净正文应与 stripAnnotations 结果一致。
    assert.strictEqual(hidden.bodyText, hidden.cleaned.replace(/^#{1,6}\s+/gm, ''));
    assert(!hidden.bodyText.includes('这里语气'), 'note content not shown when mode off');
    assert.strictEqual(parseInt(hidden.status.replace(/[^0-9]/g, ''), 10), hidden.cleanWords, 'word count excludes annotations');
    await app.screenshot('annotations-10-mode-off.png');
    await app.click('#btn-annotation-mode');
    await app.waitFor(`state.annotationMode === true && document.querySelectorAll('.cm-anno-marker-widget').length === 4`, 3000, 'decorations restored');
    assert((await app.evaluate(`[...document.querySelectorAll('.cm-anno-range')].length`)) === 2);
    assert((await app.evaluate(`document.querySelectorAll('.cm-anno-caret-widget').length`)) === 1);

    console.log('--- delete via popup + undo ---');
    await app.click('.cm-anno-caret-widget');
    await app.waitFor(`state.annotationPopup.open && document.querySelector('.anno-pop-text').value === '这里少一个动作'`, 3000, 'caret popup opened');
    await app.clickText('.anno-tool-danger', '删除');
    await app.waitFor(`!state.annotationPopup.open && window.InkAnnotations.countAnnotations(state.editor.getContent()) === 3`, 3000, 'caret annotation deleted');
    assert.strictEqual(await app.evaluate(`document.querySelectorAll('.cm-anno-caret-widget').length`), 0);
    await app.clickText('.toast-action', '撤销');
    await app.waitFor(`window.InkAnnotations.countAnnotations(state.editor.getContent()) === 4 && document.querySelectorAll('.cm-anno-caret-widget').length === 1`, 3000, 'annotation restored by undo');
    await sleep(900);

    console.log('--- close & reopen chapter persists markers, anchors, rich content ---');
    await app.evaluate(`(async () => { await saveAllTabs(); const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.title === '第一章 灯下'); await closeTab(ch1.id); await openDoc(ch1.id); if (!state.annotationMode) setAnnotationMode(true, { quiet: true }); return true; })()`);
    await app.waitFor(`activeDoc()?.title === '第一章 灯下' && window.InkAnnotations.countAnnotations(state.editor.getContent()) === 4`, 4000, 'chapter reopened with annotations');
    await app.waitFor(`document.querySelectorAll('.cm-anno-marker-widget').length === 4`, 3000, 'decorations after reopen');
    const reopenedInfo = JSON.parse(await app.evaluate(`(() => { const anns = state.editor.getAnnotations(); const first = anns.find(a => a.anchor === 'range'); const lineA = anns.find(a => a.anchor === 'line'); return JSON.stringify({ count: anns.length, caretWidget: !!document.querySelector('.cm-anno-caret-widget'), ranges: document.querySelectorAll('.cm-anno-range').length, lineAnchor: document.querySelectorAll('.cm-anno-line-anchor').length, firstText: first.data.text, firstImages: first.data.images.length, firstLinks: first.data.links.length, firstRefs: first.data.refs.length, firstStyle: first.data.style, lineText: lineA.data.text, refsChipText: (() => { openAnnotationPopup(first.id); return null; })() }); })()`));
    await sleep(200);
    assert.strictEqual(reopenedInfo.count, 4);
    assert.strictEqual(reopenedInfo.caretWidget, true);
    assert.strictEqual(reopenedInfo.lineAnchor, 1);
    assert(reopenedInfo.firstText.startsWith('这里语气太硬，要克制些 @[第二章 渡口 · “船来了。”](ink:ref/'), `first note text persisted with compact ref: ${reopenedInfo.firstText}`);
    assert.strictEqual(reopenedInfo.firstImages, 2);
    assert.strictEqual(reopenedInfo.firstLinks, 1);
    assert.strictEqual(reopenedInfo.firstRefs, 1);
    assert.strictEqual(reopenedInfo.lineText, '整行批注：戒指呼应');
    assert((await app.evaluate(`document.querySelectorAll('.anno-thumb').length`)) === 2);
    assert((await app.evaluate(`document.querySelectorAll('.anno-web-open').length`)) === 1);
    assert((await app.evaluate(`document.querySelectorAll('.anno-ref-chip').length`)) === 1);
    await app.screenshot('annotations-11-reopened-popup.png');
    await app.pressKey('Escape');

    console.log('--- export modal & two-file export with rich annotations ---');
    await app.evaluate(`(async () => { await saveAllTabs(); return true; })()`);
    await app.click('#btn-export');
    await app.waitFor(`!!document.querySelector('.export-format')`, 4000, 'export modal open');
    await app.waitFor(`!document.querySelector('.anno-export-hint').hidden`, 5000, 'annotation export hint');
    await app.click('.export-format[data-format="md"]');
    await app.waitFor(`document.querySelector('.anno-export-hint').textContent.includes('Markdown')`, 2500, 'hint follows format');
    const expInfo = JSON.parse(await app.evaluate(`JSON.stringify({ hint: document.querySelector('.anno-export-hint').textContent, checked: document.querySelector('.anno-export-row input').checked, preflight: [...document.querySelectorAll('.modal-body .form-hint')].map(n => n.textContent).find(t => t.includes('批注')) })`));
    assert(expInfo.hint.includes('4 条批注') && expInfo.checked === true, `export hint: ${expInfo.hint}`);
    assert(expInfo.preflight.includes('批注 4 条'));
    await app.screenshot('annotations-12-export-modal.png');
    await app.click('.modal-close');
    await app.waitFor(`!document.querySelector('.export-format')`, 2500, 'export modal closed');
    const outPath = path.join(outDir, '长夜行.md');
    const exportResult = JSON.parse(await app.evaluate(`(async () => {
      const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.title === '第一章 灯下');
      const payload = { scope: 'doc', docId: ch1.id, format: 'md', title: '长夜行', outputPath: ${JSON.stringify(outPath)} };
      const pre = await bridge.preflightExport(payload);
      const res = await bridge.exportRun(payload);
      return JSON.stringify({ pre: { annotationCount: pre.annotationCount }, res: { ok: res.ok, path: res.path, annotationPath: res.annotationPath, annotationCount: res.annotationCount, error: res.error, message: res.message } });
    })()`));
    assert(exportResult.res.ok, `export ok: ${exportResult.res.message || ''}`);
    assert.strictEqual(exportResult.pre.annotationCount, 4);
    assert.strictEqual(exportResult.res.annotationPath, path.join(outDir, '长夜行.批注.md'));
    const bodyFile = await fsp.readFile(outPath, 'utf8');
    const annoFile = await fsp.readFile(exportResult.res.annotationPath, 'utf8');
    assert(!bodyFile.includes('ink:anno') && !bodyFile.includes('这里语气太硬') && !bodyFile.includes('戒指呼应') && !bodyFile.includes('data:image') && !bodyFile.includes('ink:ref'), 'exported body clean of annotations/rich data/refs');
    assert(bodyFile.includes('“你迟到了。”沈砚说。') && bodyFile.includes('他把那只戒指按进掌心'));
    const parsedAnno = A.parseAnnotationDocument(annoFile);
    assert.strictEqual(parsedAnno.count, 4);
    const parsedFirst = parsedAnno.entries.find((e) => e.data.text.startsWith('这里语气太硬，要克制些'));
    assert(parsedFirst, 'annotation file has first note');
    assert.strictEqual(parsedFirst.data.images.length, 2);
    assert(parsedFirst.data.images[0].kind === 'drawing' && parsedFirst.data.images[0].src.startsWith('data:image/png;base64,'));
    assert.strictEqual(parsedFirst.data.links[0].url, 'https://example.com/ref');
    assert.strictEqual(parsedFirst.data.refs.length, 1);
    assert.strictEqual(parsedFirst.data.refs[0].docId, data.ch2);
    assert.strictEqual(parsedFirst.data.refs[0].title, '第二章 渡口新名', 'exported ref reflects renamed chapter');
    assert(parsedAnno.entries.some((e) => e.meta.anchor === 'caret' && e.meta.column === 3));
    assert(parsedAnno.entries.some((e) => e.meta.anchor === 'line' && e.data.text === '整行批注：戒指呼应'));
    assert(annoFile.includes('<!-- ink:annotations '), 'annotation file header');

    console.log('--- non-chapter doc disables annotation mode ---');
    await app.evaluate(`(async () => { await openDoc(${JSON.stringify(data.research)}); return true; })()`);
    await app.waitFor(`activeDoc()?.type === 'research'`, 3000, 'research active');
    assert.strictEqual(await app.evaluate(`document.querySelector('#btn-annotation-mode').disabled`), true);
    assert.strictEqual(await app.evaluate(`state.annotationMode === false && state.editor.isAnnotationMode() === false`), true);
    await app.evaluate(`(async () => { const ch1 = Object.values(state.docs).find(d => d.type === 'chapter' && d.title === '第一章 灯下'); await openDoc(ch1.id); return true; })()`);
    await app.waitFor(`activeDoc()?.type === 'chapter' && document.querySelector('#btn-annotation-mode').disabled === false`, 3000, 'back to chapter');

    assert.deepStrictEqual(app.errors, [], `no renderer exceptions: ${app.errors.join(' | ')}`);
    assert.deepStrictEqual(app.logs, [], `no console errors: ${app.logs.join(' | ')}`);
    console.log(`ANNOTATION UI TEST PASSED (port ${port})`);
  } catch (err) {
    failure = err;
    try {
      await app.screenshot('annotations-failure.png');
      console.error('renderer errors:', app.errors, 'console logs:', app.logs);
    } catch (_) {  }
    console.error(err);
  } finally {
    await closeApp(app);
    await removeDirWithRetry(base);
    await removeDirWithRetry(profile);
  }
  if (failure) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
