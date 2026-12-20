'use strict';

const crypto = require('crypto');
const imageRefs = require('../shared/image-refs');

const MAX_IMAGE_BYTES = 256 * 1024 * 1024;

function sniffImage(buffer) {
  if (!buffer || !buffer.length) return null;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { type: 'png', mime: 'image/png', ext: '.png', width: readPngSize(buffer).width, height: readPngSize(buffer).height };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    const size = readJpegSize(buffer);
    return { type: 'jpeg', mime: 'image/jpeg', ext: '.jpg', width: size.width, height: size.height };
  }
  if (
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return {
      type: 'gif',
      mime: 'image/gif',
      ext: '.gif',
      width: buffer.length >= 8 ? buffer.readUInt16LE(6) : 0,
      height: buffer.length >= 10 ? buffer.readUInt16LE(8) : 0,
    };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const size = readWebpSize(buffer);
    return { type: 'webp', mime: 'image/webp', ext: '.webp', width: size.width, height: size.height };
  }
  if (buffer.length >= 26 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return {
      type: 'bmp',
      mime: 'image/bmp',
      ext: '.bmp',
      width: Math.abs(buffer.readInt32LE(18)),
      height: Math.abs(buffer.readInt32LE(22)),
    };
  }
  return null;
}

function readPngSize(buffer) {
  if (buffer.length < 24) return { width: 0, height: 0 };
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function readJpegSize(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  return { width: 0, height: 0 };
}

function readWebpSize(buffer) {
  if (buffer.length < 30) return { width: 0, height: 0 };
  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    const width = 1 + buffer.readUIntLE(24, 3);
    const height = 1 + buffer.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8 ') {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return { width: 0, height: 0 };
}

function validateImageBuffer(buffer, originalName = '', maxBytes = MAX_IMAGE_BYTES) {
  if (!buffer || !buffer.length) {
    const err = new Error('图片文件为空');
    err.code = 'empty-image';
    throw err;
  }
  const limitBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : MAX_IMAGE_BYTES;
  if (buffer.length > limitBytes) {
    const err = new Error(`图片超过 ${Math.round((limitBytes / 1024 / 1024) * 10) / 10}MB 上限（当前 ${(buffer.length / 1024 / 1024).toFixed(1)}MB）`);
    err.code = 'image-too-large';
    throw err;
  }
  const info = sniffImage(buffer);
  if (!info) {
    const err = new Error(
      `不支持的图片类型${originalName ? `：${originalName}` : ''}。仅支持 PNG / JPEG / GIF / WebP / BMP（SVG 有脚本风险，已禁用）。`
    );
    err.code = 'unsupported-image';
    throw err;
  }
  return info;
}

function safeStem(value) {
  let stem = String(value || 'image')
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*()[\]#\u0000-\u001f]/g, '')
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/g, '')
    .replace(/\s+/g, '-')
    .trim();
  if (!stem) stem = 'image';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem = `img-${stem}`;
  return stem.slice(0, 48);
}

function assetFileName(buffer, originalName = '') {
  const info = validateImageBuffer(buffer, originalName);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const base = safeStem(originalName);
  return {
    info,
    hash,
    fileName: `${hash.slice(0, 16)}-${base}${info.ext}`,
  };
}

function assetMimeFromPath(assetPath) {
  const ext = String(assetPath || '').toLowerCase().match(/\.[a-z0-9]+$/)?.[0] || '';
  for (const value of Object.values(imageRefs.IMAGE_TYPES)) {
    if (value.ext === ext || (ext === '.jpeg' && value.ext === '.jpg')) return value.mime;
  }
  return '';
}

function dataUrl(buffer, mime) {
  return `data:${mime || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`;
}

function docxImageType(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/bmp') return 'bmp';
  return '';
}

module.exports = {
  MAX_IMAGE_BYTES,
  sniffImage,
  validateImageBuffer,
  assetFileName,
  assetMimeFromPath,
  dataUrl,
  docxImageType,
  safeStem,
};
