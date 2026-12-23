'use strict';

const crypto = require('crypto');
const zlib = require('zlib');


const KDF = { N: 1 << 16, r: 8, p: 1 };
const MAGIC = 'INKWELL-VAULT-2';
const KEY_BYTES = 32;

function scryptOptions(bitsN = KDF.N, r = KDF.r, p = KDF.p) {
  
  const N = Math.min(1 << 20, Math.max(1 << 10, Number(bitsN) || KDF.N));
  const rr = Math.min(32, Math.max(1, Number(r) || KDF.r));
  const pp = Math.min(8, Math.max(1, Number(p) || KDF.p));
  return { N, r: rr, p: pp, maxmem: Math.min(1024 * 1024 * 1024, Math.max(256 * 1024 * 1024, 128 * N * rr * 2)) };
}

function deriveKey(password, saltBase64, params = KDF) {
  const salt = Buffer.from(saltBase64, 'base64');
  const options = scryptOptions(params?.N, params?.r, params?.p);
  return crypto.scryptSync(String(password), salt, KEY_BYTES, options);
}

function encryptBuffer(key, buffer, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const data = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decryptBuffer(key, envelope, aad = '') {
  if (!envelope || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('密文格式不完整');
  }
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const data = Buffer.from(envelope.data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function encryptJson(key, value, aad = '') {
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(value), 'utf8'), { level: 6 });
  return encryptBuffer(key, compressed, aad);
}

function decryptJson(key, envelope, aad = '') {
  const compressed = decryptBuffer(key, envelope, aad);
  return JSON.parse(zlib.gunzipSync(compressed).toString('utf8'));
}

function keyWrapAad(vaultId) {
  return `vault-key:${vaultId || ''}`;
}


function makeVaultHeader() {
  const salt = crypto.randomBytes(32).toString('base64');
  return {
    magic: MAGIC,
    version: 2,
    kdf: { name: 'scrypt', salt, ...KDF },
    createdAt: new Date().toISOString(),
  };
}

function createVaultHeader(password, vaultId) {
  const salt = crypto.randomBytes(32).toString('base64');
  const key = crypto.randomBytes(KEY_BYTES);
  const kdf = { name: 'scrypt', salt, ...KDF };
  const header = {
    magic: MAGIC,
    version: 3,
    vaultId: String(vaultId || ''),
    createdAt: new Date().toISOString(),
    kdf,
  };
  header.keyWrap = wrapKeyForPassword(key, password, kdf, header.vaultId);
  return { header, key };
}

function wrapKeyForPassword(key, password, kdf, vaultId) {
  const kek = deriveKey(password, kdf.salt, kdf);
  try {
    return encryptBuffer(kek, key, keyWrapAad(vaultId));
  } finally {
    wipe(kek);
  }
}


function rewrapVaultHeader(header, newPassword, key, { newSalt = true } = {}) {
  if (!header || header.magic !== MAGIC) throw new Error('不是有效的墨Co保险箱');
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new Error('保险箱密钥无效');
  const salt = newSalt ? crypto.randomBytes(32).toString('base64') : header.kdf.salt;
  const kdf = { name: 'scrypt', salt, ...KDF };
  const next = {
    ...header,
    magic: MAGIC,
    version: 3,
    kdf,
  };
  if (!next.vaultId && header.vaultId) next.vaultId = header.vaultId;
  next.keyWrap = wrapKeyForPassword(key, newPassword, kdf, next.vaultId || '');
  return next;
}


function keyFromHeader(password, header) {
  if (!header || header.magic !== MAGIC) throw new Error('不是有效的墨Co保险箱');
  if (header.keyWrap) {
    let kek = null;
    try {
      kek = deriveKey(password, header.kdf?.salt, header.kdf);
      return decryptBuffer(kek, header.keyWrap, keyWrapAad(header.vaultId));
    } catch (_) {
      const err = new Error('密码不正确，或保险箱头部已损坏');
      err.code = 'bad-password';
      throw err;
    } finally {
      wipe(kek);
    }
  }
  return deriveKey(password, header.kdf.salt, header.kdf);
}

function headerFingerprint(header) {
  const relevant = {
    magic: header?.magic || '',
    version: header?.version || 0,
    vaultId: header?.vaultId || '',
    kdf: header?.kdf || null,
    keyWrap: header?.keyWrap || null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(relevant)).digest('hex');
}

function wipe(buffer) {
  if (Buffer.isBuffer(buffer)) buffer.fill(0);
}

module.exports = {
  KDF,
  MAGIC,
  KEY_BYTES,
  scryptOptions,
  deriveKey,
  encryptBuffer,
  decryptBuffer,
  encryptJson,
  decryptJson,
  makeVaultHeader,
  createVaultHeader,
  wrapKeyForPassword,
  rewrapVaultHeader,
  keyFromHeader,
  headerFingerprint,
  wipe,
};
