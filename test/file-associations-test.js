'use strict';

const assert = require('assert');
const { buildPlan, GROUPS } = require('../main/file-associations');

const totalExts = Object.values(GROUPS).reduce((sum, group) => sum + group.exts.length, 0);


let plan = buildPlan({ md: true });
assert.strictEqual(plan.anyEnabled, true);
assert.strictEqual(plan.enabledExts.get('.md'), 'Moke.Markdown');
assert.ok(plan.disabledExts.some((item) => item.ext === '.txt'));
assert.ok(plan.disabledExts.some((item) => item.ext === '.js'));


plan = buildPlan({});
assert.strictEqual(plan.anyEnabled, false);
assert.strictEqual(plan.activeProgIds.length, 0);
assert.strictEqual(plan.disabledExts.length, totalExts);


plan = buildPlan({ code: true });
assert.strictEqual(plan.enabledExts.get('.js'), 'Moke.Code');
assert.strictEqual(plan.enabledExts.get('.json'), 'Moke.Code');
assert.ok(plan.activeProgIds.includes('Moke.Code'));
assert.ok(!plan.activeProgIds.includes('Moke.Markdown'));


plan = buildPlan({ md: true, markdown: true });
assert.deepStrictEqual(plan.activeProgIds, ['Moke.Markdown']);


plan = buildPlan({ txt: true });
assert.strictEqual(plan.enabledExts.get('.txt'), 'Moke.Text');


plan = buildPlan({ docx: true });
assert.strictEqual(plan.enabledExts.get('.docx'), 'Moke.Word');

console.log('file associations OK');
