const GAS_WEB_APP_URL = "GAS_WEB_APP_URL";
const GAS_SPREADSHEET_ID = "GAS_SPREADSHEET_ID";

module.exports = async (request, response) => {
  response.setHeader("Cache-Control", "no-store");

  if (request.method === "OPTIONS") {
    response.status(204).end();
    return;
  }

  try {
    const action = getAction(request);

    if (request.method === "GET" && action === "config") {
      response.status(200).json({
        ok: true,
        configured: Boolean(process.env[GAS_WEB_APP_URL] && process.env[GAS_SPREADSHEET_ID]),
        spreadsheetId: process.env[GAS_SPREADSHEET_ID] || "",
        mode: "vercel",
      });
      return;
    }

    if (request.method === "GET") {
      const result = await callGasGet(action);
      assertDestination(result);
      response.status(200).json(result);
      return;
    }

    if (request.method === "POST") {
      const payload = await readRequestJson(request);
      if (payload.syncProtocol !== 2 || !payload.baseRevision || !payload.operationId || payload.action !== "save") {
        throw Object.assign(new Error("保存前に最新版を読み込んでください。"), { code: "BASE_REQUIRED" });
      }
      if (payload.spreadsheetId !== process.env[GAS_SPREADSHEET_ID]) throw Object.assign(new Error("保存先のIDが一致しません。"), { code: "WRONG_SPREADSHEET" });
      const capability = await callGasGet("ping");
      assertDestination(capability);
      if (capability.syncProtocol !== 2 || !capability.atomicWrites) throw Object.assign(new Error("GASの再デプロイとGoogle Sheets APIサービスの有効化が必要です。"), { code: "UPGRADE_REQUIRED" });
      const result = await callGasPost(payload);
      response.status(200).json(result);
      return;
    }

    response.setHeader("Allow", "GET, POST, OPTIONS");
    response.status(405).json({ ok: false, error: "Method not allowed." });
  } catch (error) {
    response.status(500).json({
      ok: false,
      code: error.code || "GAS_ERROR",
      error: error && error.message ? error.message : String(error),
    });
  }
};

function getAction(request) {
  if (request.query && request.query.action) return String(request.query.action).toLowerCase();
  const url = new URL(request.url || "/", "http://localhost");
  return String(url.searchParams.get("action") || "ping").toLowerCase();
}

function getGasUrl() {
  const value = process.env[GAS_WEB_APP_URL];
  if (!value || !process.env[GAS_SPREADSHEET_ID]) throw new Error(`Vercelの環境変数 ${GAS_WEB_APP_URL} と ${GAS_SPREADSHEET_ID} を設定してください。`);

  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !/^\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url.pathname) || url.pathname.includes("/test-deployment/")) {
    throw new Error(`${GAS_WEB_APP_URL} にはApps ScriptのWebアプリURLを設定してください。`);
  }
  return url;
}

function assertDestination(result) {
  if (result?.ok && result.spreadsheetId !== process.env[GAS_SPREADSHEET_ID]) throw Object.assign(new Error("GASの接続先が指定シートと一致しません。"), { code: "WRONG_SPREADSHEET" });
  if (!result?.ok) throw Object.assign(new Error(result?.error || "GASからの応答を確認できませんでした。"), { code: result?.code || "GAS_ERROR" });
}

async function callGasGet(action) {
  const url = getGasUrl();
  url.searchParams.set("action", action || "ping");
  url.searchParams.set("_", String(Date.now()));

  const gasResponse = await fetch(url.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  return parseGasResponse(gasResponse);
}

async function callGasPost(payload) {
  const gasResponse = await fetch(getGasUrl().toString(), {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload || {}),
  });
  return parseGasResponse(gasResponse);
}

async function parseGasResponse(gasResponse) {
  const text = await gasResponse.text();
  let data;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { ok: false, error: "GASからJSON以外の応答が返りました。WebアプリURLとアクセス権を確認してください。" };
  }

  if (!gasResponse.ok) {
    throw new Error(data.error || `GASへの接続に失敗しました。(${gasResponse.status})`);
  }

  return data;
}

async function readRequestJson(request) {
  if (request.body !== undefined && request.body !== null) {
    if (Buffer.isBuffer(request.body)) return parseJson(request.body.toString("utf8"));
    if (typeof request.body === "string") return parseJson(request.body);
    if (typeof request.body === "object") return request.body;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  return parseJson(text || "{}");
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("リクエスト本文のJSONを読み取れませんでした。");
  }
}
