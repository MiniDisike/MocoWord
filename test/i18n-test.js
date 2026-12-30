'use strict';


const assert = require('assert');
const fs = require('fs');
const path = require('path');
const i18n = require('../shared/i18n');
const { normalizeSettings } = require('../main/settings');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const HAN = /[\u3400-\u9fff]/;
const NON_CJK = ['en', 'fr', 'de', 'es', 'pt', 'ru', 'it', 'hi', 'sw'];

console.log('--- i18n registry / brand ---');
const registry = readJson('locales/languages.json');
const codes = i18n.LOCALE_CODES;
assert.strictEqual(codes.length, registry.length, 'every language in the registry is registered');
for (const item of registry) {
  const code = item.code;
  assert(codes.includes(code), `locale registered: ${code}`);
  const meta = i18n.getLocaleMeta(code);
  assert(meta.nativeName && meta.productName, `locale metadata: ${code}`);
  assert.strictEqual(meta.productName, code === 'zh-CN' ? '墨Co' : code === 'zh-TW' ? '墨Co' : 'MoCoWord');
}
assert(codes.includes('hi') && codes.includes('sw'), 'Hindi and Swahili registered');
assert.strictEqual(pkg.name, 'como-studio');
assert.strictEqual(pkg.productName, 'MoCoWord');
assert(/^\d+\.\d+\.\d+/.test(pkg.version), `package version is semver (${pkg.version})`);

console.log('--- catalogs completeness / overrides ---');
const source = readJson('locales/source-strings.json');
const keys = source.entries.map((e) => e.key);
assert(keys.length > 1200, `source keys substantial (${keys.length})`);
for (const code of codes) {
  const file = path.join(ROOT, 'locales', `${code}.json`);
  assert(fs.existsSync(file), `catalog exists: ${code}.json`);
  const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const key of keys) {
    assert(Object.prototype.hasOwnProperty.call(dict, key), `${code} has key: ${key.slice(0, 30)}`);
    assert(typeof dict[key] === 'string' && dict[key].trim(), `${code} non-empty translation: ${key.slice(0, 30)}`);
    if (code === 'zh-CN') assert.strictEqual(dict[key], key, `zh-CN identity: ${key.slice(0, 30)}`);
  }
  if (NON_CJK.includes(code)) {
    for (const [key, value] of Object.entries(dict)) {
      if (key === '墨') {
        assert.strictEqual(value, '墨', `${code}: brand seal glyph stays 墨`);
        continue;
      }
      assert(!HAN.test(value), `${code} translation has no Chinese leftovers: ${key} => ${value}`);
    }
    assert.strictEqual(dict['MoCoWord'], 'MoCoWord', `${code}: brand MoCoWord => MoCoWord`);
    assert.strictEqual(dict['墨'], '墨', `${code}: seal glyph`);
  }
}
const zhTW = readJson('locales/zh-TW.json');
assert.strictEqual(zhTW['保险箱'], '保險箱');
assert.strictEqual(zhTW['MoCoWord'], 'MoCoWord');
assert.strictEqual(zhTW['分卷'], '分卷');
assert.strictEqual(zhTW['便签'], '便箋');
assert.strictEqual(zhTW['关于墨Co'], '關於墨Co');
const ja = readJson('locales/ja.json');
assert.strictEqual(ja['保险箱'], '保管庫');
assert.strictEqual(ja['灵感便签'], 'メモ');
assert.strictEqual(ja['分卷'], '巻');
assert.strictEqual(ja['打开文件夹'], 'フォルダーを開く');
const de = readJson('locales/de.json');
assert.strictEqual(de['保险箱'], 'Tresor');
assert.strictEqual(de['新建章节'], 'Neues Kapitel');
assert.strictEqual(de['回收站'], 'Papierkorb');
const fr = readJson('locales/fr.json');
assert.strictEqual(fr['保险箱'], 'Coffre-fort');
assert.strictEqual(fr['资料库'], 'Bibliothèque de documentation');
const ru = readJson('locales/ru.json');
assert.strictEqual(ru['保险箱'], 'Хранилище');
assert.strictEqual(ru['分卷'], 'Том');
const en = readJson('locales/en.json');
assert.strictEqual(en['打开文件夹'], 'Open folder');
assert.strictEqual(en['保险箱'], 'Vault');
assert.strictEqual(en['恢复中心'], 'Recovery');
assert.strictEqual(en['灵感便签'], 'Notes');
assert.strictEqual(en['分卷'], 'Volume');
assert.strictEqual(en['界面语言'], 'Language');
assert.strictEqual(en['墨Co近义词词典'], 'MoCoWord Thesaurus');
assert.strictEqual(en['墨Co近义词词典 · cocovs 制作'], 'MoCoWord Thesaurus · by cocovs');
assert.strictEqual(en['正在加密保存 {0}/{1}…'], 'Encrypting & saving {0}/{1}…');
const ko = readJson('locales/ko.json');
assert.strictEqual(ko['保险箱'], '보관함');
assert.strictEqual(ko['灵感便签'], '메모');
const es = readJson('locales/es.json');
assert.strictEqual(es['保险箱'], 'Caja fuerte');
const pt = readJson('locales/pt.json');
assert.strictEqual(pt['保险箱'], 'Cofre');
const it = readJson('locales/it.json');
assert.strictEqual(it['保险箱'], 'Cassaforte');
const bundle = read('locales/locales.js');
assert(bundle.includes('window.__COMO_LOCALES__ ='));
for (const code of codes.filter((c) => c !== 'zh-CN')) assert(bundle.includes(`"${code}"`), `bundle includes ${code}`);

console.log('--- engine ---');
assert.strictEqual(i18n.normalizeLocale('zh-Hans-CN'), 'zh-CN');
assert.strictEqual(i18n.normalizeLocale('zh_HK'), 'zh-TW');
assert.strictEqual(i18n.normalizeLocale('en-US'), 'en');
assert.strictEqual(i18n.normalizeLocale('pt-BR'), 'pt');
assert.strictEqual(i18n.normalizeLocale('de-AT'), 'de');
assert.strictEqual(i18n.normalizeLocale('hi-IN'), 'hi');
assert.strictEqual(i18n.normalizeLocale('sw-KE'), 'sw');
assert.strictEqual(i18n.normalizeLocale('xx-YY'), 'zh-CN');
assert.strictEqual(i18n.localeForSystem('ja-JP'), 'ja');
assert.strictEqual(i18n.localeForSystem('fr-CA'), 'fr');
assert.strictEqual(i18n.localeForSystem('vi-VN'), 'en');
assert.strictEqual(i18n.localeForSystem('zh-TW'), 'zh-TW');

i18n.setLocale('en');
assert.strictEqual(i18n.t('打开文件夹'), 'Open folder');
assert.strictEqual(i18n.t('MoCoWord'), 'MoCoWord');
assert.strictEqual(i18n.t('墨Co v{0}', ['1.2.3']), 'MoCoWord v1.2.3');
assert.strictEqual(i18n.t('第 9 章'), 'Chapter 9');
assert.strictEqual(i18n.t('今日 14 / 2000'), 'Today 14 / 2000');
assert.strictEqual(i18n.t('已导入 3 篇到保险箱（已加密）'), 'Imported 3 item(s) into the vault (encrypted)');
assert.strictEqual(i18n.t('  打开文件夹  '), '  Open folder  ');
assert.strictEqual(i18n.t('未收录的测试文案'), '未收录的测试文案');
assert.strictEqual(i18n.t(''), '');
assert.strictEqual(i18n.t(null), null);
const startup = i18n.t('启动时发生错误：{0}\n\n诊断日志：{1}', ['boom', 'C:\\log.txt']);
assert(startup.includes('boom') && startup.includes('C:\\log.txt'), 'vars interpolated');
assert(!HAN.test(startup), `startup error translated (${startup})`);
const html = i18n.translateHtml('<p title="保存">打开文件夹</p><script>保存</script><svg><title>保存</title></svg>');
assert(html.includes('title="Save"'), 'html attr translated');
assert(html.includes('>Open folder<'), 'html text translated');
assert(html.includes('<script>保存</script>'), 'script content untouched');
assert(html.includes('<svg><title>保存</title></svg>'), 'svg untouched');

i18n.setLocale('ja');
assert.strictEqual(i18n.t('保险箱'), '保管庫');
assert.strictEqual(i18n.t('MoCoWord'), 'MoCoWord');
i18n.setLocale('de');
assert.strictEqual(i18n.t('新建章节'), 'Neues Kapitel');
assert.strictEqual(i18n.t('MoCoWord'), 'MoCoWord');
i18n.setLocale('zh-TW');
assert.strictEqual(i18n.t('打开文件夹'), '打開資料夾');
assert.strictEqual(i18n.t('MoCoWord'), 'MoCoWord');
i18n.setLocale('zh-CN');
assert.strictEqual(i18n.t('打开文件夹'), '打开文件夹');
assert.strictEqual(i18n.t('MoCoWord'), 'MoCoWord');
assert.strictEqual(i18n.t('启动时发生错误：{0}\n\n诊断日志：{1}', ['错误', '日志']), '启动时发生错误：错误\n\n诊断日志：日志');
assert.strictEqual(i18n.getMeta().brand, '墨Co');

console.log('--- settings defaults ---');
assert.strictEqual(normalizeSettings({}).language, 'zh-CN');
assert.strictEqual(normalizeSettings({ language: 'ja' }).language, 'ja');
assert.strictEqual(normalizeSettings({ language: 'zh-TW' }).language, 'zh-TW');
assert.strictEqual(normalizeSettings({ language: 'xx' }).language, 'zh-CN');
assert.strictEqual(normalizeSettings({ language: 'fr', theme: 'paper' }).theme, 'paper');
assert.deepStrictEqual(normalizeSettings({}).dualCopies, { txt: false, md: false }, 'dualCopies defaults');
assert.deepStrictEqual(
  normalizeSettings({ dualCopies: { txt: true, md: 'yes' } }).dualCopies,
  { txt: true, md: false },
  'dualCopies boolean normalization'
);
assert.deepStrictEqual(
  normalizeSettings({ dualCopies: { txt: true, md: true } }).dualCopies,
  { txt: true, md: true },
  'dualCopies persists both flags'
);

console.log('--- brand / pages / editor ---');
const indexHtml = read('src/index.html');
assert(indexHtml.includes('<title>MoCoWord</title>'));
assert(indexHtml.includes('id="set-language"'));
assert(indexHtml.includes('id="welcome-language"'));
assert(indexHtml.includes('MOCOWORD'));
assert(!indexHtml.includes('墨境'));
for (const rel of ['src/renderer.js', 'src/splash.html', 'main/export.js', 'main/ebook.js', 'main/backup.js', 'main/crypto.js', 'main/dictionaries.js', 'preload.js']) {
  assert(!read(rel).includes('墨境'), `no old brand left in ${rel}`);
}
const mainJs = read('main.js');
assert(mainJs.includes("app.setName('MoCoWord')"));
assert(mainJs.includes("['墨刻', '墨境']"), 'legacy profile migration paths present');
assert(mainJs.includes("path.join(appData, 'MoCoWord')"), 'new profile path present');
assert(mainJs.includes('migrateLegacyProfile'));
assert(mainJs.includes('i18n:initial-locale'));
const splash = read('src/splash.html');
for (const code of codes) assert(splash.includes(`'${code}'`) || splash.includes(`${code}:`), `splash locale label: ${code}`);
assert(splash.includes('MoCoWord') && !splash.includes('墨刻'));
const editorSrc = read('src/editor/index.js');
assert(editorSrc.includes('function phraseBook()'));
assert(editorSrc.includes('window.InkEditorI18n'));
assert(editorSrc.includes('refreshLocale'));
const renderer = read('src/renderer.js');
assert(renderer.includes('function refreshDomTranslations()'));
assert(renderer.includes('function applyLanguage(code'));
assert(renderer.includes("from './shared/i18n.js'") === false);
assert(indexHtml.includes('../locales/locales.js'));
assert(indexHtml.includes('../shared/i18n.js'));
assert(read('preload.js').includes('initialLocale'));
assert(read('main.js').includes("wrap('settings:save'"));
assert(read('main.js').includes('i18n.setLocale(saved.language'));
for (const rel of ['locales/overrides-en.json', 'locales/overrides-manual.json', 'locales/overrides.json', 'scripts/i18n-extract.js', 'scripts/i18n-build.js', 'scripts/i18n-make-overrides.js', 'scripts/i18n-transform-renderer.js']) {
  assert(fs.existsSync(path.join(ROOT, rel)), `tooling exists: ${rel}`);
}
const overridesEn = readJson('locales/overrides-en.json');
assert.strictEqual(overridesEn['墨'], '墨');
assert.strictEqual(overridesEn['MoCoWord'], 'MoCoWord');
assert.strictEqual(overridesEn['打开文件夹'], 'Open folder');

console.log('ALL I18N TESTS PASSED');
