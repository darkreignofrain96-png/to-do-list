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

test('adventure chapters have one current node and stable five-level boundaries', () => {
  const { run, json } = app();
  for (const level of [1, 5, 6, 10, 11, 25, 26, 1001]) {
    const stage = json(`adventureStage(${level})`);
    assert.equal(stage.steps.length, 5);
    assert.equal(stage.steps.filter(step => step.current).length, 1);
    assert.equal(stage.steps.find(step => step.current).level, level);
    assert.equal(stage.next, stage.start + 5);
    assert.ok(stage.name);
  }
  assert.equal(run('adventureStage(Infinity).start'), 1);
  assert.equal(run('adventureStage(-10).start'), 1);
});

test('execution history separates tasks and routine logs without inferring missing completion dates', () => {
  const { run, json } = app();
  run(`seed('dated','q2'); seed('undated'); seed('future'); seed('open');
    Object.assign(findTask('dated'),{status:'完了',completedAt:'2026-09-20'});
    Object.assign(findTask('undated'),{status:'完了',dueDate:'2026-09-21'});
    Object.assign(findTask('future'),{status:'完了',completedAt:'2999-01-01'});
    state.routines=[normalizeRoutine({id:'r1',title:'Read'})];
    state.routineLog={'2026-09-20':{r1:'完了',removed:'完了'},'2026-09-21':{r1:'未完了'},'2999-01-01':{r1:'完了'}};`);
  const records = json(`executionRecords('2026-09-21')`);
  assert.equal(records.length, 4);
  assert.equal(records.find(record => record.key === 'task:undated').date, '');
  assert.equal(records.find(record => record.key === 'task:dated').xp, 30);
  assert.equal(records.filter(record => record.type === 'routine').length, 2);
  assert.equal(records.find(record => record.key.includes(':removed')).title, '削除済みの日課');
  assert.equal(records.reduce((sum, record) => sum + record.xp, 0), 60);
});

test('calendar has correct leap days, Monday offsets and month boundaries', () => {
  const { run, json } = app();
  const records = [{date:'2024-02-29',type:'task',quadrant:'q2',xp:30}, {date:'2024-03-01',type:'routine',xp:5}, {date:'',type:'task',xp:20}];
  const month = json(`executionMonth('2024-02', ${JSON.stringify(records)})`);
  assert.equal(month.days.length, 29);
  assert.equal(month.offset, 3);
  assert.equal(month.tasks, 1);
  assert.equal(month.q2, 1);
  assert.equal(month.routines, 0);
  assert.equal(month.xp, 30);
  assert.equal(month.activeDays, 1);
  assert.equal(run(`executionMonth('2026-02', []).days.length`), 28);
  assert.equal(run(`validHistoryDate('2026-02-29')`), false);
  assert.throws(() => run(`executionMonth('2026-13', [])`));
});

test('completion undo and routine undo immediately remove their history and reward', () => {
  const { run } = app();
  run(`seed('task'); setTaskDone('task',true); state.routineLog[state.selectedDate]={r1:'完了'};`);
  assert.equal(run(`executionRecords().length`), 2);
  run(`setTaskDone('task',false); state.routineLog[state.selectedDate].r1='未完了';`);
  assert.equal(run(`executionRecords().length`), 0);
  assert.equal(run(`document.querySelector('#questReward').hidden`), true);
});

test('historical planner goals and daily reviews are read without migrating or duplicating data', () => {
  const { run, json } = app();
  run(`state.monthlyGoals={'2026-07':'Past goal','2026-08':''};
    state.dailyReviews={'2026-07-08':{mainGoal:'Daily priority',reviewDone:'Finished',reviewGap:'',reviewNext:''},'2026-08-01':{mainGoal:''},'bad':{mainGoal:'Ignore'}};
    savePlannerPlan({name:'Purpose',annual:'Year',monthly:'Month',weekly:'Week'});`);
  const before = json('state');
  const records = json('plannerSavedRecords()');
  assert.equal(records.length, 6);
  assert.ok(records.some(record => record.month === '2026-07' && record.text === 'Past goal'));
  assert.ok(records.some(record => record.type === '日次記録' && record.text === 'Daily priority'));
  assert.deepEqual(json('state'), before);
  assert.deepEqual(json('plannerSavedRecords()'), records);
});

test('planner initial selection remembers a valid project and prefers stored plans over blank forms', () => {
  const { run } = app();
  run(`state.projects.push(normalizeProject({id:'old',name:'Existing purpose'})); const p=savePlannerPlan({name:'Stored plan'});`);
  assert.equal(run(`initialPlannerProjectId(state.projects, 'old')`), 'old');
  assert.equal(run(`initialPlannerProjectId(state.projects, 'deleted')`), run('p.id'));
  assert.equal(run(`initialPlannerProjectId([], '')`), '');
});

test('execution and planner histories survive GAS and workbook round trips with no side effects', () => {
  const { run, json } = app();
  run(`seed('task','q2'); setTaskDone('task',true);
    state.routines=[normalizeRoutine({id:'r',title:'Routine'})]; state.routineLog[state.selectedDate]={r:'完了'};
    state.monthlyGoals={'2026-09':'Goal'}; getReview(state.selectedDate).reviewDone='Done';
    const recordsBefore=executionRecords(); const plansBefore=plannerSavedRecords();
    const gasCopy=normalizeGasState({state:JSON.parse(JSON.stringify(state))});
    const sheetCopy=stateFromWorkbookRows(buildSheetData());`);
  for (const target of ['gasCopy', 'sheetCopy']) {
    run(`state=${target};`);
    assert.deepEqual(json('executionRecords()'), json('recordsBefore'));
    assert.deepEqual(json('plannerSavedRecords()'), json('plansBefore'));
  }
});

test('mobile quick entry validates input and retries do not duplicate a failed save', () => {
  const { run } = app();
  assert.equal(run(`quickEntry({title:'  ', quadrant:'q1'})`), null);
  assert.equal(run(`quickEntry({title:'Test', quadrant:'q9'})`), null);
  run(`const input = {title:'  First step  ', quadrant:'q1', inToday:true, estimateMinutes:15, projectId:'missing'};
    const first = quickEntry(input);
    localStorage.setItem = () => { throw new Error('quota'); };
    saveState(); quickEntry(input, first.id);`);
  assert.equal(run('state.tasks.length'), 1);
  assert.equal(run('state.tasks[0].title'), 'First step');
  assert.equal(run('state.tasks[0].projectId'), '');
  assert.equal(run('getFocusTasks().length'), 1);
});

test('planner preserves legacy notes and unknown metadata through edits', () => {
  const { run, json } = app();
  run(`state.projects.push(normalizeProject({id:'p1',name:'Existing',notes:'Original notes'}));
    const input = {projectId:'p1',name:'My purpose',purpose:'Why',vision:'Future',monthly:'September',weekly:'This week'};
    savePlannerPlan(input);
    const saved = readPlannerNotes(state.projects[0].notes);
    saved.futureMetadata = {keep:true}; saved.plan.extra = 'keep';
    state.projects[0].notes = PLANNER_PREFIX + JSON.stringify(saved);
    savePlannerPlan({...input,vision:'New future'});`);
  const envelope = json('readPlannerNotes(state.projects[0].notes)');
  assert.equal(envelope.legacyNotes, 'Original notes');
  assert.equal(envelope.plan.extra, 'keep');
  assert.deepEqual(envelope.futureMetadata, {keep:true});
  assert.equal(envelope.plan.vision, 'New future');
  assert.equal(run('state.projects.length'), 1);
});

test('planner rejects malformed notes, missing projects and oversized content without mutation', () => {
  const { run, json } = app();
  run(`state.projects.push(normalizeProject({id:'p1',name:'Existing',notes:PLANNER_PREFIX + '{broken'}));`);
  const before = json('state');
  assert.throws(() => run(`savePlannerPlan({projectId:'p1',name:'Changed'})`));
  assert.throws(() => run(`savePlannerPlan({projectId:'missing',name:'Changed'})`));
  assert.throws(() => run(`savePlannerPlan({name:'Too large',vision:'x'.repeat(46000)})`));
  assert.deepEqual(json('state'), before);
});

test('planner monthly and Monday-based weekly goals do not overwrite other periods', () => {
  const { run, json } = app();
  run(`const p = savePlannerPlan({name:'Goal',monthly:'September',weekly:'Week one'});
    state.selectedDate='2026-10-01'; savePlannerPlan({projectId:p.id,name:'Goal',monthly:'October',weekly:'Week two'});`);
  const plan = json('readPlannerNotes(state.projects[0].notes).plan');
  assert.deepEqual(plan.monthlyGoals, {'2026-09':'September','2026-10':'October'});
  assert.deepEqual(plan.weeklyGoals, {'2026-09-21':'Week one','2026-09-28':'Week two'});
  assert.equal(run(`plannerWeek('2026-11-29')`), '2026-11-23');
  run(`savePlannerPlan({projectId:p.id,name:'Goal',annual:'This year'}); state.selectedDate='2027-01-01'; savePlannerPlan({projectId:p.id,name:'Goal',annual:'Next year'});`);
  assert.deepEqual(json('readPlannerNotes(p.notes).plan.annualGoals'), {'2026':'This year','2027':'Next year'});
});

test('planner action links project, q2 and today without duplicate creation or repeated rewards', () => {
  const { run } = app();
  run(`const input = {name:'Goal',firstAction:'Open the book',inToday:false,dueDate:'2026-10-01'};
    const p = savePlannerPlan(input); const t = createPlannerAction(p);
    savePlannerPlan({...input,projectId:p.id,inToday:true}); createPlannerAction(p);`);
  assert.equal(run('state.tasks.length'), 1);
  assert.equal(run('getFocusTasks().length'), 1);
  assert.equal(run('state.tasks[0].quadrant'), 'q2');
  assert.equal(run('state.tasks[0].projectId === state.projects[0].id'), true);
  assert.equal(run('state.tasks[0].dueDate'), '2026-10-01');
  run(`setTaskDone(t.id,true); createPlannerAction(p);`);
  assert.equal(run('gameProgress().totalXP'), 30);
  assert.equal(run('state.tasks.length'), 1);
  run(`savePlannerPlan({...input,projectId:p.id,firstAction:'Write a note'}); createPlannerAction(p);`);
  assert.equal(run('state.tasks.length'), 2);
});

test('planner and action identity round-trip through local, GAS and spreadsheet persistence', () => {
  const { run, json } = app();
  run(`const p = savePlannerPlan({name:'Goal',purpose:'Why',vision:'Future',firstAction:'Start',inToday:true,monthly:'Monthly',weekly:'Weekly'});
    createPlannerAction(p); saveState();
    const localCopy = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    const gasCopy = normalizeGasState({state:JSON.parse(JSON.stringify(state))});
    const sheetCopy = stateFromWorkbookRows(buildSheetData());`);
  for (const target of ['localCopy', 'gasCopy', 'sheetCopy']) {
    assert.equal(run(`${target}.projects[0].notes`), run('state.projects[0].notes'));
    assert.equal(run(`${target}.tasks[0].projectId`), run('state.projects[0].id'));
    assert.deepEqual(json(`${target}.tasks[0].focusDates`), ['2026-09-21']);
  }
  run(`state=sheetCopy; createPlannerAction(state.projects[0]);`);
  assert.equal(run('state.tasks.length'), 1);
});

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

test('daily priorities keep membership, sort across quadrants and respect manual edits until tomorrow', () => {
  const {run, json} = app();
  run(`todayISO=()=>state.selectedDate;
    seed('normal');seed('later').startDate='2026-09-23';
    seed('held').status='保留';seed('finished').status='完了';
    seed('removed').focusDismissedDates=[state.selectedDate];
    seed('later-focus','q2','2026-10-01');
    seed('overdue').dueDate='2026-09-19';
    seed('due','q2').dueDate=state.selectedDate;
    seed('tomorrow','q2').dueDate='2026-09-22';
    seed('started').status='進行中';seed('high').priority='A';
    const before=JSON.stringify(state.tasks);saveState();`);
  assert.equal(run('organizeToday()'),true);
  assert.equal(run('JSON.stringify(state.tasks)===before'),true);
  assert.deepEqual(json('priorityQueue().map(t=>t.id)'),['due','overdue','tomorrow','high','started','normal','later']);
  assert.equal(run('getNextTask().id'),'due');
  assert.equal(run('getFocusTasks().at(-1).id'),'held');
  run(`moveFocusTask('tomorrow',-1);state=normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)))`);
  assert.equal(run('organizeToday()'),false);
  assert.equal(run('getNextTask().id'),'tomorrow');
  assert.equal(run('stateFromWorkbookRows(buildSheetData()).dailyReviews[state.selectedDate].priorityMode'),'manual');
  run('refreshTodayPriorities()');
  assert.equal(run('getNextTask().id'),'due');
  run('undoAction()');
  assert.equal(run('getNextTask().id'),'tomorrow');
  run(`state.selectedDate='2026-09-22'`);
  assert.equal(run('organizeToday()'),true);
  assert.equal(run('getNextTask().id'),'tomorrow');
  assert.equal(run('organizeToday()'),false);
  assert.equal(run('stateFromWorkbookRows(buildSheetData()).dailyReviews[state.selectedDate].priorityMode'),'auto');
});

test('automatic planning skips sample data, non-current days and unverified cloud state', () => {
  const {run}=app();
  run(`todayISO=()=>state.selectedDate;seed('a')`);
  assert.equal(run('organizeToday()'),false);
  assert.equal(run("saveState();todayISO=()=>'2026-09-22';organizeToday()"),false);
  assert.equal(run('todayISO=()=>state.selectedDate;gasConfig.autoSync=true;organizeToday()'),false);
  assert.equal(run('gasConfig.autoSync=false;gasSyncBlocked=true;organizeToday(true)'),false);
  assert.equal(run("gasSyncBlocked=false;state.tasks[0].status='完了';organizeToday()"),false);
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

test('XP is derived once per completion and undo/recompletion cannot farm rewards', () => {
  const { run, json } = app();
  run(`seed('first'); seed('future', 'q2'); setTaskDone('first', true); setTaskDone('first', true);`);
  assert.equal(run('gameProgress().totalXP'), 20);
  run(`setTaskDone('future', true);`);
  assert.equal(run('gameProgress().totalXP'), 50);
  assert.deepEqual(json('gameProgress().quests.map(q => q.done)'), [true, true, false]);
  run(`setTaskDone('first', false); setTaskDone('first', true);`);
  assert.equal(run('gameProgress().totalXP'), 50);
  run(`undoAction();`);
  assert.equal(run('gameProgress().totalXP'), 30);
});

test('routine XP is idempotent, includes history and does not punish rest days', () => {
  const { run, json } = app();
  run(`setRoutineDone('r1', '2026-09-20', true); setRoutineDone('r1', '2026-09-20', true);
    setRoutineDone('r1', '2026-09-21', true); setRoutineDone('r2', '2026-09-21', true);`);
  assert.equal(run('gameProgress().totalXP'), 15);
  assert.equal(run('gameProgress().dailyXP'), 10);
  assert.equal(json('gameProgress().week').filter(d => d.xp > 0).length, 2);
  run(`state.selectedDate = '2026-09-25';`);
  assert.equal(run('gameProgress().totalXP'), 15);
  assert.equal(run('gameProgress().dailyXP'), 0);
  run(`setRoutineDone('r2', '2026-09-21', false);`);
  assert.equal(run('gameProgress().totalXP'), 10);
});

test('game calculation is read-only and rewards survive GAS and spreadsheet round-trips', () => {
  const { run, json } = app();
  run(`seed('one'); seed('two', 'q2'); setTaskDone('one', true); setTaskDone('two', true);
    state.routines = [normalizeRoutine({id:'r1', title:'Walk'})];
    setRoutineDone('r1', '2026-09-21', true);
    const originalState = JSON.stringify(state); const originalProgress = gameProgress();`);
  assert.equal(run('JSON.stringify(state) === originalState'), true);
  const expected = json('originalProgress');
  run(`state = normalizeGasState({state:JSON.parse(JSON.stringify(state))});`);
  assert.deepEqual(json('gameProgress()'), expected);
  run(`state = stateFromWorkbookRows(buildSheetData());`);
  assert.deepEqual(json('gameProgress()'), expected);
});

test('level thresholds and badges are deterministic; future entries do not award XP', () => {
  const { run } = app();
  run(`for(let i=0;i<5;i++){ seed('t'+i); setTaskDone('t'+i,true); }
    seed('future'); setTaskStatus(findTask('future'), '\u5b8c\u4e86', '2999-01-01');
    setRoutineDone('r1', '2999-01-01', true);`);
  assert.equal(run('gameProgress().totalXP'), 100);
  assert.equal(run('gameProgress().level'), 2);
  assert.equal(run('gameProgress().levelXP'), 0);
  assert.equal(run('gameProgress().badges[0].value >= gameProgress().badges[0].target'), true);
  assert.equal(run(`gameProgress('2999-01-01').dailyXP`), 0);
});

test('timer uses wall-clock time and pause/resume survives reload without awarding XP', () => {
  const { run } = app();
  run(`renderSprint = () => {}; todayISO = () => '2026-09-21'; seed('one');
    document.querySelector('#sprintDuration').value = '5'; startSprint();
    const originalEnd = sprint.endsAt; startSprint();`);
  assert.equal(run('sprint.endsAt === originalEnd'), true);
  assert.equal(run('sprintRemaining(originalEnd - 1234)'), 1234);
  assert.equal(run('sprintRemaining(originalEnd + 5000)'), 0);
  run(`pauseSprint(); sprint = loadSprint();`);
  assert.equal(run('sprint.status'), 'paused');
  run(`startSprint(); sprint.endsAt = Date.now() - 1; updateSprint();`);
  assert.equal(run('sprint.status'), 'finished');
  assert.equal(run('gameProgress().totalXP'), 0);
  assert.equal(run(`findTask('one').status`), '\u9032\u884c\u4e2d');
  assert.equal(run(`findTask('one').progress`), 0);
});

test('timer cannot start for historical views and stops when its task completes', () => {
  const { run } = app();
  run(`renderSprint = () => {}; seed('one'); document.querySelector('#sprintDuration').value = '5';
    todayISO = () => '2026-09-22'; startSprint();`);
  assert.equal(run('sprint'), null);
  run(`todayISO = () => '2026-09-21'; startSprint(); setTaskDone('one', true); updateSprint();`);
  assert.equal(run('sprint'), null);
  assert.equal(run('localStorage.getItem(SPRINT_KEY)'), null);
});

test('timer rejects malformed saved state and does not start when task save fails', () => {
  const { run } = app();
  for (const bad of ['null', '{}', '{"minutes":-5}', 'not-json']) {
    run(`localStorage.setItem(SPRINT_KEY, ${JSON.stringify(bad)});`);
    assert.equal(run('loadSprint()'), null);
  }
  run(`renderSprint = () => {}; todayISO = () => '2026-09-21'; seed('one');
    document.querySelector('#sprintDuration').value = '5';
    localStorage.setItem = () => { throw new Error('full'); }; startSprint();`);
  assert.equal(run('sprint'), null);
  assert.equal(run(`findTask('one').status`), '\u672a\u7740\u624b');
});
