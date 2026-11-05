const APP_NAME = 'To do List';
const APP_STATE_SHEET = 'AppState';
const SHEET_NAMES = ['Tasks', 'FocusTasks', 'Routines', 'RoutineLog', 'RoutineProgress', 'Projects', 'DailyReview', 'MonthlyGoals'];
const SYNC_PROTOCOL = 2;
const STATE_CHUNK_SIZE = 40000;

function doGet(e) {
  const action = (e.parameter.action || 'ping').toLowerCase();
  const callback = e.parameter.callback || '';

  try {
    if (action === 'load') return respond_({ ok: true, ...withSyncLock_(loadData_) }, callback);
    if (action === 'ping') return respond_(ping_(), callback);
    return respond_({ ok: false, error: 'Unknown action: ' + action }, callback);
  } catch (error) {
    return respond_(errorResult_(error), callback);
  }
}

function doPost(e) {
  try {
    const payload = parsePost_(e);
    if ((payload.action || '').toLowerCase() !== 'save') {
      throw new Error('Unsupported action.');
    }

    return respond_({ ok: true, ...saveData_(payload) });
  } catch (error) {
    return respond_(errorResult_(error));
  }
}

function ping_() {
  const spreadsheet = getSpreadsheet_();
  return {
    ok: true,
    app: APP_NAME,
    spreadsheetId: spreadsheet.getId(),
    spreadsheetName: spreadsheet.getName(),
    spreadsheetUrl: spreadsheet.getUrl(),
    checkedAt: new Date().toISOString(),
    syncProtocol: SYNC_PROTOCOL,
    atomicWrites: typeof Sheets !== 'undefined',
  };
}

function saveData_(payload) {
  return withSyncLock_(() => saveDataLocked_(payload));
}

function syncError_(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function errorResult_(error) {
  return { ok: false, code: error.code || 'GAS_ERROR', error: String(error && error.message ? error.message : error) };
}

function withSyncLock_(action) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) syncError_('BUSY', 'Another update is in progress. Read again before retrying.');
  try { return action(); } finally { lock.releaseLock(); }
}

function saveDataLocked_(payload) {
  const spreadsheet = getSpreadsheet_();
  if (payload.syncProtocol !== SYNC_PROTOCOL) syncError_('UPGRADE_REQUIRED', 'Update the app before saving.');
  if (payload.spreadsheetId !== spreadsheet.getId()) syncError_('WRONG_SPREADSHEET', 'The configured spreadsheet does not match the requested destination.');
  if (typeof Sheets === 'undefined') syncError_('SETUP_REQUIRED', 'Enable the Advanced Google Sheets service before saving.');
  if (typeof payload.baseRevision !== 'string' || !payload.baseRevision) syncError_('BASE_REQUIRED', 'Load this spreadsheet before saving.');
  const current = loadData_();
  if (payload.baseRevision !== current.revision) syncError_('CONFLICT', 'The spreadsheet changed. No data was written. Load and reconcile changes first.');
  validatePayload_(payload);

  const sheets = { ...payload.sheets };
  sheets.RoutineProgress = buildRoutineProgressSheet_(payload);
  const savedAt = payload.savedAt;
  const tables = { ...sheets, [APP_STATE_SHEET]: appStateRows_(payload.state, savedAt, payload.operationId) };
  // One atomic API request keeps the projections and canonical state together.
  Sheets.Spreadsheets.batchUpdate({ requests: buildWriteRequests_(spreadsheet, tables) }, spreadsheet.getId());
  return {
    savedAt, operationId: payload.operationId,
    spreadsheetId: spreadsheet.getId(), spreadsheetName: spreadsheet.getName(),
    syncProtocol: SYNC_PROTOCOL, atomicWrites: true,
    revision: dataRevision_({ state: payload.state, savedAt }, sheets),
  };
}

function validatePayload_(payload) {
  if (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) syncError_('INVALID_PAYLOAD', 'Complete state is required.');
  ['tasks', 'projects', 'routines'].forEach((key) => {
    if (!Array.isArray(payload.state[key])) syncError_('INVALID_PAYLOAD', 'Missing state array: ' + key);
    const ids = payload.state[key].map((item) => item && item.id);
    if (ids.some((id) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) syncError_('INVALID_PAYLOAD', 'Missing or duplicate IDs: ' + key);
  });
  ['routineLog', 'focusTaskOrders', 'monthlyGoals', 'dailyReviews'].forEach((key) => {
    if (!payload.state[key] || typeof payload.state[key] !== 'object' || Array.isArray(payload.state[key])) syncError_('INVALID_PAYLOAD', 'Missing state object: ' + key);
  });
  if (!payload.operationId || typeof payload.operationId !== 'string' || payload.operationId.length > 128) syncError_('INVALID_PAYLOAD', 'Operation ID is required.');
  if (typeof payload.savedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(payload.savedAt) || isNaN(Date.parse(payload.savedAt))) syncError_('INVALID_PAYLOAD', 'Valid savedAt is required.');
  SHEET_NAMES.forEach((name) => {
    const rows = payload.sheets && payload.sheets[name];
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0]) || !rows[0].length || rows.some((row) => !Array.isArray(row))) {
      syncError_('INVALID_PAYLOAD', 'Missing table: ' + name);
    }
  });
  const taskRows = payload.sheets.Tasks.slice(1).filter((row) => row[0]);
  const tasks = payload.state.tasks;
  if (taskRows.length !== tasks.length || new Set(taskRows.map((row) => row[0])).size !== tasks.length || taskRows.some((row) => !tasks.some((task) => task.id === row[0] && task.title === row[1] && task.status === row[7]))) {
    syncError_('INVALID_PAYLOAD', 'Tasks and AppState do not agree.');
  }
}

function digest_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map((byte) => ('0' + ((byte + 256) % 256).toString(16)).slice(-2)).join('');
}

function canonical_(value) {
  if (Array.isArray(value)) return value.map(canonical_);
  if (value && Object.prototype.toString.call(value) === '[object Object]') {
    const next = {};
    Object.keys(value).sort().forEach((key) => { next[key] = canonical_(value[key]); });
    return next;
  }
  return value;
}

function compactRows_(rows) {
  const next = rows.map((row) => {
    const cells = row.slice();
    while (cells.length && (cells[cells.length - 1] === '' || cells[cells.length - 1] == null)) cells.pop();
    return cells;
  });
  while (next.length && !next[next.length - 1].length) next.pop();
  return next;
}

function dataRevision_(appState, sheets) {
  const tables = {};
  SHEET_NAMES.forEach((name) => { tables[name] = compactRows_(sheets[name] || []); });
  return digest_(JSON.stringify(canonical_({ state: appState ? appState.state : null, savedAt: appState ? appState.savedAt : '', sheets: tables })));
}

function appStateRows_(state, savedAt, operationId) {
  const json = JSON.stringify(state);
  const chunks = [];
  for (let start = 0; start < json.length;) {
    let end = Math.min(start + STATE_CHUNK_SIZE, json.length);
    const last = json.charCodeAt(end - 1);
    if (end < json.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(json.slice(start, end));
    start = end;
  }
  const chunked = chunks.length > 1;
  return [
    ['Key', 'Value'], ['App', APP_NAME], ['Saved At', savedAt],
    ['State JSON', chunked ? '' : json],
    ['State Format', chunked ? 'chunked-json-v1' : 'json'],
    ['Chunk Count', chunked ? chunks.length : 0], ['State SHA256', digest_(json)],
    ['Operation ID', operationId],
    ...(chunked ? chunks.map((chunk, index) => ['State Chunk ' + (index + 1), chunk]) : []),
  ];
}

function buildWriteRequests_(spreadsheet, tables) {
  const requests = [];
  let nextSheetId = Math.max(0, ...spreadsheet.getSheets().map((sheet) => sheet.getSheetId())) + 1;
  [...SHEET_NAMES, APP_STATE_SHEET].forEach((name) => {
    const rows = normalizeRows_(tables[name]);
    const sheet = spreadsheet.getSheetByName(name);
    const sheetId = sheet ? sheet.getSheetId() : nextSheetId++;
    const rowCount = Math.max(rows.length, sheet ? sheet.getMaxRows() : 100);
    const columnCount = Math.max(rows[0].length, sheet ? sheet.getMaxColumns() : 2);
    const properties = { sheetId, gridProperties: { rowCount, columnCount, frozenRowCount: 1 } };
    if (sheet) requests.push({ updateSheetProperties: { properties, fields: 'gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount' } });
    else requests.push({ addSheet: { properties: { ...properties, title: name } } });
    requests.push({ updateCells: {
      range: { sheetId, startRowIndex: 0, startColumnIndex: 0, endRowIndex: Math.max(rows.length, sheet ? sheet.getLastRow() : 0), endColumnIndex: Math.max(rows[0].length, sheet ? sheet.getLastColumn() : 0) },
      rows: rows.map((row) => ({ values: row.map((value) => ({ userEnteredValue: cellValue_(value) })) })),
      fields: 'userEnteredValue',
    } });
  });
  return requests;
}

function cellValue_(value) {
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number' && isFinite(value)) return { numberValue: value };
  const text = String(value == null ? '' : value);
  if (text.length > 50000) syncError_('CELL_TOO_LARGE', 'A table cell exceeds 50000 characters. No data was written.');
  return { stringValue: text };
}

function buildRoutineProgressSheet_(payload) {
  const state = payload.state || {};
  const sheets = payload.sheets || {};
  const baseDate = normalizeDate_(state.selectedDate) || todayIso_();
  const routines = Array.isArray(state.routines) && state.routines.length
    ? state.routines
    : routinesFromRows_(sheets.Routines || []);
  const routineLog = state.routineLog && typeof state.routineLog === 'object'
    ? state.routineLog
    : routineLogFromRows_(sheets.RoutineLog || []);

  const sorted = routines.slice().sort((a, b) => {
    const orderA = Number(a.order || 0);
    const orderB = Number(b.order || 0);
    if (orderA !== orderB) return orderA - orderB;
    return String(a.title || '').localeCompare(String(b.title || ''), 'ja');
  });

  return [
    ['基準日', 'Routine ID', '日課', '領域', '見積分', '現在連続日数', '最長連続日数', '直近7日', '直近30日', '合計達成日数', '直近14日完了日', '直近14日状態'],
    ...sorted.map((routine) => {
      const stats = routineStats_(String(routine.id || ''), baseDate, routineLog);
      const recentDates = dateWindow_(baseDate, 14);
      const doneDates = recentDates.filter((date) => isRoutineDone_(routineLog, routine.id, date));
      const recentStatus = recentDates.map((date) => date + ':' + (isRoutineDone_(routineLog, routine.id, date) ? '完了' : '未完了')).join(' / ');
      return [
        baseDate,
        routine.id || '',
        routine.title || '',
        routine.area || '',
        routine.estimateMinutes || 0,
        stats.currentStreak,
        stats.bestStreak,
        stats.done7 + ' / 7',
        stats.done30 + ' / 30',
        stats.totalDone,
        doneDates.join(';'),
        recentStatus,
      ];
    }),
  ];
}

function routinesFromRows_(rows) {
  return objectsFromRows_(rows)
    .filter((row) => row['Routine ID'] || row['日課'])
    .map((row, index) => ({
      id: String(row['Routine ID'] || ''),
      title: String(row['日課'] || ''),
      area: String(row['領域'] || ''),
      estimateMinutes: Number(row['見積分'] || 0),
      order: Number(row['並び順'] || index),
    }));
}

function routineLogFromRows_(rows) {
  const log = {};
  objectsFromRows_(rows).forEach((row) => {
    const date = normalizeDate_(row['日付']);
    const routineId = String(row['Routine ID'] || '');
    if (!date || !routineId) return;
    if (!log[date]) log[date] = {};
    log[date][routineId] = String(row['ステータス'] || '完了');
  });
  return log;
}

function objectsFromRows_(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const headers = rows[0].map((cell) => String(cell || '').trim());
  return rows.slice(1).map((row) => {
    const object = {};
    headers.forEach((header, index) => {
      object[header] = row[index];
    });
    return object;
  });
}

function routineStats_(routineId, baseDate, routineLog) {
  const doneDates = routineDoneDates_(routineId, routineLog);
  return {
    currentStreak: currentStreak_(routineId, baseDate, routineLog),
    bestStreak: bestStreak_(doneDates),
    done7: countDoneInWindow_(routineId, baseDate, 7, routineLog),
    done30: countDoneInWindow_(routineId, baseDate, 30, routineLog),
    totalDone: doneDates.length,
  };
}

function routineDoneDates_(routineId, routineLog) {
  return Object.keys(routineLog || {})
    .filter((date) => normalizeDate_(date) && isRoutineDone_(routineLog, routineId, date))
    .sort();
}

function currentStreak_(routineId, baseDate, routineLog) {
  let cursor = baseDate;
  let count = 0;
  while (isRoutineDone_(routineLog, routineId, cursor)) {
    count += 1;
    cursor = addDaysIso_(cursor, -1);
  }
  return count;
}

function bestStreak_(doneDates) {
  let best = 0;
  let run = 0;
  let previous = '';
  doneDates.forEach((date) => {
    run = previous && date === addDaysIso_(previous, 1) ? run + 1 : 1;
    best = Math.max(best, run);
    previous = date;
  });
  return best;
}

function countDoneInWindow_(routineId, baseDate, days, routineLog) {
  return dateWindow_(baseDate, days).filter((date) => isRoutineDone_(routineLog, routineId, date)).length;
}

function dateWindow_(baseDate, days) {
  return Array.from({ length: days }, (_, index) => addDaysIso_(baseDate, index - days + 1));
}

function isRoutineDone_(routineLog, routineId, date) {
  return Boolean(routineLog && routineLog[date] && routineLog[date][routineId] === '完了');
}

function addDaysIso_(isoDate, days) {
  const parts = String(isoDate || '').split('-').map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return Utilities.formatDate(date, 'UTC', 'yyyy-MM-dd');
}

function todayIso_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function normalizeDate_(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return '';
}

function loadData_() {
  const spreadsheet = getSpreadsheet_();
  const appState = readAppState_(spreadsheet);
  const sheets = {};

  SHEET_NAMES.forEach((name) => {
    sheets[name] = readSheet_(spreadsheet, name);
  });

  return {
    state: appState ? appState.state : null,
    sheets,
    savedAt: appState ? appState.savedAt : '',
    spreadsheetId: spreadsheet.getId(),
    spreadsheetName: spreadsheet.getName(),
    loadedAt: new Date().toISOString(),
    syncProtocol: SYNC_PROTOCOL,
    atomicWrites: typeof Sheets !== 'undefined',
    revision: dataRevision_(appState, sheets),
    operationId: appState ? appState.operationId : '',
  };
}

function readAppState_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(APP_STATE_SHEET);
  if (!sheet) return null;

  const values = sheet.getDataRange().getValues();
  const fields = Object.fromEntries(values);
  let json = String(fields['State JSON'] || '');
  if (fields['State Format'] === 'chunked-json-v1') {
    const count = Number(fields['Chunk Count']);
    if (!Number.isInteger(count) || count < 1 || count > 1000) syncError_('CORRUPT_STATE', 'Invalid state chunk count.');
    const chunks = [];
    for (let index = 1; index <= count; index += 1) {
      const chunk = fields['State Chunk ' + index];
      if (typeof chunk !== 'string' || !chunk) syncError_('CORRUPT_STATE', 'A state chunk is missing.');
      chunks.push(chunk);
    }
    json = chunks.join('');
  }
  if (!json) return null;
  if (fields['State SHA256'] && fields['State SHA256'] !== digest_(json)) syncError_('CORRUPT_STATE', 'The state checksum does not match.');
  const state = JSON.parse(json);
  if (!state || Array.isArray(state) || ['tasks', 'projects', 'routines'].some((key) => !Array.isArray(state[key]))) {
    syncError_('CORRUPT_STATE', 'AppState is incomplete. Refusing to replace it with defaults.');
  }
  return {
    state, savedAt: String(fields['Saved At'] || ''),
    operationId: String(fields['Operation ID'] || ''),
  };
}

function readSheet_(spreadsheet, name) {
  const sheet = spreadsheet.getSheetByName(name);
  if (!sheet) return [];
  return sheet.getDataRange().getValues();
}

function getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const storedId = props.getProperty('SPREADSHEET_ID');
  if (storedId) return SpreadsheetApp.openById(storedId);

  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  syncError_('SETUP_REQUIRED', 'Set SPREADSHEET_ID to the existing spreadsheet. Automatic creation is disabled.');
}

function normalizeRows_(rows) {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return rows.map((row) => {
    const next = row.slice();
    while (next.length < width) next.push('');
    return next.map((value) => (value === undefined || value === null ? '' : value));
  });
}

function parsePost_(e) {
  if (!e || !e.postData || !e.postData.contents) return {};
  return JSON.parse(e.postData.contents);
}

function respond_(data, callback) {
  const json = JSON.stringify(data);
  const output = callback ? callback + '(' + json + ');' : json;
  const mimeType = callback ? ContentService.MimeType.JAVASCRIPT : ContentService.MimeType.JSON;
  return ContentService.createTextOutput(output).setMimeType(mimeType);
}
