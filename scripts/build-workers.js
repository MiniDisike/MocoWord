'use strict';


const { build } = require('esbuild');
const path = require('path');

build({
  entryPoints: [path.join(__dirname, '..', 'main', 'text-worker.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: path.join(__dirname, '..', 'main', 'text-worker.bundle.js'),
  logLevel: 'warning',
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
