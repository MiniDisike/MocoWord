'use strict';


const { parentPort } = process;
const { KeyBrokerCore } = require('./key-broker-core');

if (parentPort) {
  const core = new KeyBrokerCore();
  parentPort.on('message', (event) => {
    const msg = event && event.data !== undefined ? event.data : event;
    if (!msg || !msg.id) return;
    try {
      const result = core.dispatch(msg.op, msg.payload || {});
      parentPort.postMessage({ id: msg.id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        error: { code: err && err.code ? String(err.code) : 'key-error', message: err && err.message ? String(err.message) : String(err) },
      });
    }
  });
}
