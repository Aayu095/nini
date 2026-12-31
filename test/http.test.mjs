// HTTP surface: public scoping, headers, HEAD, gzip, year validation,
// real-only public scope. Spawns the real server on a temp data dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = 18700 + (process.pid % 200);
const base = `http://127.0.0.1:${port}`;
let proc;

function raw(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const json = async (path, opts) => {
  const r = await raw(path, opts);
  return { ...r, j: JSON.parse(r.body.toString('utf8') || '{}') };
};

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nini-http-'));
  proc = spawn(process.execPath, ['server.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, OWNER_TOKEN: 'test-owner',
      // Hermetic: no connector discovery/keys, so NOT_CONFIGURED is honest
      // even when the suite runs on the Sprite itself.
      SPRITE_NAME: '', SPRITES_DISCOVERY: '', DEEPGRAM_API_KEY: '', PINECONE_API_KEY: '',
      BOX_ACCESS_TOKEN: '', SPRITES_DEEPGRAM_GATEWAY_URL: '', SPRITES_PINECONE_GATEWAY_URL: '',
      SPRITES_BOX_GATEWAY_URL: '', SPRITES_EMAIL_GATEWAY_URL: '' } });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 50; i++) {
    try { const r = await raw('/ready'); if (r.status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`server did not start on ${port}: ${log.slice(-500)}`);
});
after(() => proc?.kill('SIGTERM'));

test('public bootstrap/health/passport leak no real people, cards, activity or paths', async () => {
  const auth = { Authorization: 'Bearer test-owner', 'Content-Type': 'application/json' };
  const created = await json('/api/people', { method: 'POST', headers: auth,
    body: JSON.stringify({ name: 'Real Person', city: 'Meerut', timezone: 'Asia/Kolkata',
      occasionDate: '01-01', channel: 'link', memory: 'private note' }) });
  assert.equal(created.status, 201);
  const card = await json('/api/cards', { method: 'POST', headers: auth,
    body: JSON.stringify({ personId: created.j.person.id, voice: false }) });
  assert.equal(card.status, 201);

  const boot = await json('/api/bootstrap');
  assert.equal(boot.status, 200);
  assert.deepEqual(boot.j.people, []); assert.equal(boot.j.peopleCount, 1); assert.ok(boot.j.nextWake?.at);
  assert.ok(!JSON.stringify(boot.j).includes('Real Person'));
  assert.ok(!JSON.stringify(boot.j).includes('private note'));
  assert.equal(boot.j.cards, undefined);
  assert.equal(boot.j.queue, undefined);
  assert.equal(boot.j.activity, undefined);
  assert.equal(boot.j.demoState, undefined); assert.equal(boot.j.stops, undefined);
  assert.ok(boot.j.progress.next, 'progress points at an upcoming midnight');

  const health = await json('/health');
  assert.equal(health.j.ok, true);
  assert.ok(!JSON.stringify(health.j).includes('db.json'));
  assert.ok(!JSON.stringify(health.j).includes('.owner-token'));
  assert.equal(health.j.store, undefined);

  const passport = await json('/api/passport');
  assert.equal(passport.j.stamps, undefined);
  assert.equal(typeof passport.j.witnessed, 'number');

  const owner = await json('/api/owner/bootstrap', { headers: auth });
  assert.ok(JSON.stringify(owner.j).includes('Real Person'));
});

test('headers, HEAD, gzip, year validation', async () => {
  const home = await raw('/', { headers: { Host: 'nini.example' } });
  assert.match(home.headers['content-security-policy'] || '', /default-src 'self'/);
  assert.match(home.headers['strict-transport-security'] || '', /max-age=/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.headers['x-frame-options'], 'DENY');

  const head = await raw('/', { method: 'HEAD' });
  assert.equal(head.status, home.status);
  assert.equal(head.body.length, 0);

  const gz = await raw('/api/bootstrap', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  const plain = await raw('/api/bootstrap');
  assert.ok(gz.body.length < plain.body.length);

  assert.equal((await json('/api/timeline?year=abc')).status, 400);
  assert.equal((await json('/api/timeline?year=1999')).status, 400);
  const ok = await json('/api/timeline?year=2027');
  assert.equal(ok.status, 200);
  assert.equal(ok.j.timeline.find(x => x.place === 'Auckland').label, 'UTC+13');
});

test('hashed assets are immutable when dist is built', async () => {
  let html;
  try { html = await readFile(join(root, 'dist', 'index.html'), 'utf8'); }
  catch { return; } // frontend not built in this checkout
  const asset = /assets\/[^"]+\.js/.exec(html)?.[0];
  assert.ok(asset);
  const r = await raw('/' + asset, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.match(r.headers['cache-control'] || '', /immutable/);
  assert.equal(r.headers['content-encoding'], 'gzip');
});

test('no seeded/demo people or simulated demo actions exist', async () => {
  const boot = await json('/api/bootstrap');
  for (const name of ['Mere','Sina','Tavita']) assert.ok(!JSON.stringify(boot.j).includes(name));
  const demo = await json('/api/demo/action/crank', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
  assert.equal(demo.status, 404);
  const owner = await json('/api/owner/bootstrap', { headers:{Authorization:'Bearer test-owner'} });
  assert.ok(owner.j.people.every(p => !p.demo));
});

test('proof endpoint: validation, honest NOT_CONFIGURED, session cap, isolation', async () => {
  const jar = r => (r.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  const cfg = await json('/api/proof/config');
  assert.equal(cfg.status, 200);
  assert.ok(cfg.j.cities.length >= 12 && cfg.j.memories.length >= 4);
  assert.equal(cfg.j.limits.sessionPerHour, 3);
  const cookie = jar(cfg);
  const post = (body, ck = cookie) => json('/api/proof/run', { method: 'POST',
    headers: { Cookie: ck, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // Contact details are refused outright; bad city/memory too.
  assert.equal((await post({ name: 'Asha', cityId: 'delhi', memoryId: 'chai', email: 'a@b.com' })).status, 400);
  assert.equal((await post({ name: 'Asha', cityId: 'nowhere', memoryId: 'chai' })).status, 400);
  assert.equal((await post({ name: 'a@b.com', cityId: 'delhi', memoryId: 'chai' })).status, 400);

  // No connectors in the test env: every service says so honestly,
  // and the greeting never claims a memory that was not recalled.
  for (let i = 0; i < 3; i++) {
    const r = await post({ name: 'Asha', cityId: 'delhi', memoryId: 'chai' });
    assert.equal(r.status, 200);
    assert.equal(r.j.pinecone.status, 'NOT_CONFIGURED');
    assert.equal(r.j.deepgram.status, 'NOT_CONFIGURED');
    assert.equal(r.j.deepgram.audioUrl, null);
    assert.equal(r.j.box.status, 'NOT_CONFIGURED');
    assert.equal(r.j.greetings.after, null);
    assert.match(r.j.greetings.before, /Asha/);
    assert.equal(r.j.runsLeftThisHour, 2 - i);
  }
  const capped = await post({ name: 'Asha', cityId: 'delhi', memoryId: 'chai' });
  assert.equal(capped.status, 429);
  assert.equal(capped.j.error.code, 'session-cap');

  // A different visitor is unaffected by the first one's cap.
  const cfg2 = await json('/api/proof/config');
  const other = await post({ name: 'Ben', cityId: 'london', memoryId: 'exam' }, jar(cfg2));
  assert.equal(other.status, 200);

  // Proof audio is bound to its session: unknown/other-session ids 404.
  const audio = await json('/api/proof/audio/proofaud_nope', { headers: { Cookie: cookie } });
  assert.equal(audio.status, 404);
  const forget = await json('/api/proof/memory', { method: 'DELETE', headers: { Cookie: cookie } });
  assert.equal(forget.status, 200);
});

test('open dashboard: auto session, no lock, CSRF header, masked contacts, delete-ownership', async () => {
  const jar = r => (r.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  // Mutation with no session at all is refused.
  const noSession = await json('/api/people', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' },
    body: JSON.stringify({ name: 'Nope', timezone: 'Asia/Kolkata', occasionDate: '01-01' }) });
  assert.equal(noSession.status, 401);
  // Bootstrap issues the session automatically — no token prompt anywhere.
  const boot = await json('/api/owner/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(boot.j.scope, 'dashboard');
  const cookie = jar(boot);
  assert.match(cookie, /nini_dashboard=/);
  assert.ok((boot.headers['set-cookie'] || []).join(' ').includes('HttpOnly'));
  // The token-created person from earlier: contact masked, not deletable here.
  const existing = boot.j.people.find(p => p.name === 'Real Person');
  assert.ok(existing); assert.equal(existing.canDelete, false);
  const delExisting = await json(`/api/people/${existing.id}`, { method: 'DELETE',
    headers: { Cookie: cookie, 'X-Nini-Dashboard': '1' } });
  assert.equal(delExisting.status, 403);
  // Session mutation without the dashboard header is refused (CSRF).
  const noHeader = await json('/api/people', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Judge Person', city: 'Delhi', timezone: 'Asia/Kolkata',
      occasionDate: '01-01', channel: 'email', contact: 'judge@example.com' }) });
  assert.equal(noHeader.status, 403);
  // With session + header it just works, and the contact comes back masked.
  const created = await json('/api/people', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' },
    body: JSON.stringify({ name: 'Judge Person', city: 'Delhi', timezone: 'Asia/Kolkata',
      occasionDate: '01-01', channel: 'email', contact: 'judge@example.com' }) });
  assert.equal(created.status, 201);
  assert.ok(!JSON.stringify(created.j).includes('judge@example.com'), 'contact masked in dashboard scope');
  assert.equal(created.j.person.canDelete, true);
  // Email: no confirm -> refused; arbitrary recipient -> refused.
  const card = await json('/api/cards', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' },
    body: JSON.stringify({ personId: created.j.person.id, voice: false }) });
  assert.equal(card.status, 201);
  const unconfirmed = await json('/api/deliver/email', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' },
    body: JSON.stringify({ personId: created.j.person.id, cardId: card.j.card.id }) });
  assert.equal(unconfirmed.status, 403);
  const wrongTo = await json('/api/deliver/email', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' },
    body: JSON.stringify({ personId: created.j.person.id, cardId: card.j.card.id,
      approved: true, to: 'victim@example.com' }) });
  assert.equal(wrongTo.status, 400);
  // Inbox contents and archive restore stay private in open scope.
  const inbox = await json('/api/inbox/messages', { headers: { Cookie: cookie } });
  assert.equal(inbox.j.messages, undefined);
  const restore = await json('/api/archive/restore', { method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1' }, body: '{}' });
  assert.equal(restore.status, 403);
  // The session that added the person can remove them.
  const del = await json(`/api/people/${created.j.person.id}`, { method: 'DELETE',
    headers: { Cookie: cookie, 'X-Nini-Dashboard': '1' } });
  assert.equal(del.status, 200);
});
