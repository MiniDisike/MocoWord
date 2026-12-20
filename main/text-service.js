'use strict';

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');




function loadWorkerSource() {
  const bundled = path.join(__dirname, 'text-worker.bundle.js');
  try {
    return fs.readFileSync(bundled, 'utf8');
  } catch (_) {
    return null;
  }
}
const WORKER_SOURCE = loadWorkerSource();

function normalizeJob(payload = {}) {
  const action = payload.action === 'replace' ? 'replace' : 'find';
  const text = String(payload.text === undefined || payload.text === null ? '' : payload.text);
  const query = String(payload.query === undefined || payload.query === null ? '' : payload.query);
  if (!query) {
    const err = new Error('查找内容不能为空');
    err.code = 'empty-query';
    throw err;
  }
  const mode = payload.mode === 'regex' ? 'regex' : 'literal';
  const replacement = String(
    payload.replacement === undefined || payload.replacement === null ? '' : payload.replacement
  );
  return {
    action,
    text,
    query,
    mode,
    caseSensitive: payload.caseSensitive === true,
    replacement,
    limit: Number(payload.limit) || 20000,
    previewLimit: Number(payload.previewLimit) || (action === 'replace' ? 30 : 50),
  };
}


function runTextJob(payload, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    let job;
    try {
      job = normalizeJob(payload);
    } catch (err) {
      resolve({ error: err.code || 'error', message: err.message });
      return;
    }
    let worker;
    try {
      worker = WORKER_SOURCE
        ? new Worker(WORKER_SOURCE, {
            eval: true,
            workerData: job,
            resourceLimits: { maxOldGenerationSizeMb: 1024 },
          })
        : new Worker(path.join(__dirname, 'text-worker.js'), {
            workerData: job,
            resourceLimits: { maxOldGenerationSizeMb: 1024 },
          });
    } catch (err) {
      resolve({ error: 'worker-unavailable', message: `正则执行线程不可用：${err.message}` });
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        worker.terminate();
      } catch (_) {
        
      }
      resolve(value);
    };
    timer = setTimeout(() => {
      finish({
        error: 'timeout',
        message: `正则执行超过 ${(timeoutMs / 1000).toFixed(1)} 秒，已中止；原文未改变。请简化表达式或缩小范围。`,
      });
    }, Math.max(100, Number(timeoutMs) || 1500));
    worker.once('message', (message) => {
      if (!message || message.ok !== true) {
        const error = message?.error || {};
        finish({
          error: error.code || 'error',
          message: error.message || '正则执行失败',
          total: error.total,
          limit: error.limit,
        });
        return;
      }
      finish({ ok: true, ...message.result });
    });
    worker.once('error', (err) => {
      finish({ error: err.code || 'worker-error', message: err.message || String(err) });
    });
    worker.once('exit', (code) => {
      if (!settled) {
        finish({ error: 'worker-exit', message: `正则执行线程异常结束（${code}）` });
      }
    });
  });
}

module.exports = { runTextJob, normalizeJob };
