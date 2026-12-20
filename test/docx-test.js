'use strict';

const assert = require('assert');
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');
const { extractMarkdown, documentXmlToMarkdown } = require('../main/docx');

async function main() {
  const document = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: '第一章 灯下', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [new TextRun('雾港还没有醒。'), new TextRun({ text: '沈砚', bold: true })],
          }),
          new Paragraph({ text: '' }),
          new Paragraph({ text: '两个人的对话：' }),
        ],
      },
    ],
  });
  const buffer = await Packer.toBuffer(document);
  const markdown = extractMarkdown(buffer);
  assert.ok(markdown.includes('# 第一章 灯下'), '一级标题应转为 #');
  assert.ok(markdown.includes('雾港还没有醒。沈砚'), '同一段落的多个 run 应拼接');
  assert.ok(markdown.includes('两个人的对话：'), '普通段落');

  const xml =
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>小节</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>正文</w:t></w:r></w:p>';
  const converted = documentXmlToMarkdown(xml);
  assert.ok(converted.startsWith('## 小节'), 'Heading2 应转为 ##');
  assert.ok(converted.includes('正文'), '正文保留');

  assert.throws(() => extractMarkdown(Buffer.from('not a zip')), /docx|zip/);
  console.log('docx import OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
