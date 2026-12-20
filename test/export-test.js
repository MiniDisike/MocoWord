'use strict';

const fs = require('fs');
const { buildHtml, buildDocx, renderMarkdown, buildTxt } = require('../main/export');
const { readZip } = require('../main/ebook');

(async () => {
  const richLine =
    '<span style="color:#C8402F;position:fixed">彩色</span>和<span style="display:block;text-align:center">居中</span>段落。';
  const docs = [
    { title: '第一章', content: `# 第一章\n\n“你好。”他说。\n\n**重点**和*斜体*。\n\n${richLine}` },
    { title: '第二章', content: '# 第二章\n\n第二段。' },
  ];
  const html = await buildHtml('测试书', '作者', docs);
  if (!html.includes('第一章') || !html.includes('<h1')) throw new Error('html content');
  if (!html.includes('color:#c8402f')) throw new Error('html 保留规范化后的 span 颜色');
  if (html.includes('position')) throw new Error('html 不应保留恶意样式');
  const docx = await buildDocx('测试书', '作者', docs);
  if (docx.length < 1000 || docx.slice(0, 2).toString() !== 'PK') throw new Error('docx invalid');
  fs.mkdirSync('test/out', { recursive: true });
  fs.writeFileSync('test/out/test.docx', docx);
  fs.writeFileSync('test/out/test.html', html);
  
  const zip = readZip(docx);
  const documentXml = zip.entries
    .filter((entry) => entry.name === 'word/document.xml')
    .map((entry) => entry.data.toString('utf8'))
    .join('');
  if (/<span\b/i.test(documentXml)) throw new Error('docx 不应写入 span 标签原文');
  if (!documentXml.includes('彩色')) throw new Error('docx 应保留 span 内文字');
  const txt = buildTxt('测试书', docs);
  if (/<span\b|<\/span>/i.test(txt)) throw new Error('txt 不应出现 span 标签');
  if (!txt.includes('彩色和居中段落。')) throw new Error('txt 应保留 span 内文字');
  const preview = await renderMarkdown('# 标题\n\n“引号”\n\n<span style="color:#C8402F">预览彩色</span>');
  if (!preview.includes('标题')) throw new Error('markdown render');
  if (!preview.includes('color:#c8402f')) throw new Error('预览保留 span 颜色');
  console.log('EXPORT TEST PASSED', { html: html.length, docx: docx.length });
})().catch((err) => {
  console.error('EXPORT TEST FAILED', err);
  process.exit(1);
});
