'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { execFileSync } = require('child_process');

const { LocalKeyBroker, resetKeyBrokerForTests } = require('../main/key-broker');
const { KeyBrokerCore } = require('../main/key-broker-core');
const vaultCrypto = require('../main/crypto');
const recovery = require('../main/recovery');
const { createRecoveryController } = require('../main/recovery-controller');
const { createProject, WorkspaceManager } = require('../main/workspace');
const { createWindowsHelloVerifier } = require('../main/windows-hello');

const ROOT = path.join(__dirname, '..');

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-hardening-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

async function removeDir(dir) {
  for (let i = 0; i < 8; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

function makeDeviceBox() {
  const key = crypto.randomBytes(32);
  return {
    kind: 'fake-dpapi',
    seal(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    unseal(buffer) {
      const buf = Buffer.from(buffer);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

async function testKeyBroker() {
  console.log('--- key broker: handles only, destroy, legacy KDF ---');
  const core = new KeyBrokerCore();
  const created = core.dispatch('createHeader', { password: 'correct horse battery', vaultId: 'vault_kb_1' });
  
  assert.strictEqual(created.header.kdf.N, 1 << 16, 'new vault uses stronger scrypt N=65536');
  assert(created.keyHandle && typeof created.keyHandle === 'string', 'returns opaque handle');
  assert(!JSON.stringify(created).includes('keyB64'), 'createHeader does not include key material');
  assert(!('exportKey' in core) && !('getKey' in core), 'no raw key export operation');
  const plain = core.dispatch('encryptJson', {
    keyHandle: created.keyHandle,
    value: { hello: 'MoCoWord', n: 1 },
    aad: 'aad-1',
  });
  const dec = core.dispatch('decryptJson', {
    keyHandle: created.keyHandle,
    envelope: plain.envelope,
    aad: 'aad-1',
  });
  assert.deepStrictEqual(dec.value, { hello: 'MoCoWord', n: 1 });
  assert.throws(
    () => core.dispatch('decryptJson', { keyHandle: created.keyHandle, envelope: plain.envelope, aad: 'wrong' }),
    /authenticate|Unsupported|校验|失败/i
  );
  
  const wrapKey = crypto.randomBytes(32);
  const wrapped = core.dispatch('wrapHandleWithKey', {
    keyHandle: created.keyHandle,
    wrapKeyB64: wrapKey.toString('base64'),
    aad: 'wrap-aad',
  });
  const unwrapped = core.dispatch('unwrapWithWrappingKey', {
    wrapKeyB64: wrapKey.toString('base64'),
    envelope: wrapped.envelope,
    aad: 'wrap-aad',
  });
  assert(unwrapped.keyHandle && unwrapped.keyHandle !== created.keyHandle, 'unwrap creates new handle');
  assert.throws(
    () => core.dispatch('unwrapWithWrappingKey', {
      wrapKeyB64: crypto.randomBytes(32).toString('base64'),
      envelope: wrapped.envelope,
      aad: 'wrap-aad',
    }),
    (err) => err.code === 'bad-key-wrap'
  );
  const before = core.dispatch('encryptJson', { keyHandle: created.keyHandle, value: { ok: true }, aad: 'x' });
  assert(before.envelope.data);
  
  const destroyed = core.dispatch('destroy', { keyHandle: created.keyHandle });
  assert.strictEqual(destroyed.destroyed, true);
  assert.throws(
    () => core.dispatch('encryptJson', { keyHandle: created.keyHandle, value: { ok: true }, aad: 'x' }),
    (err) => err.code === 'key-unavailable'
  );
  assert.strictEqual(core.dispatch('destroy', { keyHandle: created.keyHandle }).destroyed, false);

  
  let wrongErr = null;
  try {
    core.dispatch('unlockHeader', { password: 'wrong-password', header: created.header });
  } catch (err) {
    wrongErr = err;
  }
  assert(wrongErr && wrongErr.code === 'bad-password', 'wrong password fails in broker');

  
  const salt = crypto.randomBytes(32).toString('base64');
  const legacyKdf = { name: 'scrypt', salt, N: 1 << 15, r: 8, p: 1 };
  const mk = crypto.randomBytes(32);
  const legacyHeader = {
    magic: vaultCrypto.MAGIC,
    version: 3,
    vaultId: 'vault_legacy_kdf',
    createdAt: new Date().toISOString(),
    kdf: legacyKdf,
    keyWrap: vaultCrypto.wrapKeyForPassword(mk, 'legacy pass 123', legacyKdf, 'vault_legacy_kdf'),
  };
  const legacyHandle = core.dispatch('unlockHeader', { password: 'legacy pass 123', header: legacyHeader }).keyHandle;
  assert(legacyHandle, 'legacy kdf header unwraps');
  vaultCrypto.wipe(mk);

  
  const broker = new LocalKeyBroker();
  const h = await broker.unlockHeader('correct horse battery', created.header);
  assert((await broker.decryptJson(h, plain.envelope, 'aad-1')).hello === 'MoCoWord');
  await broker.destroy(h);
  await assert.rejects(() => broker.decryptJson(h, plain.envelope, 'aad-1'), (e) => e.code === 'key-unavailable');
  broker.close();
  resetKeyBrokerForTests();
}

async function testFuses() {
  console.log('--- electron fuses script ---');
  const tmp = tmpDir('fuses');
  await fsp.mkdir(tmp, { recursive: true });
  try {
    const src = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
    const copy = path.join(tmp, 'como-fuse-test.exe');
    await fsp.copyFile(src, copy);
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'apply-fuses.js'), copy], {
      cwd: ROOT,
      stdio: 'pipe',
      timeout: 60000,
    });
    const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'apply-fuses.js'), '--check', copy], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
    });
    const report = JSON.parse(out.slice(out.indexOf('{')));
    const f = report.fuses;
    
    assert.strictEqual(f.RunAsNode, 48, 'RunAsNode disabled');
    assert.strictEqual(f.EnableNodeOptionsEnvironmentVariable, 48, 'NODE_OPTIONS disabled');
    assert.strictEqual(f.EnableNodeCliInspectArguments, 48, 'CLI inspect disabled');
    assert.strictEqual(f.EnableCookieEncryption, 49, 'cookie encryption enabled');
    assert.strictEqual(f.EnableEmbeddedAsarIntegrityValidation, 49, 'ASAR integrity validation enabled');
    assert.strictEqual(f.OnlyLoadAppFromAsar, 49, 'only load app from asar');
  } finally {
    await removeDir(tmp);
  }
}

function fakeHello(initial = {}) {
  const state = {
    available: initial.available !== false,
    verify: initial.verify || { ok: true },
    checks: 0,
    prompts: [],
  };
  return {
    state,
    async available() {
      state.checks += 1;
      return { available: state.available, reason: state.available ? 'available' : 'unavailable' };
    },
    async verify(message) {
      state.prompts.push(message);
      return state.verify;
    },
  };
}

async function testHighSecurityHelloGate() {
  console.log('--- high security mode + Windows Hello gate ---');
  const base = tmpDir('hello');
  await fsp.mkdir(base, { recursive: true });
  const parent = path.join(base, 'vaults');
  const stateDir = path.join(base, 'state');
  let now = 1000;
  const svc = recovery.configureRecovery({
    deviceBox: makeDeviceBox(),
    stateDir,
    clock: () => now,
    autoTimer: false,
    maxTickMs: 400 * 24 * 60 * 60 * 1000,
    persistEvery: 1,
  });
  const settingsStore = { addRecent: async () => {} };
  const manager = new WorkspaceManager({ settingsStore, send: () => {} });
  const hello = fakeHello();
  const controller = createRecoveryController({ manager, service: svc, helloVerifier: hello });
  const config = {
    questions: [
      { question: 'Q1?', answer: 'alpha' },
      { question: 'Q2?', answer: 'beta' },
      { question: 'Q3?', answer: 'gamma' },
    ],
    wait: { enabled: true, minDays: 500 },
    highSecurity: true,
  };
  try {
    assert.strictEqual(recovery.validateRecoveryConfig(config).highSecurity, true);
    assert.strictEqual(recovery.validateRecoveryConfig(config).wait.enabled, false, 'wait disabled in high security');
    const ws = await createProject({
      mode: 'vault',
      parentPath: parent,
      name: '高安全保险箱',
      password: 'correct horse battery',
      recovery: config,
    });
    const root = ws.root;
    assert.strictEqual(ws.keyHandle !== null, true);
    ws.lock();
    manager.pendingVault = { root, header: await require('../main/workspace').VaultWorkspace.readHeader(root), name: '高安全保险箱' };

    let info = await controller.info();
    assert.strictEqual(info.highSecurity, true);
    assert.strictEqual(info.wait.enabled, false, 'wait hidden even if enabled requested');
    assert.strictEqual(hello.state.checks, 0, 'info does not prompt Windows Hello');

    
    hello.state.verify = { ok: false, code: 'canceled' };
    const canceled = await controller.verifyAnswers({ answers: ['alpha', 'beta', 'gamma'] });
    assert.strictEqual(canceled.ok, false);
    assert.strictEqual(canceled.code, 'hello-canceled');
    assert.strictEqual(manager.current, null, 'canceled Hello does not unlock');
    assert.strictEqual(hello.state.prompts.length, 1, 'Hello prompted once');
    assert.strictEqual(svc.penaltyRemaining(info.vaultId), 0, 'canceled Hello does not count as wrong answers');

    
    hello.state.available = false;
    const unavailable = await controller.verifyAnswers({ answers: ['alpha', 'beta', 'gamma'] });
    assert.strictEqual(unavailable.ok, false);
    assert.strictEqual(unavailable.code, 'hello-unavailable');
    assert.strictEqual(manager.current, null);
    hello.state.available = true;

    
    const waitRes = await controller.startWait({ days: 500 });
    assert.strictEqual(waitRes.ok, false);
    assert.strictEqual(waitRes.code, 'wait-disabled');

    
    hello.state.verify = { ok: true };
    const started = await controller.verifyAnswers({
      answers: ['alpha', 'beta', 'gamma'],
      delay: { amount: 1, unit: 'minutes' },
    });
    assert.strictEqual(started.ok, true, started.message || '');
    assert.strictEqual(started.pending.mode, 'qa');
    const promptsAfterStart = hello.state.prompts.length;
    now += 61 * 1000;
    svc.tick();
    
    hello.state.verify = { ok: false, code: 'canceled' };
    const completeCanceled = await controller.completePending();
    assert.strictEqual(completeCanceled.ok, false);
    assert.strictEqual(completeCanceled.code, 'hello-canceled');
    const stillPending = await controller.info();
    assert(stillPending.pending && stillPending.pending.matured === true, 'pending kept after canceled Hello');
    assert.strictEqual(manager.current, null);
    
    hello.state.verify = { ok: true };
    const completed = await controller.completePending();
    assert.strictEqual(completed.ok, true, completed.message || '');
    assert.strictEqual(completed.unlocked, true);
    assert(manager.current, 'unlocked after Hello passed');
    assert(hello.state.prompts.length === promptsAfterStart + 2, 'Hello required at verify and at completion');
    manager.close();

    
    manager.pendingVault = { root, header: await require('../main/workspace').VaultWorkspace.readHeader(root), name: '高安全保险箱' };
    const beforeImmediate = hello.state.prompts.length;
    const immediate = await controller.verifyAnswers({ answers: ['alpha', 'beta', 'gamma'] });
    assert.strictEqual(immediate.ok, true, immediate.message || '');
    assert.strictEqual(immediate.unlocked, true);
    assert.strictEqual(hello.state.prompts.length, beforeImmediate + 1, 'Hello required for immediate unlock');

    
    const helloUnavailable = fakeHello({ available: false });
    const ctl2 = createRecoveryController({ manager, service: svc, helloVerifier: helloUnavailable });
    const cfgUnavailable = await ctl2.configure(config);
    assert.strictEqual(cfgUnavailable.ok, false);
    assert.strictEqual(cfgUnavailable.code, 'hello-unavailable');
    
    const cfgOk = await controller.configure({
      ...config,
      questions: [
        { question: 'New Q1?', answer: 'one' },
        { question: 'New Q2?', answer: 'two' },
        { question: 'New Q3?', answer: 'three' },
      ],
    });
    assert.strictEqual(cfgOk.ok, true, cfgOk.message || '');
    assert.strictEqual(cfgOk.info.highSecurity, true);

    
    const ws2 = createProject({
      mode: 'vault',
      parentPath: parent,
      name: '普通找回保险箱',
      password: 'correct horse battery',
      recovery: {
        questions: config.questions,
        wait: { enabled: false },
        highSecurity: false,
      },
    });
    await ws2;
    manager.current = null;
    manager.pendingVault = { root: (await ws2).root, header: await require('../main/workspace').VaultWorkspace.readHeader((await ws2).root), name: '普通找回保险箱' };
    (await ws2).lock();
    const normalInfo = await controller.info();
    assert.strictEqual(normalInfo.highSecurity, false);
    const beforeNormal = hello.state.prompts.length;
    hello.state.verify = { ok: true };
    const normalUnlock = await controller.verifyAnswers({ answers: ['alpha', 'beta', 'gamma'] });
    assert.strictEqual(normalUnlock.ok, true, normalUnlock.message || '');
    assert.strictEqual(hello.state.prompts.length, beforeNormal, 'normal recovery does not prompt Hello');
  } finally {
    recovery.resetRecovery();
    resetKeyBrokerForTests();
    await removeDir(base);
  }
}

async function testHelloProviderShape() {
  console.log('--- windows hello provider mapping ---');
  const other = createWindowsHelloVerifier({ platform: 'linux' });
  assert.strictEqual((await other.available()).available, false);
  assert.strictEqual((await other.verify('x')).code, 'unsupported');

  
  function fakeSpawn(resultStatus) {
    const calls = [];
    const fn = (file, args, options) => {
      calls.push({ file, args, options });
      const { EventEmitter } = require('events');
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from(`RESULT:${resultStatus}\r\n`, 'utf8'));
        child.emit('close', 0);
      });
      child.__calls = calls;
      return child;
    };
    fn.calls = calls;
    return fn;
  }
  const checker = createWindowsHelloVerifier({ spawnImpl: fakeSpawn('Available'), platform: 'win32' });
  assert.strictEqual((await checker.available()).available, true);
  const verified = createWindowsHelloVerifier({ spawnImpl: fakeSpawn('Verified'), platform: 'win32' });
  assert.deepStrictEqual(await verified.verify('Confirm'), { ok: true });
  const canceled = createWindowsHelloVerifier({ spawnImpl: fakeSpawn('Canceled'), platform: 'win32' });
  const canceledRes = await canceled.verify('Confirm');
  assert.strictEqual(canceledRes.ok, false);
  assert.strictEqual(canceledRes.code, 'canceled');
  const notPresent = createWindowsHelloVerifier({ spawnImpl: fakeSpawn('DeviceNotPresent'), platform: 'win32' });
  assert.strictEqual((await notPresent.available()).available, false);
  
  const sp = fakeSpawn('Verified');
  const v2 = createWindowsHelloVerifier({ spawnImpl: sp, platform: 'win32' });
  await v2.verify('hello; rm -rf / $(evil)');
  assert(sp.calls.length === 1);
  const args = sp.calls[0].args;
  assert(args.includes('-EncodedCommand'), 'uses encoded command');
  assert(!args.join(' ').includes('evil'), 'message not concatenated into command line');
  assert(sp.calls[0].options.env.COMO_HELLO_MSG_B64, 'message passed via env base64');
}

(async () => {
  await testKeyBroker();
  await testFuses();
  await testHighSecurityHelloGate();
  await testHelloProviderShape();
  console.log('ALL SECURITY HARDENING TESTS PASSED');
})().catch((err) => {
  console.error('SECURITY HARDENING TESTS FAILED', err);
  process.exit(1);
});
