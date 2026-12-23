# 墨Co（MoCoWord）

[English](README.md) · **中文**

> 文档与资料分离的本地写作台 · 多文共享资料库

以 MD 格式为主的文档资料库与轻便书写台：在工作区里，哪怕是 TXT 和 MD，也能插入图片、归纳围绕主文档展开的相关资料群。MoCoWord 面向 Windows，把正文、分卷、资料文档、共享资料库、批注、版本和可选的加密保险箱放在一个安静的界面里 - 不需要账号，不连接云端，也没有遥测。

[功能](#功能) · [隐私](#隐私) · [下载](#下载) · [从源码构建](#从源码构建) · [许可](#许可)

![平台](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-2b313c)
![许可](https://img.shields.io/badge/license-MIT-c9a86a)
![离线](https://img.shields.io/badge/network-none-8fbf9f)

![MoCoWord工作区](assets/screenshots/workspace-zh.png)

*写作工作区：章节树、共享资料库与编辑器。*

![近义词推荐](assets/screenshots/thesaurus-zh.png)

*选中词语即可查看贴切近义、相近词与用法提示，以及每个词适合的语体和场景。*

## 功能

### 写作与排版
- Markdown / 纯文本编辑器：多标签、自动保存、预览、专注模式与干净的阅读模式；md、txt 以及其它文本格式都能直接打开。
- 字体、字号、行距、字距、段距、页宽、对齐、主题与界面缩放。
- **可配置的符号高亮**：引号、括号或任意成对符号内的文字可以单独换色、换字体、换样式；规则可改，只改变显示，不改动原文。

### 文档与资料，放在一起
- 带分卷的章节树，支持拖拽排序；资料库由所有文档共享，多篇文章可以引用同一份资料。
- 选中文字即可存档为术语词条，单击词条又把它们插回正文。
- 灵感便签与来源文档互链。
- 全工作区检索：正文、资料、便签和词条。

### 近义词 / 成语推荐
选中词语，会出现 **✦ 近义** 浮动按钮，打开一个轻量的小面板：

- **贴切近义与相近词分层**：贴切近义用正常墨色和「贴切」实线徽标；相近词用暖赭色文字、左侧暖色竖线、浅暖底和虚线「相近」徽标，并逐条给出用法提示，提醒替换前结合语境斟酌。
- **古语 / 方言 / 语体标签**：古文、文言、书面、口语、敬称、谦称以及粤语、吴语、湘语、闽南语、西南官话等方言分区，用不同颜色的标签标出。
- **多义项分组**：像「谱写」「看」「说」「走」这类多义词会按义项分开列，避免把「作曲」的「谱写」混进「写文章」。
- **精选优先，词林兜底**：已收录的词只用精选词条；没收录的词才参考清洗过的同义词词林，并明确标为「语境参考」，不冒充贴切近义。
- **中文**使用内置的「MoCoWord近义词」词库（cocovs 制作，已单独开源：[moco-thesaurus](https://github.com/MiniDisike/moco-thesaurus)），可在设置里切换或导入外部 JSON / CSV 词库；**英文**近义词使用随软件附带的 Princeton WordNet 3.0。
- 点击建议立即替换选区，单步撤销；完全离线，不联网。

### 批注、版本与草稿保护
- 行内朱砂批注锚定在正文上，支持图片、简单手绘、网页链接和章节引用。
- 命名版本与自动检查点，带行级对比。
- 回收站、崩溃恢复草稿，以及外部修改检测与冲突选择。
- 手动备份、校验与恢复。
- **主文档保持干净**：批注、提及与图片元数据存放在旁车资料里，`.md` 和 `.txt` 用任何编辑器打开都是可读原文。
- **资料包**：把主文档、相关资料和图片资源保存成一个 `.mocoword` 文件，并附带中英双语说明，收件人没有MoCoWord也能读正文。

### 可选的加密保险箱
- AES-256-GCM + scrypt 密钥派生；主密钥只存在于独立的 utility 进程。
- 文档、资料、便签、版本、图片与附件全部加密，也可以把任意类型的文件（分块流式处理）放进私人文件保险箱。
- 可选的安全问题找回（本机、绑定设备、带延迟），高安全模式下支持 Windows Hello。
- 自动锁定、失焦模糊、防截屏与最近列表隐藏。

### 导入、导出与个性化
- 直接打开 Markdown / TXT 工作区；打开 DOCX 时会转换为 Markdown。
- 导出 TXT、Markdown、HTML、DOCX、PDF 与 EPUB 3，可导出单篇、选中章节、整卷或整本书。
- 11 种界面语言：简体中文、繁體中文、English、日本語、한국어、Français、Deutsch、Español、Português、Русский、Italiano。
- 离线取名器：人物、地名、组织、器物，覆盖 10 种语言文化。
- 可选的 Windows 文件关联（每个用户自行开启）。

## 隐私

MoCoWord不需要账号，也不把你的作品发到任何地方：没有遥测，渲染进程有内容安全策略限制，完全离线运行。

普通工作区就是普通的 Markdown 文件夹，方便用别的编辑器打开，但没有静态加密；只有加密保险箱能防止电脑上的其它程序直接读取内容。保险箱解锁后，正文会出现在内存和屏幕上，截屏、键盘记录器或同一用户权限下的恶意软件无法完全防御。重要内容请记得备份。

## 下载

Windows 10/11（x64）版本在 [Releases](https://github.com/MiniDislike/MocoWordStudio/releases) 发布。没有安装程序：解压后直接运行 `MoCoWord.exe`。

## 从源码构建

需要 Windows 10/11 x64 与 Node.js 22+。

```powershell
npm install
npm start        # 开发运行
npm run build    # 构建渲染层与工作线程
npm run pack     # 打包 release/MoCoWord-win32-x64/MoCoWord.exe
```

运行测试：

```powershell
npm test
```

## 目录结构

```text
main.js            Electron 主进程入口
main/              工作区、保险箱、备份、恢复、导出……
src/               渲染层、编辑器与样式
shared/            两个进程共用的国际化、默认设置与名字数据
resources/         运行时读取的词典数据
assets/            图标与内置字体
locales/           界面翻译
scripts/           构建与打包脚本
test/              后端与 Electron 界面测试
```

## 用到的库

- [Electron](https://www.electronjs.org/)：桌面运行时
- [CodeMirror 6](https://codemirror.net/)：编辑器内核
- [marked](https://github.com/markedjs/marked)：Markdown 渲染
- [sanitize-html](https://github.com/apostrophecms/sanitize-html)：HTML 清洗
- [docx](https://github.com/dolanmiu/docx)：Word 导出
- [iconv-lite](https://github.com/ashtuchkin/iconv-lite)：兼容旧文本编码
- [wordnet-db](https://github.com/moos/wordnet-db)：Princeton WordNet 3.0 数据
- [MoCoWord近义词词典 (moco-thesaurus)](https://github.com/MiniDisike/moco-thesaurus)：中文近义词与成语数据
- [esbuild](https://esbuild.github.io/)：打包（开发用）
- [Marcellus](https://fonts.google.com/specimen/Marcellus)：品牌字体（SIL OFL）

## 许可

MIT。第三方词典与字体的许可证随数据一起提供（`resources/dict/*LICENSE.txt`、`assets/fonts/OFL-Marcellus.txt`）。
