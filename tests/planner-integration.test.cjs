const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function sandbox() {
  const storage = new Map(), elements = new Map(), callbacks = new Map();
  const element = key => {
    if (!elements.has(key)) elements.set(key, {textContent:'',innerHTML:'',value:'5',style:{},addEventListener(){},querySelectorAll:()=>[],querySelector:()=>null});
    return elements.get(key);
  };
  const context = vm.createContext({ console, crypto:webcrypto, URL, AbortSignal,
    document:{getElementById:element,querySelector:element,querySelectorAll:()=>[],addEventListener(){}},
    window:{location:{origin:'http://localhost',hostname:'localhost'},addEventListener:(name,fn)=>callbacks.set(name,fn)},
    location:{protocol:'http:',origin:'http://localhost'},
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    setTimeout:fn=>{callbacks.set('timer',fn);return 1;},clearTimeout(){},
  });
  return { context, storage, callbacks, elements, run:code=>vm.runInContext(code,context) };
}
function todo() {
  const s=sandbox();
  s.run(read('app.js').replace(/\r?\ninit\(\);/,'\n'));
  s.run(read('execution-desk.js'));
  s.run(`render=()=>{};state=normalizeState({selectedDate:'2026-11-29',projects:[],tasks:[],routines:[]});`);
  return s;
}
function planner() {
  const s=sandbox();
  const html=read('planner.html');
  const inline=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');
  s.run(inline.replace(/render\(\);\nloadFromCloud\(false\);[^\n]*/,''));
  return s;
}

test('goal growth counts only linked project tasks and explicitly linked routines',()=>{
  const {run}=todo();
  run(`state.projects=[normalizeProject({id:'p',name:'Goal',notes:PLANNER_PREFIX+JSON.stringify({legacyNotes:'keep',plan:{characterRoutineIds:['r']}})})];
    state.tasks=[normalizeTask({id:'a',title:'a',projectId:'p',quadrant:'q2',status:'完了',completedAt:'2026-11-28'}),normalizeTask({id:'b',title:'b',projectId:'other',status:'完了'}),normalizeTask({id:'c',title:'c',projectId:'p',status:'完了',completedAt:'2999-01-01'})];
    state.routineLog={'2026-11-28':{r:'完了',unrelated:'完了'},'2999-01-01':{r:'完了'}};`);
  assert.equal(run(`goalProgress(state.projects[0],'2026-11-29').xp`),35);
  run(`state.tasks[0].status='未着手';`);
  assert.equal(run(`goalProgress(state.projects[0],'2026-11-29').xp`),5);
  run(`state.tasks[0].status='完了';state.routineLog['2026-11-28'].r='未完了';`);
  assert.equal(run(`goalProgress(state.projects[0],'2026-11-29').xp`),30);
});

test('growth settings preserve planner notes and round trip through normalization',()=>{
  const {run}=todo();
  run(`state.projects=[normalizeProject({id:'p',name:'Goal',notes:'Existing notes'})];saveGrowthSetting('characterPath','learn');saveGrowthSetting('actionCue','After coffee');saveGrowthSetting('characterRoutineIds',['r']);state=normalizeState(JSON.parse(JSON.stringify(state)));`);
  assert.equal(run(`readPlannerNotes(state.projects[0].notes).legacyNotes`),'Existing notes');
  assert.equal(run(`readPlannerNotes(state.projects[0].notes).plan.characterPath`),'learn');
  assert.equal(run(`readPlannerNotes(state.projects[0].notes).plan.actionCue`),'After coffee');
  run(`state.projects[0].notes=PLANNER_PREFIX+'broken';`);
  assert.throws(()=>run(`saveGrowthSetting('characterPath','health')`));
});

test('twenty character appearances are distinct and evolution thresholds are deterministic',()=>{
  const {run}=todo();
  assert.equal(run(`new Set(Object.keys(goalPaths).flatMap(path=>evolutionNames.map((_,stage)=>goalCharacter(path,stage)))).size`),20);
  run(`state.projects=[normalizeProject({id:'p',name:'Goal'})];state.tasks=Array.from({length:5},(_,i)=>normalizeTask({id:'t'+i,title:'t',projectId:'p',status:'完了'}));`);
  assert.equal(run(`goalProgress(state.projects[0]).stage`),1);
});

test('planner import is additive, idempotent and preserves quadrant and selected day',()=>{
  const {run}=todo();
  run(`const payload={goals:{fields:[{name:'Health',goal:'Move',integrationId:'goal-1'}]},primetime:{tasks:[{text:'Prepare',quadrant:'2',integrationId:'task-1'}]},day:'2026-11-29',daily:{todos:[{text:'Today',pri:'A',integrationId:'task-2'},{text:'Done',done:true,integrationId:'task-3'}]},month:'2026-11',monthly:{goal:'My month'}};
    const items=plannerCandidates(payload);applyPlannerCandidates(items,'book-project-goal-1');`);
  assert.equal(run('state.tasks.length'),2);
  assert.equal(run(`state.tasks[0].quadrant`),'q2');
  assert.equal(run(`state.tasks[1].focusDates[0]`),'2026-11-29');
  assert.equal(run(`state.tasks[0].projectId`),'book-project-goal-1');
  run(`state.tasks[0].status='完了';state.tasks[0].title='User edit';applyPlannerCandidates(items,'');`);
  assert.equal(run('state.tasks.length'),2);
  assert.equal(run(`state.tasks[0].title`),'User edit');
  assert.equal(run(`plannerCandidates(payload).length`),0);
  assert.equal(run(`state.monthlyGoals['2026-11']`),'My month');
});

test('planner has eleven renderers, ten exports and safe textarea binding',()=>{
  const {run}=planner();
  assert.equal(run('TABS.length'),11);
  for(let index=0;index<11;index++) assert.equal(typeof run(`TABS[${index}].render()`),'string');
  assert.equal(run('allSheets().length'),10);
  assert.match(run(`state.goals.rinen='<img onerror=bad>';ta('goals.rinen',1)`),/&lt;img/);
  assert.match(run(`inp('primetime.deadline','date')`),/^<textarea/);
  assert.throws(()=>run(`restoreState({goals:{},ui:{day:'bad'},daily:{'bad-key':{}}})`));
});

test('pending planner input is flushed on pagehide and integration IDs persist',()=>{
  const {run,callbacks,storage}=planner();
  run(`set('goals.rinen','Saved immediately');`);
  callbacks.get('pagehide')();
  const saved=JSON.parse(storage.get('achievementPlanner_v1'));
  assert.equal(saved.goals.rinen,'Saved immediately');
  assert.ok(saved.meta.updatedAt);
  assert.ok(saved.goals.fields[0].integrationId);
  run(`state=load();`);
  assert.equal(run('state.goals.fields[0].integrationId'),saved.goals.fields[0].integrationId);
});

test('Excel export passes all ten sheets to SheetJS without mutating planner state',()=>{
  const {run,context}=planner();
  let output;
  context.XLSX={utils:{book_new:()=>({SheetNames:[]}),aoa_to_sheet:rows=>rows,book_append_sheet:(book,rows,name)=>book.SheetNames.push(name)},writeFile:(book,name)=>{output={book,name};}};
  const before=run('JSON.stringify(state)');
  run('exportXLSX()');
  assert.equal(output.book.SheetNames.length,10);
  assert.match(output.name,/\.xlsx$/);
  assert.equal(run('JSON.stringify(state)'),before);
});

test('planner GAS retains ten readable sheets and chunked hidden data; rejects To do destination',()=>{
  const s=planner(), tables=new Map(), hidden=new Set();
  const sheet=name=>({clearContents:()=>tables.set(name,[]),hideSheet:()=>hidden.add(name),getLastRow:()=>tables.get(name).length,getRange:()=>({setValues:rows=>tables.set(name,rows),getValues:()=>tables.get(name)})});
  const ss={getSheetByName:name=>tables.has(name)?sheet(name):null,insertSheet:name=>{tables.set(name,[]);return sheet(name);}};
  s.context.LockService={getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})};
  s.context.SpreadsheetApp={getActiveSpreadsheet:()=>ss};
  s.context.ContentService={createTextOutput:text=>({text,setMimeType(){return this;}}),MimeType:{JSON:'json'}};
  s.run(read('planner/gas/Code.gs'));
  s.run(`state.goals.rinen='long'.repeat(6000);state.goals.vision='long'.repeat(6000);state.settings.apiToken='never cloud';`);
  assert.equal(s.run(`doPost({postData:{contents:JSON.stringify({state,sheets:allSheets()})}}).text`),'ok');
  assert.equal(tables.size,11);
  assert.ok(tables.get('_data').length>1);
  assert.ok(tables.get('_data').every(row=>row[0].length<=40000));
  assert.ok(hidden.has('_data'));
  assert.equal(s.run(`JSON.parse(doGet().text).settings.apiToken`),'');
  assert.equal(s.run(`JSON.parse(doGet().text).goals.rinen.length`),24000);
  tables.set('Tasks',[['preserve']]);
  assert.match(s.run(`doPost({postData:{contents:JSON.stringify({state,sheets:allSheets()})}}).text`),/wrong spreadsheet/);
  assert.deepEqual(tables.get('Tasks'),[['preserve']]);
});

function proxy(name, upstream = 'ok', env = {}) {
  const calls=[];
  const context=vm.createContext({module:{exports:{}},URL,Buffer,AbortSignal,process:{env},fetch:async(url,options)=>{calls.push({url,options});return {ok:true,text:async()=>upstream};}});
  vm.runInContext(`(function(){${read('api/_planner.js')}\n})()`,context);
  const shared=context.module.exports;
  context.module={exports:{}};context.require=()=>shared;
  vm.runInContext(`(function(){${read(`api/${name}.js`)}\n})()`,context);
  const response={code:0,body:null,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  return {call:context.module.exports,response,calls};
}
test('planner proxy never accepts a login HTML page as a successful save',async()=>{
  const s=planner();
  const body=JSON.parse(s.run('JSON.stringify({state,sheets:allSheets()})'));
  const p=proxy('save','<html>Sign in</html>',{PLANNER_GAS_URL:'https://script.google.com/macros/s/planner-fixture/exec'});
  await p.call({method:'POST',headers:{},body},p.response);
  assert.equal(p.response.code,502);
  assert.equal(p.response.body.ok,false);
});
test('planner proxy requires a separate configured URL and honors access token',async()=>{
  const s=planner(),body=JSON.parse(s.run('JSON.stringify({state,sheets:allSheets()})'));
  const p=proxy('save','ok',{GAS_WEB_APP_URL:'https://script.google.com/macros/s/todo/exec'});
  await p.call({method:'POST',headers:{},body},p.response);
  assert.equal(p.calls.length,0);
  assert.equal(p.response.code,502);
  const secure=proxy('load','{}',{PLANNER_ACCESS_TOKEN:'fixture-token'});
  await secure.call({method:'GET',headers:{}},secure.response);
  assert.equal(secure.response.code,401);
  assert.equal(secure.calls.length,0);
});
test('planner proxy strips credentials, validates sheet names and reads saved state',async()=>{
  const s=planner();s.run(`state.settings.apiToken='private';`);
  const body=JSON.parse(s.run('JSON.stringify({state,sheets:allSheets()})'));
  const env={PLANNER_GAS_URL:'https://script.google.com/macros/s/planner/exec'};
  const p=proxy('save','ok',env);
  await p.call({method:'POST',headers:{},body},p.response);
  assert.equal(p.response.code,200);
  assert.equal(JSON.parse(p.calls[0].options.body).state.settings.apiToken,'');
  body.sheets[0].name='Tasks';
  const bad=proxy('save','ok',env);
  await bad.call({method:'POST',headers:{},body},bad.response);
  assert.equal(bad.calls.length,0);
  const load=proxy('load',JSON.stringify(body.state),env);
  await load.call({method:'GET',headers:{}},load.response);
  assert.equal(load.response.code,200);
  assert.equal(load.response.body.settings.apiToken,'');
});
