import { useRef } from 'react';
import type { PostmanState, Stamp } from './api';

export type NiniPose = 'hello' | 'sleep' | 'wake' | 'walk' | 'deliver' | 'proud' | 'goodbye' | 'auto';

/**
 * Nini — very cute, very expressive, gloriously ugly sweater.
 * Huge eyes that follow you, blush, tiny body lost in clashing knit,
 * Santa legs, scarf, mail satchel. Poses tell the story:
 * hello (waves), sleep, wake (big stretch), walk, deliver, proud, goodbye.
 */
export default function Nini({
  state,
  stamps,
  wild,
  className = '',
  walking = false,
  pose = 'auto',
}: {
  state: PostmanState;
  stamps: Stamp[];
  wild: boolean;
  className?: string;
  walking?: boolean;
  pose?: NiniPose;
}) {

  const asleep = pose === 'sleep' || (pose === 'auto' && state === 'asleep');
  const refused = state === 'refused' && pose === 'auto';
  const isWild = pose === 'auto' && (state === 'wild' || wild);
  const sleepy = state === 'sleepy' && pose === 'auto';
  const waving = pose === 'hello' || pose === 'goodbye';
  const stretching = pose === 'wake';
  const delivering = pose === 'deliver';
  const proud = pose === 'proud';
  const happy = waving || delivering || proud || stretching;
  const uid = useRef(Math.random().toString(36).slice(2, 8)).current;

  return (
    <svg viewBox="0 0 340 420" className={`nini${isWild ? ' wild' : ''}${asleep ? ' asleep' : ''} ${className}`} role="img" aria-label="Nini, your tiny personal agent in a gloriously ugly sweater">
      <defs>
        <radialGradient id={`skin-${uid}`} cx="42%" cy="32%" r="78%">
          <stop offset="0%" stopColor="#fff0dc" />
          <stop offset="70%" stopColor="#f8d3a6" />
          <stop offset="100%" stopColor="#eab27f" />
        </radialGradient>
        <linearGradient id={`shade-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#241145" stopOpacity="0.26" />
          <stop offset="30%" stopColor="#fff" stopOpacity="0.12" />
          <stop offset="58%" stopColor="#fff" stopOpacity="0" />
          <stop offset="100%" stopColor="#241145" stopOpacity="0.32" />
        </linearGradient>
        <pattern id={`knit-${uid}`} width="18" height="14" patternUnits="userSpaceOnUse">
          <path d="M2 3 L9 11 L16 3" fill="none" stroke="#241145" strokeOpacity="0.16" strokeWidth="2.2" strokeLinecap="round"/>
          <path d="M2 5 L9 13 L16 5" fill="none" stroke="#FFF8EC" strokeOpacity="0.13" strokeWidth="1.4" strokeLinecap="round"/>
        </pattern>
        <clipPath id={`clip-${uid}`}>
          <path d="M170 128 C100 128 64 182 56 254 C50 310 62 356 84 368 L256 368 C278 356 290 310 284 254 C276 182 240 128 170 128 Z" />
        </clipPath>
      </defs>

      <ellipse cx="170" cy="402" rx="98" ry="13" fill="#241145" opacity="0.18" />

      <g className="nini-breathe">
        {/* Santa legs */}
        <g className={`nini-leg leg-l${walking || pose === 'walk' ? ' walking' : ''}`}>
          <path d="M126 362 L118 392" stroke="#c62f3b" strokeWidth="19" strokeLinecap="round" />
          <path d="M108 384 L128 384" stroke="#fff8ec" strokeWidth="9" strokeLinecap="round" />
          <ellipse cx="114" cy="399" rx="17" ry="8" fill="#241145" />
        </g>
        <g className={`nini-leg leg-r${walking || pose === 'walk' ? ' walking' : ''}`}>
          <path d="M214 362 L224 392" stroke="#c62f3b" strokeWidth="19" strokeLinecap="round" />
          <path d="M212 384 L232 384" stroke="#fff8ec" strokeWidth="9" strokeLinecap="round" />
          <ellipse cx="230" cy="399" rx="17" ry="8" fill="#241145" />
        </g>

        {/* the gloriously ugly sweater */}
        <g clipPath={`url(#clip-${uid})`}>
          <rect x="44" y="118" width="252" height="262" fill="#c62f3b" />
          <rect x="44" y="162" width="252" height="36" fill="#1e7a4f" />
          <path d="M44 216 L76 192 L108 216 L140 192 L172 216 L204 192 L236 216 L268 192 L296 216 L296 240 L44 240 Z" fill="#f2c230" />
          <rect x="44" y="240" width="252" height="42" fill="#5b2a86" />
          <rect x="44" y="282" width="252" height="32" fill="#0e7c86" />
          <path d="M44 334 Q76 312 108 334 T172 334 T236 334 T296 334 L296 382 L44 382 Z" fill="#e56399" />
          {[92, 170, 248].map((x) => (
            <g key={x} transform={`translate(${x} 256)`}>
              <path d="M0 -17 L14 9 L-14 9 Z" fill="#123f2a" />
              <path d="M0 -26 L11 -4 L-11 -4 Z" fill="#1e7a4f" />
              <rect x="-2.5" y="9" width="5" height="8" fill="#6b4423" />
              <circle cx="0" cy="-28" r="3.4" fill="#ffd94d" />
            </g>
          ))}
          {/* reindeer face, gloriously off-centre */}
          <g transform="translate(206 196)">
            <ellipse cx="0" cy="2" rx="13" ry="15" fill="#b07a45" />
            <path d="M-8 -10 q-9 -13 -3 -20 M8 -10 q9 -13 3 -20" fill="none" stroke="#6b4423" strokeWidth="3.4" strokeLinecap="round" />
            <circle cx="-5" cy="-1" r="2.2" fill="#241145" /><circle cx="5" cy="-1" r="2.2" fill="#241145" />
            <circle cx="0" cy="8" r="4.6" fill="#f44b4b" />
          </g>
          <path d="M52 172 Q116 204 170 176 Q228 148 288 180" fill="none" stroke="#ffd94d" strokeWidth="5" strokeDasharray="1 7" strokeLinecap="round" className="tinsel" />
          <path d="M52 296 Q122 322 178 298 Q238 274 288 304" fill="none" stroke="#c0c8ff" strokeWidth="4.6" strokeDasharray="1 7" strokeLinecap="round" className="tinsel tinsel-2" />
          {([
            [82, 212, '#ff5d5d'], [128, 228, '#ffe14d'], [248, 226, '#5dff8f'], [282, 208, '#5dc8ff'],
            [100, 264, '#ffe14d'], [146, 350, '#5dc8ff'], [232, 350, '#ffe14d'], [70, 320, '#ff8ff2'],
          ] as [number, number, string][]).map(([x, y, c], i) => (
            <g key={i} className={`bulb bulb-${i % 3}`}>
              <circle cx={x} cy={y} r="12" fill={c} opacity="0.28" />
              <circle cx={x} cy={y} r="7.6" fill={c} stroke="#241145" strokeWidth="1.8" />
              <circle cx={x - 2.4} cy={y - 2.6} r="2.2" fill="#fff8ec" />
            </g>
          ))}
          <rect x="44" y="118" width="252" height="262" fill={`url(#knit-${uid})`} />
          {/* cocoa stain, one burnt-out bulb, initial patch, loose yarn */}
          <ellipse cx="104" cy="326" rx="24" ry="14" fill="#5b2d16" opacity="0.52" transform="rotate(-18 104 326)"/>
          <ellipse cx="122" cy="338" rx="10" ry="6" fill="#5b2d16" opacity="0.42" transform="rotate(12 122 338)"/>
          <circle cx="248" cy="226" r="8" fill="#6f6a7a" stroke="#241145" strokeWidth="2"/>
          <path d="M243 221 l10 10 M253 221 l-10 10" stroke="#3d3850" strokeWidth="2" />
          <g transform="translate(238 300) rotate(13)"><rect x="-19" y="-16" width="38" height="32" rx="3" fill="#f2c230" stroke="#5b2a86" strokeWidth="2" strokeDasharray="5 3"/><path d="M0 -10 l3 6.4 7 .8 -5.2 4.8 1.4 6.9 L0 5.4 l-6.2 3.5 1.4 -6.9 L-10 -3.8 l7 -.8Z" fill="#c62f3b"/></g>
          <g transform="translate(150 206) rotate(-11)"><rect x="-27" y="-15" width="54" height="30" rx="4" fill="none" stroke="#fff8ec" strokeWidth="2.6" strokeDasharray="6 4"/><text x="0" y="6" textAnchor="middle" fontFamily="Fraunces, serif" fontStyle="italic" fontWeight="700" fontSize="17" fill="#fff8ec">00:00 ✓</text></g>
          {[168, 196, 224].map((y, i) => (<circle key={y} cx={170 + (i % 2 ? 5 : -4)} cy={y + 44} r={6 - i} fill={['#5dc8ff', '#ffe14d', '#e56399'][i]} stroke="#241145" strokeWidth="1.8" />))}
          <g transform="translate(86 286) rotate(-8)"><rect x="-17" y="-15" width="34" height="30" rx="3" fill="#FFF8EC" stroke="#c62f3b" strokeWidth="1.8" strokeDasharray="4 3"/><text x="0" y="7" textAnchor="middle" fontFamily="Caveat, cursive" fontWeight="700" fontSize="22" fill="#c62f3b">N</text></g>
          <path d="M282 342 q22 10 14 28 q-6 14 8 18" fill="none" stroke="#e56399" strokeWidth="3.4" strokeLinecap="round" className="loose-yarn"/>
          <rect x="44" y="118" width="252" height="262" fill={`url(#shade-${uid})`} />
          {/* sweater folds + volume */}
          <path d="M92 150 C84 220 88 300 100 362" fill="none" stroke="#241145" strokeOpacity="0.14" strokeWidth="7" strokeLinecap="round"/>
          <path d="M248 150 C256 220 252 300 240 362" fill="none" stroke="#241145" strokeOpacity="0.14" strokeWidth="7" strokeLinecap="round"/>
          <path d="M170 140 C166 220 168 300 172 360" fill="none" stroke="#FFF8EC" strokeOpacity="0.10" strokeWidth="10" strokeLinecap="round"/>
        </g>
        <path d="M170 128 C100 128 64 182 56 254 C50 310 62 356 84 368 L256 368 C278 356 290 310 284 254 C276 182 240 128 170 128 Z" fill="none" stroke="#241145" strokeWidth="3.4" opacity="0.5" />

        {/* arms by pose */}
        {waving ? (
          <>
            <path d="M72 212 C44 240 38 276 54 300" fill="none" stroke="#7a1f2b" strokeWidth="26" strokeLinecap="round" />
            <circle cx="56" cy="304" r="13" fill={`url(#skin-${uid})`} />
            <g className="arm-wave">
              <path d="M264 196 C300 168 312 128 300 92" fill="none" stroke="#14532d" strokeWidth="26" strokeLinecap="round" />
              <circle cx="298" cy="84" r="15" fill={`url(#skin-${uid})`} />
              <path d="M286 66 q-4 -12 2 -18 M300 62 q0 -14 7 -19 M313 68 q6 -11 13 -13" fill="none" stroke="#eab27f" strokeWidth="6" strokeLinecap="round" />
            </g>
            <path d="M322 44 q14 16 6 36 M334 30 q20 24 10 52" fill="none" stroke="#f44b4b" strokeWidth="4" strokeLinecap="round" className="wave-lines" />
          </>
        ) : stretching ? (
          <>
            <g className="arm-stretch-l">
              <path d="M76 200 C44 168 36 124 52 88" fill="none" stroke="#7a1f2b" strokeWidth="26" strokeLinecap="round" />
              <circle cx="54" cy="80" r="14" fill={`url(#skin-${uid})`} />
            </g>
            <g className="arm-stretch-r">
              <path d="M264 200 C296 168 304 124 288 88" fill="none" stroke="#14532d" strokeWidth="26" strokeLinecap="round" />
              <circle cx="286" cy="80" r="14" fill={`url(#skin-${uid})`} />
            </g>
          </>
        ) : delivering || proud ? (
          <>
            <path d="M72 212 C46 238 42 272 56 296" fill="none" stroke="#7a1f2b" strokeWidth="26" strokeLinecap="round" />
            <circle cx="58" cy="300" r="13" fill={`url(#skin-${uid})`} />
            <path d="M264 208 C298 216 316 240 314 268" fill="none" stroke="#14532d" strokeWidth="26" strokeLinecap="round" />
            <circle cx="313" cy="272" r="13" fill={`url(#skin-${uid})`} />
            <g transform="translate(268 224) rotate(9)" className="held-envelope">
              <rect x="0" y="0" width="72" height="50" rx="6" fill="#fff8ec" stroke="#241145" strokeWidth="3" />
              <path d="M3 4 L36 32 L69 4" fill="none" stroke="#f44b4b" strokeWidth="3.6" />
              <circle cx="60" cy="38" r="8" fill="#f2c230" stroke="#241145" strokeWidth="2" />
              <path d="M60 33 l1.6 3.4 3.7.5 -2.7 2.6.7 3.7 -3.3 -1.8 -3.3 1.8.7 -3.7 -2.7 -2.6 3.7 -.5Z" fill="#fff8ec" />
            </g>
          </>
        ) : (
          <>
            <path d="M72 212 C42 242 38 278 54 302" fill="none" stroke="#7a1f2b" strokeWidth="26" strokeLinecap="round" />
            <path d="M268 212 C298 238 304 270 292 296" fill="none" stroke="#14532d" strokeWidth="26" strokeLinecap="round" className={isWild ? 'arm-wild' : ''} />
            <circle cx="56" cy="306" r="13" fill={`url(#skin-${uid})`} />
            <circle cx="290" cy="300" r="13" fill={`url(#skin-${uid})`} />
          </>
        )}

        {/* satchel */}
        <g transform="translate(20 284) rotate(-11)">
          <path d="M8 0 L58 -44" stroke="#6b4423" strokeWidth="7" strokeLinecap="round" />
          <rect x="0" y="0" width="62" height="44" rx="7" fill="#a86a42" stroke="#241145" strokeWidth="2.6" />
          <path d="M0 6 Q31 30 62 6 L62 0 L0 0Z" fill="#8a4a2b" />
          <rect x="5" y="5" width="52" height="34" rx="5" fill="none" stroke="#FFF8EC" strokeWidth="1.7" strokeDasharray="4 3" opacity="0.75"/>
          <circle cx="31" cy="24" r="6" fill="#f2c230" stroke="#241145" strokeWidth="2" />
          <rect x="12" y="-14" width="34" height="22" rx="3" fill="#fff8ec" stroke="#241145" strokeWidth="2.2" transform="rotate(-8 29 -3)" />
        </g>

        {/* scarf */}
        <g className="nini-scarf">
          <path d="M208 138 C240 162 246 212 230 258 L198 248 C210 210 204 170 188 148 Z" fill="#f2a93b" />
          <path d="M202 190 L234 198 M200 222 L230 230" stroke="#c62f3b" strokeWidth="8" />
          <path d="M200 250 L198 268 M214 254 L214 272 M228 256 L230 274" stroke="#f2a93b" strokeWidth="4.5" strokeLinecap="round" />
        </g>
        <path d="M110 126 Q170 154 230 126 L223 154 Q170 178 117 154 Z" fill="#e08a1e" />

        {/* head — big and cute */}
        <circle cx="170" cy="82" r="56" fill={`url(#skin-${uid})`} />
        <circle cx="113" cy="88" r="11" fill={`url(#skin-${uid})`} />
        <circle cx="227" cy="88" r="11" fill={`url(#skin-${uid})`} />
        <circle cx="113" cy="88" r="5" fill="#f0a184" opacity="0.8" />
        <circle cx="227" cy="88" r="5" fill="#f0a184" opacity="0.8" />
        {/* hair tufts + bun */}
        <circle cx="222" cy="34" r="17" fill="#3a2417" />
        <circle cx="222" cy="34" r="17" fill="none" stroke="#241145" strokeWidth="2.4" opacity="0.35" />
        <path d="M116 74 Q122 30 170 28 Q218 30 224 74 Q206 52 188 60 Q196 44 178 40 Q150 34 132 52 Q120 62 116 74Z" fill="#3a2417" />
        <path d="M132 52 Q150 38 172 40 M150 58 Q170 44 194 52 M122 66 Q136 50 156 46" fill="none" stroke="#5a3a22" strokeWidth="2.6" strokeLinecap="round" opacity="0.8"/>
        <ellipse cx="170" cy="128" rx="34" ry="10" fill="#d99a68" opacity="0.35"/>
        {/* postman cap */}
        <g transform={isWild ? 'rotate(-9 170 52)' : undefined}><path d="M122 52 Q170 14 218 52 L218 60 L122 60 Z" fill="#2b1a5e" />
        <rect x="112" y="56" width="116" height="12" rx="6" fill="#f44b4b" />
        <g transform="translate(155 26)">
          <rect x="0" y="0" width="30" height="20" rx="3" fill="#fff8ec" />
          <path d="M1 2 L15 14 L29 2" fill="none" stroke="#f44b4b" strokeWidth="2.6" />
        </g>
        <circle cx="226" cy="40" r="11" fill="#fff8ec" /></g>
        {/* blush */}
        <ellipse cx="132" cy="104" rx={isWild ? 17 : 13} ry={isWild ? 10 : 7.5} fill={isWild ? '#ef5f6b' : '#f28b82'} opacity="0.92" />
        <ellipse cx="208" cy="104" rx={isWild ? 17 : 13} ry={isWild ? 10 : 7.5} fill={isWild ? '#ef5f6b' : '#f28b82'} opacity="0.92" />
        <g fill="#d96a63" opacity="0.55"><circle cx="126" cy="101" r="1.5"/><circle cx="135" cy="107" r="1.3"/><circle cx="202" cy="107" r="1.3"/><circle cx="212" cy="100" r="1.5"/></g>
        {/* brows */}
        {(happy || isWild) && (
          <g stroke="#3a2417" strokeWidth="3.6" strokeLinecap="round" fill="none">
            <path d="M134 66 Q146 59 158 65" />
            <path d="M182 65 Q194 59 206 66" />
          </g>
        )}
        {/* eyes */}
        {asleep || refused || stretching ? (
          <g stroke="#2a1a12" strokeWidth="4" strokeLinecap="round" fill="none">
            <path d="M134 90 Q147 99 160 90" />
            <path d="M180 90 Q193 99 206 90" />
            <path d="M136 94 l-5 4 M204 94 l5 4" strokeWidth="3" />
          </g>
        ) : (
          <>
            <ellipse cx="147" cy="88" rx={isWild ? 15 : 13.5} ry={sleepy ? 7 : isWild ? 16 : 15} fill="#fffaf0" />
            <ellipse cx="193" cy="88" rx={isWild ? 12 : 13.5} ry={sleepy ? 7 : isWild ? 13 : 15} fill="#fffaf0" />
            <g>
              <circle cx="147" cy="90" r={isWild ? 6.5 : 6.2} fill="#1c1410" />
              <circle cx="193" cy="90" r={isWild ? 5 : 6.2} fill="#1c1410" />
              <circle cx="149.5" cy="86.5" r="2.4" fill="#fff" />
              <circle cx="195.5" cy="86.5" r="2.4" fill="#fff" />
              <circle cx="144" cy="93.5" r="1.3" fill="#fff" opacity="0.85" />
              <circle cx="190" cy="93.5" r="1.3" fill="#fff" opacity="0.85" />
            </g>
            <path d="M134 78 q13 -9 26 -1 M180 77 q13 -8 26 1" fill="none" stroke="#2a1a12" strokeWidth="3.2" strokeLinecap="round" />
            {sleepy && (
              <g stroke="#2a1a12" strokeWidth="3.2" strokeLinecap="round">
                <path d="M133 82 L161 82" /><path d="M179 82 L207 82" />
              </g>
            )}
          </>
        )}
        <path d="M170 94 Q174 101 169 104" fill="none" stroke="#d99a68" strokeWidth="2.6" strokeLinecap="round" />
        {/* mouth */}
        {isWild || stretching ? (
          <g>
            <ellipse cx="170" cy="117" rx="10" ry="12" fill="#7a2d20" />
            <ellipse cx="170" cy="123" rx="6" ry="4.5" fill="#e5637a" />
          </g>
        ) : refused ? (
          <path d="M158 119 Q170 112 182 119" fill="none" stroke="#8a4a34" strokeWidth="3.4" strokeLinecap="round" />
        ) : asleep ? (
          <ellipse cx="170" cy="115" rx="5.5" ry="6.5" fill="#a85a44" />
        ) : happy ? (
          <g>
            <path d="M154 110 Q170 128 186 110 Q170 118 154 110Z" fill="#7a2d20" />
            <path d="M161 119 Q170 124 179 119 Q170 121 161 119Z" fill="#e5637a" />
          </g>
        ) : (
          <path d="M156 112 Q170 123 184 112" fill="none" stroke="#8a4a34" strokeWidth="3.6" strokeLinecap="round" />
        )}
        {asleep && (
          <g fill="#8fa8ec" fontFamily="Caveat, cursive" fontWeight="700" className="zzz">
            <text x="232" y="56" fontSize="30">z</text>
            <text x="252" y="34" fontSize="40">z</text>
            <text x="276" y="8" fontSize="52">z</text>
          </g>
        )}
        {proud && (
          <g className="proud-sparkles" fill="#f2c230">
            <path d="M52 120 l3 9 9 3 -9 3 -3 9 -3 -9 -9 -3 9 -3Z" />
            <path d="M292 150 l2.4 7 7 2.4 -7 2.4 -2.4 7 -2.4 -7 -7 -2.4 7 -2.4Z" />
          </g>
        )}
      </g>
    </svg>
  );
}
