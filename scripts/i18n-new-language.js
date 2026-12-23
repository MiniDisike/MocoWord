'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const args = new Map();
for (const arg of process.argv.slice(2)) {
  const m = String(arg).match(/^--([^=]+)(?:=(.*))?$/);
  if (!m) continue;
  args.set(m[1], m[2] === undefined ? true : m[2]);
}

const code = String(args.get('code') || '').trim();
const nativeName = String(args.get('name') || '').trim();
const englishName = String(args.get('english') || nativeName).trim();
const dir = args.get('dir') === 'rtl' ? 'rtl' : 'ltr';

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!code) fail('用法：npm run i18n:new -- --code=vi --name="Tiếng Việt" --english=Vietnamese [--dir=rtl] [--translate]');
if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)) fail(`语言代码不合法：${code}（示例：vi、sw、ar、pt-BR）`);
if (!nativeName) fail('请用 --name= 填写这个语言自己的名称（会显示在语言选择器里）。');

const languagesFile = path.join('locales', 'languages.json');
const languages = JSON.parse(fs.readFileSync(languagesFile, 'utf8'));
if (languages.some((item) => item.code.toLowerCase() === code.toLowerCase())) {
  fail(`语言 ${code} 已经在 locales/languages.json 里了。`);
}

const sourceFile = path.join('locales', 'en.json');
const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
const targetFile = path.join('locales', `${code}.json`);
if (fs.existsSync(targetFile)) fail(`locales/${code}.json 已存在，请换一个代码或先备份旧文件。`);
fs.writeFileSync(targetFile, JSON.stringify(source), 'utf8');

languages.push({
  code,
  nativeName,
  englishName,
  dir,
  brand: 'MoCoWord',
  productName: 'MoCoWord',
});
fs.writeFileSync(languagesFile, `${JSON.stringify(languages, null, 2)}\n`, 'utf8');

if (args.has('translate')) {
  execFileSync(process.execPath, ['scripts/i18n-build.js', '--no-extract', `--locale=${code}`], { stdio: 'inherit' });
} else {
  execFileSync(process.execPath, ['scripts/i18n-build.js', '--bundle-only'], { stdio: 'inherit' });
}

console.log(`\n已添加语言：${nativeName}（${code}）`);
console.log(`- 翻译文件：locales/${code}.json（当前先用英文占位）`);
console.log('- 语言列表：locales/languages.json');
console.log('- 检查进度：npm run i18n:check -- --locale=' + code);
console.log('- 重新打包界面语言：npm run i18n:bundle');
if (!args.has('translate')) {
  console.log('- 也可以联网自动翻译一遍：npm run i18n:translate -- --locale=' + code);
}
console.log('打开应用后，语言选择器里会自动出现这个语言。');
