import { test } from 'node:test'; import assert from 'node:assert';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { Store, migrate, idempotencyGet, idempotencyPut, emptyDb } from '../src/store.mjs';
import { ownerAuthorized, RateLimiter, signCardToken, verifyCardToken, constantTimeEqual, clientKey } from '../src/security.mjs';
import { newYearTimeline, midnightProgress, nextLocalMidnight, zonedMidnightUTC } from '../src/time.mjs';
import { validatePerson, buildQueue, schedulerTick, seedPeople, tryEarlyDelivery, greetingFor } from '../src/agent.mjs';
import { initialState } from '../src/state.mjs';
import { addMemory, activeMemories, personalizationFor, personalizeGreeting, InMemoryVectorStub } from '../src/memory.mjs';
import { createConnectors, ConnectorError, parseConnectorDiscovery } from '../src/connectors.mjs';
import { Archive } from '../src/archive.mjs';

function freshDb() { const db = emptyDb(seedPeople); return db; }
function onePersonDb(personInput) {
  const db = freshDb();
  db.people = [validatePerson(personInput).person];
  db.state.cocoa = 100;
  return db;
}

// --- time ------------------------------------------------------------------
test('new year timeline: 37 zones, kiribati first, india half-hour exact, baker last', () => {
  const tl = newYearTimeline(2027);
  assert.equal(tl.length, 37);
  assert.equal(tl[0].place, 'Kiritimati, Kiribati');
  assert.equal(tl[0].at, '2026-12-31T10:00:00.000Z');
  assert.equal(tl.find(x => x.minutes === 330).at, '2026-12-31T18:30:00.000Z');
  assert.equal(tl.find(x => x.minutes === 345).at, '2026-12-31T18:15:00.000Z'); // Kathmandu +5:45
  assert.equal(tl.at(-1).place, 'Baker Island');
  assert.equal(tl.at(-1).at, '2027-01-01T12:00:00.000Z');
  assert.ok(tl.every((x, i) => i === 0 || x.at >= tl[i - 1].at));
});
test('DST-safe midnight: New York spring-forward day still starts 00:00 local', () => {
  // 2026-03-08 clocks jump 02:00->03:00; midnight that day is EST (UTC-5).
  assert.equal(zonedMidnightUTC('America/New_York', 2026, 3, 8).toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(zonedMidnightUTC('America/New_York', 2026, 3, 9).toISOString(), '2026-03-09T04:00:00.000Z');
});
test('midnight progress counts passed vs remaining honestly', () => {
  const p = midnightProgress(new Date('2026-12-31T19:00:00Z')); // after India, before London
  assert.equal(p.year, 2027);
  assert.ok(p.passed >= 16 && p.remaining > 0 && p.passed + p.remaining === 37);
  assert.equal(p.next.place, 'Kabul');
});
test('45-minute zone next midnight', () => {
  const m = nextLocalMidnight('Asia/Kathmandu', new Date('2026-12-26T12:00:00Z'));
  assert.equal(m.toISOString(), '2026-12-26T18:15:00.000Z');
});

// --- store -----------------------------------------------------------------
test('store: atomic save, reload, migration from v1', async () => {
  const dir = await mkdtemp(join(tmpdir(), '37m-'));
  const path = join(dir, 'db.json');
  await writeFile(path, JSON.stringify({ state: initialState(), people: seedPeople(), queue: [], cards: [], activity: [] }));
  const store = new Store(path, { seedPeopleFn: seedPeople });
  const db = await store.load();
  assert.equal(db.version, 2);
  assert.equal(store.migratedFrom, 1);
  assert.equal(db.people.length, 4);
  db.people.push(validatePerson({ name: 'Test', timezone: 'Asia/Kolkata' }).person);
  await store.flush();
  const store2 = new Store(path, { seedPeopleFn: seedPeople });
  assert.equal((await store2.load()).people.length, 5);
});
test('store: corrupt main file recovers from backup, quarantines corrupt', async () => {
  const dir = await mkdtemp(join(tmpdir(), '37m-'));
  const path = join(dir, 'db.json');
  const store = new Store(path, { seedPeopleFn: seedPeople });
  await store.load(); await store.flush(); await store.flush(); // ensure .bak exists
  await writeFile(path, '{corrupt!!!');
  const store2 = new Store(path, { seedPeopleFn: seedPeople });
  const db = await store2.load();
  assert.equal(store2.recovered, 'backup');
  assert.equal(db.people.length, 4);
});
test('idempotency: replay within TTL, expire after', () => {
  const db = freshDb();
  idempotencyPut(db, 'k1', 200, { ok: true }, 1000);
  assert.equal(idempotencyGet(db, 'k1', 2000).status, 200);
  assert.equal(idempotencyGet(db, 'k1', 1000 + 25 * 3600 * 1000), null);
});
test('migrate keeps stamps and transcript', () => {
  const { db } = migrate({ state: { ...initialState(), transcript: 'hello', stamps: [{ stop: 'x' }] }, people: [] });
  assert.equal(db.voice.transcript, 'hello');
  assert.equal(db.state.stamps.length, 1);
});

// --- security ---------------------------------------------------------------
test('owner auth: bearer, wrong token, unconfigured', () => {
  const req = t => ({ headers: t ? { authorization: `Bearer ${t}` } : {} });
  assert.equal(ownerAuthorized(req('secret'), { OWNER_TOKEN: 'secret' }).ok, true);
  assert.equal(ownerAuthorized(req('wrong'), { OWNER_TOKEN: 'secret' }).ok, false);
  assert.equal(ownerAuthorized(req('secret'), {}).configured, false);
  assert.equal(constantTimeEqual('a', 'ab'), false);
});
test('rate limiter blocks over max, resets next window', () => {
  const rl = new RateLimiter({ windowMs: 1000, max: 2 });
  assert.equal(rl.check('ip', 0).allowed, true);
  assert.equal(rl.check('ip', 10).allowed, true);
  assert.equal(rl.check('ip', 20).allowed, false);
  assert.equal(rl.check('ip', 2000).allowed, true);
});
test('signed card token: valid, expired, forged, wrong card', () => {
  const secret = 'test-secret';
  const tok = signCardToken('card_1', secret, Date.now() + 60000);
  assert.equal(verifyCardToken('card_1', tok, secret).ok, true);
  assert.equal(verifyCardToken('card_2', tok, secret).ok, false);
  assert.equal(verifyCardToken('card_1', tok.replace(/.$/, 'x'), secret).ok, false);
  const old = signCardToken('card_1', secret, Date.now() - 1000);
  assert.equal(verifyCardToken('card_1', old, secret).reason, 'expired');
});

// --- agent depth --------------------------------------------------------------
test('dedupe: rebuilds never duplicate person+midnight job', () => {
  const db = freshDb();
  buildQueue(db, new Date('2026-12-26T12:00:00Z'));
  buildQueue(db, new Date('2026-12-27T12:00:00Z'));
  buildQueue(db, new Date('2026-12-28T12:00:00Z'));
  assert.equal(db.queue.filter(q => q.status === 'scheduled').length, 4);
  const keys = db.queue.map(q => q.dedupeKey);
  assert.equal(new Set(keys).size, keys.length);
});
test('catch-up after sleep: late delivery labelled late, ledger written', async () => {
  const db = onePersonDb({ name: 'Mummy', city: 'Meerut', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link', autoApprove: true });
  db.agent.lastTickAt = '2026-12-31T10:00:00.000Z';
  // Wakes 2h after her midnight (18:30Z), within grace: sends, labelled late.
  const events = await schedulerTick(db, new Date('2026-12-31T20:30:00Z'),
    { channelReady: () => true, send: async () => ({ status: 'ok' }) });
  assert.ok(events.some(e => e.type === 'sent' && e.late === true));
  assert.equal(db.queue[0].status, 'sent');
  assert.equal(db.cards[0].late, true);
  assert.equal(db.ledger[0].status, 'sent');
  assert.ok(db.agent.lastCatchUp);
});
test('missed beyond grace: ghost stamp, never sent', async () => {
  const db = onePersonDb({ name: 'Mummy', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link', autoApprove: true });
  let sent = false;
  await schedulerTick(db, new Date('2027-01-02T00:00:00Z'),
    { channelReady: () => true, send: async () => { sent = true; return { status: 'ok' }; } });
  assert.equal(sent, false);
  assert.equal(db.queue[0].status, 'missed');
  assert.equal(db.state.stamps[0].ghost, true);
});
test('empty cocoa at midnight: missed + ghost, send not attempted', async () => {
  const db = onePersonDb({ name: 'Mummy', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link', autoApprove: true });
  db.state.cocoa = 5;
  let sent = false;
  const events = await schedulerTick(db, new Date('2026-12-31T18:31:00Z'),
    { channelReady: () => true, send: async () => { sent = true; return { status: 'ok' }; } });
  assert.equal(sent, false);
  assert.ok(events.some(e => e.reason === 'cocoa-empty'));
  assert.equal(db.state.stamps[0].ghost, true);
});
test('retry with backoff then dead-letter after max attempts', async () => {
  const db = onePersonDb({ name: 'Aunty', timezone: 'America/Toronto', occasionDate: '01-01', channel: 'telegram', contact: '123', autoApprove: true });
  db.settings.maxAttempts = 2;
  const deps = { channelReady: () => true, send: async () => ({ status: 'ERROR', error: 'boom', retryable: true }) };
  await schedulerTick(db, new Date('2027-01-01T05:01:00Z'), deps);
  assert.equal(db.queue[0].status, 'failed');
  assert.ok(db.queue[0].nextAttemptAt > '2027-01-01T05:01:00Z');
  // Backoff respected: immediate tick does not retry.
  await schedulerTick(db, new Date('2027-01-01T05:01:10Z'), deps);
  assert.equal(db.queue[0].attempts, 1);
  await schedulerTick(db, new Date('2027-01-01T07:00:00Z'), deps);
  assert.equal(db.queue[0].status, 'dead_letter');
  assert.equal(db.cards[0].status, 'failed');
  assert.ok(db.ledger.some(l => l.status === 'dead_letter'));
});
test('eggnog: early delivery refused deterministically, stamp crooked after', async () => {
  const db = onePersonDb({ name: 'Sina', timezone: 'Pacific/Apia', occasionDate: '01-01', channel: 'link', autoApprove: true });
  buildQueue(db, new Date('2026-12-30T00:00:00Z'));
  db.state.wild = true;
  assert.equal(tryEarlyDelivery(db, db.queue[0], new Date('2026-12-30T00:00:00Z')), true);
  assert.equal(db.state.refusals, 1);
  await schedulerTick(db, new Date('2026-12-31T11:01:00Z'),
    { channelReady: () => true, send: async () => ({ status: 'ok' }) });
  assert.equal(db.state.stamps[0].crooked, true);
  assert.equal(db.state.wild, false);
});
test('double-send impossible: sent job never re-sends on later ticks', async () => {
  const db = onePersonDb({ name: 'Mummy', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link', autoApprove: true });
  let sends = 0;
  const deps = { channelReady: () => true, send: async () => { sends++; return { status: 'ok' }; } };
  await schedulerTick(db, new Date('2026-12-31T18:31:00Z'), deps);
  await schedulerTick(db, new Date('2026-12-31T18:32:00Z'), deps);
  await schedulerTick(db, new Date('2026-12-31T19:00:00Z'), deps);
  assert.equal(sends, 1);
});
test('validation: bad email/phone/telegram/date rejected, text sanitized', () => {
  assert.ok(validatePerson({ name: 'X', timezone: 'Asia/Kolkata', channel: 'email', contact: 'nope' }).errors.length);
  assert.ok(validatePerson({ name: 'X', timezone: 'Asia/Kolkata', occasionDate: '13-40' }).errors.length);
  assert.ok(validatePerson({ name: 'X', timezone: 'Asia/Kolkata', channel: 'telegram', contact: 'abc' }).errors.length);
  const { person } = validatePerson({ name: '<script>X</script>', timezone: 'Asia/Kolkata' });
  assert.ok(!person.name.includes('<'));
});

// --- memory -------------------------------------------------------------------
test('memory: duplicate merges, contradiction supersedes, personalization changes greeting', () => {
  const db = freshDb();
  const p = db.people[1]; // Mummy, hindi/aarti note
  addMemory(db, p.id, 'Keep it short and warm in Hindi');
  const dup = addMemory(db, p.id, 'Keep it short and warm in Hindi');
  assert.equal(dup.status, 'duplicate-merged');
  addMemory(db, p.id, 'She loves long English jokes');
  const contra = addMemory(db, p.id, 'Do not send English jokes anymore');
  assert.equal(contra.status, 'contradiction-superseded');
  assert.ok(!activeMemories(db, p.id).some(m => m.text.includes('loves long')));
  const pers = personalizationFor(db, p);
  assert.equal(pers.language, 'hindi-first');
  const g = personalizeGreeting('Happy New Year, Mummy — your midnight.', p, pers);
  assert.ok(g.startsWith('Naya saal mubarak'));
});
test('in-memory vector stub: namespaced recall (test only)', async () => {
  const stub = new InMemoryVectorStub();
  await stub.upsert('person-a', [{ id: '1', text: 'loves hindi voice notes' }]);
  const r = await stub.query('person-a', 'hindi voice');
  assert.equal(r.stub, true);
  assert.equal(r.matches[0].id, '1');
  assert.equal((await stub.query('person-b', 'hindi')).matches.length, 0);
});

// --- connectors (stubbed fetch) -------------------------------------------------
function stubFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url, opts }); return handler(url, opts); };
  fn.calls = calls; return fn;
}
const jsonRes = (obj, status = 200) => ({ ok: status < 300, status,
  text: async () => JSON.stringify(obj), arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(obj)).buffer });

test('connectors: NOT_CONFIGURED everywhere without keys/gateway, zero fake ok', async () => {
  const c = createConnectors({ env: {}, fetchImpl: async () => { throw new Error('must not fetch'); }, discover: async () => ({}) });
  assert.equal((await c.deepgramTTS('hi')).status, 'NOT_CONFIGURED');
  assert.equal((await c.deepgramSTT(Buffer.from('x'))).status, 'NOT_CONFIGURED');
  assert.equal((await c.pineconeRecall('p1', 'hi')).status, 'NOT_CONFIGURED');
  assert.equal((await c.boxUpload('a.json', '{}', 'application/json')).status, 'NOT_CONFIGURED');
  assert.equal((await c.sendEmail({ to: 'a@b.co', subject: 's' })).status, 'NOT_CONFIGURED');
  assert.equal((await c.sendTelegram({ chatId: '1', text: 'hi' })).status, 'NOT_CONFIGURED');
  assert.equal((await c.sendWhatsApp({ to: '+91', text: 'hi' })).status, 'NOT_CONFIGURED');
  const s = await c.status();
  assert.ok(Object.entries(s).filter(([k]) => !k.startsWith('_')).every(([, v]) => v.status === 'NOT_CONFIGURED'));
});
test('connectors: gateway discovery maps provider to gateway base, no key sent', async () => {
  const fetchImpl = stubFetch(async () => jsonRes({ results: { channels: [{ alternatives: [{ transcript: 'hello', confidence: 0.9 }] }] } }));
  const c = createConnectors({ env: { SPRITE_NAME: 'x' }, fetchImpl,
    discover: async () => ({ deepgram: 'https://gw.example/deepgram' }) });
  const out = await c.deepgramSTT(Buffer.from('audio'), 'audio/webm');
  assert.equal(out.transcript, 'hello');
  assert.ok(fetchImpl.calls[0].url.startsWith('https://gw.example/deepgram/v1/listen'));
  assert.ok(!fetchImpl.calls[0].opts.headers.Authorization);
  assert.equal((await c.status()).deepgram.via, 'sprites-gateway');
});
test('connectors: concurrent status calls share one discovery flight', async () => {
  let discoveries = 0;
  const c = createConnectors({ env: {}, fetchImpl: async () => { throw new Error('must not fetch'); },
    discover: async () => { discoveries++; await new Promise((r) => setTimeout(r, 30)); return { deepgram: 'https://gw.example/deepgram' }; } });
  const [a, b, ch] = await Promise.all([c.status(), c.status(), c.channelStatus()]);
  assert.equal(discoveries, 1);
  assert.equal(a.deepgram.status, 'configured');
  assert.equal(b.deepgram.status, 'configured');
  assert.equal(ch.link.connected, true);
});
test('discovery parse: real sprite-env shape, catalog never counts as connected', () => {
  const out = JSON.stringify({
    available: [{ provider: 'deepgram', display_name: 'Deepgram' }, { provider: 'box' }],
    connections: [{ provider: 'deepgram', id: 'abc',
      gateway_base_url: 'http://sprite.internal/v1/gateway/deepgram/abc',
      access_policy: { name_prefix: '37-midnights' } }],
    feedback: {}, restricted: [],
  });
  assert.deepEqual(parseConnectorDiscovery(out),
    { deepgram: 'http://sprite.internal/v1/gateway/deepgram/abc' });
  assert.deepEqual(parseConnectorDiscovery('{"available":[{"provider":"box"}],"connections":[]}'), {});
  assert.deepEqual(parseConnectorDiscovery('garbage'), {});
  assert.deepEqual(parseConnectorDiscovery(''), {});
});
test('deepgram TTS chunks long text and concatenates audio', async () => {
  const fetchImpl = stubFetch(async () => ({ ok: true, status: 200,
    text: async () => '', arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }));
  const c = createConnectors({ env: { DEEPGRAM_API_KEY: 'k' }, fetchImpl, discover: async () => ({}) });
  const long = 'Sentence one is here. '.repeat(200); // ~4600 chars
  const out = await c.deepgramTTS(long);
  assert.equal(out.status, 'ok');
  assert.ok(out.chunks >= 3);
  assert.equal(out.audio.length, out.chunks * 3);
  assert.equal(out.contentType, 'audio/mpeg');
});
test('connector error mapping: 429/500 retryable, 400 not', async () => {
  for (const [status, retryable] of [[429, true], [500, true], [400, false], [401, false]]) {
    const c = createConnectors({ env: { DEEPGRAM_API_KEY: 'k' },
      fetchImpl: async () => jsonRes({ err: 'x' }, status), discover: async () => ({}) });
    await assert.rejects(() => c.deepgramSTT(Buffer.from('a')),
      e => e instanceof ConnectorError && e.status === status && e.retryable === retryable);
  }
});
test('pinecone integrated mode: upsert ndjson + search shape, namespaced', async () => {
  const fetchImpl = stubFetch(async url => url.includes('/search')
    ? jsonRes({ result: { hits: [{ _id: 'm1', _score: 0.9, fields: { text: 'hindi first' } }] } })
    : jsonRes({ upserted: 1 }));
  const c = createConnectors({ env: { PINECONE_API_KEY: 'k', PINECONE_INDEX_HOST: 'idx.pinecone.io' },
    fetchImpl, discover: async () => ({}) });
  await c.pineconeUpsert('Person_1', [{ id: 'm1', text: 'hindi first' }]);
  assert.ok(fetchImpl.calls[0].url.includes('/records/namespaces/person-person_1/upsert'));
  const r = await c.pineconeRecall('Person_1', 'greeting');
  assert.equal(r.matches[0].metadata.text, 'hindi first');
});
test('box: first upload creates, second uploads new version of same file', async () => {
  const fetchImpl = stubFetch(async () => jsonRes({ entries: [{ id: 'file123', file_version: { id: 'v2' } }] }));
  const c = createConnectors({ env: { BOX_ACCESS_TOKEN: 't' }, fetchImpl, discover: async () => ({}) });
  const first = await c.boxUpload('37-midnights-passport.json', '{}', 'application/json');
  assert.equal(first.fileId, 'file123');
  assert.ok(fetchImpl.calls[0].url.endsWith('/files/content'));
  await c.boxUpload('37-midnights-passport.json', '{"a":1}', 'application/json', first.fileId);
  assert.ok(fetchImpl.calls[1].url.endsWith('/files/file123/content'));
});
test('box gateway: upload/list/download use gateway paths, not direct Box paths', async () => {
  const fetchImpl = stubFetch(async (url) => url.includes('/folders/')
    ? jsonRes({ entries: [{ id: 'file123', name: '37-midnights-passport.json' }] })
    : jsonRes({ entries: [{ id: 'file123', file_version: { id: 'v1' } }] }));
  const c = createConnectors({ env: {}, fetchImpl,
    discover: async () => ({ box: 'http://sprite.internal/v1/gateway/box/abc' }) });
  await c.boxUpload('37-midnights-passport.json', '{}', 'application/json');
  assert.equal(fetchImpl.calls[0].url, 'http://sprite.internal/v1/gateway/box/abc/upload/files/content');
  await c.boxUpload('37-midnights-passport.json', '{"a":1}', 'application/json', 'file123');
  assert.equal(fetchImpl.calls[1].url, 'http://sprite.internal/v1/gateway/box/abc/upload/files/file123/content');
  const list = await c.boxList();
  assert.equal(fetchImpl.calls[2].url, 'http://sprite.internal/v1/gateway/box/abc/2.0/folders/0/items?fields=id,name,size,modified_at,file_version');
  assert.equal(list.entries[0].id, 'file123');
});
test('whatsapp: missing workspace/channel is NOT_CONFIGURED, template body shape', async () => {
  const c1 = createConnectors({ env: { BIRD_API_KEY: 'k' }, fetchImpl: async () => jsonRes({}), discover: async () => ({}) });
  assert.equal((await c1.sendWhatsApp({ to: '+910000000000', text: 'hi' })).status, 'NOT_CONFIGURED');
  const fetchImpl = stubFetch(async () => jsonRes({ id: 'msg1' }));
  const c2 = createConnectors({ env: { BIRD_API_KEY: 'k', BIRD_WORKSPACE_ID: 'ws', BIRD_WHATSAPP_CHANNEL_ID: 'ch', BIRD_WHATSAPP_TEMPLATE_ID: 'tpl' },
    fetchImpl, discover: async () => ({}) });
  const out = await c2.sendWhatsApp({ to: '+910000000000', text: 'hi' });
  assert.equal(out.template, true);
  assert.ok(JSON.parse(fetchImpl.calls[0].opts.body).template);
});

// --- archive ---------------------------------------------------------------------
test('archive: local mirror saves/restores stamps+stain, box labelled local-only', async () => {
  const dir = await mkdtemp(join(tmpdir(), '37m-arc-'));
  const db = freshDb();
  db.state.stain = true;
  db.state.stamps.push({ stop: 'j1', place: 'Meerut', crooked: true, ghost: false });
  const arc = new Archive(dir, createConnectors({ env: {}, discover: async () => ({}) }));
  const saved = await arc.save(db);
  assert.equal(saved.box.location, 'local-only');
  assert.equal(saved.local.stamps, 1);
  db.state.stamps = []; db.state.stain = false;
  const restored = await arc.restoreLocal(db);
  assert.equal(restored.stamps, 1);
  assert.equal(db.state.stain, true);
  const list = await arc.list(db);
  assert.ok(list.localFiles.includes('latest.json'));
});

test('pinecone gateway mode: ensure index, embed, vectors upsert/query namespaced', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, body: opts.body });
    const json = o => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if (url.endsWith('/indexes') && !opts.method) return json({ indexes: [{ name: '37-midnights-memory', status: { ready: true }, host: 'h.pinecone.io' }] });
    if (url.endsWith('/embed')) return json({ data: [{ values: [0.1, 0.2] }] });
    if (url.includes('/vectors/upsert')) return json({ upsertedCount: 1 });
    if (url.includes('/query')) return json({ matches: [{ id: 'm1', score: 0.9, metadata: { text: 'hindi first' } }] });
    return json({});
  };
  const c = createConnectors({ env: { SPRITES_DISCOVERY: '1' }, fetchImpl,
    discover: async () => ({ pinecone: 'http://sprite.internal/v1/gateway/pinecone/abc' }) });
  const up = await c.pineconeUpsert('Person_1', [{ id: 'm1', text: 'hindi first' }]);
  assert.equal(up.status, 'ok'); assert.equal(up.index, '37-midnights-memory');
  const r = await c.pineconeRecall('Person_1', 'greeting');
  assert.equal(r.matches[0].metadata.text, 'hindi first');
  assert.ok(calls.some(x => x.url.includes('/indexes/37-midnights-memory/vectors/upsert')));
  assert.ok(JSON.parse(calls.find(x => x.url.includes('/query')).body).namespace === 'person-person_1');
});

test('agentmail gateway: inbox discovered via auth/me, send uses it', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(url);
    const json = o => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if (url.endsWith('/v0/auth/me')) return json({ inbox_id: 'postman@agentmail.to' });
    if (url.includes('/messages/send')) return json({ message_id: 'msg_1', thread_id: 'thr_1' });
    return json({});
  };
  const c = createConnectors({ env: { SPRITES_DISCOVERY: '1' }, fetchImpl,
    discover: async () => ({ agentmail: 'http://sprite.internal/v1/gateway/agentmail/abc' }) });
  const setup = await c.emailSetup();
  assert.equal(setup.inbox, 'postman@agentmail.to');
  const sent = await c.sendEmail({ to: 'a@b.co', subject: 's', text: 'hi' });
  assert.equal(sent.status, 'ok'); assert.equal(sent.id, 'msg_1'); assert.equal(sent.provider, 'agentmail');
  assert.ok(calls.some(u => u.includes('/v0/inboxes/postman%40agentmail.to/messages/send')));
});

test('memory depth: taught fact visibly changes greeting, contradiction replaces it', () => {
  const db = freshDb();
  const p = validatePerson({ name: 'Aayushi', timezone: 'Asia/Kolkata', occasion: 'just-because' }).person;
  db.people = [p];
  addMemory(db, p.id, 'She loves cutting chai at sunrise');
  let g = personalizeGreeting('No reason, Aayushi.', p, personalizationFor(db, p));
  assert.match(g, /cutting chai at sunrise/);
  const contra = addMemory(db, p.id, 'Do not mention chai anymore');
  assert.equal(contra.status, 'contradiction-superseded');
  g = personalizeGreeting('No reason, Aayushi.', p, personalizationFor(db, p));
  assert.doesNotMatch(g, /cutting chai/);
});

test('scheduler depth: voice prepared before send, ledger has provider + audio, diary written', async () => {
  const db = onePersonDb({ name: 'Aayushi', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'email', contact: 'a@example.com', autoApprove: true });
  const order = [];
  const events = await schedulerTick(db, new Date('2026-12-31T18:31:00Z'), {
    channelReady: () => true,
    prepareVoice: async card => { order.push('voice'); card.audioId = 'aud_test'; card.voiceStatus = 'deepgram-tts'; },
    send: async (job, person, card) => { order.push('send'); assert.equal(card.audioId, 'aud_test'); return { status: 'ok', id: 'msg_42', threadId: 'thr_42' }; },
  });
  assert.deepEqual(order, ['voice', 'send']);
  assert.ok(events.some(e => e.type === 'sent'));
  assert.equal(db.ledger[0].providerId, 'msg_42');
  assert.equal(db.ledger[0].audioId, 'aud_test');
  assert.ok(db.diary.some(d => d.kind === 'sent'));
  assert.equal(db.state.stamps.length, 1);
});

test('pinecone delete + agentmail inbound list/read shapes', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, body: opts.body });
    const json = o => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if (url.includes('/vectors/delete')) return json({});
    if (url.endsWith('/v0/auth/me')) return json({ inbox_id: 'postman@agentmail.to' });
    if (url.includes('/messages?')) return json({ messages: [{ message_id: 'm1', subject: 'Re: postcard' }] });
    if (url.includes('/messages/')) return json({ message_id: 'm1', subject: 'Re: postcard', text: 'Thank you' });
    return json({});
  };
  const c = createConnectors({ env: { SPRITES_DISCOVERY: '1' }, fetchImpl,
    discover: async () => ({ pinecone: 'http://gw/pinecone', agentmail: 'http://gw/agentmail' }) });
  const del = await c.pineconeDelete('Person_1', ['old1']);
  assert.equal(del.deleted, 1);
  assert.ok(calls.some(x => x.url.includes('/indexes/37-midnights-memory/vectors/delete')));
  const inbox = await c.emailInboxMessages({ limit: 5 });
  assert.equal(inbox.count, 1);
  const msg = await c.emailMessage('m1');
  assert.equal(msg.message.text, 'Thank you');
});


test('clientKey: spoofed XFF from a public peer is ignored, proxy-appended entry wins', () => {
  const spoof = { headers: { 'x-forwarded-for': '1.2.3.4' }, socket: { remoteAddress: '203.0.113.9' } };
  assert.equal(clientKey(spoof), '203.0.113.9');
  const proxied = { headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.7' }, socket: { remoteAddress: '10.0.0.2' } };
  assert.equal(clientKey(proxied), '198.51.100.7');
  assert.equal(clientKey({ headers: {}, socket: { remoteAddress: '::ffff:127.0.0.1' } }), '::ffff:127.0.0.1');
});
test('greeting: transcript that already greets is not duplicated; pronoun is she', () => {
  const p = validatePerson({ name: 'Aayushi', timezone: 'Asia/Kolkata', occasion: 'new-year' }).person;
  const g = greetingFor(p, 'Naya saal mubarak, Aayushi. Happy New Year from me.');
  assert.equal(g, 'Naya saal mubarak, Aayushi. Happy New Year from me.');
  assert.match(greetingFor(p, 'Exam ke liye all the best'), /all the best — Happy New Year, Aayushi/);
  const db = freshDb(); db.people = [p];
  addMemory(db, p.id, 'She loves cutting chai at sunrise');
  const g2 = personalizeGreeting(greetingFor(p), p, personalizationFor(db, p));
  assert.match(g2, /She remembered:/);
  assert.doesNotMatch(g2, /\bHe remembered\b/);
});
test('timeline labels derive from actual DST offset; progress targets upcoming new year', () => {
  const tl = newYearTimeline(2027);
  assert.equal(tl.find(x => x.place === 'Auckland').label, 'UTC+13');
  assert.equal(tl.find(x => x.place === 'Sydney').label, 'UTC+11');
  const p = midnightProgress(new Date('2026-12-28T12:00:00Z'));
  assert.equal(p.year, 2027); assert.equal(p.passed, 0); assert.equal(p.remaining, 37);
  assert.equal(p.next.place, 'Kiritimati, Kiribati');
});
