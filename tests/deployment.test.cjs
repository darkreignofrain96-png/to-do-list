const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, PUBLIC_FILES } = require('../scripts/build.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-deploy-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of PUBLIC_FILES) fs.writeFileSync(path.join(root, name), `fixture:${name}`);
  return root;
}

test('build publishes only the app assets, never configuration or private exports', (t) => {
  const root = fixture(t);
  for (const name of ['.env', 'SYNC-STATUS.md', 'backup.json', 'private.xlsx']) {
    fs.writeFileSync(path.join(root, name), 'not public');
  }
  const output = build(root);
  assert.deepEqual(fs.readdirSync(output).sort(), [...PUBLIC_FILES].sort());
  for (const name of PUBLIC_FILES) {
    assert.equal(fs.readFileSync(path.join(output, name), 'utf8'), `fixture:${name}`);
  }
});

test('rebuild removes stale output without modifying source files', (t) => {
  const root = fixture(t);
  const output = build(root);
  fs.writeFileSync(path.join(output, 'stale.json'), 'old');
  fs.writeFileSync(path.join(root, 'app.js'), 'updated');
  build(root);
  assert.equal(fs.existsSync(path.join(output, 'stale.json')), false);
  assert.equal(fs.readFileSync(path.join(output, 'app.js'), 'utf8'), 'updated');
  assert.equal(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), 'fixture:index.html');
});

test('missing source files fail the build before replacing existing output', (t) => {
  const root = fixture(t);
  const output = build(root);
  fs.unlinkSync(path.join(root, 'site-tools.js'));
  assert.throws(() => build(root), /ENOENT/);
  assert.equal(fs.existsSync(path.join(output, 'site-tools.js')), true);
});

test('Vercel builds run checks and tests before publishing isolated static output', () => {
  const root = path.join(__dirname, '..');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(config.outputDirectory, 'dist');
  assert.equal(pkg.scripts.build, 'npm run check && npm test && node scripts/build.cjs');
  assert.ok(fs.existsSync(path.join(root, 'api', 'gas.js')));
});
