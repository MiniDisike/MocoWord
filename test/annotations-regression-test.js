'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const A = require('../shared/annotations');
const { createProject, NormalWorkspace } = require('../main/workspace');
const { runExport, buildMarkdown, buildTxt } = require('../main/export');
const importer = require('../main/importer');

function tmpDir(name) {
  return path.join(os.tmpdir(), `moke-anno-reg-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

async function walkFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(full)));
    else out.push(full);
  }
  return out;
}

function makeData(spec) {
  return A.normalizeData({ id: A.newId('ann'), createdAt: A.nowIso(), ...spec });
}

function addAnnotation(raw, at, spec) {
  const data = makeData(spec);
  return { data, ...A.insertMarkerAt(raw, at, data) };
}

function cleanIndexAtMarker(text, entry) {
  return A.stripAnnotations(text.slice(0, entry.markerFrom)).length;
}

async function testAnchorAccuracyAndMetadata() {
  console.log('--- anchor accuracy / metadata ---');

  
  const docA = '# 第一章\n\n开头一句。\n';
  const docB = [
    '# 第二章',
    '',
    '前文。',
    '',
    '雾里的灯亮了。',
    '',
    '中间。',
    '',
    '雾里的灯亮了。',
    '',
    '过渡。',
    '',
    '雾里的灯亮了。',
    '',
  ].join('\n');
  const quote = '雾里的灯亮了。';
  const occB = [];
  for (let from = 0; ; ) {
    const i = docB.indexOf(quote, from);
    if (i < 0) break;
    occB.push(i);
    from = i + 1;
  }
  const mixedB = addAnnotation(docB, occB[2] + quote.length, {
    anchor: 'range',
    quote,
    lineText: quote,
    line: 13,
    text: '第三处',
  }).content;
  const annoDoc = A.buildAnnotationDocument({
    title: '书',
    docs: [
      { docId: 'a', title: '第一章', path: '正文/第一卷/第一章.md', content: docA },
      { docId: 'b', title: '第二章', path: '正文/第一卷/第二章.md', content: mixedB },
    ],
  });
  const parsedDoc = A.parseAnnotationDocument(annoDoc.content);
  const bookBody = `# 书\n\n---\n\n${docA}\n---\n\n${docB}`;
  const mergedBook = A.mergeAnnotationsIntoBody(bookBody, parsedDoc, { docs: [] });
  assert.strictEqual(mergedBook.added, 1);
  assert.strictEqual(mergedBook.unresolved, 0);
  const outEntry = A.parseAnnotations(mergedBook.content)[0];
  const expectedClean = bookBody.indexOf('# 第二章') + occB[2] + quote.length;
  assert.strictEqual(cleanIndexAtMarker(mergedBook.content, outEntry), expectedClean, 'later chapter duplicate sentence anchors to 3rd occurrence');

  
  const line = '甲说：“好。”乙说：“好。”丙说：“好。”';
  const positions = [];
  for (let from = 0; ; ) {
    const i = line.indexOf('好。', from);
    if (i < 0) break;
    positions.push(i);
    from = i + 1;
  }
  let mixedLine = line;
  for (let k = positions.length - 1; k >= 0; k -= 1) {
    mixedLine = addAnnotation(mixedLine, positions[k] + 2, {
      anchor: 'range',
      quote: '好。',
      lineText: line,
      line: 1,
      text: `第${k + 1}个`,
    }).content;
  }
  const sameLineAnno = A.buildAnnotationDocument({
    title: 't',
    docs: [{ docId: 'd', title: '文档', content: mixedLine + '\n' }],
  });
  const sameLineMerged = A.mergeAnnotationsIntoBody(line + '\n', sameLineAnno.content, { docs: [] });
  assert.strictEqual(sameLineMerged.added, 3);
  assert.strictEqual(sameLineMerged.unresolved, 0);
  const sameEntries = A.parseAnnotations(sameLineMerged.content);
  assert.strictEqual(sameEntries.length, 3);
  for (const entry of sameEntries) {
    const k = Number(entry.data.text.slice(1, 2)) - 1;
    assert.strictEqual(cleanIndexAtMarker(sameLineMerged.content, entry), positions[k] + 2, `same-line duplicate ${k + 1} keeps its column`);
  }

  
  const lines600 = Array.from({ length: 600 }, () => '重复句。');
  const body600 = `${lines600.join('\n')}\n`;
  const data552 = makeData({ anchor: 'range', quote: '重复句。', lineText: '重复句。', line: 552, text: '第552行' });
  const mixed600 = A.insertMarkerAt(body600, 551 * 5 + 4, data552).content;
  const anno600 = A.buildAnnotationDocument({ title: 't', docs: [{ docId: 'd', title: '文档', content: mixed600 }] });
  const merged600 = A.mergeAnnotationsIntoBody(body600, anno600.content, { docs: [] });
  assert.strictEqual(merged600.unresolved, 0);
  assert.strictEqual(A.parseAnnotations(merged600.content)[0].line, 552, '>500 duplicate occurrences not truncated');

  
  const chapterOne = '# 第一章\n\n他**终于**到了渡口。\n';
  const chapterTwo = '# 第二章\n\n他终于到了渡口。\n';
  const mixedTwo = addAnnotation(chapterTwo, chapterTwo.indexOf('他终于到了渡口。') + 7, {
    anchor: 'range',
    quote: '他终于到了渡口。',
    lineText: '他终于到了渡口。',
    line: 3,
    text: '第二章句',
  }).content;
  const crossAnno = A.buildAnnotationDocument({
    title: '书',
    docs: [
      { docId: 'd1', title: '第一章', path: '正文/第一章.md', content: chapterOne },
      { docId: 'd2', title: '第二章', path: '正文/第二章.md', content: mixedTwo },
    ],
  });
  const editedBook = '# 第一章\n\n他**终于**到了渡口。\n\n---\n\n# 第二章\n\n他慢慢到了渡口。\n';
  const crossMerged = A.mergeAnnotationsIntoBody(editedBook, crossAnno.content, { docs: [] });
  assert.strictEqual(crossMerged.unresolved, 1, 'missing quote in chapter window is unresolved');
  const crossEntry = A.parseAnnotations(crossMerged.content)[0];
  assert.strictEqual(crossEntry.data.unresolved, true);
  assert(crossEntry.markerFrom > crossMerged.content.indexOf('# 第二章'), 'unresolved entry appended at end, not injected into chapter 1');

  
  const caretBody = '# 旧章\n\n第一行保留，但第五行和第七行都被彻底改写。\n\n全新的第二行。\n';
  const caretRaw = '# 旧章\n\n一\n\n二\n\n三\n\n四\n\n原来的第五行非常重要，不能丢。\n';
  const caretData = makeData({ anchor: 'caret', lineText: '原来的第五行非常重要，不能丢。', line: 11, column: 4, text: '字间' });
  const caretMixed = A.insertMarkerAt(caretRaw, caretRaw.indexOf('原来的第五行') + 4, caretData).content;
  const caretAnno = A.buildAnnotationDocument({ title: 't', docs: [{ docId: 'd', title: '旧章', content: caretMixed }] });
  const caretMerged = A.mergeAnnotationsIntoBody(caretBody, caretAnno.content, { docs: [] });
  assert.strictEqual(caretMerged.unresolved, 1, 'caret with vanished lineText is unresolved');
  const caretOut = A.parseAnnotations(caretMerged.content)[0];
  assert.strictEqual(caretOut.data.unresolved, true);
  assert(caretOut.markerFrom >= caretBody.length, 'caret unresolved appended at end');

  
  const bookA = '# 第一章\n\n甲句。\n';
  const bookB = '# 第二章\n\n乙句。\n\n乙句。\n';
  const mixedBookB = addAnnotation(bookB, bookB.lastIndexOf('乙句。') + 3, {
    anchor: 'range',
    quote: '乙句。',
    lineText: '乙句。',
    line: 5,
    text: '第二句',
  }).content;
  const mixedBookA = addAnnotation(bookA, bookA.indexOf('甲句。') + 3, {
    anchor: 'range',
    quote: '甲句。',
    lineText: '甲句。',
    line: 3,
    text: '甲注',
  }).content;
  const fullBook = `# 书名\n\n---\n\n${mixedBookA}\n---\n\n${mixedBookB}`;
  const wholeAnno = A.buildAnnotationDocument({
    title: '书名',
    docs: [{ docId: 'one', title: '书名', path: '正文/书.md', content: fullBook }],
  });
  const wholeParsed = A.parseAnnotationDocument(wholeAnno.content);
  assert(wholeParsed.entries.some((e) => e.doc.title === '第二章'), 'entry doc title maps to nearest chapter heading');
  const cleanWhole = A.stripAnnotations(fullBook);
  const wholeMerged = A.mergeAnnotationsIntoBody(cleanWhole, wholeAnno.content, { docs: [] });
  assert.strictEqual(wholeMerged.added, 2);
  assert.strictEqual(wholeMerged.unresolved, 0);
  const wholeEntries = A.parseAnnotations(wholeMerged.content);
  const secondEntry = wholeEntries.find((e) => e.data.text === '第二句');
  const expectedSecond = cleanWhole.indexOf('乙句。', cleanWhole.indexOf('乙句。') + 1) + 3;
  assert.strictEqual(cleanIndexAtMarker(wholeMerged.content, secondEntry), expectedSecond, 'whole-book single-doc remerge keeps duplicate line');

  
  const plainBody = '# 第一章\n\n新正文。\n';
  const orphanAnno = A.buildAnnotationDocument({
    title: 't',
    docs: [
      {
        docId: 'gone',
        title: '不存在',
        path: 'x.md',
        content: `完全不存在的一句话${A.serializeMarker(makeData({ anchor: 'line', quote: '完全不存在的一句话', lineText: '完全不存在的一句话', line: 9, text: '孤儿' }))}\n`,
      },
    ],
  }).content;
  const om1 = A.mergeAnnotationsIntoBody(plainBody, orphanAnno, { docs: [] });
  const om2 = A.mergeAnnotationsIntoBody(om1.content, orphanAnno, { docs: [] });
  assert.strictEqual(om1.unresolved, 1);
  assert.strictEqual(om2.changed, false, 'unresolved merge is idempotent');
  assert.strictEqual(om2.unchanged, 1);
  assert.strictEqual(A.parseAnnotations(om2.content)[0].data.unresolved, true, 'unresolved flag not dropped on re-merge');

  const dupE1 = makeData({ id: 'ann_dup_fixed', anchor: 'range', quote: '新正文。', lineText: '新正文。', line: 3, text: '一' });
  const dupE2 = makeData({ id: 'ann_dup_fixed', anchor: 'range', quote: '新正文。', lineText: '新正文。', line: 3, text: '二' });
  const dupFile = [
    '<!-- ink:annotations {"v":2,"kind":"moke-annotations"} -->',
    `<!-- ink:annotation ${JSON.stringify({ v: 2, doc: { title: '第一章' }, meta: { id: dupE1.id, anchor: 'range', quote: dupE1.quote, lineText: dupE1.lineText, line: 3 }, note: { text: '一' } })} -->`,
    `<!-- ink:annotation ${JSON.stringify({ v: 2, doc: { title: '第一章' }, meta: { id: dupE2.id, anchor: 'range', quote: dupE2.quote, lineText: dupE2.lineText, line: 3 }, note: { text: '二' } })} -->`,
  ].join('\n');
  const dupParsed = A.parseAnnotationDocument(dupFile);
  assert.strictEqual(dupParsed.count, 1);
  assert.strictEqual(dupParsed.corrupt, 1);
  assert.deepStrictEqual(dupParsed.duplicateIds, ['ann_dup_fixed']);
  assert.strictEqual(dupParsed.damaged, true);
  const dupMerged = A.mergeAnnotationsIntoBody(plainBody, {
    entries: [
      { data: dupE1, meta: { id: dupE1.id, anchor: 'range', line: 3 }, doc: { title: '第一章' } },
      { data: dupE2, meta: { id: dupE2.id, anchor: 'range', line: 3 }, doc: { title: '第一章' } },
    ],
  }, { docs: [] });
  assert.strictEqual(dupMerged.added, 2);
  assert.strictEqual(dupMerged.renamed, 1, 'duplicate input id auto-renamed instead of silently dropped');
  assert.deepStrictEqual(A.parseAnnotations(dupMerged.content).map((e) => e.data.text).sort(), ['一', '二']);

  
  const overLines = ['<!-- ink:annotations {"v":2,"kind":"moke-annotations","count":4} -->'];
  for (let i = 0; i < 4; i += 1) {
    overLines.push(`<!-- ink:annotation {"v":2,"doc":{"title":"第一章"},"meta":{"id":"b${i}","anchor":"line","line":1,"quote":"x"},"note":{"text":"x"}} -->`);
  }
  const overText = overLines.join('\n');
  const overParsed = A.parseAnnotationDocument(overText, { maxEntries: 3 });
  assert.strictEqual(overParsed.overLimit, true);
  assert.strictEqual(overParsed.damaged, true);
  assert.strictEqual(overParsed.count, 3);
  assert(A.MAX_ANNOTATION_ENTRIES >= 100000, 'annotation entry cap should be a very high safety guard only');
  const overPlan = A.planImportPairs([
    { key: 'b', name: '第一章.md', stem: '第一章', text: '# 第一章\n\n正文\n' },
    { key: 'a', name: '第一章.批注.md', stem: '第一章.批注', text: overText },
  ], { maxEntries: 3 });
  assert.strictEqual(overPlan.pairs.length, 0);
  assert(overPlan.unmatched[0].reason.includes('上限'));

  
  const tail = '短行开头，caret在此。';
  const longLineBody = `# 章\n\n${'雨'.repeat(40000)}\n${tail}\n`;
  const caretLong = makeData({ anchor: 'caret', lineText: tail, line: 4, column: 3, text: '字间' });
  const mixedLong = A.insertMarkerAt(longLineBody, longLineBody.indexOf(tail) + 3, caretLong).content;
  const tCaret = Date.now();
  A.buildAnnotationDocument({ title: '书', docs: [{ docId: 'd', title: '章', content: mixedLong }] });
  const caretMs = Date.now() - tCaret;
  assert(caretMs < 500, `caret export on long line too slow: ${caretMs}ms`);

  const perfLines = Array.from({ length: 5000 }, () => '这是一个用于测试的正文句子，内容比较普通。');
  const perfBody = `${perfLines.join('\n')}\n`;
  let perfRaw = perfBody;
  const offsets = [];
  for (let i = 0; i < 500; i += 1) {
    const lineIdx = i * 10 + 3;
    let pos = 0;
    for (let k = 0; k < lineIdx; k += 1) pos += perfLines[k].length + 1;
    offsets.push(pos + 8);
  }
  for (let i = offsets.length - 1; i >= 0; i -= 1) {
    const lineIdx = i * 10 + 3;
    const data = makeData({
      anchor: 'range',
      quote: perfLines[lineIdx].slice(0, 8),
      lineText: perfLines[lineIdx],
      line: lineIdx + 1,
      text: `批注${i} ${'灵感'.repeat(16)}`,
    });
    perfRaw = A.insertMarkerAt(perfRaw, offsets[i], data).content;
  }
  const perfAnno = A.buildAnnotationDocument({ title: 't', docs: [{ docId: 'd', title: '文档', content: perfRaw }] });
  const perfParsed = A.parseAnnotationDocument(perfAnno.content);
  const tMerge = Date.now();
  const perfMerged = A.mergeAnnotationsIntoBody(A.stripAnnotations(perfRaw), perfParsed, { docs: [] });
  const mergeMs = Date.now() - tMerge;
  assert.strictEqual(perfMerged.added, 500);
  assert.strictEqual(perfMerged.unresolved, 0);
  assert(mergeMs < 5000, `500 annotations merge too slow: ${mergeMs}ms`);
  console.log(`  perf: caretExport=${caretMs}ms merge500=${mergeMs}ms`);
}

async function testAnnotationFileIntegrityAndClassification() {
  console.log('--- annotation file integrity / classification ---');
  const bodyWithCode = '# 第一章\n\n说明写法：`<!-- ink:anno {"v":2,"id":"ann_doc","anchor":"caret","text":"示例"} -->` 完。\n\n    <!-- ink:anno {"v":2,"id":"ann_indent","anchor":"caret","text":"缩进示例"} -->\n';
  assert.strictEqual(A.countAnnotations(bodyWithCode), 0, 'inline code and indented code markers ignored');
  assert.strictEqual(A.stripAnnotations(bodyWithCode), bodyWithCode, 'code examples are not stripped');
  const fenceNote = 'x<!-- ink:anno {"v":2,"id":"outside","anchor":"caret","text":"围栏 ``` 外"} -->y\n```\ncode\n```\n';
  assert.strictEqual(A.countAnnotations(fenceNote), 1, 'backticks inside marker text do not mask following markers');
  const twoBacktickNotes = '甲<!-- ink:anno {"v":2,"id":"a1","anchor":"caret","text":"`甲`"} -->乙<!-- ink:anno {"v":2,"id":"a2","anchor":"caret","text":"`乙`"} -->丙\n';
  assert.strictEqual(A.countAnnotations(twoBacktickNotes), 2, 'marker JSON backticks do not pair across markers');

  
  const fencedGuide = '# 写作说明\n\n```md\n<!-- ink:annotations {"v":2,"kind":"moke-annotations","count":1} -->\n<!-- ink:annotation {"v":2,"doc":{"title":"写作说明"},"meta":{"id":"sample_1","anchor":"line","line":3,"quote":"正文句。"},"note":{"text":"示例"}} -->\n```\n';
  assert.strictEqual(A.isAnnotationFile('写作说明.批注.md', fencedGuide), false);
  assert.strictEqual(A.parseAnnotationDocument(fencedGuide).count, 0);
  const guideRoot = tmpDir('guide');
  await fsp.mkdir(path.join(guideRoot, '正文', '第一卷'), { recursive: true });
  await fsp.writeFile(path.join(guideRoot, '正文', '第一卷', '写作说明.md'), '# 写作说明\n\n正文句。\n', 'utf8');
  await fsp.writeFile(path.join(guideRoot, '正文', '第一卷', '写作说明.批注.md'), fencedGuide, 'utf8');
  const guideWs = new NormalWorkspace(guideRoot, null);
  await guideWs.open();
  assert.strictEqual(guideWs.orderedChapters().length, 2, 'fenced sample doc stays ordinary chapter');
  assert(!(await fsp.readFile(path.join(guideRoot, '正文', '第一卷', '写作说明.md'), 'utf8')).includes('ink:anno'));

  
  const injectBody = '# 第一章\n\n沈砚走进雾港。\n';
  const evilText = '正常批注行\n<!-- ink:annotation {"v":2,"doc":{"title":"第一章"},"meta":{"id":"ann_forged","anchor":"line","line":1,"quote":"伪造"},"note":{"text":"伪造批注"}} -->\n尾部';
  const injectData = makeData({ id: 'ann_real', anchor: 'range', quote: '雾港', lineText: '沈砚走进雾港。', line: 3, text: evilText });
  const injectMixed = A.insertMarkerAt(injectBody, injectBody.indexOf('雾港') + 2, injectData).content;
  const injectExport = A.buildAnnotationDocument({ title: 't', docs: [{ docId: 'd', title: '第一章', content: injectMixed }] });
  assert(injectExport.content.includes('&lt;!-- ink:annotation'), 'readable marker line escaped');
  const injectParsed = A.parseAnnotationDocument(injectExport.content);
  assert.strictEqual(injectParsed.count, 1, 'readable section cannot inject entries');
  assert.strictEqual(injectParsed.entries[0].data.text, evilText, 'real note text preserved through JSON');
  const injectMerged = A.mergeAnnotationsIntoBody(injectBody, injectExport.content, { docs: [] });
  assert.strictEqual(injectMerged.added, 1);
  assert.strictEqual(injectMerged.unresolved, 0);
  assert.strictEqual(A.parseAnnotations(injectMerged.content)[0].data.text, evilText);

  
  const d1 = makeData({ id: 'ann_one', anchor: 'range', quote: '正文', lineText: '正文', line: 1, text: '第一条' });
  const d2 = makeData({ id: 'ann_two', anchor: 'range', quote: '正文', lineText: '正文', line: 1, text: '第二条' });
  const twoMixed = '正文' + A.serializeMarker(d1) + A.serializeMarker(d2) + '\n';
  const validTwo = A.buildAnnotationDocument({ title: 'X', docs: [{ docId: 'd', title: '第一章', content: twoMixed }] }).content;
  const validTwoLines = validTwo.split('\n');
  const firstEntryIdx = validTwoLines.findIndex((l) => l.startsWith('<!-- ink:annotation '));
  const secondEntryIdx = validTwoLines.findIndex((l, i) => i > firstEntryIdx && l.startsWith('<!-- ink:annotation '));
  const truncated = `${validTwoLines.slice(0, secondEntryIdx + 1).join('\n').slice(0, validTwoLines.slice(0, secondEntryIdx + 1).join('\n').lastIndexOf('"note"'))}\n`;
  const parsedTrunc = A.parseAnnotationDocument(truncated);
  assert.strictEqual(parsedTrunc.count, 1);
  assert(parsedTrunc.corrupt >= 1, 'truncated entry counted');
  assert.strictEqual(parsedTrunc.headerMismatch, true, 'header count mismatch detected');
  assert.strictEqual(parsedTrunc.damaged, true);
  const truncPlan = A.planImportPairs([
    { key: 'b', name: '第一章.md', stem: '第一章', text: '# 第一章\n\n正文\n' },
    { key: 'a', name: '第一章.批注.md', stem: '第一章.批注', text: truncated },
  ]);
  assert.strictEqual(truncPlan.pairs.length, 0);
  assert(truncPlan.unmatched[0].reason.includes('损坏或不完整'));

  assert.strictEqual(A.isAnnotationFile('空.批注.md', ''), true);
  assert.strictEqual(A.isAnnotationFile('空.md', ''), false);
  assert.strictEqual(A.isAnnotationFile('随笔.批注.md', '# 随笔\n\n只是标题带批注两个字。\n'), false);
  const emptyPlan = A.planImportPairs([
    { key: 'b', name: '空.md', stem: '空', text: '# 空\n\n正文\n' },
    { key: 'a', name: '空.批注.md', stem: '空.批注', text: '' },
  ]);
  assert.strictEqual(emptyPlan.pairs.length, 0);
  assert.strictEqual(emptyPlan.unmatched.length, 1);
  assert(emptyPlan.unmatched[0].reason.includes('为空'));

  
  const base = tmpDir('preview');
  await fsp.mkdir(base, { recursive: true });
  const validPath = path.join(base, '第一章.批注.md');
  const truncPath = path.join(base, '损坏.批注.md');
  const emptyPath = path.join(base, '空.批注.md');
  const normalHintPath = path.join(base, '随笔.批注.md');
  await fsp.writeFile(validPath, validTwo, 'utf8');
  await fsp.writeFile(truncPath, truncated, 'utf8');
  await fsp.writeFile(emptyPath, '', 'utf8');
  await fsp.writeFile(normalHintPath, '# 随笔\n\n只是说明。\n', 'utf8');
  const prevValid = await importer.previewImportFile(validPath);
  assert.strictEqual(prevValid.annotationFile, true);
  assert.strictEqual(prevValid.annotationCount, 2);
  assert.strictEqual(prevValid.annotationDamaged, false);
  const prevTrunc = await importer.previewImportFile(truncPath);
  assert.strictEqual(prevTrunc.annotationFile, true);
  assert.strictEqual(prevTrunc.annotationDamaged, true);
  assert(prevTrunc.annotationError.includes('损坏'));
  const prevEmpty = await importer.previewImportFile(emptyPath);
  assert.strictEqual(prevEmpty.annotationFile, true);
  assert.strictEqual(prevEmpty.annotationDamaged, true);
  const prevNormal = await importer.previewImportFile(normalHintPath);
  assert.strictEqual(prevNormal.annotationFile, false);

  
  assert.strictEqual(A.annotationCompanionName('A.B.批注.md', 'zh'), 'A.B.批注.批注.md');
  assert.strictEqual(A.annotationCompanionName('X.annotations.md', 'en'), 'X.annotations.annotations.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.正文.md', 'zh'), '长夜行.批注.md');
  assert.strictEqual(A.annotationCompanionName('长夜行.md', 'en'), '长夜行.annotations.md');
  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(guideRoot, { recursive: true, force: true });
}

async function testSidecarLifecycle() {
  console.log('--- sidecar lifecycle / reconcile ---');
  const root = tmpDir('sidecar');
  const dir = path.join(root, '正文', '第一卷');
  await fsp.mkdir(dir, { recursive: true });
  const bodyClean = '# 试读\n\n第一句。\n\n第二句。\n';
  let mixed = bodyClean;
  const firstData = makeData({ id: 'ann_keep', anchor: 'range', quote: '第一句。', lineText: '第一句。', line: 3, text: '保留批注' });
  const secondData = makeData({ id: 'ann_del', anchor: 'range', quote: '第二句。', lineText: '第二句。', line: 5, text: '稍后删除' });
  mixed = A.insertMarkerAt(mixed, mixed.indexOf('第一句。') + 4, firstData).content;
  mixed = A.insertMarkerAt(mixed, mixed.indexOf('第二句。', mixed.indexOf('第一句。') + 10) + 4, secondData).content;
  const annoText = A.buildAnnotationDocument({
    title: '试读',
    docs: [{ docId: 'doc_old', title: '试读', path: '正文/第一卷/试读.md', content: mixed }],
  }).content;
  const bodyPath = path.join(dir, '试读.md');
  const annoPath = path.join(dir, '试读.批注.md');
  await fsp.writeFile(bodyPath, bodyClean, 'utf8');
  await fsp.writeFile(annoPath, annoText, 'utf8');

  const ws1 = new NormalWorkspace(root, null);
  await ws1.open();
  assert.strictEqual(ws1.orderedChapters().length, 1, 'paired sidecar hidden');
  const after1 = await fsp.readFile(bodyPath, 'utf8');
  assert.strictEqual(A.countAnnotations(after1), 2, 'merged 2 annotations');
  assert.strictEqual(A.stripAnnotations(after1), bodyClean);
  assert(ws1.manifest.annotationMerges && ws1.manifest.annotationMerges['正文/第一卷/试读.批注.md'], 'consumed state recorded');

  
  const removal = A.removeMarkerChange(after1, 'ann_del');
  assert(removal);
  const deletedContent = after1.slice(0, removal.from) + after1.slice(removal.to);
  const docId = ws1.orderedChapters()[0].id;
  await ws1.writeDoc({ docId, content: deletedContent });
  const ws2 = new NormalWorkspace(root, null);
  await ws2.open();
  const after2 = await fsp.readFile(bodyPath, 'utf8');
  assert.strictEqual(A.countAnnotations(after2), 0, 'main document stays clean after save');
  assert.strictEqual(A.countAnnotations((await ws2.readDoc(docId)).content), 1, 'deleted annotation does not resurrect');
  assert(!after2.includes('稍后删除'));
  assert.strictEqual(ws2.orderedChapters().length, 1);

  
  const thirdData = makeData({ id: 'ann_new', anchor: 'range', quote: '第二句。', lineText: '第二句。', line: 5, text: '外部新增' });
  let mixed3 = mixed;
  mixed3 = A.insertMarkerAt(mixed3, mixed3.indexOf('第二句。', mixed3.indexOf('第一句。') + 10) + 4, thirdData).content;
  const annoText2 = A.buildAnnotationDocument({
    title: '试读',
    docs: [{ docId: 'doc_old', title: '试读', path: '正文/第一卷/试读.md', content: mixed3 }],
  }).content;
  await fsp.writeFile(annoPath, annoText2, 'utf8');
  const ws3 = new NormalWorkspace(root, null);
  await ws3.open();
  const after3 = await fsp.readFile(bodyPath, 'utf8');
  const ids3 = A.parseAnnotations((await ws3.readDoc(ws3.orderedChapters()[0].id)).content).map((e) => e.id).sort();
  assert.deepStrictEqual(ids3, ['ann_keep', 'ann_new'], 'changed sidecar merges only unseen ids');
  assert(!after3.includes('稍后删除'));

  
  const ch = ws3.orderedChapters()[0];
  await ws3.deleteEntry({ docId: ch.id });
  assert(fs.existsSync(annoPath), 'sidecar remains on disk');
  const ws4 = new NormalWorkspace(root, null);
  await ws4.open();
  assert.strictEqual(ws4.orderedChapters().length, 0, 'orphan annotation file hidden from chapters');

  
  const roRoot = tmpDir('sidecar-ro');
  const roDir = path.join(roRoot, '正文', '第一卷');
  await fsp.mkdir(roDir, { recursive: true });
  const roBody = '# 海边\n\n潮水退了。\n';
  const roMixed = addAnnotation(roBody, roBody.indexOf('潮水退了。') + 5, {
    anchor: 'range', quote: '潮水退了。', lineText: '潮水退了。', line: 3, text: '只读测试',
  }).content;
  const roAnno = A.buildAnnotationDocument({ title: '海边', docs: [{ docId: 'r', title: '海边', path: '正文/第一卷/海边.md', content: roMixed }] }).content;
  await fsp.writeFile(path.join(roDir, '海边.md'), roBody, 'utf8');
  await fsp.writeFile(path.join(roDir, '海边.批注.md'), roAnno, 'utf8');
  const roWs = new NormalWorkspace(roRoot, null);
  await roWs.open({ readOnly: true });
  assert.strictEqual(roWs.orderedChapters().length, 1, 'read-only open hides sidecar');
  assert.strictEqual(await fsp.readFile(path.join(roDir, '海边.md'), 'utf8'), roBody, 'read-only open never writes body');
  
  const rwWs = new NormalWorkspace(roRoot, null);
  await rwWs.open();
  assert.strictEqual(rwWs.orderedChapters().length, 1);
  assert.strictEqual(A.countAnnotations(await fsp.readFile(path.join(roDir, '海边.md'), 'utf8')), 1);

  
  const mixRoot = tmpDir('sidecar-mix');
  const mixDir = path.join(mixRoot, '正文', '第一卷');
  await fsp.mkdir(mixDir, { recursive: true });
  await fsp.writeFile(path.join(mixDir, '空壳.md'), '# 空壳\n\n正文\n', 'utf8');
  await fsp.writeFile(path.join(mixDir, '空壳.批注.md'), '', 'utf8');
  await fsp.writeFile(path.join(mixDir, '损坏.md'), '# 损坏\n\n正文\n', 'utf8');
  await fsp.writeFile(path.join(mixDir, '损坏.批注.md'), '<!-- ink:annotations {"v":2,"kind":"moke-annotations","count":2} -->\n<!-- ink:annotation {"v":2,"doc":{"title":"损坏"},"meta":{"id":"a1","anchor":"line","line":3},"note":{"text":"x"}} -->\n<!-- ink:annotation {"v":2,"doc":\n', 'utf8');
  await fsp.writeFile(path.join(mixDir, '随笔.批注.md'), '# 随笔\n\n只是标题带批注字样。\n', 'utf8');
  const mixWs = new NormalWorkspace(mixRoot, null);
  await mixWs.open();
  const mixPaths = mixWs.orderedChapters().map((doc) => path.basename(doc.path)).sort();
  assert.deepStrictEqual(mixPaths, ['损坏.md', '空壳.md', '随笔.批注.md']);
  assert.strictEqual(await fsp.readFile(path.join(mixDir, '空壳.批注.md'), 'utf8'), '', 'empty sidecar not merged');
  assert.strictEqual(await fsp.readFile(path.join(mixDir, '损坏.md'), 'utf8'), '# 损坏\n\n正文\n', 'corrupt sidecar not merged into body');

  
  const fsRoot = tmpDir('sidecar-fsro');
  const fsDir = path.join(fsRoot, '正文', '第一卷');
  await fsp.mkdir(fsDir, { recursive: true });
  const fsBody = '# 只读文件\n\n不能改。\n';
  const fsMixed = addAnnotation(fsBody, fsBody.indexOf('不能改。') + 4, {
    anchor: 'range', quote: '不能改。', lineText: '不能改。', line: 3, text: '注意',
  }).content;
  const fsAnno = A.buildAnnotationDocument({ title: '只读文件', docs: [{ docId: 'f', title: '只读文件', path: '正文/第一卷/只读文件.md', content: fsMixed }] }).content;
  const fsBodyPath = path.join(fsDir, '只读文件.md');
  const fsAnnoPath = path.join(fsDir, '只读文件.批注.md');
  await fsp.writeFile(fsBodyPath, fsBody, 'utf8');
  await fsp.writeFile(fsAnnoPath, fsAnno, 'utf8');
  await fsp.chmod(fsBodyPath, 0o444);
  try {
    const stBefore = await fsp.stat(fsBodyPath);
    if ((stBefore.mode & 0o222) === 0) {
      const fsWs = new NormalWorkspace(fsRoot, null);
      await fsWs.open();
      assert.strictEqual(await fsp.readFile(fsBodyPath, 'utf8'), fsBody, 'read-only body file not overwritten');
      const names = fsWs.orderedChapters().map((doc) => path.basename(doc.path)).sort();
      assert(names.includes('只读文件.批注.md'), 'sidecar stays visible when body cannot be written');
    }
  } finally {
    await fsp.chmod(fsBodyPath, 0o666);
  }
  const fsWs2 = new NormalWorkspace(fsRoot, null);
  await fsWs2.open();
  assert.strictEqual(A.countAnnotations(await fsp.readFile(fsBodyPath, 'utf8')), 1, 'after chmod writable, sidecar merges');
  assert.strictEqual(fsWs2.orderedChapters().length, 1);

  await fsp.rm(root, { recursive: true, force: true });
  await fsp.rm(roRoot, { recursive: true, force: true });
  await fsp.rm(mixRoot, { recursive: true, force: true });
  await fsp.rm(fsRoot, { recursive: true, force: true });
}

async function testImportAndRefs() {
  console.log('--- import pairing / refs remap ---');
  const base = tmpDir('import');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '导入测试' });
  const vol = ws.orderedChapters()[0].volumeId;
  const srcDir = path.join(base, 'src');
  await fsp.mkdir(srcDir, { recursive: true });

  
  const ch1Body = '# 第一章 出发\n\n他乘船离开。\n';
  const ch2Body = '# 第二章 到岸\n\n他到了。\n';
  const oldDoc2Id = 'old_doc_2';
  const oldPath = '正文/第二卷 新岸/第二章 到岸.md';
  let ch1Mixed = ch1Body;
  const oldInk = A.buildInkLink({ docId: oldDoc2Id, title: '第二章 到岸', path: oldPath, quote: '他到了。' });
  ch1Mixed = addAnnotation(ch1Mixed, ch1Mixed.indexOf('他乘船离开。') + 6, {
    anchor: 'range',
    quote: '他乘船离开。',
    lineText: '他乘船离开。',
    line: 3,
    text: `引用 @[第二章 到岸 · “他到了。”](ink:ref/ref1) 和旧链接 ${oldInk}`,
    refs: [{ id: 'ref1', docId: oldDoc2Id, title: '第二章 到岸', path: oldPath, quote: '他到了。' }],
  }).content;
  const ch1Anno = A.buildAnnotationDocument({
    title: '第一章 出发',
    docs: [{ docId: 'old_doc_1', title: '第一章 出发', path: '正文/第二卷 新岸/第一章 出发.md', content: ch1Mixed }],
  }).content;
  const f1Body = path.join(srcDir, '第一章 出发.md');
  const f1Anno = path.join(srcDir, '第一章 出发.批注.md');
  const f2Body = path.join(srcDir, '第二章 到岸.md');
  await fsp.writeFile(f1Body, ch1Body, 'utf8');
  await fsp.writeFile(f1Anno, ch1Anno, 'utf8');
  await fsp.writeFile(f2Body, ch2Body, 'utf8');
  const imported = await ws.importExternalDocs({ paths: [f1Body, f1Anno, f2Body], targetType: 'chapter', volumeId: vol });
  assert.strictEqual(imported.created.length, 2, 'paired annotation file not imported as doc');
  const doc1 = imported.created.find((item) => item.sourceName === '第一章 出发.md');
  const doc2 = imported.created.find((item) => item.sourceName === '第二章 到岸.md');
  assert(doc1 && doc2);
  assert.strictEqual(doc1.annotationsRefsRemapped >= 1, true, 'second pass ref remap reported');
  const doc2Full = await ws.readDoc(doc2.docId);
  const doc1Full = await ws.readDoc(doc1.docId);
  const entry1 = A.parseAnnotations(doc1Full.content)[0];
  assert.strictEqual(entry1.data.refs[0].docId, doc2Full.doc.id, 'same-batch ref docId remapped to newly created doc');
  assert.strictEqual(entry1.data.refs[0].path, doc2Full.doc.path, 'same-batch ref path remapped');
  assert.strictEqual(entry1.data.refs[0].title, doc2Full.doc.title, 'same-batch ref title refreshed');
  assert(entry1.data.text.includes(`ink:doc/${doc2Full.doc.id}`), 'legacy ink:doc link remapped to new docId');

  
  const badBody = path.join(srcDir, '坏章.md');
  const badAnno = path.join(srcDir, '坏章.批注.md');
  await fsp.writeFile(badBody, '# 坏章\n\n正文。\n', 'utf8');
  const goodEntry = `<!-- ink:annotation {"v":2,"doc":{"title":"坏章"},"meta":{"id":"b1","anchor":"line","line":3,"quote":"正文。","lineText":"正文。"},"note":{"text":"一条"}} -->`;
  await fsp.writeFile(badAnno, `<!-- ink:annotations {"v":2,"kind":"moke-annotations","count":2} -->\n${goodEntry}\n<!-- ink:annotation {"v":2,"doc":{"title":"坏章"},"meta":{"id":"b2","anchor":"line","line":3,"quote":"正文。","lineText":"正文。"},"note":{"text":"被截断\n`, 'utf8');
  const prevBad = await importer.previewImportFile(badAnno);
  assert.strictEqual(prevBad.annotationFile, true);
  assert.strictEqual(prevBad.annotationDamaged, true);
  const docsCountBefore = Object.keys(ws.manifest.docs).length;
  await assert.rejects(
    () => ws.importExternalDocs({ paths: [badBody, badAnno], targetType: 'chapter', volumeId: vol }),
    (err) => err.code === 'annotation-invalid' && err.message.includes('损坏')
  );
  assert.strictEqual(Object.keys(ws.manifest.docs).length, docsCountBefore, 'corrupt annotation import leaves no docs');

  
  const emptyBody = path.join(srcDir, '空章.md');
  const emptyAnno = path.join(srcDir, '空章.批注.md');
  await fsp.writeFile(emptyBody, '# 空章\n\n正文。\n', 'utf8');
  await fsp.writeFile(emptyAnno, '', 'utf8');
  await assert.rejects(
    () => ws.importExternalDocs({ paths: [emptyBody, emptyAnno], targetType: 'chapter', volumeId: vol }),
    (err) => err.code === 'annotation-invalid' && err.message.includes('为空')
  );
  assert.strictEqual(Object.keys(ws.manifest.docs).length, docsCountBefore, 'empty annotation import leaves no docs');

  
  const conflictBodyText = '# 冲突章\n\n正文句。\n';
  const conflictBody = path.join(srcDir, '冲突章.md');
  const conflictZh = path.join(srcDir, '冲突章.批注.md');
  const conflictEn = path.join(srcDir, '冲突章.annotations.md');
  const makeConflictAnno = (text) => A.buildAnnotationDocument({
    title: '冲突章',
    docs: [{
      docId: 'c',
      title: '冲突章',
      content: addAnnotation(conflictBodyText, conflictBodyText.indexOf('正文句。') + 4, {
        id: 'ann_conflict', anchor: 'range', quote: '正文句。', lineText: '正文句。', line: 3, text,
      }).content,
    }],
  }).content;
  await fsp.writeFile(conflictBody, conflictBodyText, 'utf8');
  await fsp.writeFile(conflictZh, makeConflictAnno('来自中文文件'), 'utf8');
  await fsp.writeFile(conflictEn, makeConflictAnno('来自英文文件'), 'utf8');
  for (const order of [[conflictBody, conflictZh, conflictEn], [conflictBody, conflictEn, conflictZh]]) {
    await assert.rejects(
      () => ws.importExternalDocs({ paths: order, targetType: 'chapter', volumeId: vol }),
      (err) => err.code === 'annotation-conflict'
    );
  }
  assert.strictEqual(Object.keys(ws.manifest.docs).length, docsCountBefore, 'conflict import leaves no docs');

  
  const bigDir = path.join(base, 'big');
  await fsp.mkdir(bigDir, { recursive: true });
  const bigChunk = Buffer.alloc(11 * 1024 * 1024, 0x61); 
  const bigAnnoName = path.join(bigDir, '大.批注.md');
  const bigBodyName = path.join(bigDir, '大.md');
  await fsp.writeFile(bigAnnoName, bigChunk);
  await fsp.writeFile(bigBodyName, bigChunk);
  const infoBigAnno = await importer.inspectTextFile(bigAnnoName);
  assert.strictEqual(infoBigAnno.ok, true, 'annotation file >10MB allowed');
  const infoBigBody = await importer.inspectTextFile(bigBodyName);
  assert.strictEqual(infoBigBody.ok, true, 'normal body >10MB allowed by default');
  const infoCapped = await importer.inspectTextFile(bigBodyName, { maxFileBytes: 10 * 1024 * 1024 });
  assert.strictEqual(infoCapped.ok, false, 'explicit maxFileBytes still enforced');
  assert(infoCapped.error.includes('10MB'));

  await fsp.rm(base, { recursive: true, force: true });
}

async function testTitleAndExport() {
  console.log('--- title / rename / export ---');
  const base = tmpDir('title');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '标题测试' });
  const vol = ws.orderedChapters()[0].volumeId;
  const parent = `正文/${ws.manifest.volumes.find((v) => v.id === vol)?.title || '第一卷'}`;

  
  const headingBody = '# 真正的标题\n\n正文句。\n';
  const headingMixed = addAnnotation(headingBody, headingBody.indexOf('真正') + 2, {
    anchor: 'range', quote: '真正', lineText: '# 真正的标题', line: 1, text: '标题用词批注',
  }).content;
  const created = await ws.createDoc({ parent, name: '标题测试章.md', type: 'chapter', content: headingMixed });
  assert.strictEqual(created.doc.title, '真正的标题', 'title derived from stripped heading');
  assert(!created.doc.title.includes('ink:anno'));
  await ws.renameEntry({ docId: created.doc.id, newName: '新文件名.md' });
  const renamedDoc = ws.manifest.docs[created.doc.id];
  const renamedContent = (await ws.readDoc(created.doc.id)).content;
  assert.strictEqual(A.countAnnotations(renamedContent), 1, 'title-line annotation preserved on rename');
  assert.strictEqual(A.stripAnnotations(renamedContent), '# 新文件名\n\n正文句。\n');
  assert(A.parseAnnotations(renamedContent)[0].currentQuote.length > 0, 'title range annotation re-anchored');
  assert.strictEqual(renamedDoc.title, '新文件名');

  
  const lineHeadingBody = '# 第二标题\n\n另一段。\n';
  const lhEnd = lineHeadingBody.indexOf('\n');
  const lineHeadingMixed = addAnnotation(lineHeadingBody, lhEnd, {
    anchor: 'line', quote: '第二标题', lineText: '# 第二标题', line: 1, text: '标题整行批注',
  }).content;
  const created2 = await ws.createDoc({ parent, name: '第二标题.md', type: 'chapter', content: lineHeadingMixed });
  assert.strictEqual(created2.doc.title, '第二标题');
  await ws.renameEntry({ docId: created2.doc.id, newName: '改名后的标题.md' });
  const renamed2 = (await ws.readDoc(created2.doc.id)).content;
  assert.strictEqual(A.countAnnotations(renamed2), 1);
  assert.strictEqual(A.stripAnnotations(renamed2), '# 改名后的标题\n\n另一段。\n');

  
  const outDir = path.join(base, 'out');
  await fsp.mkdir(outDir, { recursive: true });
  const ch = ws.manifest.docs[created.doc.id];
  const chContent = (await ws.readDoc(created.doc.id)).content;
  const mdPath = path.join(outDir, '单章导出.md');
  const mdResult = await runExport({
    workspace: ws,
    payload: { scope: 'doc', docId: created.doc.id, format: 'md', title: ch.title, content: chContent, outputPath: mdPath },
    onProgress: () => {},
  });
  assert.strictEqual(mdResult.ok, true);
  const mdText = await fsp.readFile(mdPath, 'utf8');
  assert.strictEqual((mdText.match(/^# 新文件名\s*$/gm) || []).length, 1, 'single-doc markdown heading not duplicated');
  assert(!mdText.includes('ink:anno') && mdText.includes('正文句。'));
  const txtPath = path.join(outDir, '单章导出.txt');
  const txtResult = await runExport({
    workspace: ws,
    payload: { scope: 'doc', docId: created.doc.id, format: 'txt', title: ch.title, content: chContent, outputPath: txtPath },
    onProgress: () => {},
  });
  assert.strictEqual(txtResult.ok, true);
  const txtText = (await fsp.readFile(txtPath, 'utf8')).replace(/^\uFEFF/, '');
  assert.strictEqual(txtText.split(/\r?\n/).filter((line) => line.trim() === '新文件名').length, 1, 'single-doc txt title not duplicated');

  
  const wrappedBook = '# 书名\n\n---\n\n# 第一章\n\n正文一。\n\n---\n\n# 第二章\n\n正文二。\n';
  const mdWrapped = buildMarkdown('书名', [{ title: '书名', content: wrappedBook }]);
  assert.strictEqual((mdWrapped.match(/^# 书名\s*$/gm) || []).length, 1, 'book wrapper not stacked on markdown re-export');
  assert(mdWrapped.startsWith('# 书名\n\n'));
  const txtWrapped = buildTxt('书名', [{ title: '书名', content: wrappedBook }]);
  assert.strictEqual((txtWrapped.match(/^书名\s*$/gm) || []).length, 1, 'book wrapper not stacked on txt re-export');
  assert(txtWrapped.includes('正文二。'));

  
  const specialOut = path.join(outDir, 'A.B.批注.md');
  const special = await runExport({
    workspace: ws,
    payload: { scope: 'doc', docId: created.doc.id, format: 'md', title: ch.title, content: chContent, outputPath: specialOut },
    onProgress: () => {},
  });
  assert.strictEqual(special.ok, true);
  assert.notStrictEqual(special.annotationPath, specialOut, 'companion annotation path must differ from body path');
  assert(special.annotationPath.endsWith('A.B.批注.批注.md'));
  assert(fs.existsSync(specialOut) && fs.existsSync(special.annotationPath));
  assert.strictEqual(A.parseAnnotationDocument(await fsp.readFile(special.annotationPath, 'utf8')).count, 1);

  await fsp.rm(base, { recursive: true, force: true });
}

(async () => {
  await testAnchorAccuracyAndMetadata();
  await testAnnotationFileIntegrityAndClassification();
  await testSidecarLifecycle();
  await testImportAndRefs();
  await testTitleAndExport();
  console.log('ALL ANNOTATION REGRESSION TESTS PASSED');
})().catch((err) => {
  console.error('ANNOTATION REGRESSION TEST FAILED', err);
  process.exit(1);
});
