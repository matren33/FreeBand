import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import type { EffectType } from '../model/schema';

/**
 * Une illustration par effet : l'objet ou le geste qui lui ressemble.
 * Dessins vectoriels de 96 × 56, trois encres sur un fond : aucune image à télécharger.
 */

const K = '#161513', P = '#f7f3ea';
const RED = '#e2725f', AMBER = '#e3b04b', GREEN = '#7dba84', BLUE = '#6fa6d6', VIOLET = '#a58bd8', TEAL = '#58b8ae', SAND = '#c2b8a8';

type Paint = { c?: string; o?: number };
const F = ({ d, c = K, o }: { d: string } & Paint) => <path d={d} fill={c} opacity={o} />;
const L = ({ d, c = K, w = 2.5, o, dash }: { d: string; w?: number; dash?: string } & Paint) => <path d={d} fill="none" stroke={c} stroke-width={w} stroke-linecap="round" stroke-linejoin="round" opacity={o} stroke-dasharray={dash} />;
const C = ({ x, y, r, c = K, o }: { x: number; y: number; r: number } & Paint) => <circle cx={x} cy={y} r={r} fill={c} opacity={o} />;
const R = ({ x, y, w, h, c = K, r = 1.5, o }: { x: number; y: number; w: number; h: number; r?: number } & Paint) => <rect x={x} y={y} width={w} height={h} rx={r} fill={c} opacity={o} />;
const O = ({ x, y, r, c = K, w = 2.5, o }: { x: number; y: number; r: number; w?: number } & Paint) => <circle cx={x} cy={y} r={r} fill="none" stroke={c} stroke-width={w} opacity={o} />;
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

/** Courbe échantillonnée : `f` reçoit 0 à 1 et rend l'écart à `mid`, vers le haut. */
const curve = (f: (t: number) => number, x0 = 8, x1 = 88, mid = 28): string => range(81).map((i) => `${i ? 'L' : 'M'}${(x0 + ((x1 - x0) * i) / 80).toFixed(1)} ${(mid - f(i / 80)).toFixed(1)}`).join('');
/** Forme d'onde pleine, symétrique, faite de barres. */
const bars = (n: number, x0: number, step: number, h: (i: number) => number, c = K, w = 2.6, mid = 28) => range(n).map((i) => <R key={i} x={x0 + i * step} y={mid - h(i)} w={w} h={2 * h(i)} r={w / 2} c={c} />);
const knob = (x: number, y: number, r: number, angle: number, face = P, mark = K) => <g key={`${x}-${y}`}><C x={x} y={y} r={r} c={face} /><path d={`M${x} ${y - r * 0.35}V${y - r * 0.85}`} stroke={mark} stroke-width={r / 4.5} stroke-linecap="round" transform={`rotate(${angle} ${x} ${y})`} /></g>;
const star = (x: number, y: number, r: number): string => `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}z`;
const note = (x: number, y: number, c: string, s = 1) => <g transform={`translate(${x} ${y}) scale(${s})`}><ellipse cx="0" cy="0" rx="5" ry="3.8" fill={c} transform="rotate(-20)" /><path d="M4.3-1.5V-19q2 5 7 6" fill="none" stroke={c} stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></g>;
const person = (x: number, c: string, s = 1) => <g transform={`translate(${x} 56) scale(${s})`}><circle cx="0" cy="-29" r="8.5" fill={c} /><path d="M-16 1c0-13 7-18 16-18s16 5 16 18z" fill={c} /></g>;
const speaker = (x: number, c = K) => <g><R x={x} y={9} w={20} h={38} r={2.5} c={c} /><C x={x + 10} y={18} r={3.5} c={P} /><C x={x + 10} y={34} r={7.5} c={P} /><C x={x + 10} y={34} r={2.8} c={c} /></g>;

const ART: Record<EffectType, readonly [ground: string, drawing: ComponentChildren]> = {
  /* Voix et hauteur */
  autoTune: [RED, <><L d="M43 46H54V36H65V26H76V16H90" c={P} w={3.5} /><L d={curve((t) => 32 * t + 5 * Math.sin(t * 19), 43, 88, 47)} w={2} />
    <g transform="rotate(-18 22 28)"><R x={18.5} y={24} w={7} h={26} r={3} /><R x={14} y={6} w={16} h={21} r={8} c={P} /><R x={13} y={21} w={18} h={4} r={2} /><L d="M18 11h8M17 15.5h10" w={1.4} /></g></>],
  pitch: [RED, <>{note(14, 45, K, 1.1)}{note(35, 37, P, 1.1)}{note(56, 29, K, 1.1)}<L d="M84 46V14M79 19l5-5 5 5" c={P} w={3} /></>],
  doubler: [RED, <>{person(27, K, 0.84)}{person(69, K, 0.84)}{person(48, RED, 1.18)}{person(48, P, 1)}</>],
  octaver: [RED, <>{range(8).map((i) => <R key={i} x={9 + i * 9.9} y={20} w={8.9} h={34} r={1.5} c={i === 0 || i === 7 ? AMBER : P} />)}{[1, 2, 4, 5, 6].map((i) => <R key={i} x={6 + i * 9.9} y={20} w={5.8} h={19} r={1} />)}<L d="M13.5 14C24 2 72 2 82.5 14M77 12.5l5.5 1.5 1-5.5" /></>],
  deesser: [RED, <>{[[24, 1, P], [51, 0.66, K], [69, 0.44, K], [81, 0.28, K]].map(([x, s, c]) => <g key={x} transform={`translate(${x} 28) scale(${s})`}><path d="M10-12C7-18-10-19-10-9.5-10 1 10-2 10 9 10 19-8 19-11 11" fill="none" stroke={c as string} stroke-width="7" stroke-linecap="round" /></g>)}</>],

  /* Timbre */
  eq: [AMBER, <><L d="M8 42H88M8 28H88M8 14H88M28 8V48M48 8V48M68 8V48" w={1} o={0.25} /><F d={`${curve((t) => 15 * Math.exp(-(((t - 0.3) / 0.11) ** 2)) - 11 * Math.exp(-(((t - 0.64) / 0.1) ** 2)) + 9 / (1 + Math.exp(-(t - 0.85) * 30)))}V48H8z`} o={0.22} /><L d={curve((t) => 15 * Math.exp(-(((t - 0.3) / 0.11) ** 2)) - 11 * Math.exp(-(((t - 0.64) / 0.1) ** 2)) + 9 / (1 + Math.exp(-(t - 0.85) * 30)))} w={3} /><C x={32} y={13} r={4.5} c={P} /><C x={59} y={39} r={4.5} c={P} /><C x={82} y={20} r={4.5} c={P} /></>],
  eq3: [AMBER, <><R x={6} y={10} w={84} h={36} r={4} />{knob(22, 27, 10, -80)}{knob(48, 27, 10, 0)}{knob(74, 27, 10, 70)}{[22, 48, 74].map((x) => <R key={x} x={x - 4} y={40.5} w={8} h={1.8} c={AMBER} r={0.9} />)}</>],
  graphicEq: [AMBER, <>{[22, 14, 19, 30, 36, 26, 17].map((y, i) => <g key={i}><R x={11.5 + i * 12} y={7} w={2.5} h={42} o={0.35} /><R x={11.5 + i * 12} y={y} w={2.5} h={49 - y} /><R x={7.7 + i * 12} y={y - 3} w={10} h={6.5} r={1.5} c={P} /></g>)}</>],
  filter: [AMBER, <>{[[34, 9, P], [44, 5, K], [54, 9, P], [63, 5, K], [40, 13, K], [49, 13, P], [58, 13, K]].map(([x, y, c], i) => <C key={i} x={x as number} y={y as number} r={2.8} c={c as string} />)}<F d="M23 18H73L54 37V45L42 49V37z" /><F d="M30 21H66L62.5 24.5H33.5z" c={AMBER} o={0.45} /><C x={48} y={53} r={2.4} c={P} /></>],
  autoFilter: [AMBER, <><F d="M14 47H82V42Q82 38 77 38H19Q14 38 14 42z" /><F d="M17 33L77 14Q82 13 83 18L84 22 22 40Q15 40 17 33z" c={P} /><L d="M30 32.5l3 4.5M39 29.5l3 4.5M48 26.6l3 4.5M57 23.7l3 4.5M66 20.8l3 4.5" w={2} /><L d="M21 25Q16 16 24 9M12 27Q5 14 15 4" w={2.5} o={0.7} /></>],
  exciter: [AMBER, <><F d="M31 16H65L77 28 48 52 19 28z" c={P} /><F d="M31 16L38 28H19zM65 16L58 28H77zM38 28H58L48 52z" o={0.17} /><L d="M31 16H65L77 28 48 52 19 28zM19 28H77M31 16l7 12 10 24 10-24 7-12M38 28l10-12 10 12" w={1.8} /><F d={star(82, 12, 8)} /><F d={star(14, 14, 6)} /><F d={star(86, 42, 5)} /></>],

  /* Dynamique */
  compressor: [GREEN, <><R x={12} y={6} w={72} h={7} /><R x={12} y={43} w={72} h={7} /><R x={44} y={0} w={8} h={7} r={0} /><R x={44} y={49} w={8} h={7} r={0} />{bars(12, 15.5, 5.6, (i) => 6 + 6 * Math.abs(Math.sin(i * 1.9)), P, 3.2)}<L d="M5 20v5M2.5 23L5 25.5 7.5 23M5 36v-5M2.5 33L5 30.5 7.5 33M91 20v5M88.5 23l2.5 2.5 2.5-2.5M91 36v-5M88.5 33l2.5-2.5 2.5 2.5" w={1.8} /></>],
  opto: [GREEN, <><C x={48} y={22} r={21} c={P} o={0.3} /><F d="M48 6C38 6 32 13 32 21.5 32 29 38 31.5 40 38H56C58 31.5 64 29 64 21.5 64 13 58 6 48 6z" c={P} /><L d="M43 37L41 23l3.5 3 3.5-3 3.5 3 3.5-3-2 14" w={1.8} /><R x={40} y={39} w={16} h={3.5} /><R x={41} y={43.5} w={14} h={3.5} /><R x={44} y={48} w={8} h={3} /><L d="M20 22h-7M83 22h-7M26 8l-4.5-3.5M70 8l4.5-3.5" /></>],
  multiband: [GREEN, <>{[[9, 17, 15], [38, 26, 9], [67, 34, 5]].map(([x, top, n], k) => <g key={k}><R x={x!} y={top! - 6} w={20} h={4} /><R x={x! + 8.5} y={5} w={3} h={top! - 8} r={0} /><R x={x!} y={top!} w={20} h={48 - top!} c={k === 1 ? K : P} />{range(3).map((i) => <L key={i} d={`M${x! + 4} ${top! + 5 + i * 5}h${n! > 5 || i < 2 ? 12 : 0}`} c={k === 1 ? GREEN : K} w={1.8} />)}</g>)}<R x={5} y={49.5} w={86} h={3} /></>],
  maximizer: [GREEN, <><L d="M6 6.5H90" c={P} w={3} /><F d="M24 24L58 11V47L24 35z" /><R x={12} y={23} w={13} h={13} r={3} c={P} /><F d="M27 37l9 3.3V49q0 2-2 2h-3q-2 0-2.4-2z" /><path d="M58 11c5 0 7 9 7 18s-2 18-7 18-7-9-7-18 2-18 7-18z" fill={P} /><L d="M71 20l8-5M73 29h10M71 38l8 5" w={3} /></>],
  gate: [GREEN, <><F d="M16 52V24C16 8 32 4 48 4S80 8 80 24V52H70V26C70 16 60 13 48 13S26 16 26 26V52z" /><F d="M26 52V26C26 16 36 13 48 13S70 16 70 26V52z" c={P} o={0.35} /><L d="M33 14v26M40.5 11v29M48 11v29M55.5 11v29M63 14v26M27 24H69M27 34H69" c={P} w={2.4} /><F d="M31 40h4l-2 5zM38.5 40h4l-2 5zM46 40h4l-2 5zM53.5 40h4l-2 5zM61 40h4l-2 5z" c={P} /><R x={8} y={51} w={80} h={3} /></>],
  transient: [GREEN, <><path d="M16 30v13c0 5 14 9 30 9s30-4 30-9V30z" fill={K} /><ellipse cx="46" cy="30" rx="30" ry="8.5" fill={P} /><L d="M22 39v9M34 42v9M46 43v9M58 42v9M70 39v9" c={GREEN} w={1.8} /><L d="M47 28L82 9" w={3.5} /><C x={46} y={28.5} r={3.6} /><L d="M38 19l-5-9M46 17V6M29 23L19 16" c={P} w={2.6} /></>],

  /* Saturation */
  saturation: [RED, <><C x={48} y={24} r={22} c={AMBER} o={0.45} /><path d="M35 42V17C35 8 41 4 48 4S61 8 61 17V42z" fill={P} opacity="0.85" /><R x={42} y={16} w={12} h={18} r={1.5} /><L d="M45 38V34M51 38V34M42 21H37.5M42 29H37.5M54 21h4.5M54 29h4.5" w={1.7} /><L d="M45.5 30l2.5-10 2.5 10" c={AMBER} w={2} /><R x={33} y={41} w={30} h={7} r={2} /><L d="M38 48v5M44.5 48v5M51.5 48v5M58 48v5" w={2} /></>],
  distortion: [RED, <><R x={26} y={3} w={44} h={50} r={5} />{knob(36, 13, 5.5, -50)}{knob(60, 13, 5.5, 60)}<F d="M51 17L38 33h8l-3 11 15-17h-8.5z" c={AMBER} /><R x={8} y={16} w={18} h={5} r={1} c={P} /><R x={70} y={16} w={18} h={5} r={1} c={P} /><C x={48} y={8} r={1.6} c={RED} /><R x={34} y={46} w={28} h={3} c={P} /></>],
  amp: [RED, <><path d="M38 7C38 1 58 1 58 7" fill="none" stroke={K} stroke-width="3" /><R x={13} y={7} w={70} h={45} r={4} /><R x={18} y={21} w={60} h={26} r={2} c={SAND} />{range(9).map((i) => <L key={i} d={`M${21 + i * 6.7} 22.5V45.5`} w={0.9} o={0.35} />)}<O x={34} y={34} r={9.5} w={1.8} o={0.6} /><O x={62} y={34} r={9.5} w={1.8} o={0.6} />{range(5).map((i) => knob(26 + i * 9, 14, 3.2, i * 35 - 70))}<C x={74} y={14} r={2} c={RED} /></>],
  bitcrusher: [RED, <>{['00100000100', '00010001000', '00111111100', '01101110110', '11111111111', '10111111101', '10100000101', '00011011000'].map((line, y) => [...line].map((v, x) => (v === '1' ? <rect key={`${x}-${y}`} x={20.5 + x * 5} y={8 + y * 5} width="5.15" height="5.15" fill={y > 5 ? P : K} /> : null)))}</>],
  ringMod: [RED, <><R x={27} y={13} w={42} h={35} r={6} /><L d="M48 13V6" w={2.5} /><C x={48} y={5} r={3.5} c={P} /><C x={38.5} y={27} r={5.5} c={P} /><C x={57.5} y={27} r={5.5} c={P} /><C x={38.5} y={27} r={2} c={RED} /><C x={57.5} y={27} r={2} c={RED} /><R x={36} y={38} w={24} h={5} c={P} /><L d="M42 38v5M48 38v5M54 38v5" w={1.5} /><R x={21} y={24} w={5} h={12} /><R x={70} y={24} w={5} h={12} /><L d="M13 21q-5 9 0 18M83 21q5 9 0 18" c={P} w={2.5} /></>],

  /* Modulation */
  chorus: [BLUE, <>{[[-9, P, 0], [0, K, 0.9], [9, P, 1.8]].map(([dy, c, ph], i) => <L key={i} d={curve((t) => 8 * Math.sin(t * 12.5 + (ph as number)), 6, 90, 28 + (dy as number))} c={c as string} w={4} />)}</>],
  flanger: [BLUE, <><L d="M4 50C26 50 40 44 54 32" c={P} w={3} dash="1 6" /><L d="M4 42C22 42 34 37 46 28" c={P} w={3} dash="1 6" /><g transform="translate(64 22) rotate(-32)"><path d="M-22-3.5H12C20-3.5 24-1 24 0.5S20 4.5 12 4.5H-20z" fill={K} /><path d="M2 2L-10 20H-4L13 3zM4-2L-5-14H0L13-2zM-17-3L-24-13H-19L-9-3z" fill={K} /><path d="M14-1h5" stroke={P} stroke-width="2" stroke-linecap="round" /></g></>],
  phaser: [BLUE, <><C x={48} y={28} r={13} c={P} /><C x={20} y={28} r={9} /><path d="M20 19a9 9 0 0 1 0 18a5 9 0 0 0 0-18" fill={P} /><C x={76} y={28} r={9} /><path d="M76 19a9 9 0 0 0 0 18a5 9 0 0 1 0-18" fill={P} /><C x={44} y={24} r={2.5} o={0.14} /><C x={52} y={32} r={3.5} o={0.14} /><C x={51} y={21} r={1.5} o={0.14} /><L d="M6 47Q48 58 90 47" o={0.6} w={1.8} /></>],
  tremolo: [BLUE, <>{bars(21, 7, 4, (i) => 3 + 18 * Math.abs(Math.sin((i + 0.5) * 0.449)), K, 2.5)}<L d={curve((t) => 6 + 18 * Math.abs(Math.sin((t * 20.5 + 0.25) * 0.449)), 8, 88)} c={P} w={2.2} /></>],
  vibrato: [BLUE, <><L d="M39 5V22Q39 31 48 31T57 22V5M48 31V51" w={5.5} /><L d="M30 8q-5 7 0 14M66 8q5 7 0 14" c={P} w={3} /><L d="M22 5q-8 10 0 20M74 5q8 10 0 20" c={P} w={3} o={0.7} /><L d="M13 2q-10 13 0 26M83 2q10 13 0 26" c={P} w={3} o={0.4} /></>],
  rotary: [BLUE, <><R x={27} y={4} w={42} h={49} r={3} /><R x={31} y={8} w={34} h={18} c={SAND} /><R x={31} y={30} w={34} h={19} c={SAND} /><F d="M48 14.5L35 11V23L48 19.5 61 23V11z" /><C x={48} y={17} r={2.6} c={P} /><O x={48} y={39.5} r={7} w={2} /><C x={48} y={39.5} r={2.5} /><L d="M18 12C10 20 10 34 18 42M18 42l-1-6M18 42l-6-1M78 44C86 36 86 22 78 14M78 14l1 6M78 14l6 1" c={P} w={2.5} /></>],

  /* Espace */
  reverb: [VIOLET, <>{[0, 1, 2, 3].map((i) => <path key={i} d={`M${6 + i * 10} 56V${30 + i * 5}C${6 + i * 10} ${4 + i * 9} ${90 - i * 10} ${4 + i * 9} ${90 - i * 10} ${30 + i * 5}V56z`} fill={i % 2 ? VIOLET : K} opacity={i % 2 ? 1 : 0.9} />)}<path d="M38 56V46C38 35 58 35 58 46V56z" fill={P} /><C x={48} y={46} r={2.6} /><path d="M44 56c0-5 1.5-7 4-7s4 2 4 7z" fill={K} /></>],
  space: [VIOLET, <><F d="M22 54V24L30 6 38 24V54zM58 54V24L66 6 74 24V54z" /><F d="M34 54V28L48 15 62 28V54z" /><C x={48} y={31} r={6.5} c={P} /><L d="M48 25v12M42 31h12M43.8 26.8l8.4 8.4M52.2 26.8l-8.4 8.4" w={1.2} /><F d="M43 54V46q0-5 5-5t5 5V54z" c={P} /><R x={28.5} y={28} w={3} h={9} c={P} r={1.5} /><R x={64.5} y={28} w={3} h={9} c={P} r={1.5} /><L d="M10 54H86" w={3} /></>],
  shimmer: [VIOLET, <><F d="M0 56L24 32 38 45 56 26 96 56z" /><F d="M56 26l10 7.5-6 1-4 4-4-4.5-4 0z" c={P} /><F d={star(14, 14, 7)} c={P} /><F d={star(36, 20, 5)} c={P} /><F d={star(52, 9, 6)} c={P} /><F d={star(76, 15, 10)} c={P} />{[[26, 7], [64, 24], [90, 31], [44, 28], [90, 6], [6, 28]].map(([x, y], i) => <C key={i} x={x!} y={y!} r={1.2} c={P} />)}</>],
  delay: [VIOLET, <>{range(5).map((i) => <g key={i} opacity={1 - i * 0.19}>{note(16 + i * 16.5, 42 - i * 1.5, i ? K : P, 1.45 - i * 0.2)}</g>)}</>],
  pingPong: [VIOLET, <><F d="M4 46H92V50H4z" /><R x={46.8} y={35} w={2.4} h={12} c={P} /><L d="M20 24Q32 12 40 43Q58 0 74 24" c={P} w={2} dash="0.5 4.5" /><g transform="rotate(-24 14 24)"><ellipse cx="13" cy="21" rx="8.5" ry="10.5" fill={K} /><R x={11} y={30} w={4} h={11} c={P} /></g><g transform="rotate(24 82 24)"><ellipse cx="83" cy="21" rx="8.5" ry="10.5" fill={K} /><R x={81} y={30} w={4} h={11} c={P} /></g><C x={57} y={16} r={3.8} c={P} /></>],
  tapeEcho: [VIOLET, <><L d="M12 32L38 48H58L84 32" w={2} />{[25, 71].map((x) => <g key={x}><C x={x} y={23} r={18} />{[0, 120, 240].map((a) => <path key={a} d={`M${x - 3.5} ${10.5}h7l1.5 6q-5-2-10 0z`} fill={P} transform={`rotate(${a} ${x} 23)`} />)}<C x={x} y={23} r={3.5} c={P} /></g>)}<R x={39} y={42} w={18} h={11} r={2} c={P} /><R x={46.5} y={42} w={3} h={6} r={0} /></>],

  /* Stéréo et outils */
  stereo: [TEAL, <>{speaker(17)}{speaker(59)}<L d="M12 20q-6 8 0 16M84 20q6 8 0 16" c={P} w={3} /><L d="M45 28H41M51 28h4M43 25.5L40.5 28l2.5 2.5M53 25.5l2.5 2.5-2.5 2.5" c={P} w={2} /></>],
  autoPan: [TEAL, <><path d="M22 34V28C22 11 34 5 48 5S74 11 74 28V34" fill="none" stroke={K} stroke-width="5" /><R x={14} y={29} w={13} h={21} r={5} /><R x={69} y={29} w={13} h={21} r={5} /><L d="M33 38Q48 48 63 38M37.5 36.5L33 38l1 4.5M58.5 36.5L63 38l-1 4.5" c={P} w={2.2} /><C x={48} y={29} r={5.5} c={P} /></>],
  utility: [TEAL, <><g transform="rotate(45 48 28)"><R x={44.5} y={-3} w={7} h={27} r={0} c={P} /><F d="M44.5-3h7l-1.5-5h-4z" c={P} /><R x={41.5} y={24} w={13} h={34} r={5} /><L d="M46 30v22M50 30v22" c={TEAL} w={1.5} /></g><g transform="rotate(-45 48 28)"><R x={44.3} y={4} w={7.4} h={46} r={3} /><path d="M40-8V-1L44 2H52L56-1V-8Q62-5 62 2 62 11 48 12 34 11 34 2 34-5 40-8z" fill={K} /><C x={48} y={46} r={1.9} c={TEAL} /></g></>],
};

export const EffectArt = memo(({ type }: { type: EffectType }) => {
  const [ground, drawing] = ART[type];
  return <svg class="art" viewBox="0 0 96 56" style={{ background: ground }} aria-hidden="true">{drawing}</svg>;
});
