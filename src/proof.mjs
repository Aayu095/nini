// "Try her for real" — the 60-second proof. A judge teaches Nini one
// small memory; she stores it in Pinecone (namespace scoped to that
// visitor's session), recalls it, speaks the changed greeting with
// Deepgram TTS (synthetic voice, labelled), and archives a stamp
// postcard to Box. Every step reports its real status; a failed
// connector is an honest error on screen, never a fake success.
//
// Privacy shape: name + curated city + one small memory only. There is
// deliberately NO email/address field and nothing is ever sent to the
// visitor. The memory lives in the visitor's own Pinecone namespace
// until they press "forget" (DELETE /api/proof/memory); the stamp file
// stays in the owner's Box as proof of the run.
import { createHash } from 'node:crypto';
import { cleanText } from './security.mjs';

export const PROOF_CITIES = [
  { id: 'meerut', city: 'Meerut', timezone: 'Asia/Kolkata' },
  { id: 'delhi', city: 'Delhi', timezone: 'Asia/Kolkata' },
  { id: 'mumbai', city: 'Mumbai', timezone: 'Asia/Kolkata' },
  { id: 'bengaluru', city: 'Bengaluru', timezone: 'Asia/Kolkata' },
  { id: 'dubai', city: 'Dubai', timezone: 'Asia/Dubai' },
  { id: 'singapore', city: 'Singapore', timezone: 'Asia/Singapore' },
  { id: 'tokyo', city: 'Tokyo', timezone: 'Asia/Tokyo' },
  { id: 'sydney', city: 'Sydney', timezone: 'Australia/Sydney' },
  { id: 'auckland', city: 'Auckland', timezone: 'Pacific/Auckland' },
  { id: 'london', city: 'London', timezone: 'Europe/London' },
  { id: 'paris', city: 'Paris', timezone: 'Europe/Paris' },
  { id: 'new-york', city: 'New York', timezone: 'America/New_York' },
  { id: 'toronto', city: 'Toronto', timezone: 'America/Toronto' },
  { id: 'los-angeles', city: 'Los Angeles', timezone: 'America/Los_Angeles' },
  { id: 'sao-paulo', city: 'São Paulo', timezone: 'America/Sao_Paulo' },
  { id: 'apia', city: 'Apia', timezone: 'Pacific/Apia' },
];

// Preset memories: `memory` is what Pinecone stores, `clause` is how it
// lands inside the spoken greeting.
export const PROOF_MEMORIES = [
  { id: 'chai', label: 'loves chai', memory: 'loves a quiet cup of chai before the day begins',
    clause: 'I remembered the quiet cup of chai you love — the kettle is already on in my heart.' },
  { id: 'exam', label: 'exam tomorrow', memory: 'has an exam tomorrow and gets nervous the night before',
    clause: 'I remembered your exam tomorrow. You have prepared. Breathe — I am proud of you already.' },
  { id: 'new-job', label: 'new job', memory: 'is starting a new job and is equal parts excited and nervous',
    clause: 'I remembered the new job. Nervous is just excited wearing a sweater — you will be wonderful.' },
  { id: 'song', label: 'favourite song', memory: 'has a favourite song that fixes almost any bad day',
    clause: 'I remembered your favourite song — consider this midnight humming it softly for you.' },
  { id: 'early-riser', label: 'early riser', memory: 'wakes before everyone else and loves the quiet house',
    clause: 'I remembered you love the quiet house before everyone wakes. This minute is yours.' },
];

export const PROOF_LIMITS = {
  sessionPerHour: 3,
  globalPerDay: 120,
  nameMax: 40,
  customMemoryMax: 80,
  ttsMaxChars: 340,
};

const CONTACTISH = /(@|https?:|www\.|\b\d{7,}\b)/i;

export function validateProofInput(body = {}) {
  const errors = [];
  if (/[<>{}]/.test(String(body.name ?? ''))) errors.push('name may only be letters, spaces, hyphens and apostrophes');
  const name = cleanText(body.name, PROOF_LIMITS.nameMax).replace(/\s+/g, ' ');
  if (!name) errors.push('a first name helps Nini greet you');
  else if (name.length < 2) errors.push('name is too short');
  else if (CONTACTISH.test(name) || !/^[\p{L}][\p{L}\s.'-]*$/u.test(name)) {
    errors.push('name may only be letters, spaces, hyphens and apostrophes — no emails or addresses, please');
  }
  const city = PROOF_CITIES.find(c => c.id === body.cityId);
  if (!city) errors.push('pick a city from the list');
  let memory = null;
  if (body.memoryId === 'custom') {
    const custom = cleanText(body.customMemory, PROOF_LIMITS.customMemoryMax).replace(/\s+/g, ' ');
    if (custom.length < 3) errors.push('tell her one small thing (3–80 characters)');
    else if (CONTACTISH.test(custom)) errors.push('keep it a small memory — no emails, links or phone numbers');
    else memory = { id: 'custom', label: custom, memory: custom.replace(/[.!]+$/, ''),
      clause: `I remembered what you told me: ${custom.replace(/[.!]+$/, '')}.` };
  } else {
    memory = PROOF_MEMORIES.find(m => m.id === body.memoryId) || null;
    if (!memory) errors.push('pick one small thing for her to remember');
  }
  // Defence in depth: an address-shaped field must never be honoured.
  for (const k of ['email', 'address', 'phone', 'to', 'contact']) {
    if (body[k]) errors.push('Nini does not need (or accept) contact details for this');
  }
  if (errors.length) return { errors };
  return { errors, value: { name, city, memory } };
}

export function proofGreetings({ name, city, memory }, recalledText = null) {
  const first = name.split(' ')[0];
  const before = `Happy midnight, ${first}. It is your big day in ${city.city}, ` +
    'and someone remembered you right on time. Love, Nini.';
  if (!recalledText) return { before, after: null };
  // The after-greeting is built from the text Pinecone actually returned.
  // Presets get their authored clause; a custom memory is quoted back
  // from the recalled record itself.
  const clause = memory.id !== 'custom'
    ? memory.clause
    : `I remembered what you told me: ${recalledText.replace(/^.*?:\s*/, '').replace(/[.!]+$/, '')}.`;
  const after = `Happy midnight, ${first}. It is your big day in ${city.city}. ${clause} Love, Nini.`
    .slice(0, PROOF_LIMITS.ttsMaxChars);
  return { before, after };
}

export function proofNamespace(sessionId) {
  const h = createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 20);
  return `proof-${h}`;
}

// Sliding-window session cap + persisted global daily cap. `usage` is
// the db.settings.proofUsage object ({day, count}); mutated in place.
export function checkProofCaps({ sessionRuns = [], usage, now = Date.now(),
  sessionPerHour = PROOF_LIMITS.sessionPerHour, globalPerDay = PROOF_LIMITS.globalPerDay }) {
  const recent = sessionRuns.filter(t => now - t < 3600000);
  if (recent.length >= sessionPerHour) {
    return { ok: false, code: 'session-cap', recent,
      message: `Nini has run ${sessionPerHour} real proofs for you this hour — let her nap a little and try again soon.` };
  }
  const day = new Date(now).toISOString().slice(0, 10);
  const count = usage?.day === day ? usage.count || 0 : 0;
  if (count >= globalPerDay) {
    return { ok: false, code: 'global-cap', recent,
      message: 'Nini has reached her real-proof budget for today. The story below still plays; come back tomorrow for a live one.' };
  }
  return { ok: true, recent, day, count };
}

export function proofStampText({ runId, name, city, greeting, recalledText, at }) {
  return [
    'NINI POST — proof stamp',
    `run: ${runId}`,
    `stamped: ${at}`,
    `for: ${name} · ${city.city} (${city.timezone}) · 00:00 local`,
    '',
    `“${greeting}”`,
    '',
    recalledText ? `remembered (recalled from Pinecone): ${recalledText}` : 'memory recall: unavailable this run',
    'voice: Deepgram text-to-speech, synthetic — the owner’s words, spoken for her.',
    'This stamp was archived to Box by Nini herself, live, during a 60-second proof.',
  ].join('\n');
}

// One transient gateway hiccup (the 502 seen live once) must not fail a
// judge's only proof run. Retry retryable failures (network, 408, 429,
// 5xx) with short backoff; honest final status if it still fails.
// Pinecone upsert is idempotent (same record id); a Box retry could in
// theory duplicate the stamp file, which is harmless proof either way.
export async function retryTransient(fn, delays = [600, 1500]) {
  let lastErr;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const r = await fn();
      const st = typeof r?.status === 'number' ? r.status : null;
      if (st !== null && (st === 408 || st === 429 || st >= 500) && attempt < delays.length) {
        await new Promise(res => setTimeout(res, delays[attempt])); continue;
      }
      return r;
    } catch (e) {
      lastErr = e;
      const retryable = e?.retryable || e?.status === 0 || e?.status === 408 || e?.status === 429 || e?.status >= 500;
      if (!retryable || attempt === delays.length) throw e;
      await new Promise(res => setTimeout(res, delays[attempt]));
    }
  }
  throw lastErr;
}

// Orchestration with injected connectors so tests can fake the gateway
// boundary (and only that boundary). Each service fails independently
// and honestly; the greeting only claims memory Pinecone returned.
export async function runProof({ input, sessionId, runId, connectors, now = new Date(),
  recallDelays = [0, 800, 1200, 1800, 2500, 3500], retryDelays = [600, 1500] }) {
  const { name, city, memory } = input;
  const namespace = proofNamespace(sessionId);
  const recordId = `proof-${runId}`;
  const storedText = `${name} in ${city.city}: ${memory.memory}`;
  const result = {
    runId, at: now.toISOString(),
    person: { name, city: city.city, timezone: city.timezone },
    memory: { label: memory.label, storedText },
    pinecone: { status: 'pending', namespace, recordId },
    deepgram: { status: 'pending' },
    box: { status: 'pending' },
    greetings: proofGreetings(input), brain: { status: 'pending' },
  };

  let recalledText = null;
  try {
    const up = await retryTransient(() => connectors.pineconeUpsert(null,
      [{ id: recordId, text: storedText, metadata: { kind: 'proof', city: city.city } }], namespace), retryDelays);
    if (up.status !== 'ok') throw Object.assign(new Error(up.status), { status: up.status });
    // Fresh upserts can take a moment to become queryable; retry for
    // ~10s. Only THIS run's record counts: an older memory from the
    // same session must never be presented as the new one.
    let match = null;
    for (const delay of recallDelays) {
      if (delay) await new Promise(r => setTimeout(r, delay));
      const rec = await retryTransient(() => connectors.pineconeRecall(null,
        `What small thing should Nini remember about ${name} in ${city.city}?`, 5, namespace), retryDelays);
      if (rec.status !== 'ok') throw Object.assign(new Error(rec.status), { status: rec.status });
      match = (rec.matches || []).find(m => m.id === recordId) || null;
      if (match) break;
    }
    recalledText = match?.metadata?.text || null;
    result.pinecone = { status: recalledText ? 'ok' : 'NO_MATCH', namespace, recordId,
      index: up.index || null, recalledText, score: match?.score ?? null };
  } catch (e) {
    result.pinecone = { status: e.status || 'ERROR', namespace, recordId,
      error: String(e.message || e).slice(0, 200), recalledText: null };
  }

  result.greetings = proofGreetings(input, recalledText);
  if (recalledText && connectors.brainThinkWish) {
    try {
      const b = await connectors.brainThinkWish({ name, city: city.city, occasion: 'their big day', memories: [recalledText] });
      result.brain = b?.status === 'ok' ? { status: 'ok', chosenDetail: b.chosenDetail, tone: b.tone, reason: b.reason, model: b.model } : { status: b?.status || 'ERROR', error: b?.error || null };
      if (b?.status === 'ok' && b.wish) result.greetings.after = b.wish;
    } catch (e) { result.brain = { status: 'ERROR', error: String(e.message || e).slice(0, 200) }; }
  } else result.brain = { status: recalledText ? 'NOT_CONFIGURED' : 'skipped-no-memory' };
  const spoken = result.greetings.after || result.greetings.before;

  try {
    const tts = await retryTransient(() => connectors.deepgramTTS(spoken.slice(0, PROOF_LIMITS.ttsMaxChars)), retryDelays);
    if (tts.status !== 'ok' || !tts.audio?.length) {
      result.deepgram = { status: tts.status || 'ERROR', error: tts.error || 'no audio returned' };
    } else {
      result.deepgram = { status: 'ok', bytes: tts.audio.length, contentType: tts.contentType,
        text: spoken, audio: tts.audio };
    }
  } catch (e) {
    result.deepgram = { status: 'ERROR', error: String(e.message || e).slice(0, 200) };
  }

  try {
    const fileName = `nini-proof-stamp-${runId}.txt`;
    const body = proofStampText({ runId, name, city, greeting: spoken, recalledText, at: result.at });
    const up = await retryTransient(() => connectors.boxUpload(fileName, body, 'text/plain'), retryDelays);
    if (up.status !== 'ok') result.box = { status: up.status, fileName };
    else result.box = { status: 'ok', fileName, fileId: up.fileId, version: up.version || null, bytes: Buffer.byteLength(body) };
  } catch (e) {
    result.box = { status: 'ERROR', error: String(e.message || e).slice(0, 200) };
  }
  return result;
}
