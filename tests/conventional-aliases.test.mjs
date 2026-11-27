import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { searchRoutes } from '../core.mjs';

const { routes } = JSON.parse(readFileSync(new URL('../data/conventional.json', import.meta.url), 'utf8'));

test('conventional train searches accept every expanded slash alias', () => {
  for (const [code, alias] of [['V1171/4', 'V1174'], ['V814/1/4', 'V811'], ['V814/1/4', 'V814']]) {
    const route = routes.find((item) => item.code === code);
    assert.ok(route, `missing route ${code}`);
    assert.ok(route.aliases.includes(alias), `${code} missing alias ${alias}`);
    assert.ok(searchRoutes(routes, alias).some((item) => item.id === route.id));
  }
});
