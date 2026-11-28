import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

test('Cloudflare assets contain the working UI but never server code or private data', async () => {
  const output = await mkdtemp(path.join(tmpdir(), 'rail-assets-'));
  try {
    const result = spawnSync(process.execPath, ['scripts/build-cloudflare.mjs', output], {encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const names = await readdir(output);
    for (const expected of ['index.html', 'app.js', 'admin.js', 'map.js', 'data', 'assets'])
      assert.ok(names.includes(expected), `missing ${expected}`);
    for (const forbidden of ['server.py', 'rail_auth.py', 'geo', 'deploy', '.runtime', '.git', 'README.md'])
      assert.ok(!names.includes(forbidden), `unexpected ${forbidden}`);
    assert.deepEqual(await readdir(path.join(output, 'data')), ['administrative.json']);
    assert.match(await readFile(path.join(output, 'index.html'), 'utf8'), /高铁/);
  } finally { await rm(output, {recursive:true, force:true}); }
});
