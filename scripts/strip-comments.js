'use strict';


const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'release', 'release2', '.git', 'assets']);
const SKIP_FILES = new Set(['src/editor.bundle.js']);
const SKIP_PREFIX = ['resources/dict/tools/_expand-'];

function stripJs(code, fileName) {
  const sourceType = /[\\/]src[\\/]editor[\\/]/.test(fileName) ? 'module' : 'script';
  const comments = [];
  const tokenizer = acorn.tokenizer(code, {
    ecmaVersion: 'latest',
    sourceType,
    allowHashBang: true,
    onComment: (block, text, start, end) => comments.push({ start, end }),
  });
  for (;;) {
    const token = tokenizer.getToken();
    if (token.type.label === 'eof') break;
  }
  let out = code;
  for (const { start, end } of comments.reverse()) {
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

function stripCss(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripHtml(code, fileName) {
  let out = code.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, open, body, close) => open + stripCss(body) + close);
  out = out.replace(/(<script\b(?![^>]*\bsrc=)[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, open, body, close) => {
    try {
      return open + stripJs(body, `${fileName}.inline.js`) + close;
    } catch (_) {
      return m;
    }
  });
  return out;
}

function stripPs1(code) {
  return code
    .split(/\r?\n/)
    .filter((line) => !/^\s*#(?!\!)/.test(line))
    .join('\n');
}

async function walk(dir, out = []) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (SKIP_PREFIX.some((prefix) => `${rel}/`.startsWith(prefix))) continue;
      await walk(full, out);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(rel)) continue;
      if (/\.(js|css|html|ps1)$/i.test(entry.name)) out.push(full);
    }
  }
  return out;
}

(async () => {
  const files = await walk(ROOT);
  let changed = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;
  const failed = [];
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const before = await fsp.readFile(file, 'utf8');
    let after = before;
    try {
      if (ext === '.js') after = stripJs(before, file);
      else if (ext === '.css') after = stripCss(before);
      else if (ext === '.html') after = stripHtml(before, file);
      else if (ext === '.ps1') after = stripPs1(before);
    } catch (err) {
      failed.push(`${path.relative(ROOT, file)}: ${err.message}`);
      continue;
    }
    if (after !== before) {
      await fsp.writeFile(file, after, 'utf8');
      changed += 1;
      bytesBefore += Buffer.byteLength(before);
      bytesAfter += Buffer.byteLength(after);
    }
  }
  console.log(`stripped ${changed}/${files.length} files, ${bytesBefore} -> ${bytesAfter} bytes`);
  if (failed.length) {
    console.error('skipped (parse failed):');
    for (const item of failed) console.error('  ' + item);
    process.exitCode = 1;
  }
})();
