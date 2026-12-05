import {cp, mkdir, readdir, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] || path.join(root, 'build', 'public'));
// Only the fixed generated output may be replaced automatically.
if (!process.argv[2]) await rm(output, {recursive:true, force:true});
await mkdir(output, {recursive:true});
if ((await readdir(output)).length) throw new Error('Cloudflare output directory must be empty');

for (const name of ['index.html', 'styles.css', 'app.js', 'admin.js', 'map.js', 'core.mjs', 'modes.mjs', 'network-layers.mjs']) {
  await cp(path.join(root, name), path.join(output, name));
}
await mkdir(path.join(output, 'assets'));
await cp(path.join(root, 'assets', 'huaguang-logo.png'), path.join(output, 'assets', 'huaguang-logo.png'));
await mkdir(path.join(output, 'data'));
await cp(path.join(root, 'data', 'administrative.json'), path.join(output, 'data', 'administrative.json'));
