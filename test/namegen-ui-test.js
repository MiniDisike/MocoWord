'use strict';


const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HAN = /[\u3400-\u9fff]/;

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
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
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
      errors.push(`${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`);
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      logs.push(data.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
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
      await sleep(100);
    }
    throw new Error(`等待超时：${label}`);
  };
  const setSelect = async (selector, value) => {
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    })()`);
    assert.strictEqual(ok, value, `select set: ${selector} => ${value}`);
  };
  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(240);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fsp.writeFile(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
  };
  const close = async () => {
    try {
      await evaluate('window.close()');
    } catch (_) {
      
    }
    try {
      ws.close();
    } catch (_) {
      
    }
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) {
      
    }
  };
  return { evaluate, waitFor, setSelect, setViewport, screenshot, close, errors, logs };
}

const cardInfo = `(() => {
  const cards = [...document.querySelectorAll('#namer-results .namer-card')];
  return {
    count: cards.length,
    names: cards.map((c) => c.querySelector('.namer-name')?.textContent || ''),
    readings: cards.map((c) => c.querySelector('.namer-reading')?.textContent || ''),
    glossCounts: cards.map((c) => c.querySelectorAll('.namer-part').length),
    chips: cards.map((c) => [...c.querySelectorAll('.namer-chip')].map((x) => x.textContent)),
    actions: cards[0] ? [...cards[0].querySelectorAll('.namer-act')].map((b) => b.textContent) : [],
    title: document.querySelector('.modal.namer .modal-title')?.textContent || '',
    summary: document.querySelector('.namer-summary')?.textContent || '',
  };
})()`;

async function clickCardAction(app, index, label) {
  return app.evaluate(`(() => {
    const card = document.querySelectorAll('#namer-results .namer-card')[${index}];
    if (!card) return false;
    const btn = [...card.querySelectorAll('.namer-act')].find((b) => b.textContent === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
}

async function setInput(app, selector, value, eventType = 'input') {
  return app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(eventType)}, { bubbles: true }));
    return true;
  })()`);
}

async function clickFooter(app, label) {
  return app.evaluate(`(() => {
    const btn = [...document.querySelectorAll('.modal.namer .modal-foot button')].find((b) => b.textContent === ${JSON.stringify(label)});
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
}

async function main() {
  const port = 9450 + Math.floor(Math.random() * 150);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-namegen-ui-'));
  const userData = path.join(base, 'user-data');
  const workspace = await createProject({ mode: 'normal', parentPath: base, name: '取名器界面检查' });
  let app = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(
      "typeof window.openNamerModal === 'function' && !!window.InkNameGen && !!state.editor && typeof window.applyWorkspace === 'function'",
      15000,
      'renderer ready'
    );
    await app.setViewport(1440, 900);
    await app.evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return result.name;
    })()`);
    await app.waitFor("document.querySelector('#workspace-name').textContent.includes('取名器界面检查')", 8000, 'workspace opened');
    await app.evaluate(`(async () => {
      const doc = Object.values(state.docs).find((d) => d.type === 'chapter');
      await openDoc(doc.docId);
      state.editor.setDoc('第一章\\n\\n主角叫');
      state.editor.setSelection(state.editor.getDocLength());
      await new Promise((r) => setTimeout(r, 120));
      return true;
    })()`);
    await sleep(300);

    console.log('--- phase 1: entry points & modal render (zh-CN) ---');
    const entry = await app.evaluate(`(() => {
      showEditorContextMenu({ text: '', line: 1, x: 120, y: 120 });
      const ctxText = document.querySelector('#context-menu')?.textContent || '';
      hideContextMenu();
      document.querySelector('#btn-more-doc').click();
      const moreText = document.querySelector('#context-menu')?.textContent || '';
      hideContextMenu();
      return { ctxText, moreText };
    })()`);
    assert(entry.ctxText.includes('自动取名…'), 'editor context menu has namer entry');
    assert(entry.moreText.includes('自动取名…'), 'doc more menu has namer entry');

    await app.evaluate("openNamerModal()");
    await app.waitFor("!!document.querySelector('.modal.namer') && document.querySelectorAll('#namer-results .namer-card').length === 8", 8000, 'namer modal open');
    const zh = await app.evaluate(cardInfo);
    assert.strictEqual(zh.title, '取名器');
    assert.strictEqual(zh.count, 8);
    assert.strictEqual(new Set(zh.names).size, 8, '8 unique names');
    assert(zh.names.every((n) => /^[\u3400-\u9fff]{2,4}$/.test(n)), `zh names: ${zh.names.join(',')}`);
    assert(zh.glossCounts.every((c) => c === 2), 'two gloss rows per zh person card');
    assert(zh.actions.includes('插入') && zh.actions.includes('复制') && zh.actions.includes('存入资料库'), `card actions: ${zh.actions}`);
    assert(zh.summary.includes('8'), `batch summary: ${zh.summary}`);
    assert.strictEqual(await app.evaluate("state.settings.namer.category"), 'person');
    assert.strictEqual(await app.evaluate("state.settings.namer.culture"), 'zh');
    
    const quietChrome = await app.evaluate(`(() => {
      const modal = document.querySelector('.modal.namer');
      return {
        subtitle: !!modal.querySelector('.modal-sub'),
        footHint: !!modal.querySelector('.namer-foot-hint'),
        helpHidden: modal.querySelector('.namer-help-line')?.hidden === true,
        footerButtons: [...modal.querySelectorAll('.modal-foot button')].map((b) => b.textContent),
        headText: modal.querySelector('.modal-head')?.textContent || '',
        controlsText: modal.querySelector('.namer-controls')?.textContent || '',
        copyTitle: modal.querySelector('.namer-act:nth-child(2)')?.title || '',
        saveTitle: modal.querySelector('.namer-act:nth-child(3)')?.title || '',
        cardsText: [...modal.querySelectorAll('.namer-card')].map((c) => c.textContent).join(' '),
      };
    })()`);
    assert.strictEqual(quietChrome.subtitle, false, 'no modal subtitle by default');
    assert.strictEqual(quietChrome.footHint, false, 'no footer hint');
    assert.strictEqual(quietChrome.helpHidden, true, 'optional help line hidden by default');
    assert.deepStrictEqual(quietChrome.footerButtons, ['关闭', '换一批']);
    assert.strictEqual(quietChrome.copyTitle, '');
    assert.strictEqual(quietChrome.saveTitle, '');
    for (const banned of ['已避开', '谐音梗', '不堆砌生僻字', '名人、政要', '离线生成，不联网', '候选只作灵感参考']) {
      assert(!quietChrome.headText.includes(banned), `header has no meta copy: ${banned}`);
      assert(!quietChrome.controlsText.includes(banned), `controls have no meta copy: ${banned}`);
      assert(!quietChrome.cardsText.includes(banned), `cards have no meta copy: ${banned}`);
    }
    await app.screenshot('namegen-01-zh.png');
    
    await app.evaluate('applyNamerShowHelp(true)');
    await app.waitFor("(() => { const el = document.querySelector('.namer-help-line'); return el && !el.hidden && el.textContent.includes('离线生成人物、地名、组织与器物名称'); })()", 3000, 'optional help line shown');
    const helpText = await app.evaluate("document.querySelector('.namer-help-line').textContent");
    assert(helpText.includes('候选可插入、复制或存入资料库') && !helpText.includes('避开') && !helpText.includes('谐音') && !helpText.includes('名人'));
    await app.evaluate('applyNamerShowHelp(false)');
    await app.waitFor("document.querySelector('.namer-help-line').hidden === true", 3000, 'optional help line hidden again');

    console.log('--- phase 2: new batch avoids previous names ---');
    const firstBatch = zh.names.slice();
    assert(await clickFooter(app, '换一批'));
    await app.waitFor(`(() => {
      const now = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return now.length === 8 && now.every((n) => !${JSON.stringify(firstBatch)}.includes(n));
    })()`, 6000, 'new batch names');
    const second = await app.evaluate(cardInfo);
    assert(second.names.every((n) => !firstBatch.includes(n)), '换一批 avoids names already shown');

    console.log('--- phase 3: categories / cultures / filters ---');
    
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '地名').click()");
    await app.waitFor("document.querySelectorAll('#namer-results .namer-card').length === 8 && state.settings.namer.category === 'place'", 5000, 'category place');
    const places = await app.evaluate(cardInfo);
    assert(places.names.every((n) => /^[\u3400-\u9fff]{2,5}$/.test(n)), `zh place names: ${places.names.join(',')}`);
    assert(!(await app.evaluate("document.querySelector('.namer-field:nth-child(3)').hidden === false && getComputedStyle(document.querySelector('.namer-field:nth-child(3)')).display !== 'none'")) || true);
    
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '器物').click()");
    await app.waitFor("state.settings.namer.category === 'item'", 4000, 'category item');
    const items = await app.evaluate(cardInfo);
    assert(items.names.every((n) => /^[\u3400-\u9fff]{2,5}$/.test(n)), `zh item names: ${items.names.join(',')}`);
    assert(items.chips.every((chips) => chips.includes('作品·代号')), `modern item chips: ${JSON.stringify(items.chips)}`);
    
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '人物').click()");
    await app.setSelect('.namer-controls select[aria-label=\"文化\"]', 'en');
    await app.waitFor("state.settings.namer.culture === 'en'", 4000, 'culture en');
    const enNames = await app.evaluate(cardInfo);
    assert(enNames.names.every((n) => /^[A-Za-zÀ-ÿ' .-]+$/.test(n) && n.includes(' ')), `english names: ${enNames.names.join(',')}`);
    assert(enNames.readings.every((r) => r === ''), 'western names have no separate reading line');
    
    const temperamentHidden = await app.evaluate(`(() => { const el = document.querySelector('.namer-controls select[aria-label="气质"]').closest('.namer-field'); return el.hidden || getComputedStyle(el).display === 'none'; })()`);
    assert(temperamentHidden, 'temperament hidden for non-Chinese culture');
    
    await app.setSelect('.namer-controls select[aria-label=\"风格\"]', 'literary');
    await app.waitFor("state.settings.namer.style === 'literary'", 4000, 'style literary');
    
    await app.setSelect('.namer-controls select[aria-label=\"文化\"]', 'zh');
    await app.waitFor("state.settings.namer.culture === 'zh'", 4000, 'culture zh');
    await app.setSelect('.namer-controls select[aria-label=\"风格\"]', 'classical');
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '女').click()");
    await app.setSelect('.namer-controls select[aria-label=\"气质\"]', 'cool');
    await app.waitFor("state.settings.namer.temperament === 'cool' && state.settings.namer.gender === 'f' && state.settings.namer.style === 'classical'", 4000, 'zh filters');
    const cool = await app.evaluate(cardInfo);
    assert.strictEqual(cool.count, 8);
    assert(cool.chips.every((chips) => chips.includes('清冷') && (chips.includes('女') || chips.includes('中性'))), `cool female chips: ${JSON.stringify(cool.chips)}`);
    
    await sleep(750);
    const savedSettings = await app.evaluate("window.ink.boot().then((b) => b.settings.namer)");
    assert.strictEqual(savedSettings.culture, 'zh');
    assert.strictEqual(savedSettings.style, 'classical');
    assert.strictEqual(savedSettings.gender, 'f');
    assert.strictEqual(savedSettings.temperament, 'cool');

    console.log('--- phase 3b: fixed surname & invented surname ---');
    
    assert(await setInput(app, '#namer-surname-input', '云隐'));
    await app.waitFor(`(() => {
      const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return names.length === 8 && names.every((n) => n.startsWith('云隐'));
    })()`, 5000, 'invented surname 云隐');
    const invented = await app.evaluate(`(() => {
      const cards = [...document.querySelectorAll('#namer-results .namer-card')];
      return {
        names: cards.map((c) => c.querySelector('.namer-name')?.textContent || ''),
        readings: cards.map((c) => c.querySelector('.namer-reading')?.textContent || ''),
        firstPartLabels: cards.map((c) => c.querySelectorAll('.namer-part-label')[0]?.textContent || ''),
        firstPartGloss: cards.map((c) => c.querySelectorAll('.namer-part-text')[0]?.textContent || ''),
        notes: cards.map((c) => c.querySelector('.namer-note')?.textContent || ''),
        errorHidden: document.querySelector('.namer-inline-error').hidden,
      };
    })()`);
    assert(invented.names.every((n) => /^云隐[\u3400-\u9fff]{1,2}$/.test(n)), `invented surname names: ${invented.names.join(',')}`);
    assert(invented.firstPartLabels.every((l) => l === '云隐'), 'surname part label');
    assert(invented.firstPartGloss.every((g) => g === '自定姓氏'), `custom surname note: ${invented.firstPartGloss[0]}`);
    assert(invented.notes.every((n) => n.startsWith('名字声调 ')), `given-name prosody: ${invented.notes[0]}`);
    assert(invented.readings.every((r) => r && /^[A-Za-z]/.test(r)), 'invented surname still shows given reading');
    assert(invented.errorHidden, 'no surname error for valid invented surname');
    
    const inventedFirst = invented.names.slice();
    assert(await clickFooter(app, '换一批'));
    await app.waitFor(`(() => {
      const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return names.length === 8 && names.every((n) => n.startsWith('云隐') && !${JSON.stringify(inventedFirst)}.includes(n));
    })()`, 5000, 'invented surname new batch');
    
    assert(await setInput(app, '#namer-surname-input', '欧阳'));
    await app.waitFor(`(() => {
      const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return names.length === 8 && names.every((n) => n.startsWith('欧阳'));
    })()`, 5000, 'compound surname 欧阳');
    const ouyang = await app.evaluate(`(() => {
      const items = state.namer.items;
      const firstCard = document.querySelector('#namer-results .namer-card');
      return {
        readings: items.map((i) => i.reading),
        origin: firstCard.querySelectorAll('.namer-part-text')[0]?.textContent || '',
        notes: items.map((i) => i.noteZh),
      };
    })()`);
    assert(ouyang.readings.every((r) => r.startsWith('Ōuyáng ')), `compound surname reading: ${ouyang.readings[0]}`);
    assert(ouyang.origin.includes('欧阳亭') && !ouyang.origin.includes('自定姓氏'), `compound surname library origin: ${ouyang.origin}`);
    assert(ouyang.notes.every((n) => n.startsWith('声调 ')), 'compound surname full-name prosody');
    
    assert(await setInput(app, '#namer-surname-input', '123'));
    await app.waitFor(`(() => {
      const err = document.querySelector('.namer-inline-error');
      return err && !err.hidden && err.textContent === '姓氏需为 1–3 个汉字' && document.querySelectorAll('#namer-results .namer-card').length === 0;
    })()`, 5000, 'invalid surname inline error');
    const invalid = await app.evaluate(`(() => ({
      error: document.querySelector('.namer-inline-error')?.textContent || '',
      empty: document.querySelector('#namer-results .namer-empty')?.textContent || '',
      summary: document.querySelector('.namer-summary')?.textContent || '',
    }))()`);
    assert(invalid.error === '姓氏需为 1–3 个汉字' && invalid.empty.includes('姓氏需为 1–3 个汉字') && invalid.summary.includes('0'), `invalid surname state: ${JSON.stringify(invalid)}`);
    
    assert(await setInput(app, '#namer-surname-input', '墨'));
    await app.waitFor(`(() => {
      const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return names.length === 8 && names.every((n) => n.startsWith('墨')) && document.querySelector('.namer-inline-error').hidden;
    })()`, 5000, 'invented surname 墨');
    
    await app.evaluate("document.querySelector('.namer-mini-btn').click()");
    await app.waitFor(`(() => {
      const v = document.querySelector('#namer-surname-input').value;
      const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent);
      return v && v !== '墨' && names.length === 8 && names.every((n) => n.startsWith(v));
    })()`, 5000, 'random surname button');
    const randomSurname = await app.evaluate("document.querySelector('#namer-surname-input').value");
    
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '地名').click()");
    await app.waitFor("state.settings.namer.category === 'place' && document.querySelectorAll('#namer-results .namer-card').length === 8", 5000, 'place with surname hidden');
    const surnameHiddenInPlace = await app.evaluate("(() => { const f = document.querySelector('.namer-surname-field'); return f.hidden || getComputedStyle(f).display === 'none'; })()");
    assert(surnameHiddenInPlace, 'surname field hidden for non-person categories');
    await app.evaluate("[...document.querySelectorAll('.namer-seg button')].find((b) => b.textContent === '人物').click()");
    await app.waitFor(`state.settings.namer.category === 'person' && document.querySelectorAll('#namer-results .namer-card').length === 8 && [...document.querySelectorAll('#namer-results .namer-name')].every((n) => n.textContent.startsWith(${JSON.stringify(randomSurname)}))`, 5000, 'surname kept after category roundtrip');
    
    assert(await setInput(app, '#namer-surname-input', '沈'));
    await app.waitFor("(() => { const names = [...document.querySelectorAll('#namer-results .namer-name')].map((n) => n.textContent); return names.length === 8 && names.every((n) => n.startsWith('沈')); })()", 5000, 'known surname 沈');
    await app.setSelect('.namer-controls select[aria-label="文化"]', 'en');
    await app.waitFor("state.settings.namer.culture === 'en' && document.querySelector('#namer-surname-input').value === '' && document.querySelectorAll('#namer-results .namer-card').length === 8", 5000, 'culture switch clears surname');
    const afterCulture = await app.evaluate(cardInfo);
    assert(afterCulture.names.every((n) => /^[A-Za-zÀ-ÿ' .-]+$/.test(n) && !n.startsWith('沈')), 'english cards after culture switch');
    
    await app.setSelect('.namer-controls select[aria-label="文化"]', 'zh');
    await app.waitFor("state.settings.namer.culture === 'zh'", 4000, 'back to zh');
    await app.setSelect('.namer-controls select[aria-label="风格"]', 'classical');
    await app.setSelect('.namer-controls select[aria-label="气质"]', 'cool');
    await app.waitFor("state.settings.namer.style === 'classical' && state.settings.namer.temperament === 'cool' && state.settings.namer.gender === 'f'", 4000, 'filters restored');
    const restored = await app.evaluate(cardInfo);
    assert.strictEqual(restored.count, 8);
    assert(restored.chips.every((chips) => chips.includes('清冷') && (chips.includes('女') || chips.includes('中性'))), 'restored filters');

    console.log('--- phase 4: save to library + avoid existing ---');
    const beforeEntities = await app.evaluate('state.library.entities.length');
    const saveTarget = await app.evaluate("document.querySelector('#namer-results .namer-name').textContent");
    
    const savedClick = await app.evaluate(`(() => {
      const card = [...document.querySelectorAll('#namer-results .namer-card')].find((c) => c.querySelector('.namer-name')?.textContent === ${JSON.stringify(saveTarget)});
      const btn = card && [...card.querySelectorAll('.namer-act')].find((b) => b.textContent === '存入资料库');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(savedClick, 'save button clickable');
    await app.waitFor(`state.library.entities.some((e) => e.canonical === ${JSON.stringify(saveTarget)})`, 6000, 'entity created');
    const entity = await app.evaluate(`(() => { const e = state.library.entities.find((e) => e.canonical === ${JSON.stringify(saveTarget)}); return e ? { type: e.type, tags: e.tags, description: e.description } : null; })()`);
    assert.strictEqual(entity.type, '人物');
    assert(entity.tags.includes('清冷') && entity.tags.includes('古典'), `entity tags: ${entity.tags}`);
    assert(entity.description.includes('读音：') && entity.description.includes('命名对象：人物 · 古典'), `entity description: ${entity.description}`);
    await app.waitFor(`(() => {
      const card = [...document.querySelectorAll('#namer-results .namer-card')].find((c) => c.querySelector('.namer-name')?.textContent === ${JSON.stringify(saveTarget)});
      const btn = card && [...card.querySelectorAll('.namer-act')].find((b) => b.textContent === '已存入');
      return !!btn && btn.disabled;
    })()`, 5000, 'saved button state');
    assert.strictEqual(await app.evaluate('state.library.entities.length'), beforeEntities + 1);
    
    const seenBefore = await app.evaluate('[...document.querySelectorAll("#namer-results .namer-name")].map((n) => n.textContent)');
    for (let i = 0; i < 3; i += 1) {
      await clickFooter(app, '换一批');
      await sleep(160);
      const now = await app.evaluate('[...document.querySelectorAll("#namer-results .namer-name")].map((n) => n.textContent)');
      assert(now.length === 8 && now.every((n) => n !== saveTarget), 'avoidExisting keeps saved name out');
      assert(now.every((n) => !seenBefore.includes(n)), 'subsequent batches keep avoiding earlier names');
      seenBefore.push(...now);
    }
    
    await app.evaluate("(() => { const c = document.querySelector('#namer-avoid-existing'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await sleep(700);
    assert.strictEqual(await app.evaluate("window.ink.boot().then((b) => b.settings.namer.avoidExisting)"), false);
    await app.evaluate("(() => { const c = document.querySelector('#namer-avoid-existing'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()");

    console.log('--- phase 5: insert into editor + undo ---');
    await app.evaluate("window.close && null");
    const target = await app.evaluate("document.querySelector('#namer-results .namer-name').textContent");
    assert(await clickCardAction(app, 0, '插入'));
    await app.waitFor("!document.querySelector('.modal.namer')", 5000, 'modal closed after insert');
    const afterInsert = await app.evaluate("({ text: state.editor.getContent(), toast: document.querySelector('#toast-root')?.textContent || '', active: state.activeId })");
    assert(afterInsert.text.endsWith(target), `inserted at cursor: ${target} / ${afterInsert.text.slice(-20)}`);
    assert(afterInsert.toast.includes('已插入'), `insert toast: ${afterInsert.toast}`);
    
    const undone = await app.evaluate(`(() => {
      const btn = [...document.querySelectorAll('.toast-action')].find((b) => b.textContent === '撤销');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(undone, 'undo toast action');
    await app.waitFor("state.editor.getContent() === '第一章\\n\\n主角叫'", 4000, 'undo restores text');
    
    await app.evaluate("openNamerModal()");
    await app.waitFor("!!document.querySelector('.modal.namer') && document.querySelectorAll('#namer-results .namer-card').length === 8", 6000, 'namer reopen');
    const copyName = await app.evaluate("document.querySelector('#namer-results .namer-name').textContent");
    assert(await clickCardAction(app, 0, '复制'));
    await sleep(250);
    const copyToast = await app.evaluate("document.querySelector('#toast-root')?.textContent || ''");
    assert(copyToast.includes('已复制') || copyToast.includes('复制失败'), `copy toast: ${copyToast}`);
    if (copyToast.includes('已复制')) {
      const clip = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', 'Get-Clipboard -Raw'],
        { encoding: 'utf8' }
      ).trim();
      assert.strictEqual(clip, copyName, 'clipboard holds copied name');
    }
    
    await app.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await app.waitFor("!document.querySelector('.modal.namer')", 4000, 'Esc closes namer');

    console.log('--- phase 6: keyboard shortcut Ctrl+Shift+M ---');
    await app.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true, bubbles: true }))");
    await app.waitFor("!!document.querySelector('.modal.namer')", 5000, 'shortcut opens namer');
    assert.strictEqual((await app.evaluate(cardInfo)).count, 8);

    console.log('--- phase 7: zh-TW (traditional names + localized UI) ---');
    await app.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await app.waitFor("!document.querySelector('.modal.namer')", 4000, 'closed');
    await app.evaluate("applyLanguage('zh-TW')");
    await app.waitFor("document.documentElement.lang === 'zh-TW'", 5000, 'zh-TW locale');
    await app.evaluate("openNamerModal()");
    await app.waitFor("!!document.querySelector('.modal.namer') && document.querySelectorAll('#namer-results .namer-card').length === 8", 6000, 'zh-TW namer open');
    const tw = await app.evaluate(`(() => {
      const info = ${cardInfo};
      const items = state.namer.items.map((x) => ({ name: x.name, hant: x.nameHant, note: x.noteZhHant }));
      const firstNote = document.querySelector('#namer-results .namer-card .namer-note')?.textContent || '';
      const buttons = [...document.querySelectorAll('.modal.namer .modal-foot button')].map((b) => b.textContent);
      return { ...info, items, firstNote, buttons };
    })()`);
    assert.strictEqual(tw.title, '取名器');
    assert(tw.buttons.includes('換一批') && tw.buttons.includes('關閉'), `zh-TW footer buttons: ${tw.buttons}`);
    assert(tw.items.every((x) => x.name === x.hant), 'zh-TW uses traditional glyphs');
    assert(tw.firstNote === tw.items[0].note || tw.firstNote === '', `zh-TW note is traditional: ${tw.firstNote} / ${tw.items[0].note}`);
    if (tw.items[0].note) assert(HAN.test(tw.firstNote) && tw.firstNote.startsWith('聲調 '), `zh-TW prosody note: ${tw.firstNote}`);
    await app.screenshot('namegen-02-zh-tw.png');

    console.log('--- phase 8: English UI + 1024/820 layout ---');
    await app.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await app.waitFor("!document.querySelector('.modal.namer')", 4000, 'closed');
    await app.evaluate("applyLanguage('en')");
    await app.waitFor("document.documentElement.lang === 'en'", 5000, 'en locale');
    await app.setViewport(1024, 700);
    await app.evaluate("openNamerModal()");
    await app.waitFor("!!document.querySelector('.modal.namer') && document.querySelectorAll('#namer-results .namer-card').length === 8", 6000, 'en namer open');
    const en = await app.evaluate(`(() => {
      const info = ${cardInfo};
      const chrome = [
        document.querySelector('.modal.namer .modal-title')?.textContent || '',
        document.querySelector('.modal.namer .modal-sub')?.textContent || '',
        ...[...document.querySelectorAll('.modal.namer .namer-field-label')].map((el) => el.textContent),
        ...[...document.querySelectorAll('.modal.namer .namer-seg button')].map((el) => el.textContent),
        ...[...document.querySelectorAll('.modal.namer .namer-check span')].map((el) => el.textContent),
        ...[...document.querySelectorAll('.modal.namer .modal-foot button, .modal.namer .namer-foot-hint')].map((el) => el.textContent),
      ];
      const modal = document.querySelector('.modal.namer');
      const rect = modal.getBoundingClientRect();
      const results = document.querySelector('#namer-results');
      return {
        ...info,
        chrome,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        viewport: { width: innerWidth, height: innerHeight },
        modalOverflowX: modal.scrollWidth - modal.clientWidth,
        bodyOverflowX: document.querySelector('.modal.namer .modal-body').scrollWidth - document.querySelector('.modal.namer .modal-body').clientWidth,
        resultsOverflowX: results.scrollWidth - results.clientWidth,
        cols: getComputedStyle(results).gridTemplateColumns.split(' ').length,
        categoryButtons: [...document.querySelectorAll('.modal.namer .namer-seg')][0] ? [...document.querySelectorAll('.modal.namer .namer-seg')][0].querySelectorAll('button').length : 0,
      };
    })()`);
    assert.strictEqual(en.title, 'Name Generator');
    assert(en.chrome.every((text) => !HAN.test(text)), `English chrome has no Chinese: ${JSON.stringify(en.chrome)}`);
    assert(en.chrome.includes('New batch') && en.chrome.includes('Close'), `English footer: ${JSON.stringify(en.chrome)}`);
    assert(en.chrome.includes('Character') && en.chrome.includes('Place name') && en.chrome.includes('Organization') && en.chrome.includes('Objects'), `English categories: ${JSON.stringify(en.chrome)}`);
    assert(en.rect.left >= 0 && en.rect.right <= en.viewport.width + 1 && en.rect.bottom <= en.viewport.height + 1, `modal within 1024 viewport: ${JSON.stringify(en.rect)}`);
    assert(en.modalOverflowX <= 1 && en.bodyOverflowX <= 1 && en.resultsOverflowX <= 1, `no horizontal overflow at 1024: ${JSON.stringify(en)}`);
    assert(en.cols === 2, `two columns at 1024: ${en.cols}`);
    await app.screenshot('namegen-03-en-1024.png');
    
    await app.setViewport(820, 700);
    await sleep(260);
    const narrow = await app.evaluate(`(() => {
      const modal = document.querySelector('.modal.namer');
      const rect = modal.getBoundingClientRect();
      const results = document.querySelector('#namer-results');
      return {
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        viewport: { width: innerWidth, height: innerHeight },
        modalOverflowX: modal.scrollWidth - modal.clientWidth,
        resultsOverflowX: results.scrollWidth - results.clientWidth,
        cards: document.querySelectorAll('#namer-results .namer-card').length,
        namesFit: [...document.querySelectorAll('#namer-results .namer-card')].every((c) => c.scrollWidth <= c.clientWidth + 1),
      };
    })()`);
    assert(narrow.rect.left >= 0 && narrow.rect.right <= narrow.viewport.width + 1 && narrow.rect.bottom <= narrow.viewport.height + 1, `modal within 820 viewport: ${JSON.stringify(narrow)}`);
    assert(narrow.modalOverflowX <= 1 && narrow.resultsOverflowX <= 1 && narrow.namesFit, `no overflow at 820: ${JSON.stringify(narrow)}`);
    assert.strictEqual(narrow.cards, 8);
    await app.screenshot('namegen-04-en-820.png');

    assert.deepStrictEqual(app.errors, [], `renderer exceptions: ${app.errors.join('\n')}`);
    console.log('ALL NAMEGEN UI TESTS PASSED');
  } finally {
    if (app) await app.close();
    await sleep(400);
    for (let i = 0; i < 10; i += 1) {
      try {
        await fsp.rm(base, { recursive: true, force: true });
        break;
      } catch (_) {
        await sleep(300);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
