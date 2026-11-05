const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = readFileSync(join(__dirname, '..', 'app.js'), 'utf8').replace(/\r?\ninit\(\);/, '\n');

function app() {
  const storage = new Map();
  const elements = new Map();
  const context = vm.createContext({
    crypto: webcrypto, URL, console,
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    window: { location: { origin: 'http://127.0.0.1:8766', hostname: '127.0.0.1' } },
    document: {
      querySelector: (key) => {
        if (!elements.has(key)) elements.set(key, { textContent: '', hidden: false });
        return elements.get(key);
      },
      querySelectorAll: () => [],
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  vm.runInContext(source, context);
  const run = (code) => vm.runInContext(code, context);
  run(`render = () => {};
    state = normalizeState({ selectedDate: '2026-09-21', tasks: [], projects: [], routines: [] });
    function seed(id, quadrant = 'q1', date = '2026-09-21') {
      const task = normalizeTask({id, title: id, quadrant, focusDates: [date], estimateMinutes: 30});
      state.tasks.push(task); appendFocusTaskOrder(task, date); return task;
    }`);
  const json = (code) => JSON.parse(run(`JSON.stringify(${code})`));
  return { run, json, storage };
}

test('completion remains visible and survives saving, loading and undo', () => {
  const { run, json } = app();
  run(`seed('first'); setTaskDone('first', true); state = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));`);
  assert.equal(run('getFocusTasks().length'), 0);
  assert.equal(run('completedTasksForDate().length'), 1);
  assert.equal(run(`completedTasksForDate('2026-09-22').length`), 0);
  run('undoAction();');
  assert.equal(run('getFocusTasks().length'), 1);
  assert.equal(json('state.tasks[0]').status, '\u672a\u7740\u624b');
});

test('priority changes stay in their quadrant and carry into the following day', () => {
  const { run, json } = app();
  run(`seed('q1-a'); seed('q1-b'); seed('q2-a', 'q2'); seed('q2-b', 'q2'); moveFocusTask('q2-b', -1); state = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY))); state.selectedDate = '2026-09-22';`);
  assert.deepEqual(json(`getFocusTaskGroupTasks('q1').map(task => task.id)`), ['q1-a', 'q1-b']);
  assert.deepEqual(json(`getFocusTaskGroupTasks('q2').map(task => task.id)`), ['q2-b', 'q2-a']);
});

test('removal, undo, and explicit future selection preserve carryover rules', () => {
  const { run } = app();
  run(`seed('first', 'q1', '2026-09-20'); removeTaskFromToday('first');`);
  assert.equal(run(`getFocusTasks('2026-09-22').length`), 0);
  assert.equal(run(`getFocusTasks('2026-09-20').length`), 1);
  run('undoAction();');
  assert.equal(run(`getFocusTasks('2026-09-22').length`), 1);
  run(`removeTaskFromToday('first'); state.selectedDate = '2026-09-23'; addTaskToToday('first');`);
  assert.equal(run(`getFocusTasks('2026-09-22').length`), 0);
  assert.equal(run(`getFocusTasks('2026-09-24').length`), 1);
});

test('starting a task selects it without inventing progress and skips paused work', () => {
  const { run } = app();
  run(`seed('urgent'); seed('important', 'q2'); startTask('important');`);
  assert.equal(run('getNextTask().id'), 'important');
  assert.equal(run(`findTask('important').progress`), 0);
  run(`findTask('important').status = '\u4fdd\u7559';`);
  assert.equal(run('getNextTask().id'), 'urgent');
});

test('next action, goals, routine history and completion round-trip through spreadsheet and GAS state', () => {
  const { run, json } = app();
  run(`seed('first'); state.tasks[0].nextAction = 'Open the document';
    state.monthlyGoals['2026-09'] = 'Finish launch';
    state.routines = [normalizeRoutine({id:'r1', title:'Walk'})];
    state.routineLog['2026-09-21'] = {r1: '\u5b8c\u4e86'};
    getReview('2026-09-21').mainGoal = 'Write the outline';
    setTaskDone('first', true);
    const gasCopy = normalizeGasState({state: JSON.parse(JSON.stringify(state))});
    const workbookCopy = stateFromWorkbookRows(buildSheetData());`);
  for (const target of ['gasCopy', 'workbookCopy']) {
    assert.equal(run(`${target}.tasks[0].nextAction`), 'Open the document');
    assert.equal(run(`${target}.tasks[0].completedAt`), '2026-09-21');
    assert.equal(run(`${target}.monthlyGoals['2026-09']`), 'Finish launch');
    assert.deepEqual(json(`${target}.routineLog`), {'2026-09-21': {r1:'\u5b8c\u4e86'}});
    assert.equal(run(`${target}.dailyReviews['2026-09-21'].mainGoal`), 'Write the outline');
  }
});

test('pending typed text is saved before an automatic remote-load decision', () => {
  const { run } = app();
  run(`seed('first'); saveState();
    const remote = normalizeState(JSON.parse(JSON.stringify(state)));
    state.tasks[0].nextAction = 'Just typed'; scheduleSave();
    applyAutomaticGasLoad(remote, '2020-01-01T00:00:00.000Z');`);
  assert.equal(run(`findTask('first').nextAction`), 'Just typed');
  assert.equal(run(`JSON.parse(localStorage.getItem(STORAGE_KEY)).tasks[0].nextAction`), 'Just typed');
});

test('remaining time handles partial progress, unset and invalid estimates', () => {
  const { run } = app();
  assert.equal(run('remainingMinutes({estimateMinutes:60, progress:0.25})'), 45);
  assert.equal(run('remainingMinutes({estimateMinutes:0, progress:0})'), 0);
  assert.equal(run('remainingMinutes({estimateMinutes:-30, progress:0})'), 0);
  assert.equal(run('remainingMinutes({estimateMinutes:30, progress:1})'), 0);
});

test('storage failure never reports success', () => {
  const { run } = app();
  run(`seed('first'); localStorage.setItem = () => { throw new Error('full'); }; setTaskDone('first', true);`);
  assert.match(run(`document.querySelector('#saveStatus').textContent`), /\u4fdd\u5b58\u306b\u5931\u6557/);
  assert.match(run(`document.querySelector('#actionNoticeText').textContent`), /\u4fdd\u5b58\u3067\u304d\u307e\u305b\u3093/);
});
