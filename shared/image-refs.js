(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InkImageRefs = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const IMAGE_TYPES = {
    png: { mime: 'image/png', ext: '.png' },
    jpeg: { mime: 'image/jpeg', ext: '.jpg' },
    gif: { mime: 'image/gif', ext: '.gif' },
    webp: { mime: 'image/webp', ext: '.webp' },
    bmp: { mime: 'image/bmp', ext: '.bmp' },
  };
  const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
  const ALLOWED_MIMES = new Set(Object.values(IMAGE_TYPES).map((item) => item.mime));
  const ALIGNMENTS = new Set(['left', 'center', 'right']);

  function normalizeRel(value) {
    let text = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!text) return '';
    const out = [];
    for (const part of text.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!out.length) return null;
        out.pop();
      } else {
        out.push(part);
      }
    }
    return out.join('/');
  }

  function cleanRef(value) {
    let src = String(value || '').trim();
    if (!src) return '';
    if (/^(https?:|data:|blob:|mailto:|javascript:)/i.test(src)) return '';
    if (src.startsWith('<') && src.endsWith('>')) src = src.slice(1, -1);
    src = src.split('#')[0].split('?')[0];
    try {
      src = decodeURIComponent(src);
    } catch (_) {
      
    }
    return src.trim();
  }

  
  function resolveImagePath(docPath, src) {
    const clean = cleanRef(src);
    if (!clean) return '';
    if (clean.startsWith('/')) return normalizeRel(clean);
    const doc = normalizeRel(docPath || '');
    if (doc === null) return null;
    const dir = doc.includes('/') ? doc.slice(0, doc.lastIndexOf('/')) : '';
    return normalizeRel(dir ? `${dir}/${clean}` : clean);
  }

  function isWorkspaceAssetPath(rel) {
    return typeof rel === 'string' && /^assets\//.test(rel);
  }

  function codeRanges(text) {
    const ranges = [];
    let m;
    const fenced = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[^\n]*(?=\n|$)/g;
    while ((m = fenced.exec(text))) {
      const start = m.index + (m[1] ? m[1].length : 0);
      ranges.push([start, m.index + m[0].length]);
    }
    const inline = /`[^`\n]+`/g;
    while ((m = inline.exec(text))) ranges.push([m.index, m.index + m[0].length]);
    ranges.sort((a, b) => a[0] - b[0]);
    return ranges;
  }

  function inRanges(ranges, from, to) {
    for (const [start, end] of ranges) {
      if (from < end && to > start) return true;
      if (start > to) break;
    }
    return false;
  }

  const IMAGE_RE = /!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\n\s]+))(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\s*\)/g;

  function findImages(text, { skipCode = true } = {}) {
    const src = String(text || '');
    const ranges = skipCode ? codeRanges(src) : [];
    const result = [];
    IMAGE_RE.lastIndex = 0;
    let m;
    while ((m = IMAGE_RE.exec(src))) {
      const from = m.index;
      const to = from + m[0].length;
      if (ranges.length && inRanges(ranges, from, to)) continue;
      const before = src.slice(0, from);
      const line = before.split('\n').length;
      const lineStart = before.lastIndexOf('\n') + 1;
      const after = src.slice(to);
      const lineEnd = after.indexOf('\n') < 0 ? src.length : to + after.indexOf('\n');
      const lineText = src.slice(lineStart, lineEnd);
      result.push({
        from,
        to,
        line,
        column: from - lineStart + 1,
        alt: m[1] || '',
        src: m[2] || m[3] || '',
        title: m[4] || m[5] || '',
        raw: m[0],
        lineStart,
        lineEnd,
        lineText,
      });
    }
    return result;
  }

  function parseImageMeta(line) {
    const m = String(line || '').match(/^\s*<!--\s*ink:img\s+(\{[\s\S]*\})\s*-->\s*$/);
    if (!m) return null;
    try {
      return JSON.parse(m[1]);
    } catch (_) {
      return null;
    }
  }

  function normalizeMeta(input) {
    const meta = input && typeof input === 'object' ? input : {};
    let width = Number(meta.width);
    if (!Number.isFinite(width) || width <= 0) width = 60;
    width = Math.min(100, Math.max(10, Math.round(width)));
    const align = ALIGNMENTS.has(meta.align) ? meta.align : 'center';
    return { width, align };
  }

  function metaComment(input) {
    const meta = normalizeMeta(input);
    if (meta.width === 60 && meta.align === 'center') return '';
    return `<!-- ink:img ${JSON.stringify(meta)} -->`;
  }

  function escapeAlt(value) {
    return String(value || '').replace(/\r?\n/g, ' ').replace(/\]/g, '\\]');
  }

  function buildImageMarkdown({ src, alt = '', title = '', width = 60, align = 'center' } = {}) {
    const safeSrc = String(src || '').trim();
    if (!safeSrc) throw new Error('图片路径不能为空');
    if (/^(javascript|vbscript|file):/i.test(safeSrc) || /[\u0000-\u001f]/.test(safeSrc)) {
      throw new Error('图片路径不合法');
    }
    const srcText = /[\s()<>]/.test(safeSrc) ? `<${safeSrc}>` : safeSrc;
    let line = `![${escapeAlt(alt)}](${srcText}${title ? ` "${String(title).replace(/"/g, '\\"')}"` : ''})`;
    const comment = metaComment({ width, align });
    if (comment) line += `\n${comment}`;
    return line;
  }

  function imageMetaAt(text, image) {
    if (!image) return null;
    const source = String(text || '');
    const after = source.slice(image.to);
    const newline = after.indexOf('\n');
    if (newline < 0) return null;
    const nextStart = image.to + newline + 1;
    const nextEnd = source.indexOf('\n', nextStart);
    const next = source.slice(nextStart, nextEnd < 0 ? source.length : nextEnd);
    return parseImageMeta(next);
  }

  function isImageOnlyLine(image) {
    if (!image) return false;
    return image.lineText.trim() === image.raw.trim();
  }

  function replaceImageTokens(text, replacer) {
    const images = findImages(text);
    if (!images.length) return String(text || '');
    let out = '';
    let cursor = 0;
    for (const image of images) {
      out += text.slice(cursor, image.from);
      const value = replacer(image);
      out += value === undefined || value === null ? image.raw : String(value);
      cursor = image.to;
    }
    out += text.slice(cursor);
    return out;
  }

  return {
    IMAGE_TYPES,
    ALLOWED_EXTS,
    ALLOWED_MIMES,
    normalizeRel,
    cleanRef,
    resolveImagePath,
    isWorkspaceAssetPath,
    findImages,
    parseImageMeta,
    imageMetaAt,
    normalizeMeta,
    metaComment,
    buildImageMarkdown,
    isImageOnlyLine,
    replaceImageTokens,
  };
});
