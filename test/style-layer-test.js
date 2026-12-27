'use strict';

const assert = require('node:assert/strict');
const layer = require('../shared/style-layer');

let passed = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
  passed += 1;
}

function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

test('apply and toggle inline styles', () => {
  let ranges = [];
  ranges = layer.applyStyleToRanges(ranges, 0, 10, { color: '#6a6f7a' });
  ok(ranges.length === 1 && ranges[0].from === 0 && ranges[0].to === 10, 'color range created');
  ranges = layer.toggleStyleInRanges(ranges, 2, 6, 'font-weight', 'bold');
  ok(ranges.length === 3, 'overlapping range splits into three');
  ok(ranges[1].from === 2 && ranges[1].to === 6, 'overlap keeps its boundaries');
  ok(ranges[1].style.color === '#6a6f7a' && ranges[1].style['font-weight'] === 'bold', 'styles merged');
  ranges = layer.toggleStyleInRanges(ranges, 2, 6, 'font-weight', 'bold');
  ok(ranges.length === 1 && !ranges[0].style['font-weight'], 'bold toggled off');
});

test('split and clear keep surrounding ranges', () => {
  let ranges = layer.applyStyleToRanges([], 0, 20, { color: '#111111' });
  ranges = layer.applyStyleToRanges(ranges, 5, 15, { 'background-color': '#ffeeee' });
  ok(ranges.length === 3, 'range split into three');
  ok(ranges[0].to === 5 && ranges[1].from === 5 && ranges[1].to === 15 && ranges[2].from === 15, 'split boundaries');
  ranges = layer.clearRangeStyle(ranges, 5, 15, ['background-color']);
  ok(ranges.length === 1 && ranges[0].style.color === '#111111', 'background cleared inside range');
});

test('render html and markdown', () => {
  const text = 'It was in the living room.';
  let ranges = layer.applyStyleToRanges([], 0, 10, { color: '#6a6f7a' });
  ranges = layer.toggleStyleInRanges(ranges, 10, 20, 'font-weight', 'bold');
  const html = layer.renderStyledHtml(text, ranges);
  ok(html.startsWith('<span style="color:#6a6f7a">It was in </span>'), 'html color span');
  ok(!html.includes('**'), 'html has no markdown markers');
  ok(layer.renderStyledMarkdown(text, ranges).includes('**the living'), 'markdown bold text');
  ok(!layer.renderStyledMarkdown(text, ranges).includes('<span'), 'markdown has no html spans');
});

test('migrate legacy spans into styles and keep braces', () => {
  const source = '<span style="color:#6a6f7a">{Bad thing, inside it.} It was in the living room.</span>';
  const result = layer.migrateRichToStyles(source);
  ok(result.changed, 'legacy content changed');
  ok(result.content === '{Bad thing, inside it.} It was in the living room.', 'plain text keeps braces and words');
  ok(result.styles.length === 1 && result.styles[0].style.color === '#6a6f7a', 'style extracted');
  ok(layer.renderStyledHtml(result.content, result.styles).includes('{Bad thing, inside it.}'), 'braces render');
  ok(layer.migrateRichToStyles(result.content).content === result.content, 'migrated content is stable');
  ok(layer.migrateRichToStyles(result.content).styles.length === 0, 'migrated content has no leftover styles');
});

test('markdown to plain text', () => {
  const plain = layer.markdownToPlainText('# Title\n\n**bold** and *italic* and [link](https://x).\n');
  ok(plain.includes('Title'), 'heading marker removed');
  ok(plain.includes('bold and italic and link.'), 'inline markers removed');
});

test('map ranges across edits', () => {
  const ranges = layer.applyStyleToRanges([], 0, 5, { color: '#000000' });
  const mapped = layer.mapRanges(ranges, [{ from: 2, to: 2, insert: 'XX' }]);
  ok(mapped[0].from === 0 && mapped[0].to === 7, 'insertion inside range extends it');
  const removed = layer.mapRanges(ranges, [{ from: 0, to: 5, insert: '' }]);
  ok(removed.length === 0, 'range removed when its text is deleted');
});

test('sidecar payload carries styles and apply returns them', () => {
  const sidecar = require('../main/sidecar');
  const payload = sidecar.buildPayload('doc-1', 'hello world', [], [{ id: 's1', from: 0, to: 5, style: { color: '#123456' } }]);
  ok(Array.isArray(payload.styles) && payload.styles.length === 1, 'styles stored in payload');
  const applied = sidecar.applyToText('hello world', payload);
  ok(applied.content === 'hello world', 'content stays clean');
  ok(applied.styles.length === 1, 'styles returned on read');
});

console.log(`\n${passed} checks passed`);