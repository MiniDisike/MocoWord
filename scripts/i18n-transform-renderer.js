'use strict';


const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);
const file = process.argv[2] || 'src/renderer.js';
const source = fs.readFileSync(file, 'utf8');
const ast = acorn.parse(source, {
  ecmaVersion: 'latest',
  sourceType: 'module',
  allowHashBang: true,
  allowAwaitOutsideFunction: true,
  allowReturnOutsideFunction: true,
});

const edits = [];
const skipped = [];

function propName(node) {
  if (!node || node.type !== 'MemberExpression' || node.computed) return '';
  return node.property.type === 'Identifier' ? node.property.name : '';
}

walk.fullAncestor(ast, (node, _state, ancestors) => {
  if (node.type !== 'AssignmentExpression' || node.operator !== '=') return;
  const left = node.left;
  const name = propName(left);
  if (!['textContent', 'innerText', 'innerHTML'].includes(name)) return;
  
  for (const anc of ancestors) {
    if (
      (anc.type === 'FunctionDeclaration' || anc.type === 'FunctionExpression') &&
      anc.id &&
      ['setText', 'setHTML', 'refreshDomTranslations', 'localizeSubtree'].includes(anc.id.name)
    ) {
      return;
    }
  }
  const start = left.start;
  const end = node.right.end;
  
  if (edits.some((e) => !(end <= e.start || start >= e.end))) {
    skipped.push({ line: source.slice(0, start).split('\n').length, text: source.slice(start, end).slice(0, 100) });
    return;
  }
  const obj = source.slice(left.object.start, left.object.end);
  const rhs = source.slice(node.right.start, node.right.end);
  const fn = name === 'innerHTML' ? 'setHTML' : 'setText';
  edits.push({ start, end, text: `${fn}(${obj}, ${rhs})`, line: source.slice(0, start).split('\n').length });
});

edits.sort((a, b) => b.start - a.start);
let out = source;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
try {
  acorn.parse(out, { ecmaVersion: 'latest', sourceType: 'module' });
} catch (err) {
  console.error('TRANSFORM RESULT PARSE FAIL:', err.message);
  process.exit(1);
}
fs.writeFileSync(file, out, 'utf8');
console.log(`transformed ${edits.length} assignments in ${file}`);
if (skipped.length) console.log('skipped overlaps:', skipped);
const htmlCount = source.match(/\.innerHTML\s*=/g)?.length || 0;
console.log('innerHTML assignments before:', htmlCount);
