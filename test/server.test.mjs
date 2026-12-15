import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const log = join(mkdtempSync(join(tmpdir(), 'repo-cleanup-')), 'calls.log');
process.env.GH_BIN = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url));
process.env.FAKE_LOG = log;
process.env.FAKE_DELAY = '20';
const { createApp } = await import('../server.mjs');

let app, port, token = '';
// node:http rather than fetch, because fetch will not let a test forge Host.
const call = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers: { 'x-cleanup-token': token, ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text), lines: () => text.trim().split('\n').map(JSON.parse) }));
  }).on('error', reject);
  req.end(body && JSON.stringify(body));
});
const run = (items, confirm) => call('/api/run', { method: 'POST', body: { items, confirm } });
const changes = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter((a) => a[0] === 'repo');
const id = (i) => `R_demo-user_${i}`;

before(async () => {
  app = createApp();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  port = app.address().port;
  token = (await call('/')).text.match(/name="cleanup-token" content="([0-9a-f]{64})"/)[1];
  await call('/api/repos?owner=demo-user');
});
after(() => app.close());
beforeEach(() => writeFileSync(log, ''));

test('session lists owners and delete permission', async () => {
  assert.deepEqual((await call('/api/session')).json(), { login: 'demo-user', canDelete: true, demo: false, owners: ['demo-user', 'demo-org', 'quiet-org'] });
});

test('marks forks that were never pushed to', async () => {
  const { repos } = (await call('/api/repos?owner=demo-user')).json();
  assert.equal(repos[0].untouchedFork, true);
  assert.equal(repos[5].untouchedFork, false);
  assert.equal(repos[8].untouchedFork, false);
});

test('rejects foreign hosts, foreign origins and missing tokens', async () => {
  assert.equal((await call('/', { headers: { host: `evil.example:${port}` } })).status, 403);
  assert.equal((await call('/api/session', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('/api/session', { headers: { 'x-cleanup-token': '' } })).status, 403);
});

test('serves only listed files', async () => {
  assert.equal((await call('/../server.mjs')).status, 404);
  assert.equal((await call('/constructor')).status, 404);
});

test('refuses to delete without the exact count', async () => {
  for (const confirm of [undefined, 'delete', 'delete 1', 'delete 3']) {
    assert.equal((await run([{ id: id(0), action: 'delete' }, { id: id(1), action: 'delete' }], confirm)).status, 400);
  }
  assert.deepEqual(changes(), []);
});

test('refuses unknown, duplicate, non-admin repos and unknown actions', async () => {
  assert.equal((await run([{ id: 'R_nope', action: 'archive' }])).status, 400);
  assert.equal((await run([{ id: id(1), action: 'archive' }, { id: id(1), action: 'archive' }])).status, 400);
  assert.equal((await run([{ id: id(22), action: 'archive' }])).status, 400);
  assert.equal((await run([{ id: id(1), action: 'rename' }])).status, 400);
  assert.deepEqual(changes(), []);
});

test('runs each action and passes exact arguments to gh', async () => {
  const res = await run([{ id: id(8), action: 'archive' }, { id: id(17), action: 'unarchive' }, { id: id(0), action: 'delete' }], 'delete 1');
  assert.equal(res.lines().filter((l) => l.status === 'done').length, 3);
  assert.deepEqual(changes(), [
    ['repo', 'archive', 'demo-user/dotfiles-old', '--yes'],
    ['repo', 'unarchive', 'demo-user/portfolio-2019', '--yes'],
    ['repo', 'delete', 'demo-user/react-1-mini', '--yes'],
  ]);
  // A deleted repo cannot be submitted again.
  assert.equal((await run([{ id: id(0), action: 'delete' }], 'delete 1')).status, 400);
});

test('skips a repo whose name now points somewhere else, and carries on', async () => {
  const lines = (await run([{ id: id(11), action: 'delete' }, { id: id(2), action: 'delete' }], 'delete 2')).lines();
  assert.equal(lines.find((l) => l.status === 'failed').code, 'changed');
  assert.deepEqual(changes(), [['repo', 'delete', 'demo-user/node-2-afternoon', '--yes']]);
});

test('refuses a private repo with forks before gh is asked to delete it', async () => {
  const lines = (await run([{ id: id(26), action: 'delete' }], 'delete 1')).lines();
  assert.equal(lines.find((l) => l.status === 'failed').code, 'forks');
  assert.deepEqual(changes(), []);
  // Archiving it is harmless, so that still works.
  assert.equal((await run([{ id: id(26), action: 'archive' }])).lines().at(-1).status, 'done');
});

test('streams a one-time code, then the outcome, and asks for delete_repo only', async () => {
  const connect = (kind) => call('/api/connect', { method: 'POST', body: { kind } });
  assert.deepEqual((await connect('delete')).lines(), [{ status: 'code', code: 'AB12-CD34' }, { status: 'done' }]);
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim()), ['auth', 'refresh', '-h', 'github.com', '-s', 'delete_repo']);
  await connect('revoke');
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)), ['auth', 'refresh', '-h', 'github.com', '-r', 'delete_repo']);
  for (const kind of ['constructor', 'logout', undefined]) assert.equal((await connect(kind)).status, 400);
  assert.equal((await call('/api/connect', { method: 'POST', body: { kind: 'login' }, headers: { 'x-cleanup-token': '' } })).status, 403);
});

test('stop lets the current repo finish, reports it, and starts no more', async () => {
  const going = run([3, 4, 6, 7].map((i) => ({ id: id(i), action: 'archive' })));
  for (let i = 0; i < 400 && !readFileSync(log, 'utf8').includes('repos/'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call('/api/stop', { method: 'POST' })).status, 200);
  const lines = (await going).lines();
  assert.equal(lines.at(-1).status, 'done');
  assert.equal(lines.filter((l) => l.status === 'working').length, changes().length);
  assert.ok(changes().length < 4);
});

test('never accepts deleting private forks silently', async () => {
  const lines = (await run([{ id: id(14), action: 'delete' }], 'delete 1')).lines();
  assert.equal(lines.find((l) => l.status === 'failed').code, 'forks');
  assert.ok(!changes().flat().some((a) => a.includes('accept-cascading')));
});
