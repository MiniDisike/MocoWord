'use strict';



const path = require('path');
const crypto = require('crypto');
const vaultCrypto = require('./crypto');
const recovery = require('./recovery');
const { getKeyBroker } = require('./key-broker');
const { VaultWorkspace } = require('./workspace');

const REASON_TEXT = {
  'not-configured': '这个保险箱没有设置安全问题和找回等待。',
  'device-unavailable': '本机系统加密不可用，无法使用密码找回（仍可使用密码解锁）。',
  'device-mismatch': '找回信息与当前电脑或 Windows 账户不匹配（保险箱可能来自其它电脑），无法在本机使用密码找回。',
  corrupt: '找回信息已损坏或与本保险箱不匹配，无法使用密码找回。',
  'no-vault': '当前没有等待解锁的保险箱。',
};

const WAIT_DEFAULT = Object.freeze({
  enabled: false,
  minDays: recovery.WAIT_DEFAULT_DAYS,
  maxDays: recovery.WAIT_MAX_DAYS,
  defaultDays: recovery.WAIT_DEFAULT_DAYS,
});

function defaultTr(message, params) {
  if (Array.isArray(params) && params.length) {
    return String(message).replace(/\{(\d+)\}/g, (whole, idx) =>
      params[Number(idx)] === undefined ? whole : String(params[Number(idx)])
    );
  }
  return String(message);
}

class RecoveryController {
  constructor({ manager, service, tr, helloVerifier = null } = {}) {
    this.manager = manager;
    this.service = service || null;
    this.tr = typeof tr === 'function' ? tr : defaultTr;
    this.helloVerifier = helloVerifier || null;
    this.verifyQueues = new Map();
  }

  async _helloGate(info) {
    if (!info || info.highSecurity !== true) return { ok: true };
    if (!this.helloVerifier) {
      return {
        ok: false,
        code: 'hello-unavailable',
        message: this._t('Windows Hello 二次确认不可用，无法继续高安全找回。'),
      };
    }
    let avail = { available: false };
    try {
      avail = await this.helloVerifier.available();
    } catch (_) {
      avail = { available: false };
    }
    if (!avail || avail.available !== true) {
      return {
        ok: false,
        code: 'hello-unavailable',
        message: this._t('此电脑未配置 Windows Hello（PIN / 指纹 / 人脸），无法继续高安全找回。'),
      };
    }
    let res = null;
    try {
      res = await this.helloVerifier.verify(this._t('验证 Windows Hello 以继续保险箱找回'));
    } catch (_) {
      res = { ok: false };
    }
    if (!res || res.ok !== true) {
      return {
        ok: false,
        code: res && res.code === 'canceled' ? 'hello-canceled' : 'hello-failed',
        message: this._t('Windows Hello 二次确认未通过或已取消。'),
      };
    }
    return { ok: true };
  }

  _t(message, params) {
    try {
      return this.tr(message, params);
    } catch (_) {
      return defaultTr(message, params);
    }
  }

  _duration(ms) {
    const total = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (days > 0) return this._t('{0} 天 {1} 小时 {2} 分', [days, hours, minutes]);
    if (hours > 0) return this._t('{0} 小时 {1} 分 {2} 秒', [hours, minutes, seconds]);
    if (minutes > 0) return this._t('{0} 分 {1} 秒', [minutes, seconds]);
    return this._t('{0} 秒', [seconds]);
  }

  _reasonMessage(reason) {
    const key = Object.prototype.hasOwnProperty.call(REASON_TEXT, reason) ? reason : 'corrupt';
    return this._t(REASON_TEXT[key]);
  }

  _hasDevice() {
    return Boolean(this.service && this.service.deviceBox);
  }

  async _target() {
    const manager = this.manager;
    if (!manager) return null;
    const current = manager.current;
    if (current && current.type === 'vault' && current.keyHandle && current.header) {
      return {
        locked: false,
        readOnly: current.readOnly === true,
        root: current.root,
        name: current.name || current.manifest?.title || path.basename(current.root),
        header: current.header,
        vaultId: String(current.header.vaultId || ''),
        headerHash: current.headerHash || vaultCrypto.headerFingerprint(current.header),
      };
    }
    const info = manager.pendingVault || manager.lockedVault;
    if (!info || !info.root) return null;
    let header;
    try {
      header = await VaultWorkspace.readHeader(info.root);
    } catch (_) {
      return null;
    }
    return {
      locked: true,
      readOnly: info.readOnly === true,
      root: info.root,
      name: info.name || path.basename(info.root),
      header,
      vaultId: String(header.vaultId || ''),
      headerHash: vaultCrypto.headerFingerprint(header),
    };
  }

  async info() {
    const supported = this._hasDevice();
    const target = await this._target();
    if (!target) {
      return {
        supported,
        available: false,
        configured: false,
        reason: 'no-vault',
        pending: null,
        retryAfterMs: 0,
        blockedAttempts: 0,
        wait: { ...WAIT_DEFAULT },
        waitMaxDays: recovery.WAIT_MAX_DAYS,
        locked: false,
        readOnly: false,
        writable: false,
      };
    }
    let raw;
    if (!supported) {
      raw = {
        available: false,
        configured: false,
        reason: 'device-unavailable',
        pending: null,
        retryAfterMs: 0,
        wait: { ...WAIT_DEFAULT },
      };
    } else {
      try {
        raw = recovery.getRecoveryInfo(target.root, target.vaultId, target.headerHash, this.service);
      } catch (err) {
        raw = {
          available: false,
          configured: false,
          reason: err.code || 'corrupt',
          pending: null,
          retryAfterMs: 0,
          wait: { ...WAIT_DEFAULT },
        };
      }
    }
    const waitRaw = raw.wait && typeof raw.wait === 'object' ? raw.wait : WAIT_DEFAULT;
    const wait = {
      enabled: waitRaw.enabled === true,
      minDays: Math.max(recovery.WAIT_MIN_DAYS, Number(waitRaw.minDays) || recovery.WAIT_DEFAULT_DAYS),
      maxDays: Math.max(recovery.WAIT_MIN_DAYS, Number(waitRaw.maxDays) || recovery.WAIT_MAX_DAYS),
      defaultDays: Math.max(recovery.WAIT_MIN_DAYS, Number(waitRaw.defaultDays) || recovery.WAIT_DEFAULT_DAYS),
    };
    const available = raw.available === true;
    return {
      supported,
      available,
      configured: available,
      highSecurity: available && raw.highSecurity === true,
      reason: available ? 'ok' : raw.reason || 'not-configured',
      questions: available && Array.isArray(raw.questions) ? raw.questions.map((q) => String(q)) : [],
      wait,
      forceUnlock: available && raw.forceUnlock === true,
      forceDays: recovery.FORCE_UNLOCK_DAYS,
      waitMaxDays: recovery.WAIT_MAX_DAYS,
      pending: raw.pending || null,
      retryAfterMs: Math.max(0, Number(raw.retryAfterMs) || 0),
      blockedAttempts: this.service ? this.service.blockedAttempts(target.vaultId) : 0,
      locked: target.locked,
      readOnly: target.readOnly === true,
      writable: !target.locked && !target.readOnly,
      root: target.root,
      name: target.name,
      vaultId: target.vaultId,
    };
  }

  async configure(payload = {}) {
    const ws = this.manager?.current;
    if (!ws || ws.type !== 'vault' || !ws.keyHandle || !ws.header) {
      return { ok: false, code: 'vault-locked', message: this._t('请先解锁保险箱再设置密码找回。') };
    }
    if (ws.readOnly) {
      return { ok: false, code: 'read-only', message: this._t('只读备份不能修改密码找回设置。') };
    }
    if (!this._hasDevice()) {
      return {
        ok: false,
        code: 'device-unavailable',
        message: this._t(REASON_TEXT['device-unavailable']),
      };
    }
    if (payload.enabled !== false && payload.highSecurity === true) {
      let avail = { available: false };
      try {
        avail = this.helloVerifier ? await this.helloVerifier.available() : { available: false };
      } catch (_) {
        avail = { available: false };
      }
      if (!avail || avail.available !== true) {
        return {
          ok: false,
          code: 'hello-unavailable',
          message: this._t('此电脑未配置 Windows Hello（PIN / 指纹 / 人脸），无法启用高安全找回。'),
        };
      }
    }
    const vaultId = String(ws.header.vaultId || '');
    try {
      if (payload.enabled === false) {
        recovery.removeRecovery(ws.root, vaultId, this.service);
      } else {
        await recovery.setupRecovery(ws.root, {
          vaultId,
          keyHandle: ws.keyHandle,
          broker: ws.broker || getKeyBroker(),
          config: payload,
          service: this.service,
        });
      }
    } catch (err) {
      return {
        ok: false,
        code: err.code || 'error',
        message: this._t(err.message || String(err)),
      };
    }
    const info = await this.info();
    return { ok: info.configured === (payload.enabled !== false), info, ...(info.configured === (payload.enabled !== false) ? {} : { code: info.reason || 'error', message: this._reasonMessage(info.reason) }) };
  }

  
  async verifyAnswers(payload = {}) {
    const initialTarget = await this._target();
    if (!initialTarget) return { ok: false, code: 'no-vault', message: this._reasonMessage('no-vault') };
    const vaultId = initialTarget.vaultId || 'unknown';
    const previous = this.verifyQueues.get(vaultId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => {}).then(() => gate);
    this.verifyQueues.set(vaultId, tail);
    await previous.catch(() => {});
    try {
      return await this._verifyAnswersNow(payload);
    } finally {
      release();
      if (this.verifyQueues.get(vaultId) === tail) this.verifyQueues.delete(vaultId);
    }
  }

  async _verifyAnswersNow(payload = {}) {
    const target = await this._target();
    if (!target) return { ok: false, code: 'no-vault', message: this._reasonMessage('no-vault') };
    if (!target.locked) {
      return { ok: false, code: 'not-locked', message: this._t('保险箱当前已经打开，无需找回密码。') };
    }
    if (!this._hasDevice()) {
      return { ok: false, code: 'device-unavailable', message: this._reasonMessage('device-unavailable') };
    }
    const svc = this.service;
    const current = recovery.getRecoveryInfo(target.root, target.vaultId, target.headerHash, svc);
    if (!current.available) {
      return {
        ok: false,
        code: current.reason || 'not-configured',
        message: this._reasonMessage(current.reason),
      };
    }
    let delayMs = null;
    if (payload.delay) {
      try {
        delayMs = recovery.validateDelay(payload.delay);
      } catch (err) {
        return {
          ok: false,
          code: err.code || 'invalid-delay',
          message: this._t(err.message || String(err)),
          retryAfterMs: Math.max(0, Number(current.retryAfterMs) || 0),
        };
      }
    }
    const waitMs = svc.penaltyRemaining(target.vaultId);
    if (waitMs > 0) {
      return {
        ok: false,
        code: 'rate-limited',
        retryAfterMs: waitMs,
        message: this._t('尝试次数过多，请在{0}后再试。', [this._duration(waitMs)]),
      };
    }
    const answers = Array.isArray(payload.answers) ? payload.answers : [];
    if (answers.length !== 3 || answers.some((value) => !String(value === undefined || value === null ? '' : value).trim())) {
      return { ok: false, code: 'invalid-answers', message: this._t('请填写 3 个安全问题的答案。') };
    }
    if (current.highSecurity === true) {
      const gate = await this._helloGate({ highSecurity: true });
      if (!gate.ok) {
        return { ...gate, retryAfterMs: Math.max(0, Number(current.retryAfterMs) || 0) };
      }
    }
    const broker = getKeyBroker();
    let handle = null;
    try {
      handle = await recovery.verifyAnswersHandle(target.root, target.vaultId, answers, {
        service: svc,
        broker,
      });
    } catch (err) {
      return { ok: false, code: err.code || 'error', message: this._t(err.message || String(err)) };
    }
    if (!handle) {
      const fail = svc.recordAnswerFailure(target.vaultId);
      const retry = Math.max(0, Number(fail.retryAfterMs) || 0);
      return {
        ok: false,
        code: 'bad-answers',
        failures: fail.failures,
        retryAfterMs: retry,
        message:
          retry > 0
            ? this._t('答案不正确。请在{0}后再试。', [this._duration(retry)])
            : this._t('答案不正确，请检查后重试。'),
      };
    }
    svc.recordAnswerSuccess(target.vaultId);
    let pendingKey = null;
    try {
      if (delayMs !== null) {
        let started;
        try {
          pendingKey = crypto.randomBytes(32);
          const grantWrap = await broker.wrapHandleWithKey(
            handle,
            pendingKey,
            recovery.grantAad(target.vaultId)
          );
          started = svc.startPending({
            root: target.root,
            vaultId: target.vaultId,
            headerHash: target.headerHash,
            mode: 'qa',
            targetMs: delayMs,
            grantKey: pendingKey.toString('base64'),
            grantWrap,
            replace: true,
          });
        } catch (err) {
          return { ok: false, code: err.code || 'error', message: this._t(err.message || String(err)) };
        }
        return {
          ok: true,
          verified: true,
          unlocked: false,
          pending: started.pending,
          info: await this.info(),
        };
      }
      let workspace;
      try {
        workspace = await this.manager.unlockWithVaultKeyHandle(target.root, handle, { broker });
        handle = null; 
      } catch (err) {
        if (handle) await broker.destroy(handle).catch(() => {});
        handle = null;
        return { ok: false, code: err.code || 'unlock-failed', message: this._t(err.message || String(err)) };
      }
      return { ok: true, verified: true, unlocked: true, workspace };
    } finally {
      if (pendingKey) vaultCrypto.wipe(pendingKey);
      if (handle) await broker.destroy(handle).catch(() => {});
    }
  }

  async startWait(payload = {}) {
    const target = await this._target();
    if (!target) return { ok: false, code: 'no-vault', message: this._reasonMessage('no-vault') };
    if (!target.locked) {
      return { ok: false, code: 'not-locked', message: this._t('保险箱当前已经打开，无需找回密码。') };
    }
    if (!this._hasDevice()) {
      return { ok: false, code: 'device-unavailable', message: this._reasonMessage('device-unavailable') };
    }
    const svc = this.service;
    const current = recovery.getRecoveryInfo(target.root, target.vaultId, target.headerHash, svc);
    if (!current.available) {
      return {
        ok: false,
        code: current.reason || 'not-configured',
        message: this._reasonMessage(current.reason),
      };
    }
    if (!current.wait?.enabled && !(payload.source === 'force' && current.forceUnlock === true)) {
      return {
        ok: false,
        code: 'wait-disabled',
        message: this._t('这个保险箱没有启用“不回答安全问题、等待后打开”。'),
      };
    }
    const force = payload.source === 'force';
    if (force && current.forceUnlock !== true) {
      return {
        ok: false,
        code: 'wait-disabled',
        message: this._t('这个保险箱没有启用“不回答安全问题、等待后打开”。'),
      };
    }
    let days;
    try {
      days = recovery.validateWaitDays(payload.days, current.wait, { force });
    } catch (err) {
      return { ok: false, code: err.code || 'invalid-days', message: this._t(err.message || String(err)) };
    }
    const existing = svc.status({ root: target.root, vaultId: target.vaultId, headerHash: target.headerHash });
    if (existing) {
      return { ok: true, pending: existing, existing: true, info: await this.info() };
    }
    const broker = getKeyBroker();
    let handle = null;
    let pendingKey = null;
    try {
      handle = await recovery.unwrapWaitHandle(target.root, target.vaultId, {
        service: svc,
        broker,
      });
      pendingKey = crypto.randomBytes(32);
      const grantWrap = await broker.wrapHandleWithKey(
        handle,
        pendingKey,
        recovery.grantAad(target.vaultId)
      );
      const started = svc.startPending({
        root: target.root,
        vaultId: target.vaultId,
        headerHash: target.headerHash,
        mode: 'wait',
        targetMs: days * recovery.DAY_MS,
        grantKey: pendingKey.toString('base64'),
        grantWrap,
        replace: false,
      });
      return {
        ok: true,
        pending: started.pending,
        existing: started.existing,
        info: await this.info(),
      };
    } catch (err) {
      return { ok: false, code: err.code || 'error', message: this._t(err.message || String(err)) };
    } finally {
      if (pendingKey) vaultCrypto.wipe(pendingKey);
      if (handle) await broker.destroy(handle).catch(() => {});
    }
  }

  async completePending() {
    const target = await this._target();
    if (!target) return { ok: false, code: 'no-vault', message: this._reasonMessage('no-vault') };
    if (!target.locked) {
      return { ok: false, code: 'not-locked', message: this._t('保险箱当前已经打开，无需找回密码。') };
    }
    if (!this._hasDevice()) {
      return { ok: false, code: 'device-unavailable', message: this._reasonMessage('device-unavailable') };
    }
    const svc = this.service;
    const current = recovery.getRecoveryInfo(target.root, target.vaultId, target.headerHash, svc);
    if (!current.available) {
      return {
        ok: false,
        code: current.reason || 'not-configured',
        message: this._reasonMessage(current.reason),
      };
    }
    if (current.highSecurity === true) {
      const gate = await this._helloGate(current);
      if (!gate.ok) return gate;
    }
    let grant;
    try {
      grant = svc.complete({
        root: target.root,
        vaultId: target.vaultId,
        headerHash: target.headerHash,
      });
    } catch (err) {
      if (err.code === 'recovery-not-ready') {
        const remaining = Math.max(0, Number(err.remainingMs) || 0);
        return {
          ok: false,
          code: 'not-ready',
          remainingMs: remaining,
          message: this._t('倒数尚未完成，还需等待 {0}。', [this._duration(remaining)]),
        };
      }
      if (err.code === 'no-pending') {
        return { ok: false, code: 'no-pending', message: this._t('当前保险箱没有进行中的找回倒数。') };
      }
      if (err.code === 'pending-invalid') {
        return {
          ok: false,
          code: 'pending-invalid',
          message: this._t('保险箱状态已变更，找回倒数已重置，请重新开始。'),
        };
      }
      return { ok: false, code: err.code || 'error', message: this._t(err.message || String(err)) };
    }
    const broker = getKeyBroker();
    let grantKey = null;
    let handle = null;
    try {
      grantKey = Buffer.from(String(grant.grantKey || ''), 'base64');
      if (grantKey.length !== 32) {
        return { ok: false, code: 'pending-invalid', message: this._t('找回状态损坏，已重置') };
      }
      handle = await broker.unlockWithWrappingKey(
        grantKey,
        grant.grantWrap,
        recovery.grantAad(target.vaultId)
      );
      let workspace;
      try {
        workspace = await this.manager.unlockWithVaultKeyHandle(target.root, handle, { broker });
        handle = null;
        svc.cancelPending(target.vaultId);
      } catch (err) {
        if (handle) await broker.destroy(handle).catch(() => {});
        handle = null;
        return { ok: false, code: err.code || 'unlock-failed', message: this._t(err.message || String(err)) };
      }
      return { ok: true, unlocked: true, mode: grant.mode, workspace };
    } catch (err) {
      return { ok: false, code: err.code || 'unlock-failed', message: this._t(err.message || String(err)) };
    } finally {
      if (grantKey) vaultCrypto.wipe(grantKey);
      if (handle) await broker.destroy(handle).catch(() => {});
    }
  }

  async cancelPending() {
    const target = await this._target();
    if (target && this.service) {
      try {
        this.service.cancelPending(target.vaultId);
      } catch (_) {
        
      }
    }
    return { ok: true, info: await this.info() };
  }
}

function createRecoveryController(options = {}) {
  return new RecoveryController(options);
}

module.exports = {
  RecoveryController,
  createRecoveryController,
  REASON_TEXT,
  WAIT_DEFAULT,
  defaultTr,
};
