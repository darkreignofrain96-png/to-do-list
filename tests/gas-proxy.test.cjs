const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'api', 'gas.js'), 'utf8');

function proxy({ target = 'expected-sheet', upstream = 'expected-sheet', protocol = 2 } = {}) {
  const requests = [];
  const context = vm.createContext({
    module: { exports: {} }, URL, Buffer,
    process: { env: { GAS_WEB_APP_URL: 'https://script.google.com/macros/s/deployment-fixture/exec', GAS_SPREADSHEET_ID: target } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, text: async () => JSON.stringify({ ok: true, spreadsheetId: upstream, syncProtocol: protocol, atomicWrites: true }) };
    },
  });
  vm.runInContext(source, context);
  const call = async (request) => {
    const response = { statusCode: 0, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; }, end() {} };
    await context.module.exports(request, response);
    return response;
  };
  return { call, requests };
}

test('proxy requires both configured URL and destination ID', async () => {
  const { call } = proxy({ target: '' });
  const response = await call({ method: 'GET', query: { action: 'config' } });
  assert.equal(response.body.configured, false);
});

test('proxy refuses writes to old GAS before sending any POST', async () => {
  const { call, requests } = proxy({ protocol: 1 });
  const response = await call({ method: 'POST', body: { action: 'save', syncProtocol: 2, baseRevision: 'r1', operationId: 'op1', spreadsheetId: 'expected-sheet' } });
  assert.equal(response.body.code, 'UPGRADE_REQUIRED');
  assert.equal(requests.filter(item => item.options.method === 'POST').length, 0);
});

test('proxy refuses an upstream spreadsheet mismatch before POST', async () => {
  const { call, requests } = proxy({ upstream: 'wrong-sheet' });
  const response = await call({ method: 'POST', body: { action: 'save', syncProtocol: 2, baseRevision: 'r1', operationId: 'op1', spreadsheetId: 'expected-sheet' } });
  assert.equal(response.body.code, 'WRONG_SPREADSHEET');
  assert.equal(requests.filter(item => item.options.method === 'POST').length, 0);
});

test('proxy refuses old clients and forwards a complete versioned save unchanged', async () => {
  const { call, requests } = proxy();
  assert.equal((await call({ method: 'POST', body: { action: 'save' } })).body.code, 'BASE_REQUIRED');
  assert.equal(requests.length, 0);
  const payload = { action: 'save', syncProtocol: 2, baseRevision: 'r1', operationId: 'op1', spreadsheetId: 'expected-sheet', state: { tasks: [] }, sheets: {} };
  assert.equal((await call({ method: 'POST', body: payload })).body.ok, true);
  assert.deepEqual(JSON.parse(requests[1].options.body), payload);
});
