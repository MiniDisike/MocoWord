'use strict';



const fs = require('fs');
const path = require('path');
const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options } = require('@electron/fuses');

function resolveExe(target) {
  const resolved = path.resolve(target);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    const candidates = fs.readdirSync(resolved).filter((name) => name.toLowerCase().endsWith('.exe'));
    const preferred = candidates.find((name) => !/electron\.exe$/i.test(name)) || candidates[0];
    if (preferred) return path.join(resolved, preferred);
  }
  throw new Error(`找不到应用可执行文件：${target}`);
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const target = args.find((arg) => !arg.startsWith('--'));
  if (!target) {
    console.error('用法：node scripts/apply-fuses.js [--check] <exe 或应用目录>');
    process.exit(1);
  }
  const exe = resolveExe(target);
  if (checkOnly) {
    const wire = await getCurrentFuseWire(exe);
    const out = {};
    for (const [name, index] of Object.entries(FuseV1Options)) {
      out[name] = wire[index];
    }
    console.log(JSON.stringify({ exe, fuses: out }, null, 2));
    return;
  }
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  console.log(`fuses applied: ${exe}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[apply-fuses]', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { resolveExe };
