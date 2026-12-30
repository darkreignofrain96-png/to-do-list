const SHEETS = ['自分100年史', 'やりたいこと100', '目標の構造化', 'プライムタイム', '中長期10年', '年間', '月間', '週間', '日間', '自己宣言文'];

const SITE = 'https://to-do-list-seven-murex-87.vercel.app';

// The Vercel edge authenticates this alias before invoking the function.
// Never trust a browser header alone: fail closed if the same route is public.
async function protectedSite(req, method) {
  const h = req.headers;
  if (process.env.VERCEL_ENV !== 'production' || h.host !== new URL(SITE).host ||
      h['x-planner-site'] !== '1' || h['sec-fetch-site'] !== 'same-origin' ||
      ((method === 'POST' || h.origin) && h.origin !== SITE)) return false;
  const path = method === 'POST' ? '/api/save' : '/api/load';
  if (req.url !== path) return false;
  try {
    // No cookies, user data or bypass credentials; HEAD cannot read or write the sheet.
    const response = await fetch(SITE + path, {
      method: 'HEAD', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(3500),
    });
    if (response.status !== 302) return false;
    const login = new URL(response.headers.get('location'));
    return login.origin === 'https://vercel.com' && login.pathname === '/sso-api';
  } catch { return false; }
}

async function prepare(req, res, method) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== method) { res.status(405).json({ error: 'Method not allowed' }); return false; }
  const token = process.env.PLANNER_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  if (token && req.headers['x-app-token'] === token) return true;
  if (await protectedSite(req, method)) return true;
  if (token || process.env.VERCEL_ENV) { res.status(401).json({ error: 'unauthorized' }); return false; }
  return true;
}
function gasUrl() {
  // Never fall back to the To do GAS: it has a different persistence protocol.
  const value = process.env.PLANNER_GAS_URL || process.env.GAS_URL;
  if (!value) throw new Error('プランナー専用の PLANNER_GAS_URL が未設定です');
  const url = new URL(value);
  if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname)) throw new Error('GAS URLの形式が違います');
  return url.href;
}
function validatePayload(data) {
  if (data?.protocol !== 2 || typeof data.baseRevision !== 'string' || !/^(empty|[a-f0-9]{64})$/.test(data.baseRevision)) throw new Error('安全な同期のため画面を再読み込みしてください');
  if (!data || !data.state?.goals || !data.state?.meta || !Array.isArray(data.sheets) || data.sheets.length !== SHEETS.length) throw new Error('保存データが不正です');
  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > 3000000) throw new Error('保存データが大きすぎます');
  const names = new Set();
  for (const sheet of data.sheets) {
    if (!SHEETS.includes(sheet.name) || names.has(sheet.name) || !Array.isArray(sheet.rows) || sheet.rows.some(row => !Array.isArray(row) || row.some(cell => cell !== null && !['string','number','boolean'].includes(typeof cell)))) throw new Error('シートの形式が違います');
    names.add(sheet.name);
  }
  return { ...data, state: { ...data.state, settings: { apiUrl: '', apiToken: '' } } };
}
async function requestGas(options) {
  const response = await fetch(gasUrl(), { ...options, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error('GASへの接続に失敗しました');
  return response.text();
}
module.exports = { prepare, validatePayload, requestGas };
