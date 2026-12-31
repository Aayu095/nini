import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bootstrap } from './api';
import './product-home.css';

/* Nini's home. Hero objects are showcase only — clicking them stays in
   the room and Nini talks; they never navigate to the dashboard (that is
   only via the explicit Dashboard/nav/footer buttons). Cocoa/next-wake
   and the counts she quotes are real backend state. Poke/eggnog are
   play only and claim no delivery. The yarn ball is stationary
   decoration in her room — it never moves. */

type Pose = 'hero' | 'sleep' | 'wake' | 'deliver' | 'eggnog' | 'memory' | 'passport';

const LINES = [
  'hehe. that tickles.',
  'I remember everyone. Even you poking me.',
  'The sweater is loud. My heart is quiet.',
  'Midnight is midnight. I never cheat it.',
  "Tell me who you love. I'll be there at 00:00.",
];

function fmtIn(ms: number) {
  if (!isFinite(ms) || ms < 0) return 'soon';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `in ${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `in ${h}h ${m % 60}m`;
  return `in ${Math.floor(h / 24)}d ${h % 24}h`;
}

export default function ProductHome({ boot, offline }: {
  boot: Bootstrap | null;
  offline: boolean;
}) {
  const [speech, setSpeech] = useState('psst. poke me, or pick something in my room. yes, the sweater is supposed to look like this.');
  const [pose, setPose] = useState<Pose>('hero');
  const [anim, setAnim] = useState('');
  const [day, setDay] = useState(false);
  const [pokes, setPokes] = useState(0);
  const [hearts, setHearts] = useState<{ id: number; x: number; y: number; c: string; ch: string }[]>([]);
  const roomRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLButtonElement>(null);
  const poseTimer = useRef<number>(0);
  const eggnogTimers = useRef<number[]>([]);

  const nextIn = boot?.nextWake ? +new Date(boot.nextWake.at) - Date.now() : NaN;
  const cocoaPct = boot?.state.cocoa ?? 0;

  const say = (t: string) => setSpeech(t);
  const showPose = (p: Pose, cls = '', backMs = 0) => { // clicked pose + line stay until next click
    setPose(p);
    if (cls) { setAnim(''); requestAnimationFrame(() => setAnim(cls)); }
    window.clearTimeout(poseTimer.current);
    if (backMs) poseTimer.current = window.setTimeout(() => setPose('hero'), backMs);
  };
  const burst = (clientX: number, clientY: number, n = 5) => {
    const r = roomRef.current?.getBoundingClientRect(); if (!r) return;
    const items = Array.from({ length: n }, (_, i) => ({
      id: Date.now() + i, x: clientX - r.left + (Math.random() * 90 - 45), y: clientY - r.top,
      c: ['#e4573d', '#f2b544', '#e4573d'][i % 3], ch: ['♥', '✦', '♥'][i % 3],
    }));
    setHearts((h) => [...h, ...items]);
    setTimeout(() => setHearts((h) => h.filter((x) => !items.includes(x))), 1200);
  };

  /* cursor-follow spring + bg parallax */
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
    const layers = () => [...document.querySelectorAll<HTMLElement>('.ph-room [data-depth]')];
    const onMove = (e: MouseEvent) => {
      tx = (e.clientX / window.innerWidth - 0.5) * 12;
      ty = (e.clientY / window.innerHeight - 0.5) * 6;
    };
    document.addEventListener('mousemove', onMove);
    const loop = () => {
      cx += (tx - cx) * 0.07; cy += (ty - cy) * 0.07;
      if (wrapRef.current) wrapRef.current.style.transform = `translateX(-50%) rotate(${cx * 0.4}deg) translate(${cx}px,${cy}px)`;
      layers().forEach((l) => {
        const d = Number(l.dataset.depth || 0);
        l.style.transform = `translate(${-cx * d / 12}px,${-cy * d / 18}px)`;
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { document.removeEventListener('mousemove', onMove); cancelAnimationFrame(raf); };
  }, []);

  /* stars + garland bulbs */
  const stars = useMemo(() => Array.from({ length: 46 }, (_, i) => ({
    left: (i * 37.7) % 100, top: (i * 23.3) % 46, size: 1.5 + ((i * 7) % 26) / 10, delay: (i % 36) / 10,
  })), []);
  const bulbs = useMemo(() => {
    const cols = ['#f2b544', '#e4573d', '#ffb59d', '#8fa3d9', '#7a9e7e'];
    return Array.from({ length: 17 }, (_, i) => ({
      left: 3 + i * 5.9, top: 14 + Math.sin((i / 16) * Math.PI * 2.2) * 16 + (i % 2) * 7,
      color: cols[i % 5], dur: 2.6 + (i % 5) * 0.5, delay: i * 0.17,
    }));
  }, []);

  const poke = (e: React.MouseEvent) => {
    const n = pokes + 1; setPokes(n);
    showPose('hero', 'ph-squash', 0);
    say(LINES[n % LINES.length]);
    burst(e.clientX, e.clientY);
  };

  const cocoa = (e: React.MouseEvent) => {
    eggnogTimers.current.forEach((t) => window.clearTimeout(t));
    eggnogTimers.current = [];
    setAnim('');
    showPose('hero', 'ph-squash', 0);
    say(boot ? `Real cocoa on my Sprite: ${cocoaPct}%. Refill it in “Try her for real”.` : 'Asking my backend for the real cocoa level…');
    burst(e.clientX, e.clientY, 4);
  };

  useEffect(() => () => { eggnogTimers.current.forEach((t) => window.clearTimeout(t)); }, []);
  const eggnog = () => {
    eggnogTimers.current.forEach((t) => window.clearTimeout(t));
    eggnogTimers.current = [];
    // Eggnog is one persistent clicked state, exactly like cocoa: the
    // line and pose stay until cocoa (or another object) is clicked.
    // Only the wobble animation stops — nothing reverts on a timer.
    showPose('eggnog', 'ph-wobble', 0);
    say('Nice try. Midnight is midnight.');
    eggnogTimers.current.push(window.setTimeout(() => setAnim(''), 1600));
  };

  const toggleDay = () => {
    const next = !day; setDay(next);
    showPose(next ? 'wake' : 'sleep', '', 0);
    say(next ? 'Morning already? I was dreaming of midnights.' : 'Goodnight. I will wake when it matters.');
  };

  /* Yarn stays in its original place in the room. Clicking it only
     gets a line from Nini — no drag, no chase, no movement. */
  const yarn = () => say('My yarn stays right here. The sweater is loud enough.');

  return (
    <section className="ph" id="top" aria-label="Nini's home">
      <SnowCanvas className="ph-snow-page" density={11000} />
      <div className="ph-top">
        <p className="ph-tagline">her home, your people, their midnight</p>
        <div className="ph-top-actions">
          <button type="button" className="ph-pill" onClick={toggleDay} aria-pressed={day}>{day ? 'night' : 'morning'}</button>
          <span className="ph-pill static" role="status">
            ● {offline ? 'live link unreachable' : boot?.nextWake ? `next real midnight ${fmtIn(nextIn)}` : boot ? 'no one on my round yet' : 'awake on her Sprite'}
          </span>
        </div>
      </div>

      <main className={`ph-room${day ? ' day' : ''}`} ref={roomRef}>
        <div className="ph-bgfx" aria-hidden="true">
          <div className="ph-wallpaper" data-depth="4" />
          <div className="ph-postmarks" data-depth="6" />
          <div className="ph-moonbeam" data-depth="10" />
          <div className="ph-stars" data-depth="14">
            {stars.map((s, i) => <i key={i} style={{ left: `${s.left}%`, top: `${s.top}%`, width: s.size, height: s.size, animationDelay: `${s.delay}s` }} />)}
          </div>
          <SnowCanvas className="ph-snow-room" density={4200} />
          <div className="ph-snowdrift" />
          <div className="ph-lampglow" />
          <div className="ph-hearth" />
          <div className="ph-floordepth" />
          <div className="ph-rugshadow" />
          <div className="ph-garland" data-depth="8">
            <svg viewBox="0 0 1200 86" preserveAspectRatio="none" aria-hidden="true">
              <path d="M-10 6 Q 300 78 610 34 T 1210 10" fill="none" stroke="#3b2340" strokeWidth="3" />
              <path d="M-10 22 Q 360 96 720 48 T 1210 30" fill="none" stroke="#3b2340" strokeWidth="2.5" opacity=".65" />
            </svg>
            {bulbs.map((b, i) => (
              <i key={i} className="ph-bulb" style={{ left: `${b.left}%`, top: `${b.top / 12.2}cqw`, background: b.color, boxShadow: `0 0 14px 4px ${b.color}88`, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` }} />
            ))}
          </div>
          <div className="ph-strung" data-depth="9">
            <div className="ph-card c1">✉</div><div className="ph-card c2">♥</div>
          </div>
          <div className="ph-vignette" />
        </div>

        <h1 className="ph-title">Hello,<br />I'm <em>Nini.</em></h1>
        <p className="ph-sub">I wake at your loved ones' midnight and wish them in your place. This is my home — touch things, everything here works.</p>
        <div className="ph-speech" role="status" aria-live="polite">{speech}</div>

        <button type="button" className="ph-nini-wrap" ref={wrapRef} onClick={poke} aria-label="Poke Nini">
          <img draggable={false} className={`ph-nini ${anim}`} src={`/art/nini-${pose}.webp`} alt="Nini, tiny midnight postman in a loud sweater" />
        </button>

        <Obj id="moon" label="next wake" onClick={() => { showPose('wake','',0); say(boot?.nextWake ? `Next real midnight ${fmtIn(nextIn)} (${boot.nextWake.localLabel}). Then I sleep again.` : 'Nobody is on my round yet. Add real people in “Try her for real”, up top.'); }} />
        <Obj id="satchel" label="my people" onClick={() => { showPose('deliver', 'ph-squash', 0); say(boot ? (boot.peopleCount ? `${boot.peopleCount} real ${boot.peopleCount === 1 ? 'person is' : 'people are'} on my round. I carry them in here.` : 'Nobody is on my round yet. Add real people in “Try her for real”, up top.') : 'Asking my backend who is on my round…'); }} />
        <Obj id="passport" label="passport" onClick={() => { showPose('passport', 'ph-squash', 0); say(boot ? `${boot.passport.witnessed} witnessed, ${boot.passport.ghosts} ghost. Only real midnights get stamped.` : 'Asking my backend for my real passport…'); }} />
        <Obj id="envelope" label="teach me" onClick={() => { showPose('memory', 'ph-squash', 0); say('Teach me one small thing about each person. That lives in “Try her for real”, up top.'); }} />
        <Obj id="mug" label="cocoa" onClick={cocoa} />
        <Obj id="eggnog" label="eggnog?" onClick={eggnog} />
        <Obj id="lantern" label="my lantern" onClick={(e) => { showPose('deliver', 'ph-squash', 0); say('This lights my way to their door.'); burst(e.clientX, e.clientY, 4); }} />

        <button type="button" className="ph-yarn" aria-label="Yarn" onClick={yarn}>
          <img src="/art/home/yarn.webp" alt="" draggable={false} /><span>yarn</span>
        </button>

        <div className="ph-fuel" aria-label={`Real cocoa fuel ${cocoaPct} percent`}>
          cocoa fuel
          <div className="ph-bar"><i style={{ width: `${cocoaPct}%` }} /></div>
        </div>

        {hearts.map((h) => <div key={h.id} className="ph-heart" style={{ left: h.x, top: h.y, color: h.c }} aria-hidden="true">{h.ch}</div>)}

      </main>
      <p className="ph-hint">everything cute here has a job — touch things and I will tell you. Try her for real, up top, is my real round. <a href="#papers">scroll — my papers ↓</a></p>
    </section>
  );
}

function Obj({ id, label, onClick }: { id: string; label: string; onClick: (e: React.MouseEvent) => void }) {
  return (
    <button type="button" className={`ph-obj ph-${id}`} onClick={onClick} aria-label={label}>
      <img draggable={false} src={`/art/home/${id}.webp`} alt="" /><span>{label}</span>
    </button>
  );
}

/* Proper snowfall: depth-sorted flakes, sway + gusts, drift fade. */
function SnowCanvas({ className, density, fixed = false }: { className: string; density: number; fixed?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    const sprite = (r: number, alpha: number) => {
      const c = document.createElement('canvas'); const s = Math.ceil(r * 4); c.width = c.height = s;
      const g = c.getContext('2d')!;
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, `rgba(255,255,255,${alpha})`);
      gr.addColorStop(0.45, `rgba(255,253,246,${alpha * 0.75})`);
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
      return c;
    };
    const sprites = [sprite(1.6, 0.55), sprite(2.6, 0.75), sprite(4, 0.92), sprite(6, 0.85)];
    type Flake = { x: number; y: number; depth: number; r: number; vy: number; phase: number; sway: number; spin: number; rot: number; img: HTMLCanvasElement; o: number };
    let W = 0, H = 0, flakes: Flake[] = [], raf = 0, running = true, last = performance.now();
    const spawn = (anywhere: boolean): Flake => {
      const depth = Math.pow(Math.random(), 1.6);
      return {
        x: Math.random() * (W + 80) - 40, y: anywhere ? Math.random() * H : -14 - Math.random() * 30,
        depth, r: 1.1 + depth * 4.2, vy: 16 + depth * 46 + Math.random() * 14,
        phase: Math.random() * 6.28, sway: 0.35 + Math.random() * 0.9,
        spin: (Math.random() - 0.5) * 0.8, rot: Math.random() * 6.28,
        img: sprites[Math.min(3, Math.floor(depth * 4))], o: 0.35 + depth * 0.6,
      };
    };
    const resize = () => {
      const r = canvas.getBoundingClientRect(); W = r.width; H = r.height;
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      const n = Math.round(Math.min(320, Math.max(50, (W * H) / density)));
      flakes = Array.from({ length: n }, () => spawn(true));
    };
    const draw = (dt: number, wind: number) => {
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.y += f.vy * dt; f.phase += dt * f.sway; f.rot += f.spin * dt;
        f.x += (Math.sin(f.phase) * 9 * (0.4 + f.depth) + wind * (6 + f.depth * 26)) * dt;
        if (f.y > H - 6) Object.assign(f, spawn(false));
        if (f.x > W + 30) f.x = -30; if (f.x < -30) f.x = W + 30;
        const settle = Math.min(1, Math.max(0, (H - f.y) / 90));
        const size = f.r * 4 * (1 + Math.sin(f.rot) * 0.08);
        ctx.globalAlpha = f.o * (0.25 + 0.75 * settle);
        ctx.drawImage(f.img, f.x - size / 2, f.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    };
    resize();
    window.addEventListener('resize', resize);
    if (reduced) { draw(0, 0); return () => window.removeEventListener('resize', resize); }
    const onVis = () => { running = !document.hidden; last = performance.now(); };
    document.addEventListener('visibilitychange', onVis);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!running) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const wind = Math.sin(now / 4200) * 0.55 + Math.sin(now / 1730) * 0.25;
      draw(dt, wind);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [density]);
  return <canvas ref={ref} className={className} style={fixed ? { position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none' } : undefined} aria-hidden="true" />;
}
