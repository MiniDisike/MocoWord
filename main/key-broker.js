'use strict';



const path = require('path');
const { KeyBrokerCore, makeError } = require('./key-broker-core');

function reviveError(data) {
  const err = new Error((data && data.message) || '密钥操作失败');
  err.code = (data && data.code) || 'key-error';
  return err;
}

class LocalKeyBroker {
  constructor() {
    this.core = new KeyBrokerCore();
    this.kind = 'local';
  }

  async _call(op, payload) {
    return this.core.dispatch(op, payload || {});
  }

  async ping() { return true; }
  async createHeader(password, vaultId) {
    return this._call('createHeader', { password, vaultId });
  }
  async unlockHeader(password, header) {
    return (await this._call('unlockHeader', { password, header })).keyHandle;
  }
  async adoptKey(key) {
    if (!Buffer.isBuffer(key)) throw makeError('invalid-key', '保险箱主密钥无效');
    const buf = Buffer.from(key);
    try {
      return (await this._call('adoptKey', { keyB64: buf.toString('base64') })).keyHandle;
    } finally {
      buf.fill(0);
    }
  }
  async rewrapHeader(header, newPassword, keyHandle, options = {}) {
    return (await this._call('rewrapHeader', {
      header,
      newPassword,
      keyHandle,
      newSalt: options.newSalt !== false,
    })).header;
  }
  async destroy(keyHandle) {
    if (!keyHandle) return false;
    try {
      return Boolean((await this._call('destroy', { keyHandle })).destroyed);
    } catch (_) {
      return false;
    }
  }
  async encryptJson(keyHandle, value, aad) {
    return (await this._call('encryptJson', { keyHandle, value, aad })).envelope;
  }
  async decryptJson(keyHandle, envelope, aad) {
    return (await this._call('decryptJson', { keyHandle, envelope, aad })).value;
  }
  async encryptBuffer(keyHandle, buffer, aad) {
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    return (await this._call('encryptBuffer', { keyHandle, bufferB64: b.toString('base64'), aad })).envelope;
  }
  async decryptBuffer(keyHandle, envelope, aad) {
    const res = await this._call('decryptBuffer', { keyHandle, envelope, aad });
    return Buffer.from(res.bufferB64 || '', 'base64');
  }
  async wrapHandleWithKey(keyHandle, wrapKey, aad) {
    if (!Buffer.isBuffer(wrapKey)) throw makeError('invalid-key', '包裹密钥无效');
    return (await this._call('wrapHandleWithKey', {
      keyHandle,
      wrapKeyB64: wrapKey.toString('base64'),
      aad,
    })).envelope;
  }
  async unlockWithWrappingKey(wrapKey, envelope, aad) {
    const wrap = Buffer.isBuffer(wrapKey) ? wrapKey : Buffer.from(wrapKey || []);
    try {
      return (await this._call('unwrapWithWrappingKey', {
        wrapKeyB64: wrap.toString('base64'),
        envelope,
        aad,
      })).keyHandle;
    } finally {
      if (Buffer.isBuffer(wrap)) wrap.fill(0);
    }
  }
  async destroyAll() {
    try {
      await this._call('destroyAll', {});
    } catch (_) {
      
    }
  }
  close() {
    this.core.destroyAll();
  }
}

class UtilityKeyBroker {
  constructor(workerPath = path.join(__dirname, 'key-worker.js'), options = {}) {
    this.workerPath = workerPath;
    this.onExit = typeof options.onExit === 'function' ? options.onExit : null;
    this.kind = 'utility-process';
    this.child = null;
    this.dead = false;
    this.closing = false;
    this.nextId = 1;
    this.pending = new Map();
  }

  start(utilityProcess) {
    if (this.child) return this;
    try {
      const child = utilityProcess.fork(this.workerPath, [], {
        serviceName: 'CoMo Key Broker',
        stdio: 'ignore',
      });
      this.child = child;
      child.on('message', (msg) => this._onMessage(msg));
      child.on('exit', (code) => {
        this.dead = true;
        this.child = null;
        this._failAll('key-broker-unavailable', `密钥工作进程已退出（${code}）`);
        if (!this.closing && this.onExit) {
          try {
            this.onExit(code);
          } catch (_) {
            
          }
        }
      });
      child.on('error', () => {
        this.dead = true;
        this._failAll('key-broker-unavailable', '密钥工作进程异常');
        if (!this.closing && this.onExit) {
          try {
            this.onExit(-1);
          } catch (_) {
            
          }
        }
      });
    } catch (err) {
      this.dead = true;
      this.child = null;
    }
    return this;
  }

  _failAll(code, message) {
    for (const { reject } of this.pending.values()) reject(makeError(code, message));
    this.pending.clear();
  }

  _onMessage(msg) {
    if (!msg || !msg.id) return;
    const item = this.pending.get(msg.id);
    if (!item) return;
    this.pending.delete(msg.id);
    if (msg.ok) item.resolve(msg.result || {});
    else item.reject(reviveError(msg.error));
  }

  _call(op, payload) {
    if (!this.child || this.dead) {
      return Promise.reject(makeError('key-broker-unavailable', '密钥工作进程不可用，请重新启动应用并解锁保险箱'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child.postMessage({ id, op, payload: payload || {} });
      } catch (err) {
        this.pending.delete(id);
        reject(makeError('key-broker-unavailable', '无法连接密钥工作进程'));
      }
    });
  }

  async ping() {
    await this._call('ping', {});
    return true;
  }
  async createHeader(password, vaultId) {
    return this._call('createHeader', { password, vaultId });
  }
  async unlockHeader(password, header) {
    return (await this._call('unlockHeader', { password, header })).keyHandle;
  }
  async adoptKey(key) {
    if (!Buffer.isBuffer(key)) throw makeError('invalid-key', '保险箱主密钥无效');
    const buf = Buffer.from(key);
    try {
      return (await this._call('adoptKey', { keyB64: buf.toString('base64') })).keyHandle;
    } finally {
      buf.fill(0);
    }
  }
  async rewrapHeader(header, newPassword, keyHandle, options = {}) {
    return (await this._call('rewrapHeader', {
      header,
      newPassword,
      keyHandle,
      newSalt: options.newSalt !== false,
    })).header;
  }
  async destroy(keyHandle) {
    if (!keyHandle) return false;
    try {
      return Boolean((await this._call('destroy', { keyHandle })).destroyed);
    } catch (_) {
      return false;
    }
  }
  async encryptJson(keyHandle, value, aad) {
    return (await this._call('encryptJson', { keyHandle, value, aad })).envelope;
  }
  async decryptJson(keyHandle, envelope, aad) {
    return (await this._call('decryptJson', { keyHandle, envelope, aad })).value;
  }
  async encryptBuffer(keyHandle, buffer, aad) {
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    return (await this._call('encryptBuffer', { keyHandle, bufferB64: b.toString('base64'), aad })).envelope;
  }
  async decryptBuffer(keyHandle, envelope, aad) {
    const res = await this._call('decryptBuffer', { keyHandle, envelope, aad });
    return Buffer.from(res.bufferB64 || '', 'base64');
  }
  async wrapHandleWithKey(keyHandle, wrapKey, aad) {
    if (!Buffer.isBuffer(wrapKey)) throw makeError('invalid-key', '包裹密钥无效');
    return (await this._call('wrapHandleWithKey', {
      keyHandle,
      wrapKeyB64: wrapKey.toString('base64'),
      aad,
    })).envelope;
  }
  async unlockWithWrappingKey(wrapKey, envelope, aad) {
    const wrap = Buffer.isBuffer(wrapKey) ? wrapKey : Buffer.from(wrapKey || []);
    try {
      return (await this._call('unwrapWithWrappingKey', {
        wrapKeyB64: wrap.toString('base64'),
        envelope,
        aad,
      })).keyHandle;
    } finally {
      if (Buffer.isBuffer(wrap)) wrap.fill(0);
    }
  }
  async destroyAll() {
    if (!this.child || this.dead) return;
    try {
      await this._call('destroyAll', {});
    } catch (_) {
      
    }
  }
  close() {
    this.closing = true;
    if (this.child) {
      try {
        this.child.kill();
      } catch (_) {
        
      }
    }
    this.child = null;
    this.dead = true;
    this._failAll('key-broker-unavailable', '密钥工作进程已关闭');
  }
}

let activeBroker = new LocalKeyBroker();

function setKeyBroker(broker) {
  if (activeBroker && activeBroker !== broker) {
    try {
      activeBroker.close?.();
    } catch (_) {
      
    }
  }
  activeBroker = broker || new LocalKeyBroker();
  return activeBroker;
}

function getKeyBroker() {
  return activeBroker;
}

function resetKeyBrokerForTests() {
  try {
    activeBroker?.close?.();
  } catch (_) {
    
  }
  activeBroker = new LocalKeyBroker();
  return activeBroker;
}

module.exports = {
  LocalKeyBroker,
  UtilityKeyBroker,
  setKeyBroker,
  getKeyBroker,
  resetKeyBrokerForTests,
};
