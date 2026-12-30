"use strict";

let plannerImportCandidates = [];
let plannerToday = null;
const plannerCompletionPending = new Set();
const plannerCompletionFailed = new Set();

function postToPlanner(type, payload) {
  document.getElementById("plannerBookFrame")?.contentWindow?.postMessage({ type: "todo:" + type, payload }, location.origin);
}

function requestPlannerToday() { postToPlanner("request", { day: state.selectedDate }); }

function reconcilePlannerCompletion(rows) {
  let changed = false;
  const counts = new Map();
  rows.forEach(row => counts.set(row.id, (counts.get(row.id) || 0) + 1));
  for (const row of rows) {
    if (typeof row.done !== "boolean" || counts.get(row.id) !== 1 || plannerCompletionPending.has(row.id) || plannerCompletionFailed.has(row.id)) continue;
    const task = state.tasks.find(task => task.id === `book-task-${row.id}`);
    if (!task) continue;
    const done = task.status === "完了";
    if (done === row.done) {
      if (task.plannerDone !== done) { task.plannerDone = done; changed = true; }
    } else if (typeof task.plannerDone === "boolean") {
      if (done === task.plannerDone) {
        setTaskStatus(task, row.done ? "完了" : "未着手", state.selectedDate);
        task.plannerDone = row.done; changed = true;
      } else {
        plannerCompletionPending.add(row.id);
        postToPlanner("completion", { id: row.id, expected: row.done, done });
      }
    }
  }
  return changed;
}

function renderPlannerToday() {
  const root = document.getElementById("plannerToday");
  if (!root) return;
  if (!plannerToday || plannerToday.day !== state.selectedDate) {
    root.innerHTML = '<h2>手帳の目標と行動</h2><p class="muted">手帳のデータを読み込み中</p>'; return;
  }
  const { goals, actions, completions } = plannerToday;
  const goal = (tab, title, period, text, top = "") => `<section><div class="planner-goal-heading"><h3>${title}</h3><button class="icon-only" type="button" data-action="planner-goal-open" data-sheet="${tab}" title="${title}を編集" aria-label="${title}を編集"><i data-lucide="pencil"></i></button></div><small>${escapeHtml(period)}</small><p>${escapeHtml(text || "未入力")}</p>${top && top !== text ? `<p class="planner-goal-top">最重点：${escapeHtml(top)}</p>` : ""}</section>`;
  const conflicts = completions.filter(row => {
    const task = state.tasks.find(item => item.id === `book-task-${row.id}`);
    return task && typeof task.plannerDone !== "boolean" && (task.status === "完了") !== row.done;
  });
  const open = root.querySelector("details")?.open;
  root.innerHTML = `<div class="planner-goals-today">${goal("monthly","月間目標",plannerToday.month,goals.monthly,goals.monthlyTop)}${goal("weekly","週間目標",`${plannerToday.week} の週`,goals.weekly,goals.weeklyTop)}${goal("daily","日間目標",plannerToday.day,goals.daily)}</div>
    ${conflicts.map(row => `<div class="planner-link-conflict"><span>${escapeHtml(findTask(`book-task-${row.id}`).title)}：完了状態が異なります</span><button class="ghost-btn" data-action="planner-resolve" data-id="${escapeAttr(row.id)}" data-source="planner">手帳に合わせる</button><button class="ghost-btn" data-action="planner-resolve" data-id="${escapeAttr(row.id)}" data-source="todo">To doに合わせる</button></div>`).join("")}
    <details ${open ? "open" : ""}><summary>手帳で決めた行動 <span>${actions.filter(row=>!row.done).length}件未完了</span></summary><div class="planner-today-actions">${actions.map(row => {
      const task = findTask(`book-task-${row.id}`);
      return `<div class="planner-today-action"><div><small>${row.day ? "日間の行動" : "プライムタイム"}${task ? " · 連動中" : ""}</small><p>${escapeHtml(row.text)}</p></div><div class="planner-action-controls">${row.done ? '<span class="muted">完了</span>' : `<button class="ghost-btn" data-action="planner-action-add" data-key="${escapeAttr(row.key)}" data-target="today" ${task && isFocusTask(task,state.selectedDate) ? "disabled" : ""}>${task && isFocusTask(task,state.selectedDate) ? "今日に追加済み" : "今日に追加"}</button><button class="ghost-btn" data-action="planner-action-add" data-key="${escapeAttr(row.key)}" data-target="q2" ${task?.quadrant === "q2" ? "disabled" : ""}>${task?.quadrant === "q2" ? "第2象限に追加済み" : "第2象限へ"}</button>`}</div></div>`;
    }).join("") || '<p class="muted">この日の日間タスク・プライムタイムの行動はまだありません</p>'}</div></details>`;
  if (!plannerToday.ready) root.innerHTML += '<p class="muted" role="status">端末の控えを表示中 · クラウド確認後に完了状態を連動します</p>';
  if (plannerCompletionFailed.size) root.innerHTML += '<p role="status">完了の連動が保留中です。手帳の保存状態を確認し、再読み込みしてください。</p>';
}

function addPlannerTodayAction(row) {
  if (!row || !/^[a-zA-Z0-9-]{1,80}$/.test(row.id) || row.day !== state.selectedDate || !["today","q2"].includes(row.target) || typeof row.text !== "string" || row.done) return;
  const before = JSON.parse(JSON.stringify(state));
  let task = findTask(`book-task-${row.id}`);
  if (!task) {
    task = normalizeTask({ id: `book-task-${row.id}`, title: row.text, quadrant: row.target === "q2" ? "q2" : `q${["1","2","3","4"].includes(row.quadrant) ? row.quadrant : "1"}`, priority: row.pri, estimateMinutes: Math.min(1440,Math.max(0,Number(row.est)||0)), plannerDone: false, order: state.tasks.length });
    state.tasks.push(task);
  }
  if (row.target === "q2") { task.quadrant = "q2"; task.important = true; task.urgent = false; }
  else if (task.status !== "完了") setTaskFocus(task,state.selectedDate,true);
  if (!saveAndRender()) { state = before; render(); return; }
  renderPlannerToday(); refreshIcons();
}
const goalPaths = { create: { name: "創造", color: "#087f8c", icon: "hammer" }, learn: { name: "学び", color: "#7257a6", icon: "book-open" }, health: { name: "健康", color: "#278344", icon: "shield" }, connect: { name: "つながり", color: "#b54d67", icon: "flag" } };
const evolutionThresholds = [0, 100, 300, 700, 1500];
const evolutionNames = ["見習い", "実践者", "専門家", "達人", "導き手"];

function selectedGrowthProject() {
  return state.projects.find(project => project.id === uiConfig.goalProjectId) || state.projects.find(project => project.id === uiConfig.plannerProjectId) || state.projects[0] || null;
}

function goalProgress(project, cutoff = todayISO()) {
  if (!project) return { xp: 0, stage: 0, tasks: 0, q2: 0, routines: 0, plan: {} };
  const { plan } = readPlannerNotes(project.notes);
  const tasks = state.tasks.filter(task => task.projectId === project.id && task.status === "完了" && (!task.completedAt || task.completedAt <= cutoff));
  const ids = new Set(Array.isArray(plan.characterRoutineIds) ? plan.characterRoutineIds : []);
  let routines = 0;
  for (const [date, values] of Object.entries(state.routineLog)) {
    if (!validHistoryDate(date) || date > cutoff) continue;
    routines += Object.entries(values).filter(([id, value]) => ids.has(id) && value === "完了").length;
  }
  const q2 = tasks.filter(task => task.quadrant === "q2").length;
  const xp = tasks.length * 20 + q2 * 10 + routines * 5;
  return { xp, stage: evolutionThresholds.filter(value => xp >= value).length - 1, tasks: tasks.length, q2, routines, plan };
}

function goalCharacter(path, stage) {
  const color = goalPaths[path]?.color || goalPaths.create.color;
  const tool = path === "learn" ? '<path fill="#f5edd7" d="M30 25h9v10h-9z"/><path fill="#7257a6" d="M34 25h2v10h-2z"/>' : path === "health" ? '<path fill="#278344" d="M30 24h10v10l-5 5-5-5z"/><path fill="#fff" d="M34 27h2v7h-2zM32 29h6v2h-6z"/>' : path === "connect" ? '<path fill="#454c56" d="M35 13h2v25h-2z"/><path fill="#d97c94" d="M37 13h8v8h-8z"/>' : '<path fill="#775636" d="M34 20h3v18h-3z"/><path fill="#8b9eaa" d="M30 18h12v6H30z"/>';
  return `<svg class="goal-character stage-${stage}" viewBox="0 0 48 48" role="img" aria-label="${escapeAttr(goalPaths[path]?.name || "創造")}の${evolutionNames[stage]}" shape-rendering="crispEdges"><ellipse cx="24" cy="45" rx="18" ry="2" fill="#dee8e5"/>${stage > 0 ? `<path fill="${color}" opacity=".65" d="M15 20h17l5 22H10z"/>` : ""}<path fill="#263442" d="M17 34h6v10h-6zM26 34h6v10h-6z"/><path fill="${color}" d="M16 20h17v16H16z"/><path fill="#eab896" d="M18 9h13v13H18zM12 22h4v10h-4zM33 22h4v10h-4z"/><path fill="#343c43" d="M17 7h15v6H17zM19 14h2v2h-2zM28 14h2v2h-2z"/>${stage >= 2 ? '<path fill="#b2c5d0" d="M14 21h6v6h-6zM29 21h6v6h-6zM21 24h8v10h-8z"/>' : ""}${stage >= 3 ? '<path fill="#7796a7" d="M16 7h17v5H16zM17 6h15v2H17z"/>' : ""}${stage >= 4 ? '<path fill="#d7a332" d="M17 3h3v3h3V1h3v5h3V3h3v6H17z"/>' : ""}${tool}</svg>`;
}

function renderGoalCompanion() {
  const root = document.getElementById("goalCompanion");
  if (!root) return;
  const project = selectedGrowthProject();
  if (!project) { root.innerHTML = '<button class="ghost-btn" type="button" data-action="open-planner-book"><i data-lucide="book-open"></i><span>目標を書く</span></button>'; return; }
  let progress;
  try { progress = goalProgress(project); } catch { root.innerHTML = '<p>目的の保存データを確認してください。成長設定は変更していません。</p>'; return; }
  const day=state.selectedDate, tally=goalTaskTally(project.id,day),plan=progress.plan;
  const ids=new Set(plan.characterRoutineIds||[]);
  const entries=executionRecords().filter(r=>r.date===day && (r.type==="task"?r.projectId===project.id:ids.has(r.key.slice(("routine:"+day+":").length))));
  const open = root.querySelector(".goal-growth-settings")?.open;
  const logged=root.querySelector(".goal-day-log")?.open;
  root.innerHTML = `<div class="ledger-head"><label for="growthProject">目的別の進み具合</label><select id="growthProject">${state.projects.map(p=>`<option value="${escapeAttr(p.id)}" ${p.id===project.id?"selected":""}>${escapeHtml(p.name)}</option>`).join("")}</select></div>
    ${project.purpose||plan.vision?`<p class="ledger-purpose">${escapeHtml(project.purpose||plan.vision)}</p>`:""}
    <div class="ledger-count"><i data-lucide="circle-check"></i><strong>${tally.done}<small> / ${tally.total}件</small></strong><span>関連タスク完了</span></div>
    ${tally.total?`<progress class="ledger-meter" value="${tally.done}" max="${tally.total}" aria-label="関連タスクの完了数"></progress>`:'<p class="muted">この目的に紐づいたタスクはまだありません。</p>'}
    ${entries.length?`<details class="goal-day-log" ${logged?"open":""}><summary>${formatMonthDay(day)}に達成した行動 · ${entries.length}件</summary><ul>${entries.map(r=>`<li>${escapeHtml(r.title)}</li>`).join("")}</ul></details>`:""}
    <details class="goal-growth-settings" ${open ? "open" : ""}><summary>関連する日課・始めるきっかけ</summary><div class="goal-settings-grid"><label class="field"><span>いつ・何をした後に</span><textarea data-goal-setting="actionCue" rows="1" placeholder="例：朝のコーヒーを飲んだら">${escapeHtml(plan.actionCue || "")}</textarea></label><label class="field"><span>最初の小さな一歩</span><textarea data-goal-setting="firstAction" rows="1" placeholder="例：見出しを1つ書く">${escapeHtml(plan.firstAction || "")}</textarea></label></div><fieldset><legend>この目標につながる日課</legend>${state.routines.map(routine => `<label class="goal-routine-choice"><input type="checkbox" data-growth-routine="${escapeAttr(routine.id)}" ${(plan.characterRoutineIds || []).includes(routine.id) ? "checked" : ""}/><span>${escapeHtml(routine.title)}</span></label>`).join("") || '<span>日課はまだありません</span>'}</fieldset></details>`;
  root.querySelectorAll("textarea").forEach(growDeskTextarea);
}

function growDeskTextarea(input) { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; }

function saveGrowthSetting(key, value) {
  const project = selectedGrowthProject();
  if (!project || !["characterPath", "characterRoutineIds", "actionCue", "firstAction"].includes(key)) return;
  const data = readPlannerNotes(project.notes);
  data.plan = { ...data.plan, [key]: value };
  const notes = PLANNER_PREFIX + JSON.stringify(data);
  if (notes.length > 45000) throw new Error("目標のメモが長すぎます");
  project.notes = notes;
  scheduleSave();
}

function deskTaskRow(task, candidate = false) {
  return `<div class="desk-item"><input type="checkbox" data-task-toggle="${escapeAttr(task.id)}" aria-label="${escapeAttr(task.title)}を完了"/><div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.nextAction || taskDeadlineLabel(task))}</small></div><button class="icon-only" type="button" data-action="desk-start" data-id="${escapeAttr(task.id)}" title="${candidate ? "今日に追加して5分だけ始める" : "5分だけ始める"}" aria-label="${escapeAttr(task.title)}を5分だけ始める"><i data-lucide="play"></i></button></div>`;
}

let routeChoice = "";
let routeTopKey = "";
let routeCandidates = [];
let routePools = [[],[]], routeDay = "", routePicks = ["",""];

function firstMove(task) {
  if(task.nextAction?.trim()) return task.nextAction.trim();
  if(/メール|返信|受信/.test(task.title)) return "対象のメッセージを1通開き、返す要点を一行書く";
  if(/確認|リサーチ|調査/.test(task.title)) return "確認先をひとつ開き、知りたいことを一行書く";
  if(/資料|作成|原稿|企画/.test(task.title)) return "作業ファイルを開き、最初の見出しをひとつ書く";
  return "最初に必要なものを手元にひとつ用意する";
}
const expeditionStages = [
  {name:"出発地点", icon:"compass"}, {name:"野営地", icon:"tent"},
  {name:"前哨基地", icon:"house"}, {name:"完成した拠点", icon:"castle"}
];

function expeditionProgress(tasks, log, day) {
  const finished = tasks.filter(task => task.status === "完了" && task.completedAt === day);
  const future = finished.filter(task => task.quadrant === "q2").length;
  const counts = [finished.length - future, future, Object.values(log[day] || {}).filter(v => v === "完了").length];
  return {counts, stage:counts.filter(Boolean).length};
}

// Draw terrain and buildings on one pixel grid at both map and camp scales.
function campArt(stage) {
  const tent = '<g><path fill="#a34b37" d="M9 37l11-15 14 16-13 5z"/><path fill="#ef9566" d="M20 22l12 1 13 14-11 1z"/><path fill="#553a36" d="M16 38l4-10 7 13z"/></g>';
  const lodge = '<g><path fill="#e0b781" d="M43 26l14 4v12l-14-4z"/><path fill="#ae805c" d="M57 30l13-5v13l-13 4z"/><path fill="#396b86" d="M38 26l9-12 15 4-7 13z"/><path fill="#27485f" d="M55 31l7-13 11 8z"/><path fill="#54453e" d="M48 31l4 1v8l-4-1z"/></g>';
  const fort = '<g><path fill="#e3d4b4" d="M29 16h21v15l-21-2z"/><path fill="#aba6a2" d="M50 16l5-3v16l-5 2z"/><path fill="#c19e83" d="M27 10h5v4h5v-4h6v4h5v-4h5v9H27z"/><path fill="#53454c" d="M35 29v-7l3-3 4 3v8z"/><path stroke="#665445" stroke-width="2" d="M39 12V1"/><path fill="#cc4b54" d="M40 1h11l-3 3 3 2H40z"/></g>';
  return `<svg class="camp-art" viewBox="0 0 84 58" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path fill="#806849" d="M2 37l37-13 43 11v7L44 57 2 45z"/><path fill="#669353" d="M2 35l37-14 43 12v5L44 53 2 41z"/><path fill="#a9ca75" d="M2 35l37-14 43 12-38 16z"/><path fill="#e8cf94" d="M17 37l14-7 25 5 7 5-7 3-7-6-16-3-10 5z"/><path fill="#47754f" d="M6 30l5-10 5 10h-3v5H9v-5zM68 30l5-12 5 12h-3v5h-4v-5z"/>${stage>=3?fort:""}${stage>=2?lodge:""}${stage>=1?tent:'<path stroke="#76573f" stroke-width="2" d="M30 38V22"/><path fill="#d65c55" d="M31 22h9l-3 3 3 2h-9z"/>'}<path fill="#9f573c" d="M43 42h8v3h-8z"/><path fill="#f39244" d="M43 42l3-7 2 3 2-2 1 6z"/></svg>`;
}

let cityRegion = null, citySelected = "";
function campDays(records) {
  const days = new Map();
  for (const r of records) {
    if (!r.date) continue;
    if (!days.has(r.date)) days.set(r.date,[0,0,0]);
    days.get(r.date)[r.type==="routine"?2:r.quadrant==="q2"?1:0]++;
  }
  return [...days].sort(([a],[b])=>b.localeCompare(a)).map(([day,counts])=>({day,counts,stage:counts.filter(Boolean).length}));
}

// Group older days first and keep each overview small enough for touch targets.
function cityBlocks(days) {
  const slots=Math.min(16,days.length),blocks=[];
  for(let i=0,start=0;i<slots;i++){
    const end=start+Math.floor(days.length/slots)+(i<days.length%slots?1:0);
    blocks.push(days.slice(start,end));start=end;
  }
  return blocks;
}

function cityPoint(i) {
  const row=Math.floor(i/4),col=row%2?3-i%4:i%4;
  return {x:46+col*84,y:41+row*66+(col%2?6:0)};
}

function cityLandscape(points,h,total) {
  const road=points.map(({x,y},i)=>`${i?"L":"M"}${x} ${y+5}`).join(" ");
  const trees=(x,y)=>`<g transform="translate(${x} ${y})"><path fill="#766849" d="M4 7h2v5H4z"/><path fill="#528967" d="M0 8l5-8 5 8z"/><path fill="#71a07b" d="M2 5l3-7 4 7z"/></g>`;
  return `<svg viewBox="0 0 360 ${h}" preserveAspectRatio="none" aria-hidden="true" class="city-terrain"><defs><pattern id="city-grass" width="21" height="19" patternUnits="userSpaceOnUse"><path stroke="#bfd59c" d="M2 6h3m7 9h2"/></pattern></defs><rect width="360" height="${h}" fill="#dbe9be"/><rect width="360" height="${h}" fill="url(#city-grass)"/>
    <path fill="none" stroke="#a2cbbd" stroke-width="17" d="M342 -8Q315 22 339 50T353 110T337 170T352 232T342 310"/><path fill="none" stroke="#8cc6d6" stroke-width="10" d="M342 -8Q315 22 339 50T353 110T337 170T352 232T342 310"/>
    ${[0,1,2,3].flatMap(r=>[trees(6,r*66+10),trees(15,r*66+17),trees(235,r*66+6)]).join("")}
    <path d="${road}" class="city-road-border"/><path d="${road}" class="city-road"/>
    ${points.slice(1).map((b,i)=>{const a=points[i];return `<path fill="#8b6839" transform="translate(${(a.x+b.x)/2} ${(a.y+b.y)/2+5}) rotate(${Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI})" d="M-3-2.5L2 0l-5 2.5 1-2.5z"/>`;}).join("")}
    ${total>=4?'<g transform="translate(80 57)"><ellipse rx="9" ry="5" fill="#829994"/><ellipse cy="-2" rx="7" ry="3" fill="#76c4d3"/><path stroke="#fff" fill="none" d="M0-2v-8m0 4q-4-5-5 0m5 0q4-5 5 0"/></g>':""}
    ${total>=8?'<g transform="translate(249 61)"><path fill="#ca966a" d="M-5 2h10l2-12H-4z"/><path fill="#a45b49" d="M-7-10l6-6 7 6z"/><path stroke="#fffae5" stroke-width="3" d="M-7-17L6-4m-13 0L6-17"/></g>':""}
    ${total>=16?'<g transform="translate(338 63) rotate(-15)"><path fill="#976b45" d="M-12-3h24v8h-24z"/><path stroke="#ead2ab" d="M-12-4h24m-24 8h24m-18-8v8m7-8v8"/></g>':""}</svg>`;
}

function streetBuilding(kind) {
  return kind==="bakery"
    ? '<path fill="#b88364" d="M4 22h27v18H4z"/><path fill="#674842" d="M23 7h5v12h-5z"/><path fill="#bf6648" d="M1 22l16-14 17 14v3H1z"/><path fill="#ffe1ab" d="M6 26h10v8H6z"/><path fill="#514943" d="M20 29h7v11h-7z"/><path fill="#e9b25c" d="M7 31q4-8 8 0z"/>'
    : '<path fill="#8f7452" d="M2 35l17-6 14 5v5l-16 5-15-5z"/><path fill="#85a369" d="M2 34l17-6 14 5-16 6z"/><path fill="#7d604c" d="M14 21h4v13h-4z"/><path fill="#3e7959" d="M4 21V12h5V7h12v4h5v12h-7v4H9v-6z"/><path fill="#eba572" d="M8 15h4v4H8zm10-3h4v4h-4z"/>';
}

function tradeStreet(buildings) {
  if (!buildings.length) return "";
  const tiles=buildings.slice(-10).map((b,i)=>`<g transform="translate(${4+i*33} 0)">${streetBuilding(b)}</g>`).join("");
  const bakeries=buildings.filter(b=>b==="bakery").length;
  return `<div class="trade-street"><strong>職人街</strong><small>パン工房 ${bakeries}軒 · 果樹園 ${buildings.length-bakeries}区画</small><svg viewBox="0 0 340 48" aria-hidden="true"><path fill="#bbd598" d="M0 33h340v15H0z"/><path stroke="#c09d73" stroke-width="3" d="M0 43h340"/>${tiles}</svg></div>`;
}

function depotScene(count,level) {
  const crate=(x,y)=>`<g transform="translate(${x} ${y})"><path fill="#bb784d" stroke="#684e3b" d="M0 0h12v9H0z"/><path stroke="#f1c38b" stroke-width="2" d="M1 2h10M2 8l8-6"/></g>`;
  const stack=n=>Array.from({length:Math.min(n,18)},(_,i)=>crate(14+(i%5)*13,68-Math.floor(i/5)*10)).join("");
  return `<svg class="trade-scene" viewBox="0 0 320 84" aria-hidden="true"><path fill="#dfede9" d="M0 0h320v84H0z"/><path fill="#c4d9b4" d="M0 54l42-17 34 11 55-19 52 21 50-13 87 20v27H0z"/><path fill="#97b68c" d="M0 58h320v26H0z"/><path fill="#d9c294" d="M0 72h320v9H0z"/><path fill="#739487" d="M8 34h72v4H8zM10 39h3v29h-3zM75 39h3v29h-3z"/>${stack(count)}
    <g class="trade-cart">${level?'<path fill="#bc7950" stroke="#62493a" stroke-width="2" d="M119 56h39l-4 13h-29z"/><path stroke="#674f43" stroke-width="3" d="M157 60l10-7"/><path fill="#414e4d" d="M124 69h8v7h-8zm23 0h8v7h-8z"/>':'<path fill="#a87a51" d="M129 65h21v6h-21z"/>'}${count||level===2?crate(132,49):""}${level===2?'<path fill="#314f60" d="M162 53h8v13h-8zM163 65h3v8h-3zm6 0h3v8h-3z"/><path fill="#c89066" d="M162 45h8v8h-8z"/><path fill="#ba6247" d="M161 44h10v4h-10z"/>':""}</g>
    <path fill="#d9ac7a" d="M230 41h68v31h-68z"/><path fill="#687c7d" d="M225 43l14-20h48l15 20z"/><path fill="#af5140" d="M225 42h77v6h-77z"/><path fill="#f1d4a4" d="M232 42h9v6h-9zm19 0h9v6h-9zm19 0h9v6h-9zm19 0h9v6h-9z"/><path fill="#5a655e" d="M239 52h14v13h-14zm25 0h15v20h-15z"/><path fill="#e5b553" d="M287 63h10v4h-10zm-3 5h14v4h-14z"/></svg>`;
}

let tradeMessage="";
function renderTradeDepot(records) {
  const el=document.getElementById("tradeDepot"); if(!el) return;
  let t=normalizeTrade(state.trade);
  if(t.level===2) t=tradeAutoDeliver(t,records);
  const waiting=t.level===2?0:tradeQueue(t,records).length, capacity=t.level?6:2,coins=tradeCoins(t);
  const btn=(action,icon,label,enabled)=>`<button type="button" class="ghost-btn" data-trade="${action}" data-action="trade" ${enabled?"":"disabled"}><i data-lucide="${icon}"></i>${label}</button>`;
  const next=t.level===0?6:t.level===1?18:12;
  el.innerHTML=`<div class="camp-map-head"><h3>街の交易所</h3><strong>${coins} コイン</strong></div>${depotScene(waiting,t.level)}
    <div class="trade-readout"><span>集荷場 <b>${waiting}箱</b></span><span>${["手運び","荷車","配達人"][t.level]}</span><span>市場 <b>配送済み ${t.delivered.length}箱</b></span></div>
    <p>${t.level===2?"配達人が自動配送中。職人街の次の建物を選べます。":!waiting?"タスク・日課を1つ完了すると、木箱が1箱届きます。":waiting>capacity?`積み残し ${waiting-capacity}箱。倉庫で次の便を待っています。`:"市場の受取価格：1箱につき3コイン"}</p>
    <div class="trade-buttons">${t.level<2?btn("ship","package-check",`${Math.min(capacity,waiting)}箱を運ぶ`,waiting>0):""}${t.level===0?btn("cart","shopping-cart","荷車を買う · 6",coins>=6):t.level===1?btn("hire","user-round-plus","配達人を雇う · 18",coins>=18):btn("bakery","store","パン工房を建てる · 12",coins>=12)+btn("garden","trees","果樹園を造る · 12",coins>=12)}</div>
    <small>${["荷車で1便の積載量が2箱から6箱に","配達人は新しい木箱も自動で換金","建設した施設は冒険マップの職人街へ"][t.level]}${coins<next?` · あと${next-coins}コイン`:""}</small><output class="trade-receipt" role="status">${tradeMessage}</output>`;
}

function civicHouse(i) {
  return [
    '<path fill="#f2d2a0" d="M4 18h24v18H4z"/><path fill="#ad5946" d="M1 18L16 5l15 13v3H1z"/><path fill="#614e42" d="M8 24h5v6H8zm10 1h6v11h-6z"/>',
    '<path fill="#dbc99f" d="M3 16h27v19H3z"/><path fill="#507e83" d="M0 16L16 6l17 10v3H0z"/><path fill="#617475" d="M6 22h4v9H6zm9 0h4v9h-4zm9 0h4v9h-4z"/><path fill="#998b73" d="M1 33h31v3H1z"/>',
    '<path fill="#bd966f" d="M9 11h15v25H9z"/><path fill="#616f8a" d="M6 12L16 0l11 12z"/><circle fill="#fff5cd" cx="16" cy="18" r="5"/><path stroke="#524b44" fill="none" d="M16 14v4h3"/><path fill="#635744" d="M14 29h5v7h-5z"/>'
  ][i%3];
}

function roadScene(p) {
  const first=Math.max(0,p.built-5);
  const plots=Array.from({length:6},(_,i)=>{
    const x=7+i*48, art=civicHouse(first+i);
    if(first+i<p.built) return `<g transform="translate(${x} 6)">${art}</g>`;
    if(first+i===p.built) return `<g transform="translate(${x} 6)"><g opacity=".19">${art}</g><svg y="${36-p.step*9}" width="34" height="${p.step*9}" viewBox="0 ${36-p.step*9} 34 ${p.step*9||1}">${art}</svg><path stroke="#916f48" stroke-width="2" d="M1 36V20m30 16V21M0 27h32"/></g>`;
    return `<path stroke="#a5b7a0" stroke-dasharray="3 3" d="M${x} 42h30"/>`;
  }).join("");
  return `<svg class="road-panorama" viewBox="0 0 292 50" aria-hidden="true"><rect width="292" height="50" fill="#e5efea"/><path fill="#cfdfc2" d="M0 31l34-13 35 10 48-14 53 18 45-15 77 17v16H0z"/><path fill="#b9cda7" d="M0 38h292v12H0z"/><path fill="#d9bc88" d="M0 44h292v5H0z"/>${plots}</svg>`;
}

function roadCaption(p) {
  return `第${1+Math.floor(p.built/6)}街区 · 完成 ${p.built}棟`;
}

function renderCampMap(records) {
  renderTradeDepot(records);
  const now=todayISO(), latestRoad=roadWork(records,now),hud=document.getElementById("roadWork");
  if(hud){
    const p=state.selectedDate<now?roadWork(records,state.selectedDate):latestRoad;
    hud.innerHTML=`<div class="camp-map-head"><h3>達成で育つ街道</h3><small>${roadCaption(p)}</small></div>${roadScene(p)}<div class="road-meter"><strong>${p.next}を建設中</strong><progress value="${p.step}" max="4" aria-label="${p.next}の建設進捗"></progress><b>${p.step}/4</b></div><small>完了で自動建設：To do・日課 +1、第二象限 +2</small>`;
  }
  const root=document.getElementById("campMap");
  if (!root) return;
  const days=campDays(records).reverse(),total=days.length;
  const header=`<div class="camp-map-head"><h3>冒険の街</h3><strong>累計 ${total} 拠点</strong></div>`;
  const street=(latestRoad.units?`<div class="trade-street"><strong>達成で育った街道</strong><small>${roadCaption(latestRoad)}</small>${roadScene(latestRoad)}</div>`:"")+tradeStreet(state.trade?.buildings||[]);
  if(!total){root.innerHTML=header+'<p>タスクか日課を完了すると、最初の拠点が建ちます。</p>'+street;return;}
  let visible=cityRegion?days.filter(d=>d.day>=cityRegion[0]&&d.day<=cityRegion[1]):days;
  if(!visible.length){cityRegion=null;visible=days;}
  const blocks=cityBlocks(visible),points=blocks.map((_,i)=>cityPoint(i)),h=22+66*Math.ceil(blocks.length/4);
  const selected=visible.find(d=>d.day===citySelected)||visible.at(-1);
  const latest=days.at(-1).day,first=days[0].day;
  const next=[[4,"噴水広場"],[8,"風車"],[16,"川の橋"]].find(([n])=>total<n);
  const nodes=blocks.map((block,i)=>{
    const start=block[0].day,end=block.at(-1).day,group=block.length>1;
    const stage=block.reduce((n,d)=>Math.max(n,d.stage),0);
    const label=group?`${start}〜${end}の地区、${block.length}拠点`:`${start}の${expeditionStages[stage].name}`;
    return `<button type="button" class="city-node ${end===latest?"is-latest":""}" style="left:${points[i].x/360*100}%;top:${points[i].y/h*100}%" data-action="${group?"city-region":"city-select"}" data-id="${start}" data-end="${end}" aria-label="${label}" ${group?"":`aria-pressed="${start===selected.day}"`}>${campArt(stage)}<b>${group?block.length+"拠点":start.slice(5).replace("-","/")}</b></button>`;
  }).join("");
  root.innerHTML=header+`<div class="city-atlas" style="aspect-ratio:360/${h}">${cityLandscape(points,h,total)}${nodes}</div>
    ${street}<div class="city-key"><span>起点 ${first.replaceAll("-","/")}</span><span>最新 ${latest.replaceAll("-","/")}</span></div>
    <p class="city-milestone">${next?`次の建設：${next[1]}（あと${next[0]-total}日分の拠点）`:"噴水広場・風車・川の橋が完成"}</p>
    ${cityRegion?'<button type="button" class="ghost-btn" data-action="city-all">街全体に戻る</button>':""}
    <div class="city-inspect"><div><strong>${selected.day} · ${expeditionStages[selected.stage].name}</strong><small>直近 ${selected.counts[0]}件　第二象限 ${selected.counts[1]}件　日課 ${selected.counts[2]}回</small></div><button type="button" class="ghost-btn" data-action="camp-day" data-id="${selected.day}">達成記録へ</button></div>`;
}

let priorityDraft;
function prioritySource() {
  return JSON.stringify([state.selectedDate, getFocusTasks().map(t => [t.id,t.status,t.title]), priorityQueue()[0]?.id]);
}

function openPriorityPicker() {
  const tasks = getFocusTasks();
  if (!tasks.length || state.selectedDate !== todayISO()) return;
  const ids = priorityQueue(tasks).map(t => t.id);
  priorityDraft = {source:prioritySource(), ids:ids.slice(0,3)};
  const options = document.getElementById("priorityOptions");
  options.innerHTML = tasks.map(task => {
    const title = escapeHtml(task.title);
    const choices = [1,2,3].slice(0,tasks.length).map(rank =>
      `<button type="button" data-action="priority-assign" data-id="${escapeAttr(task.id)}" data-rank="${rank}" aria-label="${escapeAttr(task.title)}を${rank}位にする">${rank}位</button>`
    ).join("");
    return `<div class="rank-option"><span>${title}<small>${escapeHtml(quadrantMeta[task.quadrant]?.label || "")}${task.status==="保留"?" · 保留（選択で解除）":""}</small></span><div>${choices}</div></div>`;
  }).join("");
  updateRankButtons();
  document.getElementById("priorityDialog").showModal();
  options.scrollTop = 0;
}

function updateRankButtons() {
  const ids = priorityDraft.ids;
  for (const button of document.getElementById("priorityOptions").querySelectorAll("button")) {
    const index = Number(button.dataset.rank)-1;
    button.setAttribute("aria-pressed", String(ids[index] === button.dataset.id));
    button.disabled = index > ids.length || (index === ids.length && ids.includes(button.dataset.id));
  }
}

function assignPriority(id, rank) {
  const ids = priorityDraft.ids;
  const index = rank-1, old = ids.indexOf(id);
  if (!Number.isInteger(index) || index < 0 || index > 2 || index > ids.length || !getFocusTasks().some(t=>t.id===id)) return;
  if (old !== -1) {
    if (index === ids.length) return;
    ids[old] = ids[index];
  }
  ids[index] = id;
  updateRankButtons();
}

function commitPriorities() {
  const dialog = document.getElementById("priorityDialog");
  if (priorityDraft.source !== prioritySource() || state.selectedDate !== todayISO()) {
    dialog.close();
    showNotice("タスクが更新されました。もう一度選んでください");
    return;
  }
  const {ids} = priorityDraft;
  const tasks = getFocusTasks();
  const top = ids.map(id => tasks.find(t=>t.id===id));
  for (const task of top) if (task.status === "保留") task.status = "未着手";
  prioritizeFocusTasks(top);
  routeChoice = "";
  routePicks = ["",""];
  dialog.close();
  savePriorityOrder("今日の優先順を保存しました");
}

function movePriority(id, destination, source) {
  if (state.selectedDate !== todayISO() || source !== prioritySource() || (sprint && sprint.status !== "finished")) return false;
  const top = priorityQueue().slice(0,3);
  const from = top.findIndex(task=>task.id===id);
  if (from < 0 || !Number.isInteger(destination) || destination < 0 || destination >= top.length || destination === from) return false;
  const [task] = top.splice(from,1);
  top.splice(destination,0,task);
  prioritizeFocusTasks(top);
  return savePriorityOrder("今日の優先順を変更しました");
}

function bindPriorityDrag(board) {
  let drag = null;
  let suppressClick = false;
  const handles = ".priority-grip";
  function finish(event) {
    if (!drag || (event.pointerId != null && drag.pointerId !== event.pointerId)) return;
    const {row,rows,active,id,source,target} = drag;
    drag = null;
    row.classList.remove("rank-moving");
    row.style.removeProperty("transform");
    for (const item of rows) item.classList.remove("rank-before","rank-after");
    if (active && event.type==="pointerup" && row.isConnected) {
      suppressClick = true;
      movePriority(id,target,source);
    }
  }
  board.addEventListener("click", event => {
    if (suppressClick && event.detail) {
      event.preventDefault();
      event.stopPropagation();
    }
    suppressClick = false;
  }, true);
  board.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (drag && !drag.row.isConnected) drag = null;
    if (drag || event.button!==0 || !event.isPrimary) return;
    const handle = event.target.closest(event.pointerType==="mouse" ? ".priority-grip,.priority-row" : handles);
    const row = handle?.closest("[data-rank-id]");
    if (!row || !row.querySelector(handles)) return;
    const rows = Array.from(row.parentElement.children);
    drag = {pointerId:event.pointerId,source:prioritySource(),id:row.dataset.rankId,row,rows,
      from:rows.indexOf(row),start:event.pageY,active:false,target:-1};
    handle.setPointerCapture(event.pointerId);
  });
  board.addEventListener("pointermove", event => {
    if (!drag || drag.pointerId!==event.pointerId) return;
    const offset = event.pageY-drag.start;
    if (!drag.active && Math.abs(offset)<5) return;
    drag.active = true;
    drag.row.classList.add("rank-moving");
    drag.row.style.transform = `translateY(${offset}px)`;
    const bounds = drag.row.parentElement.getBoundingClientRect();
    drag.target = -1;
    if (event.clientX>=bounds.left && event.clientX<=bounds.right && event.clientY>=bounds.top && event.clientY<=bounds.bottom) {
      // Use the stationary siblings as drop targets; the lifted row follows the pointer.
      drag.target = drag.rows.findIndex((item,i)=>{
        if (i===drag.from) return false;
        const rect=item.getBoundingClientRect();
        return event.clientY>=rect.top && event.clientY<rect.bottom;
      });
    }
    drag.rows.forEach((item,i)=>{
      item.classList.toggle("rank-before",i===drag.target && i<drag.from);
      item.classList.toggle("rank-after",i===drag.target && i>drag.from);
    });
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture"]) board.addEventListener(name,finish);
  window.addEventListener("blur",finish);
  board.addEventListener("keydown", event => {
    const handle = event.target.closest(handles);
    if (!handle || !["ArrowUp","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const row = handle.closest("[data-rank-id]");
    const index = Array.from(row.parentElement.children).indexOf(row)+(event.key==="ArrowUp"?-1:1);
    if (movePriority(row.dataset.rankId,index,prioritySource())) board.querySelectorAll(handles)[index]?.focus({preventScroll:true});
  });
}

function priorityStrip(queue, selectedId, controls) {
  if (!queue.length && !getFocusTasks().length) return "";
  const mode = state.dailyReviews[state.selectedDate]?.priorityMode;
  const status = mode === "manual" ? "手動で調整済み" : mode === "auto" ? "自動整理済み" : "";
  const rows = queue.slice(0, 3).map((task, index) => {
    const reason = [
      task.dueDate && taskDeadlineLabel(task),
      quadrantMeta[task.quadrant]?.label,
      "優先度" + task.priority,
      task.status === "進行中" && "進行中",
    ].filter(Boolean).join(" · ");
    const current = selectedId === task.id;
    const grip = queue.length>1 ? `<button type="button" class="priority-grip" title="ドラッグまたは上下キーで並べ替え" aria-label="${escapeAttr(task.title)}の順位を変更" aria-keyshortcuts="ArrowUp ArrowDown" data-action="priority-open"><i data-lucide="grip-vertical"></i></button>` : "";
    return `<li class="${current?"picked":""}" data-rank-id="${escapeAttr(task.id)}">
      <div class="priority-main">${grip}
      <button type="button" class="priority-row" data-action="priority-preview" data-id="${escapeAttr(task.id)}" aria-pressed="${current}"><b>${index+1}</b><span>${current?"<small>今やる1件</small>":""}<strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(reason)}</small></span></button>
      </div>
      ${current?controls:""}</li>`;
  });
  return `<section class="priority-strip" aria-label="今日の優先順">
    <div><h3>今日の優先順</h3><small>${status}</small>
      <button type="button" class="ghost-btn rank-open" data-action="priority-open"><i data-lucide="list-ordered"></i>選ぶ</button>
      <button class="icon-only" type="button" data-action="prioritize-today" title="今日の優先順を再計算" aria-label="今日の優先順を再計算"><i data-lucide="refresh-cw"></i></button>
    </div><ol>${rows.join("")}</ol></section>`;
}

function renderRouteBoard(near = routeCandidates[0], future = routeCandidates[1]) {
  const root = document.getElementById("routeBoard");
  if (!root) return;
  const day = state.selectedDate, historical = day !== todayISO();
  const queue = historical ? [] : priorityQueue();
  const selected = routeChoice || (queue[0]?.quadrant === "q2" || !near ? "future" : "near");
  const task = selected === "future" ? future : near;
  const active = sprint && sprint.status !== "finished";
  const gate = (key,label,icon) => `<button type="button" data-action="route-choice" data-route="${key}" aria-pressed="${selected===key}"><i data-lucide="${icon}"></i>${label}</button>`;
  // Historical views keep the goal ledger and do not offer a new sprint.
  const pool=routePools[selected==="future"?1:0];
  const picker=pool.length>1?`<label class="nudge-picker">別の候補<select data-route-pick="${selected}">${pool.map(t=>`<option value="${escapeAttr(t.id)}" ${t.id===task?.id?"selected":""}>${escapeHtml(t.title)}</option>`).join("")}</select></label>`:"";
  const focusTask=active?findTask(sprint.taskId):task;
  const goal=focusTask?.projectId && state.projects.find(p=>p.id===focusTask.projectId);
  if (historical) {root.innerHTML="";return;}
  const heading = `<strong>${escapeHtml(focusTask?.title || "対象のタスクはありません")}</strong>`;
  if(active){
    root.innerHTML=`<div class="route-launch"><div><small>${sprint.status==="paused"?"休憩中":"集中中"}</small>${heading}</div><button type="button" class="ghost-btn" data-action="route-timer"><i data-lucide="timer"></i>タイマーへ</button></div>`;
    return;
  }
  const cue = task?.nextAction?.trim()
    ? `<p class="nudge-cue"><small>自分で決めた一歩</small>${escapeHtml(firstMove(task))}</p>` : "";
  const controls = task ? `<div class="priority-tools">${goal?`<small>${escapeHtml(goal.name)}</small>`:""}${cue}
    <div class="nudge-actions">
      <button type="button" class="primary-btn" data-action="desk-start" data-minutes="2" data-id="${escapeAttr(task.id)}"><i data-lucide="play"></i>まず2分始める</button>
      ${isFocusTask(task, day)?`<button type="button" class="ghost-btn" data-action="complete-task" data-id="${escapeAttr(task.id)}"><i data-lucide="check"></i>完了</button>`:""}
    </div></div>` : '<button type="button" class="ghost-btn" data-action="route-add"><i data-lucide="plus"></i>タスクを書く</button>';
  const other = queue.slice(0,3).some(t=>t.id===task?.id) ? "" : `<div class="route-launch">${heading}${controls}</div>`;
  const expanded = root.querySelector(".route-switch")?.open;
  root.innerHTML = other + priorityStrip(queue, task?.id, controls) +
    `<details class="route-switch" ${expanded?"open":""}><summary>別のタスクを選ぶ</summary><div class="route-choice" role="group" aria-label="取り組む領域">${gate("near","直近のTo do","flag")}${gate("future","第二象限","sprout")}</div>${picker}</details>`;
}

function renderActionDesk() {
  renderPlannerToday();
  requestPlannerToday();
  const root = document.getElementById("actionDesk");
  if (!root) return;
  const open = new Set([...root.querySelectorAll("details[open]")].map(el => el.dataset.lane));
  const near = getFocusTasks().filter(task => task.quadrant !== "q2");
  const q2 = getFocusTaskGroupTasks("q2");
  const project = selectedGrowthProject();
  const candidates = state.tasks.filter(task => task.quadrant === "q2" && task.status !== "完了" && task.status !== "保留" && !isFocusTask(task, state.selectedDate)).sort((a,b) => Number(b.projectId === project?.id) - Number(a.projectId === project?.id) || (a.order || 0) - (b.order || 0));
  const routines = sortedRoutines();
  const topKey = JSON.stringify(priorityQueue().slice(0,3).map(t=>t.id));
  if(routeDay!==state.selectedDate || routeTopKey!==topKey){
    routeDay=state.selectedDate;routeTopKey=topKey;routeChoice="";routePicks=["",""];
  }
  routePools=[near.filter(t=>t.status!=="保留"),[...q2.filter(t=>t.status!=="保留"),...candidates]];
  const laneIndex = routeChoice === "future" ? 1 : 0;
  if (routePicks[laneIndex] && !routePools[laneIndex].some(t => t.id === routePicks[laneIndex])) {
    routePicks[laneIndex] = "";
    routeChoice = "";
  }
  routeCandidates=routePools.map((pool,i)=>pool.find(t=>t.id===routePicks[i])||pool[0]);
  renderRouteBoard();
  const done = routines.filter(item => isRoutineDone(item.id, state.selectedDate)).length;
  const ordered = [...routines.filter(item => !isRoutineDone(item.id, state.selectedDate)), ...routines.filter(item => isRoutineDone(item.id, state.selectedDate))];
  const routineRow = item => `<label class="desk-item desk-routine ${isRoutineDone(item.id, state.selectedDate) ? "is-done" : ""}"><input type="checkbox" data-routine-toggle="${escapeAttr(item.id)}" ${isRoutineDone(item.id, state.selectedDate) ? "checked" : ""}/><span><strong>${escapeHtml(item.title)}</strong><small>${item.estimateMinutes ? `${item.estimateMinutes}分` : escapeHtml(item.area || "日課")}</small></span></label>`;
  const lane = (key, title, count, rows, empty) => `<section class="desk-lane desk-${key}"><div class="desk-lane-heading"><h2>${title}</h2><span>${count}</span></div>${rows[0] || `<p class="desk-empty">${empty}</p>`}${rows.length > 1 ? `<details data-lane="${key}" ${open.has(key) ? "open" : ""}><summary>ほか ${rows.length - 1}件</summary>${rows.slice(1).join("")}</details>` : ""}</section>`;
  let plan = {};
  try { plan = project ? readPlannerNotes(project.notes).plan : {}; } catch { /* Keep actions usable when legacy notes need repair. */ }
  const priorityQueueTop = new Set(state.selectedDate===todayISO() && (!sprint || sprint.status==="finished") ? priorityQueue().slice(0,3).map(t=>t.id) : []);
  const rest = near.filter(t=>!priorityQueueTop.has(t.id));
  root.innerHTML = (rest.length ? `<details class="desk-rest" data-lane="near" ${open.has("near")?"open":""}><summary>ほかの直近のTo do · ${rest.length}件</summary>${rest.map(task=>deskTaskRow(task)).join("")}</details>` : "") + futureLane(q2,candidates,open) + lane("routine", "日課", `${done}/${routines.length}`, ordered.map(routineRow), '日課はまだありません') + (plan.actionCue && plan.firstAction ? `<div class="desk-cue"><i data-lucide="signpost"></i><span>${escapeHtml(plan.actionCue)} → ${escapeHtml(plan.firstAction)}</span></div>` : "");
}

function futureLane(planned,candidates,open){
  const group=(items,key,label,candidate)=>!items.length?"":`<p class="desk-suggestion">${label} · ${items.length}件</p>${items.slice(0,3).map(t=>deskTaskRow(t,candidate)).join("")}${items.length>3?`<details data-lane="${key}" ${open.has(key)?"open":""}><summary>${label}の残り${items.length-3}件</summary>${items.slice(3).map(t=>deskTaskRow(t,candidate)).join("")}</details>`:""}`;
  return `<section class="desk-lane desk-future"><div class="desk-lane-heading"><h2>第2象限</h2><span>${planned.length+candidates.length}件</span></div>${group(planned,"q2-planned","今日の予定",false)}${candidates.length?`<details data-lane="suggestions" ${open.has("suggestions")?"open":""}><summary>追加候補 · ${candidates.length}件</summary>${group(candidates,"q2-candidates","追加候補",true)}</details>`:""}${planned.length+candidates.length?"":'<p class="desk-empty">第2象限の予定・候補はありません</p>'}</section>`;
}

// Import is an explicit, additive snapshot. It never replaces an existing task or completion.
function plannerCandidates(payload) {
  if (!payload || !Array.isArray(payload.goals?.fields) || !Array.isArray(payload.primetime?.tasks)) throw new Error("手帳のデータ形式が違います");
  const text = value => typeof value === "string" ? value.slice(0, 12000) : "";
  const identity = value => typeof value === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(value) ? value : "";
  const items = [];
  for (const field of payload.goals.fields.slice(0, 100)) {
    if (!text(field.goal).trim() || !identity(field.integrationId)) continue;
    const id = `book-project-${field.integrationId}`;
    if (state.projects.some(item => item.id === id)) continue;
    items.push({ kind: "project", id, title: text(field.name), purpose: text(field.goal), notes: PLANNER_PREFIX + JSON.stringify({ legacyNotes: "", plan: { vision: text(payload.goals.vision), longTerm: text(field.ideal), outcome: text(field.goal) } }) });
  }
  const addTask = (row, daily) => {
    if (!text(row.text).trim() || row.done || !identity(row.integrationId)) return;
    const id = `book-task-${row.integrationId}`;
    if (state.tasks.some(item => item.id === id) || items.some(item => item.id === id)) return;
    items.push({ kind: "task", id, title: text(row.text), quadrant: daily ? "q1" : ["1","2","3","4"].includes(row.quadrant) ? `q${row.quadrant}` : "q2", startDate: daily ? normalizeDate(payload.day) : normalizeDate(row.startBy), focusDate: daily ? normalizeDate(payload.day) : "", priority: ["A","B","C"].includes(row.pri) ? row.pri : "B", estimateMinutes: Math.min(1440, Math.max(0, Number(row.est) || 0)) });
  };
  payload.primetime.tasks.slice(0, 1000).forEach(row => addTask(row, false));
  (Array.isArray(payload.daily?.todos) ? payload.daily.todos : []).slice(0, 1000).forEach(row => addTask(row, true));
  if (/^\d{4}-\d{2}$/.test(payload.month) && text(payload.monthly?.goal).trim() && !state.monthlyGoals[payload.month]) items.push({ kind: "month", id: payload.month, title: text(payload.monthly.goal) });
  return items;
}

function applyPlannerCandidates(items, projectId) {
  let count = 0;
  for (const item of items) {
    if (item.kind !== "project" || state.projects.some(project => project.id === item.id)) continue;
    const project = normalizeProject({ id: item.id, name: item.title || "手帳の目標", purpose: item.purpose, notes: item.notes, color: "#087f8c" });
    state.projects.push(project); count++;
  }
  const target = state.projects.some(project => project.id === projectId) ? projectId : "";
  for (const item of items) {
    if (item.kind === "task" && !state.tasks.some(task => task.id === item.id)) {
      const task = normalizeTask({ ...item, projectId: target, focusDates: item.focusDate ? [item.focusDate] : [], createdAt: todayISO(), status: "未着手", plannerDone: false, order: state.tasks.length });
      state.tasks.push(task); count++;
    }
    if (item.kind === "month" && !state.monthlyGoals[item.id]) { state.monthlyGoals[item.id] = item.title; count++; }
  }
  return count;
}

function showPlannerPanel(open, scroll = false) {
  const panel = document.getElementById("plannerBookPanel");
  panel.hidden = !open;
  document.querySelector(".workspace-with-planner").classList.toggle("planner-collapsed", !open);
  document.getElementById("plannerPanelToggle").setAttribute("aria-expanded", String(open));
  const frame = document.getElementById("plannerBookFrame");
  if (!frame.getAttribute("src")) frame.src = frame.dataset.src;
  if (open && scroll) panel.scrollIntoView({ behavior: "smooth", block: "start" });
  if (!window.matchMedia("(max-width: 1100px)").matches) {
    try { localStorage.setItem("planner-panel-open", String(open)); } catch { /* Layout preference only. */ }
  }
}

document.addEventListener("DOMContentLoaded", () => {
  bindPriorityDrag(document.getElementById("routeBoard"));
  let panelOpen = false;
  try { const pref=localStorage.getItem("planner-panel-open"); if(pref!==null) panelOpen=pref==="true"; } catch { /* Keep viewport default. */ }
  showPlannerPanel(panelOpen && !window.matchMedia("(max-width: 1100px)").matches);
  let pendingSettings = false;
  document.getElementById("plannerBookFrame").addEventListener("load", () => {
    if (pendingSettings) { postToPlanner("settings", {}); pendingSettings = false; }
  });
  // Keep the existing editing controls and history; move execution ahead of the large map.
  const layout = document.querySelector(".daily-layout");
  const history = document.querySelector(".progress-hub");
  if (layout && history) layout.append(history);
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    if(action==="planner-settings"){
      if (document.getElementById("gasDialog").open) closeGasDialog();
      showPlannerPanel(true, true);
      pendingSettings = !plannerToday;
      postToPlanner("settings", {});
    }
    if(action==="trade"){
      const records=executionRecords(),prev=state.trade,key=button.dataset.trade,next=tradeAction(prev,records,key);
      if(!next) return;
      state.trade=next;
      if(!saveState()){state.trade=prev;return;}
      tradeMessage=key==="ship"?`市場に届けました。+${(next.delivered.length-(prev?.delivered.length||0))*3}コイン`:key==="cart"?"荷車が到着しました。":key==="hire"?"配達人が仕事を始めました。":key==="garden"?"職人街に果樹園ができました。":"職人街にパン工房ができました。";
      renderCampMap(records); refreshIcons();
      const depot=document.getElementById("tradeDepot");
      if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        depot.querySelector(key==="ship"||key==="hire"?".trade-cart":".trade-receipt")?.animate?.(key==="ship"||key==="hire"?[{transform:"translateX(-48px)"},{transform:"translateX(72px)"},{transform:"translateX(0)"}]:[{opacity:0},{opacity:1}],{duration:550,easing:"ease-out"});
      (depot.querySelector(`[data-trade="${key}"]:enabled`)||depot.querySelector("button:enabled")||depot).focus({preventScroll:true});
    }
    if(action==="camp-map"||action==="camp-trade"){
      if(uiConfig.hideQuests) document.getElementById("gameDetailsToggle").click();
      document.getElementById(action==="camp-map"?"campMap":"tradeDepot").focus();
    }
    if(["city-region","city-all","city-select"].includes(action)){
      if(action==="city-select") citySelected=button.dataset.id;
      else {cityRegion=action==="city-all"?null:[button.dataset.id,button.dataset.end];citySelected="";}
      renderCampMap(executionRecords());
      const map=document.getElementById("campMap");(map.querySelector('.city-node[aria-pressed="true"]')||map).focus({preventScroll:true});
    }
    if(action==="camp-day"){historyMonth=button.dataset.id.slice(0,7);historyDay=button.dataset.id;historyLimit=20;renderExecutionHistory();refreshIcons();document.getElementById("historyDayTitle").scrollIntoView({block:"center"});}
    if(action==="priority-open") openPriorityPicker();
    if(action==="priority-assign") assignPriority(button.dataset.id, Number(button.dataset.rank));
    if(action==="priority-save") commitPriorities();
    if(action==="priority-preview"){
      const task = findTask(button.dataset.id);
      if (!task || !isFocusTask(task, state.selectedDate) || task.status === "保留") return;
      routeChoice = task.quadrant === "q2" ? "future" : "near";
      routePicks[routeChoice === "future" ? 1 : 0] = task.id;
      renderActionDesk();
      refreshIcons();
      document.querySelector('.priority-strip [aria-pressed="true"]')?.focus({preventScroll:true});
    }
    if(action==="route-choice"){
      routeChoice=button.dataset.route;renderActionDesk();refreshIcons();
      document.querySelector(`[data-route="${routeChoice}"]`)?.focus({preventScroll:true});
    }
    if(action==="route-timer"){
      document.getElementById("focusTools").open=true;
      document.getElementById("sprintClock").scrollIntoView({block:"center"});
    }
    if(action==="route-add") openTaskDialog("",{quadrant:routeChoice==="near"?"q1":"q2"});
    if (action === "planner-goal-open") { showPlannerPanel(true,true); postToPlanner("open",{tab:button.dataset.sheet,day:state.selectedDate}); }
    if (action === "planner-action-add") {
      const row=plannerToday?.actions.find(item=>item.key===button.dataset.key);
      if(row) postToPlanner("add",{key:row.key,text:row.text,day:state.selectedDate,target:button.dataset.target});
    }
    if (action === "planner-resolve") {
      const row=plannerToday?.completions.find(item=>item.id===button.dataset.id),task=findTask(`book-task-${button.dataset.id}`);
      if(row && task){
        const before=JSON.parse(JSON.stringify(state));
        if(button.dataset.source==="planner") setTaskStatus(task,row.done?"完了":"未着手",state.selectedDate);
        task.plannerDone=row.done;
        if(!saveAndRender()){state=before;render();}
      }
    }
    if (action === "open-planner-book") {
      showPlannerPanel(true, true);
    }
    if (action === "toggle-planner-book") showPlannerPanel(document.getElementById("plannerBookPanel").hidden, true);
    if (action === "close-planner-book") showPlannerPanel(false);
    if (action === "close-planner-import") document.getElementById("plannerImportDialog").close();
    if (action === "desk-start") {
      if (state.selectedDate !== todayISO()) { showNotice("今日の日付に戻してから始めてください"); return; }
      if (sprint && sprint.status !== "finished") { showNotice("現在のタイマーを終了してから切り替えてください"); return; }
      const task = findTask(button.dataset.id);
      if (!task || task.status === "完了" || task.status === "保留") return;
      const previous = JSON.parse(JSON.stringify(state));
      setTaskFocus(task, state.selectedDate, true);
      prioritizeFocusTasks([task]);
      if (!savePriorityOrder()) { state = previous; render(); return; }
      document.getElementById("sprintDuration").value = button.dataset.minutes==="2"?"2":"5";
      startSprint();
      if(sprint?.taskId===task.id) {
        document.getElementById("focusTools").open=true;
        document.getElementById("sprintClock").scrollIntoView({block:"center"});
      }
    }
  });
  document.addEventListener("change", event => {
    if(event.target.matches("[data-route-pick]")){
      const i=event.target.dataset.routePick==="future"?1:0;
      if(routePools[i].some(t=>t.id===event.target.value)){
        routePicks[i]=event.target.value;routeChoice=i?"future":"near";
        routeCandidates[i]=routePools[i].find(t=>t.id===routePicks[i]);
        renderRouteBoard();refreshIcons();document.querySelector("[data-route-pick]")?.focus({preventScroll:true});
      }
    }
    if (event.target.id === "growthProject") { uiConfig.goalProjectId = event.target.value; saveUiConfig(); render(); }
    if (event.target.matches("[data-growth-routine]")) {
      try { saveGrowthSetting("characterRoutineIds", [...document.querySelectorAll("[data-growth-routine]:checked")].map(input => input.dataset.growthRoutine)); renderGoalCompanion(); refreshIcons(); }
      catch (error) { showNotice(error.message); }
    }
  });
  document.addEventListener("input", event => {
    const key = event.target.dataset.goalSetting;
    if (!key) return;
    try { saveGrowthSetting(key, event.target.value); if (event.target.tagName === "TEXTAREA") growDeskTextarea(event.target); renderActionDesk(); if (key === "characterPath") renderGoalCompanion(); refreshIcons(); }
    catch (error) { showNotice(error.message); }
  });
  window.addEventListener("message", event => {
    const frame = document.getElementById("plannerBookFrame");
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === "achievement-planner:ready") { plannerCompletionPending.clear(); plannerCompletionFailed.clear(); requestPlannerToday(); return; }
    if (event.data?.type === "achievement-planner:add") { addPlannerTodayAction(event.data.payload); return; }
    if (event.data?.type === "achievement-planner:completion-ack") {
      const row=event.data.payload;
      if(!row || !plannerCompletionPending.has(row.id)) return;
      plannerCompletionPending.delete(row.id);
      const task=findTask(`book-task-${row.id}`);
      if(row.ok && task){const before=task.plannerDone;task.plannerDone=row.done;if(!saveState()){task.plannerDone=before;plannerCompletionFailed.add(row.id);}}
      if(!row.ok){plannerCompletionFailed.add(row.id);showNotice("手帳の完了連動を停止しました。手帳の保存状態を確認し、再読み込みしてください。両方の入力は保持しています");}
      requestPlannerToday(); return;
    }
    if (event.data?.type === "achievement-planner:today") {
      const payload=event.data.payload;
      if(!payload || payload.day!==state.selectedDate || !payload.goals || !Array.isArray(payload.actions) || !Array.isArray(payload.completions)) return;
      plannerToday=payload;
      const before=JSON.parse(JSON.stringify(state));
      if(payload.ready && (!getGasConnectionMode() || (gasReadConfirmed && !gasSyncBlocked)) && reconcilePlannerCompletion(payload.completions)) {
        if(!saveState()) state=before;
        render();
      } else {renderPlannerToday();refreshIcons();}
      return;
    }
    if (event.data?.type === "achievement-planner:download") {
      const { filename, buffer } = event.data;
      if (!/^思考を現実化する手帳_\d{4}-\d{2}-\d{2}\.xlsx$/.test(filename) || !(buffer instanceof ArrayBuffer) || buffer.byteLength > 20000000) return;
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a"); link.href = url; link.download = filename;
      document.getElementById("plannerBookPanel").append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return;
    }
    if (event.data?.type !== "achievement-planner:preview") return;
    try {
      plannerImportCandidates = plannerCandidates(event.data.payload);
      document.getElementById("plannerImportProject").innerHTML = '<option value="">目的なし</option>' + [...state.projects.map(item => ({id:item.id,title:item.name})), ...plannerImportCandidates.filter(item => item.kind === "project")].map(item => `<option value="${escapeAttr(item.id)}">${escapeHtml(item.title)}</option>`).join("");
      document.getElementById("plannerImportItems").innerHTML = plannerImportCandidates.map((item, index) => `<label class="planner-import-item"><input type="checkbox" name="item" value="${index}" checked/><span><small>${item.kind === "project" ? "目的" : item.kind === "month" ? `${item.id}の目標` : `第${item.quadrant.slice(1)}象限${item.focusDate ? `・${item.focusDate}` : ""}`}</small><strong>${escapeHtml(item.title)}</strong></span></label>`).join("");
      document.getElementById("plannerImportStatus").textContent = plannerImportCandidates.length ? `${plannerImportCandidates.length}件の追加候補` : "追加する項目はありません。反映済み・完了済みの項目は除外しています。";
      document.getElementById("plannerImportDialog").showModal();
      refreshIcons();
    } catch (error) { showNotice(error.message); }
  });
  document.getElementById("plannerImportForm").addEventListener("submit", event => {
    event.preventDefault();
    const indexes = new Set(new FormData(event.target).getAll("item").map(Number));
    const items = plannerImportCandidates.filter((_, index) => indexes.has(index));
    const target = document.getElementById("plannerImportProject").value;
    if (target && !state.projects.some(project => project.id === target) && !items.some(item => item.kind === "project" && item.id === target)) { document.getElementById("plannerImportStatus").textContent = "関連づける目的も選択してください"; return; }
    const before = JSON.parse(JSON.stringify(state));
    const count = applyPlannerCandidates(items, target);
    if (!saveAndRender()) { state = before; render(); document.getElementById("plannerImportStatus").textContent = "保存できなかったため追加を取り消しました"; return; }
    document.getElementById("plannerImportDialog").close();
    showNotice(`${count}件を追加しました`);
  });
});
