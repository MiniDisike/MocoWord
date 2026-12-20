'use strict';



const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const JS_FILES = [
  'src/renderer.js',
  'src/editor/index.js',
  'main.js',
  'main/assets.js',
  'main/backup.js',
  'main/crypto.js',
  'main/dictionaries.js',
  'main/ebook.js',
  'main/export.js',
  'main/importer.js',
  'main/recovery.js',
  'main/recovery-controller.js',
  'main/settings.js',
  'main/vault-files.js',
  'main/text-service.js',
  'main/text-worker.js',
  
  'main/util.js',
  'shared/image-refs.js',
  'shared/text-tools.js',
];
const HTML_FILES = ['src/index.html', 'src/splash.html'];
const JSON_FILES = ['shared/defaults.json'];



const SKIP_EXACT = new Set([]);

const SOURCE_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const SOURCE_OR_PUNCT_RE = /[\u3400-\u9fff\uf900-\ufaff\uff01-\uff5e\u3000-\u303f]/;

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));
}

function normalizeKey(raw) {
  let s = String(raw == null ? '' : raw).replace(/\u00a0/g, ' ');
  s = s.replace(/^\s+|\s+$/g, '');
  if (!s) return '';
  if (!SOURCE_OR_PUNCT_RE.test(s)) return '';
  
  if (!SOURCE_RE.test(s) && !/\{\d+\}/.test(s)) return '';
  
  if (/\n/.test(s) && s.length > 80) return '';
  
  s = s.replace(/[ \t\r\n]+/g, ' ').trim();
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(s) === false && !/\{\d+\}/.test(s)) return '';
  return s;
}

function addKey(store, raw, file) {
  const key = normalizeKey(raw);
  if (!key) return;
  if (SKIP_EXACT.has(key)) return;
  
  if (key.length > 420) return;
  
  if (/^[\u3400-\u9fff\w./\\-]+\.(md|txt|json|enc)$/i.test(key)) return;
  if (!store.has(key)) store.set(key, { files: new Set(), count: 0 });
  const item = store.get(key);
  item.files.add(file);
  item.count += 1;
}

function extractHtmlFragments(html, store, file) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|svg|symbol)\b[\s\S]*?<\/\1>/gi, ' ');
  
  const attrRe = /\b(title|placeholder|aria-label|alt)\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = attrRe.exec(s))) {
    addKey(store, decodeEntities(m[3] !== undefined ? m[3] : m[4]), file);
  }
  
  const parts = s.split(/<[^>]*>/g);
  for (const part of parts) {
    const text = decodeEntities(part);
    if (!text || !SOURCE_OR_PUNCT_RE.test(text)) continue;
    addKey(store, text, file);
  }
}

function looksLikeHtml(text) {
  return /<[a-zA-Z!/][^>]*>/.test(String(text || ''));
}

function extractFromCode(code, file, store) {
  let ast;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowHashBang: true,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    });
  } catch (err) {
    console.error('PARSE FAIL', file, err.message);
    return;
  }

  function addString(value) {
    if (typeof value !== 'string' || !SOURCE_OR_PUNCT_RE.test(value)) return;
    if (looksLikeHtml(value)) {
      extractHtmlFragments(value, store, file);
      
      return;
    }
    addKey(store, value, file);
  }

  function templateToPattern(node) {
    let out = '';
    for (let i = 0; i < node.quasis.length; i += 1) {
      const q = node.quasis[i];
      out += q.value.cooked !== undefined && q.value.cooked !== null ? q.value.cooked : q.value.raw;
      if (i < node.expressions.length) out += `{${i}}`;
    }
    return out;
  }

  function flattenPlus(node, parts) {
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      flattenPlus(node.left, parts);
      flattenPlus(node.right, parts);
    } else {
      parts.push(node);
    }
  }

  const handledBinary = new Set();
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const parent = ancestors.length > 1 ? ancestors[ancestors.length - 2] : null;
    if (node.type === 'Literal') {
      if (typeof node.value === 'string') addString(node.value);
    } else if (node.type === 'TemplateLiteral') {
      const raw = templateToPattern(node);
      if (!SOURCE_OR_PUNCT_RE.test(raw)) return;
      if (looksLikeHtml(raw)) {
        extractHtmlFragments(raw, store, file);
        return;
      }
      addKey(store, raw, file);
    } else if (node.type === 'BinaryExpression' && node.operator === '+') {
      if (parent && parent.type === 'BinaryExpression' && parent.operator === '+') return;
      if (handledBinary.has(node)) return;
      handledBinary.add(node);
      const parts = [];
      flattenPlus(node, parts);
      if (parts.length < 2) return;
      let pattern = '';
      let dynamic = 0;
      let hasCjk = false;
      for (const part of parts) {
        if (part.type === 'Literal' && typeof part.value === 'string') {
          pattern += part.value;
          if (SOURCE_RE.test(part.value)) hasCjk = true;
        } else if (part.type === 'TemplateLiteral' && part.expressions.length === 0) {
          const s = part.quasis[0]?.value?.cooked || '';
          pattern += s;
          if (SOURCE_RE.test(s)) hasCjk = true;
        } else {
          pattern += `{${dynamic}}`;
          dynamic += 1;
        }
      }
      if (!hasCjk || !dynamic) return;
      if (looksLikeHtml(pattern)) extractHtmlFragments(pattern, store, file);
      else addKey(store, pattern, file);
    }
  });
}

function extractFromHtmlFile(html, file, store) {
  extractHtmlFragments(html, store, file);
}

function main() {
  const store = new Map();
  for (const f of HTML_FILES) {
    if (!fs.existsSync(f)) continue;
    extractFromHtmlFile(fs.readFileSync(f, 'utf8'), f, store);
  }
  for (const f of JS_FILES) {
    if (!fs.existsSync(f)) continue;
    extractFromCode(fs.readFileSync(f, 'utf8'), f, store);
  }
  for (const f of JSON_FILES) {
    if (!fs.existsSync(f)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      const visit = (value) => {
        if (typeof value === 'string') {
          
          if (/serif|monospace|sans-serif/i.test(value)) return;
          if (SOURCE_OR_PUNCT_RE.test(value)) extractHtmlFragments(value, store, f);
        } else if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') Object.values(value).forEach(visit);
      };
      visit(data);
    } catch (_) {
      
    }
  }

  const keys = [...store.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const patterns = keys.filter((k) => /\{\d+\}/.test(k));
  const stat = process.argv.includes('--stats');
  console.log(`unique entries: ${keys.length} (patterns: ${patterns.length})`);
  if (stat) {
    const byLen = keys.reduce((acc, k) => { const b = k.length <= 4 ? '<=4' : k.length <= 10 ? '5-10' : k.length <= 30 ? '11-30' : k.length <= 80 ? '31-80' : '>80'; acc[b] = (acc[b] || 0) + 1; return acc; }, {});
    console.log('length buckets', byLen);
    const byFile = {};
    for (const item of store.values()) for (const f of item.files) byFile[f] = (byFile[f] || 0) + 1;
    console.log('by file', byFile);
    console.log('sample patterns:', patterns.slice(0, 20));
    return;
  }
  fs.mkdirSync(path.join(ROOT, 'locales'), { recursive: true });
  const out = {
    generatedAt: new Date().toISOString(),
    count: keys.length,
    patternCount: patterns.length,
    entries: keys.map((key) => ({ key, files: [...store.get(key).files].sort(), occurrences: store.get(key).count })),
  };
  fs.writeFileSync(path.join(ROOT, 'locales', 'source-strings.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log(`wrote locales/source-strings.json (${keys.length} entries)`);
}

main();
