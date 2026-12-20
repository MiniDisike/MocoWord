'use strict';


const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const electronPath = require('electron');
const { createProject } = require('../main/workspace');

const PROJECT_ROOT = path.join(__dirname, '..');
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
  const click = async (selector) => {
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`找不到可见元素：${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' });
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
      buttons: 1,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(250);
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
  return { evaluate, waitFor, click, close, errors };
}

(async () => {
  const port = 9720 + Math.floor(Math.random() * 100);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-entry-pill-'));
  const userData = path.join(base, 'user-data');
  const workspace = await createProject({ mode: 'normal', parentPath: base, name: '词条浮条检查' });
  await workspace.createDoc({
    parent: '正文/第一卷',
    name: '词条测试章',
    type: 'chapter',
    content: '1927 年的雨夜，第一句有杨子藏这个名字，后面还有一段普通文字。\nThe happy writer smiled at the quick brown fox.\n',
  });
  await workspace.saveManifest();
  let app = null;
  try {
    app = await launch(port, userData);
    await app.waitFor(
      "typeof window.applyWorkspace === 'function' && typeof updateThesaurusPill === 'function' && !!state.editor",
      15000,
      'renderer 加载完成'
    );
    await app.evaluate(`(async () => {
      const result = await window.ink.openWorkspacePath(${JSON.stringify(workspace.root)});
      if (result.error) throw new Error(result.message);
      window.applyWorkspace(result);
      return true;
    })()`);
    await app.waitFor(
      "document.querySelector('#workspace-name').textContent.includes('词条浮条检查')",
      8000,
      '工作区打开'
    );
    await app.click('#side-tabs .side-tab[data-side="chapters"]');
    await app.waitFor("document.querySelectorAll('#chapter-list .chapter-row').length >= 1", 5000, '章节列表');
    await app.evaluate(`(() => {
      const row = [...document.querySelectorAll('#chapter-list .chapter-row')].find((el) =>
        el.textContent.includes('词条测试章')
      );
      if (!row) throw new Error('找不到测试章节');
      row.click();
    })()`);
    await app.waitFor("window.activeTab() && window.activeTab().title.includes('词条测试章')", 5000, '打开测试章');
    await sleep(500);

    const WORD = '杨子藏';
    const selectWord = async () => {
      await app.evaluate(`(() => {
        const text = window.activeTab().content;
        const from = text.indexOf(${JSON.stringify(WORD)});
        if (from < 0) throw new Error('找不到目标文字');
        state.editor.setSelection(from, from + ${WORD.length});
      })()`);
      await sleep(250);
    };
    const showPillAgain = async () => {
      await app.evaluate('updateThesaurusPill(state.editor.getSelection())');
      await sleep(150);
    };
    const pillState = () =>
      app.evaluate(`(() => {
        const read = (id) => {
          const el = document.querySelector('#thesaurus-pill-' + id);
          return {
            hidden: !el || el.hidden,
            text: el ? el.textContent.trim() : '',
            width: el ? el.getBoundingClientRect().width : 0,
          };
        };
        const pill = document.querySelector('#thesaurus-pill');
        const rect = pill.getBoundingClientRect();
        return {
          pillHidden: pill.hidden,
          inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth,
          syn: read('syn'),
          phrase: read('phrase'),
          archive: read('archive'),
        };
      })()`);
    const selectionText = () => app.evaluate('state.editor.getSelection().text');

    console.log('--- 浮条显示三个按钮 ---');
    await selectWord();
    await app.waitFor("!document.querySelector('#thesaurus-pill').hidden", 5000, '浮条出现');
    let pill = await pillState();
    assert.strictEqual(pill.pillHidden, false, '浮条可见');
    assert(pill.inViewport, '浮条完整位于视口内');
    assert.strictEqual(pill.syn.hidden, false, '中文界面显示“近义”');
    assert.strictEqual(pill.phrase.hidden, false, '显示“存常用词”');
    assert.strictEqual(pill.archive.hidden, false, '显示“存入资料库”');
    assert(pill.syn.text.includes('近义'), '近义按钮文字');
    assert(pill.phrase.text.includes('存常用词'), '存常用词按钮文字');
    assert(pill.archive.text.includes('存入资料库'), '存入资料库按钮文字');

    console.log('--- 存常用词：直接存档并在右侧打开词条调整面板 ---');
    await app.click('#thesaurus-pill-phrase');
    await app.waitFor(
      "!document.querySelector('#term-editor').hidden && state.library.entities.length === 1 && state.library.entities[0].type === '短句'",
      5000,
      '存入常用词句并打开调整面板'
    );
    assert.strictEqual(
      await app.evaluate("document.querySelector('.modal-title') ? 1 : 0"),
      0,
      '存常用词不弹确认弹窗'
    );
    assert.strictEqual(await selectionText(), WORD, '直接存档后编辑器选区仍在');
    const editorState = await app.evaluate(`(() => {
      const entity = state.library.entities[0];
      const doc = activeDoc();
      const card = document.querySelector('#library-list .term-card.editing');
      const checked = document.querySelector('#term-editor-scopes input[name="term-scope"]:checked');
      return {
        inspectorOpen: document.querySelector('#app').classList.contains('inspector-open'),
        tab: state.settings.ui.inspectorTab,
        libraryVisible: !document.querySelector('#insp-library').hidden,
        termEditorVisible: !document.querySelector('#term-editor').hidden,
        name: document.querySelector('#term-editor-name').value,
        type: document.querySelector('#term-editor-type').value,
        docName: document.querySelector('#term-scope-document-name').textContent,
        volumeName: document.querySelector('#term-scope-volume-name').textContent,
        workspaceName: document.querySelector('#term-scope-workspace-name').textContent,
        checkedScope: checked ? checked.value : '',
        entityScope: entity.scope,
        entityOwner: entity.scopeOwnerId,
        entityDocId: doc.id,
        volumeId: doc.volumeId,
        volumeTitle: state.volumes.find((v) => v.id === doc.volumeId)?.title || '',
        cardBadge: card?.querySelector('.term-scope-badge')?.textContent || '',
        cardEntityId: card?.dataset.entityId || '',
        entityId: entity.id,
        saved: document.querySelector('#term-editor-saved').textContent,
        saveDisabled: document.querySelector('#btn-term-editor-save').disabled,
        saveDirty: document.querySelector('#btn-term-editor-save').classList.contains('dirty'),
        saveText: document.querySelector('#btn-term-editor-save').textContent,
      };
    })()`);
    assert.strictEqual(editorState.inspectorOpen, true, '右侧资料坞自动打开');
    assert.strictEqual(editorState.tab, 'library', '自动切到资料库');
    assert.strictEqual(editorState.libraryVisible, true, '资料库面板可见');
    assert.strictEqual(editorState.termEditorVisible, true, '词条调整面板可见');
    assert.strictEqual(editorState.name, WORD, '调整面板显示已存词条名');
    assert.strictEqual(editorState.type, '短句', '存常用词类型为短句');
    assert.strictEqual(editorState.checkedScope, 'document', '默认为本文档术语');
    assert.strictEqual(editorState.docName, '词条测试章', '文档选项显示真实文档名');
    assert.strictEqual(editorState.volumeName, editorState.volumeTitle, '分卷选项显示真实分卷名');
    assert.strictEqual(editorState.volumeName, '第一卷', '分卷名称正确');
    assert.strictEqual(editorState.workspaceName, '词条浮条检查', '工作区选项显示真实工作区名');
    assert.strictEqual(editorState.entityScope, 'document', '后端持久化 document 范围');
    assert.strictEqual(editorState.entityOwner, editorState.entityDocId, '范围归属当前文档');
    assert.strictEqual(editorState.cardEntityId, editorState.entityId, '词条卡片自动高亮');
    assert(
      editorState.cardBadge.includes('本文档') && editorState.cardBadge.includes('词条测试章'),
      `卡片显示范围与文档名：${editorState.cardBadge}`
    );
    assert.strictEqual(editorState.saved, '已保存', '面板显示已保存');
    assert.strictEqual(editorState.saveDisabled, true, '已保存时保存按钮暗淡不可点');
    assert.strictEqual(editorState.saveDirty, false, '已保存时保存按钮未点亮');
    assert.strictEqual(editorState.saveText, '保存', '已保存时保存按钮文字保持“保存”');

    console.log('--- 调整词条：改归属到本卷宗术语并保存 ---');
    await app.evaluate(`(() => {
      const tagInput = document.querySelector('#term-editor-tags');
      tagInput.value = '雨夜, 伏笔';
      tagInput.dispatchEvent(new Event('input', { bubbles: true }));
      const desc = document.querySelector('#term-editor-desc');
      desc.value = '测试描述';
      desc.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const dirtyState = await app.evaluate(`(() => {
      const button = document.querySelector('#btn-term-editor-save');
      return {
        disabled: button.disabled,
        dirty: button.classList.contains('dirty'),
        saved: document.querySelector('#term-editor-saved').textContent,
      };
    })()`);
    assert.strictEqual(dirtyState.disabled, false, '修改后保存按钮可点');
    assert.strictEqual(dirtyState.dirty, true, '修改后保存按钮点亮');
    assert.strictEqual(dirtyState.saved, '', '修改后不再显示已保存');
    await app.click('.term-scope-option[data-scope="volume"]');
    await app.click('#btn-term-editor-save');
    await app.waitFor(
      "state.library.entities[0] && state.library.entities[0].scope === 'volume' && state.library.entities[0].tags.includes('雨夜')",
      5000,
      '保存词条调整'
    );
    const adjusted = await app.evaluate(`(() => {
      const entity = state.library.entities[0];
      const card = document.querySelector('#library-list .term-card.editing');
      return {
        scope: entity.scope,
        scopeName: entity.scopeName,
        owner: entity.scopeOwnerId,
        tags: entity.tags,
        description: entity.description,
        radio: document.querySelector('#term-editor-scopes input[name="term-scope"]:checked')?.value,
        badge: card?.querySelector('.term-scope-badge')?.textContent || '',
        saved: document.querySelector('#term-editor-saved').textContent,
        saveDisabled: document.querySelector('#btn-term-editor-save').disabled,
        saveDirty: document.querySelector('#btn-term-editor-save').classList.contains('dirty'),
        modal: Boolean(document.querySelector('.modal-title')),
      };
    })()`);
    assert.strictEqual(adjusted.scope, 'volume', '保存后范围改为卷宗');
    assert.strictEqual(adjusted.scopeName, '第一卷', '卷宗范围名称动态解析');
    assert.strictEqual(adjusted.owner, editorState.volumeId, '卷宗范围归属当前分卷');
    assert.deepStrictEqual(adjusted.tags, ['雨夜', '伏笔'], '标签保存');
    assert.strictEqual(adjusted.description, '测试描述', '描述保存');
    assert.strictEqual(adjusted.radio, 'volume', '面板单选与保存结果同步');
    assert(
      adjusted.badge.includes('本卷宗') && adjusted.badge.includes('第一卷'),
      `卡片范围更新：${adjusted.badge}`
    );
    assert.strictEqual(adjusted.saved, '已保存', '保存后显示已保存');
    assert.strictEqual(adjusted.saveDisabled, true, '保存后按钮恢复暗淡不可点');
    assert.strictEqual(adjusted.saveDirty, false, '保存后按钮不再点亮');
    assert.strictEqual(adjusted.modal, false, '调整保存不弹窗');

    console.log('--- 存入资料库：重复术语不弹窗，定位现有词条并保留调整 ---');
    await selectWord();
    await showPillAgain();
    await app.waitFor("!document.querySelector('#thesaurus-pill').hidden", 3000, '浮条重新出现');
    await app.click('#thesaurus-pill-archive');
    await app.waitFor(
      "document.querySelector('#term-editor').hidden === false && (document.querySelector('#toast-root')?.textContent || '').includes('这个术语已经存档过')",
      5000,
      '重复术语提示并定位资料库'
    );
    const duplicateState = await app.evaluate(`(() => {
      const entity = state.library.entities[0];
      return {
        entities: state.library.entities.length,
        mentions: state.library.mentions.filter((m) => m.entityId === entity.id).length,
        modal: Boolean(document.querySelector('.modal-title')),
        editing: Boolean(document.querySelector('#library-list .term-card.editing')),
        name: document.querySelector('#term-editor-name').value,
        scope: entity.scope,
        saveDisabled: document.querySelector('#btn-term-editor-save').disabled,
        saveDirty: document.querySelector('#btn-term-editor-save').classList.contains('dirty'),
      };
    })()`);
    assert.strictEqual(duplicateState.entities, 1, '重复存档不新建词条');
    assert.strictEqual(duplicateState.mentions, 1, '同章重复不新增存档记录');
    assert.strictEqual(duplicateState.modal, false, '重复存档不弹窗');
    assert.strictEqual(duplicateState.editing, true, '重复存档定位到现有词条卡片');
    assert.strictEqual(duplicateState.name, WORD, '面板展示现有词条');
    assert.strictEqual(duplicateState.scope, 'volume', '保留已调整的归属范围');
    assert.strictEqual(duplicateState.saveDisabled, true, '重复存档定位后保存按钮暗淡');
    assert.strictEqual(duplicateState.saveDirty, false, '重复存档定位后保存按钮未点亮');
    assert.strictEqual(await selectionText(), WORD, '重复存档后选区仍在');

    console.log('--- 右键菜单：直接存入常用词句并打开调整面板 ---');
    const selectWordAt = async (word) => {
      await app.evaluate(`(() => {
        const text = window.activeTab().content;
        const from = text.indexOf(${JSON.stringify(word)});
        if (from < 0) throw new Error('找不到目标文字');
        state.editor.setSelection(from, from + ${word.length});
      })()`);
      await sleep(200);
    };
    await selectWordAt('雨夜');
    const ctxOpened = await app.evaluate(`(() => {
      const selection = state.editor.getSelection();
      showEditorContextMenu({
        text: selection.text,
        line: selection.line,
        x: 320,
        y: 220,
        from: selection.from,
        to: selection.to,
        pos: selection.to,
      });
      const menu = document.querySelector('#context-menu');
      const btn = [...menu.querySelectorAll('.ctx-item')].find((b) =>
        b.textContent.includes('存入常用词句')
      );
      if (!btn) return { opened: false };
      const disabled = btn.disabled;
      btn.click();
      return { opened: true, disabled, hidden: menu.hidden };
    })()`);
    assert.strictEqual(ctxOpened.opened, true, '右键菜单出现“存入常用词句”');
    assert.strictEqual(ctxOpened.disabled, false, '右键存档入口可用');
    assert.strictEqual(ctxOpened.hidden, true, '点击后右键菜单收起');
    await app.waitFor(
      "state.library.entities.length === 2 && !document.querySelector('#term-editor').hidden && document.querySelector('#term-editor-name').value === '雨夜'",
      5000,
      '右键菜单直接存档'
    );
    const ctxState = await app.evaluate(`(() => {
      const entity = state.library.entities.find((e) => e.canonical === '雨夜');
      return {
        id: entity.id,
        type: entity.type,
        scope: entity.scope,
        owner: entity.scopeOwnerId,
        docId: activeDoc().id,
        modal: Boolean(document.querySelector('.modal-title')),
        editingId: document.querySelector('#library-list .term-card.editing')?.dataset.entityId || '',
        name: document.querySelector('#term-editor-name').value,
        selection: state.editor.getSelection().text,
        saveDisabled: document.querySelector('#btn-term-editor-save').disabled,
        saveDirty: document.querySelector('#btn-term-editor-save').classList.contains('dirty'),
      };
    })()`);
    assert.strictEqual(ctxState.type, '短句', '右键“存入常用词句”类型为短句');
    assert.strictEqual(ctxState.scope, 'document', '右键存入默认本文档范围');
    assert.strictEqual(ctxState.owner, ctxState.docId, '右键存入归属当前文档');
    assert.strictEqual(ctxState.modal, false, '右键存入不弹窗');
    assert.strictEqual(ctxState.editingId, ctxState.id, '右键存入后卡片高亮');
    assert.strictEqual(ctxState.name, '雨夜', '调整面板切换到新词条');
    assert.strictEqual(ctxState.saveDisabled, true, '右键存档后保存按钮暗淡');
    assert.strictEqual(ctxState.saveDirty, false, '右键存档后保存按钮未点亮');
    assert.strictEqual(ctxState.selection, '雨夜', '右键存档后选区仍在');

    console.log('--- 近义：打开近义词浮层 ---');
    await selectWord();
    await showPillAgain();
    await app.click('#thesaurus-pill-syn');
    await app.waitFor('state.thesaurus.open === true', 5000, '近义词浮层打开');
    assert.strictEqual(await selectionText(), WORD, '打开近义浮层后选区仍在');
    await app.evaluate('hideThesaurus()');
    await sleep(150);

    console.log('--- 双击近义：浮层保持打开、选区不丢 ---');
    await showPillAgain();
    await app.click('#thesaurus-pill-syn');
    await app.click('#thesaurus-pill-syn');
    await sleep(250);
    const doubleClick = await app.evaluate(
      '({ open: state.thesaurus.open, selection: state.editor.getSelection().text })'
    );
    assert.strictEqual(doubleClick.open, true, '双击后近义浮层仍然打开');
    assert.strictEqual(doubleClick.selection, WORD, '双击后选区仍然存在');
    await app.evaluate('hideThesaurus()');
    await sleep(150);

    console.log('--- 纯数字：不显示近义，但可以存档 ---');
    await app.evaluate(`(() => {
      const text = window.activeTab().content;
      const from = text.indexOf('1927');
      if (from < 0) throw new Error('找不到数字测试词');
      state.editor.setSelection(from, from + 4);
    })()`);
    await sleep(250);
    pill = await pillState();
    assert.strictEqual(pill.pillHidden, false, '数字选区浮条可见');
    assert.strictEqual(pill.syn.hidden, true, '数字不显示近义');
    assert.strictEqual(pill.phrase.hidden, false, '数字可存常用词');
    assert.strictEqual(pill.archive.hidden, false, '数字可存入资料库');

    console.log('--- 英文界面：近义仍然可用（WordNet） ---');
    await app.evaluate(`(() => {
      const text = window.activeTab().content;
      const from = text.indexOf('happy');
      if (from < 0) throw new Error('找不到英文测试词');
      state.editor.setSelection(from, from + 5);
    })()`);
    await sleep(200);
    await app.evaluate("(async () => { await applyLanguage('en', { persist: false }); updateThesaurusPill(state.editor.getSelection()); })()");
    await sleep(300);
    pill = await pillState();
    assert.strictEqual(pill.pillHidden, false, '英文界面浮条仍可见');
    assert.strictEqual(pill.syn.hidden, false, '英文界面保留近义（WordNet）');
    assert.strictEqual(pill.phrase.hidden, false, '英文界面保留存常用词');
    assert.strictEqual(pill.archive.hidden, false, '英文界面保留存入资料库');
    assert.strictEqual(pill.phrase.text, 'Save word', '英文按钮已翻译');
    assert.strictEqual(pill.syn.text.replace('✦', '').trim(), 'Synonyms', '英文“近义”翻译');
    const enTermEditor = await app.evaluate(`(() => {
      const badge = document.querySelector('#library-list .term-card.editing .term-scope-badge');
      return {
        docName: document.querySelector('#term-scope-document-name').textContent,
        volumeName: document.querySelector('#term-scope-volume-name').textContent,
        workspaceName: document.querySelector('#term-scope-workspace-name').textContent,
        docLabel: document.querySelector('.term-scope-option[data-scope="document"] .term-scope-label').textContent,
        volumeLabel: document.querySelector('.term-scope-option[data-scope="volume"] .term-scope-label').textContent,
        workspaceLabel: document.querySelector('.term-scope-option[data-scope="workspace"] .term-scope-label').textContent,
        badge: badge?.textContent || '',
        badgeTitle: badge?.title || '',
      };
    })()`);
    assert.strictEqual(enTermEditor.docLabel, "This document's term", '英文文档范围标签已翻译');
    assert.strictEqual(enTermEditor.volumeLabel, "This volume's term", '英文卷宗范围标签已翻译');
    assert.strictEqual(enTermEditor.workspaceLabel, "This workspace's term", '英文工作区范围标签已翻译');
    assert.strictEqual(enTermEditor.docName, '词条测试章', '英文界面文档名原样显示');
    assert.strictEqual(enTermEditor.volumeName, '第一卷', '英文界面分卷名原样显示');
    assert.strictEqual(enTermEditor.workspaceName, '词条浮条检查', '英文界面工作区名原样显示');
    assert.strictEqual(enTermEditor.badge, 'This document · 词条测试章', '英文词条范围徽标保留原名');
    assert.strictEqual(enTermEditor.badgeTitle, 'This document · 词条测试章', '英文词条范围徽标提示保留原名');
    await app.click('#thesaurus-pill-syn');
    await app.waitFor(
      "state.thesaurus.open === true && (state.thesaurus.result?.synonyms?.length || 0) > 0",
      8000,
      '英文近义词结果'
    );
    const englishResult = await app.evaluate(`(() => ({
      language: state.thesaurus.result.language,
      words: state.thesaurus.result.synonyms.slice(0, 5).map((item) => item.text),
      selection: state.editor.getSelection().text,
    }))()`);
    assert.strictEqual(englishResult.language, 'en', '英文查询识别为英文');
    assert(englishResult.words.length > 0, '英文近义词非空');
    assert.strictEqual(englishResult.selection, 'happy', '英文查询后选区仍在');
    await app.evaluate('hideThesaurus()');
    await sleep(150);
    await app.evaluate("(async () => { await applyLanguage('zh-CN', { persist: false }); })()");
    await sleep(250);

    console.log('--- 关闭浮动近义设置：只隐藏近义 ---');
    await app.evaluate(`(() => {
      state.settings.thesaurus.floating = false;
      updateThesaurusPill(state.editor.getSelection());
    })()`);
    await sleep(150);
    pill = await pillState();
    assert.strictEqual(pill.syn.hidden, true, '关闭设置后隐藏近义');
    assert.strictEqual(pill.phrase.hidden, false, '关闭设置后仍显示存常用词');
    assert.strictEqual(pill.archive.hidden, false, '关闭设置后仍显示存入资料库');
    await app.evaluate('state.settings.thesaurus.floating = true');

    assert.deepStrictEqual(app.errors, [], `渲染层异常：${app.errors.join('\n')}`);
    console.log('ENTRY PILL UI TESTS PASSED');
  } finally {
    if (app) await app.close();
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch (_) {
      
    }
  }
})().catch((err) => {
  console.error('ENTRY PILL UI TEST FAILED', err);
  process.exit(1);
});
