'use strict';



const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const vaultCrypto = require('./crypto');
const { atomicWriteFile } = require('./util');

const RECOVERY_REL = path.join('.inkwell', 'recovery.enc');
const RECOVERY_VERSION = 1;
const ANSWER_KDF = { name: 'scrypt', N: 1 << 16, r: 8, p: 1 };
const DAY_MS = 24 * 60 * 60 * 1000;
const WAIT_DEFAULT_DAYS = 365;
const WAIT_MIN_DAYS = 1;

const WAIT_MAX_DAYS = Math.floor(Number.MAX_SAFE_INTEGER / DAY_MS);

const FORCE_UNLOCK_DAYS = 365;
const QA_DELAY_UNITS = {
  minutes: 60 * 1000,
  hours: 60 * 60 * 1000,
  days: DAY_MS,
};
const MIN_QA_DELAY_MS = 60 * 1000;
const MAX_QA_DELAY_MS = WAIT_MAX_DAYS * DAY_MS;
const PENALTY_SCHEDULE_MS = [0, 0, 5000, 15000, 60000, 300000, 900000, 1800000, 3600000];
const STATE_VERSION = 1;
const NETWORK_CLOCK_MAX_AGE_MS = 10 * 60 * 1000;

class RecoveryError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'RecoveryError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function nowIso() {
  return new Date().toISOString();
}

function answerAad(vaultId) {
  return `recovery-answers:${vaultId || ''}`;
}

function waitAad(vaultId) {
  return `recovery-wait:${vaultId || ''}`;
}

function grantAad(vaultId) {
  return `recovery-grant:${vaultId || ''}`;
}

function normalizeAnswer(value) {
  return String(value === undefined || value === null ? '' : value)
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizeQuestion(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function validateRecoveryConfig(input) {
  if (!input || typeof input !== 'object') {
    throw new RecoveryError('invalid-config', '请填写 3 个安全问题与答案');
  }
  const list = Array.isArray(input.questions) ? input.questions : [];
  if (list.length !== 3) {
    throw new RecoveryError('invalid-config', '需要填写 3 个安全问题及答案');
  }
  const questions = list.map((item, index) => {
    const question = normalizeQuestion(item && item.question);
    const rawAnswer = normalizeAnswer(item && item.answer);
    if (!question) throw new RecoveryError('invalid-config', `第 ${index + 1} 个安全问题不能为空`);
    if (!rawAnswer) throw new RecoveryError('invalid-config', `第 ${index + 1} 个安全问题的答案不能为空`);
    if ([...rawAnswer].length > 120) {
      throw new RecoveryError('invalid-config', `第 ${index + 1} 个答案过长（最多 120 个字符）`);
    }
    return { question, answer: rawAnswer };
  });
  const highSecurity = input.highSecurity === true;
  const waitIn = input.wait && typeof input.wait === 'object' ? input.wait : {};
  
  const waitEnabled = waitIn.enabled === true && !highSecurity;
  let minDays = WAIT_DEFAULT_DAYS;
  if (waitIn.minDays !== undefined && waitIn.minDays !== null && waitIn.minDays !== '') {
    const n = Number(waitIn.minDays);
    if (!Number.isInteger(n) || n < WAIT_MIN_DAYS || n > WAIT_MAX_DAYS) {
      throw new RecoveryError(
        'invalid-config',
        `不回答时的等待天数须为 ${WAIT_MIN_DAYS} 以上的整数`
      );
    }
    minDays = n;
  } else if (waitEnabled) {
    minDays = WAIT_DEFAULT_DAYS;
  }
  
  const forceUnlock =
    !highSecurity && input.forceUnlock !== false && !(waitEnabled && minDays < FORCE_UNLOCK_DAYS);
  return {
    questions,
    highSecurity,
    forceUnlock,
    forceDays: FORCE_UNLOCK_DAYS,
    wait: {
      enabled: waitEnabled,
      minDays,
      maxDays: WAIT_MAX_DAYS,
      defaultDays: minDays,
    },
  };
}

function validateDelay(delay) {
  if (!delay || typeof delay !== 'object') {
    throw new RecoveryError('invalid-delay', '请选择倒数时长');
  }
  const amount = Number(delay.amount);
  const unit = String(delay.unit || '');
  const unitMs = QA_DELAY_UNITS[unit];
  if (!Number.isInteger(amount) || amount < 1 || !unitMs) {
    throw new RecoveryError('invalid-delay', '倒数时长必须是正整数（分钟 / 小时 / 天）');
  }
  const ms = amount * unitMs;
  if (!Number.isSafeInteger(ms) || ms < MIN_QA_DELAY_MS || ms > MAX_QA_DELAY_MS) {
    throw new RecoveryError('invalid-delay', '倒数时长需在 1 分钟到系统允许的上限之间');
  }
  return ms;
}

function validateWaitDays(days, waitCfg, { force = false } = {}) {
  const n = Number(days);
  if (!Number.isInteger(n)) {
    throw new RecoveryError('invalid-days', '等待天数必须是整数');
  }
  if (force) {
    if (n !== FORCE_UNLOCK_DAYS) {
      throw new RecoveryError('invalid-days', `强制解锁固定等待 ${FORCE_UNLOCK_DAYS} 天`);
    }
    return n;
  }
  const minDays = Math.max(WAIT_MIN_DAYS, Number(waitCfg?.minDays) || WAIT_DEFAULT_DAYS);
  const maxDays = Math.max(minDays, Math.min(WAIT_MAX_DAYS, Number(waitCfg?.maxDays) || WAIT_MAX_DAYS));
  if (n < minDays || n > maxDays) {
    throw new RecoveryError('invalid-days', `等待天数需在 ${minDays}–${maxDays} 天之间`);
  }
  return n;
}

function deriveAnswerKey(answers, saltBase64, kdf) {
  const options = vaultCrypto.scryptOptions(kdf?.N, kdf?.r, kdf?.p);
  const joined = (Array.isArray(answers) ? answers : [])
    .map((value, index) => `${index}:${normalizeAnswer(value)}`)
    .join('\u001f');
  try {
    return crypto.scryptSync(joined, Buffer.from(saltBase64, 'base64'), 32, options);
  } finally {
    
  }
}





let activeService = null;

function requireDeviceBox(service) {
  const box = service?.deviceBox;
  if (!box || typeof box.seal !== 'function' || typeof box.unseal !== 'function') {
    throw new RecoveryError(
      'device-unavailable',
      '本机系统加密不可用，无法使用或设置本机密码找回（仍可使用密码解锁）'
    );
  }
  return box;
}

function sealJson(service, value) {
  const box = requireDeviceBox(service);
  const text = JSON.stringify(value);
  let sealed;
  try {
    sealed = box.seal(text);
  } catch (err) {
    throw new RecoveryError('device-unavailable', `本机系统加密失败：${err?.message || err}`);
  }
  if (!Buffer.isBuffer(sealed)) sealed = Buffer.from(sealed);
  if (!sealed.length) throw new RecoveryError('device-unavailable', '本机系统加密返回空数据');
  return sealed;
}

function unsealJson(service, buffer) {
  const box = requireDeviceBox(service);
  try {
    const text = box.unseal(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
    return JSON.parse(String(text));
  } catch (_) {
    const err = new RecoveryError(
      'device-mismatch',
      '无法在本机解密找回/倒数信息：可能被复制到了其它设备或 Windows 账户，或文件已损坏'
    );
    throw err;
  }
}

function fileExistsSync(file) {
  try {
    return fs.existsSync(file);
  } catch (_) {
    return false;
  }
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
  } catch (_) {
    
  }
}

function sameRoot(a, b) {
  if (!a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function safeFileKey(vaultId) {
  const raw = String(vaultId || 'vault');
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'vault';
  return safe;
}

class RecoveryService {
  constructor(options = {}) {
    this.deviceBox = options.deviceBox || null;
    this.stateDir = options.stateDir ? path.resolve(options.stateDir) : '';
    this.clock =
      typeof options.clock === 'function'
        ? options.clock
        : () => Number(process.hrtime.bigint() / 1000000n);
    this.maxTickMs =
      Number.isFinite(options.maxTickMs) && options.maxTickMs > 0 ? options.maxTickMs : 2000;
    this.persistEvery =
      Number.isInteger(options.persistEvery) && options.persistEvery > 0 ? options.persistEvery : 5;
    this.autoTimer = options.autoTimer !== false;
    this.timerInterval =
      Number.isFinite(options.timerInterval) && options.timerInterval >= 100 ? options.timerInterval : 1000;
    this.timer = null;
    this.loaded = false;
    this.pending = new Map();
    this.attempts = new Map();
    this.lastMono = null;
    this.tickCount = 0;
    this.networkClock = typeof options.networkClock === 'function' ? options.networkClock : null;
    this.networkNowMs = null;
    this.networkMonoAtSync = null;
    this.lastNetworkQueryMono = null;
    this.networkSyncing = false;
  }

  get deviceKind() {
    return this.deviceBox?.kind || '';
  }

  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    this.lastMono = this.clock();
    if (!this.stateDir || !this.deviceBox) return;
    try {
      fs.mkdirSync(this.stateDir, { recursive: true });
    } catch (_) {
      return;
    }
    let names = [];
    try {
      names = fs.readdirSync(this.stateDir);
    } catch (_) {
      return;
    }
    for (const name of names) {
      const file = path.join(this.stateDir, name);
      if (name.endsWith('.pending.enc')) {
        try {
          const rec = unsealJson(this, fs.readFileSync(file));
          if (
            rec &&
            rec.version === STATE_VERSION &&
            typeof rec.vaultId === 'string' &&
            typeof rec.root === 'string' &&
            (rec.mode === 'qa' || rec.mode === 'wait') &&
            Number.isFinite(rec.targetMs) &&
            rec.targetMs > 0 &&
            Number.isFinite(rec.elapsedMs) &&
            rec.elapsedMs >= 0 &&
            typeof rec.grantKey === 'string' &&
            Buffer.from(rec.grantKey, 'base64').length === 32 &&
            rec.grantWrap &&
            typeof rec.grantWrap === 'object' &&
            typeof rec.grantWrap.iv === 'string' &&
            typeof rec.grantWrap.tag === 'string' &&
            typeof rec.grantWrap.data === 'string' &&
            typeof rec.headerHash === 'string'
          ) {
            rec.elapsedMs = Math.min(rec.elapsedMs, rec.targetMs);
            if (!Number.isFinite(rec.anchorEpochMs) || rec.anchorEpochMs <= 0) {
              
              rec.anchorEpochMs = Date.now() - rec.elapsedMs;
              rec.anchorTrusted = false;
            }
            this.pending.set(rec.vaultId, rec);
          } else {
            unlinkQuiet(file);
          }
        } catch (_) {
          
          unlinkQuiet(file);
        }
      } else if (name.endsWith('.attempts.enc')) {
        try {
          const rec = unsealJson(this, fs.readFileSync(file));
          if (rec && rec.version === STATE_VERSION && typeof rec.vaultId === 'string') {
            this.attempts.set(rec.vaultId, {
              version: STATE_VERSION,
              vaultId: rec.vaultId,
              failures: Math.max(0, Math.floor(Number(rec.failures) || 0)),
              penaltyRemainingMs: Math.max(0, Number(rec.penaltyRemainingMs) || 0),
              blocked: Math.max(0, Math.floor(Number(rec.blocked) || 0)),
              updatedAt: rec.updatedAt || nowIso(),
            });
          } else {
            unlinkQuiet(file);
          }
        } catch (_) {
          unlinkQuiet(file);
        }
      }
    }
  }

  pendingFile(vaultId) {
    return path.join(this.stateDir, `${safeFileKey(vaultId)}.pending.enc`);
  }

  attemptsFile(vaultId) {
    return path.join(this.stateDir, `${safeFileKey(vaultId)}.attempts.enc`);
  }

  persistPending(rec) {
    if (!this.stateDir) throw new RecoveryError('state-dir-missing', '找回倒数状态目录不可用');
    const sealed = sealJson(this, rec);
    atomicWriteFileSyncSafe(this.pendingFile(rec.vaultId), sealed);
  }

  persistAttempts(rec) {
    if (!this.stateDir) return;
    try {
      atomicWriteFileSyncSafe(this.attemptsFile(rec.vaultId), sealJson(this, rec));
    } catch (_) {
      
    }
  }

  start() {
    this.ensureLoaded();
    this.lastMono = this.clock();
    if (this.autoTimer && !this.timer) {
      this.timer = setInterval(() => {
        try {
          this.tick();
        } catch (_) {
          
        }
      }, this.timerInterval);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    }
    return this;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.flush();
    } catch (_) {
      
    }
  }

  
  currentNetworkNow(mono = this.clock()) {
    if (!Number.isFinite(this.networkNowMs)) return null;
    const base = Number(this.networkMonoAtSync);
    const drift = Number.isFinite(base) ? Math.max(0, Number(mono) - base) : 0;
    return this.networkNowMs + drift;
  }

  
  maybeSyncNetworkTime(force = false) {
    if (typeof this.networkClock !== 'function' || this.networkSyncing) return;
    const mono = this.clock();
    if (
      !force &&
      this.lastNetworkQueryMono !== null &&
      mono - this.lastNetworkQueryMono < NETWORK_CLOCK_MAX_AGE_MS
    ) {
      return;
    }
    this.networkSyncing = true;
    this.lastNetworkQueryMono = mono;
    Promise.resolve()
      .then(() => this.networkClock())
      .then((value) => {
        const ms = Number(value);
        if (!Number.isFinite(ms) || ms <= 0) return;
        this.networkNowMs = ms;
        this.networkMonoAtSync = this.clock();
        this.tick();
      })
      .catch(() => {})
      .finally(() => {
        this.networkSyncing = false;
      });
  }

  tick(now = this.clock()) {
    this.ensureLoaded();
    if (this.pending.size) this.maybeSyncNetworkTime();
    const current = Number(now);
    if (!Number.isFinite(current)) return;
    let delta = 0;
    if (this.lastMono === null) {
      this.lastMono = current;
    } else {
      const raw = current - this.lastMono;
      this.lastMono = current;
      
      delta = Math.max(0, Math.min(Number.isFinite(raw) ? raw : 0, this.maxTickMs));
    }
    const netNow = this.currentNetworkNow(current);
    let changed = false;
    for (const rec of this.pending.values()) {
      if (delta && rec.elapsedMs < rec.targetMs) {
        rec.elapsedMs = Math.min(rec.targetMs, rec.elapsedMs + delta);
        rec.updatedAt = nowIso();
        changed = true;
      }
      if (netNow) {
        
        if (rec.anchorTrusted !== true) {
          rec.anchorEpochMs = netNow - rec.elapsedMs;
          rec.anchorTrusted = true;
          changed = true;
        }
        const wallElapsed = Math.max(0, netNow - rec.anchorEpochMs);
        if (wallElapsed > rec.elapsedMs) {
          rec.elapsedMs = Math.min(rec.targetMs, wallElapsed);
          rec.updatedAt = nowIso();
          changed = true;
        }
      }
    }
    for (const att of this.attempts.values()) {
      if (att.penaltyRemainingMs > 0 && delta) {
        att.penaltyRemainingMs = Math.max(0, att.penaltyRemainingMs - delta);
        att.updatedAt = nowIso();
        changed = true;
      }
    }
    this.tickCount += 1;
    if (changed && this.tickCount % this.persistEvery === 0) {
      this.flush();
    }
  }

  flush() {
    this.ensureLoaded();
    if (!this.stateDir || !this.deviceBox) return;
    for (const rec of this.pending.values()) {
      try {
        this.persistPending(rec);
      } catch (_) {
        
      }
    }
    for (const att of this.attempts.values()) {
      try {
        atomicWriteFileSyncSafe(this.attemptsFile(att.vaultId), sealJson(this, att));
      } catch (_) {
        
      }
    }
  }

  publicPending(rec) {
    const remaining = Math.max(0, rec.targetMs - rec.elapsedMs);
    return {
      active: true,
      vaultId: rec.vaultId,
      root: rec.root,
      mode: rec.mode,
      totalMs: rec.targetMs,
      elapsedMs: rec.elapsedMs,
      remainingMs: remaining,
      matured: remaining <= 0,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      clockSource: rec.anchorTrusted === true && Number.isFinite(this.networkNowMs) ? 'network' : 'runtime',
    };
  }

  status({ root, vaultId, headerHash }) {
    this.ensureLoaded();
    this.tick();
    const rec = this.pending.get(vaultId);
    if (!rec) return null;
    if (!sameRoot(rec.root, root)) return null;
    if (headerHash && rec.headerHash !== headerHash) {
      this.cancelPending(vaultId);
      return null;
    }
    return this.publicPending(rec);
  }

  startPending({ root, vaultId, headerHash, mode, targetMs, grantKey, grantWrap, replace = false }) {
    this.ensureLoaded();
    if (!root || !vaultId) throw new RecoveryError('invalid-target', '缺少保险箱标识');
    if (mode !== 'qa' && mode !== 'wait') throw new RecoveryError('invalid-mode', '找回模式无效');
    if (!Number.isFinite(targetMs) || targetMs <= 0) {
      throw new RecoveryError('invalid-delay', '倒数时长无效');
    }
    if (
      typeof grantKey !== 'string' ||
      !grantKey ||
      Buffer.from(grantKey, 'base64').length !== 32 ||
      !grantWrap ||
      typeof grantWrap !== 'object' ||
      typeof grantWrap.iv !== 'string' ||
      typeof grantWrap.tag !== 'string' ||
      typeof grantWrap.data !== 'string'
    ) {
      throw new RecoveryError('invalid-key', '保险箱密钥无效');
    }
    const existing = this.pending.get(vaultId);
    if (existing && !replace && sameRoot(existing.root, root)) {
      return { pending: this.publicPending(existing), existing: true };
    }
    const netNow = this.currentNetworkNow();
    const rec = {
      version: STATE_VERSION,
      vaultId,
      root: path.resolve(root),
      mode,
      targetMs: Math.round(targetMs),
      elapsedMs: 0,
      anchorEpochMs: netNow || Date.now(),
      anchorTrusted: Boolean(netNow),
      createdAt: nowIso(),
      updatedAt: nowIso(),
      headerHash: String(headerHash || ''),
      grantKey: Buffer.from(grantKey, 'base64').toString('base64'),
      grantWrap: { iv: grantWrap.iv, tag: grantWrap.tag, data: grantWrap.data },
    };
    this.persistPending(rec);
    this.pending.set(vaultId, rec);
    this.maybeSyncNetworkTime(true);
    return { pending: this.publicPending(rec), existing: false };
  }

  complete({ root, vaultId, headerHash }) {
    this.ensureLoaded();
    this.tick();
    const rec = this.pending.get(vaultId);
    if (!rec || !sameRoot(rec.root, root)) {
      throw new RecoveryError('no-pending', '当前保险箱没有进行中的找回倒数');
    }
    if (headerHash && rec.headerHash !== headerHash) {
      this.cancelPending(vaultId);
      throw new RecoveryError('pending-invalid', '保险箱状态已变更，找回倒数已重置');
    }
    const remaining = Math.max(0, rec.targetMs - rec.elapsedMs);
    if (remaining > 0) {
      throw new RecoveryError('recovery-not-ready', `倒数尚未完成，还需等待 ${formatDuration(remaining)}`, {
        remainingMs: remaining,
      });
    }
    const grantKeyBuf = Buffer.from(rec.grantKey, 'base64');
    const validGrant =
      grantKeyBuf.length === 32 &&
      rec.grantWrap &&
      typeof rec.grantWrap === 'object' &&
      typeof rec.grantWrap.iv === 'string' &&
      typeof rec.grantWrap.tag === 'string' &&
      typeof rec.grantWrap.data === 'string';
    vaultCrypto.wipe(grantKeyBuf);
    if (!validGrant) {
      this.cancelPending(vaultId);
      throw new RecoveryError('pending-invalid', '找回状态损坏，已重置');
    }
    
    
    return {
      grantKey: rec.grantKey,
      grantWrap: rec.grantWrap,
      mode: rec.mode,
      totalMs: rec.targetMs,
      elapsedMs: rec.elapsedMs,
    };
  }

  cancelPending(vaultId) {
    this.ensureLoaded();
    const rec = this.pending.get(vaultId);
    this.pending.delete(vaultId);
    if (this.stateDir) unlinkQuiet(this.pendingFile(vaultId));
    return Boolean(rec);
  }

  penaltyRemaining(vaultId) {
    this.ensureLoaded();
    this.tick();
    const att = this.attempts.get(vaultId);
    return Math.max(0, Math.ceil(Number(att?.penaltyRemainingMs) || 0));
  }

  recordAnswerFailure(vaultId) {
    this.ensureLoaded();
    const att = this.attempts.get(vaultId) || {
      version: STATE_VERSION,
      vaultId,
      failures: 0,
      penaltyRemainingMs: 0,
      blocked: 0,
      updatedAt: nowIso(),
    };
    att.failures += 1;
    att.blocked = Math.max(0, Number(att.blocked) || 0) + 1;
    const idx = Math.min(att.failures - 1, PENALTY_SCHEDULE_MS.length - 1);
    att.penaltyRemainingMs = PENALTY_SCHEDULE_MS[Math.max(0, idx)] || 0;
    att.updatedAt = nowIso();
    this.attempts.set(vaultId, att);
    this.persistAttempts(att);
    return { failures: att.failures, retryAfterMs: att.penaltyRemainingMs };
  }

  
  recordBlockedAttempt(vaultId) {
    if (!vaultId) return 0;
    this.ensureLoaded();
    const att = this.attempts.get(vaultId) || {
      version: STATE_VERSION,
      vaultId,
      failures: 0,
      penaltyRemainingMs: 0,
      blocked: 0,
      updatedAt: nowIso(),
    };
    att.blocked = Math.max(0, Number(att.blocked) || 0) + 1;
    att.updatedAt = nowIso();
    this.attempts.set(vaultId, att);
    this.persistAttempts(att);
    return att.blocked;
  }

  blockedAttempts(vaultId) {
    this.ensureLoaded();
    return Math.max(0, Math.floor(Number(this.attempts.get(vaultId)?.blocked) || 0));
  }

  recordAnswerSuccess(vaultId) {
    this.ensureLoaded();
    const att = this.attempts.get(vaultId);
    if (!att) return;
    
    att.failures = 0;
    att.penaltyRemainingMs = 0;
    att.updatedAt = nowIso();
    this.persistAttempts(att);
  }

  onVaultUnlocked(vaultId) {
    if (!vaultId) return;
    this.ensureLoaded();
    this.cancelPending(vaultId);
    this.recordAnswerSuccess(vaultId);
  }
}

function atomicWriteFileSyncSafe(file, buffer) {
  
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, buffer);
  try {
    fs.renameSync(tmp, file);
  } catch (_) {
    try {
      fs.unlinkSync(file);
    } catch (_) {
      
    }
    fs.renameSync(tmp, file);
  }
}

function formatDuration(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days} 天 ${hours} 小时 ${minutes} 分`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

function configureRecovery(options = {}) {
  if (activeService) {
    try {
      activeService.stop();
    } catch (_) {
      
    }
  }
  activeService = new RecoveryService(options);
  if (options.autoStart !== false) activeService.start();
  return activeService;
}

function resetRecovery() {
  if (activeService) {
    try {
      activeService.stop();
    } catch (_) {
      
    }
  }
  activeService = null;
}

function getRecoveryService() {
  return activeService;
}

function ensureService(service) {
  const svc = service || activeService;
  if (!svc) {
    throw new RecoveryError('device-unavailable', '本机恢复服务未初始化');
  }
  svc.ensureLoaded();
  return svc;
}





function recoveryPath(root) {
  return path.join(root, RECOVERY_REL);
}

function readRecoveryPayload(root, vaultId, service) {
  const svc = ensureService(service);
  if (!svc.deviceBox) return { status: 'device-unavailable' };
  const file = recoveryPath(root);
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 'missing' };
    return { status: 'corrupt' };
  }
  let payload;
  try {
    payload = unsealJson(svc, raw);
  } catch (_) {
    return { status: 'device-mismatch' };
  }
  if (
    !payload ||
    payload.version !== RECOVERY_VERSION ||
    typeof payload.vaultId !== 'string' ||
    !Array.isArray(payload.questions) ||
    payload.questions.length !== 3 ||
    !payload.answerWrap ||
    !payload.kdf
  ) {
    return { status: 'corrupt' };
  }
  if (vaultId && payload.vaultId !== vaultId) return { status: 'invalid' };
  return { status: 'ok', payload };
}

async function setupRecovery(root, { vaultId, keyHandle, broker, config, service } = {}) {
  const svc = ensureService(service);
  if (!root || !vaultId) throw new RecoveryError('invalid-target', '缺少保险箱标识');
  if (!keyHandle || !broker) {
    throw new RecoveryError('invalid-key', '保险箱主密钥无效');
  }
  requireDeviceBox(svc);
  const normalized = validateRecoveryConfig(config);
  const existing = readRecoveryPayload(root, vaultId, svc);
  const createdAt =
    existing.status === 'ok' && existing.payload?.createdAt ? existing.payload.createdAt : nowIso();
  const salt = crypto.randomBytes(32).toString('base64');
  const kdf = { ...ANSWER_KDF, salt };
  const answerKey = deriveAnswerKey(
    normalized.questions.map((q) => q.answer),
    salt,
    kdf
  );
  let answerWrap;
  try {
    answerWrap = await broker.wrapHandleWithKey(keyHandle, answerKey, answerAad(vaultId));
  } finally {
    vaultCrypto.wipe(answerKey);
  }
  const waitKey = normalized.wait.enabled || normalized.forceUnlock ? crypto.randomBytes(32) : null;
  let waitWrap = null;
  const waitKeyB64 = waitKey ? waitKey.toString('base64') : null;
  if (waitKey) {
    try {
      waitWrap = await broker.wrapHandleWithKey(keyHandle, waitKey, waitAad(vaultId));
    } finally {
      vaultCrypto.wipe(waitKey);
    }
  }
  const payload = {
    version: RECOVERY_VERSION,
    vaultId,
    createdAt,
    updatedAt: nowIso(),
    kdf,
    highSecurity: normalized.highSecurity === true,
    questions: normalized.questions.map((q) => ({ question: q.question })),
    answerWrap,
    wait: normalized.wait,
    forceUnlock: normalized.forceUnlock === true,
    waitKey: waitKeyB64,
    waitWrap,
  };
  const sealed = sealJson(svc, payload);
  atomicWriteFileSyncSafe(recoveryPath(root), sealed);
  
  svc.cancelPending(vaultId);
  svc.recordAnswerSuccess(vaultId);
  return {
    configured: true,
    questions: payload.questions.map((q) => ({ question: q.question })),
    wait: normalized.wait,
    forceUnlock: normalized.forceUnlock === true,
  };
}

function removeRecovery(root, vaultId, service) {
  const svc = ensureService(service);
  unlinkQuiet(recoveryPath(root));
  svc.cancelPending(vaultId);
  svc.recordAnswerSuccess(vaultId);
  return { configured: false };
}

function getRecoveryInfoFromPayload(root, vaultId, headerHash, svc, payload) {
  return {
    available: true,
    configured: true,
    highSecurity: payload.highSecurity === true,
    questions: payload.questions.map((q) => String(q.question || '')),
    wait: {
      enabled: payload.highSecurity === true ? false : payload.wait?.enabled === true,
      minDays: Math.max(WAIT_MIN_DAYS, Number(payload.wait?.minDays) || WAIT_DEFAULT_DAYS),
      maxDays: WAIT_MAX_DAYS,
      defaultDays: Math.max(
        WAIT_MIN_DAYS,
        Number(payload.wait?.defaultDays) || Number(payload.wait?.minDays) || WAIT_DEFAULT_DAYS
      ),
    },
    forceUnlock:
      payload.highSecurity !== true &&
      payload.forceUnlock === true &&
      Boolean(payload.waitKey) &&
      Boolean(payload.waitWrap),
    forceDays: FORCE_UNLOCK_DAYS,
    pending: svc.status({ root, vaultId, headerHash }),
    retryAfterMs: svc.penaltyRemaining(vaultId),
    waitMaxDays: WAIT_MAX_DAYS,
  };
}

function getRecoveryInfo(root, vaultId, headerHash, service) {
  const svc = ensureService(service);
  const res = readRecoveryPayload(root, vaultId, svc);
  if (res.status !== 'ok') {
    const reasonMap = {
      missing: 'not-configured',
      'device-unavailable': 'device-unavailable',
      'device-mismatch': 'device-mismatch',
      corrupt: 'corrupt',
      invalid: 'corrupt',
    };
    return {
      available: false,
      configured: false,
      highSecurity: false,
      reason: reasonMap[res.status] || 'corrupt',
      pending: null,
      retryAfterMs: svc.penaltyRemaining(vaultId),
    };
  }
  const payload = res.payload;
  const info = getRecoveryInfoFromPayload(root, vaultId, headerHash, svc, payload);
  return info;
}
async function verifyAnswersHandle(root, vaultId, answers, { service, broker } = {}) {
  const svc = ensureService(service);
  const res = readRecoveryPayload(root, vaultId, svc);
  if (res.status !== 'ok') {
    const reasonMap = {
      missing: 'not-configured',
      'device-unavailable': 'device-unavailable',
      'device-mismatch': 'device-mismatch',
      corrupt: 'corrupt',
      invalid: 'corrupt',
    };
    throw new RecoveryError(reasonMap[res.status] || 'corrupt', '当前保险箱在本机没有可用的安全问题找回信息');
  }
  if (!Array.isArray(answers)) return null;
  if (!broker) throw new RecoveryError('key-broker-unavailable', '密钥工作进程不可用，请重新启动应用并解锁保险箱');
  const payload = res.payload;
  const key = deriveAnswerKey(answers, payload.kdf.salt, payload.kdf);
  try {
    return await broker.unlockWithWrappingKey(key, payload.answerWrap, answerAad(vaultId));
  } catch (err) {
    if (err && (err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) {
      throw new RecoveryError('key-broker-unavailable', '密钥工作进程不可用，请重新启动应用并解锁保险箱');
    }
    return null;
  } finally {
    vaultCrypto.wipe(key);
  }
}

async function unwrapWaitHandle(root, vaultId, { service, broker } = {}) {
  const svc = ensureService(service);
  const res = readRecoveryPayload(root, vaultId, svc);
  if (res.status !== 'ok') {
    throw new RecoveryError('not-configured', '当前保险箱在本机没有可用的等待找回信息');
  }
  if (!broker) throw new RecoveryError('key-broker-unavailable', '密钥工作进程不可用，请重新启动应用并解锁保险箱');
  const payload = res.payload;
  const canWait = payload.wait?.enabled === true || payload.forceUnlock === true;
  if (payload.highSecurity === true || !canWait || !payload.waitKey || !payload.waitWrap) {
    throw new RecoveryError('wait-disabled', '该保险箱未启用“不回答安全问题、等待后打开”的选项');
  }
  const waitKey = Buffer.from(String(payload.waitKey || ''), 'base64');
  try {
    return await broker.unlockWithWrappingKey(waitKey, payload.waitWrap, waitAad(vaultId));
  } catch (err) {
    if (err && (err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) {
      throw new RecoveryError('key-broker-unavailable', '密钥工作进程不可用，请重新启动应用并解锁保险箱');
    }
    throw new RecoveryError('corrupt', '等待找回密钥校验失败，找回信息可能已损坏');
  } finally {
    vaultCrypto.wipe(waitKey);
  }
}

module.exports = {
  RECOVERY_REL,
  RECOVERY_VERSION,
  ANSWER_KDF,
  WAIT_DEFAULT_DAYS,
  WAIT_MIN_DAYS,
  WAIT_MAX_DAYS,
  FORCE_UNLOCK_DAYS,
  DAY_MS,
  QA_DELAY_UNITS,
  MIN_QA_DELAY_MS,
  MAX_QA_DELAY_MS,
  PENALTY_SCHEDULE_MS,
  RecoveryError,
  normalizeAnswer,
  validateRecoveryConfig,
  validateDelay,
  validateWaitDays,
  deriveAnswerKey,
  formatDuration,
  RecoveryService,
  configureRecovery,
  resetRecovery,
  getRecoveryService,
  readRecoveryPayload,
  grantAad,
  setupRecovery,
  removeRecovery,
  getRecoveryInfo,
  verifyAnswersHandle,
  unwrapWaitHandle,
  recoveryPath,
  
  __test: { sealJson, unsealJson, atomicWriteFileSyncSafe },
};
