import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';
import { explainDbError } from '../supabase/functions/_shared/errors.ts';
import { listedOrigins, originAllowed } from '../supabase/functions/_shared/origin.ts';
import { findMapsKey } from '../supabase/functions/_shared/maps.ts';

// Guards against the same rule being written in several places and drifting apart, and
// against secrets or production details creeping back into code that ships to browsers.

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
async function files(dir, pattern) {
  const found = [];
  for (const entry of await readdir(new URL('../' + dir + '/', import.meta.url), { withFileTypes: true })) {
    const path = join(dir, entry.name).replaceAll('\\', '/');
    if (entry.isDirectory()) found.push(...await files(path, pattern));
    else if (pattern.test(entry.name)) found.push(path);
  }
  return found;
}
const quoted = (text) => [...text.matchAll(/["']([a-z_]+)["']/g)].map((m) => m[1]);
const sorted = (list) => [...new Set(list)].sort();

test('every place that lists the services agrees', async () => {
  const types = await read('src/data/types.ts');
  const union = sorted(quoted(types.slice(types.indexOf('export type ServiceId'), types.indexOf('export type Role'))));
  assert.ok(union.length >= 3, 'ServiceId union was read');

  const config = await read('src/config.ts');
  const block = config.slice(config.indexOf('export const SERVICES'), config.indexOf('export const SERVICE_IDS'));
  assert.deepEqual(sorted([...block.matchAll(/^ {2}([a-z_]+): \{/gm)].map((m) => m[1])), union, 'src/config.ts SERVICES');

  const api = await read('server/api.mjs');
  assert.deepEqual(sorted(quoted(api.match(/const validServices = \[(.*?)\]/s)[1])), union, 'server/api.mjs validServices');

  // The newest migration that defines check_worker is the one in force.
  const migrations = (await files('supabase/migrations', /\.sql$/)).sort();
  let latest;
  for (const file of migrations) {
    const sql = await read(file);
    const at = sql.lastIndexOf('function siesie_private.check_worker');
    if (at >= 0) latest = sql.slice(at);
  }
  assert.ok(latest, 'check_worker is defined');
  assert.deepEqual(sorted(quoted(latest.match(/s where s not in \((.*?)\)\)/s)[1])), union, 'SQL check_worker');
});

test('the database names every service as the app does', async () => {
  const config = (await read('src/config.ts')).replace(/\r\n/g, '\n');
  const block = config.slice(config.indexOf('export const SERVICES'), config.indexOf('export const SERVICE_IDS'));
  const app = Object.fromEntries([...block.matchAll(/^ {2}([a-z_]+): \{\n {4}label: "([^"]+)"/gm)].map((m) => [m[1], m[2]]));
  const sql = await read('supabase/migrations/202611170001_home_care.sql');
  const body = sql.slice(sql.indexOf('function siesie_private.service_label'), sql.indexOf('function siesie_private.cadence_interval'));
  const db = Object.fromEntries([...body.matchAll(/when '([a-z_]+)' then '([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.ok(Object.keys(app).length >= 20, 'SERVICES labels were read');
  assert.deepEqual(db, app, 'siesie_private.service_label matches SERVICES in src/config.ts');
});

test('every service has its 3D icon, and every icon file exists', async () => {
  const types = await read('src/data/types.ts');
  const union = sorted(quoted(types.slice(types.indexOf('export type ServiceId'), types.indexOf('export type Role'))));
  const rail = await read('src/components/ServiceRail.tsx');
  const block = rail.slice(rail.indexOf('export const SERVICE_ICON_SRC'), rail.indexOf('};', rail.indexOf('export const SERVICE_ICON_SRC')));
  const entries = [...block.matchAll(/^ {2}([a-z_]+): "([^"]+)",/gm)];
  assert.deepEqual(sorted(entries.map((m) => m[1])), union, 'SERVICE_ICON_SRC covers every service');
  const shipped = new Set(await readdir(new URL('../public/icons/services/', import.meta.url)));
  for (const [, service, src] of entries) {
    assert.ok(src.startsWith('/icons/services/') && shipped.has(src.slice('/icons/services/'.length)), `${service}: ${src} is in public/`);
  }
});

test('every area has coordinates', async () => {
  const config = await read('src/config.ts');
  const areas = [...config.slice(config.indexOf('export const AREAS'), config.indexOf('export const MOMO_NETWORKS')).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const geo = await read('src/lib/geo.ts');
  const coords = [...geo.slice(geo.indexOf('export const AREA_COORDS'), geo.indexOf('const roundN')).matchAll(/"([^"]+)": \{/g)].map((m) => m[1]);
  assert.ok(areas.length > 10);
  assert.deepEqual(areas.filter((area) => !coords.includes(area)), [], 'areas without coordinates');
});

test('no signing secret or production address is written into shipped code', async () => {
  const shipped = [...await files('src', /\.(ts|tsx)$/), ...await files('supabase/functions', /\.ts$/), 'index.html'];
  for (const file of shipped) {
    const text = await read(file);
    // Agora App IDs and certificates are 32 hex characters. Neither belongs in source:
    // the ID comes from the token function, the certificate only from its secrets.
    assert.equal(/["'`][0-9a-f]{32}["'`]/i.test(text), false, `${file} contains a 32-character hex literal (an Agora App ID or certificate?)`);
    assert.equal(/VITE_[A-Z_]*(CERTIFICATE|SECRET|SERVICE_ROLE)/.test(text), false, `${file} reads a secret from a VITE_ variable, which is public`);
    assert.equal(/\bsk_(live|test)_[A-Za-z0-9]{8,}/.test(text), false, `${file} contains a Paystack secret key`);
    if (file.startsWith('src/')) assert.equal(/[a-z0-9]{20}\.supabase\.co/.test(text), false, `${file} hard-codes a Supabase project; vite.config.ts decides that`);
  }
  const callIce = await read('supabase/functions/call-ice/index.ts');
  assert.match(callIce, /Deno\.env\.get\("AGORA_APP_CERTIFICATE"\);/, 'call-ice takes the certificate from its secrets with no fallback');
  const calls = await read('src/data/calls.ts');
  assert.equal(/^import AgoraRTC/m.test(calls), false, 'the Agora SDK is loaded on demand, not with the first page');
});

test('supabase/install.sql is the migrations, in order', async () => {
  const names = (await readdir(new URL('../supabase/migrations/', import.meta.url))).filter((file) => file.endsWith('.sql')).sort();
  const sql = await Promise.all(names.map(async (file) => `-- ${file}\n${await read('supabase/migrations/' + file)}`));
  const expected = `-- Run once in your Supabase SQL editor. Review first.\n-- Atomic setup: a failure rolls back all changes. No demo users or payments are seeded.\nbegin;\n\n${sql.join('\n\n')}\n\ncommit;\n`;
  const normal = (text) => text.replaceAll('\r\n', '\n');
  assert.equal(normal(await read('supabase/install.sql')), normal(expected), 'Run "npm run supabase:prepare" after changing a migration');
});

test('browser origins: exact matches and the www form of a listed site only', () => {
  const listed = listedOrigins(' https://siesie.app/ , http://localhost:5178 ');
  assert.deepEqual(listed, ['https://siesie.app', 'http://localhost:5178']);
  assert.equal(originAllowed('https://siesie.app', listed), true);
  assert.equal(originAllowed('https://www.siesie.app', listed), true);
  assert.equal(originAllowed('http://localhost:5178', listed), true);
  assert.equal(originAllowed('https://www.siesie.app', listedOrigins('https://www.siesie.app')), true);
  assert.equal(originAllowed('https://siesie.app', listedOrigins('https://www.siesie.app')), true);
  for (const origin of ['', null, 'null', 'http://siesie.app', 'https://siesie.app.evil.example', 'https://evil.example', 'https://api.siesie.app', 'https://wwwsiesie.app', 'http://www.localhost:5178', 'https://siesie.app:8443']) {
    assert.equal(originAllowed(origin, listed), false, `${origin} must be refused`);
  }
  assert.equal(originAllowed('https://siesie.app', []), false, 'an empty list allows nothing');
});

test('people who do the work are called workers, never pros or professionals', async () => {
  // Read from the syntax tree, so this looks at words on screen and in emails, not at code names or comments.
  const codeOnly = new Set(['className', 'id', 'aria-labelledby', 'key']);
  const allowed = /^pros?$|^professionals$|Professional photography|professional tools|\/admin\/professionals/;
  const found = [];
  for (const path of [...await files('src', /\.tsx?$/), ...await files('supabase/functions', /\.ts$/), 'server/api.mjs']) {
    if (path === 'src/lib/serviceSearch.ts') continue; // words customers may type
    const file = ts.createSourceFile(path, await read(path), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : undefined);
    (function visit(node) {
      const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || [ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail].includes(node.kind);
      const attribute = ts.isJsxAttribute(node.parent ?? node) ? node.parent.name.getText() : '';
      if (words && !codeOnly.has(attribute) && /(?<![\w\-#])(Pros?|pros?|[Pp]rofessionals?)(?![\w-])/.test(node.text) && !(allowed.test(node.text) && !ts.isJsxText(node))) {
        found.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.text.trim().slice(0, 80)}`);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  assert.deepEqual(found, []);
});

test('only messages written for people reach the screen', () => {
  assert.deepEqual(explainDbError({ code: 'P0001', message: 'Choose a rating from 1 to 5.' }), { message: 'Choose a rating from 1 to 5.', forbidden: false, internal: false });
  assert.deepEqual(explainDbError({ code: '42501', message: 'Admin access required.' }), { message: 'Admin access required.', forbidden: true, internal: false });
  assert.equal(explainDbError({ code: '42501', message: 'permission denied for table siesie_profiles' }).message.includes('siesie_profiles'), false);
  for (const fault of [
    { code: '22007', message: 'invalid input syntax for type date: "soon"' },
    { code: '22P02', message: 'invalid input syntax for type uuid: "x"' },
    { code: '23514', message: 'new row for relation "siesie_jobs" violates check constraint "siesie_jobs_payout_amounts"' },
    { code: '23505', message: 'duplicate key value violates unique constraint "siesie_jobs_manual_payout_reference"' },
    { code: '57014', message: 'canceling statement due to statement timeout' },
    { code: '', message: 'TypeError: Failed to fetch' },
    { message: 'relation "public.siesie_throttles" does not exist' },
  ]) {
    const shown = explainDbError(fault).message;
    assert.equal(/siesie_|constraint|syntax|relation|TypeError|statement/.test(shown), false, `"${shown}" leaks database wording`);
    assert.ok(shown.length > 20);
  }
  assert.equal(explainDbError({ code: '57014', message: 'timeout' }).internal, true);
  assert.equal(explainDbError({ code: '22007', message: 'bad date' }).internal, false);
});

test('the maps function can only ever hand out a Google Maps key', () => {
  const key = 'AIza' + 'x'.repeat(35);
  const other = 'AIza' + 'y'.repeat(35);
  assert.equal(findMapsKey({ GOOGLE_MAPS_API_KEY: key }), key);
  assert.equal(findMapsKey({ GOOGLE_MAPS_API: ` ${key} ` }), key, 'surrounding spaces are ignored');
  assert.equal(findMapsKey({ google_map_key: key }), key, 'any name mentioning MAP is found');
  assert.equal(findMapsKey({ MY_MAPS: other, GOOGLE_MAPS_API_KEY: key }), key, 'the conventional name wins');
  // Secrets that are not the Maps key never leave, whatever they are called or contain.
  assert.equal(findMapsKey({ PAYSTACK_SECRET_KEY: 'sk_live_abcdefgh12345678', AGORA_APP_CERTIFICATE: 'a'.repeat(32), SUPABASE_SERVICE_ROLE_KEY: 'eyJ.x.y' }), null);
  assert.equal(findMapsKey({ GOOGLE_API_KEY: key }), null, 'a Google key under a name without MAP is not assumed to be the Maps key');
  assert.equal(findMapsKey({ GOOGLE_MAPS_API_KEY: 'sk_live_abcdefgh12345678' }), null, 'a MAP-named secret that is not a Google key is refused');
  assert.equal(findMapsKey({ GOOGLE_MAPS_API_KEY: '' }), null);
  assert.equal(findMapsKey({}), null);
});

test('the snapshot stays behind the waitlist gate', async () => {
  // public.siesie_snapshot() must be the gate defined in 202611180001; data changes go into siesie_private.siesie_full_snapshot().
  const migrations = (await files('supabase/migrations', /\.sql$/)).sort();
  let latest = null;
  for (const file of migrations) {
    const sql = await read(file);
    const defs = [...sql.matchAll(/create (or replace )?function public.siesie_snapshot()/g)];
    if (defs.length) { const at = defs.at(-1).index; latest = { file, body: sql.slice(at, sql.indexOf('$;', at)) }; }
  }
  assert.ok(latest, 'siesie_snapshot is defined');
  assert.match(latest.body, /siesie_private\.app_mode\(\)='live' or siesie_private\.has_access\(auth\.uid\(\)\)/, `${latest.file} defines public.siesie_snapshot() without the waitlist gate`);
});
