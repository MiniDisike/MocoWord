'use strict';

const { parentPort, workerData } = require('worker_threads');
const tools = require('../shared/text-tools');

try {
  const action = workerData?.action === 'replace' ? 'replace' : 'find';
  const result =
    action === 'replace'
      ? tools.replaceAll(workerData.text, workerData)
      : tools.findMatches(workerData.text, workerData);
  parentPort.postMessage({ ok: true, result });
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: {
      code: err.code || 'error',
      message: err.message || String(err),
      total: err.total,
      limit: err.limit,
    },
  });
}
