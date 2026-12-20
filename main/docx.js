'use strict';



const zlib = require('zlib');

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_DOCX_BYTES = 64 * 1024 * 1024;
const MAX_XML_BYTES = 64 * 1024 * 1024;
const MAX_PARAGRAPHS = 200000;

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}


function readZipEntries(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error('不是有效的 docx（缺少 zip 目录）');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let cursor = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIG_CENTRAL) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== SIG_LOCAL) {
    throw new Error('docx 内容损坏');
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLength + extraLength;
  if (start < 0 || start + entry.compressedSize > buffer.length) {
    throw new Error('docx 内容损坏');
  }
  const raw = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_XML_BYTES });
  throw new Error(`docx 使用了不支持的压缩方式：${entry.method}`);
}

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

function headingLevel(paragraphXml) {
  const style = (paragraphXml.match(/<w:pStyle[^>]*w:val="([^"]+)"/) || [])[1] || '';
  const outline = (paragraphXml.match(/<w:outlineLvl[^>]*w:val="(\d+)"/) || [])[1];
  let level = 0;
  const named = /^Heading(\d)$/i.exec(style);
  if (named) level = Number(named[1]);
  else if (/^\d$/.test(style)) level = Number(style);
  else if (outline != null) level = Number(outline) + 1;
  return Math.min(6, Math.max(0, level));
}


function documentXmlToMarkdown(xml) {
  const lines = [];
  let cursor = 0;
  let paragraphs = 0;
  while (paragraphs < MAX_PARAGRAPHS) {
    const open = xml.indexOf('<w:p', cursor);
    if (open < 0) break;
    const next = xml[open + 4];
    if (next !== '>' && next !== ' ' && next !== '\t' && next !== '\r' && next !== '\n') {
      cursor = open + 4;
      continue;
    }
    const openEnd = xml.indexOf('>', open);
    if (openEnd < 0) break;
    const close = xml.indexOf('</w:p>', openEnd);
    if (close < 0) break;
    const paragraphXml = xml.slice(openEnd + 1, close);
    cursor = close + 6;
    paragraphs += 1;
    let text = '';
    const runRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
    let run;
    while ((run = runRe.exec(paragraphXml))) {
      if (run[1] !== undefined) text += decodeXml(run[1]);
      else if (/^<w:tab/.test(run[0])) text += '\t';
      else text += '\n';
    }
    if (!text.trim()) {
      lines.push('');
      continue;
    }
    const level = headingLevel(paragraphXml);
    lines.push(level ? `${'#'.repeat(level)} ${text.trim()}` : text);
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}


function extractMarkdown(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_DOCX_BYTES) {
    throw new Error('Word 文档过大（上限 64 MB）');
  }
  const entries = readZipEntries(buffer);
  const entry = entries.get('word/document.xml');
  if (!entry) throw new Error('不是有效的 Word 文档（缺少 word/document.xml）');
  const xmlBuffer = readZipEntry(buffer, entry);
  if (xmlBuffer.length > MAX_XML_BYTES) throw new Error('Word 文档内容过大');
  return documentXmlToMarkdown(xmlBuffer.toString('utf8'));
}

module.exports = { extractMarkdown, documentXmlToMarkdown, readZipEntries };
