'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFile } = require('child_process');
const electronPath = require('electron');
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HAN = /[\u3400-\u9fff]/;

function tmpDir() {
  return path.join(os.tmpdir(), `como-sk-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}
async function findPage(port) {
  for (let i = 0; i < 160; i += 1) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {}
    await sleep(200);
  }
  throw new Error('no debug page');
}
async function launch(port, userData) {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'], {
    cwd: ROOT,
    stdio: 'ignore',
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
    } else if (data.method === 'Runtime.exceptionThrown') {
      errors.push(data.params.exceptionDetails.text + ' ' + (data.params.exceptionDetails.exception?.description || ''));
    }
  };
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('EVAL ' + r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  };
  const waitFor = async (expr, timeout = 10000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await evaluate(expr)) return true;
      } catch (_) {}
      await sleep(100);
    }
    throw new Error('timeout: ' + expr);
  };
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fsp.writeFile(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
  };
  return { child, ws, evaluate, waitFor, screenshot, errors };
}
async function closeApp(app) {
  try { await app.evaluate('window.close()'); } catch (_) {}
  const started = Date.now();
  while (Date.now() - started < 4000) {
    if (app.child.exitCode !== null) break;
    await sleep(150);
  }
  if (app.child.exitCode === null) {
    await new Promise((r) => execFile('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], () => r()));
  }
  try { app.ws.close(); } catch (_) {}
}

async function main() {
  const base = tmpDir();
  const userData = path.join(base, 'ud');
  const vaultParent = path.join(base, 'vaults');
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(vaultParent, { recursive: true });
  const port = 9780 + Math.floor(Math.random() * 80);
  const app = await launch(port, userData);
  try {
    await app.waitFor("typeof openSecureKeyboard === 'function' && typeof openCreateWorkspaceModal === 'function'", 15000);
    await app.evaluate(`window.openCreateWorkspaceModal('vault', ${JSON.stringify(vaultParent)})`);
    await app.waitFor("document.querySelector('#modal-root .modal-title')?.textContent.includes('新建文档集')", 6000);
    await app.evaluate(`(() => { const m = document.querySelector('#modal-root .modal-backdrop'); m.querySelector('input[type=text]').value = 'SoftKeyVault'; })()`);
    
    await app.evaluate("document.querySelectorAll('#modal-root .sk-open-btn')[0].click()");
    await app.waitFor("document.querySelector('.secure-keyboard') && document.querySelectorAll('.sk-pad').length === 2", 5000);
    const layoutInfo = await app.evaluate(`(() => {
      const kb = document.querySelector('.secure-keyboard');
      return {
        letters: [...kb.querySelectorAll('.sk-pad-letters .sk-key')].map((b) => b.dataset.skChar),
        digits: [...kb.querySelectorAll('.sk-pad-digits .sk-key')].map((b) => b.dataset.skChar),
        pads: [...kb.querySelectorAll('.sk-pad h4')].map((h) => h.textContent),
        targetReadonly: document.querySelectorAll('#modal-root input[type=password]')[0].readOnly,
        hint: kb.innerText,
      };
    })()`);
    assert.strictEqual(layoutInfo.pads[0], '字母');
    assert.strictEqual(layoutInfo.pads[1], '数字与符号');
    assert.strictEqual(layoutInfo.letters.length, 26);
    assert(layoutInfo.letters.includes('a') && layoutInfo.letters.includes('z'));
    for (const d of '0123456789') assert(layoutInfo.digits.includes(d));
    assert(layoutInfo.digits.includes('!') && layoutInfo.digits.includes('?'));
    assert.strictEqual(layoutInfo.targetReadonly, true, 'password input readonly while soft keyboard open');
    await app.screenshot('soft-keyboard-01-create.png');

    
    const clickKey = async (ch) => {
      const ok = await app.evaluate(`(() => {
        const kb = document.querySelector('.secure-keyboard');
        const btn = [...kb.querySelectorAll('.sk-key')].find((b) => b.dataset.skChar === ${JSON.stringify(ch)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert(ok, 'key ' + ch);
      await sleep(30);
    };
    await clickKey('a'); await clickKey('b'); await clickKey('c');
    await clickKey('1'); await clickKey('2'); await clickKey('3');
    await clickKey('4');
    let value = await app.evaluate("document.querySelectorAll('#modal-root input[type=password]')[0].value");
    assert.strictEqual(value, 'abc1234');
    
    const hiddenNow = await app.evaluate("document.querySelector('.secure-keyboard').classList.contains('sk-labels-hidden')");
    assert.strictEqual(hiddenNow, true, 'labels hid after click');
    await sleep(360);
    const restored = await app.evaluate("!document.querySelector('.secure-keyboard').classList.contains('sk-labels-hidden')");
    assert.strictEqual(restored, true, 'labels restored');
    
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='大写').click()");
    await clickKey('d');
    value = await app.evaluate("document.querySelectorAll('#modal-root input[type=password]')[0].value");
    assert.strictEqual(value, 'abc1234D');
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='退格').click()");
    value = await app.evaluate("document.querySelectorAll('#modal-root input[type=password]')[0].value");
    assert.strictEqual(value, 'abc1234');
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='清空').click()");
    value = await app.evaluate("document.querySelectorAll('#modal-root input[type=password]')[0].value");
    assert.strictEqual(value, '');
    
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='完成').click()");
    await app.waitFor("!document.querySelector('.secure-keyboard')", 4000);
    assert.strictEqual(await app.evaluate("document.querySelectorAll('#modal-root input[type=password]')[0].readOnly"), false);
    await app.evaluate("document.querySelectorAll('#modal-root .sk-open-btn')[0].click()");
    await app.waitFor("document.querySelector('.secure-keyboard')", 4000);
    const letters2 = await app.evaluate("[...document.querySelectorAll('.sk-pad-letters .sk-key')].map(b=>b.dataset.skChar)");
    assert.notDeepStrictEqual(letters2, layoutInfo.letters, 'layout randomized per open');
    
    for (const ch of 'abcd1234') await clickKey(ch);
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='完成').click()");
    await app.evaluate("(() => { const m = document.querySelector('#modal-root .modal-backdrop'); m.querySelector('input[type=text]').value = 'SoftKeyVault'; })()");
    
    await app.evaluate("document.querySelectorAll('#modal-root .sk-open-btn')[1].click()");
    await app.waitFor("document.querySelector('.secure-keyboard')", 4000);
    for (const ch of 'abcd1234') await clickKey(ch);
    const englishCheck = await app.evaluate(`(async () => {
      applyLanguage('en');
      await new Promise(r => setTimeout(r, 200));
      const kb = document.querySelector('.secure-keyboard');
      return { text: kb.innerText, hasHan: /[\\u3400-\\u9fff]/.test(kb.innerText) };
    })()`);
    assert.strictEqual(englishCheck.hasHan, false, 'English soft keyboard has no Han: ' + englishCheck.text.slice(0, 120));
    await app.screenshot('soft-keyboard-02-english.png');
    await app.evaluate("applyLanguage('zh-CN'); [...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='完成').click();");
    
    await app.evaluate("[...document.querySelectorAll('#modal-root .modal-foot button')].find(b=>b.textContent.trim()==='创建文档集').click()");
    await app.waitFor("document.querySelector('#workspace-name')?.textContent.includes('SoftKeyVault')", 15000);
    
    await app.evaluate("window.lockVaultNow('manual')");
    await app.waitFor("document.querySelector('#vault-lock-screen:not([hidden])')", 5000);
    await app.evaluate("document.querySelector('#btn-unlock').click()");
    await app.waitFor("document.querySelector('#modal-root .sk-open-btn')", 5000);
    await app.evaluate("document.querySelector('#modal-root .sk-open-btn').click()");
    await app.waitFor("document.querySelector('.secure-keyboard')", 4000);
    for (const ch of 'abcd1234') await clickKey(ch);
    await app.evaluate("[...document.querySelectorAll('.sk-ctrl')].find(b=>b.textContent==='完成').click()");
    await app.evaluate("[...document.querySelectorAll('#modal-root .modal-foot button')].find(b=>b.textContent.trim()==='解锁').click()");
    await app.waitFor("document.querySelector('#vault-lock-screen').hidden && document.querySelector('#workspace-name')?.textContent.includes('SoftKeyVault')", 12000);
    if (app.errors.length) throw new Error('renderer errors: ' + app.errors.slice(0, 3).join(' | '));
    console.log('SOFT KEYBOARD UI TEST PASSED');
  } finally {
    await closeApp(app);
    for (let i = 0; i < 8; i += 1) {
      try { await fsp.rm(base, { recursive: true, force: true }); break; } catch (_) { await sleep(200); }
    }
  }
}
main().catch((err) => { console.error('SOFT KEYBOARD UI TEST FAILED', err); process.exit(1); });
