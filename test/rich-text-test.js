'use strict';


const assert = require('assert');
const rich = require('../shared/rich-text');

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  if (process.env.RICH_TEXT_VERBOSE) console.log(`ok ${checks} - ${name}`);
}

function roundTrip(line) {
  return rich.serializeLine(rich.parseLine(line));
}

function assertStable(line, label) {
  let once;
  assert.doesNotThrow(() => {
    once = roundTrip(line);
  }, `解析不应抛异常：${label || line}`);
  let twice;
  assert.doesNotThrow(() => {
    twice = roundTrip(once);
  }, `二次解析不应抛异常：${label || line}`);
  assert.strictEqual(twice, once, `序列化应幂等：${label || line}\n  一次：${once}\n  二次：${twice}`);
  return once;
}

function assertBalancedSpans(text, label) {
  const stack = [];
  const re = /<span\b[^>]*>|<\/span\s*>/gi;
  let m;
  while ((m = re.exec(text))) {
    if (m[0].startsWith('</')) {
      assert(stack.length > 0, `多余的 </span>：${label || text}`);
      stack.pop();
    } else {
      stack.push(m.index);
    }
  }
  assert.strictEqual(stack.length, 0, `span 未闭合：${label || text}`);
}

function attrsAt(model, from) {
  const item = model.chars.find((char) => char.from === from);
  return item ? item.attrs : null;
}

console.log('--- 样式规范化 ---');
check('颜色规范化', () => {
  assert.strictEqual(rich.normalizeColor('#ABC'), '#aabbcc');
  assert.strictEqual(rich.normalizeColor('#C8402F'), '#c8402f');
  assert.strictEqual(rich.normalizeColor('rgb(255, 0, 0)'), '#ff0000');
  assert.strictEqual(rich.normalizeColor('rgba(0, 128, 255, 0.5)'), '#0080ff');
  assert.strictEqual(rich.normalizeColor('red'), '');
  assert.strictEqual(rich.normalizeColor('#aabbccdd'), '');
  assert.strictEqual(rich.normalizeColor('var(--accent)'), '');
  assert.strictEqual(rich.normalizeColor('url(javascript:alert(1))'), '');
});

check('字号 8–72 整数', () => {
  assert.strictEqual(rich.normalizeFontSize('12px'), '12px');
  assert.strictEqual(rich.normalizeFontSize('12.4px'), '12px');
  assert.strictEqual(rich.normalizeFontSize(72), '72px');
  assert.strictEqual(rich.normalizeFontSize('7px'), '');
  assert.strictEqual(rich.normalizeFontSize('73px'), '');
  assert.strictEqual(rich.normalizeFontSize('2em'), '');
});

check('字体白名单精确匹配', () => {
  for (const font of rich.FONT_FAMILIES) {
    assert.strictEqual(rich.normalizeFontFamily(font.stack), font.stack);
  }
  assert.strictEqual(rich.normalizeFontFamily('"Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif'), rich.FONT_FAMILIES[0].stack);
  assert.strictEqual(rich.normalizeFontFamily('Comic Sans MS'), 'Comic Sans MS', '自定义安全字体允许');
  assert.strictEqual(rich.normalizeFontFamily('serif'), 'serif', '通用字体族允许');
});

check('属性顺序固定', () => {
  const style = rich.normalizeStyle('text-decoration:underline;font-size:18px;color:#C8402F');
  assert.deepStrictEqual(Object.keys(style), ['color', 'font-size', 'text-decoration']);
  assert.strictEqual(rich.styleToCss(style), 'color:#c8402f;font-size:18px;text-decoration:underline');
});

check('恶意样式被拒绝', () => {
  const style = rich.normalizeStyle(
    'position:fixed;top:0;background:url(javascript:alert(1));font-family:url(javascript:alert(1));color:expression(alert(1));font-size:999px;text-decoration:blink'
  );
  assert.deepStrictEqual(style, {});
  assert.strictEqual(rich.normalizeFontFamily('Segoe UI'), 'Segoe UI', '自定义安全字体允许');
  assert.strictEqual(rich.normalizeFontFamily('Evil;Font'), '', '字体名里的分号被拒绝');
  const mixed = rich.normalizeStyle('color:#123456;position:absolute;background-image:url(x)');
  assert.deepStrictEqual(mixed, { color: '#123456' });
});

check('对齐只允许 display:block + text-align', () => {
  assert.deepStrictEqual(rich.normalizeStyle('display:block;text-align:center'), { display: 'block', 'text-align': 'center' });
  assert.deepStrictEqual(rich.normalizeStyle('display:block'), {});
  assert.deepStrictEqual(rich.normalizeStyle('text-align:center'), { 'text-align': 'center' });
  assert.deepStrictEqual(rich.normalizeStyle('display:inline;text-align:center'), { 'text-align': 'center' });
});

console.log('--- 解析 / 序列化 ---');
check('普通行原样', () => {
  assert.strictEqual(roundTrip('这是普通一行。'), '这是普通一行。');
  assert.strictEqual(roundTrip('# 标题'), '# 标题');
  assert.strictEqual(roundTrip('> 引用 - 列表'), '> 引用 - 列表');
});

check('粗体 / 斜体 / 删除线规范化', () => {
  assert.strictEqual(roundTrip('**粗体**'), '**粗体**');
  assert.strictEqual(roundTrip('__粗体__'), '**粗体**');
  assert.strictEqual(roundTrip('*斜体*'), '_斜体_');
  assert.strictEqual(roundTrip('~~删除~~'), '~~删除~~');
  assert.strictEqual(roundTrip('***粗斜***'), '**_粗斜_**');
});

check('span 样式规范化', () => {
  assert.strictEqual(
    roundTrip('<span style="color:#C8402F;font-size:18px">彩色</span>'),
    '<span style="color:#c8402f;font-size:18px">彩色</span>'
  );
  assert.strictEqual(
    roundTrip('<span style="font-family:Georgia"><b>x</b></span>'),
    '<b><span style="font-family:Georgia">x</span></b>'
  );
  assert.strictEqual(
    roundTrip('<span style="font-family:Georgia,Cambria,\'Times New Roman\',serif"><b>x</b></span>'),
    '<b><span style="font-family:Georgia,Cambria,\'Times New Roman\',serif">x</span></b>'
  );
});

check('对齐包装', () => {
  const line = '<span style="display:block;text-align:center">居中段落</span>';
  const model = rich.parseLine(line);
  assert.strictEqual(model.align, 'center');
  assert.strictEqual(rich.serializeLine(model), line);
  assert.strictEqual(rich.parseLine(line).segments.filter((s) => s.type === 'protected').length, 0);
  const prefixed = rich.parseLine('# <span style="text-align:right;display:block">标题</span>');
  assert.strictEqual(prefixed.prefix, '# ');
  assert.strictEqual(prefixed.align, 'right');
  assert.strictEqual(rich.serializeLine(prefixed), '# <span style="display:block;text-align:right">标题</span>');
});

check('交叉嵌套仍合法', () => {
  const cases = [
    '<span style="color:#c8402f">红**粗</span>体**',
    '**粗<span style="color:#c8402f">红</span>粗**',
    '<span style="text-decoration:underline">下**粗<span style="color:#123456">彩</span>粗**下</span>',
    '*斜**粗*体**',
  ];
  for (const line of cases) {
    const once = assertStable(line);
    assertBalancedSpans(once, line);
    const model = rich.parseLine(once);
    for (const char of model.chars) {
      assert(!/\b(url|position|expression)\b/.test(rich.styleToCss(char.attrs.span)), `非法样式：${line}`);
    }
  }
});

check('交叉嵌套保留属性', () => {
  const once = roundTrip('<span style="color:#c8402f">红**粗</span>体**');
  const model = rich.parseLine(once);
  const red = model.chars.find((c) => c.ch === '红');
  const redBold = model.chars.find((c) => c.ch === '粗');
  const boldAfter = model.chars.find((c) => c.ch === '体');
  assert(red.attrs.span.color === '#c8402f' && !red.attrs.strong, '红：只有颜色');
  assert(redBold.attrs.span.color === '#c8402f' && redBold.attrs.strong === 1, '粗：颜色 + 粗体');
  assert(boldAfter.attrs.strong === 1 && !boldAfter.attrs.span.color, '体：只有粗体');
});

check('批注锚点原样保留', () => {
  const anchor = '<!-- ink:anno {"v":2,"id":"ann_1","anchor":"caret","text":"注"} -->';
  assert.strictEqual(assertStable(`前${anchor}后`), `前${anchor}后`);
  const model = rich.parseLine(`前${anchor}后`);
  assert.strictEqual(model.protectedTokens[0].kind, 'annotation');
  
  const once = roundTrip(`**粗${anchor}体**`);
  assert(once.includes(anchor), '锚点仍在输出里');
  assert.strictEqual(rich.parseLine(once).protectedTokens[0].raw, anchor);
});

check('链接 / 图片 / 便签链接原样保留', () => {
  const line = '见[链接](https://example.com/a?b=1)和![图](assets/a.png)以及[便签](便签/一.md)';
  assert.strictEqual(assertStable(line), line);
  const model = rich.parseLine(line);
  const kinds = model.protectedTokens.map((token) => token.kind);
  assert.deepStrictEqual(kinds, ['link', 'image', 'note-link']);
  
  const bolded = roundTrip(`**${line}**`);
  assert(bolded.includes('[链接](https://example.com/a?b=1)'), '链接目标不变');
  assert(bolded.includes('![图](assets/a.png)'), '图片语法不变');
  assert(bolded.includes('[便签](便签/一.md)'), '便签链接不变');
  assertBalancedSpans(bolded);
});

check('行内代码是保护区间', () => {
  const line = '前 `**不是粗体**` 后';
  assert.strictEqual(assertStable(line), line);
  const model = rich.parseLine(line);
  assert.strictEqual(model.protectedTokens[0].kind, 'code');
  assert.strictEqual(model.chars.filter((c) => c.ch === '*').length, 0);
});

check('清除格式保留批注与链接', () => {
  const anchor = '<!-- ink:anno {"v":2,"id":"ann_2","anchor":"range","quote":"文字","text":""} -->';
  const line = `**<span style="color:#c8402f">文字</span>**[链接](https://x.y)${anchor}\`代码\``;
  const model = rich.parseLine(line);
  rich.clearRange(model, 0, line.length);
  const out = rich.serializeLine(model);
  assert(!out.includes('<span'), 'span 已删除');
  assert(!out.includes('**'), '粗体已删除');
  assert(!out.includes('`'), '行内代码已还原');
  assert(out.includes('[链接](https://x.y)'), '链接保留');
  assert(out.includes(anchor), '批注锚点保留');
  assert(out.includes('文字'), '文字保留');
});

console.log('--- 容错 ---');
check('畸形 / 未闭合输入不抛异常且稳定', () => {
  const cases = [
    '<span style="color:#fff">未闭合',
    '</span>落单闭标签',
    '<span>没有样式</span>',
    '<span style="position:fixed">恶意</span>',
    '**未闭合粗体',
    '*未闭合斜体_',
    '`未闭合代码',
    '[链接](未闭合',
    '![图片](',
    '<!-- ink:anno 损坏 -->',
    '<span style="color:#fff"><span style="font-size:18px">嵌套未闭合',
    '<table><tr><td>x</td></tr></table>',
    '\\*转义\\_',
    '',
    '   ',
    '###',
    '- [ ] 任务',
  ];
  for (const line of cases) assertStable(line);
});

check('未知 HTML 原样保留', () => {
  const line = '<sup>上标</sup><table><tr><td>格</td></tr></table>';
  assert.strictEqual(assertStable(line), line);
});

check('代理对与 emoji 不丢字', () => {
  assert.strictEqual(roundTrip('雾🌫️港'), '雾🌫️港');
  assert.strictEqual(roundTrip('**🌫️**'), '**🌫️**');
});

console.log('--- 固定种子 fuzz ---');
check('fuzz 300 行幂等', () => {
  let seed = 0x1a2b3c4d;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const words = ['文字', 'abc', '雾港', '沈砚', 'x1', '句子。', ' ', '  ', '，', 'Hello World'];
  const styles = [
    'color:#c8402f',
    'background-color:#fff3a3',
    'font-size:18px',
    'text-decoration:underline',
    'font-family:KaiTi,STKaiti,serif',
    'position:fixed;color:red',
    'color:rgb(1,2,3);font-size:999px',
    'display:block;text-align:center',
    '',
  ];
  const anchors = [
    '<!-- ink:anno {"v":2,"id":"ann_f1","anchor":"caret"} -->',
    '<!-- ink:anno {"v":2,"id":"ann_f2","anchor":"range","quote":"文字"} -->',
  ];
  const pieces = [
    () => pick(words),
    () => pick(words),
    () => '**',
    () => '*',
    () => '_',
    () => '~~',
    () => '`code`',
    () => '`**x**`',
    () => `<span style="${pick(styles)}">`,
    () => '</span>',
    () => pick(anchors),
    () => '![图](assets/a.png)',
    () => '[文字](https://example.com/x)',
    () => '[便签](便签/一.md)',
    () => pick(['# ', '> ', '- ', '1. ']),
    () => '\\*',
    () => '<b>',
    () => '<!-- 普通注释 -->',
  ];
  for (let n = 0; n < 300; n += 1) {
    const count = 1 + Math.floor(rand() * 8);
    let line = '';
    for (let k = 0; k < count; k += 1) line += pick(pieces)();
    assertStable(line, `fuzz#${n}`);
    const once = roundTrip(line);
    assertBalancedSpans(once, `fuzz#${n}`);
    assert(!/position\s*:|url\s*\(|expression\s*\(/i.test(once) || /position\s*:|url\s*\(/.test(line), `fuzz#${n} 不应引入恶意样式：${once}`);
  }
});

check('fuzz 随机 span 嵌套', () => {
  let seed = 0x5eed1234;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 0x100000000;
  };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const styles = ['color:#c8402f', 'background-color:#fff3a3', 'text-decoration:underline', 'font-size:14px', 'font-family:Georgia,Cambria,serif'];
  for (let n = 0; n < 200; n += 1) {
    let line = '';
    const depth = 1 + Math.floor(rand() * 4);
    for (let d = 0; d < depth; d += 1) line += `<span style="${pick(styles)}">`;
    line += pick(['文字', '**粗**', '*斜*', 'a[链接](u)b', '雾港']);
    for (let d = 0; d < depth; d += 1) line += rand() > 0.15 ? '</span>' : '';
    assertStable(line, `span-fuzz#${n}`);
  }
});

console.log(`ALL RICH TEXT TESTS PASSED (${checks} groups)`);
