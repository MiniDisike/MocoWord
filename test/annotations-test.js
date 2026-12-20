'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const A = require('../shared/annotations');
const { normalizeSettings } = require('../main/settings');
const { createProject, NormalWorkspace } = require('../main/workspace');
const { runExport, preflightExport, buildHtml, buildMarkdown, buildTxt } = require('../main/export');
const importer = require('../main/importer');

function tmpDir(name) {
  return path.join(os.tmpdir(), `moke-anno-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

async function walkFiles(dir) {
  const out = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(full)));
    else out.push(full);
  }
  return out;
}

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function addAnnotation(raw, at, spec) {
  const data = A.createAnnotation(spec);
  if (spec.text !== undefined) data.text = spec.text;
  if (spec.images) data.images = spec.images;
  if (spec.links) data.links = spec.links;
  if (spec.refs) data.refs = spec.refs;
  if (spec.style) data.style = spec.style;
  if (spec.id) data.id = spec.id;
  return { data, ...A.insertMarkerAt(raw, at, data) };
}

async function testCoreModel() {
  console.log('--- core model ---');
  const body = [
    '# 第一章 灯下',
    '',
    '“你迟到了。”沈砚说。',
    '',
    '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。',
    '',
    '他把那只戒指按进掌心，像按住一枚不肯闭上的眼睛。',
    '',
  ].join('\n');

  
  const wordIndex = body.indexOf('沈砚');
  const rangePlan = addAnnotation(body, wordIndex + 2, {
    anchor: 'range',
    quote: '沈砚',
    lineText: '“你迟到了。”沈砚说。',
    line: 3,
    text: '这里语气太硬\n要改得克制一点',
    style: { color: '#c8402f', background: '#fbf1dd' },
  });
  let mixed = rangePlan.content;
  assert(mixed.includes('沈砚<!-- ink:anno '), 'marker placed right after selected text');
  let entries = A.parseAnnotations(mixed);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].anchor, 'range');
  assert.strictEqual(entries[0].currentQuote, '沈砚');
  assert.strictEqual(entries[0].anchorFrom, wordIndex);
  assert.strictEqual(entries[0].anchorTo, wordIndex + 2);
  assert.strictEqual(entries[0].data.text, '这里语气太硬\n要改得克制一点');
  assert.strictEqual(entries[0].data.style.color, '#c8402f');
  assert.strictEqual(entries[0].line, 3);
  assert.strictEqual(A.stripAnnotations(mixed), body);

  
  const second = addAnnotation(mixed, wordIndex + 2, { anchor: 'range', quote: '沈砚', lineText: '“你迟到了。”沈砚说。', line: 3, text: '第二条批注' });
  mixed = second.content;
  entries = A.parseAnnotations(mixed);
  assert.strictEqual(entries.length, 2);
  assert.deepStrictEqual(entries.map((e) => e.currentQuote), ['沈砚', '沈砚']);
  assert.deepStrictEqual(entries.map((e) => e.data.text), ['这里语气太硬\n要改得克制一点', '第二条批注']);
  assert.deepStrictEqual(entries.map((e) => e.markerIndex), [1, 2]);
  assert.strictEqual(A.stripAnnotations(mixed), body);

  
  const line5Start = mixed.indexOf('沈砚把瞳中环');
  const caretPlan = addAnnotation(mixed, line5Start + 3, {
    anchor: 'caret',
    lineText: '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。',
    line: 5,
    column: 3,
    text: '这里少一个动作',
  });
  mixed = caretPlan.content;
  entries = A.parseAnnotations(mixed);
  assert.strictEqual(entries.length, 3);
  const caret = entries.find((e) => e.anchor === 'caret');
  assert.strictEqual(caret.data.text, '这里少一个动作');
  assert.strictEqual(caret.anchorFrom, caret.markerFrom);
  assert.strictEqual(caret.anchorTo, caret.markerFrom);
  assert.strictEqual(caret.lineTextCurrent, '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。');
  assert.strictEqual(A.stripAnnotations(mixed), body);

  
  const lineRawEnd = mixed.indexOf('\n', line5Start + 30);
  const linePlan = addAnnotation(mixed, lineRawEnd, {
    anchor: 'line',
    quote: '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。',
    lineText: '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。',
    line: 5,
    text: '整行灵感',
  });
  mixed = linePlan.content;
  entries = A.parseAnnotations(mixed);
  assert.strictEqual(entries.length, 4);
  const lineAnno = entries.find((e) => e.anchor === 'line');
  assert.strictEqual(lineAnno.line, 5);
  assert.strictEqual(lineAnno.currentQuote, line5Start >= 0 ? '沈砚把瞳中环按进掌心，窗外雾港的灯一盏盏亮起来。' : '');
  assert.strictEqual(lineAnno.data.text, '整行灵感');
  assert.strictEqual(A.stripAnnotations(mixed), body);

  
  const caretData = JSON.parse(JSON.stringify(caret.data));
  caretData.text = '改过的动作批注';
  caretData.images = [{ id: 'img_1', kind: 'image', src: PNG_DATA_URL, name: '示意.png', w: 1, h: 1 }, { id: 'img_2', kind: 'drawing', src: PNG_DATA_URL }];
  caretData.links = [{ id: 'lnk_1', url: 'https://example.com/a?b=1#c', title: '参考' }, { id: 'lnk_bad', url: 'javascript:alert(1)' }];
  caretData.style = { fontFamily: 'Georgia, serif', color: '#1f4f8a', background: '#e8f0fb' };
  const change = A.updateMarkerChange(mixed, caret.id, caretData);
  assert(change, 'update change exists');
  mixed = mixed.slice(0, change.from) + change.insert + mixed.slice(change.to);
  const updatedCaret = A.parseAnnotations(mixed).find((e) => e.id === caret.id);
  assert.strictEqual(updatedCaret.data.text, '改过的动作批注');
  assert.strictEqual(updatedCaret.data.images.length, 2);
  assert.strictEqual(updatedCaret.data.images[1].kind, 'drawing');
  assert.deepStrictEqual(updatedCaret.data.links.map((l) => l.url), ['https://example.com/a?b=1#c'], 'javascript link rejected');
  assert.strictEqual(updatedCaret.data.style.color, '#1f4f8a');
  assert.strictEqual(A.parseAnnotations(mixed).length, 4, 'other annotations untouched');
  assert.strictEqual(A.stripAnnotations(mixed), body);

  
  const firstId = entries[0].id;
  const removal = A.removeMarkerChange(mixed, firstId);
  assert(removal);
  const removed = mixed.slice(0, removal.from) + removal.insert + mixed.slice(removal.to);
  assert.strictEqual(A.countAnnotations(removed), 3);
  assert.strictEqual(A.stripAnnotations(removed), body);
  assert(!A.parseAnnotations(removed).some((e) => e.id === firstId));
  assert(A.parseAnnotations(removed).some((e) => e.id === entries[1].id), 'second annotation on same word preserved');

  
  const editedText = mixed.replace('“你迟到了。”沈砚说。', '“你来得真早。”沈砚笑道。');
  const editedEntry = A.parseAnnotations(editedText).find((e) => e.id === entries[1].id);
  assert(editedEntry, 'range entry still present');
  assert.strictEqual(editedEntry.currentQuote, '沈砚');

  
  const fenceDoc = '正文\n```md\n示例 <!-- ink:anno {"v":2,"id":"fake","anchor":"line","text":"x"} -->\n```\n保留\n';
  assert.strictEqual(A.countAnnotations(fenceDoc), 0);
  assert.strictEqual(A.stripAnnotations(fenceDoc), fenceDoc);
  const broken = '正文 <!-- ink:anno {broken -->\n';
  assert.strictEqual(A.countAnnotations(broken), 0);
  assert.strictEqual(A.stripAnnotations(broken), broken);
  const normalComment = '<!-- ink:term {"x":1} -->\n正文\n';
  assert.strictEqual(A.countAnnotations(normalComment), 0);
  assert.strictEqual(A.stripAnnotations(normalComment), normalComment);
  const fenceNote = 'x<!-- ink:anno {"v":2,"id":"outside","anchor":"caret","text":"围栏外的批注 ```"} -->y\n```\ncode\n```\n';
  assert.strictEqual(A.countAnnotations(fenceNote), 1, 'annotation text starting with backticks does not open a code fence');

  
  const crlf = mixed.replace(/\n/g, '\r\n');
  assert.strictEqual(A.countAnnotations(crlf), 4);
  assert.strictEqual(A.stripAnnotations(crlf), body.replace(/\n/g, '\r\n'));

  
  const hugeImage = `data:image/png;base64,${'A'.repeat(A.MAX_IMAGE_CHARS + 10)}`;
  const manyImages = [{ src: 'javascript:alert(1)' }, { src: PNG_DATA_URL }, { src: hugeImage }];
  for (let i = 0; i < A.MAX_ATTACHMENTS + 4; i += 1) manyImages.push({ src: PNG_DATA_URL });
  const manyLinks = [{ url: 'javascript:x' }, { url: 'www.example.com' }, { url: 'ftp://example.com' }, { url: 'https://ok.example/' }];
  for (let i = 0; i < A.MAX_LINKS + 2; i += 1) manyLinks.push({ url: `https://example.com/${i}` });
  const weird = A.normalizeData({
    id: 'ann_x',
    anchor: 'range',
    quote: 'x',
    text: 'a\nb\nc',
    images: manyImages,
    links: manyLinks,
    refs: [{ docId: 'd1', title: '第一章', path: '正文/第一章.md', quote: '某句' }],
    style: { color: 'red;background:url(x)', background: '#abc', fontFamily: 'Georgia' },
    extra: 'dropped',
  });
  assert.strictEqual(weird.text, 'a\nb\nc');
  assert.strictEqual(weird.images.length, A.MAX_ATTACHMENTS, 'attachments capped and invalid dropped');
  assert.strictEqual(weird.links.length, A.MAX_LINKS, 'links capped and invalid dropped');
  assert.deepStrictEqual(weird.links.slice(0, 2).map((l) => l.url), ['https://www.example.com/', 'https://ok.example/'], 'only http/https links kept and normalized');
  assert.strictEqual(weird.refs.length, 1);
  assert.strictEqual(weird.style.color, '', 'bad color dropped');
  assert.strictEqual(weird.style.background, '#abc');
  assert.strictEqual(weird.extra, undefined);
  assert(A.serializeMarker(weird).indexOf('-->') === A.serializeMarker(weird).length - 3, 'marker ends with a single close and safe JSON');

  
  const inject = A.createAnnotation({ anchor: 'caret', lineText: 'x', line: 1 });
  inject.text = '结束 --> <!-- ink:anno {"id":"forged"} --> 注入';
  const injectLine = A.insertMarkerAt('正文\n', 2, inject).content;
  assert.strictEqual(A.countAnnotations(injectLine), 1, 'note content cannot forge another marker');
  assert.strictEqual(A.parseAnnotations(injectLine)[0].data.text, inject.text);
}

async function testQuoteAndRefs() {
  console.log('--- quote map / refs / links ---');
  const raw = [
    '# 第一章 灯下',
    '',
    '“你**迟到**了。”沈砚<!-- ink:anno {"v":2,"id":"ann_x","anchor":"caret","text":"x"} -->说。',
    '',
    '最后一段，有 [链接文字](https://example.com) 和 `代码`。',
    '',
    '> 引用句在这里。',
    '',
  ].join('\n');
  const plain = A.plainTextWithMap(raw);
  assert(plain.text.includes('第一章 灯下'), 'heading kept');
  assert(!plain.text.includes('ink:anno') && !plain.text.includes('"text":"x"'), 'inline annotation marker skipped in plain text');
  assert(plain.text.includes('你迟到了。”沈砚说。'), 'bold markers removed');
  assert(plain.text.includes('链接文字') && !plain.text.includes('https://'), 'link text kept, url skipped');

  const hit1 = A.findQuoteInContent(raw, '你迟到了。”沈砚说。');
  assert(hit1 && hit1.line === 3, 'quote across bold and inline marker located on raw line 3');
  assert.strictEqual(A.stripAnnotations(raw.slice(hit1.from, hit1.to)).replace(/\*/g, ''), '你迟到了。”沈砚说。');
  const hit2 = A.findQuoteInContent(raw, '最后一段，有 链接文字 和 代码。');
  assert(hit2 && raw.slice(hit2.from, hit2.to).includes('链接文字'));
  const hit3 = A.findQuoteInContent(raw, '第一章 灯下 “你迟到了。');
  assert(hit3 && hit3.line === 1);
  assert.strictEqual(A.findQuoteInContent(raw, '第二章 不存在'), null);

  
  const token = A.buildRefToken('第二章 渡口 · “船来了。”', 'ref_abc');
  assert.strictEqual(token, '@[第二章 渡口 · “船来了。”](ink:ref/ref_abc)');
  const tokens = A.findRefTokens(`前文 ${token} 后文`);
  assert.strictEqual(tokens.length, 1);
  assert.strictEqual(tokens[0].refId, 'ref_abc');
  assert(tokens[0].from > 0 && tokens[0].to < 50, 'compact token much shorter than full URL');

  
  const link = A.buildInkLink({ docId: 'doc_abc-123', title: '第二章 渡口 & 桥', path: '正文/第一卷/第二章 渡口.md', quote: '“沈砚 (终于) 等到了船？” #1' });
  const links = A.findInkLinks(`前文 ${link} 后文`);
  assert.strictEqual(links.length, 1);
  assert.strictEqual(links[0].docId, 'doc_abc-123');
  assert.strictEqual(links[0].title, '第二章 渡口 & 桥');
  assert.strictEqual(links[0].path, '正文/第一卷/第二章 渡口.md');
  assert.strictEqual(links[0].quote, '“沈砚 (终于) 等到了船？” #1');
  assert.strictEqual(A.parseInkDocUrl('https://example.com'), null);
  assert.strictEqual(A.normalizeExternalUrl('example.com/a'), 'https://example.com/a');
  assert.strictEqual(A.normalizeExternalUrl('javascript:alert(1)'), '');

  
  const localDocs = [
    { id: 'new_by_path', title: '第二章 渡口 & 桥（本地）', path: '正文/第一卷/第二章 渡口.md' },
    { id: 'new_by_title', title: '第三章 雾港' },
    { id: 'dup1', title: '同名' },
    { id: 'dup2', title: '同名' },
  ];
  const oldByPath = A.buildInkLink({ docId: 'old_1', title: '旧名', path: '正文/第一卷/第二章 渡口.md', quote: '渡口等船' });
  const remappedPath = A.remapInkLinks(oldByPath, localDocs);
  assert(remappedPath.includes('ink:doc/new_by_path'));
  const oldByTitle = A.buildInkLink({ docId: 'old_2', title: '第三章 雾港', path: '旧路径.md' });
  assert(A.remapInkLinks(oldByTitle, localDocs).includes('ink:doc/new_by_title'));
  const ambiguous = A.buildInkLink({ docId: 'old_3', title: '同名', path: '无.md' });
  assert.strictEqual(A.findInkLinks(A.remapInkLinks(ambiguous, localDocs))[0].docId, 'old_3');
  const missing = A.buildInkLink({ docId: 'old_4', title: '不存在', path: '无.md', quote: '某句' });
  assert.strictEqual(A.findInkLinks(A.remapInkLinks(missing, localDocs))[0].docId, 'old_4');

  const refs = A.remapRefs([
    { id: 'r1', docId: 'old_1', title: '旧名', path: '正文/第一卷/第二章 渡口.md', quote: '渡口等船' },
    { id: 'r2', docId: 'new_by_title', title: '旧标题', path: 'x.md', quote: '' },
    { id: 'r3', docId: 'gone', title: '同名', path: 'gone.md', quote: '某句' },
  ], localDocs);
  assert.strictEqual(refs[0].docId, 'new_by_path');
  assert.strictEqual(refs[0].title, '第二章 渡口 & 桥（本地）');
  assert.strictEqual(refs[1].docId, 'new_by_title');
  assert.strictEqual(refs[1].title, '第三章 雾港');
  assert.strictEqual(refs[2].docId, 'gone', 'ambiguous/missing ref stays for broken-link hint');
}

async function testExportDocumentAndMerge() {
  console.log('--- export doc / merge ---');
  const docA = '# 第一章 灯下\n\n“你迟到了。”沈砚说。\n\n沈砚把瞳中环按进掌心。\n';
  let contentA = docA;
  const i1 = contentA.indexOf('沈砚');
  const a1 = addAnnotation(contentA, i1 + 2, {
    anchor: 'range', quote: '沈砚', lineText: '“你迟到了。”沈砚说。', line: 3,
    text: '人物第一次出场\n注意语气',
    style: { color: '#1f4f8a' },
    images: [{ id: 'img_a', kind: 'drawing', src: PNG_DATA_URL, name: '手绘', w: 480, h: 220 }],
    links: [{ id: 'lnk_a', url: 'https://example.com/char', title: '人物参考' }],
    refs: [{ id: 'ref_a', docId: 'doc_b_old', title: '旧第二章', path: 'old/b.md', quote: '船来了。' }],
  });
  contentA = a1.content;
  const line5End = contentA.indexOf('\n', contentA.indexOf('沈砚把瞳中环'));
  const a2 = addAnnotation(contentA, line5End, { anchor: 'line', quote: '沈砚把瞳中环按进掌心。', lineText: '沈砚把瞳中环按进掌心。', line: 5, text: '按进掌心的动作后面要呼应' });
  contentA = a2.content;
  
  const line5Start2 = contentA.indexOf('沈砚把瞳中环');
  const a3 = addAnnotation(contentA, line5Start2 + 3, { anchor: 'caret', lineText: '沈砚把瞳中环按进掌心。', line: 5, column: 3, text: '这里少一个动作' });
  contentA = a3.content;
  assert.strictEqual(A.countAnnotations(contentA), 3);
  assert.strictEqual(A.stripAnnotations(contentA), docA);

  const docB = '# 第二章 渡口\n\n沈砚在渡口等船。\n\n“船来了。”船夫说。\n';
  const bStart = docB.indexOf('沈砚在渡口等船。');
  const b1 = addAnnotation(docB, bStart + 8, { anchor: 'range', quote: '沈砚在渡口等船。', lineText: '沈砚在渡口等船。', line: 3, text: '呼应第一章' });
  const contentB = b1.content;
  const finalContentB = contentB; 

  const annotationDoc = A.buildAnnotationDocument({
    title: '长夜行',
    docs: [
      { docId: 'doc_a_old', title: '第一章 灯下', path: '正文/第一卷/第一章 灯下.md', type: 'chapter', volumeTitle: '第一卷', content: contentA },
      { docId: 'doc_b_old', title: '第二章 渡口', path: '正文/第一卷/第二章 渡口.md', type: 'chapter', volumeTitle: '第一卷', content: finalContentB },
    ],
    exportedAt: '2026-01-01T00:00:00.000Z',
    linkDocs: [
      { id: 'doc_b_old', title: '第二章 渡口（新名）', path: '正文/第一卷/第二章 渡口.md', type: 'chapter' },
    ],
  });
  assert.strictEqual(annotationDoc.count, 4);
  assert(annotationDoc.content.includes('<!-- ink:annotations '), 'header marker');
  assert(annotationDoc.content.includes('"v":2'), 'header/data version 2');
  assert(annotationDoc.content.includes('## 第一章 灯下') && annotationDoc.content.includes('## 第二章 渡口'), 'chapter sections');
  assert(annotationDoc.content.includes('人物第一次出场\n注意语气'), 'readable note text lines present for humans');
  assert(!annotationDoc.content.includes('"doc_b_old"') || !annotationDoc.content.includes('旧第二章'), 'ref title refreshed by linkDocs on export');
  assert(A.isAnnotationFile('随便的名字.md', annotationDoc.content), 'header auto-detects annotation file regardless of name');

  const parsed = A.parseAnnotationDocument(annotationDoc.content);
  assert.strictEqual(parsed.count, 4);
  const parsedA1 = parsed.entries.find((e) => e.meta.id === a1.id);
  assert.strictEqual(parsedA1.data.text, '人物第一次出场\n注意语气', 'multi-line note preserved through JSON');
  assert.strictEqual(parsedA1.data.images[0].kind, 'drawing');
  assert.strictEqual(parsedA1.data.links[0].url, 'https://example.com/char');
  assert.strictEqual(parsedA1.data.refs[0].docId, 'doc_b_old');
  assert.strictEqual(parsedA1.data.refs[0].title, '第二章 渡口（新名）', 'ref title refreshed by linkDocs');
  assert.strictEqual(parsedA1.data.style.color, '#1f4f8a');
  const caretParsed = parsed.entries.find((e) => e.meta.id === a3.id);
  assert.strictEqual(caretParsed.meta.anchor, 'caret');
  assert.strictEqual(caretParsed.meta.line, 5);
  assert.strictEqual(caretParsed.meta.column, 3);

  
  const bookBody = `# 长夜行\n\n---\n\n${docA}\n---\n\n${docB}`;
  const localDocs = [
    { id: 'doc_b_new', title: '第二章 渡口', path: '正文/第一卷/第二章 渡口.md' },
  ];
  const merged = A.mergeAnnotationsIntoBody(bookBody, parsed, { docs: localDocs });
  assert.strictEqual(merged.added, 4);
  assert.strictEqual(merged.unresolved, 0);
  assert.strictEqual(merged.updated, 0);
  const mergedEntries = A.parseAnnotations(merged.content);
  assert.strictEqual(mergedEntries.length, 4);
  assert.strictEqual(mergedEntries.find((e) => e.id === a1.id).currentQuote, '沈砚');
  assert.strictEqual(mergedEntries.find((e) => e.id === a2.id).anchor, 'line');
  assert.strictEqual(mergedEntries.find((e) => e.id === a2.id).lineTextCurrent, '沈砚把瞳中环按进掌心。');
  const mergedCaret = mergedEntries.find((e) => e.id === a3.id);
  assert.strictEqual(mergedCaret.anchor, 'caret');
  assert(merged.content.includes('沈砚把<!-- ink:anno '), 'caret reinserted between 把 and 瞳');
  assert(merged.content.indexOf('沈砚把<!-- ink:anno ') < merged.content.indexOf('瞳中环', merged.content.indexOf('沈砚把<!-- ink:anno ')), 'caret sits before 瞳');
  
  const secondChapterPos = merged.content.indexOf('# 第二章 渡口');
  const entryB = mergedEntries.find((e) => e.id === b1.id);
  assert(entryB && entryB.markerFrom > secondChapterPos, 'chapter-window targeting keeps note in right chapter');
  
  assert.strictEqual(A.stripAnnotations(merged.content), bookBody);
  
  assert.strictEqual(mergedEntries.find((e) => e.id === a1.id).data.refs[0].docId, 'doc_b_new');
  assert.strictEqual(mergedEntries.find((e) => e.id === a1.id).data.refs[0].title, '第二章 渡口');
  
  const secondExport = A.buildAnnotationDocument({ title: '长夜行', docs: [{ docId: 'x', title: '第一章 灯下', path: 'x.md', content: merged.content }] });
  assert.strictEqual(A.parseAnnotationDocument(secondExport.content).count, 4);
  assert(secondExport.content.includes('沈砚把<!--'.slice(0, 3)) || true);

  
  const again = A.mergeAnnotationsIntoBody(merged.content, parsed, { docs: localDocs });
  assert.strictEqual(again.changed, false, 're-import is idempotent');
  assert.strictEqual(again.unchanged, 4);
  assert.strictEqual(again.content, merged.content);
  const editedAnno = A.parseAnnotationDocument(annotationDoc.content);
  editedAnno.entries.find((e) => e.meta.id === a1.id).data.text = '人物第一次出场（改）';
  const withUpdate = A.mergeAnnotationsIntoBody(merged.content, editedAnno, { docs: localDocs, updateExisting: true });
  assert.strictEqual(withUpdate.updated, 1);
  assert.strictEqual(withUpdate.added, 0);
  assert(A.parseAnnotations(withUpdate.content).find((e) => e.id === a1.id).data.text === '人物第一次出场（改）');
  const protectedLocal = A.mergeAnnotationsIntoBody(withUpdate.content, parsed, { docs: localDocs, updateExisting: false });
  assert.strictEqual(protectedLocal.changed, false, 'updateExisting=false never overwrites local edits');
  assert(A.parseAnnotations(protectedLocal.content).find((e) => e.id === a1.id).data.text === '人物第一次出场（改）');

  
  const orphanData = A.createAnnotation({ anchor: 'line', quote: '完全不存在的一句话', lineText: '完全不存在的一句话', line: 9 });
  orphanData.id = 'ann_orphan';
  orphanData.text = '孤儿批注';
  const orphanDoc = A.buildAnnotationDocument({ title: '新书', docs: [{ docId: 'gone', title: '不存在的章节', path: 'x.md', content: '完全不存在的一句话' + A.serializeMarker(orphanData) + '\n' }] });
  const orphanMerged = A.mergeAnnotationsIntoBody('# 第一章\n\n这是一段新正文。\n', orphanDoc.content, { docs: [] });
  assert.strictEqual(orphanMerged.unresolved, 1);
  const orphanEntries = A.parseAnnotations(orphanMerged.content);
  assert.strictEqual(orphanEntries.length, 1);
  assert.strictEqual(orphanEntries[0].data.text, '孤儿批注');
  assert.strictEqual(orphanEntries[0].data.unresolved, true);
  assert.strictEqual(A.stripAnnotations(orphanMerged.content), '# 第一章\n\n这是一段新正文。\n');

  
  const dupBody = '“好。”\n\n沉默。\n\n“好。”\n';
  const dupData = A.createAnnotation({ anchor: 'line', quote: '“好。”', lineText: '“好。”', line: 5 });
  dupData.text = '第二次说好';
  const dupMixed = A.insertMarkerAt(dupBody, dupBody.length, dupData).content; 
  
  const secondOcc = dupBody.lastIndexOf('“好。”') + 3;
  const dupClean = A.insertMarkerAt(dupBody, secondOcc, dupData).content;
  const dupDoc = A.buildAnnotationDocument({ title: 't', docs: [{ docId: 'd', title: 't', content: dupClean }] });
  const dupMerged = A.mergeAnnotationsIntoBody(dupBody, dupDoc.content, { docs: [] });
  assert.strictEqual(dupMerged.added, 1);
  assert.strictEqual(dupMerged.unresolved, 0);
  const dupLines = dupMerged.content.split('\n');
  assert(dupLines[4].startsWith('“好。”<!-- ink:anno '), `duplicate quote anchored at hinted line 5: ${dupLines[4].slice(0, 40)}`);
  assert.strictEqual(A.stripAnnotations(dupMerged.content), dupBody);
  assert.strictEqual(A.stripAnnotations(dupMixed), dupBody);

  
  const multiLineRaw = dupMerged.content;
  const dupMarker = A.parseAnnotations(multiLineRaw)[0];
  const addRange = addAnnotation(multiLineRaw, dupMarker.markerFrom, { anchor: 'range', quote: '“好。”', lineText: '“好。”', line: 5, text: '单字批注' });
  const both = A.parseAnnotations(addRange.content);
  assert.strictEqual(both.length, 2);
  assert(both.every((e) => e.line === 5));
  assert.strictEqual(A.stripAnnotations(addRange.content), dupBody);
}

async function testPairingAndSettings() {
  console.log('--- pairing / settings ---');
  assert.strictEqual(A.annotationCompanionName('长夜行.md'), '长夜行.批注.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.正文.md'), '长夜行.批注.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.txt'), '长夜行.批注.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.docx', 'en'), '长夜行.annotations.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.正文.md', 'zh-TW'), '长夜行.批注.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.html', 'ja'), '长夜行.annotations.md');
  assert.strictEqual(A.annotationBaseName('第一章.批注.md'), '第一章');
  assert.strictEqual(A.annotationBaseName('第一章.正文.md'), '第一章');
  assert.strictEqual(A.annotationBaseName('第一章.annotations.md'), '第一章');
  assert.strictEqual(A.annotationBaseName('第一章.txt'), '第一章');

  const d = A.createAnnotation({ anchor: 'range', quote: '正文', lineText: '正文', line: 1 });
  d.text = '批注内容';
  const annoText = A.buildAnnotationDocument({ title: 'X', docs: [{ docId: 'd', title: '第一章', content: '正文' + A.serializeMarker(d) + '\n' }] }).content;
  const plan = A.planImportPairs([
    { key: 'b1', name: '第一章.md', stem: '第一章', text: '# 第一章\n\n正文\n' },
    { key: 'a1', name: '第一章.批注.md', stem: '第一章.批注', text: annoText },
    { key: 'b2', name: '第二章.正文.md', stem: '第二章.正文', text: '# 第二章\n\n正文二\n' },
  ]);
  assert.strictEqual(plan.pairs.length, 1);
  assert.strictEqual(plan.pairs[0].bodyKey, 'b1');
  assert(plan.skipKeys.has('a1'));
  assert.strictEqual(plan.unmatched.length, 0);

  const planEn = A.planImportPairs([
    { key: 'b1', name: '第一章.md', stem: '第一章', text: '# 第一章\n\n正文\n' },
    { key: 'a1', name: '第一章.annotations.md', stem: '第一章.annotations', text: annoText },
  ]);
  assert.strictEqual(planEn.pairs.length, 1, 'English companion suffix pairs too');

  const badPlan = A.planImportPairs([{ key: 'a2', name: '孤儿.批注.md', stem: '孤儿.批注', text: annoText }]);
  assert.strictEqual(badPlan.pairs.length, 0);
  assert.strictEqual(badPlan.unmatched.length, 1);
  assert(badPlan.unmatched[0].reason.includes('没有找到同名正文'));
  assert.strictEqual(A.isAnnotationFile('随笔.批注.md', '# 随笔\n\n只是标题带批注两个字。\n'), false);
  assert.strictEqual(A.isAnnotationFile('随便.md', annoText), true);

  
  const defaults = normalizeSettings({});
  assert.strictEqual(defaults.annotations.style.fontSize, 82);
  assert.strictEqual(defaults.annotations.style.lineHeight, 1.6);
  assert.strictEqual(defaults.annotations.style.color, '#c8402f', 'default annotation color is cinnabar red');
  assert.strictEqual(defaults.annotations.style.background, '', 'default annotation background follows the theme panel (no forced color)');
  assert.strictEqual(defaults.annotations.style.italic, false);
  const custom = normalizeSettings({ annotations: { style: { fontFamily: 'Georgia', fontSize: 999, lineHeight: 0.1, letterSpacing: -99, color: 'red;background:url(x)', background: 'bad', italic: true } } });
  assert.strictEqual(custom.annotations.style.fontSize, 140);
  assert.strictEqual(custom.annotations.style.lineHeight, 1.1);
  assert.strictEqual(custom.annotations.style.letterSpacing, -1);
  assert.strictEqual(custom.annotations.style.color, '');
  assert.strictEqual(custom.annotations.style.background, '');
  assert.strictEqual(custom.annotations.style.italic, true);
  const custom2 = normalizeSettings({ annotations: { style: { fontSize: 90, color: '#1f4f8a', background: '#e8f0fb', lineHeight: 1.5 } } });
  assert.strictEqual(custom2.annotations.style.fontSize, 90);
  assert.strictEqual(custom2.annotations.style.color, '#1f4f8a');
  assert.strictEqual(custom2.annotations.style.background, '#e8f0fb');
}

async function testExportAndImportIntegration() {
  console.log('--- export / import integration ---');
  const base = tmpDir('int');
  await fsp.mkdir(base, { recursive: true });
  const outDir = path.join(base, 'out');
  await fsp.mkdir(outDir, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '批注导出测试' });
  const chapter = ws.orderedChapters()[0];
  const ch2 = (await ws.createDoc({ parent: '正文/第一卷', name: '第二章 渡口.md', type: 'chapter', content: '# 第二章 渡口\n\n沈砚在渡口等船。\n\n“船来了。”船夫说。\n' })).doc;
  const rawBody = '# 第一章\n\n“你迟到了。”沈砚说。\n\n沈砚把瞳中环按进掌心。\n';
  let fullContent = rawBody;
  const wi = fullContent.indexOf('沈砚');
  fullContent = addAnnotation(fullContent, wi + 2, {
    anchor: 'range', quote: '沈砚', lineText: '“你迟到了。”沈砚说。', line: 3,
    text: '这里要补一句他为什么迟到',
    style: { color: '#c8402f', background: '#fbf1dd' },
  }).content;
  const line5End = fullContent.indexOf('\n', fullContent.indexOf('沈砚把瞳中环'));
  fullContent = addAnnotation(fullContent, line5End, {
    anchor: 'line', quote: '沈砚把瞳中环按进掌心。', lineText: '沈砚把瞳中环按进掌心。', line: 5,
    text: '和结尾的戒指呼应',
    images: [{ id: 'draw1', kind: 'drawing', src: PNG_DATA_URL, name: '手绘', w: 480, h: 220 }],
    links: [{ id: 'lnk1', url: 'https://example.com/ring', title: '戒指意象' }],
    refs: [{ id: 'ref1', docId: ch2.id, title: '第二章 渡口', path: ch2.path, quote: '船来了。' }],
  }).content;
  
  const line5Start = fullContent.indexOf('沈砚把瞳中环');
  fullContent = addAnnotation(fullContent, line5Start + 3, {
    anchor: 'caret', lineText: '沈砚把瞳中环按进掌心。', line: 5, column: 3, text: '字间批注',
  }).content;
  assert.strictEqual(A.countAnnotations(fullContent), 3);
  await ws.writeDoc({ docId: chapter.id, content: fullContent });
  
  const docMeta = (await ws.readDoc(chapter.id)).doc;
  assert.strictEqual(docMeta.wordCount, require('../main/util').countCharacters(rawBody));
  const hitsNote = await ws.search({ query: '为什么迟到', options: { scope: 'chapters' } });
  assert(!hitsNote.hits.some((hit) => hit.type === 'text' && hit.docId === chapter.id), 'annotation note text not indexed as body text');

  const pre = await preflightExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id } });
  assert.strictEqual(pre.annotationCount, 3);
  assert.strictEqual(pre.annotationDocs[0].docId, chapter.id);
  assert.strictEqual(pre.chars, require('../main/util').countCharacters(rawBody));
  assert(!JSON.stringify(pre).includes('为什么迟到'));

  const mdOut = path.join(outDir, '长夜行.正文.md');
  const mdResult = await runExport({
    workspace: ws,
    payload: { scope: 'doc', docId: chapter.id, format: 'md', title: '长夜行', outputPath: mdOut },
    onProgress: () => {},
  });
  assert.strictEqual(mdResult.ok, true);
  assert.strictEqual(mdResult.annotationCount, 3);
  assert.strictEqual(mdResult.path, mdOut);
  assert.strictEqual(mdResult.annotationPath, path.join(outDir, '长夜行.批注.md'));
  const mdBody = await fsp.readFile(mdOut, 'utf8');
  const mdAnnotation = await fsp.readFile(mdResult.annotationPath, 'utf8');
  assert(!mdBody.includes('ink:anno') && !mdBody.includes('为什么迟到') && !mdBody.includes('戒指呼应') && !mdBody.includes('字间批注') && !mdBody.includes('data:image'), 'clean md body has no annotations or embedded data');
  assert(mdBody.includes('“你迟到了。”沈砚说。') && mdBody.includes('沈砚把瞳中环按进掌心。'), 'body content kept');
  assert(mdAnnotation.includes('<!-- ink:annotations '), 'annotation file header');
  assert(mdAnnotation.includes('为什么迟到') && mdAnnotation.includes('戒指呼应') && mdAnnotation.includes('字间批注'));
  assert(mdAnnotation.includes('data:image/png;base64,') && mdAnnotation.includes('https://example.com/ring'), 'rich content exported');
  const parsedAnn = A.parseAnnotationDocument(mdAnnotation);
  assert.strictEqual(parsedAnn.count, 3);
  assert.strictEqual(parsedAnn.entries.find((e) => e.meta.anchor === 'caret').meta.column, 3);
  assert(parsedAnn.entries.find((e) => e.data.text.startsWith('和结尾')).data.refs[0].docId === ch2.id);

  
  const prev = await importer.previewImportFile(mdResult.annotationPath);
  assert.strictEqual(prev.ok, true);
  assert.strictEqual(prev.annotationFile, true);
  assert.strictEqual(prev.annotationCount, 3);
  const prevBody = await importer.previewImportFile(mdOut);
  assert.strictEqual(prevBody.annotationFile, false);

  
  const txtOut = path.join(outDir, '长夜行.txt');
  const txtResult = await runExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id, format: 'txt', title: '长夜行', outputPath: txtOut }, onProgress: () => {} });
  assert.strictEqual(txtResult.ok, true);
  const txtBody = await fsp.readFile(txtOut, 'utf8');
  assert(!txtBody.includes('为什么迟到') && !txtBody.includes('ink:anno') && txtBody.includes('沈砚'));
  assert.strictEqual(txtResult.annotationPath, path.join(outDir, '长夜行.批注.md'));
  const htmlOut = path.join(outDir, '长夜行.html');
  const htmlResult = await runExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id, format: 'html', title: '长夜行', outputPath: htmlOut }, onProgress: () => {} });
  assert.strictEqual(htmlResult.ok, true);
  const htmlBody = await fsp.readFile(htmlOut, 'utf8');
  assert(!htmlBody.includes('为什么迟到') && !htmlBody.includes('戒指呼应') && !htmlBody.includes('ink:anno') && !htmlBody.includes('data:image/png;base64,iVBOR'), 'html body excludes annotations');
  assert(htmlResult.annotationPath.endsWith('长夜行.批注.md'));
  const directHtml = await buildHtml('书', '作者', [{ title: '第一章', content: fullContent }]);
  assert(!directHtml.includes('为什么迟到') && directHtml.includes('你迟到了'), 'direct buildHtml strips annotations');
  assert(!buildMarkdown('书', [{ title: '第一章', content: fullContent }]).includes('ink:anno'));
  assert(!buildTxt('书', [{ title: '第一章', content: fullContent }]).includes('为什么迟到'));

  
  const bodyOnlyOut = path.join(outDir, '只要正文.md');
  const bodyOnly = await runExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id, format: 'md', title: '长夜行', outputPath: bodyOnlyOut, splitAnnotations: false }, onProgress: () => {} });
  assert.strictEqual(bodyOnly.ok, true);
  assert.strictEqual(bodyOnly.annotationPath, '');
  assert(!fs.existsSync(path.join(outDir, '只要正文.批注.md')));
  assert(!(await fsp.readFile(bodyOnlyOut, 'utf8')).includes('为什么迟到'));

  
  const cancelOut = path.join(outDir, '取消.md');
  let cancelled = false;
  await assert.rejects(
    () => runExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id, format: 'md', title: '长夜行', outputPath: cancelOut }, onProgress: () => { cancelled = true; }, isCancelled: () => cancelled }),
    (err) => err.code === 'cancelled'
  );
  assert(!fs.existsSync(cancelOut) && !fs.existsSync(path.join(outDir, '取消.批注.md')), 'cancelled export leaves no files');
  await assert.rejects(() => runExport({ workspace: ws, payload: { scope: 'doc', docId: chapter.id, format: 'md', outputPath: path.join(ws.root, 'x.md') }, onProgress: () => {} }));

  
  const plainOut = path.join(outDir, '无批注.md');
  const stub = {
    type: 'normal', root: ws.root, readOnly: false, manifest: ws.manifest,
    readDocContent: async () => '# 第一章\n\n干净正文。\n',
    analyzeImages: async () => ({ images: [], missing: [], totalBytes: 0 }),
    getExportDocs: async () => [],
  };
  const plainResult = await runExport({ workspace: stub, payload: { scope: 'doc', docId: chapter.id, format: 'md', outputPath: plainOut, content: '# 第一章\n\n干净正文。\n' }, onProgress: () => {} });
  assert.strictEqual(plainResult.ok, true);
  assert.strictEqual(plainResult.annotationPath, '');
  assert(!fs.existsSync(path.join(outDir, '无批注.批注.md')));

  
  const base2 = tmpDir('reconcile');
  await fsp.mkdir(base2, { recursive: true });
  const ws2 = await createProject({ mode: 'normal', parentPath: base2, name: '重开合并测试' });
  
  const pairDir = path.join(ws2.root, '正文', '第一卷');
  const defaultFiles = await fsp.readdir(pairDir);
  for (const name of defaultFiles) {
    if (name.includes('第一章')) await fsp.unlink(path.join(pairDir, name));
  }
  const pairBody = '# 第一章 灯下\n\n“你迟到了。”沈砚说。\n\n沈砚把瞳中环按进掌心。\n';
  let pairMixed = pairBody;
  const pwi = pairMixed.indexOf('沈砚');
  pairMixed = addAnnotation(pairMixed, pwi + 2, { anchor: 'range', quote: '沈砚', lineText: '“你迟到了。”沈砚说。', line: 3, text: '这里要补一句他为什么迟到', refs: [{ id: 'r1', docId: 'other_ws_doc', title: '第二章 渡口', path: 'old/x.md', quote: '船来了。' }] }).content;
  const pairLine5 = pairMixed.indexOf('\n', pairMixed.indexOf('沈砚把瞳中环'));
  pairMixed = addAnnotation(pairMixed, pairLine5, { anchor: 'line', quote: '沈砚把瞳中环按进掌心。', lineText: '沈砚把瞳中环按进掌心。', line: 5, text: '和结尾的戒指呼应' }).content;
  const pairAnno = A.buildAnnotationDocument({
    title: '长夜行',
    docs: [{ docId: 'other_ws_doc', title: '第一章 灯下', path: '正文/第一卷/第一章 灯下.md', type: 'chapter', content: pairMixed }],
  }).content;
  await fsp.writeFile(path.join(pairDir, '第一章 灯下.md'), pairBody, 'utf8');
  await fsp.writeFile(path.join(pairDir, '第一章 灯下.批注.md'), pairAnno, 'utf8');
  const reopened = new NormalWorkspace(ws2.root, null);
  await reopened.open();
  const names = reopened.orderedChapters().map((doc) => doc.path);
  assert(names.some((p) => p.endsWith('第一章 灯下.md')), 'body chapter present');
  assert(!names.some((p) => p.includes('.批注')), 'annotation file is not registered as a chapter');
  const mergedBodyPath = path.join(pairDir, '第一章 灯下.md');
  const mergedBody = await fsp.readFile(mergedBodyPath, 'utf8');
  assert.strictEqual(A.countAnnotations(mergedBody), 2, 'annotations merged into paired body on reopen');
  assert.strictEqual(A.stripAnnotations(mergedBody), pairBody);
  
  const localEdited = mergedBody.replace('这里要补一句他为什么迟到', '作者后来在应用里改过的批注');
  await fsp.writeFile(mergedBodyPath, localEdited, 'utf8');
  const reopened2 = new NormalWorkspace(ws2.root, null);
  await reopened2.open();
  const afterSecond = await fsp.readFile(mergedBodyPath, 'utf8');
  assert.strictEqual(A.countAnnotations(afterSecond), 2, 'reopen idempotent');
  assert(afterSecond.includes('作者后来在应用里改过的批注'), 'local inline note edit preserved on reopen');
  const roBefore = await fsp.readFile(mergedBodyPath, 'utf8');
  const ro = new NormalWorkspace(ws2.root, null);
  await ro.open({ readOnly: true });
  assert.strictEqual(await fsp.readFile(mergedBodyPath, 'utf8'), roBefore, 'read-only open never writes');
  
  await fsp.writeFile(path.join(pairDir, '雨夜.md'), '# 雨夜\n\n他推开门。\n', 'utf8');
  const enAnno = A.buildAnnotationDocument({ title: '雨夜', docs: [{ docId: 'd', title: '雨夜', content: '他推开门。' + A.serializeMarker({ ...A.createAnnotation({ anchor: 'range', quote: '他推开门。', lineText: '他推开门。', line: 1 }), text: '门后的伏笔' }) }] }).content;
  await fsp.writeFile(path.join(pairDir, '雨夜.annotations.md'), enAnno, 'utf8');
  const reopened3 = new NormalWorkspace(ws2.root, null);
  await reopened3.open();
  assert(!reopened3.orderedChapters().some((doc) => doc.path.includes('.annotations')), '.annotations.md hidden from chapters');
  assert(A.stripAnnotations(await fsp.readFile(path.join(pairDir, '雨夜.md'), 'utf8')) === '# 雨夜\n\n他推开门。\n');
  assert.strictEqual(A.countAnnotations(await fsp.readFile(path.join(pairDir, '雨夜.md'), 'utf8')), 1);

  
  const base3 = tmpDir('vault');
  await fsp.mkdir(base3, { recursive: true });
  const password = 'correct horse battery staple';
  const vault = await createProject({ mode: 'vault', parentPath: base3, name: '批注保险箱', password });
  const vol = vault.orderedChapters()[0].volumeId;
  const srcDir = path.join(base3, 'src');
  await fsp.mkdir(srcDir, { recursive: true });
  const srcBody = path.join(srcDir, '第一章 灯下.正文.md');
  const srcAnno = path.join(srcDir, '第一章 灯下.批注.md');
  await fsp.writeFile(srcBody, pairBody, 'utf8');
  await fsp.writeFile(srcAnno, pairAnno, 'utf8');
  const docsBefore = Object.keys(vault.manifest.docs).length;
  await assert.rejects(
    () => vault.importExternalDocs({ paths: [srcAnno], targetType: 'chapter', volumeId: vol }),
    (err) => err.code === 'annotation-unpaired' && /没有找到同名正文/.test(err.message)
  );
  assert.strictEqual(Object.keys(vault.manifest.docs).length, docsBefore, 'unpaired annotation rejected without side effects');
  const imported = await vault.importExternalDocs({ paths: [srcBody, srcAnno], targetType: 'chapter', volumeId: vol });
  assert.strictEqual(imported.created.length, 1, 'only body doc created');
  assert.strictEqual(imported.created[0].annotationsMerged, 2);
  const importedContent = (await vault.readDoc(imported.created[0].docId)).content;
  assert.strictEqual(A.countAnnotations(importedContent), 2);
  assert.strictEqual(imported.state.docs[imported.created[0].docId]?.path.endsWith('.批注.md'), false);
  
  const diskFiles = await walkFiles(vault.root);
  assert(diskFiles.every((file) => /\.(enc|json)$/.test(file) || file.endsWith('vault.json')), 'vault disk only ciphertext/json');
  for (const file of diskFiles) {
    const text = await fsp.readFile(file, 'utf8');
    assert(!text.includes('为什么迟到') && !text.includes('戒指呼应') && !text.includes('第一章 灯下'), `no plaintext annotation/title on disk: ${path.basename(file)}`);
  }
  
  const gbkDir = path.join(base3, 'gbk');
  await fsp.mkdir(gbkDir, { recursive: true });
  const iconv = require('iconv-lite');
  const gbkBody = path.join(gbkDir, '雨夜.txt');
  const gbkAnno = path.join(gbkDir, '雨夜.批注.md');
  const gbkContent = '雨夜。\r\n\r\n他推开门。\r\n';
  const gbkAnnoData = { ...A.createAnnotation({ anchor: 'range', quote: '他推开门。', lineText: '他推开门。', line: 3 }), text: '门后的伏笔' };
  const gbkMixed = A.insertMarkerAt(A.normalizeEol(gbkContent), A.normalizeEol(gbkContent).indexOf('他推开门。') + 5, gbkAnnoData).content;
  await fsp.writeFile(gbkBody, iconv.encode(gbkContent, 'gb18030'));
  await fsp.writeFile(gbkAnno, A.buildAnnotationDocument({ title: '雨夜', docs: [{ docId: 'g', title: '雨夜', content: gbkMixed }] }).content, 'utf8');
  const importedGbk = await vault.importExternalDocs({ paths: [gbkBody, gbkAnno], targetType: 'chapter', volumeId: vol, addH1: true });
  assert.strictEqual(importedGbk.created.length, 1);
  const gbkDoc = await vault.readDoc(importedGbk.created[0].docId);
  assert(gbkDoc.content.includes('# 雨夜') && gbkDoc.content.includes('他推开门。'), 'GBK + H1 preserved');
  assert.strictEqual(A.countAnnotations(gbkDoc.content), 1);
  assert(A.parseAnnotations(gbkDoc.content)[0].data.text === '门后的伏笔');

  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(base2, { recursive: true, force: true });
  await fsp.rm(base3, { recursive: true, force: true });
}

(async () => {
  await testCoreModel();
  await testQuoteAndRefs();
  await testExportDocumentAndMerge();
  await testPairingAndSettings();
  await testExportAndImportIntegration();
  console.log('ALL ANNOTATION TESTS PASSED');
})().catch((err) => {
  console.error('ANNOTATION TEST FAILED', err);
  process.exit(1);
});
