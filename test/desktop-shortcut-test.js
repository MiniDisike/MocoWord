'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const shortcut = require('../main/desktop-shortcut');

(async () => {
  if (process.platform !== 'win32') {
    console.log('desktop shortcut skipped (not win32)');
    return;
  }
  const base = path.join(os.tmpdir(), `moco-shortcut-test-${Date.now()}`);
  const desktop = path.join(base, 'desktop');
  const userData = path.join(base, 'user-data');
  fs.mkdirSync(desktop, { recursive: true });
  const app = {
    isPackaged: true,
    getPath: (name) => ({ desktop, userData, exe: process.execPath }[name]),
    getName: () => 'MoCoWord测试',
  };
  const lnk = shortcut.shortcutPath(desktop, 'MoCoWord测试');

  let result = await shortcut.ensure(app);
  assert.strictEqual(result.created, true, JSON.stringify(result));
  assert.ok(fs.existsSync(lnk), 'shortcut should be created on first launch');
  assert.ok(shortcut.hasMarker(userData));

  result = await shortcut.ensure(app);
  assert.strictEqual(result.skipped, 'already-handled');

  fs.unlinkSync(lnk);
  result = await shortcut.ensure(app);
  assert.strictEqual(result.skipped, 'already-handled');
  assert.ok(!fs.existsSync(lnk), 'shortcut must not be recreated after the user deletes it');

  fs.rmSync(base, { recursive: true, force: true });
  console.log('desktop shortcut OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
