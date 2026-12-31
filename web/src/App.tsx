import { useCallback, useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import ProductHome from './ProductHome';
import Dashboard from './Dashboard';
import { api } from './api';
import type { Bootstrap, ProofConfig, ProofResult } from './api';
import { sound } from './sound';
import './papers.css';

gsap.registerPlugin(ScrollTrigger);
const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function App() {
  const cardMatch = window.location.pathname.match(/^\/card\/([^/]+)/);
  if (cardMatch) return <CardPage id={decodeURIComponent(cardMatch[1])} />;
  return <World />;
}

function CardPage({ id }: { id: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.card>> | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('t');
    api.card(id, t).then(setData).catch(() => setErr('This postcard link could not be opened. It may have expired — ask your sender to wake Nini again.'));
  }, [id]);
  return (
    <main className="card-page"><article className="card-paper">
      <span className="card-waves" aria-hidden="true">∿∿∿∿</span>
      <span className="card-postmark" aria-hidden="true">{(data?.card.city || 'MIDNIGHT').toUpperCase()}<br />00:00</span>
      <span className="card-stamp" aria-hidden="true"><img src="/art/nini-deliver.webp" alt="" /><b>00:00 ✦</b></span>
      <img className="card-nini" src="/art/nini-deliver.webp" alt="Nini delivering a postcard" />
      <p className="eyebrow">Delivered at your local midnight{data?.localLabel ? ` · ${data.localLabel}` : ''}</p>
      {err && <p className="lede">{err}</p>}
      {!data && !err && <p className="lede">Nini is fetching your postcard…</p>}
      {data && (<>
        <h1>For {data.card.to}{data.card.city ? `, in ${data.card.city}` : ''} <em>— right at midnight.</em></h1>
        <p className="card-greeting">“{data.card.greeting}”</p>
        {data.audioUrl && <audio className="card-audio" controls src={data.audioUrl} aria-label="Voice postcard" />}
        <p className="small-note">{data.card.late ? 'Delivered late, and labelled late. Nini does not lie.' : 'Someone who loves you sent Nini across the night so you would not feel forgotten.'}</p>
      </>)}
      <span className="card-knit" aria-hidden="true" />
    </article></main>
  );
}

function fmtIn(ms: number) {
  if (!isFinite(ms) || ms < 0) return 'soon';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `in ${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `in ${h}h ${m % 60}m` : `in ${Math.floor(h / 24)}d ${h % 24}h`;
}

function World() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [offline, setOffline] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [route, setRoute] = useState(() => window.location.hash);
  const [proofStamp, setProofStamp] = useState<{ name: string; city: string; fileId: string } | null>(() => {
    try { return JSON.parse(sessionStorage.getItem('nini-proof-stamp') || 'null'); } catch { return null; }
  });
  const busy = useRef(false);
  const onProduct = route.startsWith('#/home') || route.startsWith('#/dashboard') || route.startsWith('#/try-her-for-real');

  useEffect(() => {
    const onHash = () => { setRoute(window.location.hash); if (window.location.hash.startsWith('#/home') || window.location.hash.startsWith('#/dashboard') || window.location.hash.startsWith('#/try-her-for-real') || window.location.hash === '') window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (onProduct) return;
    api.bootstrap().then((b) => { setBoot(b); setOffline(false); })
      .catch(() => setOffline(true));
  }, [onProduct]);
  const earnProofStamp = useCallback((r: ProofResult) => {
    if (r.box.status !== 'ok' || !r.box.fileId) return;
    const stamp = { name: r.person.name, city: r.person.city, fileId: r.box.fileId };
    setProofStamp(stamp);
    try { sessionStorage.setItem('nini-proof-stamp', JSON.stringify(stamp)); } catch { /* private */ }
  }, []);

  useEffect(() => {
    if (onProduct || reduced) return;
    const lenis = new Lenis({ lerp: 0.08 });
    lenis.on('scroll', ScrollTrigger.update);
    let raf = 0; const loop = (t: number) => { lenis.raf(t); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); lenis.destroy(); };
  }, [onProduct]);

  const openHome = (section: string) => { window.location.hash = `#/try-her-for-real/${section}`; };
  const goMain = (e: React.MouseEvent) => { e.preventDefault(); window.location.hash = ''; };

  return (
    <main>
      <header className="site-head">
        <a className="wordmark" href="#top" onClick={onProduct ? goMain : undefined}>Nini<span className="wordmark-dot">.</span></a>
        <nav aria-label="Nini" className={onProduct ? 'nav-home' : 'nav-main'}>
          {onProduct ? <a href="#top" onClick={goMain}>← her home</a>
            : <><a href="#papers">Her papers</a><a href="#/try-her-for-real/people">Try her for real</a></>}
        </nav>
        <div className="head-actions">
          <span className={`status-pill${offline ? ' off' : ''}`}>{offline ? 'Live link unreachable' : '● awake on her Sprite'}</span>
          <button className="pill outline small" onClick={async () => setSoundOn(await sound.toggleMusic())} aria-pressed={soundOn}>{soundOn ? '♪ Music on' : '♪ Music off'}</button>
        </div>
      </header>
      <div className="knit-band" aria-hidden="true"><span /></div>

      {onProduct ? (
        <Dashboard focus={route.split('/')[2] || 'people'} />
      ) : (
        <>
          <ProductHome boot={boot} offline={offline} />
          <Papers boot={boot} onProof={earnProofStamp} openHome={openHome} />
          <FooterToy />
          <div className="knit-band knit-band-foot" aria-hidden="true"><span /></div>
        </>
      )}
      {offline && <p className="offline-banner" role="status">Live link unreachable. Nothing is being sent, and nothing is faked to fill the gap.</p>}
    </main>
  );
}

function FooterToy() {
  const stageRef = useRef<HTMLDivElement>(null);
  const ballRef = useRef<HTMLButtonElement>(null);
  const peekRef = useRef<HTMLImageElement>(null);
  const threadRef = useRef<SVGPolylineElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const running = useRef(false);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const frame = (t: number) => {
    const stage = stageRef.current, ball = ballRef.current, peek = peekRef.current,
      thread = threadRef.current, svg = svgRef.current;
    if (!stage || !ball || !peek || !thread || !svg) return;
    const range = Math.min(240, stage.clientWidth * 0.36);
    const seg: [number, number][] = [[0, 0], [0.32, -range], [0.72, range], [1, 0]];
    let x = 0;
    for (let i = 1; i < seg.length; i++) {
      const [a, ax] = seg[i - 1], [b, bx] = seg[i];
      if (t <= b) { const u = (t - a) / (b - a), e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; x = ax + (bx - ax) * e; break; }
    }
    const r = ball.offsetWidth / 2;
    ball.style.transform = `translateX(${x}px) rotate(${x / r * 57.3}deg)`;
    const W = stage.clientWidth, cx = W / 2, bx = cx + x;
    svg.setAttribute('viewBox', `0 0 ${W} 60`);
    const sag = Math.min(16, Math.abs(x) * 0.07);
    thread.setAttribute('points', `${cx},30 ${(cx + bx) / 2},${30 + sag} ${bx},30`);
    thread.style.opacity = t > 0.02 && t < 0.97 ? '0.9' : '0';
    const peekU = Math.max(0, 1 - Math.abs(t - 0.72) / 0.10);
    peek.style.opacity = String(peekU);
    peek.style.transform = `translate(calc(-50% + ${x}px),${26 - 26 * peekU}px) rotate(${-6 * peekU}deg)`;
  };

  const play = () => {
    if (running.current) return;
    if (reduced) { frame(0.72); window.setTimeout(() => frame(0), 900); return; }
    running.current = true;
    const t0 = performance.now(), dur = 3200;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      frame(t);
      if (t < 1) raf.current = requestAnimationFrame(step);
      else { running.current = false; frame(0); }
    };
    raf.current = requestAnimationFrame(step);
  };

  return (
    <footer className="pp-footer">
      <p className="pp-footer-hint">psst — tap the yarn ↓</p>
      <div className="pp-footer-stage" ref={stageRef}>
        <svg className="pp-footer-thread" ref={svgRef} preserveAspectRatio="none" aria-hidden="true">
          <polyline ref={threadRef} points="" />
        </svg>
        <img className="pp-footer-peek" ref={peekRef} src="/art/nini-hero.webp" alt="" />
        <button className="pp-footer-ball" ref={ballRef} type="button" onClick={play} aria-label="Roll Nini's yarn ball">
          <img draggable={false} src="/art/home/yarn.webp" alt="" />
        </button>
      </div>
      <p><b>Nini.</b> The sweater is loud. Her heart is quiet.<br />You go be with your people — I'll remember the midnights.</p>
      <a className="pill coral" href="#/try-her-for-real/people">Try her for real →</a>
    </footer>
  );
}

function Papers({ boot, onProof, openHome }: { boot: Bootstrap | null; onProof: (r: ProofResult) => void; openHome: (s: string) => void }) {
  const rootRef = useRef<HTMLElement>(null);
  const playDefault = 'Go on. Try to make me cheat midnight.';
  const [playLine, setPlayLine] = useState(playDefault);
  const [eggnogBusy, setEggnogBusy] = useState(false);
  const playTimers = useRef<number[]>([]);
  useEffect(() => () => { playTimers.current.forEach((t) => window.clearTimeout(t)); }, []);
  const sayPlay = (line: string) => {
    playTimers.current.forEach((t) => window.clearTimeout(t));
    playTimers.current = [];
    setEggnogBusy(false);
    // The clicked line stays until another button replaces it.
    setPlayLine(line);
  };
  useEffect(() => {
    if (reduced) return;
    const ctx = gsap.context(() => {
      gsap.utils.toArray<HTMLElement>('.pp-paper').forEach((paper, i) => {
        gsap.fromTo(paper, { y: 90, rotate: i % 2 ? 2.4 : -2.4 },
          { y: 0, rotate: i % 2 ? 0.7 : -0.7, ease: 'none',
            scrollTrigger: { trigger: paper, start: 'top bottom', end: 'top 18%', scrub: 0.6 } });
      });
      gsap.to('.pp-progress i', { scaleX: 1, ease: 'none',
        scrollTrigger: { trigger: '.pp-stack', start: 'top 60%', end: 'bottom bottom', scrub: 0.4 } });
    }, rootRef);
    return () => ctx.revert();
  }, []);
  const eggnog = () => {
    if (eggnogBusy) return;
    setEggnogBusy(true);
    playTimers.current.forEach((t) => window.clearTimeout(t));
    playTimers.current = [];
    // One persistent clicked line, exactly like cocoa: it stays until
    // another button replaces it. Only the busy state ends.
    setPlayLine('Nice try. Midnight is midnight.');
    playTimers.current.push(window.setTimeout(() => setEggnogBusy(false), 1400));
  };

  return (
    <section className="pp" id="papers" ref={rootRef} aria-label="Nini's papers">
      <div className="pp-intro">
        <p className="pp-hand">scroll — one paper at a time ↓</p>
        <h2>Her whole story, <em>six papers.</em></h2>
      </div>
      <div className="pp-stack"><div className="pp-pin">
        <div className="pp-progress" aria-hidden="true"><i /></div>

        <article className="pp-paper pp-sleep">
          <span className="pp-no">paper 1 / 6 · sleep</span><span className="pp-stampmark">00:00<br />soon</span>
          <img className="pp-art" src="/art/nini-sleep.webp" alt="Nini asleep, hugging her satchel" />
          <div><h3>I sleep on <em>my Sprite.</em></h3>
          <p>One tiny home of my own. I don't buzz, I don't nag. A good friend knows when to be quiet.</p></div>
        </article>

        <article className="pp-paper pp-wake">
          <span className="pp-no">paper 2 / 6 · wake</span><span className="pp-stampmark">23:59<br />→ 00:00</span>
          <img className="pp-art" src="/art/nini-wake.webp" alt="Nini waking and stretching" />
          <div><h3>I wake only for <em>their midnight.</em></h3>
          <p>Birthday, festival, exam morning — wherever they are, whatever timezone. Even while you sleep.</p></div>
        </article>

        <article className="pp-paper pp-deliver">
          <span className="pp-no">paper 3 / 6 · deliver</span><span className="pp-stampmark">delivered<br />✓</span>
          <img className="pp-art" src="/art/nini-deliver.webp" alt="Nini delivering a postcard with her lantern" />
          <div><h3>I wish them <em>in your place.</em></h3>
          <p>Your words, one small memory only they would know, spoken gently. Personal — never a broadcast.</p></div>
        </article>

        <article className="pp-paper pp-proof">
          <span className="pp-no">paper 4 / 6 · try her for real</span><span className="pp-stampmark">real<br />calls</span>
          <div className="pp-proof-grid">
            <div><h3>Don't believe me. <em>Try me.</em></h3>
            <p>Teach me one memory. Pinecone remembers it, Deepgram speaks it, Box stamps the proof. Live, right here.</p></div>
            <ProofForm onProof={onProof} />
          </div>
        </article>

        <article className="pp-paper pp-play">
          <span className="pp-no">paper 5 / 6 · play</span><span className="pp-stampmark">eggnog<br />?</span>
          <img className="pp-art small" src="/art/nini-eggnog.webp" alt="Nini wobbling after eggnog" />
          <div><h3>The sweater is loud. <em>Try me.</em></h3>
          <p className="pp-speech" role="status" aria-live="polite">“{playLine}”</p>
          <div className="pp-toys">
            <button type="button" onClick={() => sayPlay(boot ? `Real cocoa on my Sprite: ${boot.state.cocoa}%. Refill it in “Try her for real”.` : 'Asking my backend for the real cocoa level…')}><img src="/art/home/mug.webp" alt="" />cocoa{boot ? ` · ${boot.state.cocoa}%` : ''}</button>
            <button type="button" onClick={eggnog} disabled={eggnogBusy} aria-disabled={eggnogBusy}><img src="/art/home/eggnog.webp" alt="" />eggnog?</button>
            <button type="button" onClick={() => openHome('people')}><img src="/art/home/lantern.webp" alt="" />real deliveries →</button>
          </div></div>
        </article>

        <article className="pp-paper pp-close">
          <span className="pp-no">paper 6 / 6 · your turn</span><span className="pp-stampmark">with<br />love</span>
          <img className="pp-art" src="/art/nini-closing.webp" alt="Nini writing a letter" />
          <div><h3>Tell me <em>who you love.</em></h3>
          <p>You go be with your people. I'll remember the midnights — birthdays, festivals, all year.</p>
          <button type="button" className="pill coral big" onClick={() => openHome('people')}>Try her for real →</button></div>
        </article>
      </div></div>
    </section>
  );
}

function ProofForm({ onProof }: { onProof: (r: ProofResult) => void }) {
  const [cfg, setCfg] = useState<ProofConfig | null>(null);
  const [name, setName] = useState(''); const [cityId, setCityId] = useState('delhi');
  const [memory, setMemory] = useState(''); const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(''); const [result, setResult] = useState<ProofResult | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  useEffect(() => { api.proofConfig().then(setCfg).catch(() => setCfg(null)); }, []);
  const run = async () => {
    if (busy || !name.trim() || !memory.trim()) return;
    setBusy(true); setErr(''); setResult(null);
    try {
      const r = await api.proofRun({ name: name.trim(), cityId, memoryId: 'custom', customMemory: memory.trim() });
      setResult(r); onProof(r);
      setTimeout(() => audioRef.current?.play().catch(() => {}), 350);
    } catch (e) { setErr(e instanceof Error ? e.message : 'That did not go through — nothing was faked.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="pp-form">
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your first name" aria-label="Your first name" maxLength={40} />
      <select value={cityId} onChange={(e) => setCityId(e.target.value)} aria-label="Your city">
        {(cfg?.cities || [{ id: 'delhi', city: 'Delhi', timezone: 'Asia/Kolkata' }]).map((c) => <option key={c.id} value={c.id}>{c.city}</option>)}
      </select>
      <textarea value={memory} onChange={(e) => setMemory(e.target.value)} rows={2} maxLength={80} placeholder="One small thing — she loves aarti before big days…" aria-label="One small memory" />
      <button type="button" className="pill coral" onClick={() => void run()} disabled={busy || !name.trim() || !memory.trim()}>
        {busy ? 'Nini is remembering…' : 'Remember this, for real →'}
      </button>
      {cfg && <p className="pp-note">Real Pinecone memory + Nini's brain + Deepgram + Box calls, paced: {cfg.runsLeftThisHour} proofs left for you this hour. Synthetic voice, labelled. Nothing is emailed to anyone.</p>}
      {err && <p className="pp-error" role="alert">{err}</p>}
      {result && (
        <div className="pp-result" aria-live="polite">
          <p><b>Without memory:</b> “{result.greetings.before}”</p>
          <p><b>With memory:</b> {result.greetings.after ? `“${result.greetings.after}”` : 'Pinecone could not recall it this run, so I do not pretend I remembered.'}</p>
          {result.brain?.status === 'ok' && result.brain.reason && <p className="pp-note">Nini thought: “{result.brain.reason}”</p>}
          {result.deepgram.audioUrl && <audio ref={audioRef} controls src={result.deepgram.audioUrl} aria-label="Voice postcard, synthetic voice" />}
          <p className="pp-note">Pinecone {result.pinecone.status} · Brain {result.brain?.status || '—'}{result.pinecone.score != null ? ` (${result.pinecone.score.toFixed(2)})` : ''} · Deepgram {result.deepgram.status} · Box {result.box.status}{result.box.fileId ? ` · stamp ${result.box.fileId}` : ''}</p>
        </div>
      )}
    </div>
  );
}

