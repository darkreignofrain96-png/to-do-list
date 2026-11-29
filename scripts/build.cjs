const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_FILES = ['index.html', 'styles.css', 'app.js', 'site-tools.js', 'quest-world.svg', 'adventurer.svg', 'planner.html', 'execution-desk.js'];

function build(sourceDirectory = path.join(__dirname, '..')) {
  const root = fs.realpathSync(sourceDirectory);
  const output = path.resolve(root, 'dist');
  if (path.dirname(output) !== root) throw new Error('Invalid build output directory.');

  // Never publish arbitrary repository files or follow a redirected output folder.
  const existing = fs.existsSync(output) ? fs.lstatSync(output) : null;
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    throw new Error('Build output must be a regular directory.');
  }
  const files = PUBLIC_FILES.map((name) => {
    const source = path.join(root, name);
    if (!fs.lstatSync(source).isFile()) throw new Error(`Invalid public file: ${name}`);
    return { name, source };
  });

  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output);
  for (const { name, source } of files) fs.copyFileSync(source, path.join(output, name));
  return output;
}

if (require.main === module) {
  build();
  console.log(`Built ${PUBLIC_FILES.length} public files in dist/.`);
}

module.exports = { build, PUBLIC_FILES };
