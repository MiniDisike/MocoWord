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

const NAME = 'Recovery Vault 01';
const PASSWORD = 'correct horse battery';
const QUESTIONS = [
  'What was my first pet name?',
  'What city was I born in?',
  'What is my favorite color?',
];
const ANSWERS = ['alpha beta', 'gamma', 'delta'];

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-ui-recovery-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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
  throw new Error('Electron debug page did not appear in time');
}

async function launch(port, userData) {
  const child = spawn(
    electronPath,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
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
      errors.push(
        `${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`
      );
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
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`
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
  const screenshot = async (name) => {
    await fsp.mkdir(SHOTS, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOTS, name);
    await fsp.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`screenshot: ${file}`);
    return file;
  };
  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(260);
  };
  return {
    child,
    ws,
    send,
    evaluate,
    waitFor,
    screenshot,
    setViewport,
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

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  await walk(root);
  return out;
}

const MODAL_PREFIX = `(() => {
  const modals = [...document.querySelectorAll('#modal-root .modal-backdrop')];
  const modal = modals[modals.length - 1];
  if (!modal) return null;
  `;

async function modalEval(app, body) {
  return app.evaluate(`${MODAL_PREFIX} ${body} })()`);
}

async function waitModal(app, titlePart, timeoutMs = 8000) {
  await app.waitFor(
    `(() => { const modals=[...document.querySelectorAll('#modal-root .modal-backdrop')]; const m=modals[modals.length-1]; return m && (m.querySelector('.modal-title')?.textContent||'').includes(${JSON.stringify(titlePart)}); })()`,
    timeoutMs,
    `modal title ${titlePart}`
  );
}

async function waitNoModal(app, timeoutMs = 8000) {
  await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", timeoutMs, 'no modal');
}

async function clickModalButton(app, text) {
  const ok = await modalEval(
    app,
    `const btn = [...modal.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === ${JSON.stringify(text)} && !el.hidden);
     if (!btn) return false;
     if (btn.disabled) return false;
     btn.click();
     return true;`
  );
  assert(ok, `找不到可点击的弹窗按钮：${text}`);
}

async function clickModalSelector(app, selector, index = 0) {
  const ok = await modalEval(
    app,
    `const els = [...modal.querySelectorAll(${JSON.stringify(selector)})];
     const el = els[${index}];
     if (!el) return false;
     el.click();
     return true;`
  );
  assert(ok, `找不到弹窗元素：${selector}[${index}]`);
}

async function setModalField(app, selector, value, index = 0) {
  const ok = await modalEval(
    app,
    `const els = [...modal.querySelectorAll(${JSON.stringify(selector)})];
     const el = els[${index}];
     if (!el) return false;
     el.focus();
     el.value = ${JSON.stringify(value)};
     el.dispatchEvent(new Event('input', { bubbles: true }));
     el.dispatchEvent(new Event('change', { bubbles: true }));
     return true;`
  );
  assert(ok, `找不到弹窗输入框：${selector}[${index}]`);
}

async function fillAnswers(app, values) {
  for (let i = 0; i < 3; i += 1) {
    await setModalField(app, '[data-recovery-answer]', values[i], i);
  }
}

async function lockNow(app) {
  await app.evaluate("window.lockVaultNow('manual')");
  await app.waitFor("document.querySelector('#vault-lock-screen:not([hidden])')", 6000, 'vault lock screen');
}

async function openUnlock(app, titlePart = '解锁保险箱') {
  await app.evaluate("document.querySelector('#btn-unlock').click()");
  await waitModal(app, titlePart);
}

async function main() {
  const base = tmpDir('main');
  const userData = path.join(base, 'ud');
  const vaultParent = path.join(base, 'vaults');
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(vaultParent, { recursive: true });
  const port = 9470 + Math.floor(Math.random() * 80);
  const app = await launch(port, userData);
  let vaultRoot = '';
  try {
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof window.lockVaultNow === 'function' && typeof applyLanguage === 'function' && document.querySelector('#welcome-vault')",
      15000,
      'renderer ready'
    );
    await app.setViewport(1440, 920);

    
    
    console.log('--- phase 1: create vault with recovery via UI ---');
    await app.evaluate(`window.openCreateWorkspaceModal('vault', ${JSON.stringify(vaultParent)})`);
    await waitModal(app, '新建文档集');
    await setModalField(app, '.modal-body input[type="text"]', NAME, 0);
    await setModalField(app, '.modal-body input[type="password"]', PASSWORD, 0);
    await setModalField(app, '.modal-body input[type="password"]', PASSWORD, 1);
    
    const hiddenBefore = await modalEval(app, "return modal.querySelector('.recovery-fields').hidden === true;");
    assert(hiddenBefore, 'recovery fields hidden by default');
    await clickModalSelector(app, '[data-recovery-enable]');
    const shownAfter = await modalEval(app, "return modal.querySelector('.recovery-fields').hidden === false;");
    assert(shownAfter, 'recovery fields shown after enabling');
    
    await clickModalButton(app, '创建文档集');
    await app.waitFor(
      "document.querySelector('#modal-root .modal-backdrop .form-error')?.textContent.includes('请填写第 1 个安全问题')",
      5000,
      'create form validates recovery questions'
    );
    for (let i = 0; i < 3; i += 1) {
      await setModalField(app, '[data-recovery-q]', QUESTIONS[i], i);
      await setModalField(app, '[data-recovery-a]', ANSWERS[i], i);
    }
    await clickModalSelector(app, '[data-recovery-wait]');
    const waitDefaults = await modalEval(
      app,
      "return { checked: modal.querySelector('[data-recovery-wait]').checked, days: modal.querySelector('[data-recovery-wait-days]').value, disabled: modal.querySelector('[data-recovery-wait-days]').disabled };"
    );
    assert.deepStrictEqual(waitDefaults, { checked: true, days: '365', disabled: false }, 'wait defaults 365 days');
    await app.screenshot('recovery-01-create-modal.png');
    await clickModalButton(app, '创建文档集');
    await app.waitFor(
      "document.querySelectorAll('#modal-root .modal-backdrop').length === 0 && document.querySelector('#workspace-name')?.textContent.includes(" +
        JSON.stringify(NAME) + ")",
      15000,
      'vault created via UI form'
    );
    const currentState = await app.evaluate('window.ink.currentWorkspace()');
    assert(currentState && currentState.type === 'vault' && currentState.root, 'current vault state has root');
    vaultRoot = currentState.root;
    assert(path.resolve(vaultRoot).startsWith(path.resolve(vaultParent)), 'vault created in parent dir');
    assert(fs.existsSync(path.join(vaultRoot, '.inkwell', 'recovery.enc')), 'recovery.enc written');
    await app.waitFor(
      `document.querySelector('#workspace-name').textContent.includes(${JSON.stringify(NAME)}) && document.querySelector('#btn-vault-recovery') && !document.querySelector('#btn-vault-recovery').hidden`,
      8000,
      'vault opened with recovery button'
    );
    await app.waitFor(
      "document.querySelector('#security-card')?.textContent.includes('密码找回：已启用')",
      8000,
      'security card shows recovery enabled'
    );

    console.log('--- phase 2: recovery settings modal ---');
    await app.evaluate("document.querySelector('#btn-vault-recovery').click()");
    await waitModal(app, '密码找回设置');
    const settingsState = await modalEval(
      app,
      `const qs = [...modal.querySelectorAll('[data-recovery-q]')].map((el) => el.value);
       const as = [...modal.querySelectorAll('[data-recovery-a]')].map((el) => el.value);
       return {
         qs,
         as,
         waitChecked: modal.querySelector('[data-recovery-wait]').checked,
         waitDays: modal.querySelector('[data-recovery-wait-days]').value,
         status: modal.querySelector('.recovery-status-line')?.textContent || '',
         enableToggle: Boolean(modal.querySelector('[data-recovery-enable]')),
       };`
    );
    assert.deepStrictEqual(settingsState.qs, QUESTIONS, 'questions prefilled');
    assert.deepStrictEqual(settingsState.as, ['', '', ''], 'answers never prefilled');
    assert.strictEqual(settingsState.waitChecked, true, 'wait checkbox prefilled');
    assert.strictEqual(settingsState.waitDays, '365', 'wait days prefilled');
    assert(settingsState.status.includes('已启用') && settingsState.status.includes('365'), 'status summary');
    assert.strictEqual(settingsState.enableToggle, false, 'settings modal has no enable checkbox');
    await app.screenshot('recovery-02-settings.png');
    await clickModalButton(app, '取消');
    await waitNoModal(app);

    console.log('--- phase 3: locked -> forgot -> wrong -> correct immediate unlock ---');
    await lockNow(app);
    await openUnlock(app);
    await app.waitFor(
      "document.querySelector('#modal-root .modal-backdrop .modal-body input[type=password]')",
      4000,
      'password input'
    );
    await app.screenshot('recovery-03-unlock-password.png');
    const passwordViewHasForgot = await modalEval(
      app,
      `return [...modal.querySelectorAll('.modal-foot button')].some((el) => el.textContent.trim() === '忘记密码？');`
    );
    assert(passwordViewHasForgot, 'forgot password button exists');
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 8000, 'forgot view');
    const forgotState = await modalEval(
      app,
      `const rows = [...modal.querySelectorAll('.recovery-answer-row')];
       const labels = rows.map((row) => row.querySelector('label')?.textContent || '');
       const waitInput = modal.querySelector('[data-recovery-wait-start]');
       const unitOptions = [...modal.querySelectorAll('[data-recovery-delay-unit] option')].map((o) => o.textContent);
       return {
         rowCount: rows.length,
         labels,
         hasImmediate: [...modal.querySelectorAll('.modal-body button')].some((b) => b.textContent.trim() === '验证并立即打开'),
         hasDelay: [...modal.querySelectorAll('.modal-body button')].some((b) => b.textContent.trim() === '验证并开始倒数'),
         waitValue: waitInput ? waitInput.value : null,
         waitMin: waitInput ? waitInput.min : null,
         unitOptions,
         delayDefault: modal.querySelector('[data-recovery-delay-amount]')?.value,
       };`
    );
    assert.strictEqual(forgotState.rowCount, 3, '3 answer rows');
    for (let i = 0; i < 3; i += 1) {
      assert(forgotState.labels[i].includes(QUESTIONS[i]), `question ${i} shown`);
    }
    assert(forgotState.hasImmediate && forgotState.hasDelay, 'immediate and delay buttons');
    assert.strictEqual(forgotState.waitValue, '365', 'wait days default');
    assert.strictEqual(forgotState.waitMin, '365', 'wait days min');
    assert.deepStrictEqual(forgotState.unitOptions, ['分钟', '小时', '天'], 'delay units');
    assert.strictEqual(forgotState.delayDefault, '10', 'delay default amount');
    await app.screenshot('recovery-04-forgot.png');

    
    await fillAnswers(app, ['wrong', 'wrong', 'wrong']);
    await clickModalButton(app, '验证并立即打开');
    await app.waitFor(
      "document.querySelector('#modal-root .recovery-feedback')?.textContent.includes('答案不正确')",
      10000,
      'wrong answer message'
    );
    const stillLocked = await app.evaluate(
      "Boolean(document.querySelector('#vault-lock-screen:not([hidden])')) && Boolean(document.querySelector('#modal-root .modal-backdrop')) && !(document.querySelector('.cm-content')?.textContent || '').includes('在这里写下标题')"
    );
    assert(stillLocked, 'wrong answers keep vault locked');

    
    await fillAnswers(app, ['  ALPHA BETA ', 'Gamma', 'delta']);
    await clickModalButton(app, '验证并立即打开');
    await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 12000, 'modal closed after unlock');
    await app.waitFor(
      `document.querySelector('#vault-lock-screen').hidden && document.querySelector('#workspace-name').textContent.includes(${JSON.stringify(NAME)})`,
      10000,
      'vault unlocked via recovery answers'
    );
    await app.waitFor("document.querySelector('.cm-content')?.textContent.includes('在这里写下标题')", 8000, 'chapter content loaded');
    console.log('ok: immediate unlock after correct answers');

    console.log('--- phase 4: correct answers + delay countdown, persistence across modal close, cancel ---');
    await lockNow(app);
    await openUnlock(app);
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 8000, 'forgot view again');
    await fillAnswers(app, ANSWERS);
    await setModalField(app, '[data-recovery-delay-amount]', '1', 0);
    await setModalField(app, '[data-recovery-delay-unit]', 'minutes', 0);
    await clickModalButton(app, '验证并开始倒数');
    await app.waitFor("document.querySelector('#modal-root .recovery-pending')", 12000, 'delay pending panel');
    const delayState = await modalEval(
      app,
      `return {
         title: modal.querySelector('.recovery-pending h3')?.textContent || '',
         remaining: modal.querySelector('.recovery-remaining')?.textContent || '',
         completeDisabled: modal.querySelector('.recovery-pending .btn-primary')?.disabled,
         progress: Number(modal.querySelector('.recovery-progress')?.value || 0),
         max: Number(modal.querySelector('.recovery-progress')?.max || 0),
         lockedStill: Boolean(document.querySelector('#vault-lock-screen:not([hidden])')),
       };`
    );
    assert.strictEqual(delayState.title, '延迟打开倒数', 'delay panel title');
    assert(delayState.remaining.includes('还需等待'), 'remaining text');
    assert.strictEqual(delayState.completeDisabled, true, 'complete disabled before mature');
    assert.strictEqual(delayState.max, 60000, '1 minute countdown max');
    assert.strictEqual(delayState.lockedStill, true, 'vault locked during countdown');
    const progressAtStart = delayState.progress;
    await app.waitFor(
      `(() => { const m=document.querySelector('#modal-root .modal-backdrop:last-child .recovery-progress'); return m && Number(m.value) >= ${progressAtStart + 900}; })()`,
      8000,
      'countdown ticks while modal open'
    );
    await app.screenshot('recovery-06-delay-countdown.png');
    const progressBeforeClose = await modalEval(
      app,
      "return Number(modal.querySelector('.recovery-progress')?.value || 0);"
    );
    await clickModalButton(app, '关闭');
    await waitNoModal(app);
    await sleep(2300);
    await openUnlock(app);
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-pending')", 8000, 'pending restored after reopening modal');
    const progressAfterReopen = await modalEval(
      app,
      `return {
         title: modal.querySelector('.recovery-pending h3')?.textContent || '',
         progress: Number(modal.querySelector('.recovery-progress')?.value || 0),
       };`
    );
    assert.strictEqual(progressAfterReopen.title, '延迟打开倒数', 'delay pending persisted');
    assert(
      progressAfterReopen.progress >= progressBeforeClose + 900,
      `countdown continues while modal closed (${progressBeforeClose} -> ${progressAfterReopen.progress})`
    );
    await clickModalButton(app, '取消倒数');
    await app.waitFor(
      "document.querySelector('#modal-root .recovery-intro') && !document.querySelector('#modal-root .recovery-pending')",
      6000,
      'cancel returns to form'
    );

    console.log('--- phase 5: wait mode countdown (days) + cancel ---');
    const waitInputState = await modalEval(
      app,
      "return { value: modal.querySelector('[data-recovery-wait-start]').value, min: modal.querySelector('[data-recovery-wait-start]').min, max: modal.querySelector('[data-recovery-wait-start]').max };"
    );
    assert.deepStrictEqual(waitInputState, { value: '365', min: '365', max: '' }, 'wait input range');
    await clickModalButton(app, '开始等待倒数');
    await app.waitFor("document.querySelector('#modal-root .recovery-pending')", 10000, 'wait pending panel');
    const waitState = await modalEval(
      app,
      `return {
         title: modal.querySelector('.recovery-pending h3')?.textContent || '',
         remaining: modal.querySelector('.recovery-remaining')?.textContent || '',
         max: Number(modal.querySelector('.recovery-progress')?.max || 0),
         completeDisabled: modal.querySelector('.recovery-pending .btn-primary')?.disabled,
       };`
    );
    assert.strictEqual(waitState.title, '等待找回倒数', 'wait countdown title');
    assert(waitState.remaining.includes('天'), `wait remaining shows days: ${waitState.remaining}`);
    assert.strictEqual(waitState.max, 365 * 24 * 60 * 60 * 1000, '365 days total');
    assert.strictEqual(waitState.completeDisabled, true, 'cannot complete wait early');
    await app.screenshot('recovery-07-wait-countdown.png');
    await clickModalButton(app, '取消倒数');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 6000, 'wait cancelled');
    await clickModalButton(app, '关闭');
    await waitNoModal(app);

    console.log('--- phase 6: normal password unlock cancels pending countdown ---');
    await openUnlock(app);
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 6000, 'forgot view for cancel test');
    await clickModalButton(app, '开始等待倒数');
    await app.waitFor("document.querySelector('#modal-root .recovery-pending')", 10000, 'pending before password unlock');
    await clickModalButton(app, '关闭');
    await waitNoModal(app);
    await openUnlock(app);
    await setModalField(app, '.modal-body input[type=password]', PASSWORD, 0);
    await clickModalButton(app, '解锁');
    await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0 && document.querySelector('#vault-lock-screen').hidden", 12000, 'password unlock');
    await lockNow(app);
    await openUnlock(app);
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 6000, 'forgot view after cancellation');
    const pendingAfterPassword = await modalEval(app, "return Boolean(modal.querySelector('.recovery-pending'));");
    assert.strictEqual(pendingAfterPassword, false, 'pending cancelled by password unlock');
    await clickModalButton(app, '关闭');
    await waitNoModal(app);

    console.log('--- phase 7: English locale (no Han residual) then live switch back ---');
    await app.evaluate("applyLanguage('en')");
    await app.waitFor("document.documentElement.lang === 'en'", 5000, 'english locale');
    await openUnlock(app, 'Unlock vault');
    await app.waitFor(
      "document.querySelector('#modal-root .modal-title')?.textContent === 'Unlock vault'",
      5000,
      'english unlock title'
    );
    const enPasswordModal = await modalEval(
      app,
      `return {
         text: modal.innerText || '',
         title: modal.querySelector('.modal-title')?.textContent || '',
         placeholder: modal.querySelector('.modal-body input[type=password]')?.placeholder || '',
         buttons: [...modal.querySelectorAll('.modal-foot button')].map((b) => b.textContent.trim()),
       };`
    );
    assert(!HAN.test(enPasswordModal.text), `English password modal has Han: ${enPasswordModal.text}`);
    assert(!HAN.test(enPasswordModal.placeholder), 'English password placeholder translated');
    assert(enPasswordModal.buttons.includes('Forgot password?'), 'English forgot button');
    assert(enPasswordModal.buttons.includes('Unlock'), 'English unlock button');
    await clickModalButton(app, 'Forgot password?');
    await app.waitFor("document.querySelector('#modal-root .recovery-intro')", 8000, 'english forgot view');
    const enForgotModal = await modalEval(
      app,
      `return {
         text: modal.innerText || '',
         buttons: [...modal.querySelectorAll('.modal-body button')].map((b) => b.textContent.trim()),
         units: [...modal.querySelectorAll('[data-recovery-delay-unit] option')].map((o) => o.textContent.trim()),
         title: modal.querySelector('.modal-title')?.textContent || '',
       };`
    );
    assert(!HAN.test(enForgotModal.text), `English forgot modal has Han: ${enForgotModal.text}`);
    assert(enForgotModal.buttons.includes('Verify and open now'), 'English immediate button');
    assert(enForgotModal.buttons.includes('Verify and start countdown'), 'English delay button');
    assert(enForgotModal.buttons.includes('Start wait countdown'), 'English wait button');
    assert.deepStrictEqual(enForgotModal.units, ['Minutes', 'Hours', 'Days'], 'English units');
    await app.screenshot('recovery-08-english-forgot.png');

    await app.evaluate("applyLanguage('zh-CN')");
    await app.waitFor(
      "document.documentElement.lang === 'zh-CN' && document.querySelector('#modal-root .modal-title')?.textContent === '解锁保险箱'",
      5000,
      'live switch back to Chinese'
    );
    const zhAgain = await modalEval(
      app,
      `return {
         intro: modal.querySelector('.recovery-intro')?.textContent || '',
         buttons: [...modal.querySelectorAll('.modal-body button')].map((b) => b.textContent.trim()),
         title: modal.querySelector('.recovery-pending h3')?.textContent || '',
       };`
    );
    assert(zhAgain.intro.includes('3 个安全问题'), 'Chinese live refresh keeps recovery form');
    assert(zhAgain.buttons.includes('验证并立即打开'), 'Chinese buttons restored');
    await clickModalButton(app, '关闭');
    await waitNoModal(app);

    
    await openUnlock(app);
    await setModalField(app, '.modal-body input[type=password]', PASSWORD, 0);
    await clickModalButton(app, '解锁');
    await app.waitFor(
      `document.querySelector('#vault-lock-screen').hidden && document.querySelector('#workspace-name').textContent.includes(${JSON.stringify(NAME)})`,
      12000,
      'unlock with password after recovery tests'
    );

    console.log('--- phase 8: remove recovery settings -> fail closed ---');
    await app.evaluate("document.querySelector('#btn-vault-recovery').click()");
    await waitModal(app, '密码找回设置');
    await clickModalButton(app, '移除找回设置');
    await waitModal(app, '移除密码找回设置？', 5000);
    await clickModalButton(app, '移除找回设置');
    await app.waitFor("document.querySelectorAll('#modal-root .modal-backdrop').length === 0", 8000, 'all modals closed after removal');
    await app.waitFor(
      "!document.querySelector('#security-card')?.textContent.includes('密码找回：已启用')",
      6000,
      'security card updated after removal'
    );
    const removedInfo = await app.evaluate("window.ink.recoveryInfo()");
    assert.strictEqual(removedInfo.configured, false, 'recovery configured false after removal');
    assert.strictEqual(fs.existsSync(path.join(vaultRoot, '.inkwell', 'recovery.enc')), false, 'recovery.enc deleted');
    await lockNow(app);
    await openUnlock(app);
    await clickModalButton(app, '忘记密码？');
    await app.waitFor("document.querySelector('#modal-root .recovery-reason')", 6000, 'not configured reason');
    const notConfigured = await modalEval(
      app,
      `return {
         reason: modal.querySelector('.recovery-reason')?.textContent || '',
         hasForms: Boolean(modal.querySelector('.recovery-answer-row')),
         text: modal.innerText || '',
       };`
    );
    assert(notConfigured.reason.includes('没有设置安全问题和找回等待'), 'not configured message');
    assert.strictEqual(notConfigured.hasForms, false, 'no recovery forms when not configured');
    await app.screenshot('recovery-09-not-configured.png');
    await clickModalButton(app, '关闭');
    await waitNoModal(app);
    await openUnlock(app);
    await setModalField(app, '.modal-body input[type=password]', PASSWORD, 0);
    await clickModalButton(app, '解锁');
    await app.waitFor("document.querySelector('#vault-lock-screen').hidden", 12000, 'password unlock after removal');

    
    const files = await walkFiles(vaultRoot);
    for (const file of files) {
      const data = await fsp.readFile(file);
      for (const secret of [...ANSWERS, PASSWORD, NAME]) {
        assert(!data.includes(Buffer.from(secret, 'utf8')), `plaintext leaked in ${file}: ${secret}`);
      }
    }
    if (app.errors.length) {
      throw new Error(`renderer exceptions: ${app.errors.slice(0, 5).join(' | ')}`);
    }
    console.log('UI RECOVERY TESTS PASSED');
  } finally {
    await closeApp(app);
    
    if (vaultRoot) {
      console.log('vault files:', (await walkFiles(vaultRoot)).map((f) => path.relative(vaultRoot, f)).join(', '));
    }
    const cleaned = await removeDirWithRetry(base);
    if (!cleaned) console.warn('warning: failed to remove temp dir', base);
  }
}

main().catch((err) => {
  console.error('UI RECOVERY TESTS FAILED', err);
  process.exit(1);
});
