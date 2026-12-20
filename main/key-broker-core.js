'use strict';



const crypto = require('crypto');
const vaultCrypto = require('./crypto');

function makeError(code, message) {
  const err = new Error(message || code || '密钥操作失败');
  err.code = code || 'key-error';
  return err;
}

class KeyBrokerCore {
  constructor() {
    this.keys = new Map();
  }

  _add(mk) {
    if (!Buffer.isBuffer(mk) || mk.length !== 32) {
      throw makeError('invalid-key', '保险箱主密钥无效');
    }
    const handle = `k_${crypto.randomBytes(16).toString('hex')}`;
    const copy = Buffer.from(mk);
    this.keys.set(handle, copy);
    return handle;
  }

  _get(handle) {
    const key = this.keys.get(String(handle || ''));
    if (!key) throw makeError('key-unavailable', '保险箱密钥进程不可用，请重新解锁');
    return key;
  }

  createHeader(password, vaultId) {
    const created = vaultCrypto.createVaultHeader(password, vaultId);
    try {
      return { header: created.header, keyHandle: this._add(created.key) };
    } finally {
      vaultCrypto.wipe(created.key);
    }
  }

  unlockHeader(password, header) {
    let key = null;
    try {
      key = vaultCrypto.keyFromHeader(password, header);
      return { keyHandle: this._add(key) };
    } catch (err) {
      if (err && err.code === 'bad-password') throw err;
      throw makeError('bad-password', '密码不正确，或保险箱头部已损坏');
    } finally {
      if (key) vaultCrypto.wipe(key);
    }
  }

  adoptKey(keyB64) {
    const buf = Buffer.from(String(keyB64 || ''), 'base64');
    try {
      return { keyHandle: this._add(buf) };
    } finally {
      vaultCrypto.wipe(buf);
    }
  }

  rewrapHeader(header, newPassword, keyHandle, newSalt) {
    const key = this._get(keyHandle);
    const next = vaultCrypto.rewrapVaultHeader(header, String(newPassword), key, {
      newSalt: newSalt !== false,
    });
    return { header: next };
  }

  destroy(keyHandle) {
    const handle = String(keyHandle || '');
    const key = this.keys.get(handle);
    if (key) vaultCrypto.wipe(key);
    const destroyed = this.keys.delete(handle);
    return { destroyed };
  }

  destroyAll() {
    for (const key of this.keys.values()) vaultCrypto.wipe(key);
    const count = this.keys.size;
    this.keys.clear();
    return { destroyed: count };
  }

  encryptJson(keyHandle, value, aad) {
    return { envelope: vaultCrypto.encryptJson(this._get(keyHandle), value, aad || '') };
  }

  decryptJson(keyHandle, envelope, aad) {
    return { value: vaultCrypto.decryptJson(this._get(keyHandle), envelope, aad || '') };
  }

  encryptBuffer(keyHandle, bufferB64, aad) {
    const buf = Buffer.from(String(bufferB64 || ''), 'base64');
    return { envelope: vaultCrypto.encryptBuffer(this._get(keyHandle), buf, aad || '') };
  }

  decryptBuffer(keyHandle, envelope, aad) {
    const out = vaultCrypto.decryptBuffer(this._get(keyHandle), envelope, aad || '');
    return { bufferB64: out.toString('base64') };
  }

  
  wrapHandleWithKey(keyHandle, wrapKeyB64, aad) {
    const wrap = Buffer.from(String(wrapKeyB64 || ''), 'base64');
    try {
      if (wrap.length !== 32) throw makeError('invalid-key', '包裹密钥无效');
      return { envelope: vaultCrypto.encryptBuffer(wrap, this._get(keyHandle), aad || '') };
    } finally {
      vaultCrypto.wipe(wrap);
    }
  }

  
  unwrapWithWrappingKey(wrapKeyB64, envelope, aad) {
    const wrap = Buffer.from(String(wrapKeyB64 || ''), 'base64');
    let mk = null;
    try {
      if (wrap.length !== 32) throw makeError('bad-key-wrap', '包裹密钥无效');
      try {
        mk = vaultCrypto.decryptBuffer(wrap, envelope, aad || '');
      } catch (_) {
        throw makeError('bad-key-wrap', '密钥校验失败');
      }
      return { keyHandle: this._add(mk) };
    } finally {
      vaultCrypto.wipe(wrap);
      if (mk) vaultCrypto.wipe(mk);
    }
  }

  dispatch(op, payload = {}) {
    switch (op) {
      case 'ping':
        return { ok: true };
      case 'createHeader':
        return this.createHeader(payload.password, payload.vaultId);
      case 'unlockHeader':
        return this.unlockHeader(payload.password, payload.header);
      case 'adoptKey':
        return this.adoptKey(payload.keyB64);
      case 'rewrapHeader':
        return this.rewrapHeader(payload.header, payload.newPassword, payload.keyHandle, payload.newSalt);
      case 'destroy':
        return this.destroy(payload.keyHandle);
      case 'destroyAll':
        return this.destroyAll();
      case 'encryptJson':
        return this.encryptJson(payload.keyHandle, payload.value, payload.aad);
      case 'decryptJson':
        return this.decryptJson(payload.keyHandle, payload.envelope, payload.aad);
      case 'encryptBuffer':
        return this.encryptBuffer(payload.keyHandle, payload.bufferB64, payload.aad);
      case 'decryptBuffer':
        return this.decryptBuffer(payload.keyHandle, payload.envelope, payload.aad);
      case 'wrapHandleWithKey':
        return this.wrapHandleWithKey(payload.keyHandle, payload.wrapKeyB64, payload.aad);
      case 'unwrapWithWrappingKey':
        return this.unwrapWithWrappingKey(payload.wrapKeyB64, payload.envelope, payload.aad);
      default:
        throw makeError('unknown-op', `未知密钥操作：${op}`);
    }
  }
}

module.exports = { KeyBrokerCore, makeError };
