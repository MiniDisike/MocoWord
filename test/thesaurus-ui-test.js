'use strict';


const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');

const PROJECT_ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPage(port, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {
      
    }
    await sleep(250);
  }
  throw new Error('Electron 调试页面在超时前没有出现');
}

async function launch(port, userData) {
  const child = spawn(
    electronPath,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-gpu'],
    { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const page = await findPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const callId = ++id;
      pending.set(callId, { resolve, reject });
      ws.send(JSON.stringify({ id: callId, method, params }));
    });
  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const item = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) item.reject(new Error(JSON.stringify(data.error)));
      else item.resolve(data.result);
      return;
    }
    if (data.method === 'Runtime.exceptionThrown') {
      const details = data.params.exceptionDetails;
      errors.push(`${details.text} ${details.exception?.description || ''}`);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `EVAL-EXCEPTION: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`
      );
    }
    return result.result?.value;
  };
  const waitFor = async (expression, timeoutMs = 8000, label = expression) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch (_) {
        
      }
      await sleep(100);
    }
    throw new Error(`等待超时：${label}`);
  };
  const screenshot = async (name) => {
    const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(result.data, 'base64'));
  };
  const key = async (keyName, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk });
    await sleep(120);
  };
  const close = async () => {
    try {
      ws.close();
    } catch (_) {
      
    }
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) {
      
    }
  };
  return { evaluate, waitFor, screenshot, key, close, errors };
}

async function openWord(app, text, from, to) {
  const state = await app.evaluate(`(async () => {
    hideThesaurus();
    state.editor.setDoc(${JSON.stringify(text)});
    state.editor.setSelection(${from}, ${to});
    openThesaurus(state.editor.getSelection());
    await new Promise((resolve) => setTimeout(resolve, 420));
    return {
      open: state.thesaurus.open,
      word: state.thesaurus.word,
      groups: state.thesaurus.result?.groups?.length || 0,
    };
  })()`);
  await sleep(180);
  return state;
}

(async () => {
  const port = 9357;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-thesaurus-ui-'));
  const userData = path.join(base, 'user-data');
  const workspace = await createProject({ mode: 'normal', parentPath: base, name: '墨Co词库界面检查' });
  let app = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof openThesaurus === 'function' && !!state.editor",
      12000,
      'renderer 加载完成'
    );
    await app.evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return result.name;
    })()`);
    await app.waitFor("document.querySelector('#workspace-name').textContent.includes('墨Co词库界面检查')", 8000, '工作区打开');
    await sleep(600);

    const builtinMeta = await app.evaluate(`window.ink.thesaurusPacks().then((x) => x.packs.find((p) => p.id === 'cemo-zh'))`);
    assert.strictEqual(builtinMeta.entryCount, 14861, '内置词库总词数 14,861');
    assert.strictEqual(builtinMeta.curatedEntryCount, 2667, '精选词条 2,667');
    assert.strictEqual(builtinMeta.derivedEntryCount, 12194, '词网互查派生 12,194');
    assert.strictEqual(builtinMeta.supplementedEntryCount, 3355, '精选补全词条 3,355');
    assert.strictEqual(builtinMeta.version, '2.1', '内置词库版本 2.1');

    console.log('--- 写下：贴切近义与相近词分层 ---');
    const xiexia = await openWord(app, '在这里写下故事的第一句。', 3, 5);
    assert.strictEqual(xiexia.open, true, '写下浮层打开');
    assert.strictEqual(xiexia.word, '写下', '写下选区识别');
    const panel = await app.evaluate(`(() => {
      const pop = document.querySelector('#thesaurus-popover');
      const rect = pop.getBoundingClientRect();
      const closeWord = document.querySelector('.thesaurus-item.tier-close .thesaurus-item-word');
      const nearWord = document.querySelector('.thesaurus-item.tier-near .thesaurus-item-word');
      const nearPuxie = [...document.querySelectorAll('.thesaurus-item.tier-near')].find((el) => el.querySelector('.thesaurus-item-word')?.textContent === '谱写');
      return {
        inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
        closeWords: [...document.querySelectorAll('.thesaurus-item.tier-close .thesaurus-item-word')].map((el) => el.textContent),
        nearWords: [...document.querySelectorAll('.thesaurus-item.tier-near .thesaurus-item-word')].map((el) => el.textContent),
        closeColor: getComputedStyle(closeWord).color,
        nearColor: getComputedStyle(nearWord).color,
        nearBadge: nearWord.closest('.thesaurus-item').querySelector('.tier-badge')?.textContent,
        nearBorder: getComputedStyle(nearWord.closest('.thesaurus-item')).borderLeftColor,
        puxieBadges: nearPuxie ? [...nearPuxie.querySelectorAll('.tier-badge, .thesaurus-tag')].map((el) => el.textContent) : [],
        puxieNote: nearPuxie?.querySelector('.thesaurus-item-meta')?.textContent || '',
        senseHeads: [...document.querySelectorAll('.thesaurus-sense-head')].map((el) => el.textContent),
        tierHeads: [...document.querySelectorAll('.thesaurus-tier-head')].map((el) => el.textContent),
        sourceLines: document.querySelectorAll('.thesaurus-item-source').length,
        footer: document.querySelector('.thesaurus-foot')?.textContent || '',
        puxieTier: state.thesaurus.result.synonyms.find((x) => x.text === '谱写')?.tier,
      };
    })()`);
    assert(panel.inViewport, '浮层完整位于视口内');
    assert(panel.closeWords.includes('写入') && panel.closeWords.includes('写进'), '写下贴切近义');
    assert(!panel.closeWords.includes('谱写'), '谱写不可出现在贴切近义');
    assert(panel.nearWords.includes('谱写'), '谱写出现在相近词');
    assert(panel.puxieTier === 'near', '谱写 tier 为 near');
    assert.notStrictEqual(panel.closeColor, panel.nearColor, '贴切与相近词文字颜色必须不同');
    assert(panel.nearBadge === '相近', '相近词虚线徽标');
    assert.notStrictEqual(panel.nearBorder, 'rgba(0, 0, 0, 0)', '相近词左侧暖色竖线');
    assert(panel.puxieBadges.includes('相近') && panel.puxieBadges.includes('书面') && panel.puxieBadges.includes('比喻'), '谱写徽标与标签');
    assert(panel.puxieNote.includes('篇章') && panel.puxieNote.includes('庄重'), '谱写用法提示');
    assert(panel.tierHeads.some((t) => t.includes('贴切近义')), '贴切近义分组头');
    assert(panel.tierHeads.some((t) => t.includes('相近词')), '相近词分组头');
    assert(panel.tierHeads.every((t) => !t.includes('多数语境可直接替换')), '贴切近义不再显示“多数语境可直接替换”');
    assert.strictEqual(panel.sourceLines, 0, '词条不再逐条显示来源与点击替换行');
    assert.strictEqual(panel.footer.includes('本地词典·墨Co近义词词典'), true, '页脚只显示本地词典与名称');
    assert(!panel.footer.includes('点击替换') && !panel.footer.includes('cocovs'), '页脚不再显示点击替换与署名');
    assert(!panel.footer.includes('独家'), '页脚不再出现“独家”字样');
    assert(!panel.closeWords.includes('写字'), '写字不作为“写下”的贴切近义');
    await app.screenshot('thesaurus-v2-01-xiexia.png');

    console.log('--- 谱写：双义项回归 ---');
    const puxie = await openWord(app, '谱写', 0, 2);
    assert.strictEqual(puxie.open, true, '谱写浮层打开');
    assert.strictEqual(puxie.groups, 2, '谱写两个义项');
    const puxieDom = await app.evaluate(`(() => {
      const senses = [...document.querySelectorAll('.thesaurus-sense-head')].map((el) => el.textContent);
      const words = [...document.querySelectorAll('.thesaurus-item-word')].map((el) => el.textContent);
      const tiers = [...document.querySelectorAll('.thesaurus-tier-head')].map((el) => el.textContent);
      return { senses, words, tiers };
    })()`);
    assert.strictEqual(puxieDom.tiers.filter((t) => t.includes('贴切近义')).length, 1, '谱写只有一个贴切近义区块');
    assert.strictEqual(puxieDom.tiers.filter((t) => t.includes('相近词')).length, 1, '谱写只有一个相近词区块');
    assert(puxieDom.senses[0].includes('写作') && puxieDom.senses[0].includes('诗文'), '谱写第一义项是写作诗文');
    assert(puxieDom.senses[1].includes('乐曲'), '第二义项标注创作乐曲');
    assert.deepStrictEqual(puxieDom.words.slice(0, 5), ['书写', '撰写', '写就', '谱曲', '作曲'], '两个义项的贴切近义都排在相近词之前');
    const firstNearIndex = puxieDom.words.indexOf('创作');
    assert.strictEqual(firstNearIndex, 5, '相近词区块紧随贴切近义之后');
    assert(!puxieDom.words.slice(0, 5).includes('创作'), '相近词不得混入贴切近义区块');
    assert(puxieDom.words.indexOf('编曲') > firstNearIndex, '第二义项相近词也归入同一相近词区块');
    assert(
      puxieDom.senses.length === 4 && puxieDom.senses[2].includes('诗文') && puxieDom.senses[3].includes('乐曲'),
      '相近词区块内也按义项标注'
    );
    assert(puxieDom.tiers.every((t) => !t.includes('多数语境可直接替换')), '多义项贴切近义也不显示“多数语境可直接替换”');
    await app.screenshot('thesaurus-v2-02-puxie.png');

    console.log('--- 写入：相近词暖色与提示 ---');
    const xieru = await openWord(app, '写入', 0, 2);
    assert.strictEqual(xieru.open, true, '写入浮层打开');
    const xieruDom = await app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.thesaurus-item')];
      const puxieRow = rows.find((el) => el.querySelector('.thesaurus-item-word')?.textContent === '谱写');
      return {
        closeWords: rows.filter((el) => el.classList.contains('tier-close')).map((el) => el.querySelector('.thesaurus-item-word').textContent),
        nearCount: rows.filter((el) => el.classList.contains('tier-near')).length,
        puxieTags: puxieRow ? [...puxieRow.querySelectorAll('.thesaurus-tag')].map((el) => el.textContent) : [],
        puxieMeta: puxieRow?.querySelector('.thesaurus-item-meta')?.textContent || '',
        summary: document.querySelector('.thesaurus-sub')?.textContent || '',
      };
    })()`);
    assert.deepStrictEqual(xieruDom.closeWords.slice(0, 4), ['写下', '写进', '记入', '录入'], '写入贴切近义');
    assert(xieruDom.nearCount >= 8, '写入有丰富相近词');
    assert(xieruDom.puxieTags.includes('雅词') && xieruDom.puxieTags.includes('比喻') && xieruDom.puxieTags.includes('书面'), '谱写标签');
    assert(xieruDom.puxieMeta.includes('赞歌') || xieruDom.puxieMeta.includes('篇章'), '谱写用法说明');
    assert(xieruDom.summary.includes('贴切 4') && xieruDom.summary.includes('相近 9'), '头部贴切/相近计数');
    await app.screenshot('thesaurus-v2-03-xieru.png');

    console.log('--- 聊天：方言分区标签 ---');
    const chat = await openWord(app, '聊天', 0, 2);
    assert.strictEqual(chat.open, true, '聊天浮层打开');
    const chatDom = await app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.thesaurus-item.tier-near')];
      return rows.map((el) => ({
        word: el.querySelector('.thesaurus-item-word')?.textContent,
        tags: [...el.querySelectorAll('.thesaurus-tag')].map((x) => x.textContent),
        tagClass: el.querySelector('.thesaurus-tag')?.className || '',
        note: el.querySelector('.thesaurus-item-meta')?.textContent || '',
      }));
    })()`);
    const byWord = (word) => chatDom.find((x) => x.word === word);
    assert(byWord('唠嗑')?.tags.includes('方言 · 东北话'), '唠嗑 东北话');
    assert(byWord('摆龙门阵')?.tags.includes('方言 · 西南官话'), '摆龙门阵 西南官话');
    assert(byWord('倾偈')?.tags.includes('方言 · 粤语'), '倾偈 粤语');
    assert(byWord('讲闲话')?.tags.includes('方言 · 吴语'), '讲闲话 吴语');
    assert(byWord('唠嗑')?.tagClass.includes('tag-dialect'), '方言标签着色类');
    assert(byWord('摆龙门阵').note.includes('聊天'), '方言用法说明');
    await app.screenshot('thesaurus-v2-04-liaotian.png');

    console.log('--- 键盘选择与替换 ---');
    await openWord(app, '写下', 0, 2);
    await app.key('ArrowDown', 'ArrowDown', 40);
    const active = await app.evaluate(`document.querySelector('.thesaurus-item.active .thesaurus-item-word')?.textContent`);
    assert.strictEqual(active, '写进', '方向键选中第二条贴切近义');
    await app.key('Enter', 'Enter', 13);
    await sleep(220);
    const afterReplace = await app.evaluate(`(() => {
      state.editor.setSelection(0, state.editor.getDocLength());
      return { text: state.editor.getSelection().text, open: state.thesaurus.open };
    })()`);
    assert.strictEqual(afterReplace.open, false, '替换后浮层关闭');
    assert.strictEqual(afterReplace.text, '写进', 'Enter 替换生效');

    console.log('--- 词网互查 / 精选补全：所有词都有贴切近义 ---');
    const mokan = await openWord(app, '默看', 0, 2);
    assert.strictEqual(mokan.open, true, '默看浮层打开');
    const mokanDom = await app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.thesaurus-item')];
      return {
        closeWords: rows.filter((el) => el.classList.contains('tier-close')).map((el) => el.querySelector('.thesaurus-item-word').textContent),
        sourceLines: document.querySelectorAll('.thesaurus-item-source').length,
        gloss: document.querySelector('.thesaurus-sense-head')?.textContent || '',
      };
    })()`);
    assert(mokanDom.closeWords.includes('默读') && mokanDom.closeWords.includes('默念'), '默看：词网互查贴切近义');
    assert.strictEqual(mokanDom.sourceLines, 0, '默看：不逐条显示来源行');
    assert(!mokanDom.gloss.includes('词网互查'), '默看：词条里不写互查说明');

    const xinshang = await openWord(app, '欣赏', 0, 2);
    assert.strictEqual(xinshang.open, true, '欣赏浮层打开');
    const xinshangDom = await app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.thesaurus-item')];
      const closeRows = rows.filter((el) => el.classList.contains('tier-close'));
      const nearRows = rows.filter((el) => el.classList.contains('tier-near'));
      return {
        closeWords: closeRows.map((el) => el.querySelector('.thesaurus-item-word').textContent),
        nearWords: nearRows.map((el) => el.querySelector('.thesaurus-item-word').textContent),
        sourceLines: document.querySelectorAll('.thesaurus-item-source').length,
        gloss: document.querySelector('.thesaurus-sense-head')?.textContent || '',
        footer: document.querySelector('.thesaurus-foot-source')?.textContent || '',
      };
    })()`);
    assert(['观赏', '赏识', '赞赏', '喜欢'].every((w) => xinshangDom.closeWords.includes(w)), '欣赏：精选补全贴切近义');
    assert(xinshangDom.nearWords.includes('喜爱') && xinshangDom.nearWords.includes('钟爱'), '欣赏：保留相近词参考');
    assert.strictEqual(xinshangDom.sourceLines, 0, '欣赏：不逐条显示来源行');
    assert(!xinshangDom.gloss.includes('精选补全'), '欣赏：词条里不写补全说明');
    assert(xinshangDom.footer.includes('本地词典·'), '欣赏：页脚显示本地词典');
    assert(!xinshangDom.footer.includes('点击替换'), '欣赏：页脚不再显示点击替换');

    console.log('--- 词林参考提示 ---');
    const orange = await openWord(app, '橘子', 0, 2);
    assert.strictEqual(orange.open, true, '橘子浮层打开');
    const orangeDom = await app.evaluate(`(() => ({
      tierHeads: [...document.querySelectorAll('.thesaurus-tier-head')].map((el) => el.textContent),
      closeCount: document.querySelectorAll('.thesaurus-item.tier-close').length,
      nearCount: document.querySelectorAll('.thesaurus-item.tier-near').length,
      sense: document.querySelector('.thesaurus-sense-head')?.textContent || '',
    }))()`);
    assert.strictEqual(orangeDom.closeCount, 0, '词林兜底不得出现贴切近义');
    assert(orangeDom.nearCount > 0, '词林兜底有相近词');
    assert(orangeDom.tierHeads.some((t) => t.includes('词林参考')), '词林参考分组头');
    assert(orangeDom.sense.includes('词林参考') && orangeDom.sense.includes('斟酌') && !orangeDom.sense.includes('暂未收录'), '词林参考提示语');

    console.log('--- 纸张主题颜色适配 ---');
    await app.evaluate(`document.body.dataset.theme = 'paper';`);
    const paper = await openWord(app, '写入', 0, 2);
    assert.strictEqual(paper.open, true, '纸张主题下浮层打开');
    const paperColors = await app.evaluate(`(() => {
      const closeWord = document.querySelector('.thesaurus-item.tier-close .thesaurus-item-word');
      const nearWord = document.querySelector('.thesaurus-item.tier-near .thesaurus-item-word');
      const pop = document.querySelector('#thesaurus-popover');
      return {
        closeColor: getComputedStyle(closeWord).color,
        nearColor: getComputedStyle(nearWord).color,
        panelBg: getComputedStyle(pop).backgroundColor,
      };
    })()`);
    assert.strictEqual(paperColors.nearColor, 'rgb(169, 103, 46)', '纸张主题相近词暖赭色');
    assert.notStrictEqual(paperColors.closeColor, paperColors.nearColor, '纸张主题贴切/相近颜色区分');
    assert(paperColors.panelBg !== 'rgb(22, 27, 34)', '纸张主题面板背景');
    await app.screenshot('thesaurus-v2-05-paper.png');
    await app.evaluate(`document.body.dataset.theme = 'ink'; hideThesaurus();`);

    assert.deepStrictEqual(app.errors, [], '无渲染进程异常');
    console.log('THESAURUS UI TESTS PASSED（写下/谱写/写入/聊天/键盘替换/词林参考/精选补全/纸张主题）');
  } finally {
    if (app) await app.close();
    await sleep(400);
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch (_) {
      
    }
  }
})().catch((err) => {
  console.error('THESAURUS UI TEST FAILED', err);
  process.exit(1);
});
