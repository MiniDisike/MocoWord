# MoCoWord

**English** · [中文](README.zh-CN.md)

> A local-first writing workspace where documents and research live side by side.

A Markdown-first document and research library with a lightweight writing surface: inside a workspace, even plain TXT and Markdown files can hold inline images and gather the related research that grows around a main document. MoCoWord is a Windows desktop app that keeps manuscripts, volumes, research notes, a shared reference library, annotations, versions and an optional encrypted vault in one quiet place - with no account, no cloud and no telemetry.

[Features](#features) · [Privacy](#privacy) · [Download](#download) · [Build from source](#build-from-source) · [License](#license)

![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-2b313c)
![License](https://img.shields.io/badge/license-MIT-c9a86a)
![Offline](https://img.shields.io/badge/network-none-8fbf9f)

![MoCoWord workspace](assets/screenshots/workspace-zh.png)

*The writing workspace: chapter tree, shared research library and the editor.*

![Synonym suggestions](assets/screenshots/thesaurus-zh.png)

*Select a word to see close synonyms, near synonyms with usage notes, and the tags that tell you where each one fits.*

## Features

### Write without leaving the page
- Markdown and plain-text editor: multiple tabs, autosave, preview, focus mode and a distraction-free reader. Opens `.md`, `.txt` and other text formats directly.
- Typography controls: font, size, line height, letter spacing, paragraph spacing, page width, alignment, themes and UI zoom.
- **Configurable quote highlighting** - text inside quotes, brackets or any paired symbol can get its own color, font and style. Rules are editable and only change how the text looks, never the text itself.

### Documents and research, side by side
- A chapter tree with volumes and drag-and-drop ordering, plus a shared research library that every document can draw from.
- Archive any selection as a terminology entry, then click an entry to insert it into the text.
- Inspiration notes linked back to the documents that spawned them.
- Full-workspace search across chapters, research, notes and entries.

### A better word when you need one
- Select a word and open **✦ Synonyms** for a compact suggestion panel.
- **Chinese**: the built-in curated thesaurus (MoCoWord近义词, open-sourced at [moco-thesaurus](https://github.com/MiniDisike/moco-thesaurus)) separates *close synonyms* from *near synonyms*. Near matches appear in a warm tone with a dashed badge and usage notes, so you check the context before replacing. Classical, dialect and register labels (spoken, written, honorific, regional...) are shown where they apply, and polysemous words are grouped by sense.
- **English**: synonym suggestions are powered by the bundled Princeton WordNet 3.0.
- Replace in one click, undo in one step - all offline.

### Annotate, version, never lose a draft
- Inline cinnabar (朱砂) annotations anchored to the text, with rich content: images, simple drawings, web links and chapter references.
- Named versions and automatic checkpoints with a line-level diff.
- Trash, crash-recovery drafts and external-change detection with clear conflict choices.
- Manual backups with verification and restore.
- **Clean documents**: annotations, mentions and image metadata live in a sidecar store, so your `.md` and `.txt` files stay readable in any editor.
- **Document bundles**: save a document with its related materials and assets as one `.mocoword` file, including a bilingual README for whoever receives it.

### An optional encrypted vault
- AES-256-GCM with scrypt key derivation; the master key lives in a separate utility process.
- Encrypted documents, research, notes, versions, images and assets - or store arbitrary files of any type (streamed in chunks) in a private file vault.
- Optional password-recovery questions with a local, device-bound delay; Windows Hello support in high-security mode.
- Auto-lock, blur on focus loss, screen-capture protection and hidden vault recents.

### Import, export, make it yours
- Open Markdown / TXT workspaces directly; DOCX files can be converted to Markdown when opened.
- Export TXT, Markdown, HTML, DOCX, PDF and EPUB 3 - a document, selected chapters, a volume or the whole book.
- 11 interface languages: 简体中文, 繁體中文, English, 日本語, 한국어, Français, Deutsch, Español, Português, Русский, Italiano.
- Offline name generator for people, places, organizations and items across 10 language cultures.
- Optional per-user Windows file associations for Markdown, text and code files.

## Privacy

MoCoWord needs no account and sends your writing nowhere. There is no telemetry, and the renderer is locked down with a Content Security Policy and runs fully offline.

Plain workspaces are ordinary Markdown folders: convenient for external editors, but not encrypted at rest. Only the encrypted vault protects documents from other programs on your computer. When a vault is unlocked, its text is in memory and on screen - screenshots, keyloggers or malware running as the same user cannot be fully prevented. Back up anything you cannot lose.

## Download

Windows 10/11 (x64) builds are published in [Releases](https://github.com/MiniDislike/MocoWordStudio/releases). There is no installer: unpack the archive and run `MoCoWord.exe`.

## Build from source

Requires Windows 10/11 x64 and Node.js 22+.

```powershell
npm install
npm start        # run in development
npm run build    # build the renderer and worker bundles
npm run pack     # package release/MoCoWord-win32-x64/MoCoWord.exe
```

Run the test suite with:

```powershell
npm test
```

## Project structure

```text
main.js            Electron main process entry
main/              workspace, vault, backup, recovery, export...
src/               renderer, editor and styles
shared/            i18n, defaults and name data shared by both processes
resources/         dictionary data loaded at runtime
assets/            icons and bundled fonts
locales/           UI translations
scripts/           build and packaging helpers
test/              backend and Electron UI tests
```

## Built with

- [Electron](https://www.electronjs.org/) - desktop runtime
- [CodeMirror 6](https://codemirror.net/) - editor core
- [marked](https://github.com/markedjs/marked) - Markdown rendering
- [sanitize-html](https://github.com/apostrophecms/sanitize-html) - HTML sanitizing
- [docx](https://github.com/dolanmiu/docx) - Word export
- [iconv-lite](https://github.com/ashtuchkin/iconv-lite) - legacy text encodings
- [wordnet-db](https://github.com/moos/wordnet-db) - Princeton WordNet 3.0 data
- [MoCoWord近义词词典 (moco-thesaurus)](https://github.com/MiniDisike/moco-thesaurus) - Chinese synonym and idiom data
- [esbuild](https://esbuild.github.io/) - bundling (development)
- [Marcellus](https://fonts.google.com/specimen/Marcellus) - brand typeface (SIL OFL)

## License

MIT. Third-party dictionary and font licenses ship with their data (`resources/dict/*LICENSE.txt`, `assets/fonts/OFL-Marcellus.txt`).
