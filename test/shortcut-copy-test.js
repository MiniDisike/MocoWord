'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const shortcut = require('../shared/shortcut');
const layer = require('../shared/style-layer');
const annotations = require('../shared/annotations');
const richCopy = require('../shared/rich-copy');
const { normalizeSettings } = require('../main/settings');
const { createProject } = require('../main/workspace');

async function testShortcuts() {
  console.log('--- configurable thesaurus shortcut ---');
  assert.strictEqual(shortcut.DEFAULT_SHORTCUT, 'Ctrl+Q');
  assert.strictEqual(shortcut.normalizeShortcut('ctrl+q'), 'Ctrl+Q');
  assert.strictEqual(shortcut.normalizeShortcut('shift+ctrl+y'), 'Ctrl+Shift+Y');
  assert.strictEqual(shortcut.normalizeShortcut('Alt+Shift+F2'), 'Alt+Shift+F2');
  assert.strictEqual(shortcut.normalizeShortcut('option+space'), 'Alt+Space');
  assert.strictEqual(shortcut.normalizeShortcut('Ctrl+!'), 'Ctrl+!');
  assert.strictEqual(shortcut.normalizeShortcut('Ctrl+Plus'), 'Ctrl+Plus');
  for (const bad of ['', 'Q', 'Ctrl', 'Ctrl+', 'Ctrl+Shift+Alt+Q', 'Ctrl+Q+W', 'Ctrl+Ctrl+Q', 'Meta+Q', 'Ctrl+F25', 'Ctrl+Nope', 'Ctrl+进', 'Ctrl+😀']) {
    assert.strictEqual(shortcut.normalizeShortcut(bad), '', `invalid shortcut rejected: ${bad}`);
  }
  assert.strictEqual(
    shortcut.shortcutFromEvent({ key: 'q', ctrlKey: true }),
    'Ctrl+Q'
  );
  assert.strictEqual(
    shortcut.shortcutFromEvent({ key: 'Q', ctrlKey: true, shiftKey: true }),
    'Ctrl+Shift+Q'
  );
  assert.strictEqual(shortcut.shortcutFromEvent({ key: ' ', altKey: true }), 'Alt+Space');
  assert.strictEqual(shortcut.shortcutFromEvent({ key: 'Control', ctrlKey: true }), '');
  assert.strictEqual(shortcut.shortcutFromEvent({ key: 'q' }), '');
  assert.strictEqual(shortcut.shortcutFromEvent({ key: 'q', ctrlKey: true, metaKey: true }), '');
  assert.strictEqual(shortcut.shortcutFromEvent({ key: '进', ctrlKey: true }), '');
  assert.strictEqual(
    shortcut.shortcutFromEvent({ key: 'q', ctrlKey: true, altKey: true, shiftKey: true }),
    ''
  );
  assert.strictEqual(shortcut.matchesShortcut({ key: 'q', ctrlKey: true }, 'Ctrl+Q'), true);
  assert.strictEqual(shortcut.matchesShortcut({ key: 'Q', ctrlKey: true, shiftKey: true }, 'Ctrl+Q'), false);
  assert.strictEqual(
    shortcut.matchesShortcut({ key: 'Q', ctrlKey: true, shiftKey: true }, 'Ctrl+Shift+Q'),
    true
  );
  assert.strictEqual(shortcut.matchesShortcut({ key: 'q', altKey: true }, 'Ctrl+Q'), false);
  assert.strictEqual(shortcut.toElectronAccelerator('ctrl+shift+q'), 'Ctrl+Shift+Q');
  assert.strictEqual(shortcut.toElectronAccelerator('bogus'), 'Ctrl+Q');

  const defaults = normalizeSettings({});
  assert.strictEqual(defaults.thesaurus.shortcut, 'Ctrl+Q', 'default shortcut is Ctrl+Q');
  assert.strictEqual(
    normalizeSettings({ thesaurus: { shortcut: 'alt+shift+k' } }).thesaurus.shortcut,
    'Alt+Shift+K'
  );
  assert.strictEqual(
    normalizeSettings({ thesaurus: { shortcut: 'Ctrl+Shift+Alt+K' } }).thesaurus.shortcut,
    'Ctrl+Q',
    'invalid saved shortcut falls back to default'
  );
}

async function testRichCopy() {
  console.log('--- rich clipboard copy ---');
  const styles = [
    { id: 's1', from: 0, to: 5, style: { color: '#c8402f', 'font-weight': 'bold' } },
    { id: 's2', from: 6, to: 11, style: { 'background-color': '#ffee88', 'text-decoration': 'underline' } },
  ];
  const content = 'Hello world\nSecond <line>\n';
  const full = richCopy.buildFormattedClipboard({ content, styles }, { layer, annotations });
  assert.strictEqual(full.text, content);
  assert.strictEqual(full.selected, false);
  assert.strictEqual(full.styled, true);
  assert(full.html.includes('<span style="color:#c8402f;font-weight:bold">Hello</span>'), 'bold/color span');
  assert(full.html.includes('<span style="background-color:#ffee88;text-decoration:underline">world</span>'), 'background/deco span');
  assert(full.html.includes('<br>'), 'line breaks preserved');
  assert(full.html.includes('&lt;line&gt;'), 'html escaped');

  const selected = richCopy.buildFormattedClipboard(
    { content, styles, from: 6, to: 11 },
    { layer, annotations }
  );
  assert.strictEqual(selected.text, 'world');
  assert.strictEqual(selected.selected, true);
  assert(selected.html.includes('<span style="background-color:#ffee88;text-decoration:underline">world</span>'));

  const anno = annotations.createAnnotation({
    anchor: 'range',
    quote: 'world',
    lineText: content.split('\n')[0],
    line: 1,
  });
  const withMarker = `Hello ${annotations.serializeMarker(anno)}world\nSecond <line>\n`;
  const markerStart = withMarker.indexOf('<!--');
  const markerLen = annotations.serializeMarker(anno).length;
  const mapped = richCopy.buildFormattedClipboard(
    {
      content: withMarker,
      styles: [
        { id: 'm1', from: markerStart + markerLen, to: markerStart + markerLen + 5, style: { color: '#123456' } },
      ],
    },
    { layer, annotations }
  );
  assert.strictEqual(mapped.text, content, 'annotation markers stripped from clipboard text');
  assert(!mapped.html.includes('ink:anno'), 'annotation markers stripped from clipboard html');
  assert(mapped.html.includes('<span style="color:#123456">world</span>'), 'styles remapped after marker removal');

  // Styles stored on a TXT sidecar flow into the rich clipboard payload.
  const base = path.join(os.tmpdir(), `ink-rich-copy-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '富文本复制' });
  const created = await ws.createDoc({ parent: '', name: 'sample.txt', type: 'note', content: 'Hello world\n' });
  assert(!created.error, `create txt: ${created.error || 'ok'}`);
  const doc = Object.values(ws.manifest.docs).find((item) => item.path === 'sample.txt');
  await ws.writeDoc({ docId: doc.id, content: 'Hello world\n', styles });
  const read = await ws.readDoc(doc.id);
  const payload = richCopy.buildFormattedClipboard({ content: read.content, styles: read.styles }, { layer, annotations });
  assert.strictEqual(payload.text, 'Hello world\n');
  assert(payload.html.includes('color:#c8402f') && payload.html.includes('background-color:#ffee88'), 'sidecar styles in clipboard html');
  await fsp.rm(base, { recursive: true, force: true });
}

(async () => {
  await testShortcuts();
  await testRichCopy();
  console.log('shortcut and rich copy tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
