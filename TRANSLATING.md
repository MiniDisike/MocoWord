# 添加或翻译一种语言 · Translating MoCoWord

MoCoWord 的语言列表来自 `locales/languages.json`。只要往这个列表和对应的
`locales/<语言代码>.json` 里补上内容，应用的语言选择器就会自动出现该语言，
不需要改任何界面代码。

MoCoWord reads its language list from `locales/languages.json`. Add an entry
there plus a matching `locales/<code>.json` catalog and the language appears in
the app's language selector automatically — no UI code changes needed.

## 快速开始（新语言）

```powershell
# 1. 创建语言文件（先用英文占位，界面马上可用）
npm run i18n:new -- --code=vi --name="Tiếng Việt" --english=Vietnamese

# 2. 可选：联网自动翻译一遍（开发时使用，应用运行时仍然完全离线）
npm run i18n:translate -- --locale=vi

# 3. 看进度 / 检查占位符
npm run i18n:check -- --locale=vi

# 4. 重新打包语言文件并启动
npm run i18n:bundle
npm start
```

从右到左书写的语言（阿拉伯语、希伯来语等）加 `--dir=rtl`。

## Quick start (a new language)

```powershell
npm run i18n:new -- --code=vi --name="Tiếng Việt" --english=Vietnamese
npm run i18n:translate -- --locale=vi   # optional machine translation
npm run i18n:check -- --locale=vi
npm run i18n:bundle
npm start
```

Use `--dir=rtl` for right-to-left scripts.

## 手工翻译

1. 打开 `locales/<code>.json`。
2. **只改右边的值，不要改左边的键**。键是简体中文原文，程序靠它查找译文。
3. 保留 `{0}`、`{1}` 这类占位符，顺序可以调整，但一个都不能丢。
4. 品牌写法：中文界面是 `墨Co`，其它语言是 `MoCoWord`；不要再造别的译名。单字 `墨` 是旧印章字形，各语言保持原样即可。
5. 没翻译的值会先显示英文；不会显示空白。
6. 保存后运行 `npm run i18n:bundle`，重启应用即可看到效果。

## Manual translation

1. Open `locales/<code>.json`.
2. **Translate the values only; never change the keys.** Keys are the Simplified
   Chinese source text used for lookup.
3. Keep every `{0}`, `{1}` placeholder (you may reorder them).
4. Brand: `墨Co` in Chinese, `MoCoWord` in every other language; don’t invent
   another name. The single character `墨` is a legacy seal glyph and can stay as-is.
5. Untranslated entries fall back to English instead of showing a blank line.
6. Run `npm run i18n:bundle` and restart the app.

## 已有语言

- 语言元数据：`locales/languages.json`
- 翻译目录：`locales/<code>.json`
- 运行时打包文件：`locales/locales.js`（自动生成，不要手改）
- 机器翻译缓存（开发用，已忽略提交）：`locales/_mt-cache.json`
- 人工校订：`locales/overrides.json` 里按语言代码分组

如果已经有别人翻译好的 JSON，只需要把文件放进 `locales/`、在
`languages.json` 里加一行元数据，然后运行 `npm run i18n:bundle`。

If someone hands you a finished JSON catalog, drop it into `locales/`, add one
metadata row to `languages.json`, and run `npm run i18n:bundle`.

## 质量建议

机器翻译只当作起点。界面上的核心词（保险箱、资料库、分卷、便签、批注、保存、
回收站等）最好由母语使用者校订一遍，并优先写进 `locales/overrides.json`，
这样以后重新生成翻译时不会被覆盖。

Machine translation is only a starting point. Native speakers should review the
core UI vocabulary and put corrections in `locales/overrides.json` so they
survive future rebuilds.
