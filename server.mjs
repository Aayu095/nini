// Nini backend + her animated-cartoon world (dist/, built from web/).
// REST API under /api, signed postcard pages at /card/:id.
// Dashboard is open (no lock prompt): the server issues an HttpOnly
// dashboard session cookie automatically. Mutations need that session
// (or the optional OWNER_TOKEN for API use), a same-origin dashboard
// header, and are capped. Public scope: read-only real summary + capped
// real connector proof. No seeded/demo data, no secrets in the frontend.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { join, extname, normalize, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { randomUUID, createHash } from 'node:crypto';
import { poke, pourCocoa, marshmallow, eggnog, tryEarlyStamp, sleep } from './src/state.mjs';
import { createConnectors, shareLinks, ConnectorError } from './src/connectors.mjs';
import { validatePerson, buildQueue, schedulerTick, nextDeliveryFor, logActivity, ledgerAdd, diaryAdd, tryEarlyDelivery, greetingFor } from './src/agent.mjs';
import { midnightTimeline, newYearTimeline, midnightProgress, listTimeZones, formatInZone } from './src/time.mjs';
import { Store, idempotencyGet, idempotencyPut } from './src/store.mjs';
import { ownerAuthorized, RateLimiter, clientKey, signCardToken, verifyCardToken, newSecret, cleanText, isEmail } from './src/security.mjs';
import { addMemory, activeMemories, personalizationFor, personalizeGreeting } from './src/memory.mjs';
import { Archive, passportSnapshot } from './src/archive.mjs';
import { PROOF_CITIES, PROOF_MEMORIES, PROOF_LIMITS, validateProofInput, checkProofCaps, proofNamespace, runProof } from './src/proof.mjs';
import { uid } from './src/util.mjs';

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || 'data';
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://37-midnights-cau7r.sprites.app').replace(/\/$/, '');
const startedAt = new Date();

async function secretFile(name, envValue) {
  if (envValue) return { value: envValue, source: 'env' };
  const path = join(DATA_DIR, name);
  try { return { value: (await readFile(path, 'utf8')).trim(), source: path }; }
  catch {
    const value = newSecret();
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(path, value, { mode: 0o600 });
    await chmod(path, 0o600).catch(() => {});
    return { value, source: `${path} (generated)` };
  }
}
const ownerToken = await secretFile('.owner-token', process.env.OWNER_TOKEN);
const cardSecret = await secretFile('.card-secret', process.env.CARD_SECRET);
const env = { ...process.env, OWNER_TOKEN: ownerToken.value };

const store = new Store(join(DATA_DIR, 'db.json'), { seedPeopleFn: () => [] });
const db = await store.load();
// Real-only product: purge any previously seeded example people and their
// unsent queue/cards. Real people and sent history are never touched.
{
  const seededIds = new Set(db.people.filter(p => p.demo).map(p => p.id));
  if (seededIds.size) {
    db.people = db.people.filter(p => !seededIds.has(p.id));
    db.queue = db.queue.filter(q => !seededIds.has(q.personId) || ['sent','missed','dead_letter'].includes(q.status));
    db.cards = db.cards.filter(c => !seededIds.has(c.personId) || c.status === 'sent');
    delete db.demoState;
  }
}
db.agent.startedAt = startedAt.toISOString();
buildQueue(db);
logActivity(db, 'wake', 'Post office open. Checking whose midnight is next…');

const connectors = createConnectors();
const archive = new Archive(join(DATA_DIR, 'archive'), connectors);
const audioDir = join(DATA_DIR, 'audio');
await mkdir(audioDir, { recursive: true });

function signedCardUrl(card) {
  const exp = new Date(card.expiresAt || Date.now() + 30 * 86400000).getTime();
  return `${PUBLIC_URL}/card/${card.id}?t=${signCardToken(card.id, cardSecret.value, exp)}`;
}

// Audio links expire with their card, never after it. Standalone TTS
// (no card) gets a short 1h link instead of a long-lived one.
function signedAudioUrl(audioId, card = null) {
  const exp = card?.expiresAt ? new Date(card.expiresAt).getTime() : Date.now() + 3600000;
  return `${PUBLIC_URL}/api/voice/audio/${audioId}?t=${signCardToken(audioId, cardSecret.value, exp)}`;
}
async function prepareCardVoice(card) {
  if (card.audioId) return { status: 'ok', audioId: card.audioId, existing: true };
  const out = await connectors.deepgramTTS(card.greeting);
  if (out.status !== 'ok') {
    card.voiceStatus = out.status;
    card.voiceError = out.error || null;
    return out;
  }
  const audioId = uid('aud');
  await writeFile(join(audioDir, `${audioId}.mp3`), out.audio);
  db.voice.audios.unshift({ id: audioId, file: `${audioId}.mp3`, contentType: out.contentType,
    bytes: out.audio.length, chunks: out.chunks, text: card.greeting.slice(0, 200),
    cardId: card.id, at: new Date().toISOString() });
  card.audioId = audioId;
  card.voiceStatus = 'deepgram-tts';
  card.voiceError = null;
  return { status: 'ok', audioId, bytes: out.audio.length, contentType: out.contentType, chunks: out.chunks };
}

async function sendThroughChannel(job, person, card) {
  const url = signedCardUrl(card);
  const audioUrl = card.audioId ? signedAudioUrl(card.audioId, card) : null;
  const text = `${card.greeting}\n\nYour voice postcard: ${url}${audioUrl ? `\nListen: ${audioUrl}` : ''}`;
  if (person.channel === 'email') {
    if (!isEmail(person.contact)) return { status: 'NO_EMAIL' };
    return connectors.sendEmail({
      to: person.contact,
      subject: `A voice postcard at your midnight, ${person.name.split(' ')[0]}`,
      html: `<p>${card.greeting}</p><p><a href="${url}">Open your postcard</a> — delivered at your local midnight.</p>${audioUrl ? `<p><a href="${audioUrl}">Listen to the voice postcard</a></p>` : ''}`,
      text,
    });
  }
  if (person.channel === 'telegram') return connectors.sendTelegram({ chatId: person.contact, text });
  if (person.channel === 'whatsapp') return connectors.sendWhatsApp({ to: person.contact, text });
  return { status: 'ok', link: url }; // link channel: the signed card itself is the delivery
}

const deps = {
  channelReady: async channel => channel === 'link' ||
    (await connectors.status())[channel]?.status === 'configured',
  send: sendThroughChannel,
  archive: async () => archive.save(db),
  prepareVoice: prepareCardVoice,
  think: input => connectors.brainThinkWish(input),
  recall: async (person, query) => {
    const active = activeMemories(db, person.id);
    const activeTexts = new Set(active.map(m => m.text));
    const r = await connectors.pineconeRecall(person.id, query || active.at(-1)?.text || person.memory || person.name);
    if (r?.status !== 'ok') return { ...r, memory: active.at(-1)?.text || person.memory };
    // Pinecone is semantic recall, local active-memory state is the truth
    // for superseded facts: a contradicted note must never come back.
    const matches = (r.matches || []).filter(m => !active.length || activeTexts.has(m.metadata?.text));
    const hit = matches[0]?.metadata?.text;
    return { status: hit ? 'ok' : 'NO_ACTIVE_MATCH', memory: hit || active.at(-1)?.text || person.memory,
      matches, namespace: r.namespace, index: r.index };
  },
};

let ticking = false;
async function tick(reason = 'heartbeat') {
  if (ticking) return [];
  ticking = true;
  try {
    const events = await schedulerTick(db, new Date(), deps);
    if (events.length) log('info', 'scheduler', { reason, events: events.map(e => e.type) });
    await store.flush();
    return events;
  } catch (e) {
    log('error', 'scheduler-failed', { error: String(e.message || e) });
    return [];
  } finally { ticking = false; }
}
setInterval(() => tick(), 30000).unref?.();
tick('boot-catch-up');

function log(level, msg, fields = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), level, msg, ...fields }));
}

// --- views -------------------------------------------------------------------
// Public scope: real counts/next-wake only. Names, contacts, memories,
// queue, cards and activity are owner data. No seeded/example people.
const publicConnectors = status => Object.fromEntries(
  Object.entries(status).filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => [k, { status: v.status, via: v.via ?? null }]));
const publicChannels = channels => Object.fromEntries(
  Object.entries(channels).map(([k, v]) => [k, { connected: v.connected, label: v.label }]));
const publicCard = c => ({
  id: c.id, to: c.to, city: c.city, timezone: c.timezone, occasion: c.occasion,
  dueAt: c.dueAt, greeting: c.greeting, status: c.status, stamp: c.stamp, late: Boolean(c.late),
});
const maskContact = c => {
  const v = String(c || '');
  if (isEmail(v)) { const [a, b] = v.split('@'); return `${a.slice(0, 1)}•••@${b}`; }
  return v ? `${v.slice(0, 2)}•••` : v;
};
async function bootstrap(access = 'public', session = null) {
  const owner = access === 'owner';
  const dash = access === 'dashboard';
  const full = owner || dash;
  const now = new Date();
  const status = await connectors.status();
  const channels = await connectors.channelStatus(status);
  const realPeople = db.people.filter(p => !p.demo);
  const nextWakes = realPeople.map(p => nextDeliveryFor(p, now)).sort((a,b)=>a.at.localeCompare(b.at));
  const snap = passportSnapshot(db);
  const personView = p => {
    const { createdBySession, ...rest } = p;
    return { ...rest,
      contact: dash ? maskContact(p.contact) : p.contact,
      canDelete: owner || Boolean(session && createdBySession === session.hash),
      next: nextDeliveryFor(p, now) };
  };
  return {
    name: 'Nini', serverTime: now.toISOString(), scope: access,
    state: full ? db.state : { postman: db.state.postman, cocoa: db.state.cocoa },
    connectors: owner ? status : publicConnectors(status),
    channels: owner ? channels : publicChannels(channels),
    people: full ? realPeople.map(personView) : [],
    peopleCount: realPeople.length,
    nextWake: nextWakes[0] ? { at: nextWakes[0].at, localLabel: nextWakes[0].localLabel, offset: nextWakes[0].offset } : null,
    passport: { witnessed: snap.stamps.filter(x=>!x.ghost).length, ghosts: snap.stamps.filter(x=>x.ghost).length, stain: snap.postman.stain },
    queue: full ? db.queue : undefined,
    cards: full ? db.cards.slice(0, 24).map(c => ({ ...c, url: signedCardUrl(c), share: shareLinks(signedCardUrl(c), c.greeting) })) : undefined,
    activity: full ? db.activity.slice(0, 30) : undefined,
    ledger: full ? db.ledger.slice(0, 50) : undefined,
    diary: full ? (db.diary || []).slice(0, 50) : undefined,
    settings: owner ? db.settings : dash ? { requireApproval: db.settings.requireApproval } : undefined,
    voice: full ? { transcript: db.voice.transcript, recordings: db.voice.recordings.length, audios: db.voice.audios.length } : undefined,
    timeline: midnightTimeline(now), progress: midnightProgress(now),
    agent: owner
      ? { lastTickAt: db.agent.lastTickAt, ticks: db.agent.ticks, lastCatchUp: db.agent.lastCatchUp }
      : { lastTickAt: db.agent.lastTickAt },
  };
}

// --- http plumbing -------------------------------------------------------------
const limiters = {
  public: new RateLimiter({ windowMs: 60000, max: 240 }),
  owner: new RateLimiter({ windowMs: 60000, max: 240 }),
  voice: new RateLimiter({ windowMs: 60000, max: 20 }),
  proof: new RateLimiter({ windowMs: 60000, max: 12 }),
};
class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

async function readBody(req, maxBytes) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > maxBytes) throw new HttpError(413, 'payload-too-large', `body exceeds ${maxBytes} bytes`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function bodyJSON(req) {
  const raw = await readBody(req, 64 * 1024);
  if (!raw.length) return {};
  try { const j = JSON.parse(raw.toString('utf8')); if (typeof j !== 'object' || !j) throw 0; return j; }
  catch { throw new HttpError(400, 'bad-json', 'request body must be a JSON object'); }
}

// Visitor sessions exist only to cap/isolate the real connector proof.
// Per-visitor proof session. In-memory with TTL + cap; real state is never involved.
const visitorSessions = new Map();
function visitorSession(req, res, secure) {
  const cookie = /(?:^|;\s*)nini_visitor=([A-Za-z0-9-]{8,64})/.exec(req.headers.cookie || '')?.[1];
  const now = Date.now();
  let id = cookie;
  if (!id || !visitorSessions.has(id)) {
    id = cookie || randomUUID();
    visitorSessions.set(id, { id, touched: now, proofRuns: [], proofRecordIds: [] });
    if (visitorSessions.size > 500) {
      for (const [k, v] of visitorSessions) if (now - v.touched > 86400000) visitorSessions.delete(k);
      while (visitorSessions.size > 500) visitorSessions.delete(visitorSessions.keys().next().value);
    }
    res.setHeader('Set-Cookie',
      `nini_visitor=${id}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  }
  const entry = visitorSessions.get(id);
  entry.id = id; entry.proofRuns ??= []; entry.proofRecordIds ??= [];
  entry.touched = now;
  return entry;
}
// Open dashboard sessions: issued automatically on first dashboard load,
// HttpOnly cookie, never a prompt and never a secret in the frontend.
// They exist for CSRF defence, per-session caps, and delete-ownership.
const dashboardSessions = new Map();
const sessionHash = id => createHash('sha256').update(id).digest('hex').slice(0, 24);
function dashboardSession(req, res, secure, create = false) {
  const cookie = /(?:^|;\s*)nini_dashboard=([A-Za-z0-9-]{8,64})/.exec(req.headers.cookie || '')?.[1];
  const now = Date.now();
  if (cookie && dashboardSessions.has(cookie)) {
    const entry = dashboardSessions.get(cookie);
    entry.touched = now;
    return entry;
  }
  if (!create) return null;
  const id = randomUUID();
  const entry = { id, hash: sessionHash(id), touched: now, counts: {} };
  dashboardSessions.set(id, entry);
  if (dashboardSessions.size > 1000) {
    for (const [k, v] of dashboardSessions) if (now - v.touched > 86400000) dashboardSessions.delete(k);
    while (dashboardSessions.size > 1000) dashboardSessions.delete(dashboardSessions.keys().next().value);
  }
  res.setHeader('Set-Cookie',
    `nini_dashboard=${id}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  return entry;
}
// Abuse caps that do not block a normal demo: generous per-session daily
// limits plus a persisted global daily budget for the costly actions.
const DASH_CAPS = { people: 10, cards: 20, email: 3, voice: 20, memory: 30, archive: 5, tick: 30 };
const GLOBAL_CAPS = { people: 50, cards: 100, email: 20 };
function consumeDashCap(session, kind) {
  if (!session) return { ok: true }; // token API use: rate limiter still applies
  const day = new Date().toISOString().slice(0, 10);
  session.counts[kind] ??= { day, n: 0 };
  if (session.counts[kind].day !== day) session.counts[kind] = { day, n: 0 };
  if (session.counts[kind].n >= (DASH_CAPS[kind] ?? 30)) {
    return { ok: false, message: `daily ${kind} limit reached for this browser session — come back tomorrow` };
  }
  if (GLOBAL_CAPS[kind]) {
    db.settings.openUsage ??= { day };
    if (db.settings.openUsage.day !== day) db.settings.openUsage = { day };
    if ((db.settings.openUsage[kind] || 0) >= GLOBAL_CAPS[kind]) {
      return { ok: false, message: `Nini's daily ${kind} budget is used up — come back tomorrow` };
    }
    db.settings.openUsage[kind] = (db.settings.openUsage[kind] || 0) + 1;
  }
  session.counts[kind].n++;
  return { ok: true };
}
const ownerActions = { poke, pour: s => pourCocoa(s), marshmallow, eggnog, early: tryEarlyStamp, sleep };
// Proof audio lives in memory, bound to the visitor's session cookie,
// for one hour. It is never written into the owner's db or disk.
const proofAudios = new Map();
function keepProofAudio(sessionId, audio, contentType) {
  const id = uid('proofaud');
  const now = Date.now();
  for (const [k, v] of proofAudios) if (now - v.at > 3600000) proofAudios.delete(k);
  while (proofAudios.size >= 200) proofAudios.delete(proofAudios.keys().next().value);
  proofAudios.set(id, { sessionId, audio, contentType, at: now });
  return id;
}

const server = createServer(async (req, res) => {
  const requestId = req.headers['x-request-id'] || randomUUID();
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const host = String(req.headers.host || '');
  const secure = req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(req.socket?.encrypted) || (!/^(localhost|127\.|\[::1\])/.test(host) && PUBLIC_URL.startsWith('https://'));
  const send = (code, type, body, headers = {}) => {
    let payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
    const out = { 'Content-Type': type, 'X-Request-Id': requestId,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), geolocation=(), payment=()',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
        "media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; " +
        "worker-src 'self' blob:; object-src 'none'; base-uri 'self'; " +
        "form-action 'self'; frame-ancestors 'none'",
      ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
      ...headers };
    const compressible = /^(text\/|application\/(json|javascript)|image\/svg)/.test(type);
    if (compressible && payload.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      payload = gzipSync(payload);
      out['Content-Encoding'] = 'gzip';
      out.Vary = 'Accept-Encoding';
    }
    out['Content-Length'] = payload.length;
    res.writeHead(code, out);
    res.end(method === 'HEAD' ? undefined : payload);
  };
  const json = (code, obj, headers) => send(code, 'application/json', JSON.stringify(obj), headers);
  const fail = (code, codeName, message, extra = {}) =>
    json(code, { error: { code: codeName, message, requestId }, ...extra });

  try {
    // Signed audio links are recipient-facing: token checked in the handler.
    const isSignedAudio = method === 'GET' && /^\/api\/voice\/audio\/[\w-]+$/.test(path);
    const isOwnerRoute = !isSignedAudio && (path.startsWith('/api/owner') || path.startsWith('/api/people') ||
      path.startsWith('/api/queue') || path.startsWith('/api/agent') || path.startsWith('/api/voice') ||
      path.startsWith('/api/memory') || path.startsWith('/api/archive') || path.startsWith('/api/ledger') ||
      path.startsWith('/api/settings') || path.startsWith('/api/deliver') || path.startsWith('/api/inbox') ||
      (path === '/api/cards' && method === 'POST'));
    const bucket = path.startsWith('/api/voice') ? 'voice'
      : path.startsWith('/api/proof') ? 'proof'
      : isOwnerRoute ? 'owner' : 'public';
    const rl = limiters[bucket].check(`${clientKey(req)}:${bucket}`);
    if (!rl.allowed) return fail(429, 'rate-limited', 'too many requests', { retryAfterMs: rl.retryAfterMs });

    // Open dashboard: token API use still works, but nobody is prompted.
    // A dashboard session is issued automatically on bootstrap; session
    // mutations additionally need the dashboard header + same origin
    // (CSRF defence), and sensitive actions are capped below.
    const tokenAuth = isOwnerRoute && ownerAuthorized(req, env).ok;
    let dashSession = isOwnerRoute ? dashboardSession(req, res, secure,
      path === '/api/owner/bootstrap' && method === 'GET') : null;
    if (isOwnerRoute && !tokenAuth && !dashSession) {
      return fail(401, 'dashboard-session-required', 'open the dashboard first so Nini can start your session');
    }
    if (isOwnerRoute && !tokenAuth && method !== 'GET') {
      const origin = req.headers.origin || req.headers.referer || '';
      let sameOrigin = true;
      if (origin) { try { sameOrigin = new URL(origin).host === host; } catch { sameOrigin = false; } }
      if (req.headers['x-nini-dashboard'] !== '1' || !sameOrigin) {
        return fail(403, 'dashboard-header-required', 'dashboard actions must come from the dashboard itself');
      }
    }
    const access = tokenAuth ? 'owner' : 'dashboard';
    const cap = kind => {
      const r = consumeDashCap(tokenAuth ? null : dashSession, kind);
      return r.ok ? null : fail(429, 'daily-cap', r.message);
    };

    // Idempotent owner POSTs: replay stored response for same key.
    const idemKey = method === 'POST' && isOwnerRoute && req.headers['idempotency-key']
      ? `${path}:${req.headers['idempotency-key']}` : null;
    if (idemKey) {
      const hit = idempotencyGet(db, idemKey);
      if (hit) return json(hit.status, { ...hit.body, idempotentReplay: true });
    }
    const respond = async (code, obj) => {
      if (idemKey) { idempotencyPut(db, idemKey, code, obj); }
      await store.flush();
      return json(code, obj);
    };

    // Root / health / readiness — clean JSON, never 500 for missing frontend.
    if (path === '/' && method === 'GET') {
      try { return send(200, 'text/html; charset=utf-8', await readFile(join('dist', 'index.html')), { 'Cache-Control': 'no-cache' }); }
      catch { return json(200, { name: 'Nini', status: 'post office open',
        health: '/health', api: '/api/bootstrap', timeline: '/api/timeline',
        connectors: publicConnectors(await connectors.status()) }); }
    }
    if (path === '/health' || path === '/api/health') {
      const status = await connectors.status();
      if (!ownerAuthorized(req, env).ok) {
        // Public health: liveness only — no paths, counts or auth source.
        return json(200, { ok: true, uptimeMs: Date.now() - startedAt.getTime(),
          scheduler: { lastTickAt: db.agent.lastTickAt },
          connectors: publicConnectors(status) });
      }
      return json(200, { ok: true, uptimeMs: Date.now() - startedAt.getTime(),
        store: store.health(), scheduler: { lastTickAt: db.agent.lastTickAt, ticks: db.agent.ticks, lastCatchUp: db.agent.lastCatchUp },
        connectors: status, ownerAuth: { configured: true, source: ownerToken.source } });
    }
    if (path === '/ready' || path === '/api/ready') {
      const status = await connectors.status();
      const anyConnector = Object.entries(status).some(([k, v]) => !k.startsWith('_') && v.status === 'configured');
      return json(200, { ready: true, connectorRuleSatisfied: anyConnector,
        note: anyConnector ? 'at least one connector configured' : 'no connector configured yet — backend honest, rule unmet',
        connectors: publicConnectors(status) });
    }

    if (path === '/api/bootstrap' && method === 'GET') return json(200, await bootstrap('public'));
    if (path === '/api/owner/bootstrap' && method === 'GET') return json(200, await bootstrap(access, dashSession));
    if (path === '/api/state' && method === 'GET') return json(200, await bootstrap('public'));
    if (path === '/api/timezones' && method === 'GET') return json(200, { timezones: listTimeZones() });
    if (path === '/api/timeline' && method === 'GET') {
      const rawYear = url.searchParams.get('year');
      if (rawYear !== null) {
        if (!/^\d{4}$/.test(rawYear)) return fail(400, 'bad-year', 'year must be a four-digit year, 2020–2100');
        const year = Number(rawYear);
        if (year < 2020 || year > 2100) return fail(400, 'bad-year', 'year must be 2020–2100');
        return json(200, { year, timeline: newYearTimeline(year) });
      }
      return json(200, { timeline: midnightTimeline(new Date()), progress: midnightProgress(new Date()) });
    }
    if (path === '/api/passport' && method === 'GET') {
      // Counts only: stamp names/places are owner data.
      const snap = passportSnapshot(db);
      return json(200, { stain: snap.postman.stain,
        witnessed: snap.stamps.filter(s => !s.ghost).length, ghosts: snap.stamps.filter(s => s.ghost).length });
    }

    // "Try her for real": the 60-second proof. Public but capped
    // (3/session/hour, global daily budget persisted in settings),
    // session-isolated, and it never accepts contact details.
    if (path === '/api/proof/config' && method === 'GET') {
      const entry = visitorSession(req, res, secure);
      const recent = entry.proofRuns.filter(t => Date.now() - t < 3600000);
      return json(200, { cities: PROOF_CITIES,
        memories: PROOF_MEMORIES.map(({ id, label }) => ({ id, label })),
        limits: { sessionPerHour: PROOF_LIMITS.sessionPerHour,
          globalPerDay: Number(process.env.PROOF_GLOBAL_DAILY_CAP || PROOF_LIMITS.globalPerDay) },
        runsLeftThisHour: Math.max(0, PROOF_LIMITS.sessionPerHour - recent.length) });
    }
    if (path === '/api/proof/run' && method === 'POST') {
      const entry = visitorSession(req, res, secure);
      const { errors, value } = validateProofInput(await bodyJSON(req));
      if (errors.length) return fail(400, 'validation', errors.join('; '), { errors });
      const globalPerDay = Number(process.env.PROOF_GLOBAL_DAILY_CAP || PROOF_LIMITS.globalPerDay);
      const caps = checkProofCaps({ sessionRuns: entry.proofRuns,
        usage: db.settings.proofUsage, globalPerDay });
      if (!caps.ok) return fail(429, caps.code, caps.message);
      // Consume budget before connector work so failures cannot be
      // retried into free abuse; the count persists across restarts.
      entry.proofRuns = [...caps.recent, Date.now()];
      db.settings.proofUsage = { day: caps.day, count: caps.count + 1 };
      await store.flush();
      const runId = uid('run');
      const result = await runProof({ input: value, sessionId: entry.id, runId, connectors });
      if (result.pinecone.status === 'ok' || result.pinecone.status === 'NO_MATCH') {
        entry.proofRecordIds = [...entry.proofRecordIds, result.pinecone.recordId].slice(-12);
      }
      const { audio, ...deepgram } = result.deepgram;
      const audioUrl = audio?.length
        ? `/api/proof/audio/${keepProofAudio(entry.id, audio, deepgram.contentType || 'audio/mpeg')}` : null;
      log('info', 'proof-run', { runId, pinecone: result.pinecone.status,
        deepgram: deepgram.status, box: result.box.status });
      return json(200, { ...result, deepgram: { ...deepgram, audioUrl },
        runsLeftThisHour: Math.max(0, PROOF_LIMITS.sessionPerHour - entry.proofRuns.length) });
    }
    const proofAudioMatch = /^\/api\/proof\/audio\/([\w-]+)$/.exec(path);
    if (proofAudioMatch && method === 'GET') {
      const entry = visitorSession(req, res, secure);
      const item = proofAudios.get(proofAudioMatch[1]);
      if (!item || item.sessionId !== entry.id || Date.now() - item.at > 3600000) {
        return fail(404, 'audio-not-found', 'this proof audio belongs to another visitor, or has expired');
      }
      return send(200, item.contentType, item.audio, { 'Cache-Control': 'private, max-age=3600' });
    }
    if (path === '/api/proof/memory' && method === 'DELETE') {
      const entry = visitorSession(req, res, secure);
      if (!entry.proofRecordIds.length) return json(200, { status: 'ok', deleted: 0 });
      try {
        const r = await connectors.pineconeDelete(null, entry.proofRecordIds, proofNamespace(entry.id));
        if (r.status === 'ok') entry.proofRecordIds = [];
        return json(r.status === 'ok' ? 200 : 503, r);
      } catch (e) { return fail(502, 'pinecone-error', e.message, { retryable: e.retryable }); }
    }

    // Postman actions on the real state (cocoa budget etc.).
    const ownerActionMatch = /^\/api\/agent\/action\/(\w+)$/.exec(path);
    if (ownerActionMatch && method === 'POST') {
      const fn = ownerActions[ownerActionMatch[1]];
      if (!fn) return fail(404, 'unknown-action', 'unknown agent action');
      fn(db.state);
      logActivity(db, 'action', `Dashboard action: ${ownerActionMatch[1]}. Cocoa ${db.state.cocoa}.`);
      return respond(200, { state: db.state });
    }
    if (path === '/api/agent/cocoa' && method === 'POST') {
      const { amount } = await bodyJSON(req);
      const before = db.state.cocoa;
      if (amount === 'full' || amount === undefined) db.state.cocoa = 100;
      else {
        const n = Number(amount);
        if (!Number.isFinite(n) || n < 0 || n > 100) return fail(400, 'validation', 'amount must be 0-100 or "full"');
        db.state.cocoa = Math.min(100, db.state.cocoa + n);
      }
      if (db.state.postman === 'refused') db.state.postman = 'sleepy';
      logActivity(db, 'cocoa', `Cocoa refilled ${before} -> ${db.state.cocoa}.`);
      diaryAdd(db, 'cocoa', `Mug filled to ${db.state.cocoa}. She can wake for the next midnights.`);
      return respond(200, { state: db.state });
    }
    if (path === '/api/agent/tick' && method === 'POST') {
      const capped = cap('tick'); if (capped) return capped;
      const events = await tick('dashboard');
      return respond(200, { events, ...(await bootstrap(access, dashSession)) });
    }
    if (path === '/api/agent/early' && method === 'POST') {
      const { jobId } = await bodyJSON(req);
      const job = db.queue.find(q => q.id === jobId);
      if (!job) return fail(404, 'job-not-found', 'job not found');
      const refused = tryEarlyDelivery(db, job);
      return respond(200, { refused, message: refused ? 'Nice try. Midnight is midnight.' : 'Midnight has arrived; normal delivery rules apply.' });
    }

    // People CRUD (dashboard session or token).
    if (path === '/api/people' && method === 'GET') {
      const now = new Date();
      return json(200, { people: db.people.map(p => ({ ...p, next: nextDeliveryFor(p, now),
        memories: activeMemories(db, p.id), personalization: personalizationFor(db, p) })) });
    }
    if (path === '/api/people' && method === 'POST') {
      const { errors, person } = validatePerson(await bodyJSON(req));
      if (errors.length) return fail(400, 'validation', errors.join('; '), { errors });
      const capped = cap('people'); if (capped) return capped;
      if (dashSession && !tokenAuth) person.createdBySession = dashSession.hash;
      db.people.push(person);
      if (person.memory) addMemory(db, person.id, person.memory);
      buildQueue(db);
      const next = nextDeliveryFor(person);
      logActivity(db, 'person', `${person.name} added — ${person.city || person.timezone}. Next midnight delivery ${next.localLabel} (${next.offset}).`);
      // Memory to Pinecone too when connected; local always kept.
      let pinecone = { status: 'NOT_CONFIGURED' };
      if (person.memory) {
        try { pinecone = await connectors.pineconeUpsert(person.id, [{ id: `note-${person.id}`, text: person.memory, metadata: { personId: person.id } }]); }
        catch (e) { pinecone = { status: 'ERROR', error: e.message }; }
      }
      const { createdBySession: _cs, ...personOut } = person;
      return respond(201, { person: { ...personOut, contact: tokenAuth ? person.contact : maskContact(person.contact), canDelete: true, next }, pinecone, ...(await bootstrap(access, dashSession)) });
    }
    const personMatch = /^\/api\/people\/([\w-]+)$/.exec(path);
    if (personMatch && method === 'DELETE') {
      const target = db.people.find(p => p.id === personMatch[1]);
      if (target && !tokenAuth && target.createdBySession !== dashSession?.hash) {
        return fail(403, 'not-your-person', 'only the browser session that added this person can remove them');
      }
      const before = db.people.length;
      db.people = db.people.filter(p => p.id !== personMatch[1]);
      if (db.people.length === before) return fail(404, 'person-not-found', 'person not found');
      db.queue = db.queue.filter(q => q.personId !== personMatch[1] || ['sent', 'missed', 'dead_letter'].includes(q.status));
      // Unsent cards go with the person (no orphan test cards); sent
      // cards stay as delivery history.
      db.cards = db.cards.filter(c => c.personId !== personMatch[1] || c.status === 'sent');
      buildQueue(db);
      return respond(200, await bootstrap(access, dashSession));
    }
    if (personMatch && method === 'PATCH') {
      const existing = db.people.find(p => p.id === personMatch[1]);
      if (existing && !tokenAuth && existing.createdBySession !== dashSession?.hash) {
        return fail(403, 'not-your-person', 'only the browser session that added this person can edit them');
      }
      const i = db.people.findIndex(p => p.id === personMatch[1]);
      if (i < 0) return fail(404, 'person-not-found', 'person not found');
      const { errors, person } = validatePerson({ ...db.people[i], ...(await bodyJSON(req)), id: personMatch[1] });
      if (errors.length) return fail(400, 'validation', errors.join('; '), { errors });
      db.people[i] = person;
      db.queue = db.queue.filter(q => q.personId !== person.id || ['sent', 'missed', 'dead_letter'].includes(q.status));
      buildQueue(db);
      const { createdBySession: _cs2, ...personOut2 } = person;
      return respond(200, { person: { ...personOut2, contact: tokenAuth ? person.contact : maskContact(person.contact) }, ...(await bootstrap(access, dashSession)) });
    }

    // Queue actions (dashboard): approve, retry dead-letter/failed, cancel hold.
    const queueMatch = /^\/api\/queue\/([\w-]+)\/(approve|retry)$/.exec(path);
    if (queueMatch && method === 'POST') {
      const job = db.queue.find(q => q.id === queueMatch[1]);
      if (!job) return fail(404, 'job-not-found', 'job not found');
      if (queueMatch[2] === 'approve') {
        job.approved = true; job.approvedAt = new Date().toISOString();
        logActivity(db, 'approved', 'You approved a delivery. The postman takes it from here.');
      } else {
        if (!['failed', 'dead_letter', 'awaiting_connection'].includes(job.status)) {
          return fail(409, 'not-retryable', `job in state ${job.status} cannot be retried`);
        }
        job.status = 'prepared'; job.attempts = 0; job.nextAttemptAt = null; job.lastError = null;
        logActivity(db, 'retry', 'Retry asked from the dashboard; attempts reset.');
      }
      const events = await tick(`queue-${queueMatch[2]}`);
      return respond(200, { events, job, ...(await bootstrap(access, dashSession)) });
    }
    if (path === '/api/ledger' && method === 'GET') {
      return json(200, { ledger: db.ledger.slice(0, 200) });
    }
    if (path === '/api/settings' && method === 'PATCH') {
      const body = await bodyJSON(req);
      if (!tokenAuth && (body.requireApproval === false ||
          ['graceHours','prepHours','cardExpiryDays','cocoaPerWake','maxAttempts'].some(k => k in body))) {
        return fail(403, 'approval-stays-on', 'approval before sending stays on in the open dashboard');
      }
      for (const k of ['requireApproval']) if (k in body) db.settings[k] = Boolean(body[k]);
      for (const k of ['graceHours', 'prepHours', 'cardExpiryDays', 'cocoaPerWake', 'maxAttempts']) {
        if (k in body) {
          const v = Number(body[k]);
          if (!Number.isFinite(v) || v < 0 || v > 10000) return fail(400, 'validation', `${k} must be a sane number`);
          db.settings[k] = v;
        }
      }
      return respond(200, { settings: db.settings });
    }

    // Manual card preparation (dashboard): same personalization path as scheduler.
    if (path === '/api/cards' && method === 'POST') {
      const { personId, transcript, voice = true } = await bodyJSON(req);
      const person = db.people.find(p => p.id === personId);
      if (!person) return fail(404, 'person-not-found', 'person not found');
      const capped = cap('cards'); if (capped) return capped;
      const pers = personalizationFor(db, person);
      const recalled = await deps.recall(person).catch(e => ({ status: 'ERROR', error: e.message }));
      const next = nextDeliveryFor(person);
      let greeting = personalizeGreeting(greetingFor(person, cleanText(transcript, 1000) || db.voice.transcript || ''), person, pers);
      let brain = { status: 'not-run' };
      try {
        brain = await connectors.brainThinkWish({ name: person.name, city: person.city, occasion: person.occasion,
          memories: [recalled?.memory, pers.memoryLine, person.memory].filter(Boolean),
          transcript: cleanText(transcript, 1000) || db.voice.transcript || '', language: pers.language });
        if (brain?.status === 'ok' && brain.wish) greeting = brain.wish;
      } catch (e) { brain = { status: 'ERROR', error: String(e.message || e) }; }
      const card = {
        id: uid('card'), personId: person.id, jobId: null,
        to: person.name, city: person.city, timezone: person.timezone,
        occasion: person.occasion, dueAt: next.at,
        greeting, brain,
        memory: recalled?.memory || pers.memoryLine || person.memory, memorySource: recalled?.status === 'ok' ? 'pinecone' : 'local',
        stamp: { place: person.city || person.timezone, at: next.at, crooked: false, ghost: false, late: false },
        status: 'prepared', createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + (db.settings.cardExpiryDays ?? 30) * 86400000).toISOString(),
      };
      db.cards.unshift(card);
      let voiceResult = { status: 'skipped' };
      if (voice) {
        try { voiceResult = await prepareCardVoice(card); }
        catch (e) { voiceResult = { status: 'ERROR', error: e.message }; card.voiceStatus = 'ERROR'; card.voiceError = e.message; }
      }
      logActivity(db, 'prepared', `Postcard prepared manually for ${person.name}.`);
      diaryAdd(db, 'prepared', `Prepared ${person.name}'s postcard manually; memory source: ${card.memorySource}; voice: ${voiceResult.status}.`);
      const urlSigned = signedCardUrl(card);
      return respond(201, { card, url: urlSigned, audioUrl: card.audioId ? signedAudioUrl(card.audioId, card) : null,
        voice: voiceResult, share: shareLinks(urlSigned, card.greeting) });
    }

    // Signed postcard: recipient needs the token; owner bypasses.
    const cardMatch = /^\/api\/cards\/([\w-]+)$/.exec(path);
    if (cardMatch && method === 'GET') {
      const card = db.cards.find(c => c.id === cardMatch[1]);
      if (!card) return fail(404, 'card-not-found', 'card not found');
      const isOwner = ownerAuthorized(req, env).ok;
      if (!isOwner) {
        const v = verifyCardToken(card.id, url.searchParams.get('t'), cardSecret.value);
        if (!v.ok) return fail(403, 'card-link-invalid', `postcard link ${v.reason}; ask the sender for a fresh link`);
      }
      const urlSigned = signedCardUrl(card);
      return json(200, {
        card: publicCard(card), memory: card.memory,
        audioUrl: card.audioId ? signedAudioUrl(card.audioId, card) : null,
        voice: card.audioId ? 'deepgram-tts' : 'not-generated',
        localLabel: card.timezone ? formatInZone(card.timezone, new Date(card.dueAt)) : '',
        share: shareLinks(urlSigned, card.greeting),
      });
    }

    // Voice pipeline (dashboard): upload -> STT -> transcript; text -> TTS -> stored audio.
    if (path === '/api/voice/stt' && method === 'POST') {
      const capped = cap('voice'); if (capped) return capped;
      const audio = await readBody(req, 10 * 1024 * 1024);
      if (!audio.length) return fail(400, 'empty-audio', 'no audio in request body');
      const contentType = req.headers['content-type'] || 'audio/webm';
      const recId = uid('rec');
      const ext = contentType.includes('wav') ? 'wav' : contentType.includes('mpeg') ? 'mp3' : contentType.includes('ogg') ? 'ogg' : 'webm';
      await writeFile(join(audioDir, `${recId}.${ext}`), audio);
      let out;
      try { out = await connectors.deepgramSTT(audio, contentType); }
      catch (e) { out = { status: 'ERROR', error: e.message, retryable: e.retryable }; }
      const recording = { id: recId, file: `${recId}.${ext}`, contentType, bytes: audio.length,
        at: new Date().toISOString(), sttStatus: out.status, transcript: out.transcript || null };
      db.voice.recordings.unshift(recording);
      if (out.transcript) { db.voice.transcript = out.transcript; db.state.transcript = out.transcript; }
      return respond(200, { ...out, recordingId: recId,
        fallback: out.status === 'NOT_CONFIGURED' ? 'browser-speech-labelled (client-side, never claimed as Deepgram)' : undefined });
    }
    if (path === '/api/voice/tts' && method === 'POST') {
      const capped = cap('voice'); if (capped) return capped;
      const { text, cardId } = await bodyJSON(req);
      const clean = cleanText(text, 4000);
      if (!clean) return fail(400, 'validation', 'text is required');
      let out;
      try { out = await connectors.deepgramTTS(clean); }
      catch (e) { out = { status: 'ERROR', error: e.message, retryable: e.retryable }; }
      if (out.status !== 'ok') {
        return respond(200, { status: out.status, error: out.error || null,
          fallback: 'browser-speech-labelled (client-side, never claimed as Deepgram)' });
      }
      const audioId = uid('aud');
      await writeFile(join(audioDir, `${audioId}.mp3`), out.audio);
      const entry = { id: audioId, file: `${audioId}.mp3`, contentType: out.contentType,
        bytes: out.audio.length, chunks: out.chunks, text: clean.slice(0, 200), at: new Date().toISOString() };
      db.voice.audios.unshift(entry);
      if (cardId) { const card = db.cards.find(c => c.id === cardId); if (card) card.audioId = audioId; }
      return respond(200, { status: 'ok', audioId, contentType: out.contentType, chunks: out.chunks,
        audioUrl: `/api/voice/audio/${audioId}?t=${signCardToken(audioId, cardSecret.value, Date.now() + 3600000)}` });
    }
    const audioMatch = /^\/api\/voice\/audio\/([\w-]+)$/.exec(path);
    if (audioMatch && method === 'GET') {
      const isOwner = ownerAuthorized(req, env).ok;
      if (!isOwner && !verifyCardToken(audioMatch[1], url.searchParams.get('t'), cardSecret.value).ok) {
        return fail(403, 'audio-link-invalid', 'audio link invalid or expired');
      }
      const entry = db.voice.audios.find(a => a.id === audioMatch[1]);
      if (!entry) return fail(404, 'audio-not-found', 'audio not found');
      if (!isOwner && entry.cardId) {
        const card = db.cards.find(c => c.id === entry.cardId);
        if (card?.expiresAt && new Date(card.expiresAt) < new Date()) {
          return fail(403, 'audio-link-invalid', 'audio link expired with its postcard');
        }
      }
      const data = await readFile(join(audioDir, entry.file));
      return send(200, entry.contentType, data, { 'Cache-Control': 'private, max-age=3600' });
    }

    // Memory (dashboard): add note (local + Pinecone), recall (Pinecone or local).
    if (path === '/api/memory' && method === 'POST') {
      const { personId, text, query } = await bodyJSON(req);
      if (text) { const capped = cap('memory'); if (capped) return capped; }
      const person = db.people.find(p => p.id === personId);
      if (!person) return fail(404, 'person-not-found', 'person not found');
      if (text) {
        const local = addMemory(db, person.id, cleanText(text, 500));
        let pinecone = { status: 'NOT_CONFIGURED' };
        try { pinecone = await connectors.pineconeUpsert(person.id, [{ id: local.memory?.id || uid('mem'), text: cleanText(text, 500), metadata: { personId: person.id } }]);
          if (pinecone.index) db.settings.connectorSetup = { ...(db.settings.connectorSetup || {}),
            pinecone: { index: pinecone.index, namespace: pinecone.namespace, at: new Date().toISOString() } };
        }
        catch (e) { pinecone = { status: 'ERROR', error: e.message }; }
        let pineconeDelete = null;
        if (local.superseded?.length) {
          try { pineconeDelete = await connectors.pineconeDelete(person.id, local.superseded); }
          catch (e) { pineconeDelete = { status: 'ERROR', error: e.message }; }
        }
        diaryAdd(db, 'memory', `Learned about ${person.name}: ${cleanText(text, 160)} (${local.status}).`);
        return respond(200, { local: local.status, memory: local.memory, superseded: local.superseded || [], pinecone, pineconeDelete,
          active: activeMemories(db, person.id), personalization: personalizationFor(db, person) });
      }
      const r = await deps.recall(person, cleanText(query, 500) || undefined).catch(e => ({ status: 'ERROR', error: e.message }));
      return respond(200, { status: r?.status || 'ok', memory: r?.memory || person.memory,
        source: r?.status === 'ok' ? 'pinecone' : 'local-note', matches: r?.matches || [], namespace: r?.namespace || null, index: r?.index || null,
        active: activeMemories(db, person.id), personalization: personalizationFor(db, person) });
    }

    // Agent inbox (dashboard summary; contents token-only): replies to the postman are readable by the agent.
    if (path === '/api/inbox/messages' && method === 'GET') {
      try {
        const out = await connectors.emailInboxMessages({ limit: url.searchParams.get('limit') || 20,
          labels: url.searchParams.get('labels') || undefined });
        if (!tokenAuth) {
          // Open dashboard sees that replies exist, never their contents.
          return json(out.status === 'ok' ? 200 : 503,
            { status: out.status, count: out.messages?.length || 0, error: out.error || null });
        }
        return json(out.status === 'ok' ? 200 : 503, out);
      } catch (e) { return fail(502, 'inbox-error', e.message, { retryable: e.retryable }); }
    }
    const inboxMatch = /^\/api\/inbox\/messages\/(.+)$/.exec(path);
    if (inboxMatch && method === 'GET') {
      if (!tokenAuth) return fail(403, 'inbox-private', 'reply contents stay private; the open dashboard shows counts only');
      try {
        const out = await connectors.emailMessage(decodeURIComponent(inboxMatch[1]));
        return json(out.status === 'ok' ? 200 : 503, out);
      } catch (e) { return fail(502, 'inbox-error', e.message, { retryable: e.retryable }); }
    }

    // Archive (dashboard save/list summary; restore token-only): save/list/restore, Box versioning when connected.
    if (path === '/api/archive/save' && method === 'POST') {
      const capped = cap('archive'); if (capped) return capped;
      const result = await archive.save(db);
      logActivity(db, 'archive', `Passport archived (${result.box.location}).`);
      return respond(200, result);
    }
    if (path === '/api/archive' && method === 'GET') {
      const list = await archive.list(db);
      if (!tokenAuth) return json(200, { localCount: list.local?.length || 0,
        box: { status: list.box?.status || 'NOT_CONFIGURED', count: list.box?.files?.length || 0 } });
      return json(200, list);
    }
    if (path === '/api/archive/restore' && method === 'POST') {
      if (!tokenAuth) return fail(403, 'restore-private', 'restoring an archive is not part of the open dashboard');
      const { file } = await bodyJSON(req);
      try { return respond(200, await archive.restoreLocal(db, file || 'latest.json')); }
      catch (e) { return fail(404, 'archive-not-found', e.message); }
    }

    // Manual email send (explicit confirm checkbox, ledger-recorded).
    // Recipient is derived server-side from the person record — the
    // client can never point Nini at an arbitrary address.
    if (path === '/api/deliver/email' && method === 'POST') {
      const { to, approved, cardId, personId } = await bodyJSON(req);
      if (!approved) return fail(403, 'approval-required', 'tick the confirm box before sending');
      const card = db.cards.find(c => c.id === cardId);
      if (!card) return fail(404, 'card-not-found', 'prepare a postcard first, then send it');
      const person = db.people.find(p => p.id === (personId || card.personId));
      if (!person || card.personId !== person.id) {
        return fail(400, 'validation', 'this postcard does not belong to that person');
      }
      const recipient = person.contact;
      if (!isEmail(recipient)) return fail(400, 'validation', 'this person needs a valid email contact first');
      if (to && to !== recipient) return fail(400, 'validation', 'recipient must match the person on the round');
      const capped = cap('email'); if (capped) return capped;
      if (!card.audioId) {
        try { await prepareCardVoice(card); } catch (e) { card.voiceStatus = 'ERROR'; card.voiceError = e.message; }
      }
      let result;
      try { result = await sendThroughChannel({}, { channel: 'email', contact: recipient, name: card.to }, card); }
      catch (e) { result = { status: 'ERROR', error: e.message }; }
      if (result.inbox || result.from) {
        db.settings.connectorSetup = { ...(db.settings.connectorSetup || {}),
          email: { provider: result.provider, inbox: result.inbox || null, from: result.from || null, at: new Date().toISOString() } };
      }
      ledgerAdd(db, { cardId: card.id, personId: card.personId || null, channel: 'email', status: result.status === 'ok' ? 'sent' : result.status.toLowerCase(), manual: true, providerId: result.id || null, threadId: result.threadId || null, audioId: card.audioId || null });
      if (result.status === 'ok') diaryAdd(db, 'sent', `Sent ${card.to}'s voice postcard by email. Provider message recorded in the ledger.`);
      return respond(200, result);
    }

    if (method === 'GET' && !path.startsWith('/api/')) {
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
        '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
      const rel = normalize(path).replace(/^[/\\]+/, '');
      const distRoot = resolve('dist');
      const filePath = resolve(distRoot, rel);
      try {
        if (filePath !== distRoot && !filePath.startsWith(distRoot + sep)) throw new Error('outside dist');
        const data = await readFile(filePath);
        return send(200, types[extname(rel)] || 'application/octet-stream', data,
          { 'Cache-Control': rel.startsWith('assets/')
              ? 'public, max-age=31536000, immutable'
              : (rel.startsWith('fonts/') || rel === 'og.jpg') ? 'public, max-age=604800' : 'no-cache' });
      } catch {
        try { return send(200, 'text/html; charset=utf-8', await readFile(join('dist', 'index.html')), { 'Cache-Control': 'no-cache' }); } catch {}
      }
    }
    return fail(404, 'not-found', 'not found');
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message);
    if (e instanceof ConnectorError) return fail(502, 'connector-error', e.message, { retryable: e.retryable });
    log('error', 'request-failed', { requestId, path, error: String(e.message || e) });
    return fail(500, 'internal', 'internal error');
  }
});

server.listen(PORT, async () => {
  log('info', 'post-office-open', { port: PORT, ownerAuthSource: ownerToken.source,
    storeRecovered: store.recovered, migratedFrom: store.migratedFrom,
    connectors: await connectors.status() });
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => { await store.flush(); process.exit(0); });
}
export { server, db, store };
