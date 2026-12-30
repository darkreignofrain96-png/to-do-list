const STORAGE_KEY = "ux-todo-list-tool-v1";
const GAS_CONFIG_KEY = "ux-todo-list-tool-gas-v1";
const UI_CONFIG_KEY = "ux-todo-list-tool-ui-v1";
const XLSX_DATE_OFFSET = 25569;
const VERCEL_GAS_ENDPOINT = "/api/gas";
const GAS_BASE_KEY = "ux-todo-list-tool-sync-base-v2";
const GAS_LOCAL_BACKUP_KEY = "ux-todo-list-tool-before-cloud-load-v2";
const SPRINT_KEY = "ux-todo-list-tool-sprint-v1";

const quadrantMeta = {
  q1: {
    label: "第1象限",
    text: "緊急・重要",
    hint: "今日処理する",
    important: true,
    urgent: true,
  },
  q2: {
    label: "第2象限",
    text: "重要・緊急ではない",
    hint: "先に予定化する",
    important: true,
    urgent: false,
  },
  q3: {
    label: "第3象限",
    text: "緊急・重要ではない",
    hint: "任せる・まとめる",
    important: false,
    urgent: true,
  },
  q4: {
    label: "第4象限",
    text: "緊急でも重要でもない",
    hint: "減らす・やめる",
    important: false,
    urgent: false,
  },
};

let hasStoredState = false;
let state = loadState();
setSelectedDateToToday();
let hasStoredGasConfig = false;
let gasConfig = loadGasConfig();
let uiConfig = loadUiConfig();
let activeView = "today";
let saveTimer = null;
let gasSaveTimer = null;
let gasSaveInFlight = null;
let gasSaveQueued = false;
let preferredProjectId = "";
let gasProxyAvailable = false;
let pointerTaskDrag = null;
let undoAction = null;
let noticeTimer = null;
let calendarDate = todayISO();
let draggedFocusTaskId = "";
let initialSyncReady = Promise.resolve();
let gasBaseline = loadGasBaseline();
let gasSyncBlocked = false;
let gasReadConfirmed = false;
let gasLoadInFlight = false;
let gasProxySpreadsheetId = "";
let sprint = loadSprint();
let celebrationTimer = null;
let plannerProjectId = "";
let plannerSelectionInitialized = false;
let plannerHistoryMonth = "";
let historyMonth = "";
let historyDay = "";
let historyLimit = 12;
const PLANNER_PREFIX = "ACHIEVEMENT_PLANNER_V1\n";
const plannerFields = ["vision", "longTerm", "learning", "decision", "outcome", "ifThen", "firstAction", "dueDate"];

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

init();

function init() {
  bindEvents();
  render();
  $("#saveStatus").textContent = hasStoredState ? "端末に保存済み" : "入力すると自動保存";
  updateStickyOffsets();
  initialSyncReady = initializeAutomaticSync();
  setInterval(checkDateRollover, 60000);
  setInterval(refreshGasIfIdle, 60000);
  setInterval(updateSprint, 1000);
}

function bindEvents() {
  $("#gameDetailsToggle").addEventListener("change", (event) => {
    uiConfig.hideQuests = !event.target.checked;
    saveUiConfig();
    renderGameProgress();
    refreshIcons();
  });
  $("#sprintDuration").addEventListener("change", renderSprint);
  $("#historyMonth").addEventListener("change", (event) => {
    if (validHistoryMonth(event.target.value)) historyMonth = event.target.value;
    historyDay = ""; historyLimit = 12; renderExecutionHistory(); refreshIcons();
  });
  $("#mobileQuickForm").addEventListener("submit", handleMobileQuickAdd);
  $("#plannerProject").addEventListener("change", (event) => {
    plannerProjectId = event.target.value;
    plannerSelectionInitialized = true;
    uiConfig.plannerProjectId = plannerProjectId;
    saveUiConfig();
    $("#plannerForm").reset();
    renderPlanner();
    refreshIcons();
  });
  $("#plannerHistoryMonth").addEventListener("change", (event) => {
    plannerHistoryMonth = event.target.value;
    renderPlannerHistory();
  });
  $("#plannerForm").addEventListener("submit", handlePlannerSubmit);
  $("#plannerForm").addEventListener("input", () => {
    const form = $("#plannerForm");
    if (!form.elements.projectId.value || !form.elements.name.value.trim()) return;
    try { savePlannerPlan(plannerFormValues(form)); scheduleSave(); $("#plannerSaveStatus").textContent = "自動保存中"; }
    catch (error) { $("#plannerSaveStatus").textContent = error.message; }
  });
  $("#selectedDate").addEventListener("change", (event) => {
    state.selectedDate = event.target.value || todayISO();
    if (!gasConfig.autoSync) organizeToday();
    saveAndRender();
  });

  $$("[data-view-button]").forEach((button) => {
    button.addEventListener("click", () => {
      if (window.matchMedia("(max-width: 1100px)").matches) showPlannerPanel(false);
      activeView = button.dataset.viewButton;
      render();
      if (window.matchMedia?.("(max-width: 760px)").matches) window.scrollTo({ top: 0, behavior: "instant" });
    });
  });

  $("#quickTaskForm").addEventListener("submit", handleQuickTask);
  $("#quickCaptureForm").addEventListener("submit", handleQuickCapture);
  $("#todayTaskPickerForm").addEventListener("submit", handleTodayTaskPick);
  $("#todayQuadrantPicker").addEventListener("change", renderTodayTaskPicker);
  $("#todayTaskSearch").addEventListener("input", renderTodayTaskPicker);
  $("#todayTaskPicker").addEventListener("change", () => {
    $("#todayTaskPickerForm button[type='submit']").disabled = !$("#todayTaskPicker").value;
  });
  $("#taskSearch").addEventListener("input", renderQuadrants);
  $("#taskStatusFilter").addEventListener("change", renderQuadrants);
  $("#routineForm").addEventListener("submit", handleRoutineSubmit);
  $("#routineDialogForm").addEventListener("submit", handleRoutineDialogSubmit);
  $("#projectForm").addEventListener("submit", handleProjectSubmit);
  $("#taskDialogForm").addEventListener("submit", handleTaskDialogSubmit);
  $("#gasForm").addEventListener("submit", handleGasSettingsSubmit);
  $("#gasForm").addEventListener("input", renderGasMode);
  document.addEventListener("click", event => {
    if (uiConfig.settingsOpen && !event.target.closest("#settingsToggle, .sync-more > summary")) toggleSettingsPanel();
  });
  $("#spreadsheetInput").addEventListener("change", handleSpreadsheetImport);
  $("#showDone").addEventListener("change", renderQuadrants);
  $("#projectFilter").addEventListener("change", renderGantt);

  $("#taskDialogForm").elements.progress.addEventListener("input", (event) => {
    $("#taskDialogForm").elements.progressOutput.value = `${event.target.value}%`;
  });
  $("#taskDialogForm").elements.quadrant.addEventListener("change", syncDialogBooleansFromQuadrant);
  ["startDate", "dueDate"].forEach((name) => {
    $("#taskDialogForm").elements[name].addEventListener("input", () => $("#taskDialogForm").elements.dueDate.setCustomValidity(""));
  });
  $("#taskDialogForm").elements.important.addEventListener("change", syncDialogQuadrantFromBooleans);
  $("#taskDialogForm").elements.urgent.addEventListener("change", syncDialogQuadrantFromBooleans);

  $("#monthlyGoal").addEventListener("input", (event) => {
    setMonthlyGoal(state.selectedDate, event.target.value);
    $("#goalPreview").textContent = event.target.value;
    scheduleSave();
  });

  ["mainGoal", "reviewDone", "reviewGap", "reviewNext"].forEach((id) => {
    $(`#${id}`).addEventListener("input", (event) => {
      const review = getReview(state.selectedDate);
      review[id] = event.target.value;
      scheduleSave();
    });
  });

  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("input", (event) => {
    const input = event.target.closest("[data-next-action]");
    if (!input) return;
    const task = findTask(input.dataset.nextAction);
    if (task) {
      task.nextAction = input.value;
      scheduleSave();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushPendingSave();
    else { checkDateRollover(); refreshGasIfIdle(); }
  });
  window.addEventListener("online", refreshGasIfIdle);
  window.addEventListener("focus", () => {
    if (!document.querySelector("dialog[open]") && !document.activeElement?.matches("input,textarea,select,iframe")) refreshGasIfIdle();
  });
  document.addEventListener("change", handleDocumentChange);
  document.addEventListener("dragstart", handleDragStart);
  document.addEventListener("dragend", handleDragEnd);
  document.addEventListener("dragover", handleDragOver);
  document.addEventListener("dragleave", handleDragLeave);
  document.addEventListener("drop", handleDrop);
  document.addEventListener("pointerdown", handleTaskPointerDown);
  document.addEventListener("pointermove", handleTaskPointerMove);
  document.addEventListener("pointerup", handleTaskPointerUp);
  document.addEventListener("pointercancel", cancelTaskPointerDrag);
  window.addEventListener("resize", updateStickyOffsets);
  window.addEventListener("pagehide", flushPendingSave);
  window.addEventListener("beforeunload", flushPendingSave);
  $("#executionDialog").addEventListener("close", () => { renderExecutionPanel(); refreshIcons(); });
}

function handleDocumentClick(event) {
  const actionButton = event.target.closest("[data-action]");
  if (!actionButton) return;

  const action = actionButton.dataset.action;
  const id = actionButton.dataset.id;

  if (action === "entry-mode") setEntryMode(id);
  if (action === "open-quick-add") openMobileQuickAdd();
  if (action === "close-quick-add") $("#quickAddDialog").close();
  if (action === "pick-quadrant") {
    setEntryMode("existing");
    $("#todayQuadrantPicker").value = id;
    renderTodayTaskPicker();
    $("#todayTaskPicker").focus();
  }
  if (action === "add-to-today") addTaskToToday(id);
  if (action === "choose-next") chooseNextTask(id);
  if (action === "start-task") startTask(id);
  if (action === "quest-start") startQuest(id);
  if (action.startsWith("history-")) {
    if (action === "history-prev" || action === "history-next") {
      const date = parseDate(`${historyMonth || monthKey(state.selectedDate)}-01`);
      date.setMonth(date.getMonth() + (action === "history-prev" ? -1 : 1));
      const nextMonth = monthKey(toISO(date));
      if (validHistoryMonth(nextMonth)) historyMonth = nextMonth;
      historyDay = "";
    }
    if (action === "history-current") { historyMonth = monthKey(todayISO()); historyDay = ""; }
    if (action === "history-day") historyDay = id;
    if (action === "history-month-log") historyDay = "";
    if (action === "history-undated") historyDay = "undated";
    historyLimit = action === "history-more" ? historyLimit + 24 : 12;
    renderExecutionHistory(); refreshIcons();
    if (action === "history-day" && window.matchMedia?.("(max-width: 760px)").matches) {
      $("#historyDayTitle").scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
  if (action === "open-plan") {
    plannerProjectId = id;
    plannerSelectionInitialized = true;
    uiConfig.plannerProjectId = id;
    saveUiConfig();
    activeView = "planner";
    $("#plannerForm").reset();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  if (action === "new-plan") {
    plannerProjectId = "";
    plannerSelectionInitialized = true;
    $("#plannerForm").reset();
    $("#plannerForm").elements.projectId.value = "";
    renderPlanner();
    $("#plannerForm").elements.name.focus();
  }
  if (action === "plan-gantt") {
    if (!plannerProjectId) return;
    preferredProjectId = plannerProjectId;
    activeView = "gantt";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  if (action === "sprint-start") startSprint();
  if (action === "sprint-pause") pauseSprint();
  if (action === "sprint-reset") { sprint = null; persistSprint(); renderSprint(); }
  if (action === "pause-task") {
    const task = findTask(id);
    if (task) { task.status = "保留"; saveAndRender(); }
  }
  if (action === "complete-task") setTaskDone(id, true);
  if (action === "sprint-finish-task" && sprint?.status === "finished" && state.selectedDate === todayISO()) {
    setTaskDone(sprint.taskId,true);
    updateSprint();
  }
  if (action === "reopen-task") setTaskDone(id, false);
  if (action === "open-execution") {
    $("#executionDialog").showModal();
    renderExecutionDialog();
    refreshIcons();
  }
  if (action === "close-execution") $("#executionDialog").close();
  if (action === "undo" && undoAction) {
    clearProgressCelebration();
    const undo = undoAction;
    undoAction = null;
    undo();
    if (saveAndRender()) showNotice("取り消しました");
  }
  if (action === "dismiss-notice") {
    $("#actionNotice").hidden = true;
    undoAction = null;
  }

  if (action === "today") {
    state.selectedDate = todayISO();
    if (!gasConfig.autoSync) organizeToday();
    saveAndRender();
  }
  if (action === "prioritize-today") refreshTodayPriorities();

  if (action === "export") exportSpreadsheet();
  if (action === "import") $("#spreadsheetInput").click();
  if (action === "toggle-settings-panel") toggleSettingsPanel();
  if (action === "gas-settings") openGasDialog();
  if (action === "close-gas-dialog") closeGasDialog();
  if (action === "gas-save") gasSave();
  if (action === "gas-load") gasLoad();
  if (action === "gas-test") gasTest();

  if (action === "toggle-routine-form") {
    $("#routineForm").classList.toggle("is-collapsed");
    $("#routineForm input[name='title']").focus();
  }
  if (action === "edit-routine") openRoutineDialog(id);
  if (action === "move-routine-up") moveRoutine(id, -1);
  if (action === "move-routine-down") moveRoutine(id, 1);
  if (action === "close-routine-dialog") closeRoutineDialog();

  if (action === "new-task") openTaskDialog("", { projectId: currentProjectIdForNewTask() });
  if (action === "new-task-for-quadrant") openTaskDialog("", { projectId: currentProjectIdForNewTask(), quadrant: id });
  if (action === "new-task-for-project") openTaskDialog("", { projectId: id });
  if (action === "edit-task") openTaskDialog(id);
  if (action === "toggle-task-status") toggleTaskStatus(id);
  if (action === "move-focus-up") moveFocusTask(id, -1);
  if (action === "move-focus-down") moveFocusTask(id, 1);
  if (action === "remove-from-today") removeTaskFromToday(id);
  if (action === "close-dialog") closeTaskDialog();

  if (action === "delete-task") {
    const taskId = $("#taskDialogForm").elements.id.value;
    if (taskId && confirm("このタスクを削除しますか？")) {
      state.tasks = state.tasks.filter((task) => task.id !== taskId);
      closeTaskDialog();
      saveAndRender();
    }
  }

  if (action === "delete-routine") {
    if (confirm("この日課を削除しますか？")) {
      deleteRoutine(id);
    }
  }

  if (action === "delete-routine-current") {
    const routineId = $("#routineDialogForm").elements.id.value;
    if (routineId && confirm("この日課を削除しますか？")) {
      deleteRoutine(routineId);
      closeRoutineDialog();
    }
  }

  if (action === "new-project") {
    $("#projectForm").classList.toggle("is-collapsed");
    $("#projectForm input[name='name']").focus();
  }
}

function handleDocumentChange(event) {
  const routineToggle = event.target.closest("[data-routine-toggle]");
  if (routineToggle) {
    const before = gameProgress();
    const day=state.selectedDate, oldLog=state.routineLog[day] && {...state.routineLog[day]}, oldTrade=state.trade;
    setRoutineDone(routineToggle.dataset.routineToggle, state.selectedDate, routineToggle.checked);
    if (!routineToggle.checked) clearProgressCelebration();
    if (!saveAndRender()) {
      if(oldLog) state.routineLog[day]=oldLog; else delete state.routineLog[day];
      state.trade=oldTrade; render(); return;
    }
    if (routineToggle.checked) {
      const after=gameProgress(),message = rewardMessage(before, after);
      if (message) { showNotice(message); celebrateProgress(before, after); }
    }
  }

  const taskToggle = event.target.closest("[data-task-toggle]");
  if (taskToggle) {
    const task = findTask(taskToggle.dataset.taskToggle);
    if (!task) return;
    setTaskDone(task.id, taskToggle.checked);
  }

  const progress = event.target.closest("[data-task-progress]");
  if (progress) {
    const task = findTask(progress.dataset.taskProgress);
    if (!task) return;
    const value = Number(progress.value) / 100;
    if (value >= 1) { setTaskDone(task.id, true); return; }
    if (task.status === "完了") setTaskStatus(task, "進行中", state.selectedDate);
    task.progress = value;
    saveAndRender();
  }
}

function handleDragStart(event) {
  const routineCard = event.target.closest("[data-routine-id]");
  if (routineCard) {
    event.dataTransfer.setData("application/x-routine-id", routineCard.dataset.routineId);
    event.dataTransfer.effectAllowed = "move";
    routineCard.classList.add("dragging");
    return;
  }

  const card = event.target.closest("[data-task-id]");
  if (!card) return;
  if (card.closest("#focusTaskList")) {
    draggedFocusTaskId = card.dataset.taskId;
    event.dataTransfer.setData("application/x-focus-task-id", card.dataset.taskId);
  }
  event.dataTransfer.setData("text/plain", card.dataset.taskId);
  event.dataTransfer.effectAllowed = "move";
  card.classList.add("dragging");
}

function handleDragEnd(event) {
  draggedFocusTaskId = "";
  const routineCard = event.target.closest("[data-routine-id]");
  if (routineCard) routineCard.classList.remove("dragging");
  $$(".routine-item").forEach((item) => item.classList.remove("is-over"));

  const card = event.target.closest("[data-task-id]");
  if (card) card.classList.remove("dragging");
  $$("#focusTaskList .task-card").forEach((item) => item.classList.remove("is-over"));
  $$("#focusTaskList [data-focus-group]").forEach((item) => item.classList.remove("is-over"));
  $$(".quadrant-column").forEach((column) => column.classList.remove("is-over"));
}

function handleDragOver(event) {
  if (isRoutineDrag(event)) {
    const routineItem = event.target.closest("[data-routine-id]");
    const routineList = event.target.closest("#routineList");
    if (!routineItem && !routineList) return;
    event.preventDefault();
    $$(".routine-item").forEach((item) => item.classList.toggle("is-over", item === routineItem));
    return;
  }

  if (isFocusTaskDrag(event)) {
    const focusList = event.target.closest("#focusTaskList [data-focus-group]");
    const draggedTask = findTask(draggedFocusTaskId);
    if (focusList && draggedTask && focusTaskGroup(draggedTask) === focusList.dataset.focusGroup) {
      const targetCard = event.target.closest("#focusTaskList [data-task-id]");
      event.preventDefault();
      focusList.classList.add("is-over");
      $$("#focusTaskList .task-card").forEach((item) => item.classList.toggle("is-over", item === targetCard));
      return;
    }
  }

  const column = event.target.closest("[data-quadrant]");
  if (!column) return;
  event.preventDefault();
  column.classList.add("is-over");
}

function handleDragLeave(event) {
  const routineItem = event.target.closest("[data-routine-id]");
  if (routineItem && !routineItem.contains(event.relatedTarget)) {
    routineItem.classList.remove("is-over");
  }

  const focusList = event.target.closest("#focusTaskList [data-focus-group]");
  if (focusList && !focusList.contains(event.relatedTarget)) {
    focusList.classList.remove("is-over");
    $$("#focusTaskList .task-card").forEach((item) => item.classList.remove("is-over"));
  }

  const column = event.target.closest("[data-quadrant]");
  if (!column || column.contains(event.relatedTarget)) return;
  column.classList.remove("is-over");
}

function handleDrop(event) {
  const focusTaskId = event.dataTransfer.getData("application/x-focus-task-id");
  if (focusTaskId) {
    const focusList = event.target.closest("#focusTaskList [data-focus-group]");
    if (focusList) {
      const targetCard = event.target.closest("#focusTaskList [data-task-id]");
      event.preventDefault();
      if (reorderFocusTaskByDrop(focusTaskId, targetCard, event.clientY, focusList.dataset.focusGroup)) {
        saveAndRender(`${focusTaskGroupLabel(focusList.dataset.focusGroup)}の優先順を更新しました`);
      }
      focusList.classList.remove("is-over");
      $$("#focusTaskList .task-card").forEach((item) => item.classList.remove("is-over"));
      return;
    }
  }

  const routineId = event.dataTransfer.getData("application/x-routine-id");
  if (routineId) {
    const target = event.target.closest("[data-routine-id]");
    const list = event.target.closest("#routineList");
    if (!target && !list) return;
    event.preventDefault();
    reorderRoutineByDrop(routineId, target, event.clientY);
    $$(".routine-item").forEach((item) => item.classList.remove("is-over"));
    return;
  }

  const column = event.target.closest("[data-quadrant]");
  if (!column) return;
  event.preventDefault();
  const task = findTask(event.dataTransfer.getData("text/plain"));
  if (!task) return;
  const targetCard = event.target.closest("#quadrantBoard [data-task-id]");
  if (reorderTaskByDrop(task.id, column.dataset.quadrant, targetCard, event.clientY)) {
    saveAndRender("タスクの順番を更新しました");
  }
}

function handleTaskPointerDown(event) {
  if (event.button !== undefined && event.button !== 0) return;
  if (event.target.closest("button, input, select, textarea, a, label")) return;

  const focusCard = event.target.closest("#focusTaskList [data-task-id]");
  const quadrantCard = event.target.closest("#quadrantBoard [data-task-id]");
  const card = focusCard || quadrantCard;
  if (!card) return;
  if (event.pointerType === "touch" && !event.target.closest(".task-drag-handle")) return;

  pointerTaskDrag = {
    id: card.dataset.taskId,
    source: focusCard ? "focus" : "quadrant",
    startX: event.clientX,
    startY: event.clientY,
    active: false,
  };
}

function handleTaskPointerMove(event) {
  if (!pointerTaskDrag) return;

  const distance = Math.hypot(event.clientX - pointerTaskDrag.startX, event.clientY - pointerTaskDrag.startY);
  if (!pointerTaskDrag.active && distance < 8) return;

  pointerTaskDrag.active = true;
  const cardSelector = pointerTaskDrag.source === "focus" ? "#focusTaskList" : "#quadrantBoard";
  const card = $(`${cardSelector} [data-task-id="${cssEscape(pointerTaskDrag.id)}"]`);
  if (card) card.classList.add("dragging");

  const target = document.elementFromPoint(event.clientX, event.clientY);
  const focusList = target?.closest("#focusTaskList [data-focus-group]");
  const focusTargetCard = target?.closest("#focusTaskList [data-task-id]");
  const draggedTask = findTask(pointerTaskDrag.id);
  const canReorderFocus = pointerTaskDrag.source === "focus"
    && Boolean(focusList)
    && Boolean(draggedTask)
    && focusTaskGroup(draggedTask) === focusList.dataset.focusGroup;
  $$("#focusTaskList [data-focus-group]").forEach((item) => item.classList.toggle("is-over", canReorderFocus && item === focusList));
  $$("#focusTaskList .task-card").forEach((item) => item.classList.toggle("is-over", canReorderFocus && item === focusTargetCard));

  const column = target?.closest("[data-quadrant]");
  $$(".quadrant-column").forEach((item) => item.classList.toggle("is-over", item === column));
  event.preventDefault();
}

function handleTaskPointerUp(event) {
  if (!pointerTaskDrag) return;

  const drag = pointerTaskDrag;
  pointerTaskDrag = null;

  if (drag.active) {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const focusList = target?.closest("#focusTaskList [data-focus-group]");
    const targetFocusCard = target?.closest("#focusTaskList [data-task-id]");
    if (drag.source === "focus" && focusList && reorderFocusTaskByDrop(drag.id, targetFocusCard, event.clientY, focusList.dataset.focusGroup)) {
      saveAndRender(`${focusTaskGroupLabel(focusList.dataset.focusGroup)}の優先順を更新しました`);
      return;
    }

    const column = target?.closest("[data-quadrant]");
    const targetCard = target?.closest("#quadrantBoard [data-task-id]");
    const task = findTask(drag.id);
    if (column && task && reorderTaskByDrop(task.id, column.dataset.quadrant, targetCard, event.clientY)) {
      saveAndRender("タスクの順番を更新しました");
      return;
    }
  }

  cancelTaskPointerDrag();
}

function cancelTaskPointerDrag() {
  pointerTaskDrag = null;
  $$("#quadrantBoard .task-card.dragging").forEach((card) => card.classList.remove("dragging"));
  $$("#focusTaskList .task-card.dragging").forEach((card) => card.classList.remove("dragging"));
  $$("#focusTaskList .task-card").forEach((card) => card.classList.remove("is-over"));
  $$("#focusTaskList [data-focus-group]").forEach((item) => item.classList.remove("is-over"));
  $$(".quadrant-column").forEach((column) => column.classList.remove("is-over"));
}

function moveTaskToQuadrant(task, quadrant) {
  const meta = quadrantMeta[quadrant];
  if (!meta) return;
  task.quadrant = quadrant;
  task.important = meta.important;
  task.urgent = meta.urgent;
}

function reorderTaskByDrop(taskId, targetQuadrant, targetElement, clientY) {
  const task = findTask(taskId);
  const meta = quadrantMeta[targetQuadrant];
  if (!task || !meta) return false;

  const sourceQuadrant = task.quadrant;
  const previousOrder = task.order;
  const targetId = targetElement?.dataset.taskId || "";
  if (targetId === taskId && sourceQuadrant === targetQuadrant) return false;

  const targetTasks = sortedQuadrantTasks(targetQuadrant, true).filter((item) => item.id !== taskId);
  let insertIndex = targetTasks.length;
  if (targetId) {
    const targetIndex = targetTasks.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) {
      const rect = targetElement.getBoundingClientRect();
      insertIndex = targetIndex + (clientY > rect.top + rect.height / 2 ? 1 : 0);
    }
  }

  moveTaskToQuadrant(task, targetQuadrant);
  targetTasks.splice(insertIndex, 0, task);
  applyTaskOrder(targetTasks);
  if (sourceQuadrant !== targetQuadrant) applyTaskOrder(sortedQuadrantTasks(sourceQuadrant, true));

  return sourceQuadrant !== targetQuadrant || previousOrder !== task.order;
}

function isRoutineDrag(event) {
  return Array.from(event.dataTransfer?.types || []).includes("application/x-routine-id");
}

function isFocusTaskDrag(event) {
  return Array.from(event.dataTransfer?.types || []).includes("application/x-focus-task-id");
}

function reorderFocusTaskByDrop(taskId, targetElement, clientY, targetGroup) {
  const task = findTask(taskId);
  const group = focusTaskGroup(task);
  if (!task || !isFocusTask(task, state.selectedDate) || group !== targetGroup) return false;

  const groupTasks = getFocusTaskGroupTasks(group);
  const previousOrder = groupTasks.map((item) => item.id).join("|");
  const targetId = targetElement?.dataset.taskId || "";
  if (targetId === taskId) return false;

  const tasks = groupTasks.filter((item) => item.id !== taskId);
  let insertIndex = tasks.length;
  if (targetId) {
    const targetTask = findTask(targetId);
    if (!targetTask || focusTaskGroup(targetTask) !== group) return false;
    const targetIndex = tasks.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) {
      const rect = targetElement.getBoundingClientRect();
      insertIndex = targetIndex + (clientY > rect.top + rect.height / 2 ? 1 : 0);
    }
  }

  tasks.splice(insertIndex, 0, task);
  applyFocusTaskGroupOrder(state.selectedDate, group, tasks);
  return previousOrder !== tasks.map((item) => item.id).join("|");
}

function moveRoutine(routineId, direction) {
  const routines = sortedRoutines();
  const index = routines.findIndex((routine) => routine.id === routineId);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= routines.length) return;

  [routines[index], routines[nextIndex]] = [routines[nextIndex], routines[index]];
  applyRoutineOrder(routines);
  saveAndRender("日課の順番を更新しました");
}

function reorderRoutineByDrop(routineId, targetElement, clientY) {
  const routines = sortedRoutines();
  const draggedIndex = routines.findIndex((routine) => routine.id === routineId);
  if (draggedIndex < 0) return;

  const [dragged] = routines.splice(draggedIndex, 1);
  if (!targetElement) {
    routines.push(dragged);
    applyRoutineOrder(routines);
    saveAndRender("日課の順番を更新しました");
    return;
  }

  const targetId = targetElement.dataset.routineId;
  const targetIndex = routines.findIndex((routine) => routine.id === targetId);
  if (targetIndex < 0 || targetId === routineId) return;

  const rect = targetElement.getBoundingClientRect();
  const insertAfter = clientY > rect.top + rect.height / 2;
  routines.splice(targetIndex + (insertAfter ? 1 : 0), 0, dragged);
  applyRoutineOrder(routines);
  saveAndRender("日課の順番を更新しました");
}

function handleQuickTask(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const title = String(form.elements.title.value || "").trim();
  if (!title) {
    form.elements.title.focus();
    return;
  }

  const quadrant = String(form.elements.quadrant.value || "q1");
  const quadrantInfo = quadrantMeta[quadrant] || quadrantMeta.q1;
  const task = {
    id: uid("task"),
    title,
    projectId: String(form.elements.projectId.value || ""),
    quadrant,
    important: quadrantInfo.important,
    urgent: quadrantInfo.urgent,
    status: "未着手",
    priority: quickCapturePriority(quadrant),
    startDate: state.selectedDate,
    dueDate: state.selectedDate,
    estimateMinutes: Number(form.elements.estimateMinutes.value || 0),
    progress: 0,
    notes: "",
    createdAt: todayISO(),
    completedAt: "",
    focusDates: [state.selectedDate],
    focusDismissedDates: [],
    order: nextTaskOrder(quadrant),
  };
  state.tasks.unshift(task);
  appendFocusTaskOrder(task, state.selectedDate);
  form.reset();
  form.elements.quadrant.value = "q1";
  form.elements.projectId.value = task.projectId;
  saveAndRender("今日のタスクを追加しました");
  form.elements.title.focus();
}

function handleQuickCapture(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const title = String(form.elements.title.value || "").trim();
  const quadrant = String(form.elements.quadrant.value || "q2");
  const quadrantInfo = quadrantMeta[quadrant] || quadrantMeta.q2;
  if (!title) return;

  state.tasks.unshift({
    id: uid("task"),
    title,
    projectId: currentProjectIdForNewTask(),
    quadrant,
    important: quadrantInfo.important,
    urgent: quadrantInfo.urgent,
    status: "未着手",
    priority: quickCapturePriority(quadrant),
    startDate: state.selectedDate,
    dueDate: quadrantInfo.urgent ? state.selectedDate : "",
    estimateMinutes: 0,
    progress: 0,
    notes: "",
    createdAt: todayISO(),
    completedAt: "",
    focusDates: [],
    focusDismissedDates: [],
    order: nextTaskOrder(quadrant),
  });

  form.reset();
  form.elements.quadrant.value = "q2";
  saveAndRender(`${quadrantLabel(quadrant)}に追加しました`);
  form.elements.title.focus();
}

function quickCapturePriority(quadrant) {
  if (quadrant === "q1") return "A";
  if (quadrant === "q4") return "C";
  return "B";
}

function handleTodayTaskPick(event) {
  event.preventDefault();
  const taskId = event.currentTarget.elements.taskId.value;
  addTaskToToday(taskId);
}

function addTaskToToday(taskId) {
  const task = findTask(taskId);
  if (!task || !setTaskFocus(task, state.selectedDate, true)) return;
  saveAndRender("今日へ追加しました");
}

function setTaskFocus(task, date, selected) {
  if (task.status === "完了" || isFocusTask(task, date) === selected) return false;
  if (selected) {
    task.focusDates = uniqueDates([...(task.focusDates || []), date]);
    task.focusDismissedDates = normalizeDateList(task.focusDismissedDates).filter((item) => item !== date);
    if (!task.startDate) task.startDate = date;
    appendFocusTaskOrder(task, date);
  } else {
    task.focusDates = normalizeDateList(task.focusDates).filter((item) => item !== date);
    task.focusDismissedDates = uniqueDates([...(task.focusDismissedDates || []), date]);
  }
  return true;
}

function handleRoutineSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const title = String(data.get("title") || "").trim();
  if (!title) return;
  state.routines.push({
    id: uid("routine"),
    title,
    area: String(data.get("area") || ""),
    estimateMinutes: Number(data.get("minutes") || 0),
    createdAt: todayISO(),
    order: nextRoutineOrder(),
  });
  form.reset();
  $("#routineForm").classList.add("is-collapsed");
  saveAndRender();
}

function handleRoutineDialogSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const routine = findRoutine(String(data.get("id") || ""));
  const title = String(data.get("title") || "").trim();
  if (!routine || !title) return;

  routine.title = title;
  routine.area = String(data.get("area") || "");
  routine.estimateMinutes = Number(data.get("minutes") || 0);
  closeRoutineDialog();
  saveAndRender("日課を更新しました");
}

function handleProjectSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const name = String(data.get("name") || "").trim();
  if (!name) return;

  const project = {
    id: uid("project"),
    name,
    purpose: String(data.get("purpose") || ""),
    color: String(data.get("color") || "#2563eb"),
    startDate: String(data.get("startDate") || state.selectedDate),
    endDate: String(data.get("endDate") || addDays(state.selectedDate, 60)),
    status: "進行中",
    notes: "",
  };

  state.projects.push(project);
  preferredProjectId = project.id;
  form.reset();
  form.elements.color.value = "#2563eb";
  $("#projectForm").classList.add("is-collapsed");
  saveAndRender();
}

function handleTaskDialogSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const quadrant = String(data.get("quadrant") || quadrantFromBooleans(form.elements.important.checked, form.elements.urgent.checked));
  const quadrantInfo = quadrantMeta[quadrant] || quadrantMeta.q1;
  const important = quadrantInfo.important;
  const urgent = quadrantInfo.urgent;
  const existing = findTask(String(data.get("id") || ""));
  const beforeCompletion = existing?.status !== "完了" && (data.get("status") === "完了" || Number(data.get("progress")) >= 100) ? gameProgress() : null;
  if (!String(data.get("title") || "").trim()) return;
  const startDate = String(data.get("startDate") || "");
  const dueDate = String(data.get("dueDate") || "");
  if (startDate && dueDate && dueDate < startDate) {
    form.elements.dueDate.setCustomValidity("期限は開始日以降にしてください");
    form.elements.dueDate.reportValidity();
    return;
  }
  const next = {
    id: existing?.id || uid("task"),
    title: String(data.get("title")).trim(),
    projectId: String(data.get("projectId") || ""),
    quadrant,
    important,
    urgent,
    status: String(data.get("status") || "未着手"),
    priority: String(data.get("priority") || "B"),
    startDate,
    dueDate,
    estimateMinutes: Number(data.get("estimateMinutes") || 0),
    progress: Number(data.get("progress") || 0) / 100,
    notes: String(data.get("notes") || ""),
    nextAction: String(data.get("nextAction") || ""),
    createdAt: existing?.createdAt || todayISO(),
    completedAt: "",
    focusDates: existing?.focusDates || [],
    focusDismissedDates: existing?.focusDismissedDates || [],
    order: existing && existing.quadrant === quadrant && hasOrder(existing.order) ? Number(existing.order) : nextTaskOrder(quadrant),
  };
  if (next.status === "完了" || next.progress >= 1) {
    next.status = "完了";
    next.progress = 1;
    next.completedAt = existing?.completedAt || state.selectedDate;
  }

  if (existing) {
    Object.assign(existing, next);
  } else {
    state.tasks.unshift(next);
    if (activeView === "today") {
      next.focusDates = [state.selectedDate];
      appendFocusTaskOrder(next, state.selectedDate);
    }
  }

  closeTaskDialog();
  if (saveAndRender() && beforeCompletion) {
    const after = gameProgress(), message = rewardMessage(beforeCompletion, after, next);
    if (message) { showNotice(message); celebrateProgress(beforeCompletion, after); }
  }
}

async function handleSpreadsheetImport(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  try {
    const imported = await readSpreadsheet(file);
    if (!imported.tasks.length && !imported.routines.length && !imported.projects.length) {
      throw new Error("読み込めるデータが見つかりませんでした。");
    }
    if (!confirm("現在のデータを読み込んだ表の内容に置き換えますか？")) return;
    state = imported;
    setSelectedDateToToday();
    saveAndRender("読込済み");
  } catch (error) {
    alert(error.message || "読み込みに失敗しました。");
  }
}

function renderGasMode() {
  const direct = $("#gasForm").elements.connection.value === "direct";
  $("#gasManual").hidden = $("#gasManual").disabled = !direct;
  $("#gasFeedback").textContent = direct ? "To do専用のURLと保存先IDが必要です。" : "サイトの保存先に接続します。URLやIDの入力は不要です。";
}

function gasFormDraft(form) {
  const direct = form.elements.connection.value === "direct";
  return {
    url: direct ? form.elements.url.value.trim() : "",
    spreadsheetId: direct ? form.elements.spreadsheetId.value.trim() : "",
    autoSync: form.elements.autoSync.checked,
    direct,
  };
}

async function checkGasDraft(draft) {
  let id = draft.spreadsheetId;
  if (draft.direct) {
    if (!isValidGasUrl(draft.url)) throw new Error("To do用の /exec で終わるURLを確認してください。");
    if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) throw new Error("To do用のスプレッドシートIDを確認してください。");
  } else {
    if (!canUseVercelGasProxy()) throw new Error("公開サイトで開くか、GASに直接接続してください。");
    const config = await gasProxyRequest("config");
    if (!config.configured || !config.spreadsheetId) throw new Error("サイトのTo do用保存先が未設定です。");
    id = config.spreadsheetId;
  }
  // Verify the draft without applying data or changing the synchronization baseline.
  const result = draft.direct ? await gasJsonp("load", {}, 30000, draft.url) : await gasProxyRequest("load");
  assertGasDestination(result, id);
  return result;
}

function handleGasSettingsSubmit(event) {
  event.preventDefault();
  return gasTest(true);
}

function openGasDialog() {
  const form = $("#gasForm");
  form.elements.connection.value = gasConfig.url || !canUseVercelGasProxy() ? "direct" : "vercel";
  form.elements.url.value = gasConfig.url || "";
  form.elements.spreadsheetId.value = gasConfig.spreadsheetId || "";
  form.elements.autoSync.checked = Boolean(gasConfig.autoSync);

  const dialog = $("#gasDialog");
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute("open", "");
  renderGasMode();
  form.elements.connection.focus();
  refreshIcons();
}

function closeGasDialog() {
  const dialog = $("#gasDialog");
  if (dialog.close) dialog.close();
  else dialog.removeAttribute("open");
}

async function gasSave({ silent = false } = {}) {
  if (gasSaveInFlight) {
    gasSaveQueued = true;
    return gasSaveInFlight;
  }

  gasSaveInFlight = performGasSave({ silent });
  try {
    return await gasSaveInFlight;
  } finally {
    gasSaveInFlight = null;
    if (gasSaveQueued) {
      gasSaveQueued = false;
      scheduleGasAutoSave();
    }
  }
}

async function performGasSave({ silent }) {
  if (!ensureGasReady({ openSettings: !silent })) return false;
  if (gasSyncBlocked) {
    if (!silent) alert("同期を停止しています。端末の内容を表に保存して保護し、GASの最新版と確認してください。");
    return false;
  }
  if (!flushPendingSave()) return false;
  $("#saveStatus").textContent = "端末保存済み / 同期中";
  const connectionMode = getGasConnectionMode();
  const savedAt = gasConfig.lastLocalSaveAt || new Date().toISOString();
  const payload = {
    action: "save",
    app: "ux-todo-list-tool",
    version: 2,
    syncProtocol: 2,
    spreadsheetId: expectedGasSpreadsheetId(),
    operationId: crypto.randomUUID(),
    savedAt,
    state: JSON.parse(JSON.stringify(state)),
    sheets: buildSheetData(),
  };

  try {
    const remote = await readGasSnapshot();
    assertGasDestination(remote);
    const base = currentGasBaseline();
    if (!base || base.revision !== remote.revision) {
      throw gasSyncError("CONFLICT", "読み込み後にシートが更新されたか、初回読み込みが未完了です。上書きせず停止しました。");
    }
    payload.baseRevision = base.revision;
    let result;
    if (connectionMode === "vercel") {
      result = await gasProxyRequest("save", { method: "POST", payload });
    } else {
      await fetch(gasConfig.url, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      });

      result = await readGasSnapshot();
    }
    assertGasDestination(result);
    if (result.savedAt !== savedAt || result.operationId !== payload.operationId) {
      throw gasSyncError("CONFLICT", "保存結果が一致しません。再送せず停止しました。シートの最新版を確認してください。");
    }
    rememberGasBaseline(payload.state, result);
    gasConfig.lastSyncAt = savedAt;
    saveGasConfig();
    $("#saveStatus").textContent = comparableSyncState(state) === comparableSyncState(payload.state) ? "スプレッドシート同期済み" : "端末保存済み / 同期待ち";
    return true;
  } catch (error) {
    gasSyncBlocked = isPersistentGasError(error);
    $("#saveStatus").textContent = error.code === "CONFLICT" ? "端末保存済み / 競合により同期停止" : gasSyncBlocked ? "端末に保存済み / GAS設定を確認" : "端末に保存済み / 接続回復後に再確認";
    showNotice(error.message || "GASへの保存に失敗しました。端末の内容は保持しています");
    if (!silent) alert(error.message || "GASへの保存に失敗しました。");
    return false;
  }
}

async function gasLoad({ automatic = false, silent = false } = {}) {
  if (gasLoadInFlight || gasSaveInFlight) return false;
  if (!getGasConnectionMode()) {
    if (!automatic) ensureGasReady();
    return false;
  }
  if (!silent) $("#saveStatus").textContent = automatic ? "自動GAS読込中" : "GAS読込中";
  gasLoadInFlight = true;

  try {
    const result = await readGasSnapshot();
    if (gasSaveInFlight) return false;
    assertGasDestination(result);
    if (!hasRemoteData(result)) {
      if (automatic) { gasSyncBlocked = true; $("#saveStatus").textContent = "同期停止 / シートが空です"; }
      if (!automatic) throw new Error("GAS側に読み込めるデータがありません。");
      return false;
    }

    const loaded = normalizeGasState(result);
    const remoteSavedAt = normalizeSyncTime(result.savedAt);
    if (automatic) {
      const applied = applyAutomaticGasLoad(loaded, remoteSavedAt, result);
      gasReadConfirmed = !gasSyncBlocked;
      if (applied && organizeToday()) saveAndRender();
      if (typeof requestPlannerToday === "function") requestPlannerToday();
      return applied;
    }

    if (!confirm("端末の内容を復旧用に退避し、GASのスプレッドシートを読み込みますか？未同期の編集は自動では統合されません。")) {
      $("#saveStatus").textContent = "読込キャンセル";
      return false;
    }
    if (!flushPendingSave()) return false;
    localStorage.setItem(GAS_LOCAL_BACKUP_KEY, JSON.stringify({ savedAt: new Date().toISOString(), state }));
    if (!applyLoadedGasState(loaded, remoteSavedAt, "GAS読込済み")) return false;
    rememberGasBaseline(loaded, result);
    gasSyncBlocked = false;
    gasReadConfirmed = true;
    return true;
  } catch (error) {
    gasSyncBlocked = isPersistentGasError(error);
    $("#saveStatus").textContent = gasSyncBlocked ? "端末に保存済み / GAS設定を確認" : "端末に保存済み / 接続回復後に再確認";
    if (!silent) alert(error.message || "GASからの読み込みに失敗しました。");
    return false;
  } finally {
    gasLoadInFlight = false;
  }
}

function hasRemoteData(result) {
  if (result?.savedAt || result?.state) return true;
  return Object.values(result?.sheets || {}).some((rows) => Array.isArray(rows) && rows.length > 1);
}

function normalizeSyncTime(value) {
  const date = new Date(value || "");
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function applyAutomaticGasLoad(loaded, remoteSavedAt, result = null) {
  if (!flushPendingSave()) return false;
  const base = currentGasBaseline();
  const local = comparableSyncState(state);
  const remote = comparableSyncState(loaded);
  if (result && (!hasStoredState || local === remote || (base && local === comparableSyncState(base.state)))) {
    if (!applyLoadedGasState(loaded, remoteSavedAt, "自動GAS読込済み")) return false;
    rememberGasBaseline(loaded, result);
    gasSyncBlocked = false;
    return true;
  }
  if (base && result && base.revision === result.revision) {
    gasSyncBlocked = false;
    scheduleGasAutoSave();
    return false;
  }
  gasSyncBlocked = true;
  clearTimeout(gasSaveTimer);
  $("#saveStatus").textContent = "端末保存済み / 初回確認または競合により同期停止";
  showNotice("端末とシートの内容が異なります。上書きせず保持しています。連携メニューから確認してください");
  return false;
}

function gasSyncError(code, message) { return Object.assign(new Error(message), { code }); }

function isPersistentGasError(error) {
  return ["CONFLICT", "WRONG_SPREADSHEET", "UPGRADE_REQUIRED", "INVALID_PAYLOAD", "UNAUTHORIZED"].includes(error.code);
}

function expectedGasSpreadsheetId() { return gasConfig.spreadsheetId || gasProxySpreadsheetId; }

function gasConnectionKey() { return getGasConnectionMode() === "direct" ? gasConfig.url : `${window.location.origin}${VERCEL_GAS_ENDPOINT}`; }

function assertGasDestination(result, expectedId = expectedGasSpreadsheetId()) {
  if (!result?.ok) throw gasSyncError(result?.code || "GAS_ERROR", result?.error || "GASからデータを読み込めませんでした。");
  if (result.syncProtocol !== 2 || !result.atomicWrites) throw gasSyncError("UPGRADE_REQUIRED", "GASを最新版へ再デプロイし、Google Sheets APIサービスを有効にしてください。");
  if (!expectedId || result.spreadsheetId !== expectedId) throw gasSyncError("WRONG_SPREADSHEET", "保存先のスプレッドシートIDが未設定、またはGASの接続先と一致しません。");
  if (typeof result.revision !== "string" || !result.revision) throw gasSyncError("UPGRADE_REQUIRED", "GASの更新版を確認できませんでした。");
}

async function readGasSnapshot() {
  return getGasConnectionMode() === "vercel" ? gasProxyRequest("load") : gasJsonp("load");
}

function loadGasBaseline() {
  try { return JSON.parse(localStorage.getItem(GAS_BASE_KEY) || "null"); } catch { return null; }
}

function currentGasBaseline() {
  return gasBaseline?.connection === gasConnectionKey() && gasBaseline?.spreadsheetId === expectedGasSpreadsheetId() ? gasBaseline : null;
}

function rememberGasBaseline(savedState, result) {
  const next = { connection: gasConnectionKey(), spreadsheetId: result.spreadsheetId, revision: result.revision, state: normalizeState(JSON.parse(JSON.stringify(savedState))) };
  localStorage.setItem(GAS_BASE_KEY, JSON.stringify(next));
  gasBaseline = next;
}

function comparableSyncState(input) {
  const copy = normalizeState(JSON.parse(JSON.stringify(input)));
  delete copy.selectedDate;
  for (const [date, review] of Object.entries(copy.dailyReviews)) {
    if (Object.values(review).every((value) => !value)) delete copy.dailyReviews[date];
  }
  for (const [date, log] of Object.entries(copy.routineLog)) {
    if (!Object.keys(log).length) delete copy.routineLog[date];
  }
  const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(copy));
}

function refreshGasIfIdle() {
  if (!document.hidden && gasConfig.autoSync && getGasConnectionMode() && !gasSyncBlocked && !gasSaveInFlight && !gasLoadInFlight) gasLoad({ automatic: true, silent: true });
}

function applyLoadedGasState(loaded, remoteSavedAt, status) {
  clearTimeout(gasSaveTimer);
  state = loaded;
  setSelectedDateToToday();
  const saved = saveState(status, {
    scheduleCloud: false,
    savedAt: remoteSavedAt || new Date().toISOString(),
    syncedAt: remoteSavedAt || new Date().toISOString(),
  });
  render();
  return saved;
}

async function gasTest(save = false) {
  const form = $("#gasForm");
  const draft = gasFormDraft(form);
  const message = $("#gasFeedback");
  const buttons = $$("#gasForm button[type='submit'], #gasForm [data-action='gas-test']");
  buttons.forEach(button => button.disabled = true);
  message.textContent = "接続先を確認中…";
  try {
    // Pausing an existing connection must also work when the service is offline.
    const pausing = save && !draft.autoSync && draft.direct === Boolean(gasConfig.url)
      && draft.url === (gasConfig.url || "") && draft.spreadsheetId === (gasConfig.spreadsheetId || "");
    const result = pausing ? null : await checkGasDraft(draft);
    if (!$("#gasDialog").open || JSON.stringify(draft) !== JSON.stringify(gasFormDraft(form))) return;
    if (result) message.textContent = "接続確認済み：" + (result.spreadsheetName || "To do用スプレッドシート");
    if (!save) return;
    if (gasSaveInFlight || gasLoadInFlight) throw new Error("同期処理中です。終了後にもう一度保存してください。");
    if (!flushPendingSave()) return;
    const {direct, ...settings} = draft;
    const next = {...gasConfig, ...settings};
    localStorage.setItem(GAS_CONFIG_KEY, JSON.stringify(next));
    clearTimeout(gasSaveTimer);
    gasConfig = next;
    hasStoredGasConfig = true;
    if (!direct && result) { gasProxyAvailable = true; gasProxySpreadsheetId = result.spreadsheetId; }
    gasSyncBlocked = gasReadConfirmed = false;
    closeGasDialog();
    $("#saveStatus").textContent = settings.autoSync ? "同期中" : "自動同期オフ";
    if (settings.autoSync) initialSyncReady = gasLoad({ automatic: true, silent: true });
  } catch (error) {
    message.textContent = error.message || "接続できませんでした。";
  } finally {
    buttons.forEach(button => button.disabled = false);
  }
}

function scheduleGasAutoSave() {
  if (!gasConfig.autoSync || !getGasConnectionMode() || gasSyncBlocked) return;
  clearTimeout(gasSaveTimer);
  gasSaveTimer = setTimeout(() => gasSave({ silent: true }), 1800);
}

async function initializeAutomaticSync() {
  if (gasConfig.url && !isValidGasUrl(gasConfig.url)) {
    gasSyncBlocked = true;
    $("#saveStatus").textContent = "端末保存のみ / GAS URLが無効";
    return;
  }
  await detectVercelGasProxyConfig();
  if (!gasConfig.autoSync || !getGasConnectionMode()) {
    if (!gasConfig.autoSync && organizeToday()) saveAndRender();
    return;
  }
  await gasLoad({ automatic: true, silent: true });
}

function ensureGasReady({ openSettings = true } = {}) {
  if (getGasConnectionMode()) return true;
  $("#saveStatus").textContent = "GAS未設定";
  if (openSettings) openGasDialog();
  else alert("Vercelの環境変数、またはGASのWebアプリURLを設定してください。");
  return false;
}

function getGasConnectionMode() {
  if (gasConfig.url && isValidGasUrl(gasConfig.url)) return "direct";
  if (gasProxyAvailable || isVercelHost()) return "vercel";
  return "";
}

function canUseVercelGasProxy() {
  if (!window.location || !window.location.origin.startsWith("http")) return false;
  const hostname = window.location.hostname;
  return !["", "localhost", "127.0.0.1", "0.0.0.0"].includes(hostname);
}

function isVercelHost() {
  const hostname = window.location?.hostname || "";
  return hostname.endsWith(".vercel.app") || hostname.endsWith(".vercel.sh");
}

async function detectVercelGasProxyConfig() {
  if (!canUseVercelGasProxy() || gasConfig.url) return;

  try {
    const result = await gasProxyRequest("config", { timeoutMs: 4000 });
    if (!result.configured) return;
    gasProxyAvailable = true;
    gasProxySpreadsheetId = result.spreadsheetId || "";
    if (hasStoredGasConfig) return;
    gasConfig.autoSync = true;
    saveGasConfig();
    $("#saveStatus").textContent = "Vercel GAS設定を使用";
  } catch {
    // APIがない公開先では、従来通り手動URL設定を使います。
  }
}

async function gasProxyRequest(action, { method = "GET", payload = null, timeoutMs = 45000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const url = new URL(VERCEL_GAS_ENDPOINT, window.location.origin);
  url.searchParams.set("action", action);

  try {
    const response = await fetch(url.toString(), {
      method,
      headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(payload) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    const text = await response.text();
    let result;
    try { result = text ? JSON.parse(text) : {}; }
    catch { throw gasSyncError("UNAUTHORIZED", "GAS中継APIからJSON以外の応答です。Vercelのログイン状態・公開設定を確認してください。"); }
    if (!response.ok || !result.ok) {
      throw gasSyncError(result.code || "GAS_ERROR", result.error || `Vercel APIでGAS連携に失敗しました。(${response.status})`);
    }
    return result;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Vercel APIからの応答がありませんでした。GAS設定を確認してください。");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function gasJsonp(action, params = {}, timeoutMs = 15000, endpoint = gasConfig.url) {
  return new Promise((resolve, reject) => {
    const callbackName = `gasCallback_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const script = document.createElement("script");
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("GASからの応答がありませんでした。WebアプリURLと公開設定を確認してください。"));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timeout);
      script.remove();
      delete window[callbackName];
    }

    window[callbackName] = (data) => {
      cleanup();
      resolve(data);
    };

    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    url.searchParams.set("callback", callbackName);
    url.searchParams.set("_", String(Date.now()));
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));

    script.onerror = () => {
      cleanup();
      reject(new Error("GASのURLを読み込めませんでした。"));
    };
    script.src = url.toString();
    document.body.append(script);
  });
}

function normalizeGasState(result) {
  if (result.state) return normalizeState(result.state);
  if (result.sheets) return stateFromWorkbookRows(result.sheets);
  return normalizeState({});
}

function loadGasConfig() {
  try {
    const raw = localStorage.getItem(GAS_CONFIG_KEY);
    if (raw) {
      hasStoredGasConfig = true;
      const parsed = JSON.parse(raw);
      return {
        url: String(parsed.url || ""),
        spreadsheetId: String(parsed.spreadsheetId || ""),
        autoSync: Boolean(parsed.autoSync),
        lastSyncAt: String(parsed.lastSyncAt || ""),
        lastLocalSaveAt: String(parsed.lastLocalSaveAt || ""),
      };
    }
  } catch {
    localStorage.removeItem(GAS_CONFIG_KEY);
  }
  return { url: "", spreadsheetId: "", autoSync: false, lastSyncAt: "", lastLocalSaveAt: "" };
}

function saveGasConfig() {
  localStorage.setItem(GAS_CONFIG_KEY, JSON.stringify(gasConfig));
}

function loadUiConfig() {
  try {
    const raw = localStorage.getItem(UI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { settingsOpen: Boolean(parsed.settingsOpen), hideQuests: Boolean(parsed.hideQuests), plannerProjectId: String(parsed.plannerProjectId || ""), goalProjectId: String(parsed.goalProjectId || "") };
    }
  } catch {
    localStorage.removeItem(UI_CONFIG_KEY);
  }
  return { settingsOpen: false };
}

function saveUiConfig() {
  try { localStorage.setItem(UI_CONFIG_KEY, JSON.stringify(uiConfig)); } catch { /* Task saves report storage errors separately. */ }
}

function isValidGasUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname === "script.google.com"
      && /^\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url.pathname)
      && !/\/(test-deployment|\.\.\.)\//.test(url.pathname);
  } catch {
    return false;
  }
}

function render() {
  renderShell();
  renderProjectOptions();
  renderDaily();
  renderMetrics();
  renderRoutines();
  renderRoutineProgress();
  renderTodayTaskPicker();
  renderFocusTasks();
  renderExecutionPanel();
  renderCompletedTasks();
  renderExecutionDialog();
  renderGameProgress();
  renderSprint();
  renderQuadrants();
  renderGantt();
  renderPlanner();
  if (typeof renderActionDesk === "function") { renderActionDesk(); renderGoalCompanion(); }
  refreshIcons();
  updateStickyOffsets();
}

function renderShell() {
  $("#selectedDate").value = state.selectedDate;
  $$("[data-view-button]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.viewButton === activeView);
    button.setAttribute("aria-current", button.dataset.viewButton === activeView ? "page" : "false");
  });
  $$(".view").forEach((view) => view.classList.remove("is-active"));
  $(`#${activeView}View`).classList.add("is-active");
  renderSettingsPanel();
}

function renderSettingsPanel() {
  const panel = $("#settingsActions");
  const toggle = $("#settingsToggle");
  if (!panel || !toggle) return;

  panel.classList.toggle("is-collapsed", !uiConfig.settingsOpen);
  toggle.setAttribute("aria-expanded", String(uiConfig.settingsOpen));
  toggle.classList.toggle("is-active", uiConfig.settingsOpen);
  toggle.title = uiConfig.settingsOpen ? "連携と保存の操作を隠す" : "連携と保存の操作を表示";
}

function toggleSettingsPanel() {
  uiConfig.settingsOpen = !uiConfig.settingsOpen;
  saveUiConfig();
  renderSettingsPanel();
  updateStickyOffsets();
}

function updateStickyOffsets() {
  const topbar = $(".topbar");
  if (!topbar) return;
  document.documentElement.style.setProperty("--topbar-height", `${Math.ceil(topbar.getBoundingClientRect().height)}px`);
}

function renderProjectOptions() {
  const quickProject = $("#quickTaskForm").elements.projectId;
  const dialogProject = $("#taskDialogForm").elements.projectId;
  const filter = $("#projectFilter");
  const previousQuick = quickProject.value;
  const previousDialog = dialogProject.value;
  const previousFilter = filter.value || "all";
  const validProjectIds = new Set(state.projects.map((project) => project.id));
  const projectOptions = state.projects
    .map((project) => `<option value="${escapeAttr(project.id)}">${escapeHtml(project.name)}</option>`)
    .join("");

  quickProject.innerHTML = `<option value="">目的なし</option>${projectOptions}`;
  dialogProject.innerHTML = `<option value="">目的なし</option>${projectOptions}`;
  filter.innerHTML = `<option value="all">すべて</option>${projectOptions}`;

  const quickTarget = preferredProjectId || previousQuick || "";
  const filterTarget = preferredProjectId || previousFilter;
  quickProject.value = validProjectIds.has(quickTarget) ? quickTarget : "";
  dialogProject.value = validProjectIds.has(previousDialog) ? previousDialog : "";
  filter.value = filterTarget === "all" || validProjectIds.has(filterTarget) ? filterTarget : "all";
  preferredProjectId = "";
}

function renderDaily() {
  const review = getReview(state.selectedDate);
  const month = monthKey(state.selectedDate);
  $("#todayDateLabel").textContent = formatLongDate(state.selectedDate);
  $("#monthlyGoalMonth").textContent = formatMonthLabel(month);
  $("#goalPreview").textContent = getMonthlyGoal(month);
  setValueIfNotFocused("#monthlyGoal", getMonthlyGoal(month));
  setValueIfNotFocused("#mainGoal", review.mainGoal || "");
  setValueIfNotFocused("#reviewDone", review.reviewDone || "");
  setValueIfNotFocused("#reviewGap", review.reviewGap || "");
  setValueIfNotFocused("#reviewNext", review.reviewNext || "");
}

function renderMetrics() {
  const routineDone = state.routines.filter((routine) => isRoutineDone(routine.id, state.selectedDate)).length;
  const focusTasks = getFocusTasks();
  const done = completedTasksForDate().length;
  const total = done + focusTasks.length;
  const minutes = focusTasks.reduce((sum, task) => sum + remainingMinutes(task), 0);
  const unknown = focusTasks.filter((task) => !task.estimateMinutes).length;
  const overdue = focusTasks.filter((task) => task.dueDate && task.dueDate < state.selectedDate).length;
  $("#metricOpen").textContent = `${focusTasks.length}件`;
  $("#metricDue").textContent = `${done}件`;
  $("#metricQ2").textContent = formatDuration(minutes);
  $("#metricRoutine").textContent = `${routineDone} / ${state.routines.length}`;
  $("#todaySummary").textContent = `${done} / ${total} 完了`;
  $("#dailyProgress").value = total ? Math.round(done / total * 100) : 0;
  $("#workloadNote").textContent = [unknown ? `時間未定 ${unknown}件` : "", overdue ? `期限超過 ${overdue}件` : "", `${focusTasks.filter((task) => task.quadrant === "q2").length}件の第2象限を予定`].filter(Boolean).join(" · ");
}

function renderRoutines() {
  const root = $("#routineList");
  if (!state.routines.length) {
    root.innerHTML = `<div class="empty">日課はまだありません</div>`;
    return;
  }

  const routines = sortedRoutines();
  root.innerHTML = routines
    .map((routine, index) => {
      const done = isRoutineDone(routine.id, state.selectedDate);
      const streak = computeStreak(routine.id, state.selectedDate);
      return `
        <article class="routine-item ${done ? "is-done" : ""}" draggable="true" data-routine-id="${escapeAttr(routine.id)}">
          <span class="routine-drag-handle" title="ドラッグして並べ替え">
            <i data-lucide="grip-vertical"></i>
          </span>
          <input type="checkbox" data-routine-toggle="${escapeAttr(routine.id)}" ${done ? "checked" : ""} aria-label="${escapeAttr(routine.title)}" />
          <div>
            <div class="routine-title">${escapeHtml(routine.title)}</div>
            <div class="routine-meta">
              ${routine.area ? `<span>${escapeHtml(routine.area)}</span>` : ""}
              ${routine.estimateMinutes ? `<span>${routine.estimateMinutes}分</span>` : ""}
              <span>${streak}日連続</span>
            </div>
          </div>
          <div class="routine-actions">
            <button type="button" data-action="move-routine-up" data-id="${escapeAttr(routine.id)}" title="上へ" ${index === 0 ? "disabled" : ""}>
              <i data-lucide="arrow-up"></i>
            </button>
            <button type="button" data-action="move-routine-down" data-id="${escapeAttr(routine.id)}" title="下へ" ${index === routines.length - 1 ? "disabled" : ""}>
              <i data-lucide="arrow-down"></i>
            </button>
            <button type="button" data-action="edit-routine" data-id="${escapeAttr(routine.id)}" title="編集">
              <i data-lucide="pencil"></i>
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderRoutineProgress() {
  const root = $("#routineProgressTable");
  const summary = $("#routineProgressSummary");
  if (!root || !summary) return;

  if (!state.routines.length) {
    summary.textContent = "0日";
    root.innerHTML = `<div class="empty">日課を追加すると継続状況が出ます</div>`;
    return;
  }

  const rows = sortedRoutines().map((routine) => ({
    routine,
    stats: computeRoutineStats(routine.id, state.selectedDate),
  }));
  const maxCurrent = rows.reduce((max, row) => Math.max(max, row.stats.currentStreak), 0);
  summary.textContent = `最長 ${maxCurrent}日`;

  root.innerHTML = `
    <div class="routine-progress-scroll">
      <table class="routine-progress-table">
        <thead>
          <tr>
            <th scope="col">日課</th>
            <th scope="col">現在</th>
            <th scope="col">最長</th>
            <th scope="col">直近7日</th>
            <th scope="col">直近30日</th>
            <th scope="col">合計</th>
            <th scope="col">直近14日</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(({ routine, stats }) => {
              const sub = [routine.area, routine.estimateMinutes ? `${routine.estimateMinutes}分` : ""].filter(Boolean).join(" / ");
              return `
                <tr>
                  <th scope="row">
                    <span class="routine-progress-title">${escapeHtml(routine.title)}</span>
                    ${sub ? `<span class="routine-progress-sub">${escapeHtml(sub)}</span>` : ""}
                  </th>
                  <td><strong>${stats.currentStreak}</strong><span>日</span></td>
                  <td><strong>${stats.bestStreak}</strong><span>日</span></td>
                  <td>${renderRoutineRatio(stats.done7, 7)}</td>
                  <td>${renderRoutineRatio(stats.done30, 30)}</td>
                  <td><strong>${stats.totalDone}</strong><span>日</span></td>
                  <td>${renderRoutineDayDots(routine.id, state.selectedDate, 14)}</td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderRoutineRatio(done, days) {
  const pct = Math.round((done / days) * 100);
  return `
    <div class="routine-ratio">
      <span>${done} / ${days}</span>
      <span class="routine-meter" aria-hidden="true"><span style="width:${pct}%"></span></span>
    </div>
  `;
}

function renderRoutineDayDots(routineId, fromDate, days) {
  return `
    <div class="routine-days">
      ${dateWindow(fromDate, days)
        .map((date) => {
          const done = isRoutineDone(routineId, date);
          const label = `${date}: ${done ? "完了" : "未完了"}`;
          return `<span class="routine-day ${done ? "is-done" : ""} ${date === fromDate ? "is-today" : ""}" title="${escapeAttr(label)}"></span>`;
        })
        .join("")}
    </div>
  `;
}

function renderTodayTaskPicker() {
  {
    const picker = $("#todayTaskPicker");
    const quadrantPicker = $("#todayQuadrantPicker");
    if (!picker || !quadrantPicker) return;

    const quadrants = [
      { id: "q1", label: "第1象限 緊急・重要" },
      { id: "q2", label: "第2象限 重要・緊急ではない" },
      { id: "q3", label: "第3象限 緊急・重要ではない" },
      { id: "q4", label: "第4象限 緊急でも重要でもない" },
    ];
    const allCandidates = state.tasks
      .filter((task) => task.status !== "完了" && isQuadrantTask(task) && !isFocusTask(task, state.selectedDate))
      .sort(sortTasks);
    const counts = allCandidates.reduce((map, task) => {
      map[task.quadrant] = (map[task.quadrant] || 0) + 1;
      return map;
    }, {});
    const currentQuadrant = quadrants.some((item) => item.id === quadrantPicker.value)
      ? quadrantPicker.value
      : "q1";

    quadrantPicker.innerHTML = quadrants
      .map((item) => `<option value="${item.id}" ${item.id === currentQuadrant ? "selected" : ""}>${item.label}（${counts[item.id] || 0}）</option>`)
      .join("");

    const query = $("#todayTaskSearch").value.trim().toLocaleLowerCase();
    const previousTask = picker.value;
    const candidates = allCandidates.filter((task) => task.quadrant === currentQuadrant && matchesTaskSearch(task, query));
    picker.innerHTML = candidates.length
      ? `<option value="">この象限のTo doから選ぶ</option>${candidates
          .map((task) => {
            const project = state.projects.find((item) => item.id === task.projectId);
            const label = `${project ? `${project.name} / ` : ""}${task.title}`;
            return `<option value="${escapeAttr(task.id)}">${escapeHtml(label)}</option>`;
          })
          .join("")}`
      : `<option value="">この象限で今日へ追加できるTo doはありません</option>`;

    picker.value = candidates.some((task) => task.id === previousTask) ? previousTask : "";
    picker.disabled = !candidates.length;
    $("#todayTaskPickerForm button[type='submit']").disabled = !picker.value;
    return;
  }
}

function renderFocusTasks() {
  const root = $("#focusTaskList");
  const tasks = getFocusTasks();
  const nextId = priorityQueue(tasks)[0]?.id;

  const groups = [
    { id: "q1", label: "第1象限", text: "緊急・重要" },
    { id: "q2", label: "第2象限", text: "重要・緊急ではない" },
  ];
  const otherTasks = tasks.filter(task => focusTaskGroup(task) === "other");
  if (otherTasks.length) groups.push({ id: "other", label: "その他", text: "第3・第4象限" });

  root.innerHTML = groups
    .map((group) => {
      const groupTasks = tasks.filter(task => focusTaskGroup(task) === group.id);
      return `
        <section class="focus-task-group focus-task-group-${escapeAttr(group.id)}">
          <div class="focus-task-group-head">
            <div>
              <span class="focus-task-group-label">${escapeHtml(group.label)}</span>
              <h3>${escapeHtml(group.text)}</h3>
            </div>
            <div class="focus-group-tools"><span class="pill">${groupTasks.length}件</span>${group.id !== "other" ? `<button class="icon-only" type="button" data-action="pick-quadrant" data-id="${group.id}" title="${group.label}から今日へ追加" aria-label="${group.label}から今日へ追加"><i data-lucide="plus"></i></button>` : ""}</div>
          </div>
          <div class="focus-task-list task-stack" data-focus-group="${escapeAttr(group.id)}">
            ${groupTasks.length
              ? groupTasks.map((task, index) => renderTaskCard(task, true, {
                focusIndex: index,
                focusCount: groupTasks.length,
                focusPriority: index + 1,
                isNext: task.id === nextId,
                focusGroup: group.id,
              })).join("")
              : `<div class="focus-group-empty">${group.id === "q2" ? "大切なことに使う時間" : "予定なし"}</div>`}
          </div>
        </section>
      `;
    })
    .join("");
}

function renderQuadrants() {
  const root = $("#quadrantBoard");
  const showDone = $("#showDone").checked;
  root.innerHTML = Object.entries(quadrantMeta)
    .map(([key, meta]) => {
      const query = $("#taskSearch").value.trim().toLocaleLowerCase();
      const filter = $("#taskStatusFilter").value;
      const tasks = sortedQuadrantTasks(key, showDone).filter((task) => matchesTaskSearch(task, query) && (
        filter === "all" || task.status === filter ||
        (filter === "overdue" && task.status !== "完了" && task.dueDate && task.dueDate < state.selectedDate) ||
        (filter === "today" && isFocusTask(task, state.selectedDate))
      ));
      return `
        <section class="quadrant-column quadrant-${key}" data-quadrant="${key}">
          <div class="quadrant-head">
            <div>
              <h3>${meta.label} ${meta.text}</h3>
              <p>${meta.hint}</p>
            </div>
            <div class="quadrant-tools">
              <span class="pill">${tasks.length}</span>
              <button class="icon-only" type="button" data-action="new-task-for-quadrant" data-id="${escapeAttr(key)}" title="${escapeAttr(meta.label)}にTo doを追加">
                <i data-lucide="plus"></i>
              </button>
            </div>
          </div>
          <div class="task-stack">
            ${tasks.length ? tasks.map((task) => renderTaskCard(task)).join("") : `<div class="empty">${query || filter !== "all" ? "条件に一致するタスクはありません" : "タスクはありません"}</div>`}
          </div>
        </section>
      `;
    })
    .join("");
  refreshIcons();
}

function renderGantt() {
  const root = $("#ganttChart");
  const filter = $("#projectFilter").value || "all";
  const projectsToShow = filter === "all"
    ? state.projects
    : state.projects.filter((project) => project.id === filter);
  const visibleTasks = state.tasks.filter((task) => {
    const hasDate = task.startDate || task.dueDate;
    return hasDate && (filter === "all" || task.projectId === filter);
  });

  if (!projectsToShow.length && !visibleTasks.length) {
    root.innerHTML = `<div class="empty">目的を追加すると、ここに時系列で表示されます</div>`;
    return;
  }

  const rangeSource = visibleTasks.length
    ? visibleTasks
    : projectsToShow.map((project) => ({
        startDate: project.startDate || state.selectedDate,
        dueDate: project.endDate || project.startDate || addDays(state.selectedDate, 28),
      }));
  const range = buildGanttRange(rangeSource);
  const weeks = buildWeeks(range.start, range.end);
  const weekTemplate = `repeat(${weeks.length}, minmax(74px, 1fr))`;
  const totalDays = Math.max(1, daysBetween(range.start, addDays(weeks.at(-1), 7)));
  const grouped = groupTasksByProject(visibleTasks, projectsToShow, filter);

  const header = `
    <div class="gantt-header">
      <div class="gantt-left-head">目的 / タスク</div>
      <div class="gantt-scale" style="grid-template-columns:${weekTemplate}">
        ${weeks.map((week) => `<span>${formatMonthDay(week)}</span>`).join("")}
      </div>
    </div>
  `;

  const rows = grouped
    .map(({ project, tasks }) => {
      const projectName = project?.name || "目的なし";
      const projectColor = project?.color || "#2563eb";
      const projectId = project?.id || "";
      return `
        <div class="gantt-project-row">
          <div class="gantt-project-name" style="border-left: 6px solid ${escapeAttr(projectColor)}">
            <div class="gantt-project-main">
              <div>
                ${escapeHtml(projectName)}
                ${project?.purpose ? `<div class="gantt-project-purpose">${escapeHtml(project.purpose)}</div>` : ""}
              </div>
              ${project ? `
                <button class="mini-btn" type="button" data-action="new-task-for-project" data-id="${escapeAttr(projectId)}">
                  <i data-lucide="plus"></i>
                  <span>タスク</span>
                </button>
              ` : ""}
            </div>
          </div>
          <div class="gantt-project-summary"><progress value="${tasks.filter((task) => task.status === "完了").length}" max="${tasks.length || 1}" aria-label="目的の達成状況"></progress><span>${tasks.filter((task) => task.status === "完了").length} / ${tasks.length}件 完了</span></div>
        </div>
        ${tasks.length
          ? tasks
          .sort(sortTasks)
          .map((task) => {
            const start = parseDate(task.startDate || task.dueDate || state.selectedDate);
            const due = parseDate(task.dueDate || task.startDate || state.selectedDate);
            const safeEnd = due < start ? start : due;
            const left = Math.max(0, (daysBetween(range.start, start) / totalDays) * 100);
            const width = Math.max(2.5, ((daysBetween(start, addDays(safeEnd, 1)) || 1) / totalDays) * 100);
            return `
              <div class="gantt-row">
                <div class="gantt-left">
                  <button class="gantt-task-title" type="button" data-action="edit-task" data-id="${escapeAttr(task.id)}">${escapeHtml(task.title)}</button>
                  <div class="gantt-task-meta">
                    <span>${escapeHtml(task.priority || "B")}</span>
                    <span>${quadrantLabel(task.quadrant)}</span>
                    <span>${escapeHtml(task.status || "未着手")}</span>
                    <span>${taskDeadlineLabel(task)}</span>
                    ${task.status !== "完了" ? renderTodayAddButton(task) : ""}
                  </div>
                </div>
                <div class="gantt-lane" style="background-size: calc(100% / ${weeks.length}) 100%;">
                  <div class="gantt-bar" title="${escapeAttr(task.title)}" style="left:${left}%; width:${Math.min(width, 100 - left)}%; background:${escapeAttr(projectColor)}22; border-color:${escapeAttr(projectColor)}66">
                    <span style="width:${progressPct(task)}%; background:${escapeAttr(projectColor)}"></span>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")
          : `
            <div class="gantt-row gantt-empty-row">
              <div class="gantt-left">
                <div class="gantt-task-title">まだタスクがありません</div>
              </div>
              <div class="gantt-empty-lane">
                ${project ? `
                  <button class="ghost-btn compact" type="button" data-action="new-task-for-project" data-id="${escapeAttr(projectId)}">
                    <i data-lucide="plus"></i>
                    <span>タスクを追加</span>
                  </button>
                ` : ""}
              </div>
            </div>
          `}
      `;
    })
    .join("");

  root.innerHTML = `<div class="gantt-grid">${header}${rows}</div>`;
}

function renderTaskCard(task, isFocusContext = false, options = {}) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const done = task.status === "完了";
  const dueText = taskDeadlineLabel(task);
  const carriedOver = isFocusContext && isCarriedFocusTask(task, state.selectedDate);
  const canRemoveFromToday = isFocusContext && isFocusTask(task, state.selectedDate);
  const canMoveFocusTask = isFocusContext && options.focusCount > 1;
  const removeTitle = carriedOver ? "今日以降の持ち越しから外す" : "今日から外す";
  return `
    <article class="task-card ${isFocusContext ? "is-focus-card" : ""} ${done ? "is-done" : ""} ${options.isNext ? "is-next" : ""}" draggable="true" data-task-id="${escapeAttr(task.id)}">
      <div class="task-top">
        <input class="task-check" type="checkbox" data-task-toggle="${escapeAttr(task.id)}" ${done ? "checked" : ""} aria-label="${escapeAttr(task.title)}を${done ? "未完了に戻す" : "完了にする"}" />
        ${isFocusContext && options.focusPriority ? `<span class="focus-priority" aria-label="${escapeAttr(`${focusTaskGroupLabel(options.focusGroup)}内の優先順位 ${options.focusPriority}`)}">${options.focusPriority}</span>` : ""}
        <div>
          <div class="task-title">${escapeHtml(task.title)}</div>
          ${task.nextAction && !done ? `<div class="task-next-action">${escapeHtml(task.nextAction)}</div>` : ""}
          <div class="task-meta">
            ${!isFocusContext ? `<span class="badge priority-${escapeAttr((task.priority || "B").toLowerCase())}">${escapeHtml(task.priority || "B")}</span>` : ""}
            ${renderTaskStatusBadge(task)}
            ${carriedOver ? `<span class="badge carryover">持ち越し</span>` : ""}
            ${project ? `<span class="badge project" style="border-left-color:${escapeAttr(project.color)}">${escapeHtml(project.name)}</span>` : ""}
            <span class="${!done && task.dueDate && task.dueDate < state.selectedDate ? "deadline-overdue" : ""}">${dueText}</span>
            ${task.estimateMinutes ? `<span>${task.estimateMinutes}分</span>` : ""}
          </div>
        </div>
        <div class="task-actions">
          ${!done && isFocusContext ? `<button type="button" data-action="choose-next" data-id="${escapeAttr(task.id)}" title="今やる1件にする" aria-label="今やる1件にする"><i data-lucide="crosshair"></i></button>` : ""}
          ${!done && !isFocusContext ? renderTodayAddButton(task) : ""}
          ${canMoveFocusTask ? `
            <button type="button" data-action="move-focus-up" data-id="${escapeAttr(task.id)}" title="上へ" ${options.focusIndex === 0 ? "disabled" : ""}>
              <i data-lucide="arrow-up"></i>
            </button>
            <button type="button" data-action="move-focus-down" data-id="${escapeAttr(task.id)}" title="下へ" ${options.focusIndex === options.focusCount - 1 ? "disabled" : ""}>
              <i data-lucide="arrow-down"></i>
            </button>
          ` : ""}
          ${canRemoveFromToday ? `
            <button type="button" data-action="remove-from-today" data-id="${escapeAttr(task.id)}" title="${escapeAttr(removeTitle)}">
              <i data-lucide="calendar-x"></i>
            </button>
          ` : ""}
          <button type="button" data-action="edit-task" data-id="${escapeAttr(task.id)}" title="編集">
            <i data-lucide="pencil"></i>
          </button>
          ${!done ? `<span class="task-drag-handle" title="ドラッグして並べ替え" aria-hidden="true"><i data-lucide="grip-vertical"></i></span>` : ""}
        </div>
      </div>
      ${task.progress > 0 && !done ? `<div class="progress-line" aria-label="進捗 ${progressPct(task)}%">
        <span style="width:${progressPct(task)}%"></span>
      </div>` : ""}
    </article>
  `;
}

function renderTaskStatusBadge(task) {
  const status = task.status || "未着手";
  const className = `badge status status-${statusClass(status)}`;
  if (status === "完了") {
    return `<span class="${className}">${escapeHtml(status)}</span>`;
  }
  return `
    <button class="${className}" type="button" data-action="toggle-task-status" data-id="${escapeAttr(task.id)}" title="未着手 / 進行中を切り替え">
      ${escapeHtml(status)}
    </button>
  `;
}

function statusClass(status) {
  if (status === "進行中") return "in-progress";
  if (status === "完了") return "done";
  if (status === "保留") return "paused";
  return "not-started";
}

function removeTaskFromToday(taskId) {
  const task = findTask(taskId);
  if (!task || !isFocusTask(task, state.selectedDate)) return;
  const previous = { focusDates: [...task.focusDates], focusDismissedDates: [...task.focusDismissedDates] };
  setTaskFocus(task, state.selectedDate, false);
  if (!saveAndRender()) return;
  showNotice("今日から外しました。四象限には残っています", () => {
    const current = findTask(taskId);
    if (current) Object.assign(current, previous);
  });
}

function moveFocusTask(taskId, direction) {
  const task = findTask(taskId);
  if (!task) return;
  const group = focusTaskGroup(task);
  const tasks = getFocusTaskGroupTasks(group);
  const index = tasks.findIndex((task) => task.id === taskId);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= tasks.length) return;

  [tasks[index], tasks[nextIndex]] = [tasks[nextIndex], tasks[index]];
  applyFocusTaskGroupOrder(state.selectedDate, group, tasks);
  saveAndRender(`${focusTaskGroupLabel(group)}の優先順を更新しました`);
}

function toggleTaskStatus(taskId) {
  const task = findTask(taskId);
  if (!task || task.status === "完了") return;

  task.status = task.status === "進行中" ? "未着手" : "進行中";
  task.completedAt = "";
  saveAndRender("ステータスを更新しました");
}

function openRoutineDialog(routineId) {
  const routine = findRoutine(routineId);
  if (!routine) return;

  const form = $("#routineDialogForm");
  form.elements.id.value = routine.id;
  form.elements.title.value = routine.title;
  form.elements.area.value = routine.area || "";
  form.elements.minutes.value = routine.estimateMinutes || "";

  const dialog = $("#routineDialog");
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute("open", "");
  form.elements.title.focus();
  refreshIcons();
}

function closeRoutineDialog() {
  const dialog = $("#routineDialog");
  if (dialog.close) dialog.close();
  else dialog.removeAttribute("open");
}

function openTaskDialog(taskId = "", defaults = {}) {
  const form = $("#taskDialogForm");
  const task = findTask(taskId) || {
    id: "",
    title: "",
    projectId: defaults.projectId || state.projects[0]?.id || "",
    quadrant: defaults.quadrant || "q1",
    important: quadrantMeta[defaults.quadrant || "q1"].important,
    urgent: quadrantMeta[defaults.quadrant || "q1"].urgent,
    status: "未着手",
    priority: "A",
    startDate: state.selectedDate,
    dueDate: state.selectedDate,
    estimateMinutes: 30,
    progress: 0,
    notes: "",
  };

  $("#dialogTitle").textContent = task.id ? "タスク編集" : "タスク追加";
  const quadrant = task.quadrant || quadrantFromBooleans(task.important, task.urgent);
  form.elements.id.value = task.id;
  form.elements.title.value = task.title;
  form.elements.projectId.value = task.projectId || "";
  form.elements.quadrant.value = quadrant;
  form.elements.priority.value = task.priority || "B";
  form.elements.status.value = task.status || "未着手";
  form.elements.estimateMinutes.value = task.estimateMinutes || "";
  form.elements.startDate.value = task.startDate || state.selectedDate;
  form.elements.startDate.value = task.startDate || "";
  form.elements.dueDate.value = task.dueDate || "";
  form.elements.dueDate.setCustomValidity("");
  form.elements.important.checked = quadrantMeta[quadrant]?.important ?? Boolean(task.important);
  form.elements.urgent.checked = quadrantMeta[quadrant]?.urgent ?? Boolean(task.urgent);
  form.elements.progress.value = progressPct(task);
  form.elements.progressOutput.value = `${progressPct(task)}%`;
  form.elements.notes.value = task.notes || "";
  form.elements.nextAction.value = task.nextAction || "";
  $("[data-action='delete-task']", form).style.visibility = task.id ? "visible" : "hidden";

  const dialog = $("#taskDialog");
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute("open", "");
  form.elements.title.focus();
  refreshIcons();
}

function closeTaskDialog() {
  const dialog = $("#taskDialog");
  if (dialog.close) dialog.close();
  else dialog.removeAttribute("open");
}

function syncDialogBooleansFromQuadrant() {
  const form = $("#taskDialogForm");
  const quadrant = form.elements.quadrant.value || "q1";
  const meta = quadrantMeta[quadrant] || quadrantMeta.q1;
  form.elements.important.checked = meta.important;
  form.elements.urgent.checked = meta.urgent;
}

function syncDialogQuadrantFromBooleans() {
  const form = $("#taskDialogForm");
  form.elements.quadrant.value = quadrantFromBooleans(form.elements.important.checked, form.elements.urgent.checked);
}

function getFocusTasks(date = state.selectedDate) {
  const tasks = state.tasks.filter(task => isFocusTask(task, date));
  const ranks = new Map(tasks.map(task => [task.id, focusTaskOrderValue(task.id, date)]));
  return tasks.sort((a, b) => ranks.get(a.id) - ranks.get(b.id) || sortTasks(a, b));
}

function completedTasksForDate(date = state.selectedDate) {
  return state.tasks.filter((task) => task.status === "完了" && task.completedAt === date);
}

function remainingMinutes(task) {
  return Math.ceil(Math.max(0, Number(task.estimateMinutes) || 0) * (1 - Math.min(1, Math.max(0, Number(task.progress) || 0))));
}

function formatDuration(minutes) {
  if (!minutes) return "0分";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}時間${rest ? `${rest}分` : ""}` : `${rest}分`;
}

function taskDeadlineLabel(task) {
  if (!task.dueDate) return "期限なし";
  if (task.status !== "完了" && task.dueDate < state.selectedDate) return `${daysBetween(task.dueDate, state.selectedDate)}日超過`;
  if (task.dueDate === state.selectedDate) return "今日が期限";
  return `${formatMonthDay(task.dueDate)} 期限`;
}

function matchesTaskSearch(task, query) {
  if (!query) return true;
  const project = state.projects.find((item) => item.id === task.projectId);
  return [task.title, task.nextAction, project?.name].filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
}

function dailyPriorityKey(task, date) {
  const due = task.dueDate;
  const deadline = due === date ? 0 : due && due < date ? 1 : due === addDays(date, 1) ? 2 : 3;
  const later = task.startDate && task.startDate > date && deadline > 1;
  return [
    task.status === "保留" ? 2 : later ? 1 : 0,
    deadline,
    ["q1", "q2", "q3", "q4"].indexOf(task.quadrant),
    ({ A: 0, B: 1, C: 2 })[task.priority] ?? 3,
    task.status === "進行中" ? 0 : 1,
    due || "9999-12-31",
  ];
}

function organizeToday(force = false) {
  const date = state.selectedDate;
  if (!hasStoredState || date !== todayISO() || gasSyncBlocked) return false;
  if (gasConfig.autoSync && (!gasReadConfirmed || !getGasConnectionMode())) return false;
  if (!force && state.dailyReviews[date]?.priorityMode) return false;
  const tasks = getFocusTasks(date);
  if (!tasks.length) return false;
  // Stable ties keep yesterday's manual order. Never change quadrant or membership.
  const keys = new Map(tasks.map(task => [task, dailyPriorityKey(task, date)]));
  tasks.sort((a, b) => {
    const left = keys.get(a), right = keys.get(b);
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
    }
    return 0;
  });
  applyFocusTaskOrder(date, tasks);
  getReview(date).priorityMode = "auto";
  return true;
}

function refreshTodayPriorities() {
  const date = state.selectedDate;
  const before = getFocusTasks(date).map(task => task.id);
  if (!organizeToday(true)) {
    showNotice("最新のタスクを読み込んでから整理してください");
    return;
  }
  if (saveAndRender()) showNotice("今日の優先順を更新しました", () => {
    const rank = new Map(before.map((id, i) => [id, i]));
    const tasks = getFocusTasks(date);
    tasks.sort((a,b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    applyFocusTaskOrder(date, tasks);
    getReview(date).priorityMode = "manual";
  });
}

function priorityQueue(focus = getFocusTasks()) {
  return focus.filter(task => task.status !== "保留");
}

// The daily focus order is shared with the sheet. A device-local pin must never override it.
function prioritizeFocusTasks(top) {
  const chosen = new Set(top.map(task => task.id));
  const rest = getFocusTasks().filter(task => !chosen.has(task.id));
  applyFocusTaskOrder(state.selectedDate, [...top, ...rest]);
  getReview(state.selectedDate).priorityMode = "manual";
}

function savePriorityOrder(message) {
  const saved = saveAndRender(message);
  if (saved && gasConfig.autoSync && gasReadConfirmed && !gasSyncBlocked && !gasLoadInFlight && getGasConnectionMode()) {
    clearTimeout(gasSaveTimer);
    gasSave({silent:true});
  }
  return saved;
}

function getNextTask() {
  return priorityQueue()[0] || null;
}

function chooseNextTask(taskId) {
  const task = findTask(taskId);
  if (!task || !isFocusTask(task, state.selectedDate)) return;
  if (task.status === "保留") task.status = "未着手";
  prioritizeFocusTasks([task]);
  savePriorityOrder();
  $("#focusTools").open = true;
  $("#executionPanel").scrollIntoView({ block: "start", behavior: "smooth" });
  $("#executionPanel [data-action='start-task'], #executionPanel [data-action='complete-task']")?.focus({ preventScroll: true });
}

function startTask(taskId) {
  const task = findTask(taskId);
  if (!task || !isFocusTask(task, state.selectedDate)) return;
  task.status = "進行中";
  task.completedAt = "";
  prioritizeFocusTasks([task]);
  savePriorityOrder("着手しました");
}

function setTaskDone(taskId, done) {
  if (!done) clearProgressCelebration();
  const task = findTask(taskId);
  if (!task || (task.status === "完了") === done) return;
  const before = gameProgress();
  const previous = { status: task.status, progress: task.progress, completedAt: task.completedAt };
  const previousTrade = state.trade;
  setTaskStatus(task, done ? "完了" : "未着手", state.selectedDate);
  if (!saveAndRender()) { Object.assign(task,previous); state.trade=previousTrade; render(); return; }
  const after = gameProgress(), reward = done ? rewardMessage(before, after, task) : "";
  if (reward) celebrateProgress(before, after);
  showNotice(done ? `${reward ? `${reward} · ` : ""}完了：${task.title}` : `未完了に戻しました：${task.title}`, () => {
    const current = findTask(taskId);
    if (current) Object.assign(current, previous);
  });
}

function setTaskStatus(task, status, date) {
  const wasDone = task.status === "完了";
  task.status = status;
  if (status === "完了") {
    task.progress = 1;
    task.completedAt = task.completedAt || date;
  } else {
    if (wasDone || status === "未着手") task.progress = 0;
    task.completedAt = "";
  }
}

// Derive rewards from synced records, never from clicks or a second XP ledger.
function roadWork(records, cutoff) {
  const names = ["宿屋", "図書館", "時計塔"];
  let units = 0;
  for (const r of records) {
    if (r.date && r.date <= cutoff) units += r.type === "task" && r.quadrant === "q2" ? 2 : 1;
  }
  const built = Math.floor(units / 4);
  return {units,built,step:units%4,next:names[built%3],last:built?names[(built-1)%3]:""};
}

function gameProgress(date = state.selectedDate) {
  const cutoff = todayISO();
  const completed = state.tasks.filter((task) => task.status === "完了" && (!task.completedAt || task.completedAt <= cutoff));
  const xpForTask = (task) => task.quadrant === "q2" ? 30 : 20;
  const byDate = new Map();
  for (const task of completed) {
    if (task.completedAt) byDate.set(task.completedAt, (byDate.get(task.completedAt) || 0) + xpForTask(task));
  }
  let routineCount = 0;
  let dailyRoutineCount = 0;
  for (const [day, entries] of Object.entries(state.routineLog)) {
    if (day > cutoff) continue;
    const count = Object.values(entries).filter((value) => value === "完了").length;
    routineCount += count;
    if (day === date) dailyRoutineCount = count;
    if (count) byDate.set(day, (byDate.get(day) || 0) + count * 5);
  }
  const totalXP = completed.reduce((sum, task) => sum + xpForTask(task), 0) + routineCount * 5;
  const dailyTasks = completed.filter((task) => task.completedAt === date);
  const importantCount = completed.filter((task) => task.quadrant === "q2").length;
  const quests = [
    { id: "first", icon: "flag", title: "まずは1件", detail: "タスクを1件完了", done: dailyTasks.length > 0, reward: "20 XP / 件" },
    { id: "future", icon: "compass", title: "未来に投資", detail: "第2象限を1件完了", done: dailyTasks.some((task) => task.quadrant === "q2"), reward: "30 XP / 件" },
    { id: "routine", icon: "repeat-2", title: "自分を整える", detail: "日課を1つ完了", done: dailyRoutineCount > 0, reward: "5 XP / 件" },
  ];
  const badges = [
    { icon: "footprints", title: "最初の一歩", value: completed.length, target: 1, unit: "タスク" },
    { icon: "layers", title: "前進の積み重ね", value: completed.length, target: 10, unit: "タスク" },
    { icon: "trophy", title: "実行の達人", value: completed.length, target: 50, unit: "タスク" },
    { icon: "compass", title: "未来の設計者", value: importantCount, target: 5, unit: "第2象限" },
    { icon: "repeat-2", title: "日課の積み重ね", value: routineCount, target: 10, unit: "日課" },
    { icon: "calendar-check", title: "7日の足跡", value: byDate.size, target: 7, unit: "活動日" },
  ];
  return {
    road: roadWork(executionRecords(cutoff), cutoff),
    totalXP, level: Math.floor(totalXP / 100) + 1, levelXP: totalXP % 100,
    dailyXP: byDate.get(date) || 0, dailyTaskCount:dailyTasks.length, dailyRoutineCount, quests, badges,
    week: dateWindow(date, 7).map((day) => ({ date: day, xp: byDate.get(day) || 0 })),
  };
}

function goalTaskTally(projectId,day) {
  const linked=state.tasks.filter(t=>t.projectId===projectId && (!t.createdAt || t.createdAt<=day));
  return {total:linked.length,done:linked.filter(t=>t.status==="完了" && (t.completedAt?t.completedAt<=day && t.completedAt<=todayISO():day===todayISO())).length};
}

function rewardMessage(before, after, task) {
  if(after.totalXP<=before.totalXP) return "";
  const project=task && state.projects.find(p=>p.id===task.projectId);
  if(project){
    const {done,total}=goalTaskTally(project.id,state.selectedDate);
    if(total) return done===total?`${project.name}：関連タスク全${total}件を完了`:`${project.name}：関連タスク ${done}/${total}件完了`;
  }
  const when=state.selectedDate===todayISO()?"今日":formatMonthDay(state.selectedDate);
  return after.dailyRoutineCount>before.dailyRoutineCount?`${when}の日課 ${after.dailyRoutineCount}件達成`:`${when}のタスク ${after.dailyTaskCount}件完了`;
}

function roadReward(before, after) {
  const a=before.road,b=after.road;
  if(!a || !b || b.units<=a.units) return "";
  return b.built>a.built ? `${b.last}が完成！ 街道に${b.built}棟` : `${b.next}の建設 +${b.units-a.units}（${b.step}/4）`;
}

function adventureStage(level) {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(Number(level)) ? Number(level) : 1));
  const chapter = Math.floor((safeLevel - 1) / 5) + 1;
  const start = (chapter - 1) * 5 + 1;
  const lands = ["はじまりの草原", "挑戦の森", "創造の街", "飛躍の高原", "達成の城"];
  return { chapter, start, name: lands[(chapter - 1) % lands.length], next: start + 5,
    steps: Array.from({ length: 5 }, (_, index) => ({ level: start + index, reached: start + index <= safeLevel, current: start + index === safeLevel })) };
}

function clearProgressCelebration() {
  clearTimeout(celebrationTimer);
  $("#goalCompanion")?.classList?.remove("goal-advanced");
  const popup = $("#questReward");
  if (popup) popup.hidden = true;
}

function celebrateProgress() {
  const summary = $("#goalCompanion");
  if (!summary?.classList) return;
  clearTimeout(celebrationTimer);
  summary.classList.remove("goal-advanced");
  // Reset the short highlight so consecutive completions get distinct feedback.
  void summary.offsetWidth;
  summary.classList.add("goal-advanced");
  celebrationTimer = setTimeout(() => summary.classList.remove("goal-advanced"),850);
}

function renderGameProgress() {
  const progress = gameProgress();
  $("#gameDetailsToggle").checked = !uiConfig.hideQuests;
  $("#gameDetails").hidden = Boolean(uiConfig.hideQuests);
  $("#growthSummary").innerHTML = `<div class="level-emblem" aria-hidden="true"><img src="adventurer.svg" alt="" width="32" height="40" /></div>
    <div class="growth-level"><span class="player-rank">${progress.level >= 20 ? "実行のマスター" : progress.level >= 10 ? "挑戦の冒険者" : "はじまりの冒険者"}</span><strong>Lv. ${progress.level}</strong><span>累計 ${progress.totalXP.toLocaleString()} XP</span></div>
    <div class="growth-meter"><div><span>次のレベルまで ${100 - progress.levelXP} XP</span><strong>${progress.levelXP} / 100</strong></div><progress value="${progress.levelXP}" max="100" aria-label="次のレベルへの進捗"></progress></div>
    <div class="daily-xp"><strong>+${progress.dailyXP}</strong><span>${state.selectedDate === todayISO() ? "今日" : formatMonthDay(state.selectedDate)}の XP</span></div>`;
  const stage = adventureStage(progress.level);
  $("#adventureMap").innerHTML = `<div class="map-caption"><span>CHAPTER ${String(stage.chapter).padStart(2, "0")}</span><strong>${stage.name}</strong><small>次のエリアまで ${stage.next * 100 - 100 - progress.totalXP} XP</small></div>
    <ol class="map-route">${stage.steps.map((step) => `<li class="${step.reached ? "is-reached" : ""} ${step.current ? "is-current" : ""}">${step.current ? `<img class="map-adventurer" src="adventurer.svg" width="32" height="40" alt="現在地" />` : ""}<span class="map-node"><i data-lucide="${step.current ? "navigation" : step.reached ? "check" : "lock-keyhole"}"></i></span><span>Lv. ${step.level}</span></li>`).join("")}</ol>`;
  $("#dailyQuests").innerHTML = progress.quests.map((quest, index) => `<article class="quest-item quest-${quest.id} ${quest.done ? "is-complete" : ""}">
    <div class="quest-icon"><i data-lucide="${quest.done ? "circle-check" : quest.icon}" aria-hidden="true"></i></div>
    <div class="quest-copy"><span class="quest-number">MISSION 0${index + 1}</span><h3>${quest.title}</h3><p>${quest.detail}</p><span class="quest-reward"><i data-lucide="gem"></i>${quest.reward}</span></div>
    ${quest.done ? `<span class="quest-complete">CLEAR<i data-lucide="check"></i></span>` : `<button class="icon-only" type="button" data-action="quest-start" data-id="${quest.id}" title="${quest.title}に取り組む" aria-label="${quest.title}に取り組む"><i data-lucide="arrow-right"></i></button>`}</article>`).join("");
  const activeDays = progress.week.filter((day) => day.xp > 0).length;
  $("#activityWeek").innerHTML = `<span>直近7日 <strong>${activeDays}日 前進</strong></span><div class="activity-days">${progress.week.map((day) => `<span class="activity-day ${day.xp ? "is-active" : ""}" title="${day.date}: ${day.xp} XP" aria-label="${day.date}: ${day.xp} XP"><span>${Number(day.date.slice(-2))}</span><i data-lucide="${day.xp ? "check" : "minus"}" aria-hidden="true"></i></span>`).join("")}</div>`;
  const achieved = progress.quests.filter((quest) => quest.done).length;
  $("#questClearCount").textContent = achieved === 3 ? "ALL CLEAR!" : `${achieved} / 3 CLEAR`;
  $("#questEncouragement").textContent = achieved === 3 ? "今日のクエスト達成。ここで一区切りにしても大丈夫。" : achieved ? `${achieved} / 3 達成。自分のペースで。` : "今日は、ひとつできれば前進。";
  $("#achievementSummary").textContent = `実績コレクション ${progress.badges.filter((badge) => badge.value >= badge.target).length} / ${progress.badges.length}`;
  $("#achievementList").innerHTML = progress.badges.map((badge) => `<div class="achievement ${badge.value >= badge.target ? "is-earned" : ""}"><div class="medal"><i data-lucide="${badge.value >= badge.target ? badge.icon : "lock-keyhole"}" aria-hidden="true"></i></div><div><strong>${badge.title}</strong><span>${badge.unit} ${Math.min(badge.value, badge.target)} / ${badge.target}${badge.value >= badge.target ? " · 獲得済み" : ""}</span><progress value="${Math.min(badge.value, badge.target)}" max="${badge.target}" aria-label="${badge.title}の達成度"></progress></div></div>`).join("");
  renderExecutionHistory();
}

function validHistoryMonth(month) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month >= "1900-01" && month <= "9998-12";
}

function validHistoryDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && toISO(parseDate(date)) === date;
}

function executionRecords(cutoff = todayISO()) {
  const records = [];
  for (const task of state.tasks) {
    if (task.status !== "完了") continue;
    const date = validHistoryDate(task.completedAt) ? task.completedAt : "";
    if (date && date > cutoff) continue;
    records.push({ key: `task:${task.id}`, type: "task", date, title: task.title,
      projectId: task.projectId, quadrant: task.quadrant, xp: task.quadrant === "q2" ? 30 : 20 });
  }
  for (const [date, entries] of Object.entries(state.routineLog)) {
    if (!validHistoryDate(date) || date > cutoff) continue;
    for (const [id, status] of Object.entries(entries)) {
      if (status !== "完了") continue;
      const routine = state.routines.find((item) => item.id === id);
      records.push({ key: `routine:${date}:${id}`, type: "routine", date,
        title: routine?.title || "削除済みの日課", projectId: "", quadrant: "", xp: 5 });
    }
  }
  return records.sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type) || a.key.localeCompare(b.key));
}

function executionMonth(month, records = executionRecords()) {
  if (!validHistoryMonth(month)) throw new Error("Invalid history month");
  const first = `${month}-01`;
  const end = parseDate(first);
  end.setMonth(end.getMonth() + 1, 0);
  const monthRecords = records.filter((record) => record.date.startsWith(`${month}-`));
  const days = Array.from({ length: end.getDate() }, (_, index) => {
    const date = addDays(first, index);
    const entries = monthRecords.filter((record) => record.date === date);
    return { date, tasks: entries.filter((record) => record.type === "task").length,
      routines: entries.filter((record) => record.type === "routine").length, xp: entries.reduce((sum, record) => sum + record.xp, 0) };
  });
  return { days, records: monthRecords, offset: (parseDate(first).getDay() + 6) % 7,
    tasks: monthRecords.filter((record) => record.type === "task").length,
    q2: monthRecords.filter((record) => record.quadrant === "q2").length,
    routines: monthRecords.filter((record) => record.type === "routine").length,
    activeDays: days.filter((day) => day.xp > 0).length,
    xp: monthRecords.reduce((sum, record) => sum + record.xp, 0) };
}

function renderExecutionHistory() {
  if (!historyMonth) historyMonth = monthKey(state.selectedDate);
  const records = executionRecords();
  if (typeof renderCampMap === "function") renderCampMap(records);
  const month = executionMonth(historyMonth, records);
  const undated = records.filter((record) => !record.date);
  $("#historyMonth").value = historyMonth;
  $("#historyMonth").min = "1900-01";
  $("#historyMonth").max = "9998-12";
  $("#historyLifetime").textContent = `これまでに タスク ${records.filter((record) => record.type === "task").length}件・日課 ${records.filter((record) => record.type === "routine").length}回を達成`;
  $("#historyStats").innerHTML = [["circle-check", "タスク完了", month.tasks, "件"], ["compass", "第2象限", month.q2, "件"], ["repeat-2", "日課を実行", month.routines, "回"], ["footprints", "行動した日", month.activeDays, "日"]].map(([icon, title, value, unit]) => `<div><span><i data-lucide="${icon}"></i>${title}</span><strong>${value}<small>${unit}</small></strong></div>`).join("");
  $("#historyCalendar").innerHTML = Array.from({length: month.offset}, () => `<span class="history-day-blank" aria-hidden="true"></span>`).join("") + month.days.map((day) => {
    const count = day.tasks + day.routines;
    const future = day.date > todayISO();
    return `<button type="button" class="history-day ${count ? "has-activity" : ""} ${day.date === todayISO() ? "is-today" : ""}" data-action="history-day" data-id="${day.date}" aria-pressed="${historyDay === day.date}" aria-label="${day.date}、タスク${day.tasks}件、日課${day.routines}回" ${future ? "disabled" : ""}><span>${Number(day.date.slice(-2))}</span><strong>${count ? `${count}<small>完了</small>` : ""}</strong><span class="history-day-dots">${day.tasks ? `<i class="task-key"></i>` : ""}${day.routines ? `<i class="routine-key"></i>` : ""}</span></button>`;
  }).join("");
  const visible = historyDay === "undated" ? undated : historyDay ? month.records.filter((record) => record.date === historyDay) : month.records;
  $("#historyDayTitle").textContent = historyDay === "undated" ? "日付未記録の完了" : historyDay ? `${formatMonthDay(historyDay)}の達成` : `${formatMonthLabel(historyMonth)}の達成`;
  $("#historyDayXP").textContent = `${visible.length}件の達成`;
  $("#historyLog").innerHTML = visible.length ? visible.slice(0, historyLimit).map((record) => {
    const project = state.projects.find((item) => item.id === record.projectId);
    return `<article class="history-log-item ${record.type}"><span class="history-log-check"><i data-lucide="${record.type === "task" ? "check" : "repeat-2"}"></i></span><div><strong>${escapeHtml(record.title)}</strong><span>${record.date ? formatMonthDay(record.date) : "完了日未記録"} · ${record.type === "routine" ? "日課" : escapeHtml(quadrantMeta[record.quadrant]?.label || "タスク")}${project ? ` · ${escapeHtml(project.name)}` : ""}</span></div></article>`;
  }).join("") : `<div class="history-empty"><i data-lucide="footprints"></i><p>${historyDay === "undated" ? "日付未記録の完了はありません" : "この期間の完了記録はまだありません"}</p></div>`;
  $("#historyMore").hidden = visible.length <= historyLimit;
  $("#historyUndated").textContent = `日付未記録 ${undated.length}件`;
  $("#historyUndated").hidden = !undated.length;
  $("#historyUndated").setAttribute("aria-pressed", String(historyDay === "undated"));
  $("[data-action='history-month-log']").setAttribute("aria-pressed", String(!historyDay));
  const groups = new Map();
  for (const record of records.filter((record) => record.type === "task")) groups.set(record.projectId, (groups.get(record.projectId) || 0) + 1);
  $("#historyProjects").innerHTML = [...groups].sort((a, b) => b[1] - a[1]).map(([id, count]) => {
    const project = state.projects.find((item) => item.id === id);
    const total = state.tasks.filter((task) => task.projectId === id).length;
    return `<div class="history-project"><div><strong>${escapeHtml(project?.name || (id ? "削除済みの目的" : "目的なし"))}</strong><span>累計 ${count} / ${total}件 完了</span></div><progress value="${count}" max="${Math.max(1, total)}" aria-label="${escapeAttr(project?.name || "目的なし")}のタスク達成度"></progress></div>`;
  }).join("") || `<p class="empty-state">完了したタスクはまだありません</p>`;
}

function openMobileQuickAdd() {
  const form = $("#mobileQuickForm");
  const previous = form.elements.projectId.value;
  form.elements.projectId.innerHTML = `<option value="">目的なし</option>${state.projects.map((project) => `<option value="${escapeAttr(project.id)}">${escapeHtml(project.name)}</option>`).join("")}`;
  form.elements.projectId.value = state.projects.some((project) => project.id === previous) ? previous : "";
  $("#quickAddDialog").showModal();
  form.elements.title.focus();
}

function quickEntry(input, pendingId = "") {
  const title = String(input.title || "").trim();
  if (!title || !quadrantMeta[input.quadrant]) return null;
  const existing = pendingId && findTask(pendingId);
  const task = normalizeTask({ ...(existing || {}), id: existing?.id || uid("task"), title,
    projectId: state.projects.some((project) => project.id === input.projectId) ? input.projectId : "",
    quadrant: input.quadrant, important: quadrantMeta[input.quadrant].important, urgent: quadrantMeta[input.quadrant].urgent,
    estimateMinutes: [5, 15, 30, 60].includes(Number(input.estimateMinutes)) ? Number(input.estimateMinutes) : 5,
    status: "未着手", priority: quickCapturePriority(input.quadrant), startDate: state.selectedDate,
    dueDate: "", focusDates: input.inToday ? [state.selectedDate] : [], focusDismissedDates: [],
    order: existing?.order ?? nextTaskOrder(input.quadrant), createdAt: existing?.createdAt || todayISO() });
  if (existing) Object.assign(existing, task);
  else state.tasks.unshift(task);
  if (input.inToday) appendFocusTaskOrder(task, state.selectedDate);
  return task;
}

function handleMobileQuickAdd(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const task = quickEntry({ title: form.elements.title.value, projectId: form.elements.projectId.value,
    quadrant: form.elements.quadrant.value, estimateMinutes: form.elements.estimateMinutes.value, inToday: form.elements.inToday.checked }, form.dataset.pendingTaskId);
  if (!task) return;
  form.dataset.pendingTaskId = task.id;
  if (!saveAndRender("タスクを追加しました")) return;
  delete form.dataset.pendingTaskId;
  form.reset();
  $("#quickAddDialog").close();
}

function readPlannerNotes(notes) {
  if (!String(notes || "").startsWith(PLANNER_PREFIX)) return { legacyNotes: String(notes || ""), plan: {} };
  try {
    const data = JSON.parse(notes.slice(PLANNER_PREFIX.length));
    if (!data || Array.isArray(data) || typeof data !== "object" || !data.plan || Array.isArray(data.plan) || typeof data.plan !== "object") throw new Error();
    return data;
  } catch {
    throw new Error("プランの保存データを確認できません。元のメモを保持しています。");
  }
}

function plannerWeek(date) {
  return addDays(date, -((parseDate(date).getDay() + 6) % 7));
}

function plannerFormValues(form) {
  const input = Object.fromEntries(["projectId", "name", "purpose", "annual", "monthly", "weekly", ...plannerFields].map((key) => [key, form.elements[key].value]));
  input.inToday = form.elements.inToday.checked;
  return input;
}

function savePlannerPlan(input) {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("目的名を入力してください");
  let project = state.projects.find((item) => item.id === input.projectId);
  if (input.projectId && !project) throw new Error("目的が見つかりません。選び直してください。");
  const envelope = readPlannerNotes(project?.notes);
  const plan = { ...envelope.plan };
  plannerFields.forEach((key) => { plan[key] = String(input[key] || ""); });
  plan.annualGoals = { ...plan.annualGoals, [state.selectedDate.slice(0, 4)]: String(input.annual || "") };
  plan.monthlyGoals = { ...plan.monthlyGoals, [monthKey(state.selectedDate)]: String(input.monthly || "") };
  plan.weeklyGoals = { ...plan.weeklyGoals, [plannerWeek(state.selectedDate)]: String(input.weekly || "") };
  plan.inToday = Boolean(input.inToday);
  const notes = PLANNER_PREFIX + JSON.stringify({ ...envelope, plan });
  if (notes.length > 45000) throw new Error("プランが保存上限に近づいています。文章を短くしてください。");
  if (!project) {
    project = normalizeProject({ id: uid("project"), name, startDate: state.selectedDate, color: "#0f766e" });
    state.projects.push(project);
  }
  Object.assign(project, { name, purpose: String(input.purpose || ""), notes });
  return project;
}

function createPlannerAction(project) {
  const envelope = readPlannerNotes(project.notes);
  const plan = envelope.plan;
  const title = String(plan.firstAction || "").trim();
  if (!title) throw new Error("次の小さな一歩を入力してください");
  // Keep retries idempotent, including after reload or a failed cloud save.
  let task = findTask(plan.actionTaskId);
  if (!task || task.projectId !== project.id || plan.actionTitle !== title) {
    task = quickEntry({ title, projectId: project.id, quadrant: "q2", estimateMinutes: 5, inToday: plan.inToday });
    task.nextAction = title;
    task.dueDate = normalizeDate(plan.dueDate) || "";
    task.notes = [project.purpose, plan.decision, plan.ifThen].filter(Boolean).join("\n");
    plan.actionTaskId = task.id;
    plan.actionTitle = title;
    project.notes = PLANNER_PREFIX + JSON.stringify(envelope);
  }
  if (plan.inToday) setTaskFocus(task, state.selectedDate, true);
  return task;
}

function handlePlannerSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    if (event.submitter?.value === "action" && !form.elements.firstAction.value.trim()) {
      form.elements.firstAction.focus();
      throw new Error("次の小さな一歩を入力してください");
    }
    const project = savePlannerPlan(plannerFormValues(form));
    plannerProjectId = project.id;
    plannerSelectionInitialized = true;
    uiConfig.plannerProjectId = project.id;
    saveUiConfig();
    form.elements.projectId.value = project.id;
    const task = event.submitter?.value === "action" ? createPlannerAction(project) : null;
    if (saveAndRender(task ? "第2象限のアクションを保存しました" : "プランを保存しました")) {
      $("#plannerSaveStatus").textContent = "端末保存済み";
    }
  } catch (error) {
    $("#plannerSaveStatus").textContent = error.message;
  }
}

function renderPlanner() {
  const form = $("#plannerForm");
  if (!plannerSelectionInitialized && hasStoredState && state.projects.length && !form.elements.name.value) {
    plannerProjectId = initialPlannerProjectId(state.projects, uiConfig.plannerProjectId);
    plannerSelectionInitialized = true;
  }
  const project = state.projects.find((item) => item.id === plannerProjectId);
  const select = $("#plannerProject");
  select.innerHTML = `<option value="">新しい目的</option>${state.projects.map((item) => `<option value="${escapeAttr(item.id)}">${escapeHtml(item.name)}</option>`).join("")}`;
  select.value = project?.id || "";
  $("#plannerMonthLabel").textContent = `${formatMonthLabel(monthKey(state.selectedDate))}の目標`;
  $("#plannerWeekLabel").textContent = `${formatMonthDay(plannerWeek(state.selectedDate))}からの週の目標`;
  $("#plannerLegacyNotes").hidden = true;
  if (project) {
    try {
      const { plan, legacyNotes } = readPlannerNotes(project.notes);
      $("#plannerLegacyText").textContent = String(legacyNotes || "");
      $("#plannerLegacyNotes").hidden = !legacyNotes;
      const values = { projectId: project.id, name: project.name, purpose: project.purpose, ...Object.fromEntries(plannerFields.map((key) => [key, plan[key] || ""])),
        annual: plan.annualGoals?.[state.selectedDate.slice(0, 4)] || "",
        monthly: plan.monthlyGoals?.[monthKey(state.selectedDate)] || "", weekly: plan.weeklyGoals?.[plannerWeek(state.selectedDate)] || "" };
      Object.entries(values).forEach(([key, value]) => setValueIfNotFocused(`#plannerForm [name='${key}']`, value));
      form.elements.inToday.checked = plan.inToday !== false;
    } catch (error) {
      form.elements.projectId.value = project.id;
      $("#plannerSaveStatus").textContent = error.message;
    }
  }
  $("[data-action='plan-gantt']").disabled = !project;
  const tasks = project ? state.tasks.filter((task) => task.projectId === project.id).sort(sortTasksByOrder) : [];
  $("#plannerTasks").innerHTML = tasks.length ? tasks.map((task) => renderTaskCard(task)).join("") : `<p class="empty-state">まだアクションがありません</p>`;
  const goals = state.projects.flatMap((item) => {
    try {
      const { plan } = readPlannerNotes(item.notes);
      const monthly = plan.monthlyGoals?.[monthKey(state.selectedDate)];
      const weekly = plan.weeklyGoals?.[plannerWeek(state.selectedDate)];
      return monthly || weekly ? [{ project: item, monthly, weekly }] : [];
    } catch { return []; }
  });
  $("#plannerTodayGoals").hidden = !goals.length;
  $("#plannerTodayGoalList").innerHTML = goals.map(({project: item, monthly, weekly}) => `<div class="planner-goal-row"><div><strong>${escapeHtml(item.name)}</strong>${monthly ? `<p><span>今月</span>${escapeHtml(monthly)}</p>` : ""}${weekly ? `<p><span>今週</span>${escapeHtml(weekly)}</p>` : ""}</div><button class="icon-only" type="button" data-action="open-plan" data-id="${escapeAttr(item.id)}" title="${escapeAttr(item.name)}のプランを開く" aria-label="${escapeAttr(item.name)}のプランを開く"><i data-lucide="arrow-up-right"></i></button></div>`).join("");
  renderPlannerHistory();
}

function initialPlannerProjectId(projects, preferredId) {
  return (projects.find((project) => project.id === preferredId) ||
    projects.find((project) => String(project.notes || "").startsWith(PLANNER_PREFIX)) || projects[0])?.id || "";
}

function plannerSavedRecords() {
  const records = [];
  for (const [month, text] of Object.entries(state.monthlyGoals)) {
    if (validHistoryMonth(month) && String(text).trim()) records.push({ date: `${month}-01`, month, type: "月間目標", title: "全体の月間目標", text: String(text) });
  }
  const reviewLabels = { mainGoal: "最重要目標", reviewDone: "できたこと", reviewGap: "計画との差", reviewNext: "次への改善" };
  for (const [date, review] of Object.entries(state.dailyReviews)) {
    if (!validHistoryDate(date) || !review || typeof review !== "object") continue;
    for (const [key, label] of Object.entries(reviewLabels)) {
      if (String(review[key] || "").trim()) records.push({ date, month: monthKey(date), type: "日次記録", title: `${formatMonthDay(date)} ${label}`, text: String(review[key]) });
    }
  }
  for (const project of state.projects) {
    try {
      const { plan } = readPlannerNotes(project.notes);
      for (const [key, type] of [["annualGoals", "年間目標"], ["monthlyGoals", "月間目標"], ["weeklyGoals", "週間目標"]]) {
        const entries = plan[key];
        if (!entries || Array.isArray(entries) || typeof entries !== "object") continue;
        for (const [period, text] of Object.entries(entries)) {
          const date = key === "annualGoals" ? `${period}-01-01` : key === "monthlyGoals" ? `${period}-01` : period;
          if (!validHistoryDate(date) || !String(text || "").trim()) continue;
          records.push({ date, month: key === "annualGoals" ? `${period}年` : monthKey(date), type, title: project.name, text: String(text), projectId: project.id });
        }
      }
    } catch { /* A malformed project must not hide unrelated historical goals. */ }
  }
  return records.sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
}

function renderPlannerHistory() {
  const records = plannerSavedRecords();
  const months = [...new Set(records.map((record) => record.month))];
  if (!months.includes(plannerHistoryMonth)) plannerHistoryMonth = months[0] || "";
  $("#plannerHistoryCount").textContent = `${records.length}件`;
  $("#plannerHistoryMonth").innerHTML = months.length ? months.map((month) => `<option value="${escapeAttr(month)}">${month.endsWith("年") ? escapeHtml(month) : formatMonthLabel(month)}</option>`).join("") : `<option value="">記録なし</option>`;
  $("#plannerHistoryMonth").value = plannerHistoryMonth;
  $("#plannerHistoryMonth").disabled = !months.length;
  $("#plannerHistoryRecords").innerHTML = records.filter((record) => record.month === plannerHistoryMonth).map((record) => `<article class="planner-history-record"><span>${record.type}</span><strong>${escapeHtml(record.title)}</strong><p>${escapeHtml(record.text)}</p></article>`).join("") || `<p class="empty-state">保存済みの目標・振り返りはまだありません</p>`;
}

function startQuest(id) {
  if (id === "routine") {
    const target = $("#routineList input:not(:checked)") || $("[data-action='toggle-routine-form']");
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    target?.focus({ preventScroll: true });
    return;
  }
  const task = getFocusTasks().find((item) => item.status !== "保留" && (id !== "future" || item.quadrant === "q2"));
  if (task) chooseNextTask(task.id);
  else {
    setEntryMode("existing");
    $("#todayQuadrantPicker").value = id === "future" ? "q2" : "q1";
    renderTodayTaskPicker();
    $("#todayTaskPickerForm").scrollIntoView({ block: "center", behavior: "smooth" });
    $("#todayTaskPicker").focus({ preventScroll: true });
  }
}

function loadSprint() {
  try {
    const saved = JSON.parse(localStorage.getItem(SPRINT_KEY) || "null");
    if (!saved || typeof saved.taskId !== "string" || ![2, 5, 15, 25].includes(saved.minutes)
      || !["running", "paused", "finished"].includes(saved.status)
      || !Number.isFinite(saved.remaining) || saved.remaining < 0 || saved.remaining > saved.minutes * 60000
      || !Number.isFinite(saved.endsAt) || saved.endsAt > Date.now() + saved.minutes * 60000) return null;
    return saved;
  } catch { return null; }
}

function persistSprint() {
  try {
    if (sprint) localStorage.setItem(SPRINT_KEY, JSON.stringify(sprint));
    else localStorage.removeItem(SPRINT_KEY);
  } catch { showNotice("タイマーはこの画面でのみ動作します。端末に記録できませんでした"); }
}

function sprintRemaining(now = Date.now()) {
  return sprint ? Math.max(0, sprint.status === "running" ? sprint.endsAt - now : sprint.remaining) : 0;
}

function startSprint() {
  if (sprint?.status === "running") return;
  if (sprint?.status === "paused") {
    sprint.endsAt = Date.now() + sprint.remaining;
    sprint.status = "running";
  } else {
    const task = getNextTask();
    if (!task || state.selectedDate !== todayISO()) return;
    const minutes = Number($("#sprintDuration").value);
    if (![2, 5, 15, 25].includes(minutes)) return;
    if (!flushPendingSave()) return;
    const previous = { status: task.status, completedAt: task.completedAt };
    task.status = "進行中";
    task.completedAt = "";
    if (!saveAndRender()) { Object.assign(task, previous); render(); return; }
    sprint = { taskId: task.id, minutes, remaining: minutes * 60000, endsAt: Date.now() + minutes * 60000, status: "running" };
  }
  persistSprint();
  renderSprint();
  $("#sprintAnnouncement").textContent = "集中タイマーを開始しました";
}

function pauseSprint() {
  if (sprint?.status !== "running") return;
  sprint.remaining = sprintRemaining();
  sprint.status = sprint.remaining ? "paused" : "finished";
  persistSprint();
  renderSprint();
}

function updateSprint() {
  if (!sprint) return;
  const task = findTask(sprint.taskId);
  if (!task || task.status === "完了") {
    sprint = null;
    persistSprint();
    renderSprint();
    return;
  }
  if (sprint.status === "running" && sprintRemaining() === 0) {
    sprint.status = "finished";
    sprint.remaining = 0;
    persistSprint();
    $("#sprintAnnouncement").textContent = "集中時間が終了しました。ひと息つきましょう。タスクの完了は自分で選べます。";
    renderSprint();
  }
  const seconds = Math.ceil(sprintRemaining() / 1000);
  $("#sprintClock").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function renderSprint() {
  if (typeof renderRouteBoard === "function") renderRouteBoard();
  const selected = getNextTask();
  const task = sprint ? findTask(sprint.taskId) : selected;
  const running = sprint?.status === "running";
  const paused = sprint?.status === "paused";
  const finished = sprint?.status === "finished";
  $("#sprintLabel").textContent = running ? "集中タイム" : paused ? "ひと休み中" : finished ? "一区切り。ひと息つきましょう" : "小さく始める";
  $("#sprintTask").textContent = task?.title || "今やる1件を選ぶ";
  const duration = $("#sprintDuration");
  if (sprint && !finished) duration.value = String(sprint.minutes);
  duration.disabled = Boolean(sprint && !finished);
  const start = $("#sprintStart");
  start.hidden = running;
  start.disabled = paused ? !task || task.status === "完了" : !selected || state.selectedDate !== todayISO();
  start.innerHTML = `<i data-lucide="play"></i><span>${paused ? "再開" : finished ? "もう1セット" : "集中を始める"}</span>`;
  $("#sprintPause").hidden = !running;
  $("#sprintReset").hidden = !sprint;
  $("#sprintFinishTask").hidden = !(finished && task && task.status !== "完了" && state.selectedDate === todayISO());
  const seconds = Math.ceil(sprint ? sprintRemaining() / 1000 : Number(duration.value || 5) * 60);
  $("#sprintClock").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  refreshIcons();
}

function renderTodayAddButton(task) {
  const added = isFocusTask(task, state.selectedDate);
  return `<button type="button" data-action="add-to-today" data-id="${escapeAttr(task.id)}" title="${added ? "今日に追加済み" : "今日へ追加"}" aria-label="${added ? "今日に追加済み" : "今日へ追加"}" ${added ? "disabled" : ""}><i data-lucide="${added ? "calendar-check" : "calendar-plus"}"></i></button>`;
}

function executionContent(task, compact = false) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const running = task.status === "進行中";
  return `<div class="execution-copy">
    <div class="execution-label"><span class="${running ? "is-running" : ""}"></span>${running ? "取り組み中" : "次に取り組む"}<span class="execution-quadrant">${quadrantLabel(task.quadrant)}</span></div>
    <h3>${escapeHtml(task.title)}</h3>
    <div class="execution-meta">${escapeHtml(project?.name || "目的なし")} · ${taskDeadlineLabel(task)} · ${task.estimateMinutes ? `見積 ${formatDuration(task.estimateMinutes)}` : "時間未定"}</div>
    <label class="field next-action-field"><span>次の一歩</span><input type="text" data-next-action="${escapeAttr(task.id)}" value="${escapeAttr(task.nextAction || "")}" placeholder="例：資料を開いて、見出しを1つ書く" /></label>
  </div>
  <div class="execution-actions">
    ${running ? `<button class="ghost-btn" type="button" data-action="pause-task" data-id="${escapeAttr(task.id)}"><i data-lucide="pause"></i><span>いったん保留</span></button>` : `<button class="primary-btn" type="button" data-action="start-task" data-id="${escapeAttr(task.id)}"><i data-lucide="play"></i><span>取りかかる</span></button>`}
    <button class="${running ? "primary-btn" : "ghost-btn"}" type="button" data-action="complete-task" data-id="${escapeAttr(task.id)}"><i data-lucide="check"></i><span>完了</span></button>
    ${compact ? "" : `<button class="icon-only" type="button" data-action="open-execution" title="この1件に集中" aria-label="この1件に集中"><i data-lucide="maximize-2"></i></button>`}
  </div>`;
}

function renderExecutionPanel() {
  const root = $("#executionPanel");
  const task = getNextTask();
  const pending = getFocusTasks();
  const done = completedTasksForDate();
  root.classList.toggle("is-running", task?.status === "進行中");
  root.innerHTML = task ? executionContent(task) : `<div class="execution-empty"><i data-lucide="${done.length && !pending.length ? "circle-check" : "crosshair"}"></i><div><h3>${pending.length ? "残りのタスクは保留中です" : done.length ? "今日の予定を完了しました" : "今日、前に進めることを決める"}</h3><span>${pending.length ? `保留 ${pending.length}件` : done.length ? `${done.length}件、前進しました` : "今やる1件"}</span></div></div><button class="ghost-btn" type="button" data-action="${pending.length ? "choose-next" : "pick-quadrant"}" data-id="${pending.length ? escapeAttr(pending[0].id) : "q1"}">${pending.length ? "保留中のタスクを再開" : "タスクを選ぶ"}</button>`;
}

function renderExecutionDialog() {
  if (!$("#executionDialog").open) return;
  const task = getNextTask();
  $("#executionDialogContent").innerHTML = task ? executionContent(task, true) : `<div class="empty">${getFocusTasks().length ? "残りのタスクは保留中です" : "今日の予定を完了しました"}</div><button class="ghost-btn" type="button" data-action="close-execution">一覧へ戻る</button>`;
}

function renderCompletedTasks() {
  const tasks = completedTasksForDate();
  $("#completedSummary").textContent = `今日完了したタスク ${tasks.length}件`;
  $("#completedTaskList").innerHTML = tasks.length ? tasks.map((task) => `<article class="completed-row"><i data-lucide="circle-check"></i><span>${escapeHtml(task.title)}</span><button class="icon-only" type="button" data-action="reopen-task" data-id="${escapeAttr(task.id)}" title="未完了に戻す" aria-label="${escapeAttr(task.title)}を未完了に戻す"><i data-lucide="undo-2"></i></button></article>`).join("") : `<div class="focus-group-empty">まだ完了したタスクはありません</div>`;
}

function setEntryMode(mode) {
  $("#todayLists").open = true;
  const existing = mode === "existing";
  $("#quickTaskForm").hidden = existing;
  $("#todayTaskPickerForm").hidden = !existing;
  $$("[data-action='entry-mode']").forEach((button) => {
    const active = button.dataset.id === (existing ? "existing" : "new");
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $(existing ? "#todayTaskSearch" : "#quickTaskTitle").focus();
}

function showNotice(message, undo = null) {
  clearTimeout(noticeTimer);
  undoAction = undo;
  $("#actionNoticeText").textContent = message;
  $("#actionNotice [data-action='undo']").hidden = !undo;
  $("#actionNotice").hidden = false;
  if (!undo) noticeTimer = setTimeout(() => { $("#actionNotice").hidden = true; }, 6000);
  refreshIcons();
}

function checkDateRollover() {
  const date = todayISO();
  if (calendarDate === date || document.querySelector("dialog[open]") || document.activeElement?.matches("input, textarea, select")) return;
  if (state.selectedDate === calendarDate) {
    flushPendingSave();
    state.selectedDate = date;
    if (!gasConfig.autoSync && organizeToday()) saveAndRender();
    else render();
  }
  calendarDate = date;
}

function focusTaskGroup(task) {
  return ["q1", "q2"].includes(task?.quadrant) ? task.quadrant : "other";
}

function focusTaskGroupLabel(group) {
  if (group === "q1") return "第1象限";
  if (group === "q2") return "第2象限";
  return "その他";
}

function getFocusTaskGroupTasks(group, date = state.selectedDate) {
  return getFocusTasks(date).filter((task) => focusTaskGroup(task) === group);
}

function isFocusTask(task, date) {
  if (task.status === "完了") return false;
  return isQuadrantTask(task) && hasFocusOnOrBefore(task, date);
}

function isCarriedFocusTask(task, date) {
  return isFocusTask(task, date) && !isDirectFocusTask(task, date);
}

function isDirectFocusTask(task, date) {
  return Array.isArray(task.focusDates) && task.focusDates.includes(date);
}

function hasFocusOnOrBefore(task, date) {
  const activeDate = latestDateOnOrBefore(task.focusDates, date);
  if (!activeDate) return false;
  const dismissedDate = latestDateOnOrBefore(task.focusDismissedDates, date);
  return !dismissedDate || dismissedDate < activeDate;
}

function focusDatesForSheet(task, baseDate) {
  const focusDates = normalizeDateList(task.focusDates);
  if (isFocusTask(task, baseDate)) return uniqueDates([...focusDates, baseDate]);
  return focusDates;
}

function latestDateOnOrBefore(values, date) {
  return normalizeDateList(values)
    .filter((value) => value <= date)
    .at(-1) || "";
}

function isQuadrantTask(task) {
  return Object.prototype.hasOwnProperty.call(quadrantMeta, task.quadrant);
}

function sortTasks(a, b) {
  const priority = { A: 0, B: 1, C: 2 };
  return (
    (priority[a.priority] ?? 3) - (priority[b.priority] ?? 3) ||
    String(a.dueDate || "9999-12-31").localeCompare(String(b.dueDate || "9999-12-31")) ||
    String(a.title).localeCompare(String(b.title), "ja")
  );
}

function groupTasksByProject(tasks, projectsToShow = state.projects, filter = "all") {
  const byProject = new Map();
  projectsToShow.forEach((project) => byProject.set(project.id, []));
  tasks.forEach((task) => {
    const key = task.projectId || "";
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(task);
  });
  return Array.from(byProject.entries())
    .filter(([projectId, items]) => filter === "all" || projectId === filter || items.length)
    .map(([projectId, items]) => ({
      project: state.projects.find((project) => project.id === projectId),
      tasks: items,
    }));
}

function currentProjectIdForNewTask() {
  const filter = $("#projectFilter")?.value;
  if (activeView === "gantt" && filter && filter !== "all") return filter;
  return $("#quickTaskForm")?.elements.projectId.value || state.projects[0]?.id || "";
}

function getReview(date) {
  state.dailyReviews[date] ||= {
    mainGoal: "",
    reviewDone: "",
    reviewGap: "",
    reviewNext: "",
  };
  return state.dailyReviews[date];
}

function getMonthlyGoal(month = monthKey(state.selectedDate)) {
  return String(state.monthlyGoals[month] || "");
}

function setMonthlyGoal(date, value) {
  const month = monthKey(date);
  const goal = String(value || "").trim();
  if (goal) {
    state.monthlyGoals[month] = goal;
  } else {
    delete state.monthlyGoals[month];
  }
}

function getRoutineLog(date) {
  state.routineLog[date] ||= {};
  return state.routineLog[date];
}

function setRoutineDone(routineId, date, done) {
  const dateLog = getRoutineLog(date);
  if (done) dateLog[routineId] = "完了";
  else delete dateLog[routineId];
}

function isRoutineDone(routineId, date) {
  return state.routineLog[date]?.[routineId] === "完了";
}

function computeStreak(routineId, fromDate) {
  let cursor = fromDate;
  let count = 0;
  while (isRoutineDone(routineId, cursor)) {
    count += 1;
    cursor = addDays(cursor, -1);
  }
  return count;
}

function computeRoutineStats(routineId, fromDate) {
  const doneDates = routineDoneDates(routineId);
  return {
    currentStreak: computeStreak(routineId, fromDate),
    bestStreak: computeBestStreak(doneDates),
    done7: countRoutineDoneInWindow(routineId, fromDate, 7),
    done30: countRoutineDoneInWindow(routineId, fromDate, 30),
    totalDone: doneDates.length,
  };
}

function routineDoneDates(routineId) {
  return Object.keys(state.routineLog)
    .filter((date) => normalizeDate(date) && isRoutineDone(routineId, date))
    .sort();
}

function computeBestStreak(doneDates) {
  let best = 0;
  let run = 0;
  let previous = "";

  doneDates.forEach((date) => {
    run = previous && date === addDays(previous, 1) ? run + 1 : 1;
    best = Math.max(best, run);
    previous = date;
  });

  return best;
}

function countRoutineDoneInWindow(routineId, fromDate, days) {
  return dateWindow(fromDate, days).filter((date) => isRoutineDone(routineId, date)).length;
}

function dateWindow(fromDate, days) {
  return Array.from({ length: days }, (_, index) => addDays(fromDate, index - days + 1));
}

function findTask(id) {
  return state.tasks.find((task) => task.id === id);
}

function findRoutine(id) {
  return state.routines.find((routine) => routine.id === id);
}

function sortedQuadrantTasks(quadrant, showDone = false) {
  return state.tasks
    .filter((task) => task.quadrant === quadrant && (showDone || task.status !== "完了"))
    .sort(sortTasksByOrder);
}

function sortTasksByOrder(a, b) {
  return Number(a.order ?? 0) - Number(b.order ?? 0) || sortTasks(a, b);
}

function focusTaskOrderValue(taskId, date) {
  const todayOrder = state.focusTaskOrders?.[date]?.[taskId];
  if (hasOrder(todayOrder)) return Number(todayOrder);
  const orderDate = latestFocusTaskOrderDate(taskId, date);
  if (!orderDate) return Number.MAX_SAFE_INTEGER;
  const order = state.focusTaskOrders?.[orderDate]?.[taskId];
  return hasOrder(order) ? Number(order) : Number.MAX_SAFE_INTEGER;
}

function latestFocusTaskOrderDate(taskId, date) {
  return Object.keys(state.focusTaskOrders || {})
    .filter((orderDate) => orderDate <= date && hasOrder(state.focusTaskOrders[orderDate]?.[taskId]))
    .sort()
    .at(-1) || "";
}

function appendFocusTaskOrder(task, date) {
  const tasks = getFocusTasks(date).filter((item) => item.id !== task.id);
  tasks.push(task);
  applyFocusTaskOrder(date, tasks);
}

function applyFocusTaskOrder(date, orderedTasks) {
  const normalizedDate = normalizeDate(date);
  if (!normalizedDate) return;
  state.focusTaskOrders ||= {};
  state.focusTaskOrders[normalizedDate] = Object.fromEntries(
    orderedTasks.map((task, index) => [task.id, index]),
  );
}

function applyFocusTaskGroupOrder(date, group, orderedGroupTasks) {
  const allTasks = getFocusTasks(date);
  const groupTaskIds = new Set(allTasks.filter((task) => focusTaskGroup(task) === group).map((task) => task.id));
  let groupIndex = 0;
  const nextOrder = allTasks.map((task) => (groupTaskIds.has(task.id) ? orderedGroupTasks[groupIndex++] : task));
  applyFocusTaskOrder(date, nextOrder);
  getReview(date).priorityMode = "manual";
}

function applyTaskOrder(orderedTasks) {
  orderedTasks.forEach((task, index) => {
    task.order = index;
  });
}

function nextTaskOrder(quadrant = "") {
  const sameQuadrant = state.tasks.filter((task) => !quadrant || task.quadrant === quadrant);
  return sameQuadrant.reduce((max, task) => Math.max(max, Number(task.order ?? -1)), -1) + 1;
}

function deleteRoutine(id) {
  state.routines = state.routines.filter((routine) => routine.id !== id);
  Object.values(state.routineLog).forEach((dayLog) => delete dayLog[id]);
  applyRoutineOrder(sortedRoutines());
  saveAndRender("日課を削除しました");
}

function sortedRoutines() {
  return state.routines.slice().sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.title).localeCompare(String(b.title), "ja"));
}

function applyRoutineOrder(orderedRoutines) {
  const orderById = new Map(orderedRoutines.map((routine, index) => [routine.id, index]));
  state.routines.forEach((routine) => {
    routine.order = orderById.get(routine.id) ?? routine.order ?? 0;
  });
}

function nextRoutineOrder() {
  return state.routines.reduce((max, routine) => Math.max(max, Number(routine.order || 0)), -1) + 1;
}

function quadrantFromBooleans(important, urgent) {
  if (important && urgent) return "q1";
  if (important && !urgent) return "q2";
  if (!important && urgent) return "q3";
  return "q4";
}

function quadrantLabel(key) {
  const meta = quadrantMeta[key] || quadrantMeta.q2;
  return `${meta.label} ${meta.text}`;
}

function quadrantFromLabel(label, important, urgent) {
  const value = String(label || "");
  if (value.includes("第1")) return "q1";
  if (value.includes("第2")) return "q2";
  if (value.includes("第3")) return "q3";
  if (value.includes("第4")) return "q4";
  return quadrantFromBooleans(important, urgent);
}

function progressPct(task) {
  return Math.max(0, Math.min(100, Math.round(Number(task.progress || 0) * 100)));
}

function saveAndRender(status = "保存済み", options = {}) {
  const saved = saveState(status, options);
  render();
  if (saved && status !== "保存済み") showNotice(status);
  return saved;
}

function scheduleSave() {
  $("#saveStatus").textContent = "保存中";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saveState("保存済み"); }, 280);
}

function flushPendingSave() {
  if (!saveTimer) return true;
  clearTimeout(saveTimer);
  saveTimer = null;
  return saveState("保存済み");
}

function saveState(status = "保存済み", { scheduleCloud = true, savedAt = "", syncedAt = "" } = {}) {
  const localSavedAt = savedAt || new Date().toISOString();
  try {
    if (scheduleCloud && state.trade?.level === 2) {
      state.trade = tradeAutoDeliver(state.trade, executionRecords());
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    hasStoredState = true;
    gasConfig.lastLocalSaveAt = localSavedAt;
    if (syncedAt) gasConfig.lastSyncAt = syncedAt;
    saveGasConfig();
    $("#saveStatus").textContent = syncedAt ? "スプレッドシート同期済み" : gasConfig.autoSync && getGasConnectionMode() ? "端末保存済み / 同期待ち" : "端末に保存済み";
    if (activeView === "planner" && plannerProjectId) $("#plannerSaveStatus").textContent = $("#saveStatus").textContent;
    if (scheduleCloud) scheduleGasAutoSave();
    return true;
  } catch (error) {
    $("#saveStatus").textContent = "端末への保存に失敗";
    if (activeView === "planner") $("#plannerSaveStatus").textContent = "端末への保存に失敗";
    showNotice("保存できませんでした。連携メニューから「表に保存」でバックアップしてください");
    return false;
  }
}

function setSelectedDateToToday() {
  state.selectedDate = todayISO();
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      hasStoredState = true;
      return normalizeState(JSON.parse(raw));
    }
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
  return normalizeState(defaultState());
}

function defaultState() {
  const today = todayISO();
  const projects = [
    {
      id: "proj-life",
      name: "自己実現基盤",
      purpose: "理想の1日を安定して回す",
      color: "#0f766e",
      startDate: addDays(today, -6),
      endDate: addDays(today, 84),
      status: "進行中",
      notes: "",
    },
    {
      id: "proj-business",
      name: "事業づくり",
      purpose: "価値提供の仕組みを形にする",
      color: "#2563eb",
      startDate: today,
      endDate: addDays(today, 146),
      status: "進行中",
      notes: "",
    },
    {
      id: "proj-health",
      name: "健康・体力",
      purpose: "集中できる身体を整える",
      color: "#16a34a",
      startDate: addDays(today, -6),
      endDate: addDays(today, 56),
      status: "進行中",
      notes: "",
    },
  ];

  return {
    selectedDate: today,
    projects,
    tasks: [
      makeTask("今日の最重要目標を決める", "proj-life", true, false, "A", today, today, 20, 0.35, "朝に今日の勝ち筋を1つ決める"),
      makeTask("見込み客リストを整える", "proj-business", true, true, "A", today, addDays(today, 1), 90, 0.1, "候補を30件に絞る"),
      makeTask("週次レビューの時間を確保する", "proj-life", true, false, "A", addDays(today, 2), addDays(today, 5), 45, 0, "日曜夜に固定"),
      makeTask("不要な通知を整理する", "proj-life", false, true, "B", today, addDays(today, 3), 30, 0, "集中を乱す通知だけ止める"),
      makeTask("SNS閲覧の制限ルールを決める", "proj-life", false, false, "C", today, addDays(today, 7), 15, 0, "やめる/短時間で終える候補"),
      makeTask("健康習慣メニューを作る", "proj-health", true, false, "A", addDays(today, 1), addDays(today, 11), 60, 0.25, "運動・睡眠・食事の最小セット"),
      makeTask("商品アイデアを1枚にまとめる", "proj-business", true, false, "A", addDays(today, 7), addDays(today, 17), 120, 0, "誰のどんな進歩に効くかを書く"),
      makeTask("初回ヒアリングの質問を作る", "proj-business", true, true, "A", addDays(today, 1), addDays(today, 8), 75, 0, "目的・現状・制約・理想状態"),
    ],
    routines: [
      makeRoutine("起床後の水分補給", "健康・体力", 3, 0),
      makeRoutine("朝の自己宣言を読む", "自己実現基盤", 5, 1),
      makeRoutine("30分運動", "健康・体力", 30, 2),
      makeRoutine("15分振り返り", "自己実現基盤", 15, 3),
      makeRoutine("就寝前スマホオフ", "健康・体力", 10, 4),
    ],
    routineLog: {},
    focusTaskOrders: {},
    monthlyGoals: {},
    trade: normalizeTrade(),
    dailyReviews: {
      [today]: {
        mainGoal: "",
        reviewDone: "",
        reviewGap: "",
        reviewNext: "",
      },
    },
  };
}

function makeTask(title, projectId, important, urgent, priority, startDate, dueDate, estimateMinutes, progress, notes) {
  return {
    id: uid("task"),
    title,
    projectId,
    quadrant: quadrantFromBooleans(important, urgent),
    important,
    urgent,
    status: progress > 0 ? "進行中" : "未着手",
    priority,
    startDate,
    dueDate,
    estimateMinutes,
    progress,
    notes,
    createdAt: todayISO(),
    completedAt: "",
    focusDates: [],
    focusDismissedDates: [],
    order: null,
  };
}

function makeRoutine(title, area, estimateMinutes, order = 0) {
  return {
    id: uid("routine"),
    title,
    area,
    estimateMinutes,
    createdAt: todayISO(),
    order,
  };
}

function normalizeTrade(value) {
  const delivered = [...new Set((Array.isArray(value?.delivered) ? value.delivered : [])
    .filter(key => typeof key === "string" && /^(task|routine):.+/.test(key)))].sort();
  const level = [1,2].includes(value?.level) ? value.level : 0;
  const buildings = (Array.isArray(value?.buildings) ? value.buildings : []).filter(b => b === "bakery" || b === "garden");
  return { delivered, level, buildings };
}

function tradeQueue(trade, records) {
  const known = new Set(trade.delivered), queue = [];
  for (const {key,date} of records.slice().reverse()) {
    if (!date || !key || known.has(key)) continue;
    known.add(key); queue.push(key);
  }
  return queue;
}

function tradeAutoDeliver(trade, records) {
  const queue = tradeQueue(trade, records);
  return queue.length ? {...trade, delivered:[...trade.delivered,...queue].sort()} : trade;
}

function tradeCoins(trade) {
  return trade.delivered.length * 3 - [0,6,24][trade.level] - trade.buildings.length * 12;
}

function tradeAction(previous, records, action) {
  let trade = normalizeTrade(previous);
  if (trade.level === 2) trade = tradeAutoDeliver(trade, records);
  const coins = tradeCoins(trade);
  if (action === "ship" && trade.level < 2) {
    const batch = tradeQueue(trade, records).slice(0,trade.level ? 6 : 2);
    if (batch.length) return {...trade, delivered:[...trade.delivered,...batch].sort()};
  }
  if (action === "cart" && !trade.level && coins >= 6) return {...trade,level:1};
  if (action === "hire" && trade.level === 1 && coins >= 18) return tradeAutoDeliver({...trade,level:2},records);
  if (["bakery","garden"].includes(action) && trade.level === 2 && coins >= 12)
    return {...trade,buildings:[...trade.buildings,action]};
  return null;
}

function normalizeState(input) {
  const fallback = defaultState();
  return {
    selectedDate: normalizeDate(input.selectedDate) || todayISO(),
    projects: Array.isArray(input.projects) ? input.projects.map(normalizeProject).filter(Boolean) : fallback.projects,
    tasks: normalizeTaskOrder(Array.isArray(input.tasks) ? input.tasks.map(normalizeTask).filter(Boolean) : fallback.tasks),
    routines: normalizeRoutineOrder(Array.isArray(input.routines) ? input.routines.map(normalizeRoutine).filter(Boolean) : fallback.routines),
    routineLog: input.routineLog && typeof input.routineLog === "object" ? input.routineLog : {},
    focusTaskOrders: normalizeFocusTaskOrders(input.focusTaskOrders),
    monthlyGoals: normalizeMonthlyGoals(input.monthlyGoals),
    trade: normalizeTrade(input.trade),
    dailyReviews: input.dailyReviews && typeof input.dailyReviews === "object" ? input.dailyReviews : {},
  };
}

function normalizeProject(project) {
  if (!project?.name) return null;
  return {
    id: String(project.id || uid("project")),
    name: String(project.name),
    purpose: String(project.purpose || ""),
    color: String(project.color || "#2563eb"),
    startDate: normalizeDate(project.startDate) || "",
    endDate: normalizeDate(project.endDate) || "",
    status: String(project.status || "進行中"),
    notes: String(project.notes || ""),
  };
}

function normalizeTask(task) {
  if (!task?.title) return null;
  const important = parseBoolean(task.important);
  const urgent = parseBoolean(task.urgent);
  const quadrant = task.quadrant || quadrantFromBooleans(important, urgent);
  return {
    id: String(task.id || uid("task")),
    title: String(task.title),
    projectId: String(task.projectId || ""),
    quadrant,
    important: quadrantMeta[quadrant]?.important ?? important,
    urgent: quadrantMeta[quadrant]?.urgent ?? urgent,
    status: String(task.status || "未着手"),
    priority: String(task.priority || "B"),
    startDate: normalizeDate(task.startDate) || "",
    dueDate: normalizeDate(task.dueDate) || "",
    estimateMinutes: Number(task.estimateMinutes || 0),
    progress: parseProgress(task.progress),
    notes: String(task.notes || ""),
    nextAction: String(task.nextAction || ""),
    ...(typeof task.plannerDone === "boolean" ? { plannerDone: task.plannerDone } : {}),
    createdAt: normalizeDate(task.createdAt) || todayISO(),
    completedAt: normalizeDate(task.completedAt) || "",
    focusDates: normalizeDateList(task.focusDates),
    focusDismissedDates: normalizeDateList(task.focusDismissedDates),
    order: hasOrder(task.order) ? Number(task.order) : null,
  };
}

function normalizeTaskOrder(tasks) {
  const groups = new Map();
  tasks.forEach((task, index) => {
    if (!hasOrder(task.order)) task.order = index;
    const key = task.quadrant || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  });

  groups.forEach((group) => {
    group.sort(sortTasksByOrder).forEach((task, index) => {
      task.order = index;
    });
  });

  return tasks;
}

function hasOrder(order) {
  return order !== null && order !== "" && Number.isFinite(Number(order));
}

function normalizeRoutine(routine) {
  if (!routine?.title) return null;
  return {
    id: String(routine.id || uid("routine")),
    title: String(routine.title),
    area: String(routine.area || ""),
    estimateMinutes: Number(routine.estimateMinutes || 0),
    createdAt: normalizeDate(routine.createdAt) || todayISO(),
    order: Number.isFinite(Number(routine.order)) ? Number(routine.order) : null,
  };
}

function normalizeRoutineOrder(routines) {
  return routines
    .map((routine, index) => ({
      ...routine,
      order: Number.isFinite(Number(routine.order)) ? Number(routine.order) : index,
    }))
    .sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.title).localeCompare(String(b.title), "ja"))
    .map((routine, index) => ({ ...routine, order: index }));
}

function normalizeFocusTaskOrders(input) {
  if (!input || typeof input !== "object") return {};

  return Object.fromEntries(
    Object.entries(input)
      .map(([date, value]) => {
        const normalizedDate = normalizeDate(date);
        if (!normalizedDate || !value || typeof value !== "object") return null;
        const orders = Object.entries(value)
          .map(([taskId, order]) => [String(taskId), Number(order)])
          .filter(([taskId, order]) => taskId && Number.isFinite(order))
          .sort((a, b) => a[1] - b[1])
          .map(([taskId], index) => [taskId, index]);
        return orders.length ? [normalizedDate, Object.fromEntries(orders)] : null;
      })
      .filter(Boolean),
  );
}

function normalizeMonthlyGoals(input) {
  if (!input || typeof input !== "object") return {};
  return Object.fromEntries(
    Object.entries(input)
      .map(([month, goal]) => [normalizeMonthKey(month), String(goal || "").trim()])
      .filter(([month, goal]) => month && goal),
  );
}

function exportSpreadsheet() {
  const sheets = buildSheetData();
  const trade = normalizeTrade(state.trade);
  sheets.Trade = [["種類","値"],["level",trade.level],...trade.delivered.map(k=>["delivery",k]),...trade.buildings.map(b=>["building",b])];
  const fileBase = `todo-list-${state.selectedDate}`;
  if (window.XLSX) {
    const workbook = XLSX.utils.book_new();
    Object.entries(sheets).forEach(([name, rows]) => {
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    });
    XLSX.writeFile(workbook, `${fileBase}.xlsx`, { compression: true });
  } else {
    downloadExcelXml(sheets, `${fileBase}.xls`);
  }
  $("#saveStatus").textContent = "表に保存済み";
}

function buildSheetData() {
  return {
    Tasks: [
      ["Task ID", "タスク", "Project ID", "目的 / プロジェクト", "四象限", "重要", "緊急", "ステータス", "優先度", "開始日", "期限", "見積分", "進捗", "今日扱う日", "今日扱い解除日", "並び順", "メモ", "作成日", "完了日", "次の一歩", "手帳完了基準"],
      ...state.tasks.map((task) => {
        const project = state.projects.find((item) => item.id === task.projectId);
        const focusDates = focusDatesForSheet(task, state.selectedDate);
        return [
          task.id,
          task.title,
          task.projectId,
          project?.name || "",
          quadrantLabel(task.quadrant),
          task.important,
          task.urgent,
          task.status,
          task.priority,
          task.startDate,
          task.dueDate,
          task.estimateMinutes,
          task.progress,
          focusDates.join(";"),
          normalizeDateList(task.focusDismissedDates).join(";"),
          task.order,
          task.notes,
          task.createdAt,
          task.completedAt,
          task.nextAction || "",
          typeof task.plannerDone === "boolean" ? String(task.plannerDone) : "",
        ];
      }),
    ],
    FocusTasks: [
      ["日付", "Task ID", "タスク", "Project ID", "目的 / プロジェクト", "四象限", "ステータス", "種別", "並び順"],
      ...buildFocusTaskRows(),
    ],
    Routines: [
      ["Routine ID", "日課", "領域", "見積分", "並び順", "作成日"],
      ...sortedRoutines().map((routine) => [routine.id, routine.title, routine.area, routine.estimateMinutes, routine.order, routine.createdAt]),
    ],
    RoutineLog: [
      ["日付", "Routine ID", "ステータス"],
      ...Object.entries(state.routineLog).flatMap(([date, log]) =>
        Object.entries(log).map(([routineId, status]) => [date, routineId, status]),
      ),
    ],
    RoutineProgress: [
      ["基準日", "Routine ID", "日課", "領域", "見積分", "現在連続日数", "最長連続日数", "直近7日", "直近30日", "合計達成日数", "直近14日完了日", "直近14日状態"],
      ...buildRoutineProgressRows(state.selectedDate),
    ],
    Projects: [
      ["Project ID", "目的 / プロジェクト", "目的", "色", "開始日", "終了日", "ステータス", "メモ"],
      ...state.projects.map((project) => [
        project.id,
        project.name,
        project.purpose,
        project.color,
        project.startDate,
        project.endDate,
        project.status,
        project.notes,
      ]),
    ],
    DailyReview: [
      ["日付", "今日の最重要目標", "できたこと", "計画との差", "明日への改善", "優先順"],
      ...Object.entries(state.dailyReviews).map(([date, review]) => [
        date,
        review.mainGoal || "",
        review.reviewDone || "",
        review.reviewGap || "",
        review.reviewNext || "",
        review.priorityMode === "auto" ? "自動" : review.priorityMode === "manual" ? "手動" : "",
      ]),
    ],
    MonthlyGoals: [
      ["月", "今月の目標"],
      ...Object.entries(state.monthlyGoals)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, goal]) => [month, goal]),
    ],
  };
}

function buildRoutineProgressRows(baseDate) {
  const progressBaseDate = normalizeDate(baseDate) || todayISO();
  return sortedRoutines().map((routine) => {
    const stats = computeRoutineStats(routine.id, progressBaseDate);
    const recentDates = dateWindow(progressBaseDate, 14);
    const doneDates = recentDates.filter((date) => isRoutineDone(routine.id, date));
    const recentStatus = recentDates.map((date) => `${date}:${isRoutineDone(routine.id, date) ? "完了" : "未完了"}`).join(" / ");
    return [
      progressBaseDate,
      routine.id,
      routine.title,
      routine.area,
      routine.estimateMinutes,
      stats.currentStreak,
      stats.bestStreak,
      `${stats.done7} / 7`,
      `${stats.done30} / 30`,
      stats.totalDone,
      doneDates.join(";"),
      recentStatus,
    ];
  });
}

function buildFocusTaskRows() {
  return state.tasks.flatMap((task) => {
    const project = state.projects.find((item) => item.id === task.projectId);
    const base = [
      task.id,
      task.title,
      task.projectId,
      project?.name || "",
      quadrantLabel(task.quadrant),
      task.status,
    ];
    const focusRows = focusDatesForSheet(task, state.selectedDate).map((date) => [
      date,
      ...base,
      isDirectFocusTask(task, date) ? "選択" : "持ち越し",
      focusTaskOrderValue(task.id, date) === Number.MAX_SAFE_INTEGER ? "" : focusTaskOrderValue(task.id, date),
    ]);
    const dismissedRows = normalizeDateList(task.focusDismissedDates).map((date) => [
      date,
      ...base,
      "解除",
      "",
    ]);
    return [...focusRows, ...dismissedRows].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  });
}

async function readSpreadsheet(file) {
  if (file.name.toLowerCase().endsWith(".json")) {
    return normalizeState(JSON.parse(await file.text()));
  }

  let workbookRows;
  if (window.XLSX && !file.name.toLowerCase().endsWith(".xml")) {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
    workbookRows = Object.fromEntries(
      workbook.SheetNames.map((name) => [name, XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: "" })]),
    );
  } else {
    workbookRows = parseExcelXml(await file.text());
  }
  return stateFromWorkbookRows(workbookRows);
}

function stateFromWorkbookRows(workbookRows) {
  const projectRows = rowsByName(workbookRows, ["Projects", "プロジェクト"]);
  const taskRows = rowsByName(workbookRows, ["Tasks", "タスク"]);
  const focusTaskRows = rowsByName(workbookRows, ["FocusTasks", "今日扱うタスク"]);
  const routineRows = rowsByName(workbookRows, ["Routines", "日課"]);
  const routineLogRows = rowsByName(workbookRows, ["RoutineLog", "日課ログ"]);
  const reviewRows = rowsByName(workbookRows, ["DailyReview", "日次レビュー"]);
  const monthlyGoalRows = rowsByName(workbookRows, ["MonthlyGoals", "月間目標"]);
  const tradeRows = objectsFromRows(rowsByName(workbookRows, ["Trade"]));

  const projects = objectsFromRows(projectRows)
    .map((row) =>
      normalizeProject({
        id: row["Project ID"],
        name: row["目的 / プロジェクト"],
        purpose: row["目的"],
        color: row["色"],
        startDate: row["開始日"],
        endDate: row["終了日"],
        status: row["ステータス"],
        notes: row["メモ"],
      }),
    )
    .filter(Boolean);

  const projectIdByName = new Map(projects.map((project) => [project.name, project.id]));

  const tasks = objectsFromRows(taskRows)
    .map((row) => {
      const important = parseBoolean(row["重要"]);
      const urgent = parseBoolean(row["緊急"]);
      const quadrant = quadrantFromLabel(row["四象限"], important, urgent);
      return normalizeTask({
        id: row["Task ID"],
        title: row["タスク"],
        projectId: row["Project ID"] || projectIdByName.get(row["目的 / プロジェクト"]) || "",
        quadrant,
        important: quadrantMeta[quadrant].important,
        urgent: quadrantMeta[quadrant].urgent,
        status: row["ステータス"],
        priority: row["優先度"],
        startDate: row["開始日"],
        dueDate: row["期限"],
        estimateMinutes: row["見積分"],
        progress: row["進捗"],
        focusDates: row["今日扱う日"],
        focusDismissedDates: row["今日扱い解除日"],
        order: row["並び順"],
        notes: row["メモ"],
        createdAt: row["作成日"],
        nextAction: row["次の一歩"],
        ...(["true","false"].includes(String(row["手帳完了基準"])) ? {plannerDone:String(row["手帳完了基準"])==="true"} : {}),
        completedAt: row["完了日"],
      });
    })
    .filter(Boolean);

  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const focusTaskOrders = {};
  objectsFromRows(focusTaskRows).forEach((row) => {
    const date = normalizeDate(row["日付"]);
    const taskId = String(row["Task ID"] || "");
    const task = tasksById.get(taskId);
    if (!date || !task) return;
    const type = String(row["種別"] || "");
    if (type.includes("解除") || type.includes("外")) {
      task.focusDismissedDates = uniqueDates([...(task.focusDismissedDates || []), date]);
    } else {
      task.focusDates = uniqueDates([...(task.focusDates || []), date]);
      if (hasOrder(row["並び順"])) {
        focusTaskOrders[date] ||= {};
        focusTaskOrders[date][task.id] = Number(row["並び順"]);
      }
    }
  });

  const routines = objectsFromRows(routineRows)
    .map((row) =>
      normalizeRoutine({
        id: row["Routine ID"],
        title: row["日課"],
        area: row["領域"],
        estimateMinutes: row["見積分"],
        order: row["並び順"],
        createdAt: row["作成日"],
      }),
    )
    .filter(Boolean);

  const routineLog = {};
  objectsFromRows(routineLogRows).forEach((row) => {
    const date = normalizeDate(row["日付"]);
    if (!date || !row["Routine ID"]) return;
    routineLog[date] ||= {};
    routineLog[date][String(row["Routine ID"])] = String(row["ステータス"] || "完了");
  });

  const dailyReviews = {};
  objectsFromRows(reviewRows).forEach((row) => {
    const date = normalizeDate(row["日付"]);
    if (!date) return;
    dailyReviews[date] = {
      mainGoal: String(row["今日の最重要目標"] || ""),
      reviewDone: String(row["できたこと"] || ""),
      reviewGap: String(row["計画との差"] || ""),
      reviewNext: String(row["明日への改善"] || ""),
      ...(row["優先順"] === "自動" ? {priorityMode:"auto"} : row["優先順"] === "手動" ? {priorityMode:"manual"} : {}),
    };
  });

  const monthlyGoals = Object.fromEntries(
    objectsFromRows(monthlyGoalRows)
      .map((row) => [normalizeMonthKey(row["月"]), String(row["今月の目標"] || "").trim()])
      .filter(([month, goal]) => month && goal),
  );

  return normalizeState({
    selectedDate: state.selectedDate,
    projects,
    tasks,
    routines,
    routineLog,
    focusTaskOrders,
    monthlyGoals,
    trade: { level:Number(tradeRows.find(r=>r["種類"]==="level")?.["値"]), delivered:tradeRows.filter(r=>r["種類"]==="delivery").map(r=>r["値"]), buildings:tradeRows.filter(r=>r["種類"]==="building").map(r=>r["値"]) },
    dailyReviews,
  });
}

function objectsFromRows(rows) {
  if (!rows?.length) return [];
  const headers = rows[0].map((cell) => String(cell || "").trim());
  return rows.slice(1).map((row) =>
    Object.fromEntries(headers.map((header, index) => [header, row[index]])),
  );
}

function rowsByName(workbookRows, names) {
  const found = Object.entries(workbookRows).find(([name]) => names.includes(name));
  return found?.[1] || [];
}

function downloadExcelXml(sheets, filename) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  ${Object.entries(sheets)
    .map(([name, rows]) => `
    <Worksheet ss:Name="${xmlEscape(name)}">
      <Table>
        ${rows
          .map((row) => `
          <Row>${row.map((cell) => xmlCell(cell)).join("")}</Row>`)
          .join("")}
      </Table>
    </Worksheet>`)
    .join("")}
</Workbook>`;
  downloadBlob(new Blob([xml], { type: "application/vnd.ms-excel;charset=utf-8" }), filename);
}

function xmlCell(value) {
  if (value === null || value === undefined) {
    return `<Cell><Data ss:Type="String"></Data></Cell>`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<Cell><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  if (typeof value === "boolean") {
    return `<Cell><Data ss:Type="Boolean">${value ? 1 : 0}</Data></Cell>`;
  }
  return `<Cell><Data ss:Type="String">${xmlEscape(String(value))}</Data></Cell>`;
}

function parseExcelXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const worksheets = Array.from(doc.getElementsByTagNameNS("*", "Worksheet"));
  return Object.fromEntries(
    worksheets.map((worksheet) => {
      const name = worksheet.getAttribute("ss:Name") || worksheet.getAttribute("Name") || "Sheet";
      const rows = Array.from(worksheet.getElementsByTagNameNS("*", "Row")).map((row) =>
        Array.from(row.getElementsByTagNameNS("*", "Cell")).map((cell) => {
          const data = cell.getElementsByTagNameNS("*", "Data")[0];
          return data?.textContent || "";
        }),
      );
      return [name, rows];
    }),
  );
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function buildGanttRange(tasks) {
  const dates = tasks.flatMap((task) => [task.startDate, task.dueDate]).map(parseDate).filter(Boolean);
  const min = new Date(Math.min(...dates.map((date) => date.getTime())));
  const max = new Date(Math.max(...dates.map((date) => date.getTime())));
  return {
    start: startOfWeek(addDays(toISO(min), -3)),
    end: addDays(toISO(max), 21),
  };
}

function buildWeeks(startDate, endDate) {
  const weeks = [];
  let cursor = startOfWeek(startDate);
  while (cursor <= endDate) {
    weeks.push(cursor);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

function startOfWeek(isoDate) {
  const date = parseDate(isoDate);
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(toISO(date), diff);
}

function daysBetween(start, end) {
  return Math.round((parseDate(end).getTime() - parseDate(start).getTime()) / 86400000);
}

function parseDate(value) {
  const normalized = normalizeDate(value);
  if (!normalized) return null;
  const [year, month, day] = normalized.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function normalizeDate(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return toISO(value);
  if (typeof value === "number") {
    return toISO(new Date((value - XLSX_DATE_OFFSET) * 86400000));
  }
  const text = String(value).trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const [, year, month, day] = iso;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : toISO(parsed);
}

function todayISO() {
  return toISO(new Date());
}

function toISO(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function addDays(isoDate, days) {
  const date = parseDate(isoDate);
  date.setDate(date.getDate() + days);
  return toISO(date);
}

function formatMonthDay(value) {
  const date = parseDate(value);
  if (!date) return "";
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function monthKey(value) {
  const date = normalizeDate(value) || todayISO();
  return date.slice(0, 7);
}

function normalizeMonthKey(value) {
  const match = String(value || "").trim().match(/^(\d{4})[-/](\d{1,2})/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

function formatMonthLabel(value) {
  const month = normalizeMonthKey(value);
  if (!month) return "";
  const [year, number] = month.split("-").map(Number);
  return `${year}年${number}月`;
}

function formatLongDate(value) {
  const date = parseDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", weekday: "short" }).format(date);
}

function parseBoolean(value) {
  if (typeof value === "boolean") return value;
  const text = String(value || "").toLowerCase();
  return ["true", "1", "yes", "y", "はい", "重要", "緊急"].includes(text);
}

function parseProgress(value) {
  if (typeof value === "string" && value.includes("%")) {
    return Math.max(0, Math.min(1, Number(value.replace("%", "")) / 100 || 0));
  }
  const number = Number(value || 0);
  if (number > 1) return Math.max(0, Math.min(1, number / 100));
  return Math.max(0, Math.min(1, number));
}

function normalizeDateList(value) {
  if (Array.isArray(value)) return uniqueDates(value.map(normalizeDate).filter(Boolean));
  if (typeof value === "string") {
    return uniqueDates(value.split(/[,\n;、\s]+/).map(normalizeDate).filter(Boolean));
  }
  return [];
}

function uniqueDates(values) {
  return Array.from(new Set(values.map(normalizeDate).filter(Boolean))).sort();
}

function setValueIfNotFocused(selector, value) {
  const element = $(selector);
  if (document.activeElement !== element) element.value = value;
}

function uid(prefix) {
  const random = crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(16).slice(2, 10);
  return `${prefix}-${random}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function cssEscape(value) {
  if (window.CSS?.escape) return CSS.escape(String(value));
  return String(value).replace(/["\\]/g, "\\$&");
}

function xmlEscape(value) {
  return escapeHtml(value);
}

function refreshIcons() {
  $$("button[title]:not([aria-label])").forEach((button) => {
    if (!button.textContent.trim()) button.setAttribute("aria-label", button.title);
  });
  if (window.lucide) {
    window.lucide.createIcons();
    return;
  }

  const fallback = {
    "calendar-days": "D",
    "calendar-plus": "+",
    "calendar-x": "x",
    "arrow-down": "v",
    "arrow-up": "^",
    "cloud-download": "↓",
    "cloud-upload": "↑",
    "download-cloud": "↓",
    "folder-plus": "+",
    "gantt-chart-square": "G",
    "grip-vertical": "::",
    "layout-grid": "▦",
    "list-checks": "✓",
    pencil: "✎",
    plus: "+",
    save: "S",
    settings: "⚙",
    "sliders-horizontal": "≡",
    sun: "○",
    "trash-2": "×",
    "upload-cloud": "↑",
    wifi: "W",
    x: "×",
  };

  $$("i[data-lucide]").forEach((icon) => {
    icon.classList.add("fallback-icon");
    icon.textContent = fallback[icon.dataset.lucide] || "•";
  });
}
