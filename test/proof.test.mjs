// The 60-second proof: validation, caps, session namespaces, and
// honest per-connector failure. Connectors are faked only at the
// gateway boundary; orchestration and greeting logic are real.
import { test } from 'node:test';
import assert from 'node:assert';
import { validateProofInput, checkProofCaps, proofNamespace, proofGreetings, runProof, retryTransient } from '../src/proof.mjs';

const good = { name: 'Asha', cityId: 'delhi', memoryId: 'chai' };

test('proof validation: curated city/memory, no contact details ever', () => {
  const ok = validateProofInput(good);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.city.city, 'Delhi');
  assert.equal(ok.value.city.timezone, 'Asia/Kolkata');

  assert.ok(validateProofInput({ ...good, cityId: 'free-text-city' }).errors.length);
  assert.ok(validateProofInput({ ...good, memoryId: 'nope' }).errors.length);
  assert.ok(validateProofInput({ ...good, name: 'asha@example.com' }).errors.length);
  assert.ok(validateProofInput({ ...good, email: 'a@b.com' }).errors.length);
  assert.ok(validateProofInput({ ...good, address: '1 Some Street' }).errors.length);
  assert.ok(validateProofInput({ ...good, name: '<script>' }).errors.length);
  assert.ok(validateProofInput({ ...good, name: 'A'.repeat(80) }).errors.length === 0); // capped, not crashed
  assert.ok(validateProofInput({ ...good, memoryId: 'custom', customMemory: 'call me 9876543210' }).errors.length);
  assert.ok(validateProofInput({ ...good, memoryId: 'custom', customMemory: 'see https://x.example' }).errors.length);
  const custom = validateProofInput({ ...good, memoryId: 'custom', customMemory: '  loves   old Hindi songs <b>  ' });
  assert.deepEqual(custom.errors, []);
  assert.ok(!custom.value.memory.memory.includes('<'));
  assert.ok(custom.value.memory.memory.length <= 80);
});

test('proof caps: 3 per session per hour, global daily budget', () => {
  const now = Date.now();
  assert.equal(checkProofCaps({ sessionRuns: [now, now], usage: null, now }).ok, true);
  const capped = checkProofCaps({ sessionRuns: [now, now, now], usage: null, now });
  assert.equal(capped.ok, false); assert.equal(capped.code, 'session-cap');
  // Runs older than an hour no longer count.
  assert.equal(checkProofCaps({ sessionRuns: [now - 3700000, now - 3700000, now - 3700000], usage: null, now }).ok, true);
  const day = new Date(now).toISOString().slice(0, 10);
  const global = checkProofCaps({ sessionRuns: [], usage: { day, count: 120 }, now });
  assert.equal(global.ok, false); assert.equal(global.code, 'global-cap');
  // Yesterday's usage does not block today.
  assert.equal(checkProofCaps({ sessionRuns: [], usage: { day: '2000-01-01', count: 999 }, now }).ok, true);
});

test('proof namespace is session-scoped and does not leak the session id', () => {
  const a = proofNamespace('session-aaaa');
  const b = proofNamespace('session-bbbb');
  assert.notEqual(a, b);
  assert.match(a, /^proof-[0-9a-f]{20}$/);
  assert.ok(!a.includes('session'));
});

test('greeting visibly changes only with recalled memory', () => {
  const { value } = validateProofInput(good);
  const none = proofGreetings(value, null);
  assert.equal(none.after, null);
  assert.match(none.before, /Asha/); assert.match(none.before, /Delhi/);
  assert.ok(!/chai/i.test(none.before));
  const withMem = proofGreetings(value, 'Asha in Delhi: loves a quiet cup of chai before the day begins');
  assert.match(withMem.after, /chai/);
  assert.notEqual(withMem.after, withMem.before);
  assert.ok(withMem.after.length <= 340);
});

function fakeConnectors(overrides = {}) {
  const store = new Map();
  return {
    store,
    async pineconeUpsert(_p, records, ns) {
      for (const r of records) store.set(`${ns}:${r.id}`, r.text);
      return { status: 'ok', namespace: ns, index: 'test-index' };
    },
    async pineconeRecall(_p, _q, _k, ns) {
      const matches = [...store.entries()].filter(([k]) => k.startsWith(`${ns}:`))
        .map(([k, text]) => ({ id: k.split(':')[1], score: 0.91, metadata: { text } }));
      return { status: 'ok', namespace: ns, matches };
    },
    async deepgramTTS(text) { return { status: 'ok', audio: Buffer.from(`MP3:${text}`), contentType: 'audio/mpeg' }; },
    async boxUpload(name, body) { return { status: 'ok', fileId: 'box-123', version: 'v1' }; },
    ...overrides,
  };
}

test('runProof: store → recall changes greeting → TTS → Box stamp', async () => {
  const { value } = validateProofInput(good);
  const connectors = fakeConnectors();
  const r = await runProof({ input: value, sessionId: 'sess-1', runId: 'run_test1', connectors });
  assert.equal(r.pinecone.status, 'ok');
  assert.match(r.pinecone.recalledText, /chai/);
  assert.equal(r.pinecone.namespace, proofNamespace('sess-1'));
  assert.match(r.greetings.after, /chai/);
  assert.ok(!/chai/i.test(r.greetings.before));
  assert.equal(r.deepgram.status, 'ok');
  assert.ok(r.deepgram.bytes > 0);
  assert.match(r.deepgram.text, /chai/); // spoken text is the with-memory greeting
  assert.equal(r.box.status, 'ok');
  assert.equal(r.box.fileId, 'box-123');
  assert.match(r.box.fileName, /nini-proof-stamp-run_test1\.txt/);

  // Another session's namespace cannot recall this memory.
  const other = await connectors.pineconeRecall(null, 'chai?', 3, proofNamespace('sess-2'));
  assert.equal(other.matches.length, 0);
});

test('runProof: connector failure is honest, never faked', async () => {
  const { value } = validateProofInput(good);
  const connectors = fakeConnectors({
    async pineconeUpsert() { return { status: 'NOT_CONFIGURED' }; },
    async deepgramTTS() { throw new Error('deepgram 503: down'); },
    async boxUpload() { return { status: 'NOT_CONFIGURED' }; },
  });
  const r = await runProof({ input: value, sessionId: 'sess-1', runId: 'run_test2', connectors, recallDelays: [0] });
  assert.equal(r.pinecone.status, 'NOT_CONFIGURED');
  assert.equal(r.pinecone.recalledText, null);
  assert.equal(r.greetings.after, null); // no memory claim without recall
  assert.equal(r.deepgram.status, 'ERROR');
  assert.equal(r.box.status, 'NOT_CONFIGURED');
  assert.equal(r.box.fileId, undefined);
});

test('runProof: a stale memory from an earlier run is never passed off as the new one', async () => {
  const { value } = validateProofInput({ name: 'Ben', cityId: 'london', memoryId: 'chai' });
  const connectors = fakeConnectors({
    async pineconeRecall() {
      return { status: 'ok', matches: [{ id: 'proof-old-run', score: 0.9,
        metadata: { text: 'Asha in Delhi: has an exam tomorrow' } }] };
    },
  });
  const r = await runProof({ input: value, sessionId: 'sess-1', runId: 'run_test3', connectors, recallDelays: [0, 0] });
  assert.equal(r.pinecone.status, 'NO_MATCH');
  assert.equal(r.pinecone.recalledText, null);
  assert.equal(r.greetings.after, null);
});

test('transient gateway 502 is retried; permanent failure is not', async () => {
  let calls = 0;
  const flaky = async () => { calls++; if (calls < 3) throw Object.assign(new Error('pinecone 502'), { status: 502, retryable: true }); return { status: 'ok' }; };
  assert.equal((await retryTransient(flaky, [0, 0])).status, 'ok');
  assert.equal(calls, 3);
  let calls2 = 0;
  const dead = async () => { calls2++; throw Object.assign(new Error('bad request'), { status: 400 }); };
  await assert.rejects(retryTransient(dead, [0, 0]));
  assert.equal(calls2, 1);
  // End-to-end: first upsert 502s, proof still completes honestly.
  const { value } = validateProofInput(good);
  let upserts = 0;
  const base = fakeConnectors();
  const connectors = { ...base, async pineconeUpsert(...a) { upserts++; if (upserts === 1) throw Object.assign(new Error('gateway 502'), { status: 502, retryable: true }); return base.pineconeUpsert(...a); } };
  const r = await runProof({ input: value, sessionId: 's-retry', runId: 'run-retry', connectors, recallDelays: [0], retryDelays: [0] });
  assert.equal(r.pinecone.status, 'ok');
  assert.equal(r.box.status, 'ok');
});
