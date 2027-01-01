'use strict';


const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const pkg = require('../package.json');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HAN = /[\u3400-\u9fff]/;
const LOCALE_CODES = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'languages.json'), 'utf8')).map((item) => item.code);
const catalog = Object.fromEntries(
  LOCALE_CODES.map((code) => [code, JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${code}.json`), 'utf8'))])
);
const source = (code, key) => (code === 'zh-CN' ? key : catalog[code][key] || key);

function tmpDir(name) {
  return path.join(os.tmpdir(), `inkwell-ui-i18n-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += String(d)));
  child.stderr.on('data', (d) => (output += String(d)));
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
  await send('Log.enable');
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
      await sleep(120);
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
    await sleep(260);
  };
  return { child, ws, send, evaluate, waitFor, setSelect, screenshot, setViewport, errors, logs, output: () => output };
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

function expectedProduct(code) {
  return code === 'zh-CN' ? '墨Co' : code === 'zh-TW' ? '墨Co' : 'MoCoWord';
}
function expectedBrand(code) {
  return 'MOCOWORD';
}

async function main() {
  const base = tmpDir('main');
  const userData = path.join(base, 'ud');
  await fsp.mkdir(userData, { recursive: true });
  const port = 9380 + Math.floor(Math.random() * 100);
  let app = null;
  let app2 = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(`typeof window.applyWorkspace === 'function' && typeof applyLanguage === 'function' && document.querySelector('#welcome-language')?.options.length === ${LOCALE_CODES.length}`, 15000, 'renderer ready');
    await app.setViewport(1440, 900);

    console.log('--- phase 1: fresh profile defaults (zh-CN) ---');
    const initial = await app.evaluate(`(() => ({
      lang: document.documentElement.lang,
      title: document.title,
      brand: document.querySelector('.titlebar .brand')?.textContent?.trim(),
      seal: document.querySelector('.brand-mark')?.textContent,
      heading: document.querySelector('.welcome-subline')?.textContent,
      footer: document.querySelector('#welcome-foot')?.textContent,
      options: [...document.querySelectorAll('#welcome-language option')].map((o) => o.value),
      selected: document.querySelector('#welcome-language')?.value,
      eyebrow: document.querySelector('.welcome-brand .brand-wordmark')?.textContent,
    }))()`);
    assert.strictEqual(initial.lang, 'zh-CN');
    assert.strictEqual(initial.title, '墨Co');
    assert.strictEqual(initial.brand, 'MOCOWORD');
    assert.strictEqual(initial.seal, 'MOCOWORD');
    assert.strictEqual(initial.heading, '——章节树、引号高亮、术语词典、批注便签与本地加密，皆在此间。');
    assert(initial.footer.includes(`墨Co v${pkg.version}`), `welcome footer brand/version: ${initial.footer}`);
    assert.deepStrictEqual(initial.options, LOCALE_CODES, 'language options list');
    assert.strictEqual(initial.selected, 'zh-CN');
    assert.strictEqual(initial.eyebrow, 'MOCOWORD');
    await app.screenshot('i18n-01-welcome-zh.png');

    console.log(`--- phase 2: welcome language switch across all ${LOCALE_CODES.length} locales ---`);
    for (const code of LOCALE_CODES) {
      if (code !== 'zh-CN') {
        await app.setSelect('#welcome-language', code);
        const expectedHeading = source(code, '——章节树、引号高亮、术语词典、批注便签与本地加密，皆在此间。');
        await app.waitFor(
          `document.documentElement.lang === ${JSON.stringify(code)} && document.querySelector('.welcome-subline')?.textContent === ${JSON.stringify(expectedHeading)}`,
          8000,
          `welcome switched to ${code}`
        );
      }
      const info = await app.evaluate(`(() => ({
        lang: document.documentElement.lang,
        title: document.title,
        brand: document.querySelector('.titlebar .brand')?.textContent?.trim(),
        seal: document.querySelector('.brand-mark')?.textContent,
        heading: document.querySelector('.welcome-subline')?.textContent,
        primary: [...document.querySelectorAll('.welcome-action strong')].map((el) => el.textContent),
        subtitle: document.querySelector('.welcome-brand p')?.textContent,
        foot: document.querySelector('#welcome-foot')?.textContent,
        selected: document.querySelector('#welcome-language')?.value,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        actionsOverflow: (() => { const el = document.querySelector('.welcome-actions'); return el ? el.scrollWidth - el.clientWidth : 0; })(),
        meta: window.InkI18n.getMeta(),
      }))()`);
      assert.strictEqual(info.lang, code, `html lang ${code}`);
      assert.strictEqual(info.title, expectedProduct(code), `title ${code}`);
      assert.strictEqual(info.brand, expectedBrand(code), `brand ${code}`);
      assert.strictEqual(info.seal, 'MOCOWORD', `seal glyph ${code}`);
      assert.strictEqual(info.selected, code, `welcome select value ${code}`);
      assert.strictEqual(info.heading, source(code, '——章节树、引号高亮、术语词典、批注便签与本地加密，皆在此间。'), `welcome heading ${code}`);
      assert.deepStrictEqual(
        info.primary,
        [source(code, '打开文件夹'), source(code, '新建文档'), source(code, '新建工作区'), source(code, '新建保险箱')],
        `welcome actions ${code}`
      );
      assert(info.subtitle && info.foot.includes(`v${pkg.version}`), `subtitle/footer ${code}`);
      assert(info.docOverflow <= 1 && info.actionsOverflow <= 1, `welcome no overflow ${code}: ${JSON.stringify(info)}`);
      if (['zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru', 'it', 'hi', 'sw'].includes(code)) {
        
        if (['zh-TW'].includes(code)) assert.notStrictEqual(info.heading, '——章节树、引号高亮、术语词典、批注便签与本地加密，皆在此间。');
        if (['en', 'fr', 'de', 'es', 'pt', 'ru', 'it'].includes(code)) {
          assert(!HAN.test(info.heading), `welcome heading no Han ${code}: ${info.heading}`);
          for (const label of info.primary) assert(!HAN.test(label), `welcome action no Han ${code}: ${label}`);
          assert(!HAN.test(info.foot), `welcome foot no Han ${code}: ${info.foot}`);
        }
      }
      if (code === 'en') await app.screenshot('i18n-02-welcome-en.png');
      if (code === 'ja') await app.screenshot('i18n-03-welcome-ja.png');
      if (code === 'de') await app.screenshot('i18n-04-welcome-de.png');
    }
    
    await app.waitFor(`bridge.boot().then((b) => b.settings.language === ${JSON.stringify(LOCALE_CODES[LOCALE_CODES.length - 1])})`, 6000, 'welcome language persisted');

    
    await app.setSelect('#welcome-language', 'en');
    await app.waitFor("document.documentElement.lang === 'en'", 6000, 'switch back to en');

    console.log('--- phase 3: workspace open + live switch via #set-language (no reload) ---');
    const created = await app.evaluate(`(async () => {
      const r = await bridge.createWorkspace({ mode: 'normal', parentPath: ${JSON.stringify(base)}, name: 'I18nWork' });
      if (r.error) return r;
      window.applyWorkspace(r);
      return { name: r.name, docs: Object.keys(r.docs || {}).length };
    })()`);
    assert(!created.error, `create workspace: ${JSON.stringify(created)}`);
    await app.waitFor("document.querySelector('#workspace-name')?.textContent === 'I18nWork'", 8000, 'workspace opened');
    await app.waitFor("document.querySelector('.cm-editor') !== null", 8000, 'editor mounted');
    await app.evaluate('window.__i18nNoReload = 4242; showInspector("appearance");');
    await app.waitFor(`!document.querySelector('#insp-appearance').hidden && document.querySelector('#set-language')?.options.length === ${LOCALE_CODES.length}`, 6000, 'appearance inspector');
    const before = await app.evaluate(`(() => ({
      save: document.querySelector('#status-save')?.textContent,
      editor: state.editor.getContent(),
      tabs: [...document.querySelectorAll('#inspector-tabs button')].map((b) => b.textContent.trim()),
      side: [...document.querySelectorAll('.side-tab')].map((b) => b.textContent.trim()),
    }))()`);
    assert.strictEqual(before.save, source('en', '已保存'));
    assert(before.editor.includes('# 扉页'), 'manuscript stays Chinese in editor');

    
    await app.setSelect('#set-language', 'ja');
    const jaKicker = source('ja', '外观与排版');
    await app.waitFor(
      `document.documentElement.lang === 'ja' && document.querySelector('#insp-appearance .panel-kicker')?.textContent === ${JSON.stringify(jaKicker)}`,
      8000,
      'live switch to ja'
    );
    const after = await app.evaluate(`(() => ({
      marker: window.__i18nNoReload,
      lang: document.documentElement.lang,
      title: document.title,
      brand: document.querySelector('.titlebar .brand')?.textContent?.trim(),
      seal: document.querySelector('.brand-mark')?.textContent,
      tabs: [...document.querySelectorAll('#inspector-tabs button')].map((b) => b.textContent.trim()),
      side: [...document.querySelectorAll('.side-tab')].map((b) => b.textContent.trim()),
      collectionTab: document.querySelector('.side-tab[data-side="chapters"]')?.textContent.trim(),
      trash: document.querySelector('#btn-open-trash')?.textContent.trim(),
      preview: document.querySelector('#btn-preview')?.textContent.trim(),
      save: document.querySelector('#status-save')?.textContent,
      editor: state.editor.getContent(),
      langValue: document.querySelector('#set-language')?.value,
      welcomeLangValue: document.querySelector('#welcome-language')?.value,
      themeLabels: [...document.querySelectorAll('#theme-grid .theme-card span:last-child')].map((el) => el.textContent.trim()),
      foot: document.querySelector('#welcome-foot')?.textContent,
    }))()`);
    assert.strictEqual(after.marker, 4242, 'no page reload on language switch');
    assert.strictEqual(after.lang, 'ja');
    assert.strictEqual(after.title, 'MoCoWord');
    assert.strictEqual(after.brand, 'MOCOWORD');
    assert.strictEqual(after.seal, 'MOCOWORD');
    assert.strictEqual(after.langValue, 'ja');
    assert.strictEqual(after.welcomeLangValue, 'ja');
    assert.deepStrictEqual(after.tabs, ['资料', '便签', '大纲', '外观', '打开方式', '安全'].map((k) => source('ja', k)), 'inspector tabs ja');
    assert.strictEqual(after.side[0], source('ja', '文件列表'));
    assert.strictEqual(after.collectionTab, source('ja', '卷集'));
    assert.strictEqual(after.trash, source('ja', '回收站'));
    assert.strictEqual(after.preview, source('ja', '预览'));
    assert.strictEqual(after.save, source('ja', '已保存'));
    assert.strictEqual(after.editor, before.editor, 'manuscript untouched by language switch');
    assert(after.foot.includes(`MoCoWord v${pkg.version}`) && !after.foot.includes('墨刻'), `footer brand localized ja: ${after.foot}`);
    // 语言切换后再 setDoc 重建编辑器状态，占位文案仍应保持新语言。
    const placeholderAfterSetDoc = await app.evaluate(`(() => {
      const content = state.editor.getContent();
      state.editor.setDoc('');
      const text = document.querySelector('.cm-placeholder')?.textContent || '';
      state.editor.setDoc(content);
      return text;
    })()`);
    assert.strictEqual(
      placeholderAfterSetDoc,
      source('ja', '从这里开始写。选中文字后可以右键存档术语，或从右侧资料库插入名字、词语和短句。'),
      'editor locale survives setDoc after language switch'
    );
    await app.screenshot('i18n-05-workspace-ja.png');

    
    await app.setViewport(1024, 700);
    await app.setSelect('#set-language', 'de');
    await app.waitFor("document.documentElement.lang === 'de'", 8000, 'live switch to de');
    const deInfo = await app.evaluate(`(() => ({
      marker: window.__i18nNoReload,
      brand: document.querySelector('.titlebar .brand')?.textContent?.trim(),
      collectionTab: document.querySelector('.side-tab[data-side="chapters"]')?.textContent.trim(),
      trash: document.querySelector('#btn-open-trash')?.textContent.trim(),
      inspectorTab: document.querySelector('#insp-appearance .panel-kicker')?.textContent,
      label: document.querySelector('#insp-appearance .setting-label')?.textContent,
      save: document.querySelector('#status-save')?.textContent,
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      titleOverflow: document.querySelector('.titlebar').scrollWidth - document.querySelector('.titlebar').clientWidth,
      sideOverflow: document.querySelector('.side-tabs').scrollWidth - document.querySelector('.side-tabs').clientWidth,
      editor: state.editor.getContent(),
    }))()`);
    assert.strictEqual(deInfo.marker, 4242);
    assert.strictEqual(deInfo.brand, 'MOCOWORD');
    assert.strictEqual(deInfo.collectionTab, source('de', '卷集'));
    assert.strictEqual(deInfo.trash, source('de', '回收站'));
    assert.strictEqual(deInfo.inspectorTab, source('de', '外观与排版'));
    assert.strictEqual(deInfo.label, source('de', '界面语言'));
    assert.strictEqual(deInfo.save, source('de', '已保存'));
    assert.strictEqual(deInfo.editor, before.editor);
    assert(deInfo.docOverflow <= 1, `1024 de page overflow: ${deInfo.docOverflow}`);
    assert(deInfo.titleOverflow <= 1, `1024 de titlebar overflow: ${deInfo.titleOverflow}`);
    assert(deInfo.sideOverflow <= 1, `1024 de side-tabs overflow: ${deInfo.sideOverflow}`);
    await app.screenshot('i18n-06-workspace-de-1024.png');

    
    await app.setSelect('#set-language', 'ru');
    await app.waitFor("document.documentElement.lang === 'ru'", 8000, 'live switch to ru');
    const ruOverflow = await app.evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    assert(ruOverflow <= 1, `1024 ru page overflow: ${ruOverflow}`);
    await app.screenshot('i18n-07-workspace-ru-1024.png');

    
    await app.setViewport(1440, 900);
    await app.setSelect('#set-language', 'en');
    await app.waitFor("document.documentElement.lang === 'en'", 8000, 'live switch to en');

    console.log('--- phase 4: English chrome/modals no Chinese leftovers ---');
    const chromeResidue = await app.evaluate(`(() => {
      const roots = ['.titlebar', '.sidebar-head', '.side-tabs', '.tree-toolbar', '.tree-subbar', '.docbar', '.statusbar', '.inspector-tabs', '#insp-appearance', '#insp-security', '#insp-library', '#insp-notes', '#insp-outline'];
      const out = [];
      for (const sel of roots) {
        const root = document.querySelector(sel);
        if (!root) continue;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const n = walker.currentNode;
          const p = n.parentElement;
          if (!p || !n.nodeValue.trim()) continue;
          if (p.closest('script,style,svg,option,input,textarea,.cm-editor,.preview-book')) continue;
          if (p.closest('.brand-mark,.breadcrumb,.doc-path')) continue;
          if (getComputedStyle(p).display === 'none' || getComputedStyle(p).visibility === 'hidden') continue;
          if (p.closest('[hidden]')) continue;
          if (/[\\u4e00-\\u9fff]/.test(n.nodeValue)) out.push(sel + ' :: ' + n.nodeValue.trim().replace(/\\s+/g, ' ').slice(0, 80));
        }
      }
      return [...new Set(out)];
    })()`);
    assert.deepStrictEqual(chromeResidue, [], `English workspace chrome has no Han leftovers: ${JSON.stringify(chromeResidue)}`);

    
    await app.evaluate('openAboutModal()');
    await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent === 'About MoCoWord'", 6000, 'about modal en');
    const aboutText = await app.evaluate("document.querySelector('#modal-root .modal-body')?.innerText || ''");
    assert(aboutText.includes('MoCoWord Thesaurus'), 'about mentions MoCoWord Thesaurus');
    const aboutWithoutSeal = aboutText
      .split('\n')
      .filter((line) => line.trim() !== '墨')
      .join('\n');
    assert(!HAN.test(aboutWithoutSeal), `about modal English has no Han: ${aboutWithoutSeal.slice(0, 160)}`);
    await app.screenshot('i18n-08-about-en.png');
    
    await app.evaluate("applyLanguage('ja')");
    await app.evaluate("(() => { for (const m of [...state.modalStack].reverse()) { try { m.close(); } catch (_) {} } })()");
    await app.evaluate('openAboutModal()');
    const aboutJa = source('ja', '关于墨Co');
    await app.waitFor(
      `document.documentElement.lang === 'ja' && document.querySelector('#modal-root .modal-title')?.textContent === ${JSON.stringify(aboutJa)}`,
      6000,
      'about modal opens localized in ja'
    );
    await app.evaluate("(() => { for (const m of [...state.modalStack].reverse()) { try { m.close(); } catch (_) {} } })()");
    await app.evaluate("applyLanguage('en')");
    await app.waitFor("document.documentElement.lang === 'en'", 5000, 'back to en');
    await sleep(300);

    
    await app.evaluate('openExportModal()');
    await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.length > 0", 6000, 'export modal');
    const exportLabels = await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      const texts = [];
      for (const sel of ['.modal-title', '.modal-sub', '.export-format', '.export-scope-btn', '.modal-foot button']) {
        modal?.querySelectorAll(sel).forEach((el) => texts.push(el.textContent.trim().replace(/\\s+/g, ' ')));
      }
      return texts.filter(Boolean);
    })()`);
    assert(exportLabels.length > 4, 'export labels collected');
    for (const label of exportLabels) {
      
      const uiPart = label.replace(/\s*·\s*第一卷.*$/, '');
      assert(!HAN.test(uiPart), `export modal label English: ${label}`);
    }
    await app.evaluate("(() => { for (const m of [...state.modalStack].reverse()) { try { m.close(); } catch (_) {} } })()");

    
    await app.evaluate('openTextToolsModal()');
    await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.length > 0", 6000, 'text tools modal');
    const toolLabels = await app.evaluate(`(() => {
      const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
      return [modal?.querySelector('.modal-title')?.textContent || '', ...[...(modal?.querySelectorAll('.tool-section-title, .tool-card-title, .modal-foot button') || [])].map((el) => el.textContent.trim())];
    })()`);
    for (const label of toolLabels.filter(Boolean)) assert(!HAN.test(label), `text tools label English: ${label}`);
    await app.evaluate("(() => { for (const m of [...state.modalStack].reverse()) { try { m.close(); } catch (_) {} } })()");

    await app.waitFor("bridge.boot().then((b) => b.settings.language === 'en')", 5000, 'en saved');
    assert.deepStrictEqual(app.errors, [], `renderer exceptions: ${app.errors.join(' | ')}`);

    console.log('--- phase 5: restart persistence (set de, close, relaunch same userData) ---');
    await app.setSelect('#set-language', 'de');
    await app.waitFor("document.documentElement.lang === 'de' && bridge.boot().then((b) => b.settings.language === 'de')", 8000, 'de saved');
    await closeApp(app);
    app = null;

    const port2 = port + 1;
    app2 = await launch(port2, userData);
    await app2.waitFor(`typeof window.applyWorkspace === 'function' && document.querySelector('#welcome-language')?.options.length === ${LOCALE_CODES.length}`, 15000, 'relaunch renderer ready');
    await app2.waitFor(`document.documentElement.lang === 'de' && document.querySelector('.welcome-subline')?.textContent === ${JSON.stringify(source('de', '——章节树、引号高亮、术语词典、批注便签与本地加密，皆在此间。'))}`, 8000, 'relaunch keeps de');
    const restartInfo = await app2.evaluate(`(() => ({
      lang: document.documentElement.lang,
      brand: document.querySelector('.titlebar .brand')?.textContent?.trim(),
      title: document.title,
      selected: document.querySelector('#welcome-language')?.value,
      primary: document.querySelector('#welcome-open strong')?.textContent,
      sideLang: null,
    }))()`);
    assert.strictEqual(restartInfo.lang, 'de');
    assert.strictEqual(restartInfo.brand, 'MOCOWORD');
    assert.strictEqual(restartInfo.title, 'MoCoWord');
    assert.strictEqual(restartInfo.selected, 'de');
    assert.strictEqual(restartInfo.primary, source('de', '打开文件夹'));
    await app2.screenshot('i18n-09-welcome-de-restart.png');
    assert.deepStrictEqual(app2.errors, [], `relaunch exceptions: ${app2.errors.join(' | ')}`);
    await closeApp(app2);
    app2 = null;

    console.log('I18N UI TESTS PASSED');
  } finally {
    if (app) await closeApp(app);
    if (app2) await closeApp(app2);
    await sleep(400);
    await removeDirWithRetry(base);
    
    const check = await new Promise((resolve) => {
      execFile(
        'powershell',
        ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='electron.exe' OR Name='MoCoWord.exe'\" | Select-Object ProcessId,Name | ConvertTo-Json -Compress"],
        (err, stdout) => resolve(stdout || '')
      );
    });
    console.log('residual electron:', check.trim() || 'none');
  }
}

main().catch((err) => {
  console.error('I18N UI TEST FAILED', err);
  process.exit(1);
});
