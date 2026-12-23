'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { BrowserWindow, dialog } = require('electron');
const sanitizeHtml = require('sanitize-html');
const {
  stripMarkdown,
  splitChapterHeading,
  safeFileStem,
  countCharacters,
  normalizeEol,
} = require('./util');
const imageRefs = require('../shared/image-refs');
const annotations = require('../shared/annotations');
const richText = require('../shared/rich-text');
const imageAssets = require('./assets');
const i18n = require('../shared/i18n');
const tr = (value) => i18n.t(value);


function normalizeSpanTag(tagName, attribs) {
  const next = { ...attribs };
  const css = richText.styleToCss(richText.normalizeStyle(attribs.style || ''));
  if (css) next.style = css;
  else delete next.style;
  return { tagName: 'span', attribs: next };
}

const SPAN_ALLOWED_STYLES = {
  color: [/^#[0-9a-f]{6}$/i],
  'background-color': [/^#[0-9a-f]{6}$/i],
  'font-family': [/^[\w\s,'"\u3400-\u9fff-]+$/],
  'font-size': [/^\d{1,2}px$/],
  'text-decoration': [/^underline$/],
  display: [/^block$/],
  'text-align': [/^(left|center|right|justify)$/],
};

let markedInstance = null;

async function getMarked() {
  if (!markedInstance) {
    const { Marked } = await import('marked');
    markedInstance = new Marked({ gfm: true, breaks: true });
  }
  return markedInstance;
}

async function renderMarkdown(content) {
  const marked = await getMarked();
  const raw = marked.parse(annotations.stripAnnotations(String(content || '')));
  return sanitizeHtml(raw, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'details',
      'summary',
      'figure',
      'figcaption',
      'span',
    ]),
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height', 'class'],
      code: ['class'],
      th: ['align'],
      td: ['align'],
      span: ['class', 'style'],
      figure: ['class'],
    },
    allowedStyles: { span: SPAN_ALLOWED_STYLES },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, rel: 'noreferrer noopener', target: '_blank' },
      }),
      span: normalizeSpanTag,
    },
  });
}

function chapterWithHeading(doc) {
  const title = doc.title || path.basename(doc.path || '未命名').replace(/\.[^.]+$/, '');
  const content = String(doc.content || '');
  if (/^\s*#\s+\S/.test(content)) return content;
  return `# ${title}\n\n${content}`;
}

function firstHeadingText(content) {
  const lines = normalizeEol(String(content || '')).split('\n');
  let index = 0;
  while (index < lines.length && !lines[index].trim()) index += 1;
  if (index >= lines.length) return '';
  const m = lines[index].match(/^#\s+(.+?)\s*$/);
  return m ? m[1].trim() : '';
}

function sameExportTitle(a, b) {
  const norm = (value) =>
    String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase();
  return Boolean(norm(a)) && norm(a) === norm(b);
}

function cleanDocsOf(docs) {
  return (Array.isArray(docs) ? docs : []).map((doc) => ({
    ...doc,
    content: annotations.stripAnnotations(doc.content || ''),
  }));
}

function markdownImageToken(image, src) {
  const alt = String(image.alt || '').replace(/\r?\n/g, ' ').replace(/\]/g, '\\]');
  const safe = /[\s()<>]/.test(src) ? `<${src}>` : src;
  const title = image.title ? ` "${String(image.title).replace(/"/g, '\\"')}"` : '';
  return `![${alt}](${safe}${title})`;
}

function rewriteImageLinks(content, doc, mapper) {
  if (!mapper) return String(content || '');
  return imageRefs.replaceImageTokens(content, (image) => {
    const next = mapper(doc, image);
    return next ? markdownImageToken(image, next) : undefined;
  });
}

function relativeLink(fromDir, target) {
  let rel = path.relative(fromDir, target).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function buildMarkdown(title, docs, options = {}) {
  const cleanDocs = cleanDocsOf(docs);
  
  
  const onlyDoc = cleanDocs.length === 1 ? cleanDocs[0] : null;
  const onlyHeading = onlyDoc ? firstHeadingText(chapterWithHeading(onlyDoc)) : '';
  const skipOuterTitle = Boolean(onlyDoc && onlyHeading && sameExportTitle(onlyHeading, title));
  const parts = [];
  if (!skipOuterTitle) parts.push(`# ${title}\n`);
  if (options.incompleteImages) {
    parts.push(
      tr('> 注意：本稿包含图片。当前导出只保留 Markdown 图片引用，图片文件未随文件打包；换电脑或分享前请同时复制 assets/ 目录。\n')
    );
  }
  for (const doc of cleanDocs) {
    parts.push(rewriteImageLinks(chapterWithHeading(doc), doc, options.mapImageSrc).trim());
  }
  if (options.incompleteImages) {
    const refs = collectImageRefs(cleanDocs);
    if (refs.length) {
      parts.push(tr('## 图片路径清单\n'));
      for (const ref of refs) {
        parts.push(tr(`- ${ref.docTitle} 第 ${ref.line} 行：${ref.src}${ref.resolved ? ` → ${ref.resolved}` : '（未解析）'}`));
      }
    }
  }
  return `${parts.join('\n\n---\n\n')}\n`;
}

function collectImageRefs(docs) {
  const refs = [];
  for (const doc of docs) {
    for (const image of imageRefs.findImages(doc.content || '')) {
      refs.push({
        docTitle: doc.title || '',
        line: image.line,
        src: image.src,
        resolved: imageRefs.resolveImagePath(doc.path || '', image.src),
      });
    }
  }
  return refs;
}

function materialsDirFor(outputPath) {
  const ext = path.extname(outputPath);
  return `${ext ? outputPath.slice(0, -ext.length) : outputPath}.materials`;
}

async function collectRelatedMaterials({ docs, loader, isCancelled }) {
  const files = new Map();
  for (const doc of docs) {
    for (const image of imageRefs.findImages(doc.content || '')) {
      if (isCancelled && isCancelled()) {
        const err = new Error('导出已取消');
        err.code = 'cancelled';
        throw err;
      }
      const rel = imageRefs.resolveImagePath(doc.path || '', image.src);
      if (!rel || !imageRefs.isWorkspaceAssetPath(rel)) continue;
      let entry = files.get(rel);
      if (!entry) {
        const loaded = await loader(doc.path || '', image.src);
        if (!loaded) continue;
        entry = {
          rel,
          mime: loaded.mime || '',
          data: loaded.data,
          refs: [],
        };
        files.set(rel, entry);
      }
      entry.refs.push({
        docId: doc.docId || null,
        docTitle: doc.title || '',
        line: image.line,
        src: image.src,
        alt: image.alt || '',
      });
    }
  }
  return [...files.values()];
}

function buildMaterialsReadme({ title, docs, files }) {
  const docLines = docs.map((doc) => `- ${doc.title || doc.path || doc.docId || ''}`).join('\n');
  const lines = [
    '墨Co 导出资料',
    '================',
    '',
    `本次导出的文档：${title || ''}`,
    '',
    '这个文件夹只保存所选文档实际引用到的图片等资料，不会复制整个资料库。',
    `共 ${files.length} 个资料文件，路径与清单见 materials.json。`,
    '',
    '文档清单：',
    docLines || '-（无）',
    '',
    'Markdown 导出已把图片链接改为本文件夹里的相对路径；TXT 等纯文本无法显示图片，可按 materials.json 的原位置对应查看。',
    '',
    '---',
    '',
    'MoCoWord export materials',
    '========================',
    '',
    'Only the files actually referenced by the exported documents are copied here; the shared library is not exported wholesale.',
    `${files.length} material file(s). See materials.json for the file list and original references.`,
    '',
  ];
  return lines.join('\n');
}

async function prepareRelatedMaterials({ docs, title, outputPath, loader, isCancelled }) {
  const materialsDir = materialsDirFor(outputPath);
  const files = await collectRelatedMaterials({ docs, loader, isCancelled });
  const manifest = {
    format: 'mocoword-export-materials',
    version: 1,
    createdAt: new Date().toISOString(),
    title,
    documents: docs.map((doc) => ({
      docId: doc.docId || null,
      title: doc.title || '',
      path: doc.path || '',
      type: doc.type || '',
    })),
    files: files.map((file) => ({
      path: file.rel,
      source: file.rel,
      mime: file.mime,
      bytes: file.data.length,
      references: file.refs,
    })),
  };
  return { materialsDir, files, manifest };
}

async function commitRelatedMaterials({ prepared }) {
  const { materialsDir, files, manifest } = prepared;
  const parent = path.dirname(materialsDir);
  const tempDir = path.join(
    parent,
    `.${path.basename(materialsDir)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  const backupDir = path.join(
    parent,
    `.${path.basename(materialsDir)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.bak`
  );
  await fsp.mkdir(tempDir, { recursive: true });
  try {
    for (const file of files) {
      const target = path.join(tempDir, ...file.rel.split('/'));
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, file.data);
    }
    await fsp.writeFile(
      path.join(tempDir, 'materials.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );
    await fsp.writeFile(
      path.join(tempDir, 'README.txt'),
      buildMaterialsReadme({ title: manifest.title, docs: manifest.documents, files }),
      'utf8'
    );
  } catch (err) {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  let hadOld = false;
  try {
    await fsp.rename(materialsDir, backupDir);
    hadOld = true;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }
  try {
    await fsp.rename(tempDir, materialsDir);
  } catch (err) {
    if (hadOld) await fsp.rename(backupDir, materialsDir).catch(() => {});
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  return {
    dir: materialsDir,
    files: files.length,
    rollback: async () => {
      await fsp.rm(materialsDir, { recursive: true, force: true }).catch(() => {});
      if (hadOld) await fsp.rename(backupDir, materialsDir).catch(() => {});
    },
    finalize: async () => {
      if (hadOld) await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function buildTxt(title, docs, options = {}) {
  const cleanDocs = cleanDocsOf(docs);
  const onlyDoc = cleanDocs.length === 1 ? cleanDocs[0] : null;
  const onlySplit = onlyDoc ? splitChapterHeading(onlyDoc.content || '', onlyDoc.title || '') : null;
  const skipOuterTitle = Boolean(onlySplit && sameExportTitle(onlySplit.heading, title));
  const lines = skipOuterTitle ? [] : [title, ''];
  for (const doc of cleanDocs) {
    const { heading, body } = splitChapterHeading(doc.content || '', doc.title || '');
    
    const cleanHeading = richText.decodeEntities(richText.stripRichTags(heading)).trim();
    const cleanBody = richText.decodeEntities(richText.stripRichTags(body));
    lines.push(cleanHeading, '', stripMarkdown(cleanBody).trim(), '', '');
  }
  if (options.incompleteImages) {
    const refs = collectImageRefs(cleanDocs);
    lines.push('', tr('图片路径清单（当前导出不包含图片文件）'), '');
    for (const ref of refs) {
      lines.push(tr(`[图片] ${ref.docTitle} 第 ${ref.line} 行：${ref.src}${ref.resolved ? ` → ${ref.resolved}` : ''}`));
    }
  }
  return lines.join('\r\n').replace(/\r\n{4,}/g, '\r\n\r\n\r\n');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function imageMetaAfterLine(content, image) {
  return imageRefs.imageMetaAt(content, image);
}

function imageTag(image, meta, src, extraClass = '') {
  const width = meta && meta.width ? ` width="${Math.min(100, Math.max(10, Number(meta.width) || 60))}%"` : '';
  const align = meta?.align === 'left' || meta?.align === 'right' || meta?.align === 'center' ? meta.align : '';
  const cls = `ink-export-image${align ? ` ink-img-${align}` : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return `<img src="${escapeAttr(src)}" alt="${escapeAttr(image.alt || '')}"${
    image.title ? ` title="${escapeAttr(image.title)}"` : ''
  }${width} class="${cls}" />`;
}

async function markdownWithImages(content, docPath, options = {}) {
  if (!options.resolveImage) return String(content || '');
  const text = String(content || '');
  const images = imageRefs.findImages(text);
  if (!images.length) return text;
  let out = '';
  let cursor = 0;
  for (const image of images) {
    out += text.slice(cursor, image.from);
    const meta = imageMetaAfterLine(text, image) || imageRefs.normalizeMeta({});
    let resolved = null;
    try {
      resolved = await options.resolveImage(docPath, image.src);
    } catch (_) {
      resolved = null;
    }
    if (!resolved) {
      out += `<span class="missing-image">[图片缺失：${escapeHtml(image.alt || image.src)}]</span>`;
    } else {
      out += imageTag(image, meta, resolved, '');
    }
    cursor = image.to;
  }
  out += text.slice(cursor);
  return out;
}

function buildHtml(title, author, docs, options = {}) {
  return (async () => {
    const toc = [];
    const sections = [];
    const groups = new Map();
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      const cleanContent = annotations.stripAnnotations(doc.content || '');
      const volume = doc.volumeTitle || '';
      if (!groups.has(volume)) groups.set(volume, []);
      const content = await markdownWithImages(chapterWithHeading({ ...doc, content: cleanContent }), doc.path || '', options);
      const marked = await getMarked();
      const raw = marked.parse(content);
      const html = sanitizeHtml(raw, {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat([
          'img',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'details',
          'summary',
          'figure',
          'figcaption',
          'span',
        ]),
        allowedAttributes: {
          a: ['href', 'name', 'target', 'rel'],
          img: ['src', 'alt', 'title', 'width', 'height', 'class'],
          code: ['class'],
          th: ['align'],
          td: ['align'],
          span: ['class', 'style'],
          figure: ['class'],
        },
        allowedStyles: { span: SPAN_ALLOWED_STYLES },
        allowedSchemes: ['http', 'https', 'mailto'],
        allowedSchemesByTag: { img: ['http', 'https', 'data'] },
        transformTags: { span: normalizeSpanTag },
      });
      const { heading } = splitChapterHeading(cleanContent, doc.title || `第 ${i + 1} 章`);
      const anchor = `chapter-${i + 1}`;
      groups.get(volume).push({ heading, anchor });
      sections.push(`<section class="chapter" id="${anchor}">${html}</section>`);
    }
    for (const [volume, chapters] of groups) {
      if (!volume) {
        for (const item of chapters) toc.push(`<li><a href="#${item.anchor}">${escapeHtml(item.heading)}</a></li>`);
      } else {
        toc.push(
          `<li class="toc-volume"><span>${escapeHtml(volume)}</span><ol>${chapters
            .map((item) => `<li><a href="#${item.anchor}">${escapeHtml(item.heading)}</a></li>`)
            .join('')}</ol></li>`
        );
      }
    }
    const date = new Date().toLocaleDateString(i18n.getLocale());
    const lang = escapeAttr(options.language || 'zh-CN');
    const tocHtml = options.toc === false ? '' : `<nav class="toc"><h2>${escapeHtml(tr('目录'))}</h2><ol>${toc.join('')}</ol></nav>`;
    const cover = options.coverDataUrl
      ? `<img class="cover-image" src="${escapeAttr(options.coverDataUrl)}" alt="${escapeAttr(title)}" />`
      : `<div class="mark">墨</div>`;
    return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { --ink:#28241f; --muted:#7b7267; --paper:#fbf7ee; --line:#e5dccd; --accent:#8a6536; }
  * { box-sizing: border-box; }
  body { margin:0; background:#eee8dc; color:var(--ink); font-family:"Songti SC","Noto Serif CJK SC","Source Han Serif SC",SimSun,serif; line-height:1.9; }
  .book { max-width: 42rem; margin: 0 auto; background:var(--paper); min-height:100vh; padding: 4.5rem 4.2rem 6rem; box-shadow:0 0 60px rgba(60,45,25,.12); }
  .cover { min-height: 72vh; display:flex; flex-direction:column; justify-content:center; align-items:center; text-align:center; border-bottom:1px solid var(--line); }
  .cover .mark { width:64px;height:64px;border:1px solid var(--accent);border-radius:50%;display:grid;place-items:center;color:var(--accent);font-size:28px;margin-bottom:2rem; }
  .cover h1 { font-size: 2.6rem; letter-spacing:.12em; margin:0 0 1rem; font-weight:600; }
  .cover .author { color:var(--muted); letter-spacing:.3em; }
  .cover .date { color:var(--muted); margin-top:2.4rem; font-size:.85rem; }
  .cover-image { max-width: 70%; max-height: 55vh; margin-bottom: 1.6rem; border:1px solid var(--line); }
  .toc { padding:2.5rem 0; border-bottom:1px solid var(--line); }
  .toc h2 { font-size:1.1rem; letter-spacing:.2em; color:var(--muted); font-weight:500; }
  .toc ol { padding-left:1.2rem; line-height:2.1; }
  .toc a { color:var(--ink); text-decoration:none; }
  .toc-volume > span { font-weight:600; }
  .chapter { padding-top: 2.8rem; }
  .chapter h1 { font-size:1.9rem; text-align:center; letter-spacing:.06em; margin: 1rem 0 2.4rem; font-weight:600; }
  .chapter h2 { font-size:1.35rem; margin-top:2.2rem; }
  .chapter h3 { font-size:1.12rem; margin-top:1.8rem; }
  .chapter p { margin: 0 0 .2rem; text-indent: 2em; text-align: justify; }
  .chapter blockquote { margin:1.4rem 0; padding:.2rem 0 .2rem 1.2rem; border-left:2px solid var(--line); color:var(--muted); }
  .chapter blockquote p { text-indent:0; }
  .chapter pre { background:#f1eadc; padding:1rem; overflow:auto; border-radius:6px; }
  .chapter code { font-family: Consolas, monospace; font-size:.9em; }
  .chapter hr { border:0; text-align:center; margin:2rem 0; }
  .chapter hr:after { content:"◆"; color:var(--line); }
  .chapter a { color:var(--accent); }
  .chapter .ink-export-image { max-width:100%; height:auto; display:block; margin:1.2rem auto; }
  .chapter .ink-img-left { margin-left:0; }
  .chapter .ink-img-right { margin-right:0; }
  .chapter .missing-image { color:#a14444; background:#f7e7e2; padding:.1rem .3rem; }
  .chapter table { border-collapse:collapse; width:100%; }
  .chapter th,.chapter td { border:1px solid var(--line); padding:.4rem .6rem; }
  .chapter .note-link { opacity:.62; font-size:.9em; text-decoration-style:dotted; }
  @media print {
    body { background:#fff; }
    .book { box-shadow:none; max-width:none; padding:0; }
    .cover { min-height: 0; height: 80vh; page-break-after: always; }
    .toc { page-break-after: always; }
    .chapter { page-break-before: always; padding-top:0; }
    .chapter:first-of-type { page-break-before: auto; }
    .ink-export-image { max-width: 100%; max-height: 235mm; }
    @page { size: A4; margin: 22mm 20mm; }
  }
  @media (max-width: 760px) { .book { padding: 2.5rem 1.4rem; } }
</style>
</head>
<body>
<div class="book">
  <header class="cover">
    ${cover}
    <h1>${escapeHtml(title)}</h1>
    <div class="author">${escapeHtml(author || '')}</div>
    <div class="date">${escapeHtml(date)} · ${escapeHtml(tr('墨Co导出'))}</div>
  </header>
  ${tocHtml}
  ${sections.join('\n')}
</div>
</body>
</html>`;
  })();
}

function inlineRuns(text, base = {}) {
  const runs = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index), ...base });
    const token = match[0];
    if (token.startsWith('**') || token.startsWith('__')) {
      runs.push({ text: token.slice(2, -2), bold: true, ...base });
    } else if (token.startsWith('`')) {
      runs.push({ text: token.slice(1, -1), font: 'Consolas', ...base });
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      runs.push({ text: m ? m[1] : token, underline: true, color: '8a6536', ...base });
    } else {
      runs.push({ text: token.slice(1, -1), italics: true, ...base });
    }
    last = match.index + token.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), ...base });
  if (!runs.length) runs.push({ text, ...base });
  return runs;
}

async function docxImageBuffer(data, mime) {
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/bmp') {
    return { data, type: imageAssets.docxImageType(mime) };
  }
  if (mime === 'image/webp') {
    try {
      const { nativeImage } = require('electron');
      const img = nativeImage.createFromBuffer(data);
      if (!img.isEmpty()) return { data: img.toPNG(), type: 'png' };
    } catch (_) {
      
    }
    throw new Error('Word 不支持 WebP 图片内嵌，请将该图片转换为 PNG 或 JPEG 后再导出');
  }
  throw new Error(`Word 不支持这种图片格式：${mime}`);
}

async function buildDocx(title, author, docs, options = {}) {
  const docx = await import('docx');
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    AlignmentType,
    PageBreak,
    TableOfContents,
    ImageRun,
  } = docx;

  const FONT = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '宋体' };
  const children = [];
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 2800, after: 500 },
      children: [new TextRun({ text: title, font: FONT, size: 56, bold: true })],
    })
  );
  if (author) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 300 },
        children: [new TextRun({ text: author, font: FONT, size: 26, color: '6b6258' })],
      })
    );
  }
  children.push(new Paragraph({ children: [new PageBreak()] }));
  if (options.toc !== false) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: tr('目录'), font: FONT, size: 32, bold: true })],
        spacing: { after: 300 },
      })
    );
    try {
      children.push(
        new TableOfContents(tr('目录'), {
          hyperlink: true,
          headingStyleRange: '1-3',
        })
      );
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } catch (_) {
      
    }
  }

  const addImage = async (doc, image, caption) => {
    if (!options.loadImage) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: tr(`[图片：${image.alt || image.src}]`), font: FONT, size: 22, color: '6b6258' })],
        })
      );
      return;
    }
    const loaded = await options.loadImage(doc, image.src);
    if (!loaded) throw new Error(`图片缺失：${image.src}（${doc.path || doc.title}）`);
    const converted = await docxImageBuffer(loaded.data, loaded.mime);
    let width = loaded.width || 0;
    let height = loaded.height || 0;
    if (!width || !height) {
      width = 600;
      height = 400;
    }
    const maxWidth = 600;
    if (width > maxWidth) {
      height = Math.round((height * maxWidth) / width);
      width = maxWidth;
    }
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 120, after: 80 },
        children: [
          new ImageRun({
            data: converted.data,
            type: converted.type,
            transformation: { width: Math.max(30, Math.round(width)), height: Math.max(30, Math.round(height)) },
          }),
        ],
      })
    );
    if (caption) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 160 },
          children: [new TextRun({ text: caption, font: FONT, size: 20, color: '6b6258' })],
        })
      );
    }
  };

  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i];
    if (i > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
    const cleanContent = annotations.stripAnnotations(doc.content || '');
    const { heading, body } = splitChapterHeading(cleanContent, doc.title || `第 ${i + 1} 章`);
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        alignment: AlignmentType.CENTER,
        spacing: { before: 200, after: 400 },
        children: [new TextRun({ text: richText.stripRichTags(heading), font: FONT, size: 36, bold: true })],
      })
    );
    const lines = normalizeEol(body).split('\n');
    let inCode = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/\s+$/, '');
      if (/^\s*<!--\s*ink:img\b/.test(line)) continue;
      if (/^```/.test(line.trim())) {
        inCode = !inCode;
        continue;
      }
      if (!line.trim()) continue;
      if (inCode) {
        children.push(
          new Paragraph({
            spacing: { line: 300, after: 0 },
            children: [new TextRun({ text: line, font: 'Consolas', size: 20 })],
          })
        );
        continue;
      }
      
      const richModel = richText.parseLine(line);
      const plainLine = richText.stripRichTags(line);
      const lineAlign = richModel.align
        ? {
            left: AlignmentType.LEFT,
            center: AlignmentType.CENTER,
            right: AlignmentType.RIGHT,
            justify: AlignmentType.JUSTIFIED,
          }[richModel.align]
        : null;
      const images = imageRefs.findImages(line);
      if (images.length) {
        const only = images.length === 1 && plainLine.trim() === images[0].raw;
        if (only) {
          const meta = imageRefs.imageMetaAt(body, images[0]);
          await addImage(doc, images[0], images[0].alt || meta?.caption || '');
          continue;
        }
        for (const image of images) await addImage(doc, image, image.alt || '');
        let stripped = imageRefs.replaceImageTokens(plainLine, (image) => image.alt || '');
        stripped = stripped.replace(/\s+/g, ' ').trim();
        if (!stripped) continue;
      }
      const headingMatch = plainLine.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.min(3, headingMatch[1].length);
        children.push(
          new Paragraph({
            heading: level === 1 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
            spacing: { before: 260, after: 120 },
            children: [new TextRun({ text: headingMatch[2], font: FONT, size: level === 1 ? 30 : 26, bold: true })],
          })
        );
        continue;
      }
      const quote = plainLine.match(/^\s*>\s?(.*)$/);
      if (quote) {
        children.push(
          new Paragraph({
            spacing: { line: 360, after: 80 },
            indent: { left: 360 },
            children: inlineRuns(quote[1], { font: FONT, italics: true, color: '6b6258', size: 22 }),
          })
        );
        continue;
      }
      const list = plainLine.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
      let text = list ? `• ${list[2]}` : plainLine;
      if (images.length) text = imageRefs.replaceImageTokens(text, (image) => image.alt || '');
      children.push(
        new Paragraph({
          alignment: lineAlign || AlignmentType.JUSTIFIED,
          spacing: { line: 360, after: 0 },
          indent: { firstLine: list ? 0 : 440 },
          children: inlineRuns(text, { font: FONT, size: 24 }),
        })
      );
    }
  }

  const document = new Document({
    creator: i18n.getMeta().productName,
    title,
    description: tr('由墨Co导出的文档集'),
    features: { updateFields: true },
    styles: {
      default: {
        document: {
          run: { font: FONT, size: 24 },
          paragraph: { spacing: { line: 360, after: 0 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1247, right: 1134, bottom: 1247, left: 1134 },
          },
        },
        children,
      },
    ],
  });
  return Packer.toBuffer(document);
}

async function printPdf(html) {
  const tempDir = path.join(os.tmpdir(), 'inkwell-export');
  await fsp.mkdir(tempDir, { recursive: true });
  const tempFile = path.join(tempDir, `book-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.html`);
  await fsp.writeFile(tempFile, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: {
      sandbox: true,
      javascript: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await win.loadFile(tempFile);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { marginType: 'none' },
    });
    return pdf;
  } finally {
    try {
      win.destroy();
    } catch (_) {
      
    }
    try {
      await fsp.unlink(tempFile);
    } catch (_) {
      
    }
  }
}

const FORMATS = {
  md: { ext: '.md', name: 'Markdown' },
  txt: { ext: '.txt', name: '纯文本' },
  html: { ext: '.html', name: 'HTML' },
  docx: { ext: '.docx', name: 'Word 文档' },
  pdf: { ext: '.pdf', name: 'PDF' },
  epub: { ext: '.epub', name: 'EPUB 电子书' },
};

function volumeTitleFor(workspace, volumeId) {
  if (!volumeId) return '';
  return workspace.manifest.volumes.find((volume) => volume.id === volumeId)?.title || '';
}

function exportOptions(payload = {}) {
  return {
    docIds: Array.isArray(payload.docIds) ? payload.docIds : undefined,
    volumeId: payload.volumeId,
    folderPath: payload.folderPath,
    includeResearch: payload.includeResearch === true,
    includeNotes: payload.includeNotes === true,
  };
}

async function resolveDocs(workspace, payload) {
  const scope = payload.scope || 'doc';
  const docs =
    scope === 'doc'
      ? [
          {
            docId: payload.docId,
            title:
              payload.title ||
              workspace.manifest.docs[payload.docId]?.title ||
              '未命名',
            path: workspace.manifest.docs[payload.docId]?.path || '',
            content:
              payload.content !== undefined
                ? String(payload.content)
                : await workspace.readDocContent(payload.docId),
            type: workspace.manifest.docs[payload.docId]?.type || 'chapter',
            volumeId: workspace.manifest.docs[payload.docId]?.volumeId || null,
          },
        ]
      : await workspace.getExportDocs(scope, payload.docId, exportOptions(payload));
  for (const doc of docs) {
    doc.volumeTitle = volumeTitleFor(workspace, doc.volumeId);
  }
  return docs;
}

async function preflightExport({ workspace, payload = {} }) {
  const docs = await resolveDocs(workspace, payload);
  if (!docs.length) throw new Error('没有可导出的章节');
  const cleanDocs = cleanDocsOf(docs);
  const analysis = await workspace.analyzeImages(cleanDocs);
  const annotationDocs = [];
  let annotationCount = 0;
  for (const doc of docs) {
    const count = annotations.countAnnotations(doc.content || '');
    if (count > 0) {
      annotationDocs.push({ docId: doc.docId, title: doc.title, count });
      annotationCount += count;
    }
  }
  const chapters = cleanDocs.map((doc) => ({
    docId: doc.docId,
    title: doc.title,
    path: doc.path,
    type: doc.type,
    volumeId: doc.volumeId || null,
    volumeTitle: doc.volumeTitle || '',
    chars: countCharacters(doc.content || ''),
    images: imageRefs.findImages(doc.content || '').length,
  }));
  const chars = chapters.reduce((sum, item) => sum + item.chars, 0);
  const hasImages = analysis.images.length + analysis.missing.length > 0;
  const missing = analysis.missing;
  const includeRelatedFiles = payload.includeRelatedFiles === true;
  const canCarryImages = !hasImages || (includeRelatedFiles && missing.length === 0);
  const availability = {
    md: canCarryImages,
    txt: canCarryImages,
    html: missing.length === 0,
    docx: missing.length === 0,
    pdf: missing.length === 0,
    epub: missing.length === 0,
  };
  return {
    scope: payload.scope || 'doc',
    includeRelatedFiles,
    chapters,
    chapterCount: chapters.length,
    chars,
    annotationCount,
    annotationDocs,
    estimatedBytes: Math.round(chars * 3 + analysis.totalBytes * 1.1 + annotationCount * 160),
    hasImages,
    images: analysis.images,
    missing,
    availability,
    vault: workspace.type === 'vault',
    readOnly: workspace.readOnly === true,
    type: workspace.type,
  };
}

async function writeBufferAtomic(file, buffer) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  try {
    await fsp.writeFile(temp, buffer);
    try {
      await fsp.rename(temp, file);
    } catch (err) {
      if (err.code !== 'EEXIST' && err.code !== 'EPERM') throw err;
      try {
        await fsp.unlink(file);
      } catch (_) {
        
      }
      await fsp.rename(temp, file);
    }
  } catch (err) {
    try {
      await fsp.unlink(temp);
    } catch (_) {
      
    }
    throw err;
  }
}

function assertOutputOutsideWorkspace(workspace, outputPath) {
  const rel = path.relative(workspace.root, path.resolve(outputPath));
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(
      workspace.type === 'vault'
        ? '不能把导出文件写进保险箱目录：那会在磁盘上留下明文。请选择工作区外的位置。'
        : '不能把导出文件写进工作区目录，请选择工作区外的位置。'
    );
  }
}

function createAssetLoader(workspace) {
  const cache = new Map();
  return async (docPath, src) => {
    const rel = imageRefs.resolveImagePath(docPath, src);
    if (!rel || !imageRefs.isWorkspaceAssetPath(rel)) return null;
    if (cache.has(rel)) return cache.get(rel);
    try {
      const { asset, data } = await workspace.readAssetByPath(rel);
      const value = {
        asset,
        data,
        mime: asset.mime,
        width: asset.width,
        height: asset.height,
        dataUrl: imageAssets.dataUrl(data, asset.mime),
      };
      cache.set(rel, value);
      return value;
    } catch (_) {
      cache.set(rel, null);
      return null;
    }
  };
}

async function runExport({ win, workspace, payload, onProgress, isCancelled }) {
  const fmt = FORMATS[payload?.format] ? payload.format : 'docx';
  const preflight = await preflightExport({ workspace, payload });
  const allowIncompleteImages = payload?.allowIncompleteImages === true;
  const includeRelatedFiles = payload?.includeRelatedFiles === true;
  if (preflight.missing.length && !(allowIncompleteImages && (fmt === 'md' || fmt === 'txt'))) {
    const err = new Error(
      `导出范围里有 ${preflight.missing.length} 张图片缺失或无法解析，已停止导出。请先修复：` +
        preflight.missing
          .slice(0, 5)
          .map((item) => `${item.docTitle} 第 ${item.line} 行（${item.src}）`)
          .join('；')
    );
    err.code = 'missing-images';
    err.details = preflight.missing;
    throw err;
  }
  if ((fmt === 'md' || fmt === 'txt') && preflight.hasImages && !allowIncompleteImages && !includeRelatedFiles) {
    const err = new Error(
      tr('包含图片，无法完整保存为纯文本。请改用 HTML / Word / PDF / EPUB，勾选“连文件相关资料一起导出”，或选择“文字 + 图片路径清单”。')
    );
    err.code = 'images-blocked';
    throw err;
  }
  const rawDocs = await resolveDocs(workspace, payload);
  const docs = cleanDocsOf(rawDocs);
  const annotationCount = rawDocs.reduce((sum, doc) => sum + annotations.countAnnotations(doc.content || ''), 0);
  const splitAnnotations = payload?.splitAnnotations !== false && annotationCount > 0;
  const bookTitle = String(payload.title || workspace.manifest.title || '未命名文档集').trim() || '未命名文档集';
  const bookAuthor = String(payload.author || workspace.manifest.author || '').trim();
  const defaultName = `${safeFileStem(
    payload.filename || (payload.scope === 'doc' ? docs[0]?.title : bookTitle)
  )}${FORMATS[fmt].ext}`;
  let outputPath = payload.outputPath ? path.resolve(payload.outputPath) : '';
  if (outputPath) {
    assertOutputOutsideWorkspace(workspace, outputPath);
  } else {
    const save = await dialog.showSaveDialog(win, {
      title: tr(`导出 ${tr(FORMATS[fmt].name)}`),
      defaultPath: defaultName,
      filters: [{ name: tr(FORMATS[fmt].name), extensions: [FORMATS[fmt].ext.slice(1)] }],
    });
    if (save.canceled || !save.filePath) return { canceled: true };
    outputPath = save.filePath;
  }
  let annotationPath = '';
  if (splitAnnotations) {
    annotationPath = payload.annotationPath
      ? path.resolve(payload.annotationPath)
      : path.join(path.dirname(outputPath), annotations.annotationCompanionName(path.basename(outputPath), i18n.getLocale()));
    assertOutputOutsideWorkspace(workspace, annotationPath);
    if (annotationPath === outputPath) {
      const err = new Error('批注文件不能与正文文件使用同一路径');
      err.code = 'annotation-same-path';
      throw err;
    }
  }
  const loader = createAssetLoader(workspace);
  let buffer;
  const checkCancelled = () => {
    if (isCancelled && isCancelled()) {
      const err = new Error('导出已取消');
      err.code = 'cancelled';
      throw err;
    }
  };
  onProgress?.({ phase: 'prepare', percent: 5, message: '准备导出…' });
  checkCancelled();
  let related = null;
  if (includeRelatedFiles) {
    onProgress?.({ phase: 'assets', percent: 8, message: '收集相关资料…' });
    related = await prepareRelatedMaterials({ docs, title: bookTitle, outputPath, loader, isCancelled });
    checkCancelled();
  }
  if (fmt === 'md') {
    buffer = Buffer.from(
      buildMarkdown(bookTitle, docs, {
        incompleteImages: allowIncompleteImages,
        mapImageSrc: related
          ? (doc, image) => {
              const rel = imageRefs.resolveImagePath(doc.path || '', image.src);
              if (!rel || !related.files.some((file) => file.rel === rel)) return null;
              return relativeLink(path.dirname(outputPath), path.join(related.materialsDir, ...rel.split('/')));
            }
          : null,
      }),
      'utf8'
    );
  } else if (fmt === 'txt') {
    const body = buildTxt(bookTitle, docs, { incompleteImages: allowIncompleteImages });
    buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
  } else if (fmt === 'html') {
    const cover = payload.coverPath ? await readCover(payload.coverPath) : null;
    const html = await buildHtml(bookTitle, bookAuthor, docs, {
      resolveImage: async (docPath, src) => {
        const loaded = await loader(docPath, src);
        return loaded?.dataUrl || null;
      },
      language: payload.language || i18n.getLocale(),
      toc: payload.toc !== false,
      coverDataUrl: cover?.dataUrl || '',
    });
    buffer = Buffer.from(html, 'utf8');
  } else if (fmt === 'docx') {
    buffer = await buildDocx(bookTitle, bookAuthor, docs, {
      toc: payload.toc !== false,
      loadImage: loader,
    });
  } else if (fmt === 'pdf') {
    const html = await buildHtml(bookTitle, bookAuthor, docs, {
      resolveImage: async (docPath, src) => {
        const loaded = await loader(docPath, src);
        return loaded?.dataUrl || null;
      },
      language: payload.language || i18n.getLocale(),
      toc: payload.toc !== false,
    });
    onProgress?.({ phase: 'render', percent: 45, message: '生成 PDF…' });
    buffer = await printPdf(html);
  } else if (fmt === 'epub') {
    const { buildEpub } = require('./ebook');
    const epub = await buildEpub({
      workspace,
      docs,
      options: {
        title: bookTitle,
        author: bookAuthor,
        language: payload.language || i18n.getLocale(),
        coverPath: payload.coverPath || '',
        toc: payload.toc !== false,
        includeImages: payload.includeImages !== false,
      },
      onProgress,
      isCancelled,
    });
    buffer = epub.buffer;
  } else {
    throw new Error('不支持的导出格式');
  }
  checkCancelled();
  let annotationBuffer = null;
  if (splitAnnotations) {
    const linkDocs = workspace.allDocs
      ? workspace.allDocs().map((doc) => ({ id: doc.id, title: doc.title, path: doc.path, type: doc.type }))
      : [];
    const annotationDoc = annotations.buildAnnotationDocument({
      title: bookTitle,
      docs: rawDocs,
      exportedAt: new Date().toISOString(),
      linkDocs,
    });
    annotationBuffer = Buffer.from(annotationDoc.content, 'utf8');
  }
  onProgress?.({ phase: 'write', percent: 92, message: splitAnnotations ? '写入正文与批注文件…' : '写入文件…' });
  const materials = related ? await commitRelatedMaterials({ prepared: related }) : null;
  let annotationExisted = false;
  let annotationWritten = false;
  try {
    if (annotationBuffer) {
      try {
        annotationExisted = fs.existsSync(annotationPath);
      } catch (_) {
        annotationExisted = false;
      }
      await writeBufferAtomic(annotationPath, annotationBuffer);
      annotationWritten = true;
    }
    await writeBufferAtomic(outputPath, buffer);
  } catch (err) {
    if (annotationWritten && !annotationExisted) {
      try {
        await fsp.unlink(annotationPath);
      } catch (_) {
        
      }
    }
    if (materials) await materials.rollback().catch(() => {});
    throw err;
  }
  if (materials) await materials.finalize().catch(() => {});
  onProgress?.({ phase: 'done', percent: 100, message: '导出完成' });
  return {
    ok: true,
    path: outputPath,
    annotationPath: splitAnnotations ? annotationPath : '',
    annotationCount,
    annotationBytes: annotationBuffer ? annotationBuffer.length : 0,
    materialsPath: materials ? materials.dir : '',
    materialsCount: materials ? materials.files : 0,
    format: fmt,
    bytes: buffer.length,
    chapters: docs.length,
    hasImages: preflight.hasImages,
    preflight,
  };
}

async function readCover(coverPath) {
  if (!coverPath) return null;
  let stat;
  try {
    stat = await fsp.stat(coverPath);
  } catch (_) {
    throw new Error(`封面文件不存在：${coverPath}`);
  }
  if (!stat.isFile()) throw new Error('封面不是文件');
  if (stat.size > imageAssets.MAX_IMAGE_BYTES) {
    throw new Error(`封面图片超过 ${Math.round((imageAssets.MAX_IMAGE_BYTES / 1024 / 1024) * 10) / 10}MB`);
  }
  const buffer = await fsp.readFile(coverPath);
  const info = imageAssets.validateImageBuffer(buffer, path.basename(coverPath));
  return {
    data: buffer,
    mime: info.mime,
    ext: info.ext,
    dataUrl: imageAssets.dataUrl(buffer, info.mime),
  };
}

module.exports = {
  runExport,
  renderMarkdown,
  buildHtml,
  buildDocx,
  buildMarkdown,
  buildTxt,
  buildAnnotationDocument: annotations.buildAnnotationDocument,
  preflightExport,
  resolveDocs,
  readCover,
  createAssetLoader,
  escapeHtml,
  printPdf,
  FORMATS,
};
