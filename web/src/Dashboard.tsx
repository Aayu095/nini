import { useCallback, useEffect, useRef, useState } from 'react';
import { api, dashboardApi as owner } from './api';
import type { Bootstrap, Person } from './api';
import './dashboard.css';

/* Nini's real dashboard — one clear path:
   tell Nini who -> pick a wish card -> she schedules their midnight ->
   approve -> she delivers (AgentMail email or signed postcard link) ->
   ledger + passport stamp prove it.
   Everything here is real backend data. No seeded people, no simulated
   deliveries, and no lock: it opens straight into the real product.
   Abuse guards live server-side (session cookie, caps, confirm-to-send). */

const WISH_CARDS = [
  { id: 'birthday', occasion: 'birthday', title: 'Birthday at 00:00', art: '/art/nini-wake.webp',
    text: 'Happy birthday, {name} — first wish of your day, right at your midnight. I remembered, so you would not feel forgotten.' },
  { id: 'new-year', occasion: 'new-year', title: 'New Year midnight', art: '/art/nini-hero.webp',
    text: 'Happy New Year, {name} — your midnight, witnessed and stamped. Naya saal, poora pyaar.' },
  { id: 'festival', occasion: 'festival', title: 'Festival morning', art: '/art/nini-memory.webp',
    text: 'Warm wishes, {name} — delivered the moment your festival day began. Aaram se, khushi se.' },
  { id: 'big-day', occasion: 'big-day', title: 'Big day / exam', art: '/art/nini-deliver.webp',
    text: 'Today is yours, {name}. Go gently, go bravely. I am awake at your midnight so you start loved.' },
  { id: 'anniversary', occasion: 'anniversary', title: 'Anniversary', art: '/art/nini-closing.webp',
    text: 'Happy anniversary, {name} — thinking of you at the very start of your day.' },
  { id: 'just-because', occasion: 'just-because', title: 'Just because', art: '/art/nini-sleep.webp',
    text: 'No reason, {name}. Just your midnight, and me thinking of you.' },
];
const COMMON_TZ = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Pacific/Auckland', 'Pacific/Kiritimati', 'Pacific/Apia', 'Pacific/Pago_Pago'];

function fmtIn(ms: number) {
  if (!isFinite(ms)) return '';
  if (ms < 0) return 'midnight passed — see queue';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `in ${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `in ${h}h ${m % 60}m` : `in ${Math.floor(h / 24)}d ${h % 24}h`;
}
const fmtDate = (iso?: string) => iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

export default function Dashboard({ focus }: { focus: string }) {
  const [pub, setPub] = useState<Bootstrap | null>(null);
  const [own, setOwn] = useState<Bootstrap | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [tzs, setTzs] = useState<string[]>(COMMON_TZ);

  const refresh = useCallback(async () => {
    setLoading(true);
    // Public + dashboard state load in parallel (not one after the other),
    // and the dashboard bootstrap auto-retries twice: the first click must
    // open the real product, not sit on a loading card.
    const ownWithRetry = async () => {
      let last: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { return await owner.bootstrap(); }
        catch (e) { last = e; if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1))); }
      }
      throw last;
    };
    const [pubR, ownR] = await Promise.allSettled([api.bootstrap(), ownWithRetry()]);
    if (pubR.status === 'fulfilled') setPub(pubR.value);
    if (ownR.status === 'fulfilled') { setOwn(ownR.value); setErr(''); }
    else {
      setOwn(null);
      setErr(ownR.reason instanceof Error ? `Nini could not load: ${ownR.reason.message}` : 'Nini could not load.');
    }
    setLoading(false);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { api.timezones().then((r) => { if (r.timezones?.length) setTzs(r.timezones); }).catch(() => {}); }, []);
  const scrolledFor = useRef('');
  useEffect(() => {
    if (!own || scrolledFor.current === focus) return;
    scrolledFor.current = focus;
    const el = document.getElementById(`dash-${focus}`);
    if (el && focus !== 'people') el.scrollIntoView({ block: 'start' });
  }, [focus, own]);

  const run = async (label: string, fn: () => Promise<string>) => {
    if (busy) return; setBusy(label); setErr('');
    try { setNote(await fn()); await refresh(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'That did not go through — nothing was faked.'); }
    finally { setBusy(''); }
  };

  const people = own?.people || [];
  const queue = own?.queue || [];
  const cards = own?.cards || [];
  const ledger = own?.ledger || [];
  const personName = (id?: string) => people.find((p) => p.id === id)?.name || 'someone';

  // composer state
  const [selPerson, setSelPerson] = useState('');
  const [selCard, setSelCard] = useState(WISH_CARDS[0].id);
  const [personalLine, setPersonalLine] = useState('');
  const [confirmSend, setConfirmSend] = useState(false);
  const [lastCardId, setLastCardId] = useState('');
  useEffect(() => { if (!selPerson && people.length) setSelPerson(people[0].id); }, [people, selPerson]);
  const person: Person | undefined = people.find((p) => p.id === selPerson);
  const wish = WISH_CARDS.find((c) => c.id === selCard) || WISH_CARDS[0];
  const preview = person
    ? wish.text.replace('{name}', person.name.split(' ')[0]) + (personalLine.trim() ? ` ${personalLine.trim()}` : '')
    : wish.text.replace('{name}', '…');

  // add-person form
  const [f, setF] = useState({ name: '', city: '', timezone: 'Asia/Kolkata', occasion: 'birthday', occasionDate: '', channel: 'email', contact: '', memory: '', autoApprove: false });
  const set = (k: string, v: string | boolean) => setF((s) => ({ ...s, [k]: v }));

  // memory / voice / inbox / archive
  const [memText, setMemText] = useState('');
  const [memResult, setMemResult] = useState('');
  const [ttsText, setTtsText] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [inbox, setInbox] = useState<string>('');
  const [archive, setArchive] = useState<string>('');
  const [recording, setRecording] = useState(false);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const toggleRecord = async () => {
    if (recording) { recRef.current?.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream); chunksRef.current = [];
      rec.ondataavailable = (e) => chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); setRecording(false);
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        await run('stt', async () => {
          const r = await owner.stt(blob);
          if (r.transcript) { setPersonalLine(r.transcript); return `Deepgram heard you: “${r.transcript}” — added as your personal line.`; }
          return `Voice note saved; transcription status: ${r.status}${r.error ? ` (${r.error})` : ''}. Nothing was invented.`;
        });
      };
      recRef.current = rec; rec.start(); setRecording(true);
    } catch { setErr('Microphone permission was not given, so no voice note was recorded.'); }
  };

  return (
    <section className="dash" aria-label="Try Nini for real">
      <div className="dash-hero">
        <img src="/art/nini-memory.webp" alt="Nini holding a postcard" width={600} height={709} fetchPriority="high" />
        <div>
          <p className="pp-hand">try her for real — real work, one clear path</p>
          <h2>Tell me who. <em>I'll be there at 00:00.</em></h2>
          <p>
            {pub
              ? pub.peopleCount > 0
                ? `${pub.peopleCount} real ${pub.peopleCount === 1 ? 'person' : 'people'} on my round${pub.nextWake ? ` · next midnight ${fmtIn(+new Date(pub.nextWake.at) - Date.now())} (${pub.nextWake.localLabel})` : ''} · cocoa ${pub.state.cocoa}% · witnessed ${pub.passport.witnessed}`
                : `Nobody is on my round yet — that is the honest empty state. Add your first real person below. Cocoa ${pub.state.cocoa}% · witnessed ${pub.passport.witnessed}.`
              : 'Add your first real person below — I will be there at their midnight.'}
          </p>
          <ol className="dash-steps">
            <li>1 · Add a person</li><li>2 · Pick a wish card</li><li>3 · I schedule their midnight</li><li>4 · You approve</li><li>5 · I deliver + stamp it</li>
          </ol>
        </div>
      </div>

      {err && <p className="dash-error" role="alert">{err}</p>}
      {note && <p className="dash-note" role="status">{note}</p>}

      <>
          <div className="dash-toolbar">
            <span>{own ? `● open · scheduler last tick ${own.agent?.lastTickAt ? fmtDate(own.agent.lastTickAt) : '—'} · cocoa ${own.state.cocoa}% · approval ${own?.settings?.requireApproval ? 'required' : 'off'}` : loading ? '● open · loading your real round…' : '● open · backend unreachable — nothing faked'}</span>
            <div className="dash-row">
              {!own && !loading && <button type="button" className="pill coral small" onClick={() => void refresh()}>Try again</button>}
              <button type="button" className="pill outline small" disabled={!!busy || !own} onClick={() => void run('cocoa', async () => { await owner.cocoaFull(); return 'Cocoa refilled to full on the real backend.'; })}>Refill cocoa</button>
              <button type="button" className="pill outline small" disabled={!!busy || !own} onClick={() => void run('tick', async () => { const r = await owner.tick(); return `Scheduler tick ran for real (${r.events?.length || 0} events).`; })}>Run scheduler now</button>
            </div>
          </div>

          <div className="dash-grid">
            <article className="dash-card" id="dash-people">
              <header><img src="/art/home/satchel.webp" alt="" /><h3>1 · My people</h3></header>
              {!own && loading && <p className="dash-empty">Loading your real people…</p>}
              {own && people.length === 0 && <p className="dash-empty">No real people yet. Add your first person below — name, city, their timezone, the day, and where Nini should deliver.</p>}
              {people.map((p) => (
                <div className="dash-person" key={p.id}>
                  <div><b>{p.name}</b><span>{p.city || p.timezone} · {p.occasion} {p.occasionDate || ''} · via {p.channel || 'link'}{p.next ? ` · midnight ${fmtIn(+new Date(p.next.at) - Date.now())}` : ''}</span></div>
                  {p.canDelete && <button type="button" className="dash-mini" aria-label={`Remove ${p.name}`}
                    onClick={() => { if (window.confirm(`Remove ${p.name} and their unsent wishes?`)) void run('del', async () => { await owner.deletePerson(p.id); return `${p.name} removed from the real backend.`; }); }}>remove</button>}
                </div>
              ))}
              <div className="pp-form" style={{ marginTop: 16 }}>
                <input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Name — e.g. Mummy" aria-label="Name" maxLength={60} />
                <div className="dash-2col">
                  <input value={f.city} onChange={(e) => set('city', e.target.value)} placeholder="City" aria-label="City" maxLength={60} />
                  <input value={f.timezone} onChange={(e) => set('timezone', e.target.value)} list="nini-tzs" aria-label="Timezone" />
                  <datalist id="nini-tzs">{tzs.map((t) => <option key={t} value={t} />)}</datalist>
                </div>
                <div className="dash-2col">
                  <select value={f.occasion} onChange={(e) => set('occasion', e.target.value)} aria-label="Occasion">
                    {WISH_CARDS.map((c) => <option key={c.id} value={c.occasion}>{c.title}</option>)}
                  </select>
                  <input value={f.occasionDate} onChange={(e) => set('occasionDate', e.target.value)} placeholder="MM-DD · 08-15" aria-label="Occasion date MM-DD" maxLength={10} />
                </div>
                <div className="dash-2col">
                  <select value={f.channel} onChange={(e) => set('channel', e.target.value)} aria-label="Delivery channel">
                    <option value="email">Email (AgentMail)</option>
                    <option value="link">Signed postcard link</option>
                  </select>
                  <input value={f.contact} onChange={(e) => set('contact', e.target.value)} placeholder={f.channel === 'email' ? 'Their email' : 'Contact (optional for link)'} aria-label="Contact" maxLength={120} />
                </div>
                <textarea value={f.memory} onChange={(e) => set('memory', e.target.value)} rows={2} maxLength={500}
                  placeholder="One small memory only they would know — she loves aarti before big days…" aria-label="Memory" />
                <label className="dash-check"><input type="checkbox" checked={f.autoApprove} onChange={(e) => set('autoApprove', e.target.checked)} /> Auto-approve this person (otherwise you approve each delivery)</label>
                <button type="button" className="pill coral" disabled={!!busy || !own || !f.name.trim() || !f.occasionDate.trim()}
                  onClick={() => void run('add', async () => {
                    const r = await owner.addPerson({ ...f });
                    setSelPerson(r.person.id); setF({ ...f, name: '', contact: '', memory: '' });
                    return `${r.person.name} added for real. Next midnight: ${r.person.next?.localLabel || ''}. Memory stored${r.pinecone ? ` (Pinecone: ${r.pinecone.status})` : ''}.`;
                  })}>Add to my round →</button>
              </div>
            </article>

            <article className="dash-card" id="dash-compose">
              <header><img src="/art/home/envelope.webp" alt="" /><h3>2 · Pick a wish card</h3></header>
              {people.length === 0
                ? <p className="dash-empty">{!own && loading ? 'Loading your real people…' : 'Add a person first, then choose their card here. The cards below are the real prebuilt wishes Nini sends.'}</p>
                : <label className="dash-label">For
                    <select value={selPerson} onChange={(e) => setSelPerson(e.target.value)} aria-label="Person">
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.city || p.timezone}</option>)}
                    </select></label>}
              <div className="dash-wishes">
                {WISH_CARDS.map((c) => (
                  <button key={c.id} type="button" className={`dash-wish${selCard === c.id ? ' picked' : ''}`} onClick={() => setSelCard(c.id)} aria-pressed={selCard === c.id}>
                    <img src={c.art} alt="" /><b>{c.title}</b><span>{c.text.replace('{name}', person?.name.split(' ')[0] || 'their name')}</span>
                  </button>
                ))}
              </div>
              <div className="pp-form" style={{ marginTop: 14 }}>
                <textarea value={personalLine} onChange={(e) => setPersonalLine(e.target.value)} rows={2} maxLength={300}
                  placeholder="Your personal line (optional) — or record it below" aria-label="Personal line" />
                <div className="dash-row">
                  <button type="button" className="pill outline small" onClick={() => void toggleRecord()}>{recording ? '■ Stop voice note' : '● Record voice note (Deepgram)'}</button>
                </div>
                <div className="dash-preview" aria-live="polite"><span>postcard preview</span><p>“{preview}”</p>
                  <small>{person ? `Scheduled for ${person.name}'s midnight${person.next ? ` — ${person.next.localLabel} (${fmtIn(+new Date(person.next.at) - Date.now())})` : ''}. Preparing now creates the real card + voice; delivery still waits for midnight and approval.` : 'Preview only until a real person is chosen.'}</small></div>
                <button type="button" className="pill coral" disabled={!!busy || !person}
                  onClick={() => void run('card', async () => {
                    const r = await owner.prepareCard(person!.id, preview);
                    setLastCardId(r.card.id);
                    return `Real postcard prepared for ${person!.name}. Voice: ${r.voice.status}. Signed link is in Cards below — nothing emailed yet.`;
                  })}>Prepare this postcard for real →</button>
                <label className="dash-check"><input type="checkbox" checked={confirmSend} onChange={(e) => setConfirmSend(e.target.checked)} />
                  I approve sending the prepared card by email now{person?.contact ? ` to ${person.contact}` : ' (person needs an email contact first)'}</label>
                <button type="button" className="pill outline" disabled={!!busy || !person?.contact || !lastCardId || !confirmSend}
                  onClick={() => void run('email', async () => {
                    const r = await owner.sendEmail(person!.id, lastCardId);
                    setConfirmSend(false);
                    return r.status === 'ok' ? `AgentMail delivered it${r.id ? ` (message ${r.id})` : ''}. Ledger updated.` : `Email path answered honestly: ${r.status}${r.error ? ` — ${r.error}` : ''}. Ledger recorded it; nothing claimed sent.`;
                  })}>Send by AgentMail now</button>
              </div>
            </article>

            <article className="dash-card" id="dash-queue">
              <header><img src="/art/home/moon.webp" alt="" /><h3>3 · Schedule &amp; approval</h3></header>
              {!own && loading && <p className="dash-empty">Loading the real queue…</p>}
              {own && queue.length === 0 && <p className="dash-empty">Queue is empty because no real person is scheduled yet.</p>}
              {queue.map((j) => (
                <div className="dash-person" key={j.id}>
                  <div><b>{personName(j.personId)}</b><span>{j.status.replace(/_/g, ' ')} · due {fmtDate(j.dueAt)}{j.approved ? ' · approved' : ''}{j.lastError ? ` · ${j.lastError}` : ''}</span></div>
                  <div className="dash-row">
                    {!j.approved && !['sent', 'missed', 'dead_letter'].includes(j.status) &&
                      <button type="button" className="dash-mini" disabled={!!busy} onClick={() => void run('approve', async () => { await owner.queueAction(j.id, 'approve'); return `Approved. Nini delivers at ${personName(j.personId)}'s midnight — not before.`; })}>approve</button>}
                    {['failed', 'dead_letter', 'awaiting_connection'].includes(j.status) &&
                      <button type="button" className="dash-mini" disabled={!!busy} onClick={() => void run('retry', async () => { await owner.queueAction(j.id, 'retry'); return 'Retry queued for real.'; })}>retry</button>}
                  </div>
                </div>
              ))}
              <p className="dash-empty" style={{ marginTop: 12 }}>Approval stays on: nothing sends without your approve click{own?.settings?.requireApproval ? '' : ' (per-person auto-approve still respected)'}.</p>
            </article>

            <article className="dash-card" id="dash-passport">
              <header><img src="/art/home/passport.webp" alt="" /><h3>4 · Cards, passport &amp; ledger</h3></header>
              {own ? <p>Witnessed midnights: <b>{own.passport.witnessed}</b>{own.passport.ghosts ? ` · ghost stamps: ${own.passport.ghosts}` : ''}. No stamp, no claim.</p> : <p className="dash-empty">{loading ? 'Loading passport from the real backend…' : 'Passport unavailable — backend unreachable.'}</p>}
              {own && cards.length === 0 && <p className="dash-empty">No postcards prepared yet.</p>}
              {cards.slice(0, 8).map((c) => (
                <div className="dash-person" key={c.id}>
                  <div><b>{c.to}</b><span>{c.status} · {c.occasion || ''} · due {fmtDate(c.dueAt)} · memory: {c.memorySource || 'local'}</span>
                    <span className="dash-greet">“{c.greeting}”</span></div>
                  {c.url && <a className="dash-mini" href={c.url} target="_blank" rel="noreferrer">open</a>}
                </div>
              ))}
              <h4 className="dash-h4">Delivery ledger</h4>
              {!own && loading && <p className="dash-empty">Loading the real ledger…</p>}
              {own && ledger.length === 0 && <p className="dash-empty">Ledger empty — nothing has been sent, and Nini will not pretend otherwise.</p>}
              {ledger.slice(0, 8).map((l, i) => (
                <div className="dash-person" key={l.id || i}><div><b>{l.status || 'recorded'}</b>
                  <span>{l.channel || ''}{l.manual ? ' · manual' : ''} · {fmtDate(l.at)}{l.reason ? ` · ${l.reason}` : ''}</span></div></div>
              ))}
            </article>

            <article className="dash-card" id="dash-teach">
              <header><img src="/art/home/lantern.webp" alt="" /><h3>Memory &amp; voice</h3></header>
              <div className="pp-form">
                <textarea value={memText} onChange={(e) => setMemText(e.target.value)} rows={2} maxLength={500}
                  placeholder={person ? `Teach Nini about ${person.name}…` : 'Choose a person above first'} aria-label="Teach memory" />
                <div className="dash-row">
                  <button type="button" className="pill coral small" disabled={!!busy || !person || !memText.trim()}
                    onClick={() => void run('memory', async () => {
                      const r = await owner.memory(person!.id, memText.trim()); setMemText('');
                      setMemResult(`Stored locally (${r.local || 'ok'}) · Pinecone: ${r.pinecone?.status || '—'}`);
                      return `Nini learned that about ${person!.name}.`;
                    })}>Teach her</button>
                  <button type="button" className="pill outline small" disabled={!!busy || !person}
                    onClick={() => void run('recall', async () => {
                      const r = await owner.memory(person!.id);
                      const m = typeof r.memory === 'string' ? r.memory : (r.active?.map((a) => a.text).join(' · ') || '');
                      setMemResult(m ? `Recalled (${r.source || 'local'}): ${m}` : 'No memory stored for this person yet.');
                      return 'Recall checked for real.';
                    })}>Recall</button>
                </div>
                {memResult && <p className="dash-note">{memResult}</p>}
                <textarea value={ttsText} onChange={(e) => setTtsText(e.target.value)} rows={2} maxLength={400}
                  placeholder="Hear Nini speak a line (Deepgram synthetic voice, labelled)" aria-label="Text to speak" />
                <button type="button" className="pill outline small" disabled={!!busy || !ttsText.trim()}
                  onClick={() => void run('tts', async () => {
                    const r = await owner.tts(ttsText.trim());
                    if (r.audioUrl) { setAudioUrl(r.audioUrl); return 'Deepgram voice ready below.'; }
                    return `Voice status: ${r.status}${r.error ? ` — ${r.error}` : ''}. No fake audio.`;
                  })}>Speak it</button>
                {audioUrl && <audio controls src={audioUrl} aria-label="Nini voice, synthetic" />}
              </div>
            </article>

            <article className="dash-card">
              <header><img src="/art/home/yarn.webp" alt="" /><h3>Inbox, archive &amp; diary</h3></header>
              <div className="dash-row">
                <button type="button" className="pill outline small" disabled={!!busy || !own}
                  onClick={() => void run('inbox', async () => {
                    const r = await owner.inbox().catch((e) => ({ status: 'unavailable', count: 0, error: e instanceof Error && e.message.includes('503') ? 'email connector is not configured here' : 'inbox check failed' }));
                    setInbox(r.status === 'ok' ? (r.count ? `${r.count} repl${r.count === 1 ? 'y' : 'ies'} in her inbox. Contents stay private — counts only here.` : 'No replies yet.') : `Inbox status: ${r.status}${r.error ? ` — ${r.error}` : ''}`);
                    return 'AgentMail inbox checked.';
                  })}>Check replies inbox</button>
                <button type="button" className="pill outline small" disabled={!!busy || !own}
                  onClick={() => void run('archive', async () => {
                    const saved = await owner.archiveSave();
                    const list = await owner.archiveList();
                    setArchive(`Saved (${saved.box?.location || saved.box?.status || 'local'}) · local archives: ${list.localCount || 0} · Box: ${list.box?.status || '—'}`);
                    return 'Passport archive saved for real.';
                  })}>Archive passport to Box</button>
              </div>
              {inbox && <pre className="dash-pre">{inbox}</pre>}
              {archive && <p className="dash-note">{archive}</p>}
              <h4 className="dash-h4">Her diary</h4>
              {!own && loading && <p className="dash-empty">Loading her diary…</p>}
              {own && (own.diary || []).length === 0 && <p className="dash-empty">No diary entries yet.</p>}
              {(own?.diary || []).slice(0, 6).map((d, i) => <p className="dash-diary" key={i}>{fmtDate(d.at)} — {d.text}</p>)}
              <h4 className="dash-h4">Connectors</h4>
              <p className="dash-connectors">{own ? Object.entries(own.connectors).map(([k, v]) => `${k}: ${v.status}`).join(' · ') : loading ? 'checking connectors…' : 'connector status unavailable'}</p>
            </article>
          </div>
      </>
    </section>
  );
}
