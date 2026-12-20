'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const vaultCrypto = require('../main/crypto');
const recovery = require('../main/recovery');
const { createRecoveryController } = require('../main/recovery-controller');
const {
  createProject,
  VaultWorkspace,
  WorkspaceManager,
} = require('../main/workspace');
const backupService = require('../main/backup');

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-recovery-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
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


function makeDeviceBox(deviceId) {
  const key = crypto.createHash('sha256').update(`como-fake-dpapi:${deviceId}`).digest();
  return {
    kind: `fake-dpapi:${deviceId}`,
    seal(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    unseal(buffer) {
      const buf = Buffer.from(buffer);
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

function makeEnv({ base, deviceId = 'pc-A', clock, maxTickMs, deviceBox, stateDir } = {}) {
  const rootBase = base || tmpDir('env');
  const stateDirPath = stateDir || path.join(rootBase, 'state');
  const time = { now: 1000000 };
  const clockFn = clock || (() => time.now);
  const box = deviceBox === undefined ? makeDeviceBox(deviceId) : deviceBox;
  const service = recovery.configureRecovery({
    deviceBox: box,
    stateDir: stateDirPath,
    clock: clockFn,
    autoTimer: false,
    maxTickMs,
    persistEvery: 1,
  });
  const settingsStore = {
    recents: [],
    async addRecent(entry) {
      this.recents.push(entry);
    },
  };
  const manager = new WorkspaceManager({ settingsStore, send: () => {} });
  const controller = createRecoveryController({ manager, service });
  return {
    base: rootBase,
    stateDir: stateDirPath,
    service,
    manager,
    controller,
    settingsStore,
    time,
    box,
    clock: clockFn,
    maxTickMs,
    deviceId,
    advance(ms) {
      time.now += ms;
    },
    tick(ms = 1000) {
      time.now += ms;
      service.tick();
    },
    makeBoxDevice: makeDeviceBox,
  };
}

function reactivate(env) {
  env.service = recovery.configureRecovery({
    deviceBox: env.box,
    stateDir: env.stateDir,
    clock: env.clock,
    autoTimer: false,
    maxTickMs: env.maxTickMs,
    persistEvery: 1,
  });
  env.controller = createRecoveryController({ manager: env.manager, service: env.service });
  return env.service;
}

function recoveryConfig(overrides = {}) {
  return {
    questions: [
      { question: '我的第一部长篇小说书名？', answer: '长夜行' },
      { question: '我出生的城市？', answer: '雾港' },
      { question: '我最喜欢的颜色？', answer: '黛蓝' },
    ],
    wait: { enabled: true, minDays: 365 },
    ...overrides,
  };
}

const goodAnswers = ['长夜行', '雾港', '黛蓝'];

function assertNoKeyLeak(diskFiles, secrets) {
  for (const file of diskFiles) {
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch (_) {
      continue;
    }
    for (const secret of secrets) {
      if (!secret) continue;
      const buf = Buffer.from(String(secret), 'utf8');
      assert(!bytes.includes(buf), `secret leaked in ${file}: ${String(secret).slice(0, 24)}`);
    }
  }
}

async function createVaultProject(env, name, { password = 'correct horse battery', recovery: cfg } = {}) {
  const parent = path.join(env.base, 'vaults');
  await fsp.mkdir(parent, { recursive: true });
  const ws = await createProject({
    mode: 'vault',
    parentPath: parent,
    name,
    password,
    recovery: cfg,
  });
  const chapter = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  await ws.writeDoc({ docId: chapter.id, content: '# 第一章 秘密\n\n只有保险箱才知道的秘密。\n' });
  await ws.saveManifest();
  const root = ws.root;
  const title = ws.manifest.title || name;
  ws.lock();
  return { root, chapterId: chapter.id, password, title };
}

async function openLocked(env, root) {
  const manager = new WorkspaceManager({ settingsStore: env.settingsStore, send: () => {} });
  const state = await manager.open(root);
  assert(state && state.locked === true, 'vault should open locked');
  env.manager = manager;
  env.service = recovery.getRecoveryService();
  env.controller = createRecoveryController({ manager, service: env.service });
  return manager;
}



async function testCryptoEnvelope() {
  console.log('--- 1. v3 key envelope / v2 legacy upgrade ---');
  const vaultId = 'vault_test_1';
  const password = 'correct horse battery';
  const created = vaultCrypto.createVaultHeader(password, vaultId);
  assert.strictEqual(created.header.version, 3);
  assert(created.header.keyWrap && created.header.keyWrap.iv, 'v3 has keyWrap');
  const key1 = vaultCrypto.keyFromHeader(password, created.header);
  assert(key1.equals(created.key), 'v3 unwraps same master key');
  let wrong = null;
  try {
    vaultCrypto.keyFromHeader('wrong password', created.header);
  } catch (err) {
    wrong = err;
  }
  assert(wrong && wrong.code === 'bad-password', 'wrong password rejected');
  const rewrapped = vaultCrypto.rewrapVaultHeader(created.header, 'new password 123', key1);
  assert(vaultCrypto.keyFromHeader('new password 123', rewrapped).equals(key1), 'new password unwraps key');
  assert.throws(() => vaultCrypto.keyFromHeader(password, rewrapped), 'old password rejected after rewrap');

  
  const base = tmpDir('v2');
  try {
    const root = path.join(base, '旧版保险箱');
    await fsp.mkdir(path.join(root, '.inkwell', 'docs'), { recursive: true });
    await fsp.mkdir(path.join(root, '.inkwell', 'versions'), { recursive: true });
    const legacyHeader = vaultCrypto.makeVaultHeader();
    legacyHeader.vaultId = 'vault_legacy_1';
    const key = vaultCrypto.deriveKey(password, legacyHeader.kdf.salt);
    const { blankManifest } = require('../main/workspace');
    const manifest = blankManifest('旧版保险箱');
    const doc = {
      id: 'doc_legacy_1',
      path: '正文/第一章.md',
      title: '第一章',
      type: 'chapter',
      volumeId: null,
      order: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      wordCount: 0,
    };
    manifest.docs[doc.id] = doc;
    manifest.folders = ['正文'];
    await fsp.writeFile(path.join(root, '.inkwell', 'vault.json'), JSON.stringify(legacyHeader, null, 2));
    await fsp.writeFile(
      path.join(root, '.inkwell', 'manifest.enc'),
      JSON.stringify(vaultCrypto.encryptJson(key, manifest, `manifest:${legacyHeader.vaultId}`))
    );
    await fsp.writeFile(
      path.join(root, '.inkwell', 'docs', `${doc.id}.enc`),
      JSON.stringify(vaultCrypto.encryptJson(key, { content: '# 第一章\n\n旧版正文\n', encoding: 'utf8', eol: '\n', bom: false }, `doc:${doc.id}`))
    );
    const ws = new VaultWorkspace(root, null);
    await ws.unlock(password);
    const upgraded = JSON.parse(await fsp.readFile(path.join(root, '.inkwell', 'vault.json'), 'utf8'));
    assert.strictEqual(upgraded.version, 3, 'v2 header upgraded to v3');
    assert(upgraded.keyWrap, 'upgraded header has keyWrap');
    assert(vaultCrypto.keyFromHeader(password, upgraded).equals(key), 'upgraded header unwraps original master key');
    const loaded = await ws.readDoc(doc.id);
    assert(loaded.content.includes('旧版正文'), 'legacy doc intact');
    ws.lock();
  } finally {
    await removeDir(base);
  }
}

async function testSetupAndImmediateUnlock() {
  console.log('--- 2. setup + immediate unlock with correct answers ---');
  const env = makeEnv();
  try {
    
    assert.throws(
      () => recovery.validateRecoveryConfig({ questions: [{ question: 'a', answer: 'b' }] }),
      /3 个安全问题/
    );
    assert.throws(
      () => recovery.validateRecoveryConfig({ questions: [{ question: 'a', answer: ' ' }, { question: 'b', answer: 'c' }, { question: 'd', answer: 'e' }] }),
      /不能为空/
    );
    assert.throws(
      () => recovery.validateRecoveryConfig(recoveryConfig({ wait: { enabled: true, minDays: 0 } })),
      /等待天数/
    );
    assert.throws(
      () =>
        recovery.validateRecoveryConfig(
          recoveryConfig({ wait: { enabled: true, minDays: recovery.WAIT_MAX_DAYS + 1 } })
        ),
      /等待天数/
    );
    assert.strictEqual(recovery.validateRecoveryConfig(recoveryConfig({ wait: { enabled: true, minDays: 1 } })).wait.minDays, 1);
    assert.strictEqual(recovery.validateRecoveryConfig(recoveryConfig({ wait: { enabled: true, minDays: 3650 } })).wait.minDays, 3650);
    assert.strictEqual(recovery.validateRecoveryConfig(recoveryConfig({ wait: { enabled: true } })).wait.minDays, 365);

    const vault = await createVaultProject(env, '找回测试保险箱', { recovery: recoveryConfig() });
    const recoveryFile = path.join(vault.root, '.inkwell', 'recovery.enc');
    assert(fs.existsSync(recoveryFile), 'recovery.enc written inside vault');
    const rawRecovery = await fsp.readFile(recoveryFile, 'utf8');
    assert(!rawRecovery.includes('长夜行') && !rawRecovery.includes('雾港') && !rawRecovery.includes('黛蓝'), 'answers not stored in plaintext');
    assert(!rawRecovery.includes('我的第一部长篇小说书名'), 'questions sealed under device key');
    const files = await walkFiles(vault.root);
    assert(files.every((f) => /\.(enc|json)$/.test(f)), 'vault only enc/json files');
    assertNoKeyLeak(files, goodAnswers);

    await openLocked(env, vault.root);
    let info = await env.controller.info();
    assert.strictEqual(info.configured, true);
    assert.strictEqual(info.available, true);
    assert.deepStrictEqual(info.questions, ['我的第一部长篇小说书名？', '我出生的城市？', '我最喜欢的颜色？']);
    assert.strictEqual(info.wait.enabled, true);
    assert.strictEqual(info.wait.minDays, 365);
    assert.strictEqual(info.wait.maxDays, recovery.WAIT_MAX_DAYS);
    assert.strictEqual(info.pending, null, 'no countdown before forgot flow');
    assert.strictEqual(fs.existsSync(path.join(env.stateDir, 'vault_dummy.pending.enc')), false);

    
    let badPwd = false;
    try {
      await env.manager.unlock('wrong password');
    } catch (_) {
      badPwd = true;
    }
    assert(badPwd, 'wrong password still rejected');

    
    const wrong = await env.controller.verifyAnswers({ answers: ['错误', '错误', '错误'] });
    assert.strictEqual(wrong.ok, false);
    assert.strictEqual(wrong.code, 'bad-answers');
    assert.strictEqual(env.manager.current, null, 'wrong answers do not unlock');

    
    const res = await env.controller.verifyAnswers({ answers: [' 长夜行 ', '雾港', '黛蓝'] });
    assert.strictEqual(res.ok, true, `immediate unlock failed: ${res.message || ''}`);
    assert.strictEqual(res.unlocked, true);
    assert(res.workspace && res.workspace.type === 'vault', 'returns workspace state');
    assert(env.manager.current && env.service, 'manager holds unlocked vault');
    const doc = await env.manager.current.readDoc(vault.chapterId);
    assert(doc.content.includes('只有保险箱才知道的秘密'), 'decrypted content intact');
    assert.strictEqual(fs.existsSync(recoveryFile), true, 'recovery.enc remains after unlock');
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testRateLimitAndImmediateAfterPenalty() {
  console.log('--- 3. wrong-answer rate limit ---');
  const env = makeEnv();
  try {
    const vault = await createVaultProject(env, '限速保险箱', { recovery: recoveryConfig({ wait: { enabled: false } }) });
    await openLocked(env, vault.root);
    const r1 = await env.controller.verifyAnswers({ answers: ['a', 'b', 'c'] });
    assert.strictEqual(r1.code, 'bad-answers');
    assert.strictEqual(r1.retryAfterMs, 0);
    assert.strictEqual(r1.failures, 1);
    const r2 = await env.controller.verifyAnswers({ answers: ['a', 'b', 'c'] });
    assert.strictEqual(r2.failures, 2);
    assert.strictEqual(r2.retryAfterMs, 0);
    const r3 = await env.controller.verifyAnswers({ answers: ['a', 'b', 'c'] });
    assert.strictEqual(r3.failures, 3);
    assert.strictEqual(r3.retryAfterMs, 5000);
    
    const r4 = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(r4.ok, false);
    assert.strictEqual(r4.code, 'rate-limited');
    assert(r4.retryAfterMs > 0 && r4.retryAfterMs <= 5000);
    assert.strictEqual(env.manager.current, null);
    env.tick(2000);
    const r5 = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(r5.code, 'rate-limited', 'still limited before penalty ends');
    env.tick(1000);
    env.tick(1000);
    env.tick(1000);
    const r6 = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(r6.ok, true, `should unlock after penalty: ${r6.message || ''}`);
    assert.strictEqual(r6.unlocked, true);
    
    env.manager.lock('manual');
    const after = await env.controller.verifyAnswers({ answers: ['x', 'y', 'z'] });
    assert.strictEqual(after.failures, 1, 'failure counter reset after success');
    assert.strictEqual(after.retryAfterMs, 0);
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testQaDelayCountdown() {
  console.log('--- 4. correct answers + QA delay countdown (monotonic, persistence, cancel) ---');
  const env = makeEnv();
  try {
    const vault = await createVaultProject(env, '延迟保险箱', { recovery: recoveryConfig({ wait: { enabled: false } }) });
    await openLocked(env, vault.root);
    
    const invalid = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 0, unit: 'minutes' } });
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.code, 'invalid-delay');
    assert.strictEqual(env.manager.current, null);

    
    const started = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 10, unit: 'minutes' } });
    assert.strictEqual(started.ok, true, started.message || '');
    assert.strictEqual(started.unlocked, false);
    assert.strictEqual(started.pending.active, true);
    assert.strictEqual(started.pending.mode, 'qa');
    assert.strictEqual(started.pending.totalMs, 10 * MINUTE);
    assert.strictEqual(started.pending.remainingMs, 10 * MINUTE);
    assert.strictEqual(env.manager.current, null, 'vault stays locked during countdown');

    
    const early = await env.controller.completePending();
    assert.strictEqual(early.ok, false);
    assert.strictEqual(early.code, 'not-ready');
    assert(early.remainingMs > 0);

    
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 30 * DAY;
      env.tick(5000);
      Date.now = realNow;
    } finally {
      Date.now = realNow;
    }
    const infoAfterWallClock = await env.controller.info();
    assert(infoAfterWallClock.pending, 'pending persists');
    assert(
      infoAfterWallClock.pending.elapsedMs < 10 * MINUTE - 1000,
      'wall-clock jump must not advance countdown'
    );

    
    for (let i = 0; i < 540; i += 1) env.tick(1000);
    const mid = await env.controller.info();
    assert(mid.pending.remainingMs > 0 && mid.pending.remainingMs <= MINUTE, 'about 1 minute left');
    assert.strictEqual((await env.controller.completePending()).code, 'not-ready');

    
    env.service.stop();
    const stateBefore = env.service.pending.get(env.service.pending.keys().next().value).elapsedMs;
    env.time.now += 5 * DAY; 
    const service2 = new recovery.RecoveryService({
      deviceBox: env.box,
      stateDir: env.stateDir,
      clock: env.clock,
      autoTimer: false,
      persistEvery: 1,
    });
    service2.start();
    env.service = service2;
    env.controller = createRecoveryController({ manager: env.manager, service: service2 });
    const restored = await env.controller.info();
    assert(restored.pending, 'pending restored from disk');
    assert(restored.pending.elapsedMs >= stateBefore - 2000 && restored.pending.elapsedMs <= stateBefore + 2000, 'elapsed restored without counting closed time');
    assert(restored.pending.remainingMs <= MINUTE + 2000 && restored.pending.remainingMs > 0, 'still not ready right after restart');
    env.time.now += 5000;
    service2.tick();
    const afterRestart = await env.controller.info();
    assert(afterRestart.pending.elapsedMs < 10 * MINUTE, 'time while app was closed not counted');

    
    for (let i = 0; i < 70; i += 1) {
      env.time.now += 1000;
      service2.tick();
    }
    const done = await env.controller.completePending();
    assert.strictEqual(done.ok, true, `delay completion failed: ${done.message || ''}`);
    assert.strictEqual(done.unlocked, true);
    assert.strictEqual(done.mode, 'qa');
    assert(env.manager.current, 'vault unlocked after countdown');
    const read = await env.manager.current.readDoc(vault.chapterId);
    assert(read.content.includes('只有保险箱才知道的秘密'));
    assert.strictEqual((await env.controller.info()).pending, null, 'pending cleared after completion');
    assert.strictEqual((await env.controller.completePending()).code, 'not-locked');

    
    env.manager.lock('manual');
    const started2 = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 2, unit: 'hours' } });
    assert.strictEqual(started2.ok, true);
    assert.strictEqual(started2.pending.totalMs, 2 * 60 * MINUTE);
    const cancelled = await env.controller.cancelPending();
    assert.strictEqual(cancelled.ok, true);
    assert.strictEqual((await env.controller.info()).pending, null);
    for (let i = 0; i < 10; i += 1) env.tick(1000);
    assert.strictEqual((await env.controller.completePending()).code, 'no-pending');
    assert.strictEqual(env.manager.current, null, 'cancelled countdown cannot unlock');
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testWaitModeAndUninstallReset() {
  console.log('--- 5. no-answer wait countdown (days), restart, uninstall reset ---');
  
  const env = makeEnv({ maxTickMs: 4000 * DAY });
  try {
    const vault = await createVaultProject(env, '等待保险箱', { recovery: recoveryConfig({ wait: { enabled: true, minDays: 1000 } }) });
    await openLocked(env, vault.root);
    let info = await env.controller.info();
    assert.strictEqual(info.wait.enabled, true);
    assert.strictEqual(info.wait.minDays, 1000);
    assert.strictEqual(info.wait.maxDays, recovery.WAIT_MAX_DAYS);

    
    assert.strictEqual((await env.controller.startWait({ days: 999 })).code, 'invalid-days');
    assert.strictEqual((await env.controller.startWait({ days: recovery.WAIT_MAX_DAYS + 1 })).code, 'invalid-days');
    assert.strictEqual((await env.controller.startWait({ days: 1000.5 })).code, 'invalid-days');

    
    const started = await env.controller.startWait({ days: 1000 });
    assert.strictEqual(started.ok, true, started.message || '');
    assert.strictEqual(started.pending.mode, 'wait');
    assert.strictEqual(started.pending.totalMs, 1000 * DAY);
    assert.strictEqual(started.pending.remainingMs, 1000 * DAY);
    assert.strictEqual(env.manager.current, null);
    
    const again = await env.controller.startWait({ days: 1001 });
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.existing, true);
    assert.strictEqual(again.pending.totalMs, 1000 * DAY);
    assert.strictEqual(again.pending.elapsedMs, started.pending.elapsedMs);

    
    for (let d = 0; d < 364; d += 1) env.tick(DAY);
    const still = await env.controller.info();
    assert(still.pending && still.pending.matured === false, 'not matured before 1000 days');
    assert.strictEqual((await env.controller.completePending()).code, 'not-ready');
    assert.strictEqual(env.manager.current, null);

    
    for (const file of await walkFiles(env.stateDir)) await fsp.unlink(file);
    const serviceAfterUninstall = new recovery.RecoveryService({
      deviceBox: env.box,
      stateDir: env.stateDir,
      clock: env.clock,
      autoTimer: false,
      maxTickMs: 4000 * DAY,
      persistEvery: 1,
    });
    serviceAfterUninstall.start();
    env.service = serviceAfterUninstall;
    env.controller = createRecoveryController({ manager: env.manager, service: serviceAfterUninstall });
    const afterUninstall = await env.controller.info();
    assert.strictEqual(afterUninstall.pending, null, 'uninstall clears pending timer');
    assert.strictEqual((await env.controller.completePending()).code, 'no-pending');
    assert.strictEqual(env.manager.current, null);
    const restarted = await env.controller.startWait({ days: 1000 });
    assert.strictEqual(restarted.ok, true);
    assert.strictEqual(restarted.pending.elapsedMs, 0, 'new wait starts from zero after reinstall');
    assert.strictEqual(restarted.pending.remainingMs, 1000 * DAY);

    
    env.tick(1000 * DAY);
    const matured = await env.controller.info();
    assert(matured.pending && matured.pending.matured === true && matured.pending.remainingMs === 0);
    const done = await env.controller.completePending();
    assert.strictEqual(done.ok, true, done.message || '');
    assert.strictEqual(done.mode, 'wait');
    assert(env.manager.current, 'wait countdown unlocks');
    const read = await env.manager.current.readDoc(vault.chapterId);
    assert(read.content.includes('只有保险箱才知道的秘密'));

    
    const vault2 = await createVaultProject(env, '无等待保险箱', { recovery: recoveryConfig({ wait: { enabled: false } }) });
    await openLocked(env, vault2.root);
    const noWait = await env.controller.startWait({ days: 365 });
    assert.strictEqual(noWait.ok, false);
    assert.strictEqual(noWait.code, 'wait-disabled');
    
    const direct = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(direct.ok, true);
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testMonotonicCap() {
  console.log('--- 6. monotonic clock cap (sleep/hang jump) ---');
  const env = makeEnv(); 
  try {
    const vault = await createVaultProject(env, '跳变保险箱', { recovery: recoveryConfig({ wait: { enabled: false } }) });
    await openLocked(env, vault.root);
    const started = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 1, unit: 'hours' } });
    assert.strictEqual(started.ok, true);
    
    env.advance(30 * MINUTE);
    env.service.tick();
    const info = await env.controller.info();
    assert(info.pending.elapsedMs <= 2000, `elapsed should be capped at 2000ms, got ${info.pending.elapsedMs}`);
    assert(info.pending.remainingMs >= 60 * MINUTE - 2000, 'remaining still nearly 1 hour');
    
    const before = info.pending.elapsedMs;
    env.time.now -= 10 * DAY;
    env.service.tick();
    const info2 = await env.controller.info();
    assert(info2.pending.elapsedMs >= before, 'negative delta ignored');
    assert.strictEqual((await env.controller.completePending()).code, 'not-ready');
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testPasswordUnlockCancelsPending() {
  console.log('--- 7. normal password unlock cancels pending ---');
  const env = makeEnv({ maxTickMs: 400 * DAY });
  try {
    const vault = await createVaultProject(env, '取消保险箱', { recovery: recoveryConfig() });
    await openLocked(env, vault.root);
    const started = await env.controller.startWait({ days: 365 });
    assert.strictEqual(started.ok, true);
    env.tick(10 * DAY);
    assert((await env.controller.info()).pending, 'pending exists before password unlock');
    const unlocked = await env.manager.unlock(vault.password);
    assert.strictEqual(unlocked.type, 'vault');
    assert.strictEqual((await env.controller.info()).pending, null, 'password unlock cancels pending');
    assert.strictEqual(env.service.pending.size, 0, 'pending map empty');
    const stateFiles = await walkFiles(env.stateDir);
    assert(!stateFiles.some((f) => f.endsWith('.pending.enc')), 'pending state file removed');
    
    env.manager.lock('manual');
    assert.strictEqual((await env.controller.completePending()).code, 'no-pending');
    assert.strictEqual(env.manager.current, null);

    
    const restarted = await env.controller.startWait({ days: 365 });
    assert.strictEqual(restarted.pending.elapsedMs, 0);
    assert.strictEqual(restarted.pending.remainingMs, 365 * DAY);
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testTamperDeviceAndCopyDefenses() {
  console.log('--- 8. tamper / device binding / cross-vault copy defenses ---');
  const base = tmpDir('defense');
  const env = makeEnv({ base: path.join(base, 'a'), deviceId: 'pc-A', maxTickMs: 400 * DAY });
  try {
    const vault = await createVaultProject(env, '防御保险箱', { recovery: recoveryConfig({ wait: { enabled: true, minDays: 365 } }) });
    await openLocked(env, vault.root);
    const vaultId = (await env.controller.info()).vaultId;
    const configPath = path.join(vault.root, '.inkwell', 'recovery.enc');
    const originalRecovery = await fsp.readFile(configPath);

    
    const tampered = Buffer.from(originalRecovery);
    tampered[tampered.length - 1] ^= 0xff;
    await fsp.writeFile(configPath, tampered);
    let info = await env.controller.info();
    assert.strictEqual(info.available, false, 'tampered recovery config unavailable');
    assert(info.reason === 'device-mismatch' || info.reason === 'corrupt', `unexpected reason ${info.reason}`);
    assert.strictEqual((await env.controller.verifyAnswers({ answers: goodAnswers })).ok, false);
    assert.strictEqual((await env.controller.startWait({ days: 365 })).ok, false);
    assert.strictEqual(env.manager.current, null);
    
    const unlocked = await env.manager.unlock(vault.password);
    assert.strictEqual(unlocked.type, 'vault');
    env.manager.lock('manual');
    await fsp.writeFile(configPath, originalRecovery);

    
    const attackerEnv = makeEnv({ base: path.join(base, 'attacker'), deviceId: 'pc-A' });
    const attacker = await createVaultProject(attackerEnv, '攻击者保险箱', {
      recovery: recoveryConfig({
        questions: [
          { question: 'q1', answer: 'a1' },
          { question: 'q2', answer: 'a2' },
          { question: 'q3', answer: 'a3' },
        ],
      }),
    });
    const attackerRecovery = await fsp.readFile(path.join(attacker.root, '.inkwell', 'recovery.enc'));
    reactivate(env);
    await fsp.writeFile(configPath, attackerRecovery);
    await openLocked(env, vault.root);
    info = await env.controller.info();
    assert.strictEqual(info.available, false, 'swapped recovery.enc rejected');
    const swapped = await env.controller.verifyAnswers({ answers: ['a1', 'a2', 'a3'] });
    assert.strictEqual(swapped.ok, false, 'attacker answers cannot unlock victim vault');
    assert.strictEqual((await env.controller.startWait({ days: 365 })).ok, false);
    assert.strictEqual(env.manager.current, null);
    await fsp.writeFile(configPath, originalRecovery);

    
    await openLocked(env, vault.root);
    const first = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 5, unit: 'minutes' } });
    assert.strictEqual(first.ok, true);
    env.tick(1000);
    
    await fsp.writeFile(configPath, originalRecovery);
    await env.manager.unlock(vault.password); 
    env.manager.lock('manual');
    await openLocked(env, vault.root);
    const pending2 = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 5, unit: 'minutes' } });
    assert.strictEqual(pending2.ok, true);
    env.tick(1000);
    
    const header = JSON.parse(await fsp.readFile(path.join(vault.root, '.inkwell', 'vault.json'), 'utf8'));
    const mk = vaultCrypto.keyFromHeader(vault.password, header);
    const nextHeader = vaultCrypto.rewrapVaultHeader(header, 'changed password 456', mk, { newSalt: true });
    vaultCrypto.wipe(mk);
    await fsp.writeFile(path.join(vault.root, '.inkwell', 'vault.json'), JSON.stringify(nextHeader, null, 2));
    const afterChange = await env.controller.info();
    assert.strictEqual(afterChange.pending, null, 'password change/header rewrite invalidates pending');
    assert.strictEqual((await env.controller.completePending()).code, 'no-pending');
    assert.strictEqual(env.manager.current, null);

    
    const copiedRoot = path.join(base, 'other-pc', 'copy-vault');
    await fsp.cp(vault.root, copiedRoot, { recursive: true });
    const copiedState = path.join(base, 'other-pc', 'state');
    await fsp.cp(env.stateDir, copiedState, { recursive: true });
    
    await openLocked(env, vault.root);
    
    const started = await env.controller.verifyAnswers({ answers: goodAnswers, delay: { amount: 30, unit: 'minutes' } });
    assert.strictEqual(started.ok, true, `qa after header change: ${started.message || ''}`);
    await fsp.cp(env.stateDir, copiedState, { recursive: true });
    const otherEnv = makeEnv({
      base: path.join(base, 'other-pc'),
      deviceId: 'pc-B',
      stateDir: copiedState,
    });
    await fsp.cp(vault.root, copiedRoot, { recursive: true });
    await openLocked(otherEnv, copiedRoot);
    const otherInfo = await otherEnv.controller.info();
    assert.strictEqual(otherInfo.available, false, 'recovery config bound to original device');
    assert.strictEqual(otherInfo.reason, 'device-mismatch');
    assert.strictEqual(otherInfo.pending, null, 'pending state from another device rejected');
    assert.strictEqual((await otherEnv.controller.verifyAnswers({ answers: goodAnswers })).ok, false);
    assert.strictEqual((await otherEnv.controller.startWait({ days: 365 })).ok, false);
    const otherComplete = await otherEnv.controller.completePending();
    assert.strictEqual(otherComplete.ok, false, 'other device cannot complete pending');
    assert(['device-mismatch', 'no-pending'].includes(otherComplete.code), `unexpected code ${otherComplete.code}`);
    assert.strictEqual(otherEnv.manager.current, null);
    
    const otherUnlocked = await otherEnv.manager.unlock('changed password 456');
    assert.strictEqual(otherUnlocked.type, 'vault');
    reactivate(env);

    
    await openLocked(env, vault.root);
    env.service.cancelPending(vaultId);
    const started3 = await env.controller.startWait({ days: 365 });
    assert.strictEqual(started3.ok, true);
    env.tick(10 * DAY);
    const samePcCopy = path.join(env.base, 'vault-copy');
    await fsp.cp(vault.root, samePcCopy, { recursive: true });
    const copyManager = new WorkspaceManager({ settingsStore: env.settingsStore, send: () => {} });
    await copyManager.open(samePcCopy);
    const copyController = createRecoveryController({ manager: copyManager, service: env.service });
    const copyInfo = await copyController.info();
    assert.strictEqual(copyInfo.available, true, 'same-device copy can still read recovery config');
    assert.strictEqual(copyInfo.pending, null, 'pending countdown does not follow copied directory');
    assert.strictEqual((await copyController.completePending()).code, 'no-pending');
    
    const copyStart = await copyController.startWait({ days: 365 });
    assert.strictEqual(copyStart.ok, true);
    assert.strictEqual(copyStart.pending.elapsedMs, 0);

    
    env.service.stop();
    for (const file of await walkFiles(env.stateDir)) {
      if (file.endsWith('.pending.enc')) {
        const data = await fsp.readFile(file);
        data[data.length - 1] ^= 0xff;
        await fsp.writeFile(file, data);
      }
    }
    const serviceTampered = new recovery.RecoveryService({
      deviceBox: env.box,
      stateDir: env.stateDir,
      clock: env.clock,
      autoTimer: false,
      maxTickMs: env.maxTickMs,
      persistEvery: 1,
    });
    await openLocked(env, vault.root);
    env.service = serviceTampered;
    env.controller = createRecoveryController({ manager: env.manager, service: serviceTampered });
    assert.strictEqual((await env.controller.info()).pending, null, 'tampered pending state discarded');
    assert.strictEqual((await env.controller.completePending()).code, 'no-pending');
    assert.strictEqual(env.manager.current, null);
  } finally {
    recovery.resetRecovery();
    await removeDir(base);
  }
}

async function testConfigureRemoveAndBackup() {
  console.log('--- 9. configure/remove recovery + backup/restore compatibility ---');
  const env = makeEnv({ maxTickMs: 400 * DAY });
  try {
    
    const plainVault = await createVaultProject(env, '无找回保险箱', { recovery: null });
    await openLocked(env, plainVault.root);
    let info = await env.controller.info();
    assert.strictEqual(info.configured, false);
    assert.strictEqual(info.reason, 'not-configured');
    assert.strictEqual((await env.controller.verifyAnswers({ answers: goodAnswers })).ok, false);
    assert.strictEqual((await env.controller.startWait({ days: 365 })).ok, false);
    
    const lockedCfg = await env.controller.configure(recoveryConfig());
    assert.strictEqual(lockedCfg.ok, false);
    assert.strictEqual(lockedCfg.code, 'vault-locked');
    
    await env.manager.unlock(plainVault.password);
    const configured = await env.controller.configure(recoveryConfig());
    assert.strictEqual(configured.ok, true, configured.message || '');
    assert.strictEqual(configured.info.configured, true);
    assert(fs.existsSync(path.join(plainVault.root, '.inkwell', 'recovery.enc')));
    
    assert.strictEqual(configured.info.pending, null);
    assert(!(await walkFiles(env.stateDir)).some((f) => f.endsWith('.pending.enc')), 'config does not create pending');

    
    const updatedCfg = recoveryConfig({
      questions: [
        { question: '新问题一？', answer: '新答案一' },
        { question: '新问题二？', answer: '新答案二' },
        { question: '新问题三？', answer: '新答案三' },
      ],
      wait: { enabled: false },
    });
    const updated = await env.controller.configure(updatedCfg);
    assert.strictEqual(updated.ok, true, updated.message || '');
    assert.deepStrictEqual(updated.info.questions, ['新问题一？', '新问题二？', '新问题三？']);
    assert.strictEqual(updated.info.wait.enabled, false);

    
    const backupParent = path.join(env.base, 'backups');
    const backup = await env.manager.current.backupTo(backupParent);
    assert.strictEqual(backup.verified, true, 'vault backup with recovery verifies');
    assert(fs.existsSync(path.join(backup.path, '.inkwell', 'recovery.enc')), 'backup includes device-sealed recovery config');
    const check = await backupService.verifyBackup(backup.path, { password: plainVault.password });
    assert.strictEqual(check.ok, true, `backup verify with password: ${check.errors.join(';')}`);
    
    const restoredInfo = await backupService.restoreBackupTo(backup.path, {
      targetParent: path.join(env.base, 'restored'),
      name: '恢复的保险箱',
      password: plainVault.password,
    });
    
    const roManager2 = new WorkspaceManager({ settingsStore: env.settingsStore, send: () => {} });
    const roOpen = await roManager2.openReadOnly(restoredInfo.path, { password: plainVault.password });
    assert.strictEqual(roOpen.type, 'vault');
    assert.strictEqual(roOpen.readOnly, true);
    const roController = createRecoveryController({ manager: roManager2, service: env.service });
    const roInfo = await roController.info();
    assert.strictEqual(roInfo.configured, true, 'restored backup keeps recovery config on same device');
    const roCfg = await roController.configure(recoveryConfig());
    assert.strictEqual(roCfg.ok, false);
    assert.strictEqual(roCfg.code, 'read-only');
    roManager2.close();

    
    await openLocked(env, plainVault.root);
    const oldAnswers = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(oldAnswers.ok, false);
    const newAnswers = await env.controller.verifyAnswers({ answers: ['新答案一', '新答案二', '新答案三'] });
    assert.strictEqual(newAnswers.ok, true, newAnswers.message || '');
    assert.strictEqual(newAnswers.unlocked, true);
    const removed = await env.controller.configure({ enabled: false });
    assert.strictEqual(removed.ok, true, removed.message || '');
    assert.strictEqual(removed.info.configured, false);
    assert(!fs.existsSync(path.join(plainVault.root, '.inkwell', 'recovery.enc')));
    env.manager.lock('manual');
    assert.strictEqual((await env.controller.verifyAnswers({ answers: ['新答案一', '新答案二', '新答案三'] })).ok, false);
    
    const stillOk = await env.manager.unlock(plainVault.password);
    assert.strictEqual(stillOk.type, 'vault');
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testDeviceUnavailableFailClosed() {
  console.log('--- 10. device unavailable -> fail closed ---');
  const base = tmpDir('nodevice');
  const env = makeEnv({ base: path.join(base, 'a'), deviceBox: null });
  try {
    
    let deviceErr = null;
    try {
      await createVaultProject(env, '无设备保险箱', { recovery: recoveryConfig() });
    } catch (err) {
      deviceErr = err;
    }
    assert(deviceErr && deviceErr.code === 'device-unavailable', 'create with recovery rejected without device box');
    const leftovers = await walkFiles(path.join(env.base, 'vaults'));
    assert.strictEqual(leftovers.length, 0, 'failed creation leaves no partial folder');

    
    const vault = await createVaultProject(env, '纯密码保险箱', { recovery: null });
    await openLocked(env, vault.root);
    const info = await env.controller.info();
    assert.strictEqual(info.supported, false);
    assert.strictEqual(info.configured, false);
    assert.strictEqual(info.reason, 'device-unavailable');
    const v = await env.controller.verifyAnswers({ answers: goodAnswers });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.code, 'device-unavailable');
    const w = await env.controller.startWait({ days: 365 });
    assert.strictEqual(w.ok, false);
    assert.strictEqual(w.code, 'device-unavailable');
    
    const unlocked = await env.manager.unlock(vault.password);
    assert.strictEqual(unlocked.type, 'vault');
    
    const cfg = await env.controller.configure(recoveryConfig());
    assert.strictEqual(cfg.ok, false);
    assert.strictEqual(cfg.code, 'device-unavailable');
  } finally {
    recovery.resetRecovery();
    await removeDir(base);
  }
}

async function testNoRecoveryPlainNoCountdown() {
  console.log('--- 11. wait max 3650 days / default 365 accepted ---');
  const env = makeEnv({ maxTickMs: 4000 * DAY });
  try {
    const vault = await createVaultProject(env, '最长等待保险箱', {
      recovery: recoveryConfig({ wait: { enabled: true, minDays: 3650 } }),
    });
    await openLocked(env, vault.root);
    const started = await env.controller.startWait({ days: 3650 });
    assert.strictEqual(started.ok, true, started.message || '');
    assert.strictEqual(started.pending.totalMs, 3650 * DAY);
    const again = await env.controller.startWait({ days: 3650 });
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.existing, true, 'existing pending returns as-is');
    assert.strictEqual((await env.controller.startWait({ days: recovery.WAIT_MAX_DAYS + 1 })).code, 'invalid-days');
    
    const stateFiles = await walkFiles(env.stateDir);
    assert(stateFiles.some((f) => f.endsWith('.pending.enc')));
    assertNoKeyLeak(stateFiles, [...goodAnswers, 'correct horse battery']);
  } finally {
    recovery.resetRecovery();
    await removeDir(env.base);
  }
}

async function testNetworkClockAnchor() {
  console.log('--- 12. network clock anchors elapsed time ---');
  let mono = 0;
  const svc = new recovery.RecoveryService({ clock: () => mono, autoTimer: false, maxTickMs: 1000 });
  svc.ensureLoaded();
  const rec = {
    version: 1,
    vaultId: 'net',
    root: process.cwd(),
    mode: 'wait',
    targetMs: 10 * DAY,
    elapsedMs: 0,
    anchorEpochMs: 1_700_000_000_000,
    anchorTrusted: true,
    createdAt: '',
    updatedAt: '',
  };
  svc.pending.set('net', rec);
  svc.networkNowMs = 1_700_000_000_000;
  svc.networkMonoAtSync = mono;
  mono += 1000;
  svc.tick(mono);
  assert.strictEqual(rec.elapsedMs, 1000, 'runtime fallback accumulates');
  
  svc.networkNowMs += 3 * DAY;
  svc.networkMonoAtSync = mono;
  mono += 1000;
  svc.tick(mono);
  assert.strictEqual(rec.elapsedMs, 3 * DAY + 1000, 'network time jumps ahead');
  
  svc.networkNowMs -= 5 * DAY;
  svc.networkMonoAtSync = mono;
  mono += 1000;
  svc.tick(mono);
  assert(rec.elapsedMs >= 3 * DAY + 1000, 'elapsed never decreases');
}

(async () => {
  await testCryptoEnvelope();
  await testSetupAndImmediateUnlock();
  await testRateLimitAndImmediateAfterPenalty();
  await testQaDelayCountdown();
  await testWaitModeAndUninstallReset();
  await testMonotonicCap();
  await testPasswordUnlockCancelsPending();
  await testTamperDeviceAndCopyDefenses();
  await testConfigureRemoveAndBackup();
  await testDeviceUnavailableFailClosed();
  await testNoRecoveryPlainNoCountdown();
  await testNetworkClockAnchor();
  console.log('ALL RECOVERY TESTS PASSED');
})().catch((err) => {
  console.error('RECOVERY TEST FAILED', err);
  process.exit(1);
});
