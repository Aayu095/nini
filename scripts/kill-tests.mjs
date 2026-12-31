// Kill tests: end-to-end against a RUNNING server + connector boundary.
// Usage: BASE=https://37-midnights-cakzr.sprites.app OWNER_TOKEN=... node scripts/kill-tests.mjs
// NOT_CONFIGURED is reported as BLOCKED, never as a pass.
const BASE = (process.env.BASE || 'http://localhost:8080').replace(/\/$/, '');
const TOKEN = process.env.OWNER_TOKEN || '';
let pass = 0, fail = 0, blocked = 0;
const check = (name, cond, extra = '') => {
  console.log(cond ? 'PASS' : 'FAIL', name, extra);
  cond ? pass++ : fail++;
};
async function req(path, { method = 'GET', body, auth = false, headers = {} } = {}) {
  const r = await fetch(BASE + path, { method,
    headers: { 'Content-Type': 'application/json', ...(auth && TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text }; }
  return { status: r.status, j };
}

const root = await req('/');
check('root serves Nini (world HTML or status JSON), not 500', root.status === 200 && (root.j.name === 'Nini' || /Nini/.test(root.j.raw || '')));
const health = await req('/health');
check('health reports store+scheduler+connectors', health.status === 200 && Boolean(health.j.store && health.j.scheduler && health.j.connectors));
const ready = await req('/ready');
console.log('connector rule satisfied:', ready.j.connectorRuleSatisfied);
if (!ready.j.connectorRuleSatisfied) { blocked++; console.log('BLOCKED: no Sprites connector configured yet (rule unmet)'); }

const tl = await req('/api/timeline?year=2027');
check('37-midnight timeline, Kiribati first, India 18:30Z',
  tl.j.timeline?.length === 37 && tl.j.timeline[0].at === '2026-12-31T10:00:00.000Z' &&
  tl.j.timeline.find(x => x.minutes === 330)?.at === '2026-12-31T18:30:00.000Z');

const unauth = await req('/api/people', { method: 'POST', body: { name: 'X', timezone: 'Asia/Kolkata' } });
check('dashboard mutation without a session is rejected', unauth.status === 401);

const demo = await req('/api/demo/action/crank', { method: 'POST' });
check('no simulated demo actions exist (real-only product)', demo.status === 404);
const boot = await req('/api/bootstrap');
check('public bootstrap has no seeded people/demo state', boot.j.people?.length === 0 && boot.j.demoState === undefined);

if (TOKEN) {
  const idem = `kill-${Date.now()}`;
  const created = await req('/api/people', { method: 'POST', auth: true,
    headers: { 'Idempotency-Key': idem },
    body: { name: 'Kill Test', city: 'Meerut', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link', memory: 'Hindi first, keep short' } });
  check('owner creates person with real next midnight', created.status === 201 && created.j.person?.next?.at?.endsWith('18:30:00.000Z'), created.j.person?.next?.at || '');
  const replay = await req('/api/people', { method: 'POST', auth: true,
    headers: { 'Idempotency-Key': idem },
    body: { name: 'Kill Test', city: 'Meerut', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'link' } });
  check('idempotency replay does not duplicate', replay.j.idempotentReplay === true);
  const pid = created.j.person.id;
  const mem = await req('/api/memory', { method: 'POST', auth: true, body: { personId: pid, text: 'Do not repeat the English joke' } });
  check('memory note stored locally', mem.status === 200 && mem.j.active?.length >= 1);
  console.log('pinecone:', mem.j.pinecone?.status, mem.j.pinecone?.index || '');
  if (mem.j.pinecone?.status === 'NOT_CONFIGURED') blocked++;
  else check('pinecone upsert real (index + namespace)', mem.j.pinecone?.status === 'ok' && Boolean(mem.j.pinecone?.index));
  const recall = await req('/api/memory', { method: 'POST', auth: true, body: { personId: pid } });
  console.log('pinecone recall source:', recall.j.source);
  if (mem.j.pinecone?.status === 'ok') check('pinecone recall returns memory', recall.j.source === 'pinecone' && Boolean(recall.j.memory), recall.j.memory || '');
  const tick = await req('/api/agent/tick', { method: 'POST', auth: true });
  check('scheduler tick runs', tick.status === 200 && Array.isArray(tick.j.events));
  const tts = await req('/api/voice/tts', { method: 'POST', auth: true, body: { text: 'Happy New Year from the Midnight Postman' } });
  console.log('deepgram TTS:', tts.j.status);
  if (tts.j.status === 'NOT_CONFIGURED') { blocked++; console.log('BLOCKED: Deepgram not configured (honest fallback labelled)'); }
  else {
    check('deepgram TTS returns stored audio', tts.j.status === 'ok' && Boolean(tts.j.audioUrl));
    const audioRes = await fetch(BASE + tts.j.audioUrl);
    const audioBuf = Buffer.from(await audioRes.arrayBuffer());
    check('TTS audio served with bytes + content-type', audioRes.status === 200 && audioBuf.length > 1000 &&
      (audioRes.headers.get('content-type') || '').includes('audio'), `${audioBuf.length} bytes ${audioRes.headers.get('content-type')}`);
    const sttRes = await fetch(BASE + '/api/voice/stt', { method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'audio/mpeg' }, body: audioBuf });
    const stt = await sttRes.json();
    check('deepgram STT transcript of TTS audio', stt.status === 'ok' && /midnight postman/i.test(stt.transcript || ''), stt.transcript || '');
  }
  const arc = await req('/api/archive/save', { method: 'POST', auth: true });
  check('passport archive saves (local mirror at minimum)', arc.status === 200 && Boolean(arc.j.local));
  console.log('box archive:', arc.j.box?.status, arc.j.box?.location, arc.j.box?.fileId || '');
  if (arc.j.box?.status === 'NOT_CONFIGURED') blocked++;
  else {
    check('box archive save real (fileId + version)', arc.j.box?.status === 'ok' && Boolean(arc.j.box?.fileId && arc.j.box?.version));
    const arc2 = await req('/api/archive/save', { method: 'POST', auth: true });
    check('box second save creates new version of same file',
      arc2.j.box?.status === 'ok' && arc2.j.box?.fileId === arc.j.box?.fileId &&
      Boolean(arc2.j.box?.version) && arc2.j.box?.version !== arc.j.box?.version,
      `${arc.j.box?.version} -> ${arc2.j.box?.version}`);
    const list = await req('/api/archive', { auth: true });
    check('box list shows passport file in Box',
      (list.j.box?.entries || []).some(e => String(e.id) === String(arc.j.box?.fileId)));
  }
  if (process.env.SEND_TEST_EMAIL) {
    const card = await req('/api/cards', { method: 'POST', auth: true, body: { personId: pid } });
    const mail = await req('/api/deliver/email', { method: 'POST', auth: true,
      body: { to: process.env.SEND_TEST_EMAIL, approved: true, cardId: card.j.card?.id } });
    console.log('agentmail:', mail.j.status, mail.j.id || '');
    check('email sent via connector with provider id', mail.j.status === 'ok' && Boolean(mail.j.id));
  } else console.log('SKIPPED email send: set SEND_TEST_EMAIL=you@example.com to run it (sends one real email)');
  const del = await req(`/api/people/${pid}`, { method: 'DELETE', auth: true });
  check('cleanup: kill-test person deleted', del.status === 200);
} else {
  console.log('SKIPPED owner flow: set OWNER_TOKEN to run it');
}

console.log(`\nkill-tests: ${pass} pass, ${fail} fail, ${blocked} blocked-on-connectors`);
process.exit(fail ? 1 : 0);
