'use strict';

const { app, BrowserWindow } = require('electron');
const path = require('path');

function rule(partial) {
  return {
    enabled: true,
    mode: 'literal',
    open: '',
    close: '',
    pattern: '',
    group: 0,
    target: 'inner',
    color: '',
    background: '',
    fontFamily: '',
    fontSize: 100,
    fontWeight: '400',
    fontStyle: 'normal',
    underline: false,
    letterSpacing: 0,
    ...partial,
  };
}

app.whenReady().then(async () => {
  let failed = false;
  try {
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 600,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await win.loadFile(path.join(__dirname, 'rule-engine.html'));
    const result = await win.webContents.executeJavaScript(`(() => {
      const out = {};
      out.literal = window.__runRules('“你好”世界', [${JSON.stringify(rule({ open: '“', close: '”', color: '#e3b67c' }))}]);
      out.regexWins = window.__runRules('“受用”与受用', [
        ${JSON.stringify(rule({ open: '“', close: '”', color: '#e3b67c' }))},
        ${JSON.stringify(rule({ mode: 'regex', pattern: '受用', group: 0, color: '#ff0000' }))},
      ]);
      out.group = window.__runRules('[[内层]]外层', [
        ${JSON.stringify(rule({ mode: 'regex', pattern: '\\[\\[(.+?)\\]\\]', group: 1, color: '#00aa00' }))},
      ]);
      const bt = String.fromCharCode(96);
      out.code = window.__runRules(bt + '“代码”' + bt + '与“正文” ' + bt + '“行内”' + bt, [
        ${JSON.stringify(rule({ open: '“', close: '”', color: '#e3b67c' }))},
      ]);
      out.noteLink = window.__runLinks('- [【第七道刻痕】](../便签/便签-001.md)\\n');
      document.querySelector('.cm-note-link-widget')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      out.noteHref = window.__openedLink;
      return out;
    })()`);
    const check = (cond, message) => {
      if (!cond) throw new Error(message);
    };
    check(result.literal.length === 1 && result.literal[0].text === '你好', 'literal inner: ' + JSON.stringify(result.literal));
    check(result.literal[0].color === 'rgb(227, 182, 124)', 'literal color: ' + JSON.stringify(result.literal));
    const useMarks = result.regexWins.filter((m) => m.text === '受用');
    check(useMarks.length >= 1, 'regex marks exist');
    check(useMarks.every((m) => m.color === 'rgb(255, 0, 0)'), 'regex must win over overlapping literal: ' + JSON.stringify(result.regexWins));
    check(!result.regexWins.some((m) => m.text === '受用' && m.color !== 'rgb(255, 0, 0)'), 'no literal overlap on 受用');
    check(result.group.length === 1 && result.group[0].text === '内层' && result.group[0].color === 'rgb(0, 170, 0)', 'regex group 1: ' + JSON.stringify(result.group));
    check(result.code.length === 1 && result.code[0].text === '正文', 'code skip: ' + JSON.stringify(result.code));
    check(result.noteLink.length === 1 && result.noteLink[0].text === '【第七道刻痕】', 'note link chip: ' + JSON.stringify(result.noteLink));
    check(result.noteHref === '../便签/便签-001.md', 'note link click: ' + result.noteHref);
    console.log('RULE ENGINE TESTS PASSED', JSON.stringify({ literal: result.literal, regexWins: result.regexWins, group: result.group, code: result.code, noteLink: result.noteLink }));
    win.destroy();
  } catch (err) {
    failed = true;
    console.error('RULE ENGINE TEST FAILED', err);
  } finally {
    app.exit(failed ? 1 : 0);
  }
});
