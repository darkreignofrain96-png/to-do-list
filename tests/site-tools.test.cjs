const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const appSource = readFileSync(join(__dirname, '..', 'app.js'), 'utf8').replace(/\r?\ninit\(\);/, '\n');
const toolsSource = readFileSync(join(__dirname, '..', 'site-tools.js'), 'utf8');

async function setup({ supported = true, saved = true } = {}) {
  const storage = new Map();
  const elements = new Map();
  const registered = new Map();
  const context = vm.createContext({
    crypto: webcrypto, URL, console,
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    window: { location: { origin: 'http://127.0.0.1:8766', hostname: '127.0.0.1' } },
    document: {
      modelContext: supported ? { registerTool: (tool) => registered.set(tool.name, tool) } : undefined,
      querySelector: (key) => {
        if (key === 'dialog[open]') return null;
        if (!elements.has(key)) elements.set(key, { textContent: '', hidden: false });
        return elements.get(key);
      },
      querySelectorAll: () => [],
    },
    setTimeout: () => 1, clearTimeout: () => {},
  });
  const run = (code) => vm.runInContext(code, context);
  run(appSource);
  run(`render = () => {};
    state = normalizeState({ selectedDate: '2026-11-04', tasks: [],
      projects: [{ id: 'p1', name: 'Launch' }], routines: [{ id: 'r1', title: 'Walk' }] });
    if (${saved}) saveState();`);
  await run(toolsSource);
  const call = async (name, input = {}) => JSON.parse(JSON.stringify(await registered.get(name).execute(input)));
  const read = () => call('todo_get_overview');
  const change = async (name, input) => call(name, { revision: (await read()).revision, ...input });
  return { run, registered, call, read, change, storage };
}

test('site tools are optional and register seven narrow operations when supported', async () => {
  assert.equal((await setup({ supported: false })).registered.size, 0);
  const { registered } = await setup();
  assert.equal(registered.size, 7);
  assert.equal(registered.get('todo_get_overview').annotations.readOnlyHint, true);
  assert.equal(registered.get('todo_add_task').annotations.readOnlyHint, false);
  for (const tool of registered.values()) assert.equal(tool.inputSchema.additionalProperties, false);
});

test('read distinguishes sample data and never exposes GAS credentials', async () => {
  const { run, read, change } = await setup({ saved: false });
  run(`gasConfig.url = 'https://script.google.com/macros/s/private-deployment/exec';`);
  const result = await read();
  assert.equal(result.dataSource, 'unsaved_sample_data');
  assert.equal(JSON.stringify(result).includes('private-deployment'), false);
  assert.equal((await change('todo_add_task', { title: 'New task' })).code, 'NO_SAVED_DATA');
});

test('add defaults to q1/today, persists, and an identical retry cannot duplicate it', async () => {
  const { run, call, read } = await setup();
  const request = { revision: (await read()).revision, title: '  Draft outline  ', projectId: 'p1' };
  const result = await call('todo_add_task', request);
  assert.equal(result.ok, true);
  assert.equal(result.tasks[0].title, 'Draft outline');
  assert.equal(result.tasks[0].quadrant, 'q1');
  assert.equal(result.tasks[0].inToday, true);
  assert.equal(result.saving.localSaved, true);
  assert.equal(result.saving.cloudConfirmed, false);
  assert.equal((await call('todo_add_task', request)).code, 'CONFLICT');
  run('state = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));');
  assert.equal((await read()).tasks.length, 1);
});

test('pending human edits invalidate old revisions and are not overwritten', async () => {
  const { run, call, read, change } = await setup();
  const added = await change('todo_add_task', { title: 'Draft' });
  const taskId = added.tasks[0].id;
  const revision = (await read()).revision;
  run(`state.tasks[0].nextAction = 'Typed by user'; scheduleSave();`);
  const result = await call('todo_update_task', { revision, taskId, patch: { nextAction: 'Agent edit' } });
  assert.equal(result.code, 'CONFLICT');
  assert.equal((await read()).tasks[0].nextAction, 'Typed by user');
  assert.equal(run('JSON.parse(localStorage.getItem(STORAGE_KEY)).tasks[0].nextAction'), 'Typed by user');
});

test('invalid values and unknown fields never partially apply a patch', async () => {
  const { read, change } = await setup();
  const added = await change('todo_add_task', { title: 'Keep original' });
  const taskId = added.tasks[0].id;
  for (const patch of [
    { title: 'Changed', quadrant: 'q5' }, { title: ' ' }, { projectId: 'missing' },
    { dueDate: '2026-02-31' }, { dueDate: '2026-13-01' }, { dueDate: '2026-11-01' },
    { estimateMinutes: -10 }, { estimateMinutes: '30' }, { status: 'finished' },
    { focusDates: [] }, { notes: 'unsupported' }, {},
  ]) {
    assert.equal((await change('todo_update_task', { taskId, patch })).ok, false);
    assert.equal((await read()).tasks[0].title, 'Keep original');
  }
});

test('quadrant, completion and reopen updates share existing task semantics', async () => {
  const { run, change } = await setup();
  const added = await change('todo_add_task', { title: 'Finish draft' });
  const taskId = added.tasks[0].id;
  let result = await change('todo_update_task', { taskId, patch: { quadrant: 'q2', status: '\u9032\u884c\u4e2d', nextAction: 'Open document' } });
  assert.equal(result.tasks[0].progress, 0);
  assert.equal(run('state.tasks[0].urgent'), false);
  assert.equal(run('state.tasks[0].important'), true);
  result = await change('todo_update_task', { taskId, patch: { status: '\u5b8c\u4e86' } });
  assert.equal(result.tasks[0].completedAt, '2026-11-04');
  assert.equal(result.tasks[0].inToday, false);
  assert.equal(result.tasks[0].progress, 1);
  result = await change('todo_update_task', { taskId, patch: { status: '\u672a\u7740\u624b' } });
  assert.equal(result.tasks[0].completedAt, '');
  assert.equal(result.tasks[0].progress, 0);
  assert.equal(result.tasks[0].inToday, true);
});

test('today removal preserves the task and carryover selection/dismissal', async () => {
  const { run, change } = await setup();
  const added = await change('todo_add_task', { title: 'Carry over' });
  const taskId = added.tasks[0].id;
  run(`state.selectedDate = '2026-11-05';`);
  let result = await change('todo_set_today', { taskId, inToday: false });
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].inToday, false);
  assert.equal(run(`getFocusTasks('2026-11-04').length`), 1);
  assert.equal(run(`getFocusTasks('2026-11-06').length`), 0);
  result = await change('todo_set_today', { taskId, inToday: true });
  assert.equal(result.tasks[0].inToday, true);
  assert.equal(run(`getFocusTasks('2026-11-06').length`), 1);
});

test('reordering requires exact group membership and carries forward', async () => {
  const { run, read, change } = await setup();
  await change('todo_add_task', { title: 'Urgent', quadrant: 'q1' });
  await change('todo_add_task', { title: 'Important one', quadrant: 'q2' });
  await change('todo_add_task', { title: 'Important two', quadrant: 'q2' });
  const q2 = (await read()).tasks.filter((task) => task.quadrant === 'q2').map((task) => task.id);
  assert.equal((await change('todo_reorder_today', { group: 'q2', taskIds: [q2[0], q2[0]] })).ok, false);
  assert.equal((await change('todo_reorder_today', { group: 'q1', taskIds: q2 })).ok, false);
  assert.equal((await change('todo_reorder_today', { group: 'q2', taskIds: q2 })).ok, true);
  run(`state.selectedDate = '2026-11-05';`);
  assert.deepEqual((await read()).todayTaskIds.slice(1), q2);
});

test('routines and monthly goal survive reload and spreadsheet roundtrip', async () => {
  const { run, read, change } = await setup();
  await change('todo_set_routine_done', { routineId: 'r1', done: true });
  await change('todo_set_monthly_goal', { goal: 'Finish launch' });
  run(`state = stateFromWorkbookRows(buildSheetData()); state.selectedDate = '2026-11-05';`);
  let result = await read();
  assert.equal(result.monthlyGoal, 'Finish launch');
  assert.equal(result.routines[0].done, false);
  await change('todo_set_routine_done', { routineId: 'r1', done: true });
  result = await read();
  assert.equal(result.routines[0].streak, 2);
  await change('todo_set_routine_done', { routineId: 'r1', done: false });
  assert.equal(run(`isRoutineDone('r1', '2026-11-04')`), true);
});

test('writes report storage failure and cannot duplicate a failed add on retry', async () => {
  const { run, call, read } = await setup();
  const request = { revision: (await read()).revision, title: 'Unsaved task' };
  run(`localStorage.setItem = () => { throw new Error('full'); };`);
  const result = await call('todo_add_task', request);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SAVE_FAILED');
  assert.equal(result.saving.localSaved, false);
  assert.equal(result.saving.cloudConfirmed, false);
  assert.equal((await call('todo_add_task', request)).code, 'CONFLICT');
  assert.equal((await read()).tasks.length, 1);
});

test('tools await initial loading and block edits while a dialog is open', async () => {
  const { run, read, change } = await setup();
  run(`let finishSync; initialSyncReady = new Promise(resolve => { finishSync = resolve; });`);
  let finished = false;
  const pending = read().then((value) => { finished = true; return value; });
  await Promise.resolve();
  assert.equal(finished, false);
  run(`state.monthlyGoals['2026-11'] = 'Loaded goal'; finishSync();`);
  assert.equal((await pending).monthlyGoal, 'Loaded goal');
  run(`const originalQuery = document.querySelector; document.querySelector = key => key === 'dialog[open]' ? {} : originalQuery(key);`);
  assert.equal((await change('todo_add_task', { title: 'Blocked' })).code, 'EDITOR_OPEN');
});
