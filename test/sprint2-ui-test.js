'use strict';


const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');
const { validateEpub, readZip } = require('../main/ebook');

const PROJECT_ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir(name) {
  return path.join(
    os.tmpdir(),
    `inkwell-ui-sprint2-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
  );
}

function crc32(buffer) {
  let c = ~0;
  for (const byte of buffer) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngBuffer(width = 240, height = 140, rgb = [120, 90, 60]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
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
    if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') {
      logs.push(data.params.entry.text);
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
    await sleep(240);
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
    await sleep(140);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOTS, name);
    await fsp.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${file}`);
    return file;
  };
  return { child, ws, send, evaluate, waitFor, click, clickText, fill, screenshot, errors, logs, output: () => output };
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
  await sleep(450);
}

async function modalTitle(app) {
  return app.evaluate(
    "([...document.querySelectorAll('#modal-root .modal-backdrop')].pop()?.querySelector('.modal-title')?.textContent) || ''"
  );
}

async function prepareWorkspace(base) {
  const ws = await createProject({ mode: 'normal', parentPath: base, name: 'Sprint2 UI' });
  const second = (await ws.createVolume({ name: '第二卷' })).volume;
  const chapters = [];
  for (let i = 1; i <= 6; i += 1) {
    const created = await ws.createDoc({
      parent: i <= 3 ? '正文/第一卷' : '正文/第二卷',
      name: `第${i}章.md`,
      type: 'chapter',
      content: `# 第${i}章\n\n第${i}章正文。\n`,
    });
    chapters.push(created.doc);
  }
  const imgPath = path.join(base, '插入图片.png');
  const coverPath = path.join(base, '封面.png');
  fs.writeFileSync(imgPath, pngBuffer(240, 140, [70, 110, 90]));
  fs.writeFileSync(coverPath, pngBuffer(300, 420, [30, 40, 60]));
  const imported = await ws.importImageBuffer({
    docId: chapters[0].id,
    name: '正文插图.png',
    data: fs.readFileSync(imgPath),
  });
  await ws.writeDoc({
    docId: chapters[0].id,
    content: `# 第1章\n\n![正文图](/${imported.asset.path} "插图")\n<!-- ink:img {"width":80,"align":"center"} -->\n\n第一章正文。\n`,
  });
  const backupDir = path.join(base, 'backups');
  const backup = await ws.backupTo(backupDir, { keepGenerations: 3 });
  return { ws, chapters, second, imgPath, coverPath, imported, backup, backupDir };
}

async function prepareVault(base, pngPath) {
  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: 'Sprint2 保险箱', password });
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const imported = await ws.importImageBuffer({
    docId: chapter.id,
    name: '秘密插图.png',
    data: fs.readFileSync(pngPath),
  });
  await ws.writeDoc({
    docId: chapter.id,
    content: `# 秘密第一章\n\n![秘密图](/${imported.asset.path})\n\n保险箱内容。\n`,
  });
  return { ws, chapter, imported, password, root: ws.root };
}

async function phaseNormal(app, data, base) {
  console.log('--- phase normal: images / export / backup / conflict ---');
  await app.waitFor("typeof window.applyWorkspace === 'function'", 12000, 'renderer');
  await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.ws.root)});
    if (result.error) throw new Error(result.message);
    window.applyWorkspace(result);
    return result.name;
  })()`);
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('Sprint2 UI')", 8000);
  await app.evaluate(`window.openDoc(${JSON.stringify(data.chapters[0].id)})`);
  await app.waitFor("document.querySelectorAll('.cm-image-block img').length >= 1", 8000, 'image widget');
  await app.waitFor("document.querySelector('.cm-image-block img')?.naturalWidth > 0", 8000, 'image loaded');
  await app.screenshot('sprint2-01-image-editor.png');

  
  await app.click('.cm-image-block img');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('图片信息')", 5000);
  const inputs = await app.evaluate("document.querySelectorAll('#modal-root .modal-backdrop:last-child input[type=text]').length");
  assert(inputs >= 2, 'image editor inputs');
  await app.evaluate(`(() => {
    const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
    const fields = modal.querySelectorAll('input[type=text]');
    fields[0].value = '修改后的图注';
    fields[0].dispatchEvent(new Event('input', { bubbles: true }));
    const select = modal.querySelectorAll('select')[0];
    select.value = '80';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await domClickLastModalButton(app, '保存');
  await app.waitFor("state.editor.getContent().includes('修改后的图注')", 5000);
  assert(await app.evaluate("state.editor.getContent().includes('\"width\":80')"));
  await app.screenshot('sprint2-02-image-meta.png');

  
  await app.click('#btn-preview');
  await app.waitFor("document.querySelector('.preview-book img')?.naturalWidth > 0", 8000, 'preview image');
  await app.screenshot('sprint2-03-preview.png');
  await domClickLastModalButton(app, '关闭');

  
  await app.evaluate(`(async () => { await window.openDoc(${JSON.stringify(data.chapters[1].id)}); await window.openDoc(${JSON.stringify(data.chapters[0].id)}); })()`);
  await app.waitFor("document.querySelector('.cm-image-block img')?.naturalWidth > 0", 8000, 'image after tab switch');

  
  const moved = await app.evaluate(`(async () => {
    const result = await window.ink.moveChapter({ docId: ${JSON.stringify(data.chapters[0].id)}, targetVolumeId: ${JSON.stringify(data.second.id)}, targetIndex: 0 });
    if (result.error) return result;
    window.syncWorkspaceData(result);
    await window.openDoc(${JSON.stringify(data.chapters[0].id)});
    return { path: result.doc?.path, name: result.name };
  })()`);
  assert(!moved.error, moved.message);
  await app.waitFor("document.querySelector('.cm-image-block img')?.naturalWidth > 0", 8000, 'image after move');
  await app.screenshot('sprint2-04-moved-image.png');

  
  const reopened = await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.ws.root)});
    if (result.error) return result;
    window.applyWorkspace(result);
    await window.openDoc(${JSON.stringify(data.chapters[0].id)});
    return { name: result.name };
  })()`);
  assert(!reopened.error, reopened.message);
  await app.waitFor("document.querySelector('.cm-image-block img')?.naturalWidth > 0", 8000, 'image after reopen');
  await app.screenshot('sprint2-04b-reopen-image.png');

  
  const pasteBase64 = fs.readFileSync(data.imgPath).toString('base64');
  const pasted = await app.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(pasteBase64)}), (c) => c.charCodeAt(0));
    const file = new File([bytes], '粘贴图.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const target = document.querySelector('.cm-content');
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    return true;
  })()`);
  assert(pasted);
  await app.waitFor("state.workspace.assets && state.workspace.assets.length >= 2", 8000, 'pasted image imported');
  await app.screenshot('sprint2-04c-pasted-image.png');

  
  const menuText = await app.evaluate(`(() => {
    const row = document.querySelector('#file-tree .tree-node[data-path="正文/第二卷"] > .tree-row') ||
      document.querySelector('#file-tree .tree-row[data-doctype="chapter"]');
    if (!row) return '';
    const rect = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 30, clientY: rect.top + 10 }));
    return document.querySelector('#context-menu')?.innerText || '';
  })()`);
  assert(menuText.includes('导出电子书'), 'tree context export entry');
  await app.screenshot('sprint2-05-tree-export-menu.png');
  await app.evaluate('window.hideContextMenu()');

  
  await app.click('#btn-export');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('导出文档集')", 5000);
  await app.clickText('.export-scope-btn', '整本书');
  await app.evaluate(`(() => {
    const boxes = [...document.querySelectorAll('#modal-root .export-chapter-item input[type=checkbox]')];
    if (boxes.length >= 2) { boxes[0].click(); boxes[1].click(); }
    return boxes.length;
  })()`);
  await app.waitFor("document.querySelector('#modal-root .modal-body')?.innerText.includes('将导出 5 篇')", 8000, '5 chapters selected');
  await app.waitFor("document.querySelector('.export-format[data-format=md]')?.dataset.disabled === '1'", 8000, 'md disabled');
  const disabled = await app.evaluate("[...document.querySelectorAll('.export-format.disabled')].map((el) => el.dataset.format)");
  assert(disabled.includes('md') && disabled.includes('txt'), 'TXT/MD disabled');
  await app.screenshot('sprint2-05-export-disabled.png');
  const summary = await app.evaluate("document.querySelector('#modal-root .modal-body')?.innerText || ''");
  assert(summary.includes('图片'), 'preflight image count');
  await domClickLastModalButton(app, '取消');

  
  const out = path.join(base, 'out');
  const ids = data.chapters.map((doc) => doc.id);
  const result = await app.evaluate(`(async () => {
    const payload = {
      scope: 'selected',
      docIds: ${JSON.stringify(ids)},
      title: 'Sprint2 导出',
      author: 'MoCoWord测试',
      language: 'zh-CN',
      outputPath: '',
      coverPath: ${JSON.stringify(data.coverPath)},
      toc: true
    };
    const out = {};
    for (const format of ['html', 'docx', 'pdf', 'epub']) {
      const r = await window.ink.exportRun({ ...payload, format, outputPath: ${JSON.stringify(out)} + '/' + 'book.' + (format === 'docx' ? 'docx' : format) });
      if (r.error) throw new Error(format + ': ' + r.message);
      out[format] = r;
    }
    return out;
  })()`);
  assert(result.html?.bytes > 1000, 'html export');
  assert(result.docx?.bytes > 1000, 'docx export');
  assert(result.pdf?.bytes > 1000, 'pdf export');
  assert(result.epub?.bytes > 1000, 'epub export');
  const htmlText = await fsp.readFile(path.join(out, 'book.html'), 'utf8');
  assert(htmlText.includes('data:image/png;base64'), 'HTML embeds image');
  const docxBytes = await fsp.readFile(path.join(out, 'book.docx'));
  assert.strictEqual(docxBytes.subarray(0, 2).toString(), 'PK');
  const pdfBytes = await fsp.readFile(path.join(out, 'book.pdf'));
  assert(pdfBytes.includes(Buffer.from('/Subtype /Image')), 'PDF embeds image object');
  assert(pdfBytes.includes(Buffer.from('/Type /Page')), 'PDF has pages');
  const pdfText = pdfBytes.toString('latin1');
  const pageCount = Number((pdfText.match(/\/Count\s+(\d+)/) || [])[1] || 0);
  assert(pageCount >= 2, `PDF page count ${pageCount}`);
  const epubBytes = await fsp.readFile(path.join(out, 'book.epub'));
  assert(validateEpub(epubBytes).ok, 'EPUB valid');
  const epubZip = readZip(epubBytes);
  assert(epubZip.entries.some((entry) => entry.name === 'OEBPS/cover.png'), 'EPUB user cover embedded');
  const epubOpf = epubZip.entries.find((entry) => entry.name === 'OEBPS/content.opf').data.toString('utf8');
  assert(epubOpf.includes('<dc:language>zh-CN</dc:language>'));
  console.log('exports', Object.fromEntries(Object.entries(result).map(([k, v]) => [k, v.bytes])));

  
  const backup = await app.evaluate(`(async () => window.ink.backupTo({ parentDir: ${JSON.stringify(data.backupDir)}, keepGenerations: 3 }))()`);
  assert(!backup.error, backup.message);
  await app.evaluate("window.showInspector('security')");
  await app.waitFor("document.querySelector('#asset-stats')?.innerText.includes('2 张图片')", 8000, 'asset stats');
  await app.screenshot('sprint2-05b-asset-stats.png');
  await app.evaluate("document.querySelector('#btn-backup-panel').click()");
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('备份与恢复')", 8000, 'backup panel');
  await app.waitFor("document.querySelectorAll('#modal-root .backup-item').length >= 1", 8000, 'backup item');
  await app.screenshot('sprint2-06-backup-panel.png');
  await app.clickText('#modal-root .backup-item .backup-actions button', '校验');
  await app.waitFor("document.querySelector('#modal-root .modal-body')?.innerText.includes('校验通过')", 12000, 'backup verified');
  await app.screenshot('sprint2-07-backup-verified.png');
  await app.clickText('#modal-root .backup-item .backup-actions button', '覆盖当前工作区…');
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '覆盖当前工作区？'", 5000, 'overwrite confirm');
  await app.screenshot('sprint2-07b-overwrite-confirm.png');
  await domClickLastModalButton(app, '取消');
  await domClickLastModalButton(app, '关闭');

  
  await app.waitFor("window.activeTab() && window.activeTab().dirty === false", 5000);
  const diskRel = await app.evaluate(`state.docs[${JSON.stringify(data.chapters[0].id)}].path`);
  const diskPath = path.join(data.ws.root, diskRel);
  fs.writeFileSync(diskPath, '# 第1章\n\n外部版本一。\n');
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '外部文件已更新'", 3500, 'external clean modal');
  await app.screenshot('sprint2-08-external-clean.png');
  await domClickLastModalButton(app, '载入外部版本');
  await app.waitFor("state.editor.getContent().includes('外部版本一')", 5000);
  assert((await fsp.readFile(diskPath, 'utf8')).includes('外部版本一'));

  
  await app.evaluate("state.editor.applyChange({ from: 0, to: 0, text: '本地新增。\\n' })");
  await app.waitFor("window.activeTab().dirty === true", 4000);
  fs.writeFileSync(diskPath, '# 第1章\n\n外部版本二。\n');
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '外部文件已更新'", 3500, 'external dirty modal');
  await app.screenshot('sprint2-09-external-dirty.png');
  await domClickLastModalButton(app, '保留我的');
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '用当前内容覆盖外部版本？'", 4000);
  await domClickLastModalButton(app, '覆盖保存');
  await app.waitFor("state.editor.getContent().includes('本地新增')", 5000);
  assert((await fsp.readFile(diskPath, 'utf8')).includes('本地新增'), 'keep mine written to disk');

  
  await app.evaluate("state.editor.applyChange({ from: 0, to: 0, text: '副本内容。\\n' })");
  await app.waitFor("window.activeTab().dirty === true", 4000);
  fs.writeFileSync(diskPath, '# 第1章\n\n外部版本三。\n');
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '外部文件已更新'", 3500, 'external copy modal');
  await domClickLastModalButton(app, '另存副本');
  await app.waitFor("Object.values(state.docs).some((doc) => (doc.path || '').includes('冲突副本'))", 6000, 'copy doc created');
  await app.screenshot('sprint2-10-external-copy.png');
  assert((await fsp.readFile(diskPath, 'utf8')).includes('外部版本三'), 'original loaded external');

  
  fs.unlinkSync(diskPath);
  await app.waitFor("([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '') === '外部文件已删除'", 3500, 'external deleted modal');
  await app.screenshot('sprint2-11-external-deleted.png');
  await domClickLastModalButton(app, '保留我的');
  await sleep(800);
  assert(fs.existsSync(diskPath), 'keep mine recreates deleted file');

  const renamedRel = diskRel.replace(/\.md$/i, '-改名移动.md');
  const renamedDiskPath = diskPath.replace(/\.md$/i, '-改名移动.md');
  fs.renameSync(diskPath, renamedDiskPath);
  await app.waitFor(
    `state.docs[${JSON.stringify(data.chapters[0].id)}]?.path === ${JSON.stringify(renamedRel)} && window.activeTab()?.meta?.path === ${JSON.stringify(renamedRel)}`,
    8000,
    'external rename keeps docId and updates path'
  );
  await sleep(350);
  const renameConflict = await app.evaluate(`([...document.querySelectorAll('#modal-root .modal-title')].pop()?.textContent || '')`);
  assert(!renameConflict.includes('外部文件'), `external rename should not raise delete/edit conflict: ${renameConflict}`);
  assert(fs.existsSync(renamedDiskPath), 'renamed file stays on disk');

  
  const backupPath = backup.path;
  const before = await hashTree(backupPath);
  const readOnlyState = await app.evaluate(`(async () => window.ink.restoreBackupReadOnly({ path: ${JSON.stringify(backupPath)} }))()`);
  assert(readOnlyState && !readOnlyState.error, readOnlyState?.message);
  await app.evaluate(`(state => window.applyWorkspace(state))(${JSON.stringify(readOnlyState)})`);
  await app.waitFor("state.readOnly === true && document.querySelector('#readonly-banner:not([hidden])')", 5000, 'readonly banner');
  assert.strictEqual(await app.evaluate("document.querySelector('.cm-content')?.getAttribute('contenteditable')"), 'false');
  const blocked = await app.evaluate(`(async () => window.ink.writeDoc({ docId: ${JSON.stringify(data.chapters[0].id)}, content: '# 只读' }))()`);
  assert.strictEqual(blocked.error, 'read-only');
  await app.screenshot('sprint2-12-readonly-backup.png');
  assert.strictEqual(before, await hashTree(backupPath), 'readonly backup unchanged');

  
  const restored = await app.evaluate(`(async () => window.ink.restoreBackupNew({ backupPath: ${JSON.stringify(backupPath)}, targetParent: ${JSON.stringify(path.join(base, 'restore'))}, name: '恢复 UI 工作区' }))()`);
  assert(!restored.error, restored.message);
  assert(fs.existsSync(path.join(restored.path, '.inkwell', 'project.json')));
  return { out, backupPath };
}

async function phaseVault(app, data, base) {
  console.log('--- phase vault: unlock / image / preview / lock ---');
  const opened = await app.evaluate(`(async () => {
    const result = await window.ink.openWorkspacePath(${JSON.stringify(data.root)});
    if (result.error) return result;
    await window.handleWorkspaceResult(result);
    return { ...result, handled: true };
  })()`);
  assert(opened.locked, 'vault locked');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('解锁保险箱')", 5000);
  await app.evaluate(`(() => {
    const modal = [...document.querySelectorAll('#modal-root .modal-backdrop')].pop();
    const input = modal.querySelector('input[type=password]');
    input.value = ${JSON.stringify(data.password)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await domClickLastModalButton(app, '解锁');
  await app.waitFor("document.querySelector('#workspace-name').textContent.includes('Sprint2 保险箱')", 8000);
  await app.waitFor("document.querySelector('.cm-image-block img')?.naturalWidth > 0", 10000, 'vault image');
  await app.screenshot('sprint2-13-vault-image.png');
  const previewReachable = await app.evaluate(`(() => {
    const btn = document.querySelector('#btn-preview');
    const rect = btn.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return Boolean(top && (top === btn || btn.contains(top)));
  })()`);
  assert.strictEqual(previewReachable, true, 'preview button stays clickable when inspector is open');
  await app.click('#btn-preview');
  await app.waitFor("document.querySelector('.preview-book img')?.naturalWidth > 0", 10000, 'vault preview image');
  await app.screenshot('sprint2-14-vault-preview.png');
  await domClickLastModalButton(app, '关闭');

  
  await app.click('#btn-export');
  await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('导出文档集')", 5000);
  await app.waitFor("document.querySelector('#modal-root .modal-body')?.innerText.includes('保险箱导出会在工作区外生成明文')", 8000, 'vault plaintext warning');
  await app.screenshot('sprint2-14b-vault-export-warning.png');
  await domClickLastModalButton(app, '取消');

  
  const files = await walkFiles(data.root);
  for (const file of files) {
    const bytes = await fsp.readFile(file);
    assert(!bytes.includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `vault PNG magic leaked: ${file}`);
    assert(!bytes.includes(Buffer.from('秘密插图')), `vault asset name leaked: ${file}`);
    assert(!bytes.includes(Buffer.from('秘密图')), `vault image caption leaked: ${file}`);
  }
  await app.evaluate("window.lockVaultNow('manual')");
  await app.waitFor("document.querySelector('#vault-lock-screen:not([hidden])')", 6000, 'vault locked screen');
  await app.screenshot('sprint2-15-vault-locked.png');
  console.log('vault files', files.length, 'all ciphertext');
}

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(full);
    }
  }
  await walk(root);
  return out;
}

async function hashTree(root) {
  const lines = [];
  for (const file of await walkFiles(root)) {
    const data = await fsp.readFile(file);
    lines.push(`${path.relative(root, file)}:${crypto.createHash('sha256').update(data).digest('hex')}`);
  }
  return lines.sort().join('\n');
}

(async () => {
  const base = tmpDir('main');
  const userData = path.join(base, 'userData');
  await fsp.mkdir(userData, { recursive: true });
  const data = await prepareWorkspace(base);
  const vaultBase = path.join(base, 'vault');
  await fsp.mkdir(vaultBase, { recursive: true });
  const vault = await prepareVault(vaultBase, data.imgPath);
  const port = 9342;
  const app = await launch(port, userData);
  try {
    const normal = await phaseNormal(app, data, base);
    await phaseVault(app, vault, base);
    console.log('screenshots and exports', normal.out);
    if (app.errors.length) {
      throw new Error(`renderer exceptions: ${app.errors.slice(0, 5).join(' | ')}`);
    }
    const badLogs = app.logs.filter(
      (line) => !/Fetch API cannot load inkasset|connect-src|net::ERR/i.test(line)
    );
    if (badLogs.length) console.log('console errors (non-fatal):', badLogs.slice(0, 10));
    console.log('SPRINT 2 UI TESTS PASSED');
  } finally {
    await closeApp(app);
    await removeDirWithRetry(base);
  }
})().catch((err) => {
  console.error('SPRINT 2 UI TESTS FAILED', err);
  process.exit(1);
});
