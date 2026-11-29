function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return ContentService.createTextOutput("busy");
  try {
    var data = JSON.parse(e.postData.contents);
    var names = ["自分100年史","やりたいこと100","目標の構造化","プライムタイム","中長期10年","年間","月間","週間","日間","自己宣言文"];
    if (!data.state || !data.state.goals || !Array.isArray(data.sheets) || data.sheets.length !== 10) throw new Error("invalid data");
    var seen = {};
    data.sheets.forEach(function(s) {
      if (names.indexOf(s.name) < 0 || seen[s.name] || !Array.isArray(s.rows)) throw new Error("invalid sheet");
      seen[s.name] = true;
      s.rows.forEach(function(r) {
        if (!Array.isArray(r)) throw new Error("invalid row");
        r.forEach(function(v) { if (v !== null && ["string","number","boolean"].indexOf(typeof v) < 0 || typeof v === "string" && v.length > 45000) throw new Error("invalid cell"); });
      });
    });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    // Never install this script on the To do spreadsheet.
    if (ss.getSheetByName("AppState") || ss.getSheetByName("Tasks")) throw new Error("wrong spreadsheet");
    data.sheets.forEach(function(s) {
      var sh = ss.getSheetByName(s.name) || ss.insertSheet(s.name);
      var w = Math.max(1, Math.max.apply(null, s.rows.map(function(r) {return r.length;})));
      var rows = s.rows.map(function(r) {
        var c = r.map(function(v) {return typeof v === "string" && /^[=+@-]/.test(v) ? "'" + v : v;});
        while (c.length < w) c.push("");
        return c;
      });
      sh.clearContents();
      if (rows.length) sh.getRange(1,1,rows.length,w).setValues(rows);
    });
    var dsh = ss.getSheetByName("_data") || ss.insertSheet("_data");
    var copy = JSON.parse(JSON.stringify(data.state));
    copy.settings = {apiUrl:"",apiToken:""};
    var json = JSON.stringify(copy), chunks = [];
    for(var i=0;i<json.length;i+=40000) chunks.push([json.substring(i,i+40000)]);
    dsh.clearContents();
    dsh.getRange(1,1,chunks.length,1).setValues(chunks);
    dsh.hideSheet();
    return ContentService.createTextOutput("ok");
  } catch(error) {
    return ContentService.createTextOutput("error: " + error.message);
  } finally { lock.releaseLock(); }
}

function doGet(e) {
  var lock = LockService.getScriptLock();
  if(!lock.tryLock(10000)) return ContentService.createTextOutput("busy");
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName("_data");
    var json = "";
    if(sh && sh.getLastRow()>0) json = sh.getRange(1,1,sh.getLastRow(),1).getValues().map(function(r){return r[0];}).join("");
    return ContentService.createTextOutput(json || "{}").setMimeType(ContentService.MimeType.JSON);
  } finally {lock.releaseLock();}
}
