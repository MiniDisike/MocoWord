'use strict';

const assert = require('assert');
const tools = require('../shared/text-tools');

const FENCE = '```';

function testTidy() {
  const source = [
    '# 第一章',
    '第一段',
    '第二段',
    '',
    '',
    '',
    '> 引用一行',
    '> 引用二行',
    '- 列表一',
    '- 列表二',
    FENCE + 'js',
    'const a = 1;',
    '',
    '',
    'console.log(a);',
    FENCE,
    '| 列 | 值 |',
    '| --- | --- |',
    '| a | b |',
    '<div>',
    '  <span>html</span>',
    '',
    '</div>',
    '普通段一   ',
    '普通段二\t',
    '',
    '',
    '结尾段',
    '',
  ].join('\n');
  const result = tools.transformSpacing(source, { mode: 'both', trimTrailing: true });
  const lines = result.text.split('\n');
  const text = result.text;
  
  assert(text.includes('# 第一章\n第一段\n\n第二段'), 'insert blank between normal lines');
  assert(text.includes('第二段\n\n> 引用一行\n> 引用二行'), 'compress multiple blanks before quote');
  
  assert(text.includes('> 引用一行\n> 引用二行\n- 列表一\n- 列表二'), 'quote/list untouched');
  assert(!text.includes('> 引用一行\n\n> 引用二行'), 'no blank inside quote');
  assert(!text.includes('- 列表一\n\n- 列表二'), 'no blank inside list');
  
  assert(text.includes(FENCE + 'js\nconst a = 1;\n\n\nconsole.log(a);\n' + FENCE), 'code fence untouched');
  assert(!text.includes('const a = 1;\n\nconsole.log'), 'code blank lines not compressed');
  
  assert(text.includes('| 列 | 值 |\n| --- | --- |\n| a | b |\n<div>'), 'table+html untouched');
  
  assert(!text.includes('<div>\n\n'), 'no blank inside html block');
  
  assert(text.includes('普通段一\n\n普通段二\n\n结尾段\n'), 'trailing spaces trimmed, blank inserted');
  assert(text.trimEnd().endsWith('结尾段'), 'final content');
  assert(result.stats.inserted >= 2, 'inserted count');
  assert(result.stats.removed >= 2, 'removed count');
  assert(result.stats.trimmed === 2, 'trimmed count');
  assert(result.stats.oldLines === 29, 'old line count');
  assert.strictEqual(result.stats.newLines, lines.length, 'new line count');
  
  const second = tools.transformSpacing(result.text, { mode: 'both', trimTrailing: true });
  assert.strictEqual(second.text, result.text, 'idempotent');
  assert.strictEqual(second.changed, false, 'second pass unchanged');
  
  const compressOnly = tools.transformSpacing('第一段\n第二段\n\n\n第三段', {
    mode: 'compress',
    trimTrailing: true,
  });
  assert.strictEqual(compressOnly.text, '第一段\n第二段\n\n第三段', 'compress only does not insert');
  
  const setext = tools.transformSpacing('标题\n===\n正文一\n正文二', { mode: 'both' });
  assert.strictEqual(setext.text, '标题\n===\n正文一\n\n正文二', 'setext heading skipped');
  
  const fm = tools.transformSpacing('---\ntitle: x\na: b\n---\n正文一\n正文二', { mode: 'both' });
  assert.strictEqual(fm.text, '---\ntitle: x\na: b\n---\n正文一\n\n正文二');
  
  const indented = tools.transformSpacing(
    '普通段一\n    indented code 1\n    indented code 2\n普通段二',
    { mode: 'both' }
  );
  assert.strictEqual(
    indented.text,
    '普通段一\n    indented code 1\n    indented code 2\n普通段二',
    'indented code untouched'
  );
  console.log('text-tools tidy OK', result.stats);
}

function testFindReplace() {
  
  const literal = tools.replaceAll('a.b a.b', {
    query: '.',
    mode: 'literal',
    replacement: '$&$1',
  });
  assert.strictEqual(literal.text, 'a$&$1b a$&$1b', 'literal $ not expanded');
  assert.strictEqual(literal.count, 2);

  
  const regex = tools.replaceAll('2026-12-15', {
    query: '(?<y>\\d{4})-(\\d{2})-(\\d{2})',
    mode: 'regex',
    replacement: '$3/$2/$1 · $& · $$ · $<y>',
  });
  assert.strictEqual(regex.text, '15/12/2026 · 2026-12-15 · $ · 2026', 'regex replacement');
  assert.strictEqual(regex.count, 1);

  
  const cs = tools.findMatches('Alpha alpha ALPHA', { query: 'alpha', caseSensitive: true });
  assert.strictEqual(cs.total, 1);
  const ci = tools.findMatches('Alpha alpha ALPHA', { query: 'alpha', caseSensitive: false });
  assert.strictEqual(ci.total, 3);
  assert.strictEqual(ci.matches[0].column, 1);
  assert.strictEqual(ci.matches[1].column, 7);

  
  const multi = tools.findMatches('第一行\nalpha 在这里\n第三行 alpha', { query: 'alpha' });
  assert.strictEqual(multi.total, 2);
  assert.strictEqual(multi.matches[0].line, 2);
  assert.strictEqual(multi.matches[0].column, 1);
  assert.strictEqual(multi.matches[1].line, 3);
  assert.strictEqual(multi.matches[1].column, 5);

  
  const zero = tools.findMatches('aaa', { query: '^|$|(?=a)', mode: 'regex', limit: 100 });
  assert.strictEqual(zero.total, 0, 'zero-length ignored');
  assert(zero.zeroWidth >= 4, 'zero-width counted');
  const zeroReplace = tools.replaceAll('aaa', { query: '(?=a)', mode: 'regex', replacement: 'X' });
  assert.strictEqual(zeroReplace.text, 'aaa');
  assert.strictEqual(zeroReplace.count, 0);

  
  const many = 'x '.repeat(10);
  const limited = tools.findMatches(many, { query: 'x', limit: 3, previewLimit: 1 });
  assert.strictEqual(limited.total, 3);
  assert.strictEqual(limited.truncated, true);
  assert.strictEqual(limited.matches.length, 1);
  let threw = false;
  try {
    tools.replaceAll(many, { query: 'x', replacement: 'y', limit: 3 });
  } catch (err) {
    threw = err.code === 'too-many';
  }
  assert(threw, 'replaceAll refuses partial replacement over limit');
  const exact = tools.replaceAll('x x x', { query: 'x', replacement: 'y', limit: 3 });
  assert.strictEqual(exact.count, 3);
  assert.strictEqual(exact.text, 'y y y');

  
  assert.throws(() => tools.findMatches('abc', { query: '' }), (err) => err.code === 'empty-query');
  assert.throws(
    () => tools.findMatches('abc', { query: '([', mode: 'regex' }),
    (err) => err.code === 'bad-regex' && /正则表达式无效/.test(err.message)
  );

  
  const del = tools.replaceAll('甲乙丙', { query: '乙', mode: 'literal', replacement: '' });
  assert.strictEqual(del.text, '甲丙');
  assert.strictEqual(del.count, 1);

  
  const full = 'AAA xxx AAA';
  const from = 4;
  const to = 7;
  const scoped = tools.replaceAll(full.slice(from, to), { query: 'xxx', replacement: 'yyy' });
  const next = full.slice(0, from) + scoped.text + full.slice(to);
  assert.strictEqual(next, 'AAA yyy AAA', 'selection scoped replace');

  
  assert.strictEqual(tools.mapPosition('abcdef', 'abcXdef', 4), 5);
  assert.strictEqual(tools.mapPosition('abcdef', 'abcXdef', 2), 2);
  assert.strictEqual(tools.mapPosition('abcdef', 'abcXdef', 6), 7);
  assert.strictEqual(tools.mapPosition('abc', 'abc', 3), 3);

  console.log('text-tools find/replace OK', { literal: literal.count, regex: regex.count, zero: zero.zeroWidth });
}

function testLargePerformance() {
  const big = ('沈砚走进雾港。'.repeat(20) + '\n').repeat(1000); 
  const started = Date.now();
  const found = tools.findMatches(big, { query: '沈砚', limit: 20000, previewLimit: 5 });
  const elapsed = Date.now() - started;
  assert(found.total > 1000, 'large doc matches');
  assert(elapsed < 1000, `large doc match should be fast, got ${elapsed}ms`);
  const replaced = tools.replaceAll(big, { query: '沈砚', replacement: '顾青梧', limit: 20000 });
  assert(replaced.count === 20000, 'stops at limit');
  const tidy = tools.transformSpacing(big, { mode: 'compress' });
  assert(tidy.changed === false, 'large compressed doc unchanged');
  console.log('text-tools large OK', { chars: big.length, matches: found.total, elapsed });
}

testTidy();
testFindReplace();
testLargePerformance();
console.log('ALL TEXT TOOLS TESTS PASSED');
