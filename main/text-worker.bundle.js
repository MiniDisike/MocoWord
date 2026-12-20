"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// shared/text-tools.js
var require_text_tools = __commonJS({
  "shared/text-tools.js"(exports2, module2) {
    "use strict";
    (function(root, factory) {
      const api = factory();
      if (typeof module2 === "object" && module2.exports) module2.exports = api;
      if (root) root.InkTextTools = api;
    })(typeof globalThis !== "undefined" ? globalThis : exports2, function() {
      const DEFAULT_MATCH_LIMIT = 2e4;
      const MAX_MATCH_LIMIT = 5e4;
      function textError(code, message, extra) {
        const err = new Error(message);
        err.code = code;
        if (extra) Object.assign(err, extra);
        return err;
      }
      function clampInt(value, min, max, fallback) {
        const n = Number(value);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, Math.round(n)));
      }
      function escapeRegExp(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      function normalizeText(value) {
        return String(value === void 0 || value === null ? "" : value).replace(/\r\n?/g, "\n");
      }
      function isBlankLine(line) {
        return /^\s*$/.test(line);
      }
      function analyzeLines(lines) {
        const types = new Array(lines.length);
        let inFence = false;
        let fenceMark = "";
        let inHtml = false;
        let inComment = false;
        let inFrontMatter = false;
        let frontMatterStarted = false;
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          const trimmed = line.trim();
          const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
          if (inFence) {
            types[i] = "code";
            if (fenceMatch && fenceMatch[1].startsWith(fenceMark[0]) && fenceMatch[1].length >= fenceMark.length) {
              inFence = false;
            }
            continue;
          }
          if (fenceMatch) {
            inFence = true;
            fenceMark = fenceMatch[1];
            types[i] = "code";
            continue;
          }
          if (i === 0 && /^\s*---\s*$/.test(line)) {
            inFrontMatter = true;
            frontMatterStarted = true;
            types[i] = "frontmatter";
            continue;
          }
          if (inFrontMatter) {
            types[i] = "frontmatter";
            if (/^\s*---\s*$/.test(line)) inFrontMatter = false;
            continue;
          }
          if (inComment) {
            types[i] = "html";
            if (trimmed.includes("-->")) inComment = false;
            continue;
          }
          if (/^\s*<!--/.test(line)) {
            types[i] = "html";
            if (!trimmed.includes("-->")) inComment = true;
            continue;
          }
          if (inHtml) {
            if (trimmed === "") {
              types[i] = "blank";
              inHtml = false;
            } else {
              types[i] = "html";
              if (/^\s*<\/([a-zA-Z][\w:-]*)\s*>\s*$/.test(line)) inHtml = false;
            }
            continue;
          }
          if (/^\s*<\/?[a-zA-Z][\w:-]*(\s|>|\/)/.test(line) || /^\s*<!doctype/i.test(line)) {
            types[i] = "html";
            const tag = line.match(/^\s*<([a-zA-Z][\w:-]*)/);
            const selfClosing = /\/>\s*$/.test(line);
            const hasClose = tag ? new RegExp(`</${tag[1]}\\s*>\\s*$`, "i").test(line) : false;
            if (tag && !selfClosing && !hasClose) inHtml = true;
            continue;
          }
          if (!trimmed) {
            types[i] = "blank";
            continue;
          }
          if (/^(?: {4}|\t)/.test(line)) {
            types[i] = "code";
            continue;
          }
          if (/^\s{0,3}#{1,6}(\s|$)/.test(line)) {
            types[i] = "heading";
            continue;
          }
          if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
            types[i] = "hr";
            continue;
          }
          if (/^\s*\|/.test(line) || /^\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)) {
            types[i] = "table";
            continue;
          }
          if (/^\s{0,3}>/.test(line)) {
            types[i] = "quote";
            continue;
          }
          if (/^\s{0,3}([-*+]|\d+[.)])\s+/.test(line)) {
            types[i] = "list";
            continue;
          }
          types[i] = "normal";
        }
        for (let i = 1; i < lines.length; i += 1) {
          if (/^\s{0,3}(=+|-+)\s*$/.test(lines[i]) && types[i - 1] === "normal" && !isBlankLine(lines[i])) {
            types[i] = "heading";
            types[i - 1] = "heading";
          }
        }
        for (let i = 0; i < lines.length; i += 1) {
          if (!/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i])) continue;
          types[i] = "table";
          let j = i - 1;
          while (j >= 0 && !isBlankLine(lines[j]) && lines[j].includes("|")) {
            types[j] = "table";
            j -= 1;
          }
          j = i + 1;
          while (j < lines.length && !isBlankLine(lines[j]) && lines[j].includes("|")) {
            types[j] = "table";
            j += 1;
          }
        }
        return { types, hadFrontMatter: frontMatterStarted };
      }
      function transformSpacing(text, options = {}) {
        const mode = options.mode === "compress" ? "compress" : "both";
        const trimTrailing = options.trimTrailing !== false;
        const source = normalizeText(text);
        const originalLines = source.split("\n");
        const { types } = analyzeLines(originalLines);
        const out = [];
        const changes = [];
        let inserted = 0;
        let removed = 0;
        let trimmed = 0;
        let previousType = null;
        const pushChange = (item) => {
          if (changes.length < 20) changes.push(item);
        };
        for (let i = 0; i < originalLines.length; i += 1) {
          let line = originalLines[i];
          if (trimTrailing) {
            const next = line.replace(/[ \t]+$/, "");
            if (next !== line) {
              trimmed += 1;
              pushChange({ type: "trim", line: i + 1, text: next });
              line = next;
            }
          }
          const type = types[i];
          if (type === "blank") {
            if (out.length && out[out.length - 1] === "") {
              removed += 1;
              pushChange({ type: "remove", line: i + 1, text: originalLines[i] });
              continue;
            }
            out.push("");
            previousType = "blank";
            continue;
          }
          if (mode === "both" && type === "normal" && previousType === "normal" && out.length && out[out.length - 1] !== "") {
            out.push("");
            inserted += 1;
            pushChange({ type: "insert", line: out.length + 1, text: "" });
          }
          out.push(line);
          previousType = type;
        }
        const nextText = out.join("\n");
        return {
          text: nextText,
          stats: {
            oldLines: originalLines.length,
            newLines: out.length,
            lineDelta: out.length - originalLines.length,
            oldChars: source.length,
            newChars: nextText.length,
            charDelta: nextText.length - source.length,
            inserted,
            removed,
            trimmed,
            changed: inserted + removed + trimmed
          },
          changes,
          changed: nextText !== source
        };
      }
      function compilePattern(query, mode, caseSensitive) {
        const pattern = String(query === void 0 || query === null ? "" : query);
        if (!pattern) throw textError("empty-query", "\u67E5\u627E\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A");
        const flags = caseSensitive ? "g" : "gi";
        try {
          return mode === "regex" ? new RegExp(pattern, flags) : new RegExp(escapeRegExp(pattern), flags);
        } catch (err) {
          throw textError("bad-regex", `\u6B63\u5219\u8868\u8FBE\u5F0F\u65E0\u6548\uFF1A${err.message}`);
        }
      }
      function contextSlices(source, index, length) {
        let beforeStart = Math.max(0, index - 42);
        const before = source.slice(beforeStart, index);
        const afterEnd = Math.min(source.length, index + length + 52);
        return {
          before: before.replace(/\n/g, " "),
          after: source.slice(index + length, afterEnd).replace(/\n/g, " ")
        };
      }
      function findMatches(text, options = {}) {
        const source = String(text === void 0 || text === null ? "" : text);
        const mode = options.mode === "regex" ? "regex" : "literal";
        const limit = clampInt(options.limit, 1, MAX_MATCH_LIMIT, DEFAULT_MATCH_LIMIT);
        const previewLimit = clampInt(options.previewLimit, 0, 500, 50);
        const re = compilePattern(options.query, mode, options.caseSensitive === true);
        const matches = [];
        let total = 0;
        let zeroWidth = 0;
        let truncated = false;
        let line = 1;
        let lineStart = 0;
        let lineScanFrom = 0;
        let m;
        while (m = re.exec(source)) {
          if (!m[0]) {
            zeroWidth += 1;
            if (m.index >= source.length) break;
            re.lastIndex = m.index + 1;
            continue;
          }
          total += 1;
          if (matches.length < previewLimit) {
            let nextNewline = source.indexOf("\n", lineScanFrom);
            while (nextNewline >= 0 && nextNewline < m.index) {
              line += 1;
              lineStart = nextNewline + 1;
              lineScanFrom = lineStart;
              nextNewline = source.indexOf("\n", lineScanFrom);
            }
            const ctx = contextSlices(source, m.index, m[0].length);
            matches.push({
              index: m.index,
              length: m[0].length,
              text: m[0],
              line,
              column: m.index - lineStart + 1,
              before: ctx.before,
              after: ctx.after,
              groups: mode === "regex" ? Array.from(m).slice(1) : [],
              named: mode === "regex" ? m.groups || null : null
            });
          }
          if (total >= limit) {
            truncated = true;
            break;
          }
        }
        return {
          matches,
          total,
          truncated,
          zeroWidth,
          limit,
          previewLimit
        };
      }
      function expandReplacement(template, match) {
        const value = String(template === void 0 || template === null ? "" : template);
        let out = "";
        for (let i = 0; i < value.length; i += 1) {
          const ch = value[i];
          if (ch !== "$" || i + 1 >= value.length) {
            out += ch;
            continue;
          }
          const next = value[i + 1];
          if (next === "$") {
            out += "$";
            i += 1;
          } else if (next === "&") {
            out += match.text;
            i += 1;
          } else if (next === "`") {
            out += match.input.slice(0, match.index);
            i += 1;
          } else if (next === "'") {
            out += match.input.slice(match.index + match.text.length);
            i += 1;
          } else if (next === "<") {
            const end = value.indexOf(">", i + 2);
            if (end > i + 2 && match.named && Object.prototype.hasOwnProperty.call(match.named, value.slice(i + 2, end))) {
              out += match.named[value.slice(i + 2, end)] ?? "";
              i = end;
            } else {
              out += "$";
            }
          } else if (/[0-9]/.test(next)) {
            let digits = next;
            if (i + 2 < value.length && /[0-9]/.test(value[i + 2])) digits += value[i + 2];
            const groupNumber = Number(digits);
            if (groupNumber > 0 && groupNumber <= match.groups.length) {
              out += match.groups[groupNumber - 1] ?? "";
              i += digits.length;
            } else if (digits.length === 2) {
              const single = Number(next);
              if (single > 0 && single <= match.groups.length) {
                out += match.groups[single - 1] ?? "";
                i += 1;
              } else {
                out += "$";
              }
            } else {
              out += "$";
            }
          } else {
            out += "$";
          }
        }
        return out;
      }
      function replaceAll(text, options = {}) {
        const source = String(text === void 0 || text === null ? "" : text);
        const mode = options.mode === "regex" ? "regex" : "literal";
        const limit = clampInt(options.limit, 1, MAX_MATCH_LIMIT, DEFAULT_MATCH_LIMIT);
        const replacement = String(options.replacement === void 0 || options.replacement === null ? "" : options.replacement);
        const re = compilePattern(options.query, mode, options.caseSensitive === true);
        const previewLimit = clampInt(options.previewLimit, 0, 200, 30);
        const preview = [];
        let count = 0;
        let zeroWidth = 0;
        let last = 0;
        let out = "";
        let m;
        while (m = re.exec(source)) {
          if (!m[0]) {
            zeroWidth += 1;
            if (m.index >= source.length) break;
            re.lastIndex = m.index + 1;
            continue;
          }
          count += 1;
          if (count > limit) {
            throw textError(
              "too-many",
              `\u547D\u4E2D\u8D85\u8FC7 ${limit} \u5904\uFF0C\u672A\u6267\u884C\u66FF\u6362\u3002\u8BF7\u7F29\u5C0F\u8303\u56F4\u6216\u4F7F\u7528\u66F4\u7CBE\u786E\u7684\u8868\u8FBE\u5F0F\u3002`,
              { total: limit + 1, limit }
            );
          }
          out += source.slice(last, m.index);
          if (mode === "regex") {
            out += expandReplacement(replacement, {
              text: m[0],
              index: m.index,
              input: source,
              groups: Array.from(m).slice(1),
              named: m.groups || null
            });
          } else {
            out += replacement;
          }
          last = m.index + m[0].length;
          if (preview.length < previewLimit) {
            const ctx = contextSlices(source, m.index, m[0].length);
            preview.push({
              index: m.index,
              length: m[0].length,
              text: m[0],
              before: ctx.before,
              after: ctx.after
            });
          }
        }
        out += source.slice(last);
        return {
          text: out,
          count,
          zeroWidth,
          matches: preview,
          limit,
          changed: count > 0
        };
      }
      function mapPosition(oldText, newText, position) {
        const before = String(oldText === void 0 || oldText === null ? "" : oldText);
        const after = String(newText === void 0 || newText === null ? "" : newText);
        const pos = Math.max(0, Math.min(before.length, Number(position) || 0));
        if (before === after) return pos;
        let prefix = 0;
        const maxPrefix = Math.min(before.length, after.length);
        while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix += 1;
        let suffix = 0;
        const maxSuffix = Math.min(before.length - prefix, after.length - prefix);
        while (suffix < maxSuffix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
          suffix += 1;
        }
        if (pos <= prefix) return pos;
        if (pos >= before.length - suffix) {
          return Math.max(0, after.length - (before.length - pos));
        }
        const relative = pos - prefix;
        const replaceLength = Math.max(0, before.length - prefix - suffix);
        const newReplaceLength = Math.max(0, after.length - prefix - suffix);
        if (replaceLength === 0) return Math.min(after.length, prefix + relative);
        return Math.min(after.length, prefix + Math.min(newReplaceLength, Math.round(relative / replaceLength * newReplaceLength)));
      }
      return {
        DEFAULT_MATCH_LIMIT,
        MAX_MATCH_LIMIT,
        normalizeText,
        analyzeLines,
        transformSpacing,
        findMatches,
        replaceAll,
        expandReplacement,
        mapPosition,
        escapeRegExp
      };
    });
  }
});

// main/text-worker.js
var { parentPort, workerData } = require("worker_threads");
var tools = require_text_tools();
try {
  const action = workerData?.action === "replace" ? "replace" : "find";
  const result = action === "replace" ? tools.replaceAll(workerData.text, workerData) : tools.findMatches(workerData.text, workerData);
  parentPort.postMessage({ ok: true, result });
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: {
      code: err.code || "error",
      message: err.message || String(err),
      total: err.total,
      limit: err.limit
    }
  });
}
