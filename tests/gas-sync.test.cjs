const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');

const gasSource = readFileSync(join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');
const appSource = readFileSync(join(__dirname, '..', 'app.js'), 'utf8').replace(/\r?\ninit\(\);/, '\n');
const clone = value => JSON.parse(JSON.stringify(value));
const names = ['Tasks', 'FocusTasks', 'Routines', 'RoutineLog', 'RoutineProgress', 'Projects', 'DailyReview', 'MonthlyGoals'];

function fixture(count = 1) {
  const state = { selectedDate: '2026-11-04', tasks: [], projects: [], routines: [], routineLog: {}, focusTaskOrders: {}, monthlyGoals: {}, dailyReviews: {} };
  for (let index = 0; index < count; index++) state.tasks.push({ id: `t${index}`, title: `Task ${index}`, status: '\u672a\u7740\u624b', quadrant: 'q1', notes: 'x'.repeat(600), completedAt: '' });
  const sheets = Object.fromEntries(names.map(name => [name, [[name]]]));
  sheets.Tasks = [['Task ID', '\u30bf\u30b9\u30af', 'Project ID', '', '', '', '', '\u30b9\u30c6\u30fc\u30bf\u30b9'], ...state.tasks.map(task => [task.id, task.title, '', '', '', '', '', task.status])];
  return { state, sheets, savedAt: '2026-11-04T01:00:00.000Z', syncProtocol: 2, spreadsheetId: 'target-sheet', operationId: 'op-1' };
}

function server(initial = fixture()) {
  let tables = clone({ ...initial.sheets, AppState: [['Key', 'Value'], ['App', 'To do List'], ['Saved At', initial.savedAt], ['State JSON', JSON.stringify(initial.state)]] });
  const ids = new Map(Object.keys(tables).map((name, index) => [name, index + 1]));
  let writes = 0;
  let locked = false;
  let releaseCount = 0;
  let rejectBatch = false;
  const spreadsheet = {
    getId: () => 'target-sheet', getName: () => 'Fixture', getUrl: () => 'https://docs.google.com/spreadsheets/d/target-sheet',
    getSheets: () => [...ids.keys()].map(name => spreadsheet.getSheetByName(name)),
    getSheetByName: name => !ids.has(name) ? null : {
      getSheetId: () => ids.get(name), getMaxRows: () => 1000, getMaxColumns: () => 26,
      getLastRow: () => tables[name].length, getLastColumn: () => Math.max(0, ...tables[name].map(row => row.length)),
      getDataRange: () => ({ getValues: () => clone(tables[name]) }),
    },
  };
  const context = vm.createContext({
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'target-sheet' }) },
    SpreadsheetApp: { openById: () => spreadsheet, getActiveSpreadsheet: () => null },
    Session: { getScriptTimeZone: () => 'UTC' },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_, text) => [...createHash('sha256').update(text).digest()],
      formatDate: date => date.toISOString().slice(0, 10),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (locked) return false; locked = true; return true; }, releaseLock: () => { locked = false; releaseCount++; } }) },
    Sheets: { Spreadsheets: { batchUpdate: ({ requests }, id) => {
      assert.equal(id, 'target-sheet'); assert.equal(locked, true);
      if (rejectBatch) throw new Error('simulated atomic failure');
      const next = clone(tables);
      for (const request of requests) {
        if (request.addSheet) { const p = request.addSheet.properties; ids.set(p.title, p.sheetId); next[p.title] = []; }
        if (request.updateCells) {
          const update = request.updateCells;
          const name = [...ids].find(([, id]) => id === update.range.sheetId)[0];
          next[name] = update.rows.map(row => row.values.map(cell => Object.values(cell.userEnteredValue)[0]));
        }
      }
      tables = next; writes++;
    } } },
  });
  vm.runInContext(gasSource, context);
  const run = code => vm.runInContext(code, context);
  const load = () => clone(run('withSyncLock_(loadData_)'));
  const save = payload => { context.payload = clone(payload); return clone(run('saveData_(payload)')); };
  return { run, load, save, readTables: () => clone(tables), edit: fn => fn(tables), writes: () => writes, releases: () => releaseCount, failBatch: () => { rejectBatch = true; } };
}

test('legacy B4 state loads read-only with a stable content revision', () => {
  const s = server(); const first = s.load();
  assert.equal(first.state.tasks.length, 1);
  assert.equal(first.syncProtocol, 2);
  assert.equal(first.revision, s.load().revision);
  assert.equal(s.writes(), 0);
  assert.equal(s.releases(), 2);
});

test('large state is chunked, atomically saved, checked and reconstructed losslessly', () => {
  const payload = fixture(107); const s = server(payload);
  payload.baseRevision = s.load().revision;
  payload.state.tasks[0].notes += '\ud83c\udf1f'.repeat(25000);
  const result = s.save(payload);
  const loaded = s.load();
  assert.equal(s.writes(), 1);
  assert.equal(result.savedAt, payload.savedAt);
  assert.equal(result.operationId, payload.operationId);
  assert.equal(result.revision, loaded.revision);
  assert.deepEqual(loaded.state, payload.state);
  const values = Object.fromEntries(s.readTables().AppState);
  assert.equal(values['State Format'], 'chunked-json-v1');
  assert.equal(values['State JSON'], '');
  for (const [key, value] of Object.entries(values)) if (key.startsWith('State Chunk ')) assert.ok(value.length <= 40000);
});

test('stale and simultaneous saves cannot overwrite the accepted version', () => {
  const p = fixture(); const s = server(p);
  p.baseRevision = s.load().revision;
  p.state.tasks[0].notes = 'first client'; s.save(p);
  const before = s.readTables();
  const second = clone(p); second.state.tasks[0].notes = 'stale client';
  assert.throws(() => s.save(second), error => error.code === 'CONFLICT');
  assert.deepEqual(s.readTables(), before);
  assert.equal(s.writes(), 1);
});

test('planner envelope survives an atomic GAS save and subsequent reload unchanged', () => {
  const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
  const notes = 'ACHIEVEMENT_PLANNER_V1\n' + JSON.stringify({legacyNotes:'Original',plan:{vision:'Future',monthlyGoals:{'2026-11':'This month'},actionTaskId:'t0'}});
  p.state.projects = [{id:'p1',name:'Purpose',purpose:'Why',notes}];
  p.state.tasks[0].projectId = 'p1';
  p.sheets.Tasks[1][2] = 'p1';
  p.sheets.Projects = [['Project ID','Name','Purpose','Notes'],['p1','Purpose','Why',notes]];
  s.save(p);
  assert.equal(s.load().state.projects[0].notes, notes);
  assert.equal(s.readTables().Projects[1][3], notes);
  assert.equal(s.load().state.tasks[0].projectId, 'p1');
});

test('direct table changes invalidate revision even without changing Saved At', () => {
  const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
  s.edit(tables => { tables.Tasks[1][1] = 'changed directly'; });
  assert.throws(() => s.save(p), error => error.code === 'CONFLICT');
  assert.equal(s.writes(), 0);
  assert.equal(s.readTables().Tasks[1][1], 'changed directly');
});

test('wrong destination, missing baseline, old client and incomplete payload never write', () => {
  for (const patch of [{ spreadsheetId: 'wrong' }, { baseRevision: '' }, { syncProtocol: 1 }, { sheets: {} }, { state: {} }]) {
    const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
    assert.throws(() => s.save({ ...p, ...patch }));
    assert.equal(s.writes(), 0);
  }
});

test('mismatched task projections and duplicate IDs are rejected', () => {
  for (const mutate of [p => { p.sheets.Tasks[1][1] = 'wrong'; }, p => p.state.tasks.push(clone(p.state.tasks[0]))]) {
    const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
    mutate(p);
    assert.throws(() => s.save(p), error => error.code === 'INVALID_PAYLOAD');
    assert.equal(s.writes(), 0);
  }
});

test('atomic API errors and oversized cells leave all tables intact', () => {
  for (const scenario of ['api', 'cell']) {
    const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
    const before = s.readTables();
    if (scenario === 'api') s.failBatch();
    else p.sheets.DailyReview.push(['x'.repeat(50001)]);
    assert.throws(() => s.save(p));
    assert.deepEqual(s.readTables(), before);
    assert.equal(s.writes(), 0);
    assert.equal(s.releases(), 2);
  }
});

test('missing chunks/checksum mismatch fail closed without falling back to samples', () => {
  const p = fixture(107); const s = server(p); p.baseRevision = s.load().revision; s.save(p);
  s.edit(tables => { tables.AppState = tables.AppState.filter(row => row[0] !== 'State Chunk 2'); });
  assert.throws(() => s.load(), error => error.code === 'CORRUPT_STATE');
  assert.equal(s.writes(), 1);
});

test('missing Sheets service or spreadsheet binding fails before any write/create', () => {
  const p = fixture(); const s = server(p); p.baseRevision = s.load().revision;
  s.run('Sheets = undefined;');
  assert.throws(() => s.save(p), error => error.code === 'SETUP_REQUIRED');
  s.run('PropertiesService.getScriptProperties = () => ({getProperty: () => null});');
  assert.throws(() => s.load(), error => error.code === 'SETUP_REQUIRED');
  assert.equal(s.writes(), 0);
});

function browser() {
  const storage = new Map(); const elements = new Map();
  const context = vm.createContext({
    crypto: webcrypto, URL, console,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    window: { location: { origin: 'http://127.0.0.1:8766', hostname: '127.0.0.1' } },
    document: { querySelector: key => { if (!elements.has(key)) elements.set(key, { textContent: '', hidden: false }); return elements.get(key); }, querySelectorAll: () => [] },
    setTimeout: () => 1, clearTimeout: () => {},
  });
  const run = code => vm.runInContext(code, context);
  run(appSource);
  run(`render = () => {}; state = normalizeState({ tasks: [{id:'t1',title:'Existing',quadrant:'q1'}],projects:[],routines:[],selectedDate:'2026-11-04' });
    gasConfig.url = 'https://script.google.com/macros/s/deployment-fixture/exec'; gasConfig.spreadsheetId = 'target-sheet';
    saveState();
    function response(revision, input = state) { return {ok:true, syncProtocol:2, atomicWrites:true, spreadsheetId:'target-sheet', revision, savedAt:'2026-11-04T01:00:00.000Z', state:JSON.parse(JSON.stringify(input))}; }
    const remote = response('r1');`);
  return { run, storage, context };
}

test('manual top three sync between two browsers in both directions, overriding stale local pins', async () => {
  const pc=browser(), phone=browser(), day=pc.run('todayISO()');
  const initial=fixture(5);
  initial.state.dailyReviews[day]={priorityMode:'auto'};
  initial.state.focusTaskOrders[day]={t0:0,t1:1,t2:2,t3:3,t4:4};
  initial.state.tasks.forEach((t,i)=>{ t.focusDates=[day];t.quadrant=i===2?'q2':'q1'; });
  const sheet=server(initial);
  for (const device of [pc,phone]) {
    device.context.sheet=sheet;
    device.run('document.addEventListener=()=>{};location=window.location;');
    device.run(readFileSync(join(__dirname,'..','execution-desk.js'),'utf8'));
    device.run(`hasStoredState=false;gasConfig.autoSync=true;
      uiConfig.nextTaskDate=todayISO();uiConfig.nextTaskId='${device===pc?'t4':'t3'}';
      readGasSnapshot=async()=>({ok:true,...sheet.load()});
      fetch=async(url,options)=>{sheet.save(JSON.parse(options.body));};
      document.getElementById=id=>document.querySelector('#'+id);
      function order(){return priorityQueue().map(t=>t.id).join()}`);
    await device.run('initializeAutomaticSync()');
    assert.equal(device.run('order()'),'t0,t1,t2,t3,t4');
  }
  for(const [sender,receiver,id,to,expected] of [
    [pc,phone,'t2',0,'t2,t0,t1,t3,t4'],
    [phone,pc,'t2',2,'t0,t1,t2,t3,t4'],
  ]){
    receiver.run('const staleDrag=prioritySource()');
    assert.equal(sender.run(`movePriority('${id}',${to},prioritySource())`),true);
    assert.equal(await sender.run('gasSaveInFlight'),true);
    assert.equal(await receiver.run('gasLoad({automatic:true,silent:true})'),true);
    assert.equal(receiver.run('order()'),expected);
    assert.equal(receiver.run('organizeToday()'),false);
    assert.equal(receiver.run('movePriority("t1",0,staleDrag)'),false);
    assert.equal(receiver.run('findTask("t2").quadrant'),'q2');
    assert.equal(receiver.run('gasSyncBlocked'),false);
    assert.equal(receiver.run('JSON.parse(localStorage.getItem(STORAGE_KEY)).focusTaskOrders[todayISO()].t2'),to);
  }
  assert.equal(sheet.writes(),2);
});

test('daily plan is made after cloud load and not repeated by polling or reload', async () => {
  const {run}=browser();
  run(`gasConfig.autoSync=true;hasStoredState=false;
    remote.state.tasks[0].focusDates=[todayISO()];
    remote.state.tasks.push(normalizeTask({id:"due",title:"Due",quadrant:"q2",focusDates:[todayISO()],dueDate:todayISO()}));
    let scheduled=0;scheduleGasAutoSave=()=>scheduled++;
    readGasSnapshot=async()=>JSON.parse(JSON.stringify(remote));`);
  await run('initializeAutomaticSync()');
  assert.equal(run('scheduled'),1);
  assert.equal(run('getNextTask().id'),'due');
  assert.equal(run('gasBaseline.state.dailyReviews[todayISO()]'),undefined);
  run(`remote.state=JSON.parse(localStorage.getItem(STORAGE_KEY));remote.revision='r2';`);
  await run('gasLoad({automatic:true,silent:true})');
  assert.equal(run('scheduled'),1);
  assert.equal(run('gasBaseline.state.dailyReviews[todayISO()].priorityMode'),'auto');
});

test('site connection test ignores stale phone settings and never adopts data or writes', async () => {
  const {run}=browser();
  run(`window.location={origin:'https://example.vercel.app',hostname:'example.vercel.app'};
    const calls=[],previous=JSON.stringify({state,gasConfig});
    gasProxyRequest=async action=>{calls.push(action);return action==='config'
      ? {configured:true,spreadsheetId:'site-sheet'} : {...remote,spreadsheetId:'site-sheet'};};
    const draft=gasFormDraft({elements:{connection:{value:'vercel'},autoSync:{checked:true}}});`);
  assert.equal((await run('checkGasDraft(draft)')).spreadsheetId,'site-sheet');
  assert.equal(run("calls.join(',')"),'config,load');
  assert.equal(run('previous===JSON.stringify({state,gasConfig})'),true);
  assert.equal(run('gasBaseline'),null);
});

test('a manual connection checks the new URL, rejects the wrong destination and preserves the old config', async () => {
  const {run}=browser();
  run(`const endpoint='https://script.google.com/macros/s/new-deployment/exec',previous=gasConfig.url;
    let checked;gasJsonp=async(action,params,timeout,url)=>{checked=url;return remote;};`);
  await assert.rejects(run("checkGasDraft({direct:true,url:endpoint,spreadsheetId:'another-spreadsheet-id'})"),err=>err.code==='WRONG_SPREADSHEET');
  assert.equal(run('checked===endpoint && gasConfig.url===previous'),true);
});

test('first automatic load never replaces existing different local data', () => {
  const { run } = browser();
  run(`remote.state.tasks.push(normalizeTask({id:'dot-added',title:'Dot task',quadrant:'q2'})); applyAutomaticGasLoad(remote.state, remote.savedAt, remote);`);
  assert.equal(run('state.tasks.length'), 1);
  assert.equal(run('gasSyncBlocked'), true);
  assert.equal(run('gasBaseline'), null);
});

test('remote additions load when local state is unchanged, regardless of clock skew', () => {
  const { run } = browser();
  run(`rememberGasBaseline(state, remote); remote.revision = 'r2'; remote.savedAt = '2000-01-01T00:00:00Z'; remote.state.tasks.push(normalizeTask({id:'dot-added',title:'Dot task',quadrant:'q2'})); applyAutomaticGasLoad(remote.state, remote.savedAt, remote);`);
  assert.equal(run('state.tasks.length'), 2);
  assert.equal(run('gasBaseline.revision'), 'r2');
  assert.equal(run('gasSyncBlocked'), false);
});

test('concurrent local and remote edits preserve local edits and stop automatic saving', () => {
  const { run } = browser();
  run(`rememberGasBaseline(state, remote); state.tasks[0].title = 'Local draft'; scheduleSave(); remote.revision = 'r2'; remote.state.tasks[0].title = 'Remote draft'; applyAutomaticGasLoad(remote.state, remote.savedAt, remote);`);
  assert.equal(run('state.tasks[0].title'), 'Local draft');
  assert.equal(run('gasBaseline.state.tasks[0].title'), 'Existing');
  assert.equal(run('gasSyncBlocked'), true);
});

test('saved baseline does not alias mutable monthly goals/reviews/routine logs', () => {
  const { run } = browser();
  run(`rememberGasBaseline(state, remote); state.monthlyGoals['2026-11']='New goal'; getReview(state.selectedDate).mainGoal='New review'; getRoutineLog(state.selectedDate).r1='done';`);
  assert.equal(run(`gasBaseline.state.monthlyGoals['2026-11']`), undefined);
  assert.equal(run(`Object.keys(gasBaseline.state.dailyReviews).length`), 0);
  assert.equal(run(`Object.keys(gasBaseline.state.routineLog).length`), 0);
});

test('browser refuses old GAS protocol or wrong spreadsheet before POST', async () => {
  for (const mutation of [`remote.syncProtocol=1`, `remote.spreadsheetId='wrong'`]) {
    const { run } = browser();
    run(`rememberGasBaseline(state, remote); ${mutation}; let posts=0; fetch=async()=>{posts++;}; readGasSnapshot=async()=>remote;`);
    assert.equal(await run('performGasSave({silent:true})'), false);
    assert.equal(run('posts'), 0);
  }
});

test('CAS save advances the exact baseline and verifies the unique operation', async () => {
  const { run } = browser();
  run(`rememberGasBaseline(state, remote); state.tasks[0].nextAction='Draft outline'; saveState();
    let posted; fetch=async(url,options)=>{posted=JSON.parse(options.body); return {};};
    readGasSnapshot=async()=> posted ? {...response('r2',posted.state), savedAt:posted.savedAt, operationId:posted.operationId} : remote;`);
  assert.equal(await run('performGasSave({silent:true})'), true);
  assert.equal(run('posted.baseRevision'), 'r1');
  assert.equal(run('gasBaseline.revision'), 'r2');
  assert.equal(run('gasBaseline.state.tasks[0].nextAction'), 'Draft outline');
});

test('unknown no-cors save outcome pauses rather than blindly resending', async () => {
  const { run } = browser();
  run(`rememberGasBaseline(state, remote); let posts=0; fetch=async()=>{posts++; return {};}; readGasSnapshot=async()=>remote;`);
  assert.equal(await run('performGasSave({silent:true})'), false);
  assert.equal(await run('performGasSave({silent:true})'), false);
  assert.equal(run('posts'), 1);
  assert.equal(run('gasSyncBlocked'), true);
});

test('placeholder GAS URL is reported at startup without a network request', async () => {
  const { run } = browser();
  run(`gasConfig.url='https://script.google.com/macros/s/test-deployment/exec'; let networkCalls=0; detectVercelGasProxyConfig=async()=>{networkCalls++;};`);
  await run('initializeAutomaticSync()');
  assert.equal(run('networkCalls'), 0);
  assert.equal(run('gasSyncBlocked'), true);
  assert.match(run(`document.querySelector('#saveStatus').textContent`), /GAS URL/);
});

test('malformed legacy state never becomes an empty or sample state', () => {
  const s = server();
  s.edit(tables => { tables.AppState[3][1] = '{}'; });
  assert.throws(() => s.load(), error => error.code === 'CORRUPT_STATE');
  assert.equal(s.writes(), 0);
});
