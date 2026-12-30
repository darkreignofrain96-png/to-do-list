const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');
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

test('completion names the real goal and only counts its linked completed tasks',()=>{
  const {run}=todo();
  run(`const day=todayISO();state.selectedDate=day;state.projects=[{id:"p",name:"新規開業",notes:""}];
    state.tasks=[{id:"a",title:"A",projectId:"p",status:"未着手"},{id:"b",title:"B",projectId:"p",status:"未着手"},{id:"c",title:"C",projectId:"",status:"未着手"}];
    const msg=t=>{const before=gameProgress();setTaskStatus(t,"完了",day);return rewardMessage(before,gameProgress(),t);};`);
  assert.equal(run("msg(state.tasks[0])"),"新規開業：関連タスク 1/2件完了");
  assert.match(run("msg(state.tasks[2])"),/今日のタスク 2件完了/);
  assert.equal(run("msg(state.tasks[1])"),"新規開業：関連タスク全2件を完了");
  assert.equal(run('setTaskStatus(state.tasks[0],"未着手",day);goalTaskTally("p",day).done'),1);
});

test('real completion controls build the street without trading; undo and reload rebuild the same street',()=>{
  const {run}=todo();
  run(`const day=todayISO();state.selectedDate=day;
    state.tasks=[{id:"a",title:"原稿",quadrant:"q1",status:"未着手"},{id:"b",title:"計画",quadrant:"q2",status:"未着手"}];
    let notices=[];showNotice=m=>notices.push(m);render=()=>renderCampMap(executionRecords());
    const toggle=(selector,dataset,checked)=>handleDocumentChange({target:{closest:s=>s===selector?{dataset,checked}:null}});
    const toggleTask=(id,done)=>toggle("[data-task-toggle]",{taskToggle:id},done);
    const routine=done=>toggle("[data-routine-toggle]",{routineToggle:"r"},done);
    toggleTask("a",true);toggleTask("a",true);toggleTask("b",true);`);
  assert.equal(run('gameProgress().road.units'),3);
  assert.match(run('notices.at(-1)'),/タスク 2件完了/);
  run('routine(true)');
  assert.match(run('notices.at(-1)'),/日課 1件達成/);
  assert.match(run('document.getElementById("campMap").innerHTML'),/完成 1棟/);
  assert.match(run('document.getElementById("roadWork").innerHTML'),/図書館を建設中/);
  run('state=normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));render();');
  assert.equal(run('gameProgress().road.built'),1);
  run('routine(false);toggleTask("b",false);');
  assert.equal(run('gameProgress().road.units'),1);
  run('toggleTask("b",true);routine(true);');
  assert.equal(run('gameProgress().road.units'),4);
  assert.equal(run('state.trade.delivered.length'),0);
});

test('street ignores undated and future work, historical views stop on their date, trading cannot generate road work',()=>{
  const {run}=todo();
  run(`const records=[{date:"",type:"task"},{date:"2026-07-01",type:"routine"},{date:"2026-07-02",type:"task",quadrant:"q2"},{date:"2027-01-01",type:"task"}];
    state.trade={level:2,buildings:["garden"],delivered:["task:a"]};`);
  assert.equal(run('roadWork(records,"2026-07-01").units'),1);
  assert.equal(run('roadWork(records,"2026-12-02").units'),3);
  assert.equal(run('gameProgress().road.units'),0);
});

test('trade advances by distinct real deliveries, automates the backlog and builds persistent streets',()=>{
  const {run}=todo();
  run(`const cargo=Array.from({length:15},(_,i)=>({key:'task:'+i,date:'2026-11-01'}));
    cargo.push(cargo[0],{key:'task:undated',date:''});let t=normalizeTrade();
    const act=a=>{const n=tradeAction(t,cargo,a);if(n)t=n;return !!n;};`);
  assert.equal(run('act("hire")'),false);
  assert.equal(run('act("ship") && t.delivered.length===2 && tradeCoins(t)===6'),true);
  assert.equal(run('act("cart") && tradeCoins(t)===0 && !act("cart")'),true);
  assert.equal(run('act("ship") && t.delivered.length===8 && tradeCoins(t)===18'),true);
  assert.equal(run('act("hire") && t.delivered.length===15 && tradeCoins(t)===21'),true);
  assert.equal(run('!act("ship") && act("garden") && !act("bakery")'),true);
  assert.equal(run('tradeAutoDeliver(t,[]).delivered.length'),15);
  assert.equal(run('tradeAutoDeliver(t,cargo).delivered.length'),15);
  assert.equal(run('cargo.push({key:"routine:2026-11-02:r1",date:"2026-11-02"});act("bakery") && tradeCoins(t)===0'),true);
  assert.equal(run('state.trade=t;renderCampMap(cargo);document.getElementById("campMap").innerHTML.includes("パン工房 1軒 · 果樹園 1区画")'),true);
  assert.equal(run('JSON.stringify(normalizeState(JSON.parse(JSON.stringify(state))).trade)===JSON.stringify(t)'),true);
});

test('unshipped undone records earn nothing and old spreadsheets start without purchases',()=>{
  const {run}=todo();
  assert.equal(run('tradeAction(normalizeTrade(),[],"ship")'),null);
  assert.equal(run('stateFromWorkbookRows({}).trade.level'),0);
  assert.equal(run(`stateFromWorkbookRows({Trade:[["種類","値"],["level",1],["delivery","task:a"],["delivery","task:a"]]}).trade.delivered.length`),1);
});

test('expedition stages count distinct kinds, not repeats, and undo without storing rewards',()=>{
  const {run}=todo();
  run(`const day='2026-11-29',tasks=[],log={};const score=()=>expeditionProgress(tasks,log,day);const finish=(quadrant,date=day)=>tasks.push({quadrant,status:'完了',completedAt:date});`);
  assert.equal(run('score().stage'),0);
  run(`finish('q1');finish('q3');finish('q2','2026-11-28');`);assert.equal(run('score().stage'),1);
  run(`finish('q2');log[day]={r:'完了'};`);assert.equal(run('score().stage'),3);
  assert.deepEqual(Array.from(run('score().counts')),[2,1,1]);
  run(`tasks.at(-1).status='未着手';delete log[day].r;`);assert.equal(run('score().stage'),1);
});

test('map restores distinct days from task and routine history and does not invent a date',()=>{
  const {run}=todo();
  run(`state.tasks=[normalizeTask({id:'a',title:'Now',quadrant:'q1',status:'完了',completedAt:'2026-11-28'}),normalizeTask({id:'b',title:'Future',quadrant:'q2',status:'完了',completedAt:'2026-11-28'}),normalizeTask({id:'c',title:'Old',status:'完了'})];state.routineLog={'2026-11-28':{r:'完了'},'2026-11-27':{r:'完了'},'2026-11-26':{r:'未完了'}};`);
  const get=()=>JSON.parse(run("JSON.stringify(campDays(executionRecords('2026-11-29')))"));
  assert.deepEqual(get(),[{day:'2026-11-28',counts:[1,1,1],stage:3},{day:'2026-11-27',counts:[0,0,1],stage:1}]);
  run('state=normalizeGasState({state:JSON.parse(JSON.stringify(state))})');assert.equal(get()[0].stage,3);
  run("state.tasks[0].status='未着手'");assert.equal(get()[0].stage,2);
  assert.equal(run('new Set([0,1,2,3].map(campArt)).size'),4);
});

test('q2 shows three visible rows per group, all overflow rows and independent expansion',()=>{
  const {run}=todo();
  run(`const rows=p=>Array.from({length:5},(_,i)=>normalizeTask({title:p+i,id:p+i,quadrant:'q2'}));const html=futureLane(rows('plan'),rows('candidate'),new Set(['q2-candidates']));`);
  const html=run('html');assert.match(html,/10件/);
  assert.equal((html.match(/data-task-toggle=/g)||[]).length,10);
  assert.match(html,/candidate2[\s\S]*<details data-lane="q2-candidates" open>/);
  assert.match(html,/今日の予定の残り2件/);assert.match(html,/追加候補の残り2件/);
});

test('city districts preserve chronology and reach every day with at most sixteen targets',()=>{
  const {run}=todo();
  for(const n of [1,14,16,17,256,257,4000]){
    assert.equal(run(`(()=>{const days=Array.from({length:${n}},(_,i)=>i);const visit=a=>{const b=cityBlocks(a);if(b.length>16)throw Error('overcrowded');return b.flatMap(c=>c.length===1?c:visit(c));};return visit(days).every((d,i)=>d===i)&&visit(days).length===days.length;})()`),true);
  }
  assert.equal(run('cityPoint(3).x===cityPoint(4).x && cityPoint(7).x===cityPoint(8).x'),true);
});

test('city overview connects oldest to latest and district navigation preserves recorded totals',()=>{
  const {run}=todo();
  run(`const records=Array.from({length:20},(_,i)=>({date:'2026-11-'+String(i+1).padStart(2,'0'),type:'routine'})).reverse();const root=document.getElementById('campMap');renderCampMap(records)`);
  assert.match(run('root.innerHTML'),/累計 20 拠点/);
  assert.match(run('root.innerHTML'),/data-id="2026-11-01" data-end="2026-11-02"/);
  assert.match(run('root.innerHTML'),/class="city-road"/);
  run("cityRegion=['2026-11-01','2026-11-16'];citySelected='2026-11-05';renderCampMap(records)");
  assert.equal((run('root.innerHTML').match(/data-action="city-select"/g)||[]).length,16);
  assert.match(run('root.innerHTML'),/2026-11-05 · 野営地/);
  run('renderCampMap([])');assert.doesNotMatch(run('root.innerHTML'),/city-node/);
});

test('daily shortlist matches the next task, caps at three, escapes titles and advances after completion',()=>{
  const {run}=todo();
  run(`state.selectedDate=todayISO();hasStoredState=true;
    state.tasks=['a','b','c','d','e'].map(id=>normalizeTask({id,title:'<'+id+'>',quadrant:id==='e'?'q2':'q1',
      status:id==='a'?'保留':'未着手',dueDate:id==='e'?todayISO():'',focusDates:[todayISO()]}));
    organizeToday();const root=document.getElementById('routeBoard');
    renderRouteBoard(findTask('b'),findTask('e'));`);
  const html=run('root.innerHTML');
  assert.match(html,/今やる1件<\/small><strong>&lt;e&gt;/);
  assert.match(html,/今日が期限 · 第2象限/);
  assert.equal((html.match(/data-action="priority-preview"/g)||[]).length,3);
  assert.doesNotMatch(html,/&lt;a&gt;|&lt;d&gt;|<e>/);
  assert.equal(run("findTask('e').status='完了';getNextTask().id"),'b');
});

test('priority picker swaps across groups, ignores obsolete local pins, preserves members and workbook order',()=>{
  const {run}=todo();
  run(`state.selectedDate=todayISO();hasStoredState=true;
    state.tasks=['a','b','c','d','held','done','outside'].map((id,i)=>normalizeTask({id,title:'<'+id+'>',quadrant:i===3?'q4':'q1',
      status:id==='held'?'保留':id==='done'?'完了':'未着手',focusDates:id==='outside'?[]:[todayISO()]}));
    applyFocusTaskOrder(state.selectedDate,state.tasks.slice(0,5));
    prioritizeFocusTasks([findTask('b')]);
    uiConfig.nextTaskDate=state.selectedDate;uiConfig.nextTaskId='c';
    const dialog=document.getElementById('priorityDialog');
    dialog.showModal=dialog.close=showNotice=()=>{};
    openPriorityPicker();`);
  assert.equal(run("getNextTask().id"),'b');
  const html=run("document.getElementById('priorityOptions').innerHTML");
  assert.match(html,/&lt;d&gt;/);assert.doesNotMatch(html,/outside|done|<d>/);
  run("assignPriority('d',1);assignPriority('c',2);assignPriority('outside',3);commitPriorities()");
  assert.equal(run("priorityQueue().map(t=>t.id).join()"),'d,c,a,b');
  assert.equal(run("organizeToday()"),false);
  assert.equal(run("state=stateFromWorkbookRows(buildSheetData());getFocusTasks().map(t=>t.id).join()"),'d,c,a,b,held');
  run("openPriorityPicker();assignPriority('held',1);findTask('d').status='完了';commitPriorities()");
  assert.equal(run("findTask('held').status"),'保留');
  run("openPriorityPicker();assignPriority('held',1);commitPriorities()");
  assert.equal(run("getNextTask().id"),'held');
});

test('priority grips support touch and mouse drops, ignore taps, outside drops and pointer cancellation',()=>{
  const {context,run}=todo();
  run(`state.selectedDate=todayISO(); hasStoredState=true;
    state.tasks=['a','b','c','d'].map(id=>normalizeTask({id,title:id,quadrant:'q1',focusDates:[todayISO()]}));
    applyFocusTaskOrder(state.selectedDate,state.tasks);
    showNotice=()=>{};
    function order(){return getFocusTasks().map(t=>t.id).join('')}`);
  const events={};
  context.board={addEventListener(name,fn){events[name]=fn}};
  run('bindPriorityDrag(board)');
  function drag(ids,from,y,type='touch',end='pointerup',x=50){
    const parentElement={getBoundingClientRect:()=>({top:0,bottom:300,left:0,right:320})};
    const rows=parentElement.children=[...ids].map((id,i)=>({
      parentElement,dataset:{rankId:id},isConnected:true,querySelector:()=>true,
      classList:{add(){},remove(){},toggle(){}},style:{removeProperty(){}},
      getBoundingClientRect:()=>({top:100*i,bottom:100*(i+1)}),
    }));
    const handle={closest:()=>rows[from],setPointerCapture(){}};
    const start={target:{closest:()=>handle},isPrimary:true,button:0,pointerId:8,pointerType:type,pageY:from*100+50};
    events.pointerdown(start);
    const move={...start,clientX:x,clientY:y,pageY:y};
    events.pointermove(move);
    events[end]({...move,type:end});
    return run('order()');
  }
  assert.equal(drag('abc',0,52),'abcd');
  assert.equal(drag('abc',0,250,'touch','pointercancel'),'abcd');
  assert.equal(drag('abc',0,250,'touch','pointerup',355),'abcd');
  assert.equal(run('localStorage.getItem(STORAGE_KEY)'),null);
  assert.equal(drag('abc',0,250),'bcad');
  assert.equal(drag('bca',2,50,'mouse'),'abcd');
  assert.equal(run('state.dailyReviews[todayISO()].priorityMode'),'manual');
});

test('route chooser handles empty, historical and running states and escapes titles',()=>{
  const {run}=todo();
  run(`state.selectedDate=todayISO();routeChoice='future';const root=document.getElementById('routeBoard');const near={title:'Now',id:'a'},future={title:'<Later>',id:'b'};`);
  assert.match(run('renderRouteBoard(near,null);root.innerHTML'),/対象のタスクはありません/);
  assert.match(run('renderRouteBoard(near,future);root.innerHTML'),/&lt;Later&gt;/);
  assert.doesNotMatch(run('root.innerHTML'),/data-id="a"/);
  assert.match(run("sprint={status:'paused'};renderRouteBoard(near,future);root.innerHTML"),/route-timer/);
  assert.doesNotMatch(run("state.selectedDate='2000-01-01';renderRouteBoard(near,future);root.innerHTML"),/desk-start|route-choice|route-timer/);
});

test('first step favors the written action, escapes it and previews alternatives without changing tasks',()=>{
  const {run}=todo();
  run(`state.selectedDate=todayISO();const a={id:'a',title:'メール対応'},b={id:'b',title:'確認',nextAction:'<自分の一歩>'};
    state.tasks=[a,b];routePools=[[a,b],[]];const initial=JSON.stringify(state);renderRouteBoard(b,null);
    const html=document.getElementById("routeBoard").innerHTML;`);
  assert.match(run('firstMove(a)'),/1通/);
  assert.match(run('html'),/自分で決めた一歩/);
  assert.match(run('html'),/&lt;自分の一歩&gt;/);
  assert.match(run('html'),/data-route-pick="near"/);
  assert.match(run('html'),/data-minutes="2"/);
  assert.doesNotMatch(run('html'),/今日の拠点|交易所/);
  assert.equal(run('JSON.stringify(state)===initial'),true);
});

test('two-minute start survives reload and finishing the timer alone never completes work',()=>{
  const {run}=todo();
  run(`renderSprint=()=>{};state.selectedDate=todayISO();const t=normalizeTask({id:'n',title:'確認',quadrant:'q1',status:'未着手',focusDates:[state.selectedDate]});
    state.tasks=[t];document.querySelector('#sprintDuration').value='2';startSprint();sprint=loadSprint();`);
  assert.equal(run('sprint.minutes'),2);
  run('sprint.endsAt=Date.now()-1;updateSprint()');
  assert.equal(run('sprint.status'),"finished");
  assert.equal(run('t.status'),"進行中");
  assert.equal(run('gameProgress().totalXP'),0);
});

test('today goals use the displayed month, Monday week and day without creating empty records',()=>{
  const {run}=planner();
  run(`state.monthly['2026-11']={goal:'Month',top:'Priority'};state.weekly['2026-11-23']={goal:'Week'};state.daily['2026-11-29']={top:'Day',todos:[]};state.settings.apiToken='secret';`);
  const before=run('JSON.stringify(state)');
  const snapshot=JSON.parse(run(`JSON.stringify(todaySnapshot('2026-11-29'))`));
  assert.equal(snapshot.goals.monthly,'Month');assert.equal(snapshot.goals.weekly,'Week');assert.equal(snapshot.goals.daily,'Day');
  assert.equal(snapshot.week,'2026-11-23');assert.ok(!JSON.stringify(snapshot).includes('secret'));
  run(`todaySnapshot('2026-12-01')`);assert.equal(run('JSON.stringify(state)'),before);
});

test('planner action addition persists a stable identity and rejects changed source text',()=>{
  const {run,storage,context}=planner();const sent=[];
  context.window.parent={postMessage:message=>sent.push(message)};
  run(`render=()=>{};todoDisplayDate='2026-11-29';state.primetime.tasks=[{text:'Action',done:false}];handleTodoMessage({type:'todo:add',payload:{key:'prime:0',text:'Old',day:todoDisplayDate,target:'q2'}});`);
  assert.equal(sent.length,0);
  run(`handleTodoMessage({type:'todo:add',payload:{key:'prime:0',text:'Action',day:todoDisplayDate,target:'q2'}});`);
  const id=run('state.primetime.tasks[0].integrationId');assert.ok(id);
  assert.equal(JSON.parse(storage.get('achievementPlanner_v1')).primetime.tasks[0].integrationId,id);
  run(`handleTodoMessage({type:'todo:add',payload:{key:'prime:0',text:'Action',day:todoDisplayDate,target:'today'}});`);
  assert.equal(sent.filter(message=>message.type==='achievement-planner:add').length,2);
  assert.equal(run('state.primetime.tasks[0].integrationId'),id);
});

test('completion compare-and-set preserves unrelated planner input and rejects stale or duplicate IDs',()=>{
  const {run}=planner();
  run(`render=()=>{};todoDisplayDate='2026-11-29';plannerReadConfirmed=true;state.primetime.tasks=[{integrationId:'a',text:'Keep',done:false}];handleTodoMessage({type:'todo:completion',payload:{id:'a',expected:false,done:true}});`);
  assert.equal(run('state.primetime.tasks[0].done'),true);
  assert.equal(run('state.primetime.tasks[0].text'),'Keep');
  assert.equal(run(`aoaPrime().at(-1).at(-1)`),'✓');
  run(`handleTodoMessage({type:'todo:completion',payload:{id:'a',expected:false,done:false}});`);
  assert.equal(run('state.primetime.tasks[0].done'),true);
  run(`state.primetime.tasks.push({integrationId:'a',text:'Duplicate',done:true});handleTodoMessage({type:'todo:completion',payload:{id:'a',expected:true,done:false}});`);
  assert.equal(run('state.primetime.tasks[0].done'),true);
});

test('linked completion pulls planner edits, sends only local edits and leaves unknown mismatches unchanged',()=>{
  const {run}=todo();
  run(`const messages=[];postToPlanner=(type,payload)=>messages.push({type,payload});state.tasks=[normalizeTask({id:'book-task-a',title:'Keep title',plannerDone:false,notes:'Keep notes'})];reconcilePlannerCompletion([{id:'a',done:true}]);`);
  assert.equal(run('state.tasks[0].status'),'完了');assert.equal(run('state.tasks[0].plannerDone'),true);
  run(`state.tasks[0].status='未着手';reconcilePlannerCompletion([{id:'a',done:true}]);reconcilePlannerCompletion([{id:'a',done:true}]);`);
  assert.equal(run('messages.length'),1);assert.equal(run('messages[0].payload.expected'),true);assert.equal(run('messages[0].payload.done'),false);
  assert.equal(run('state.tasks[0].title'),'Keep title');assert.equal(run('state.tasks[0].notes'),'Keep notes');
  run(`plannerCompletionPending.clear();delete state.tasks[0].plannerDone;reconcilePlannerCompletion([{id:'a',done:true}]);`);
  assert.equal(run('state.tasks[0].status'),'未着手');assert.equal(run('messages.length'),1);
});

test('completion baseline survives workbook and GAS normalization',()=>{
  const {run}=todo();
  run(`state.tasks=[normalizeTask({id:'book-task-a',title:'A',plannerDone:false}),normalizeTask({id:'book-task-b',title:'B',plannerDone:true})];const restored=stateFromWorkbookRows(buildSheetData());`);
  assert.equal(run('restored.tasks[0].plannerDone'),false);assert.equal(run('restored.tasks[1].plannerDone'),true);
  assert.equal(run('normalizeGasState({state:restored}).tasks[1].plannerDone'),true);
});

test('adding the same planner action to today and q2 keeps one task and its edits',()=>{
  const {run}=todo();
  run(`renderPlannerToday=()=>{};refreshIcons=()=>{};const row={id:'one',text:'Action',day:'2026-11-29',target:'today',quadrant:'1',done:false};addPlannerTodayAction(row);state.tasks[0].notes='Keep';addPlannerTodayAction({...row,target:'q2'});addPlannerTodayAction(row);`);
  assert.equal(run('state.tasks.length'),1);assert.equal(run('state.tasks[0].quadrant'),'q2');
  assert.equal(run('state.tasks[0].notes'),'Keep');assert.equal(run(`isFocusTask(state.tasks[0],'2026-11-29')`),true);
  assert.equal(run('state.tasks[0].plannerDone'),false);
});

test('transient GAS errors allow read-first recovery but conflicts and wrong destination stay paused',()=>{
  const {run}=todo();
  assert.equal(run(`isPersistentGasError(new TypeError('Failed to fetch'))`),false);
  for(const code of ['CONFLICT','WRONG_SPREADSHEET','UPGRADE_REQUIRED','UNAUTHORIZED']) assert.equal(run(`isPersistentGasError({code:'${code}'})`),true);
});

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
  const sheet=name=>({clearContents:()=>tables.set(name,[]),hideSheet:()=>hidden.add(name),getLastRow:()=>tables.get(name).length,getLastColumn:()=>tables.get(name)[0]?.length||0,getMaxColumns:()=>100,getMaxRows:()=>10000,getRange:(r=1,c=1,h=1,w=1)=>({setValues:rows=>{const current=tables.get(name);rows.forEach((row,i)=>current[r-1+i]=row);},getValues:()=>tables.get(name)})});
  const ss={getSheetByName:name=>tables.has(name)?sheet(name):null,insertSheet:name=>{tables.set(name,[]);return sheet(name);}};
  s.context.LockService={getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})};
  s.context.SpreadsheetApp={getActiveSpreadsheet:()=>ss,flush(){}};
  s.context.Utilities={DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_,text)=>[...createHash('sha256').update(text).digest()]};
  s.context.ContentService={createTextOutput:text=>({text,setMimeType(){return this;}}),MimeType:{JSON:'json'}};
  s.run(read('planner/gas/Code.gs'));
  s.run(`state.goals.rinen='long'.repeat(6000);state.goals.vision='long'.repeat(6000);state.settings.apiToken='never cloud';`);
  assert.equal(s.run(`JSON.parse(doPost({postData:{contents:JSON.stringify({protocol:2,baseRevision:'empty',state,sheets:allSheets()})}}).text).ok`),true);
  assert.equal(tables.size,11);
  assert.ok(tables.get('_data').length>1);
  assert.ok(tables.get('_data').every(row=>row[0].length<=40000));
  assert.ok(hidden.has('_data'));
  assert.equal(s.run(`JSON.parse(doGet().text).state.settings.apiToken`),'');
  assert.equal(s.run(`JSON.parse(doGet().text).state.goals.rinen.length`),24000);
  const snapshot=JSON.stringify(tables.get('_data'));
  assert.equal(s.run(`JSON.parse(doPost({postData:{contents:JSON.stringify({protocol:2,baseRevision:'empty',state,sheets:allSheets()})}}).text).conflict`),true);
  assert.equal(JSON.stringify(tables.get('_data')),snapshot);
  assert.equal(s.run(`JSON.parse(doPost({postData:{contents:JSON.stringify({protocol:2,baseRevision:JSON.parse(doGet().text).revision,state,sheets:allSheets()})}}).text).ok`),true);
  assert.ok(hidden.has('_history'));
  assert.equal(JSON.parse(tables.get('_history')[0].slice(3).join('')).goals.rinen.length,24000);
  const committed=JSON.stringify(tables.get('_data'));
  const getSheet=ss.getSheetByName;
  ss.getSheetByName=name=>name==='年間'?{...sheet(name),getRange:()=>({setValues(){throw new Error('write interrupted');}})}:getSheet(name);
  assert.match(s.run(`doPost({postData:{contents:JSON.stringify({protocol:2,baseRevision:JSON.parse(doGet().text).revision,state,sheets:allSheets()})}}).text`),/write interrupted/);
  assert.equal(JSON.stringify(tables.get('_data')),committed);
  ss.getSheetByName=getSheet;
  assert.match(s.run(`doPost({postData:{contents:JSON.stringify({state,sheets:allSheets()})}}).text`),/Reload/);
  assert.equal(JSON.stringify(tables.get('_data')),committed);
  tables.set('Tasks',[['preserve']]);
  assert.match(s.run(`doPost({postData:{contents:JSON.stringify({protocol:2,baseRevision:'empty',state,sheets:allSheets()})}}).text`),/Wrong spreadsheet/);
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
  return {call:context.module.exports,response,calls,context};
}
const site='https://to-do-list-seven-murex-87.vercel.app';
const siteHeaders={host:new URL(site).host,'x-planner-site':'1','sec-fetch-site':'same-origin',origin:site};
const production={PLANNER_GAS_URL:'https://script.google.com/macros/s/planner/exec',VERCEL_ENV:'production',PLANNER_ACCESS_TOKEN:'fixture'};
test('protected production uses site login for load and save without forwarding tokens or cookies',async()=>{
  const s=planner();
  s.run(`location.origin='${site}';location.protocol='https:';state.settings.apiToken='stale'`);
  assert.deepEqual(JSON.parse(s.run("JSON.stringify(apiHeaders(false))")),{'X-Planner-Site':'1'});
  assert.doesNotMatch(s.run("JSON.stringify(apiHeaders(true))"),/stale/);
  for(const name of ['load','save']){
    const p=proxy(name,'',production);
    const body=JSON.parse(s.run('JSON.stringify({protocol:2,baseRevision:"empty",state,sheets:allSheets()})'));
    p.context.fetch=async(url,opts)=>{
      p.calls.push({url,opts});
      if(opts.method==='HEAD')return {status:302,headers:{get:()=>'https://vercel.com/sso-api?test'}};
      return {ok:true,text:async()=>JSON.stringify({protocol:2,ok:true,revision:'a'.repeat(64),state:body.state})};
    };
    await p.call({method:name==='load'?'GET':'POST',url:'/api/'+name,headers:{...siteHeaders,cookie:'private'},body},p.response);
    assert.equal(p.response.code,200);
    assert.equal(p.calls.length,2);
    assert.equal(p.calls[0].url,site+'/api/'+name);
    assert.equal(p.calls[0].opts.redirect,'manual');
    assert.doesNotMatch(JSON.stringify(p.calls),/private|stale|fixture/);
  }
});
test('unprotected, unverified, preview, cross-site and wrong-host requests cannot reach planner GAS',async()=>{
  for(const [env,headers,reply] of [
    [{},{},{status:200}], [{},{},null], [{},{},{status:302,headers:{get:()=>'https://example.com/sso-api'}}],
    [{VERCEL_ENV:'preview'},{}], [{},{host:'other.example'}], [{},{origin:'https://other.example'}],
    [{},{'sec-fetch-site':'cross-site'}], [{},{'x-planner-site':''}], [{PLANNER_ACCESS_TOKEN:''},{} ,{status:200}],
  ]){
    const p=proxy('load','',{...production,...env});
    p.context.fetch=async(url,opts)=>{p.calls.push(opts.method);return reply};
    await p.call({method:'GET',url:'/api/load',headers:{...siteHeaders,...headers}},p.response);
    assert.equal(p.response.code,401);
    assert.ok(p.calls.every(m=>m==='HEAD'));
    if(reply===undefined)assert.equal(p.calls.length,0);
  }
});
test('planner proxy never accepts a login HTML page as a successful save',async()=>{
  const s=planner();
  const body=JSON.parse(s.run('JSON.stringify({protocol:2,baseRevision:"empty",state,sheets:allSheets()})'));
  const p=proxy('save','<html>Sign in</html>',{PLANNER_GAS_URL:'https://script.google.com/macros/s/planner-fixture/exec'});
  await p.call({method:'POST',headers:{},body},p.response);
  assert.equal(p.response.code,502);
  assert.equal(p.response.body.ok,false);
});
test('planner proxy requires a separate configured URL and honors access token',async()=>{
  const s=planner(),body=JSON.parse(s.run('JSON.stringify({protocol:2,baseRevision:"empty",state,sheets:allSheets()})'));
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
  const body=JSON.parse(s.run('JSON.stringify({protocol:2,baseRevision:"empty",state,sheets:allSheets()})'));
  const env={PLANNER_GAS_URL:'https://script.google.com/macros/s/planner/exec'};
  const p=proxy('save',JSON.stringify({protocol:2,ok:true,revision:'a'.repeat(64)}),env);
  await p.call({method:'POST',headers:{},body},p.response);
  assert.equal(p.response.code,200);
  assert.equal(JSON.parse(p.calls[0].options.body).state.settings.apiToken,'');
  body.sheets[0].name='Tasks';
  const bad=proxy('save','ok',env);
  await bad.call({method:'POST',headers:{},body},bad.response);
  assert.equal(bad.calls.length,0);
  const load=proxy('load',JSON.stringify({protocol:2,revision:'a'.repeat(64),state:body.state}),env);
  await load.call({method:'GET',headers:{}},load.response);
  assert.equal(load.response.code,200);
  assert.equal(load.response.body.state.settings.apiToken,'');
});

function cloudFixture(s, initial) {
  let remote=JSON.parse(JSON.stringify(initial)), revision='a'.repeat(64), saves=0;
  s.context.fetch=async(url,options={})=>{
    if(options.method!=='POST') return {ok:true,json:async()=>({protocol:2,revision,state:remote})};
    const body=JSON.parse(options.body);saves++;
    if(body.baseRevision!==revision) return {ok:false,status:409};
    remote=body.state;revision='b'.repeat(64);
    return {ok:true,json:async()=>({ok:true,revision})};
  };
  return {get remote(){return remote;},get saves(){return saves;},change(fn){fn(remote);revision='c'.repeat(64);}};
}
test('planner blocks GAS and sheet URLs before sending credentials; same-site restores access',async()=>{
  const s=planner();
  let calls=0;
  s.context.fetch=async()=>{calls++;throw new Error('unexpected request')};
  for(const url of ['https://script.google.com/macros/s/abc/exec','https://docs.google.com','https://site.example/api/load']){
    s.run(`state.settings.apiUrl=${JSON.stringify(url)};state.settings.apiToken='secret';`);
    await s.run('syncNow()');
    assert.equal(s.run("document.getElementById('syncSettings').hidden"),false);
  }
  assert.equal(calls,0);
  s.run("set('settings.apiUrl','')");
  const fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');
  assert.equal(s.run('plannerReadConfirmed'),true);
  assert.equal(fixture.saves,0);
});

test('planner distinguishes missing or rejected tokens and site login, keeping local input',async()=>{
  const s=planner();
  s.run("set('goals.rinen','local draft');plannerReadConfirmed=true");
  for(const [token,type,expected] of [['','application/json',/未設定/],['bad','application/json',/一致しません/],['bad','text/html',/再ログイン/]]){
    s.run(`state.settings.apiToken=${JSON.stringify(token)}`);
    s.context.fetch=async()=>({ok:false,status:401,headers:{get:()=>type}});
    await s.run('syncNow()');
    assert.match(s.run("document.getElementById('syncMessage').textContent"),expected);
    assert.equal(s.run('plannerReadConfirmed'),false);
    assert.equal(s.run("JSON.parse(localStorage.getItem(KEY)).goals.rinen"),'local draft');
  }
});

test('startup loads existing cloud without writing blank defaults',async()=>{
  const s=planner();const initial=JSON.parse(s.run('JSON.stringify(state)'));initial.goals.rinen='Existing';
  const fixture=cloudFixture(s,initial);await s.run('syncNow()');
  assert.equal(s.run('state.goals.rinen'),'Existing');assert.equal(fixture.saves,0);
});
test('automatic sync saves input and merges independent remote changes',async()=>{
  const s=planner(),fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');
  s.run(`set('goals.rinen','Local input');`);fixture.change(remote=>remote.affirmation.text='Other device');
  await s.run('syncNow()');
  assert.equal(fixture.remote.goals.rinen,'Local input');assert.equal(fixture.remote.affirmation.text,'Other device');
  assert.equal(s.run('state.affirmation.text'),'Other device');assert.equal(fixture.saves,1);
});
test('same field conflict stops automatic writes and preserves both snapshots',async()=>{
  const s=planner(),fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');s.run(`set('goals.rinen','Local');`);fixture.change(r=>r.goals.rinen='Remote');
  await s.run('syncNow()');
  assert.equal(fixture.saves,0);assert.equal(s.run('state.goals.rinen'),'Local');assert.equal(fixture.remote.goals.rinen,'Remote');
  assert.ok(s.storage.get('achievementPlanner_v1_conflict_local'));assert.ok(s.storage.get('achievementPlanner_v1_conflict_cloud'));
});
test('unknown baseline with existing local changes never overwrites either version',async()=>{
  const s=planner(),initial=JSON.parse(s.run('JSON.stringify(state)'));initial.goals.rinen='Cloud';
  const fixture=cloudFixture(s,initial);s.run(`set('goals.rinen','Offline legacy');`);await s.run('syncNow()');
  assert.equal(fixture.saves,0);assert.equal(s.run('state.goals.rinen'),'Offline legacy');
});
test('read failure and old GAS response cannot trigger a save',async()=>{
  for(const result of [{ok:false,status:502},{ok:true,json:async()=>({goals:{}})}]){
    const s=planner();let writes=0;s.run(`set('goals.rinen','Keep');`);
    s.context.fetch=async(_,options)=>{if(options.method==='POST') writes++;return result;};
    await s.run('syncNow()');assert.equal(writes,0);assert.equal(s.run('state.goals.rinen'),'Keep');
  }
});
test('input during a save remains pending until the next acknowledgement',async()=>{
  const s=planner(),fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');s.run(`set('goals.rinen','First');`);
  const fetch=s.context.fetch;let release,entered;
  const posting=new Promise(resolve=>entered=resolve);
  s.context.fetch=async(url,options)=>{if(options.method==='POST'){entered();await new Promise(resolve=>release=resolve);}return fetch(url,options);};
  const pending=s.run('syncNow()');await posting;s.run(`set('goals.rinen','Second');`);release();await pending;
  assert.equal(fixture.remote.goals.rinen,'First');assert.equal(s.run('state.goals.rinen'),'Second');
  s.context.fetch=fetch;await s.run('syncNow()');assert.equal(fixture.remote.goals.rinen,'Second');
});
test('UI navigation does not change the content timestamp or send a cloud write',async()=>{
  const s=planner(),fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');const time=s.run('state.meta.updatedAt');s.run(`set('ui.tab','daily');`);
  assert.equal(s.run('state.meta.updatedAt'),time);await s.run('syncNow()');assert.equal(fixture.saves,0);
});
test('a lost save response is recovered by comparing the latest cloud version',async()=>{
  const s=planner(),fixture=cloudFixture(s,JSON.parse(s.run('JSON.stringify(state)')));
  await s.run('syncNow()');s.run(`set('goals.rinen','Saved but timeout');`);
  const fetch=s.context.fetch;s.context.fetch=async(url,options)=>{const response=await fetch(url,options);if(options.method==='POST')throw new Error('timeout');return response;};
  await s.run('syncNow()');s.context.fetch=fetch;await s.run('syncNow()');
  assert.equal(fixture.saves,1);assert.equal(s.run('syncRecord.base.goals.rinen'),'Saved but timeout');
});
test('proxy returns revision conflicts and rejects unsafe legacy saves',async()=>{
  const s=planner(),body=JSON.parse(s.run('JSON.stringify({protocol:2,baseRevision:"empty",state,sheets:allSheets()})'));
  const env={PLANNER_GAS_URL:'https://script.google.com/macros/s/planner/exec'};
  const p=proxy('save',JSON.stringify({protocol:2,conflict:true}),env);
  await p.call({method:'POST',headers:{},body},p.response);assert.equal(p.response.code,409);
  delete body.baseRevision;const old=proxy('save','ok',env);
  await old.call({method:'POST',headers:{},body},old.response);assert.equal(old.calls.length,0);
});
