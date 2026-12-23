'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { buildHtml } = require('../main/export');

app.whenReady().then(async () => {
  try {
    const docs = [
      { title: '第一章', content: '# 第一章 灯下\n\n“你好。”沈砚说。\n\n' + '这是一段测试文字。'.repeat(200) },
      { title: '第二章', content: '# 第二章 渡口\n\n第二段。\n' },
    ];
    const html = await buildHtml('PDF 测试书', 'MoCoWord', docs);
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, javascript: false },
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { marginType: 'none' },
    });
    fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'out', 'test.pdf'), pdf);
    console.log('PDF TEST PASSED', pdf.length);
    win.destroy();
  } catch (err) {
    console.error('PDF TEST FAILED', err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
