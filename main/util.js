'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const iconv = require('iconv-lite');

const TEXT_EXTS = new Set(['.md', '.markdown', '.txt']);

const CODE_EXTS = new Set([
  '.json', '.jsonc', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.svg',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf',
  '.py', '.java', '.c', '.h', '.cpp', '.hpp', '.cc', '.rs', '.go',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.sql', '.csv', '.tsv', '.log', '.tex', '.lua', '.rb', '.php', '.swift', '.kt',
]);
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

function naturalCompare(a, b) {
  return collator.compare(String(a || ''), String(b || ''));
}

function normalizeRel(p) {
  if (p === undefined || p === null) return '';
  if (typeof p !== 'string') throw new Error('路径格式不正确');
  let s = p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!s) return '';
  const parts = s.split('/').filter(Boolean);
  if (parts.some((part) => part === '.' || part === '..')) {
    throw new Error('路径不能包含 . 或 ..');
  }
  return parts.join('/');
}

function safeJoin(root, rel) {
  const cleaned = normalizeRel(rel);
  const full = path.resolve(root, ...cleaned.split('/').filter(Boolean));
  const relative = path.relative(root, full);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('路径越出了工作区');
  }
  return full;
}

function isTextFile(name, extraExts = null) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return TEXT_EXTS.has(ext) || (extraExts instanceof Set && extraExts.has(ext));
}

function isHiddenName(name) {
  return (
    !name ||
    name.startsWith('.') ||
    name === 'node_modules' ||
    name === 'release' ||
    name === '$RECYCLE.BIN' ||
    name === 'System Volume Information'
  );
}

function sanitizeEntryName(name, { isFile = false } = {}) {
  let s = String(name || '').trim().replace(/[\u0000-\u001f\u007f]/g, '');
  s = s.replace(/[<>:"/\\|?*]/g, '').replace(/[. ]+$/g, '');
  if (!s) throw new Error('名称不能为空');
  if (s === '.' || s === '..') throw new Error('名称不合法');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) {
    throw new Error('这是 Windows 保留名称');
  }
  if ([...s].length > 200) throw new Error('名称太长了（最多 200 个字符）');
  if (isFile && !path.extname(s)) s += '.md';
  return s;
}

function displayName(rel) {
  const parts = String(rel || '').split('/');
  return parts[parts.length - 1] || '';
}

function stripExt(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

async function atomicWriteFile(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let removedTarget = false;
  try {
    await fsp.writeFile(tmp, data);
    try {
      await fsp.rename(tmp, file);
    } catch (err) {
      
      try {
        await fsp.unlink(file);
        removedTarget = true;
      } catch (_) {
        
      }
      await fsp.rename(tmp, file);
    }
  } catch (err) {
    
    if (!removedTarget) {
      try {
        await fsp.unlink(tmp);
      } catch (_) {
        
      }
    }
    throw err;
  }
}

async function readJson(file, fallback) {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

async function writeJsonAtomic(file, value) {
  await atomicWriteFile(file, JSON.stringify(value, null, 2));
}

function looksBinary(buf) {
  if (!buf || !buf.length) return false;
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  let zeros = 0;
  for (const byte of sample) if (byte === 0) zeros += 1;
  return zeros > sample.length * 0.02;
}

function normalizeEol(text) {
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function decodeBuffer(buf) {
  if (!buf || !buf.length) {
    return { text: '', encoding: 'utf8', bom: false, eol: '\n', binary: false };
  }
  let encoding = 'utf8';
  let bom = false;
  let text;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    bom = true;
    text = buf.subarray(3).toString('utf8');
  } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    encoding = 'utf16le';
    text = iconv.decode(buf.subarray(2), 'utf16le');
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    encoding = 'utf16le';
    const swapped = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < swapped.length; i += 2) {
      const a = swapped[i];
      swapped[i] = swapped[i + 1];
      swapped[i + 1] = a;
    }
    text = swapped.toString('utf16le');
  } else if (looksBinary(buf)) {
    return { text: '', encoding: 'utf8', bom: false, eol: '\n', binary: true };
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (_) {
      encoding = 'gb18030';
      text = iconv.decode(buf, 'gb18030');
    }
  }
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  return { text: normalizeEol(text), encoding, bom, eol, binary: false };
}

function encodeText(text, { encoding = 'utf8', bom = false, eol = '\n' } = {}) {
  const normalized = normalizeEol(text);
  const withEol = eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
  if (encoding === 'gb18030') return iconv.encode(withEol, 'gb18030');
  if (encoding === 'utf16le') {
    const body = Buffer.from(withEol, 'utf16le');
    return Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
  }
  const body = Buffer.from(withEol, 'utf8');
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripMarkdown(md) {
  let text = String(md || '');
  text = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  text = text.replace(/```[^\n]*\n([\s\S]*?)```/g, '$1');
  text = text.replace(/~~~[^\n]*\n([\s\S]*?)~~~/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^[-*+]\s+/gm, '');
  text = text.replace(/^\d+[.)]\s+/gm, '');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(\*|_)(.*?)\1/g, '$2');
  text = text.replace(/~~(.*?)~~/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/^\s*([-*_])\1{2,}\s*$/gm, '');
  text = text.replace(/\n{4,}/g, '\n\n\n');
  return text.trim();
}

function countCharacters(text) {
  const src = String(text || '');
  const cjk = src.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g);
  const words = src.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return (cjk ? cjk.length : 0) + (words ? words.length : 0);
}

function splitChapterHeading(content, fallbackTitle) {
  const lines = normalizeEol(content).split('\n');
  let index = 0;
  while (index < lines.length && !lines[index].trim()) index += 1;
  if (index < lines.length && /^#\s+\S/.test(lines[index])) {
    return {
      heading: lines[index].replace(/^#\s+/, '').trim(),
      body: lines.slice(index + 1).join('\n'),
    };
  }
  return { heading: fallbackTitle, body: content };
}

function safeFileStem(name) {
  return String(name || '未命名')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 80) || '未命名';
}

function formatTimestamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(
    date.getMinutes()
  )}${p(date.getSeconds())}`;
}

module.exports = {
  TEXT_EXTS,
  CODE_EXTS,
  naturalCompare,
  normalizeRel,
  safeJoin,
  isTextFile,
  isHiddenName,
  sanitizeEntryName,
  displayName,
  stripExt,
  atomicWriteFile,
  readJson,
  writeJsonAtomic,
  decodeBuffer,
  encodeText,
  normalizeEol,
  escapeRegExp,
  stripMarkdown,
  countCharacters,
  splitChapterHeading,
  safeFileStem,
  formatTimestamp,
};
