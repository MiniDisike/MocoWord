'use strict';

const fs = require('fs');
const path = require('path');

async function main() {
  const action = process.argv[2] || 'eval';
  const expression = process.argv[3] || 'document.title';
  const outFile = process.argv[4] || path.join(process.cwd(), 'test', 'shot.png');
  const port = process.env.CDP_PORT || '9222';
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = pages.find((p) => p.type === 'page');
  if (!page) throw new Error('No page found');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const logs = [];

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const callId = ++id;
      pending.set(callId, { resolve, reject });
      ws.send(JSON.stringify({ id: callId, method, params }));
    });
  }

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) p.reject(new Error(JSON.stringify(data.error)));
      else p.resolve(data.result);
      return;
    }
    if (data.method === 'Runtime.consoleAPICalled') {
      logs.push(`${data.params.type}: ${data.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (data.method === 'Runtime.exceptionThrown') {
      logs.push(`EXCEPTION: ${data.params.exceptionDetails.text} ${data.params.exceptionDetails.exception?.description || ''}`);
    }
    if (data.method === 'Log.entryAdded') {
      logs.push(`${data.params.entry.level}: ${data.params.entry.text}`);
    }
  };

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  try {
    if (action === 'screenshot') {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
      console.log(`saved ${outFile}`);
    } else if (action === 'click') {
      const result = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(expression)}); if (!el) return 'not found'; el.click(); return 'clicked'; })()`,
        returnByValue: true,
        awaitPromise: true,
      });
      console.log(result.result?.value);
      await new Promise((r) => setTimeout(r, 1200));
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
      console.log(`saved ${outFile}`);
    } else if (action === 'shot') {
      await new Promise((r) => setTimeout(r, 600));
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
      console.log(`saved ${outFile}`);
    } else {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      console.log(JSON.stringify(result.result, null, 2));
    }
  } finally {
    if (logs.length) console.error('--- console ---\n' + logs.join('\n'));
    ws.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
