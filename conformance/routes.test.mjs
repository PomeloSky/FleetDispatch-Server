// 靜態檢查：TypeScript 與 PHP 的路由表、docs/authorization.md 與 conformance/routes.mjs 的端點、方法與角色完全相同。
// 不需要主機：node --test conformance/routes.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ROUTES } from './routes.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const flat = (routes) => routes.flatMap(([p, methods]) => Object.entries(methods).map(([m, access]) => `${m} ${p} ${access}`)).sort();

function table(source, start, end, assign) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  const body = source.slice(from, source.indexOf(end, from));
  const entry = new RegExp(`'(GET|POST|PATCH|PUT|DELETE)'?\\s*${assign}\\s*'([a-z]+)'`, 'g');
  return body.split('\n').filter((l) => /^\s*\['/.test(l)).map((l) => [
    /^\s*\['([^']+)'/.exec(l)[1],
    Object.fromEntries([...l.replace(/\b(GET|POST|PATCH|PUT|DELETE):/g, "'$1':").matchAll(entry)].map((m) => [m[1], m[2]])),
  ]);
}

test('路由與角色：TypeScript、PHP、文件與測試清單一致', () => {
  const expected = flat(ROUTES);
  assert.equal(new Set(expected).size, expected.length);
  assert.deepEqual(flat(table(read('core/src/handler.ts'), 'const ROUTES', '\n];', ':')), expected, 'core/src/handler.ts');
  assert.deepEqual(flat(table(read('php/src/Api.php'), 'private const ROUTES', '\n    ];', '=>')), expected, 'php/src/Api.php');
  const doc = [...read('docs/authorization.md').matchAll(/^\| `(GET|POST|PATCH|PUT|DELETE) ([^`]+)` \| (公開|已配對|管理員、駕駛|管理員) \|/gm)]
    .map(([, m, p, who]) => `${m} ${p.replace(/\{[^}]+\}/g, '*')} ${{ 公開: 'public', 已配對: 'any', '管理員、駕駛': 'writer', 管理員: 'admin' }[who]}`).sort();
  assert.deepEqual(doc, expected, 'docs/authorization.md');
});
