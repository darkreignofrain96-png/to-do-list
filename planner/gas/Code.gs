function reply_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
function revision_(json) {
  if (!json) return "empty";
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, json, Utilities.Charset.UTF_8)
    .map(function(b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
}
function read_(ss) {
  var sheet = ss.getSheetByName("_data");
  var json = sheet && sheet.getLastRow() ? sheet.getRange(1,1,sheet.getLastRow(),1).getValues().map(function(r) {return r[0];}).join("") : "";
  var state = json ? JSON.parse(json) : null;
  if (state && !state.goals) throw new Error("Invalid stored planner data; nothing was overwritten");
  return {json:json, state:state, revision:revision_(json)};
}
function chunks_(json) {
  var parts = [];
  for (var i=0;i<json.length;i+=40000) parts.push(json.substring(i,i+40000));
  return parts;
}
function backup_(ss, current) {
  if (!current.json) return;
  var sheet = ss.getSheetByName("_history") || ss.insertSheet("_history");
  var parts = chunks_(current.json);
  var row = [current.revision, new Date().toISOString(), parts.length].concat(parts);
  if (sheet.getMaxColumns() < row.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), row.length-sheet.getMaxColumns());
  var index = sheet.getLastRow()+1;
  if(index > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
  sheet.getRange(index,1,1,row.length).setValues([row]);
  sheet.hideSheet();
  SpreadsheetApp.flush();
}
function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply_({protocol:2,ok:false,error:"Busy; retry"});
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.protocol !== 2 || typeof data.baseRevision !== "string") throw new Error("Reload the updated planner before saving");
    var names = ["自分100年史","やりたいこと100","目標の構造化","プライムタイム","中長期10年","年間","月間","週間","日間","自己宣言文"];
    if (!data.state || !data.state.goals || !data.state.meta || !Array.isArray(data.sheets) || data.sheets.length !== 10) throw new Error("Invalid data");
    if (e.postData.contents.length > 3000000) throw new Error("Data too large");
    var seen = {};
    data.sheets.forEach(function(s) {
      if (names.indexOf(s.name) < 0 || seen[s.name] || !Array.isArray(s.rows)) throw new Error("Invalid sheet");
      seen[s.name] = true;
      s.rows.forEach(function(r) {
        if (!Array.isArray(r)) throw new Error("Invalid row");
        r.forEach(function(v) { if ((v !== null && ["string","number","boolean"].indexOf(typeof v) < 0) || (typeof v === "string" && v.length > 45000)) throw new Error("Invalid cell"); });
      });
    });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss.getSheetByName("AppState") || ss.getSheetByName("Tasks")) throw new Error("Wrong spreadsheet");
    var current = read_(ss);
    // Compare and write under the same lock; an old device cannot overwrite a newer revision.
    if (current.revision !== data.baseRevision) return reply_({protocol:2,ok:false,conflict:true});
    var copy = JSON.parse(JSON.stringify(data.state));
    copy.settings = {apiUrl:"",apiToken:""};
    var json = JSON.stringify(copy);
    backup_(ss,current);
    data.sheets.forEach(function(s) {
      var sh = ss.getSheetByName(s.name) || ss.insertSheet(s.name);
      var w = Math.max(1,sh.getLastColumn(),Math.max.apply(null,s.rows.map(function(r) {return r.length;})));
      var h = Math.max(1,sh.getLastRow(),s.rows.length);
      if(sh.getMaxColumns()<w) sh.insertColumnsAfter(sh.getMaxColumns(),w-sh.getMaxColumns());
      if(sh.getMaxRows()<h) sh.insertRowsAfter(sh.getMaxRows(),h-sh.getMaxRows());
      var rows = [];
      for(var r=0;r<h;r++) {
        var line=[];
        for(var c=0;c<w;c++) {
          var v=s.rows[r] && s.rows[r][c] != null ? s.rows[r][c] : "";
          line.push(typeof v === "string" && /^[=+@-]/.test(v) ? "'"+v : v);
        }
        rows.push(line);
      }
      sh.getRange(1,1,h,w).setValues(rows);
    });
    SpreadsheetApp.flush();
    // Commit canonical state last, in one range write without a clearContents gap.
    var dsh = ss.getSheetByName("_data") || ss.insertSheet("_data");
    var chunks = chunks_(json).map(function(v) {return [v];});
    while(chunks.length < dsh.getLastRow()) chunks.push([""]);
    if(dsh.getMaxRows()<chunks.length) dsh.insertRowsAfter(dsh.getMaxRows(),chunks.length-dsh.getMaxRows());
    dsh.getRange(1,1,chunks.length,1).setValues(chunks);
    dsh.hideSheet();
    SpreadsheetApp.flush();
    return reply_({protocol:2,ok:true,revision:revision_(json)});
  } catch(error) { return reply_({protocol:2,ok:false,error:error.message}); }
  finally { lock.releaseLock(); }
}
function doGet() {
  var lock = LockService.getScriptLock();
  if(!lock.tryLock(10000)) return reply_({protocol:2,ok:false,error:"Busy; retry"});
  try {
    var current=read_(SpreadsheetApp.getActiveSpreadsheet());
    return reply_({protocol:2,revision:current.revision,state:current.state});
  } catch(error) {return reply_({protocol:2,ok:false,error:error.message});}
  finally {lock.releaseLock();}
}
