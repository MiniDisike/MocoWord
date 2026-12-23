'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const sanitizeHtml = require('sanitize-html');
const imageRefs = require('../shared/image-refs');
const imageAssets = require('./assets');
const i18n = require('../shared/i18n');
const tr = (value) => i18n.t(value);

let markedInstance = null;
async function getMarked() {
  if (!markedInstance) {
    const { Marked } = await import('marked');
    markedInstance = new Marked({ gfm: true, breaks: true });
  }
  return markedInstance;
}



const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: day };
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dt = dosDateTime();
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const method = entry.store ? 0 : 8;
    const compressed = method === 0 ? data : zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const flags = 0x0800; 
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dt.time, 10);
    local.writeUInt16LE(dt.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); 
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dt.time, 12);
    central.writeUInt16LE(dt.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function readZip(buffer) {
  const eocd = (() => {
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
      if (buffer.readUInt32LE(i) === 0x06054b50) return i;
    }
    return -1;
  })();
  if (eocd < 0) throw new Error('ZIP 缺少 EOCD');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let cursor = centralOffset;
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP 条目本地头损坏：${name}`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(compressed) : zlib.inflateRawSync(compressed);
    entries.push({
      name,
      method,
      size,
      compressedSize,
      data,
      localOffset,
      localNameLen,
      localExtraLen,
      flags: buffer.readUInt16LE(localOffset + 6),
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, eocd };
}



function checkXml(text, label = 'XML') {
  const errors = [];
  const src = String(text || '');
  const stack = [];
  let i = 0;
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'param', 'source', 'track', 'wbr']);
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      const tail = src.slice(i);
      const bad = tail.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
      if (bad) errors.push(`${label} 有未转义的 &：…${tail.slice(Math.max(0, bad.index - 20), bad.index + 20)}…`);
      break;
    }
    const textPart = src.slice(i, lt);
    const bad = textPart.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
    if (bad) errors.push(`${label} 有未转义的 &：…${textPart.slice(Math.max(0, bad.index - 20), bad.index + 20)}…`);
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) {
        errors.push(`${label} 注释未闭合`);
        break;
      }
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end < 0) {
        errors.push(`${label} CDATA 未闭合`);
        break;
      }
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end < 0) {
        errors.push(`${label} 处理指令未闭合`);
        break;
      }
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt + 2);
      if (end < 0) {
        errors.push(`${label} DOCTYPE 未闭合`);
        break;
      }
      i = end + 1;
      continue;
    }
    const gt = findTagEnd(src, lt);
    if (gt < 0) {
      errors.push(`${label} 标签未闭合：${src.slice(lt, lt + 80)}`);
      break;
    }
    const raw = src.slice(lt + 1, gt);
    const closing = raw.startsWith('/');
    const selfClose = raw.endsWith('/');
    const body = (closing ? raw.slice(1) : raw.replace(/\/$/, '')).trim();
    const name = body.split(/\s/)[0];
    if (!name) {
      errors.push(`${label} 空标签`);
      i = gt + 1;
      continue;
    }
    if (!closing) {
      const attrPart = body.slice(name.length);
      const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let m;
      let consumed = '';
      while ((m = attrRe.exec(attrPart))) {
        consumed += m[0];
        const value = m[3] !== undefined ? m[3] : m[4];
        if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(value)) {
          errors.push(`${label} 属性值有未转义的 &：${name} ${m[1]}`);
        }
      }
      const leftover = attrPart.replace(attrRe, '').replace(/\s+/g, '');
      if (leftover) errors.push(`${label} 标签属性格式不正确：<${name}${attrPart}>`);
      if (!selfClose) {
        if (voidTags.has(name.toLowerCase())) errors.push(`${label} XHTML 空元素必须自闭合：<${name}>`);
        else stack.push(name);
      }
    } else {
      const open = stack.pop();
      if (open !== name) errors.push(`${label} 标签不匹配：期望 </${open || '无'}>，实际 </${name}>`);
    }
    i = gt + 1;
  }
  if (stack.length) errors.push(`${label} 标签未闭合：${stack.join(' > ')}`);
  return errors;
}

function findTagEnd(src, start) {
  let quote = null;
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}



function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeVoidTags(html) {
  return String(html || '')
    .replace(/<(br|hr|img|link|meta|input)(\b[^<>]*?)(?<!\/)\s*>/gi, '<$1$2/>')
    .replace(/<br\s*\/>/gi, '<br/>')
    .replace(/<hr\s*\/>/gi, '<hr/>');
}

function coverSvg(title, author) {
  
  const safeTitle = escapeXml(String(title || '').slice(0, 40));
  const safeAuthor = escapeXml(String(author || '').slice(0, 28));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1800" viewBox="0 0 1200 1800">
  <rect width="1200" height="1800" fill="#fbf7ee"/>
  <rect x="70" y="70" width="1060" height="1660" fill="none" stroke="#8a6536" stroke-width="3"/>
  <circle cx="600" cy="460" r="88" fill="none" stroke="#8a6536" stroke-width="3"/>
  <text x="600" y="480" text-anchor="middle" font-family="serif" font-size="72" fill="#8a6536">墨</text>
  <text x="600" y="760" text-anchor="middle" font-family="serif" font-size="78" fill="#28241f">${safeTitle}</text>
  <text x="600" y="900" text-anchor="middle" font-family="serif" font-size="38" fill="#7b7267">${safeAuthor}</text>
  <text x="600" y="1580" text-anchor="middle" font-family="serif" font-size="28" fill="#7b7267">${escapeXml(tr('墨Co · 离线电子书'))}</text>
</svg>`;
}

function imageHtml(image, meta, srcPath) {
  const width = meta?.width ? Math.min(100, Math.max(10, Number(meta.width) || 60)) : 60;
  const align = ['left', 'center', 'right'].includes(meta?.align) ? meta.align : 'center';
  const caption = image.alt
    ? `<figcaption>${escapeXml(image.alt)}</figcaption>`
    : '';
  return `<figure class="ink-figure ink-align-${align}"><img src="${escapeXml(srcPath)}" alt="${escapeXml(
    image.alt || ''
  )}" width="${width}%"/>${caption}</figure>`;
}

async function buildEpub({ workspace, docs, options = {}, onProgress, isCancelled }) {
  const title = String(options.title || workspace.manifest.title || tr('未命名文档集')).trim() || tr('未命名文档集');
  const author = String(options.author || workspace.manifest.author || '').trim();
  const language = String(options.language || 'zh-CN').slice(0, 20);
  if (!docs.length) throw new Error('没有可导出的章节');
  const marked = await getMarked();
  const images = new Map();
  const chapters = [];
  const tocGroups = new Map();
  for (let i = 0; i < docs.length; i += 1) {
    if (isCancelled?.()) {
      const err = new Error('导出已取消');
      err.code = 'cancelled';
      throw err;
    }
    const doc = docs[i];
    onProgress?.({
      phase: 'chapters',
      percent: Math.round((i / Math.max(1, docs.length)) * 70),
      message: `排版章节 ${i + 1}/${docs.length}`,
    });
    let content = String(doc.content || '');
    const refs = imageRefs.findImages(content);
    let out = '';
    let cursor = 0;
    for (const image of refs) {
      out += content.slice(cursor, image.from);
      if (options.includeImages === false) {
        out += image.alt || '';
        cursor = image.to;
        continue;
      }
      const rel = imageRefs.resolveImagePath(doc.path || '', image.src);
      if (!rel || !imageRefs.isWorkspaceAssetPath(rel)) {
        throw new Error(`章节「${doc.title}」第 ${image.line} 行的图片不在工作区 assets/ 内：${image.src}`);
      }
      let entry = images.get(rel);
      if (!entry) {
        const { asset, data } = await workspace.readAssetByPath(rel);
        const ext = imageAssets.sniffImage(data)?.ext || path.extname(asset.path) || '.png';
        const fileName = `images/img-${String(images.size + 1).padStart(3, '0')}${ext}`;
        entry = { rel, fileName, data, mime: asset.mime, size: data.length, asset };
        images.set(rel, entry);
      }
      const meta = imageRefs.imageMetaAt(content, image) || imageRefs.normalizeMeta({});
      const only = image.lineText.trim() === image.raw.trim();
      if (only) out += `\n\n${imageHtml(image, meta, entry.fileName)}\n\n`;
      else out += imageHtml(image, meta, entry.fileName);
      cursor = image.to;
    }
    out += content.slice(cursor);
    const raw = marked.parse(out);
    const sanitized = sanitizeHtml(raw, {
      allowedTags: sanitizeHtml.defaults.allowedTags.concat([
        'img',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'figure',
        'figcaption',
        'section',
      ]),
      allowedAttributes: {
        a: ['href', 'title'],
        img: ['src', 'alt', 'title', 'width'],
        figure: ['class'],
        section: ['class', 'epub:type'],
      },
      allowedSchemes: ['http', 'https', 'mailto'],
      allowedSchemesByTag: { img: [] },
      exclusiveFilter: (frame) => frame.tag === 'img' && !/^images\//.test(frame.attribs.src || ''),
    });
    const bodyHtml = normalizeVoidTags(sanitized);
    const chapterFile = `chapter-${String(i + 1).padStart(3, '0')}.xhtml`;
    const chapterTitle = doc.title || `第 ${i + 1} 章`;
    const page = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(
      language
    )}" xml:lang="${escapeXml(language)}">
<head><meta charset="utf-8"/><title>${escapeXml(chapterTitle)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body><section epub:type="chapter" class="chapter">${bodyHtml}</section></body>
</html>`;
    const xmlErrors = checkXml(page, chapterFile);
    if (xmlErrors.length) throw new Error(`EPUB 章节 XHTML 不合格：${xmlErrors[0]}`);
    chapters.push({ doc, file: chapterFile, title: chapterTitle, xhtml: page });
    const volume = doc.volumeTitle || '';
    if (!tocGroups.has(volume)) tocGroups.set(volume, []);
    tocGroups.get(volume).push({ title: chapterTitle, file: chapterFile });
  }
  onProgress?.({ phase: 'package', percent: 78, message: '生成 EPUB 结构…' });
  if (isCancelled?.()) {
    const err = new Error('导出已取消');
    err.code = 'cancelled';
    throw err;
  }
  let cover = null;
  if (options.coverPath) {
    const buffer = await fsp.readFile(options.coverPath);
    const info = imageAssets.validateImageBuffer(buffer, path.basename(options.coverPath));
    cover = { data: buffer, ext: info.ext, mime: info.mime, svg: false, file: `cover${info.ext}` };
  } else {
    cover = {
      data: Buffer.from(coverSvg(title, author), 'utf8'),
      ext: '.svg',
      mime: 'image/svg+xml',
      svg: true,
      file: 'cover.svg',
    };
  }
  const navItems = [];
  for (const [volume, items] of tocGroups) {
    if (volume) {
      navItems.push(
        `<li><span>${escapeXml(volume)}</span><ol>${items
          .map((item) => `<li><a href="${item.file}">${escapeXml(item.title)}</a></li>`)
          .join('')}</ol></li>`
      );
    } else {
      for (const item of items) {
        navItems.push(`<li><a href="${item.file}">${escapeXml(item.title)}</a></li>`);
      }
    }
  }
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(
    language
  )}" xml:lang="${escapeXml(language)}">
<head><meta charset="utf-8"/><title>${escapeXml(tr('目录'))}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body><nav epub:type="toc" id="toc"><h1>${escapeXml(tr('目录'))}</h1><ol>${navItems.join('')}</ol></nav></body>
</html>`;
  const navErrors = checkXml(nav, 'nav.xhtml');
  if (navErrors.length) throw new Error(`EPUB nav.xhtml 不合格：${navErrors[0]}`);
  const coverPage = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(
    language
  )}" xml:lang="${escapeXml(language)}">
<head><meta charset="utf-8"/><title>${escapeXml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body><section epub:type="cover" class="cover-page"><img src="${cover.file}" alt="${escapeXml(
    title
  )}"/><h1>${escapeXml(title)}</h1><p>${escapeXml(author)}</p></section></body>
</html>`;
  const coverErrors = checkXml(coverPage, 'cover.xhtml');
  if (coverErrors.length) throw new Error(`EPUB 封面页不合格：${coverErrors[0]}`);
  const uuid = crypto.randomUUID();
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const manifestItems = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    `<item id="cover-image" href="${cover.file}" media-type="${cover.mime}" properties="cover-image"/>`,
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
  ];
  for (let i = 0; i < chapters.length; i += 1) {
    manifestItems.push(
      `<item id="chapter-${i + 1}" href="${chapters[i].file}" media-type="application/xhtml+xml"/>`
    );
  }
  const imageEntries = [...images.values()];
  for (let i = 0; i < imageEntries.length; i += 1) {
    manifestItems.push(
      `<item id="img-${i + 1}" href="${imageEntries[i].fileName}" media-type="${imageEntries[i].mime}"/>`
    );
  }
  const spine = [
    '<itemref idref="cover"/>',
    ...(options.toc === false ? [] : ['<itemref idref="nav"/>']),
    ...chapters.map((_, i) => `<itemref idref="chapter-${i + 1}"/>`),
  ];
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${escapeXml(
    language
  )}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${uuid}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${escapeXml(language)}</dc:language>
    ${author ? `<dc:creator>${escapeXml(author)}</dc:creator>` : ''}
    <meta property="dcterms:modified">${modified}</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine>
    ${spine.join('\n    ')}
  </spine>
</package>`;
  const opfErrors = checkXml(opf, 'content.opf');
  if (opfErrors.length) throw new Error(`EPUB content.opf 不合格：${opfErrors[0]}`);
  const style = `html,body{margin:0;padding:0;background:#fbf7ee;color:#28241f;}
body{font-family:"Songti SC","Noto Serif CJK SC","Source Han Serif SC",SimSun,serif;line-height:1.9;}
h1,h2,h3,h4,h5,h6{font-family:inherit;line-height:1.35;}
p{margin:0 0 .2em;text-indent:2em;text-align:justify;}
blockquote{margin:1.2em 0;padding-left:1em;border-left:2px solid #e5dccd;color:#7b7267;}
blockquote p{text-indent:0;}
pre{background:#f1eadc;padding:1em;overflow:auto;white-space:pre-wrap;}
code{font-family:Consolas,monospace;}
img{max-width:100%;height:auto;}
.ink-figure{display:block;margin:1.2em 0;text-indent:0;}
.ink-figure img{display:block;margin:0 auto;}
.ink-align-left img{margin-left:0;}
.ink-align-right img{margin-right:0;}
.ink-figure figcaption{text-align:center;color:#7b7267;font-size:.9em;margin-top:.3em;}
.cover-page{text-align:center;padding:0;margin:0;}
.cover-page img{max-width:100%;max-height:100vh;display:block;margin:0 auto;}
.cover-page h1{font-size:2em;margin:1em 0 .3em;}
.cover-page p{text-indent:0;color:#7b7267;}
.chapter h1{text-align:center;margin:1.2em 0 1.6em;}
`;
  const container = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;
  const containerErrors = checkXml(container, 'container.xml');
  if (containerErrors.length) throw new Error(`EPUB container.xml 不合格：${containerErrors[0]}`);
  const entries = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'ascii'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8') },
    { name: 'OEBPS/content.opf', data: Buffer.from(opf, 'utf8') },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav, 'utf8') },
    { name: 'OEBPS/cover.xhtml', data: Buffer.from(coverPage, 'utf8') },
    { name: 'OEBPS/style.css', data: Buffer.from(style, 'utf8') },
    { name: `OEBPS/${cover.file}`, data: cover.data },
  ];
  for (const chapter of chapters) entries.push({ name: `OEBPS/${chapter.file}`, data: Buffer.from(chapter.xhtml, 'utf8') });
  for (const image of imageEntries) entries.push({ name: `OEBPS/${image.fileName}`, data: image.data });
  const buffer = createZip(entries);
  const validation = validateEpub(buffer);
  if (!validation.ok) throw new Error(`EPUB 自检失败：${validation.errors[0] || '未知错误'}`);
  onProgress?.({ phase: 'done', percent: 100, message: 'EPUB 生成完成' });
  return {
    buffer,
    chapters: chapters.length,
    images: imageEntries.length,
    bytes: buffer.length,
    validation,
  };
}

function validateEpub(buffer) {
  const errors = [];
  let zip;
  try {
    zip = readZip(buffer);
  } catch (err) {
    return { ok: false, errors: [`ZIP 读取失败：${err.message}`], entries: [] };
  }
  const names = zip.entries.map((entry) => entry.name);
  const first = zip.entries[0];
  if (!first || first.name !== 'mimetype') errors.push('mimetype 不是第一个条目');
  if (!first || first.method !== 0) errors.push('mimetype 必须 STORED（不压缩）');
  if (!first || first.localOffset !== 0) errors.push('mimetype 不是文件开头');
  if (first) {
    const expected = Buffer.from('application/epub+zip', 'ascii');
    if (!first.data.equals(expected)) errors.push('mimetype 内容不正确');
    if (first.localExtraLen !== 0) errors.push('mimetype 本地头不能有 extra field');
    if (first.flags !== 0x0800) errors.push('mimetype 文件名标志异常');
  }
  for (const required of ['META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml']) {
    if (!names.includes(required)) errors.push(`缺少必需条目：${required}`);
  }
  const map = new Map(zip.entries.map((entry) => [entry.name, entry]));
  const container = map.get('META-INF/container.xml')?.data.toString('utf8') || '';
  const opf = map.get('OEBPS/content.opf')?.data.toString('utf8') || '';
  const nav = map.get('OEBPS/nav.xhtml')?.data.toString('utf8') || '';
  for (const [label, content] of [
    ['container.xml', container],
    ['content.opf', opf],
    ['nav.xhtml', nav],
  ]) {
    if (!content) continue;
    errors.push(...checkXml(content, label));
  }
  if (!/<rootfile[^>]+full-path="OEBPS\/content\.opf"/.test(container)) {
    errors.push('container.xml 没有指向 OEBPS/content.opf');
  }
  if (!/<package[^>]+version="3\.0"/.test(opf)) errors.push('content.opf 不是 EPUB3');
  if (!/<dc:title>[^<]+<\/dc:title>/.test(opf)) errors.push('content.opf 缺少 dc:title');
  if (!/<dc:language>[^<]+<\/dc:language>/.test(opf)) errors.push('content.opf 缺少 dc:language');
  if (!/<meta property="dcterms:modified">/.test(opf)) errors.push('content.opf 缺少 dcterms:modified');
  if (!/properties="nav"/.test(opf)) errors.push('content.opf 缺少 nav');
  const manifest = new Map();
  for (const m of opf.matchAll(/<item\s+([^>]+)\/>/g)) {
    const attrs = m[1];
    const id = attrs.match(/id="([^"]+)"/)?.[1];
    const href = attrs.match(/href="([^"]+)"/)?.[1];
    const media = attrs.match(/media-type="([^"]+)"/)?.[1];
    const properties = attrs.match(/properties="([^"]+)"/)?.[1] || '';
    if (id && href) manifest.set(id, { href, media, properties });
  }
  for (const [id, item] of manifest) {
    const target = `OEBPS/${item.href}`;
    if (!names.includes(target)) errors.push(`manifest 引用不存在：${id} -> ${item.href}`);
  }
  const spine = [...opf.matchAll(/<itemref\s+idref="([^"]+)"/g)].map((m) => m[1]);
  if (!spine.length) errors.push('spine 为空');
  for (const id of spine) if (!manifest.has(id)) errors.push(`spine 引用不存在：${id}`);
  const coverItem = [...manifest.values()].find((item) => item.properties.split(/\s+/).includes('cover-image'));
  if (!coverItem) errors.push('缺少封面图 properties="cover-image"');
  const navEntry = map.get('OEBPS/nav.xhtml');
  if (navEntry) {
    const navText = navEntry.data.toString('utf8');
    if (!/epub:type="toc"/.test(navText)) errors.push('nav.xhtml 缺少 epub:type="toc"');
    for (const m of navText.matchAll(/href="([^"#]+)"/g)) {
      const target = `OEBPS/${m[1]}`;
      if (!names.includes(target)) errors.push(`nav.xhtml 引用不存在：${m[1]}`);
    }
  }
  for (const entry of zip.entries) {
    if (entry.name.endsWith('.xhtml')) {
      const text = entry.data.toString('utf8');
      errors.push(...checkXml(text, entry.name));
    }
  }
  for (const entry of zip.entries) {
    if (entry.name.startsWith('OEBPS/images/') || /^OEBPS\/cover\.(png|jpg|jpeg|gif|webp|bmp|svg)$/.test(entry.name)) {
      if (/\.svg$/.test(entry.name)) {
        const svg = entry.data.toString('utf8');
        const svgErrors = checkXml(svg, entry.name);
        errors.push(...svgErrors);
        if (!/<svg[\s>]/.test(svg)) errors.push(`封面 SVG 不是合法图片：${entry.name}`);
      } else if (!imageAssets.sniffImage(entry.data)) {
        errors.push(`图片字节不是合法图片：${entry.name}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, entries: names };
}

module.exports = {
  buildEpub,
  validateEpub,
  createZip,
  readZip,
  checkXml,
  coverSvg,
};
