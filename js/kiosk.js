/* PlastiCraft kiosk - touchscreen prototype
   Team EcoNode, UTM. Plain JavaScript, no build step.

   How the demo works
   - The kiosk screen is a small state machine: go('<view>') draws one screen.
   - The side panel stands in for hardware we cannot click in a browser:
     the camera + load cell (bottle buttons) and the phone QR reader.
   - A machine ticker moves each accepted bottle through rinse, cut strip,
     heat-pull and spool, and runs the printer. Everything is demo speed.

   Rules we keep in the UI
   - 1 gram of PET = 1 point. 1,000 points unlocks one print.
   - No made-up results: bottle weights are typical demo values and the
     member account is clearly sample data. */
(() => {
'use strict';

/* ------------------------------------------------------------------ data */
const PRINT_COST = 1000;
const PRINT_SECONDS = 16;           // demo speed only
const IDLE_MS = 60000;
const IDLE_COUNT = 10;
const SAMPLE_USER = { id: 'A23EC0xxx', balance: 1240, bottles: 68 }; // sample data

const BOTTLES = {
  small: { name: 'clean 500 ml bottle', g: 18 },
  big:   { name: 'clean 1.5 L bottle',  g: 32 },
  cap:   { name: 'bottle with cap on',   g: 20, fail: 'cap' },
  label: { name: 'bottle with label on', g: 19, fail: 'label' },
  wet:   { name: 'bottle with drink left', g: 96, fail: 'wet' },
  cup:   { name: 'takeaway cup',          g: 12, fail: 'cup' }
};

const STAGES = [
  { k: 'rinse', name: 'Rinse',     t: 2.5 },
  { k: 'cut',   name: 'Cut strip', t: 3 },
  { k: 'pull',  name: 'Heat-pull', t: 4 },
  { k: 'spool', name: 'Spool',     t: 2.5 }
];

/* ----------------------------------------------------------------- state */
const fresh = () => ({
  view: 'attract',
  user: null,                         // null = guest
  session: { bottles: 0, grams: 0 },
  last: null,                         // last bottle dropped
  item: 'keychain',
  pickFrom: 'summary',
  claimCode: null
});
let S = fresh();
let M = { jobs: [], made: 0, print: null };   // the machine keeps running between visits
let idleOn = false;
let lastTouch = Date.now();
let overlayKind = null;
let timers = [];

/* --------------------------------------------------------------- helpers */
const $ = s => document.querySelector(s);
const view = $('#view'), foot = $('#sfoot'), overlay = $('#overlay');
const fmt = n => Math.round(n).toLocaleString('en-MY');
const later = (fn, ms) => { timers.push(setTimeout(fn, ms)); };
const every = (fn, ms) => { timers.push(setInterval(fn, ms)); };
const clearTimers = () => { timers.forEach(t => { clearTimeout(t); clearInterval(t); }); timers = []; };
const points = () => S.user ? S.user.balance : S.session.grams;
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;

function rng(seed) {                 // small seeded random, so torn edges stay the same
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function hash(str) { let h = 7; for (const c of str) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

function tear(el, seed) {
  const r = rng(seed), j = () => (r() * 5).toFixed(1), n = 16, p = [];
  for (let i = 0; i <= n; i++) p.push(`${(i / n * 100).toFixed(1)}% ${j()}px`);
  for (let i = 1; i <= n; i++) p.push(`calc(100% - ${j()}px) ${(i / n * 100).toFixed(1)}%`);
  for (let i = n - 1; i >= 0; i--) p.push(`${(i / n * 100).toFixed(1)}% calc(100% - ${j()}px)`);
  for (let i = n - 1; i >= 1; i--) p.push(`${j()}px ${(i / n * 100).toFixed(1)}%`);
  el.style.setProperty('--tear', `polygon(${p.join(',')})`);
}
const tearAll = (root, base) => root.querySelectorAll('.torn').forEach((el, i) => tear(el, base + i * 97));

function makeQR(el, text) {
  if (!el) return;
  el.innerHTML = '';
  if (window.QRCode) {
    try {
      new QRCode(el, { text, width: 256, height: 256, colorDark: '#2A2620', colorLight: '#FBF7EE', correctLevel: QRCode.CorrectLevel.M });
      return;
    } catch (e) { /* fall through to the drawn stand-in */ }
  }
  // Offline stand-in: looks like a QR, says so in its title.
  const r = rng(hash(text)); let cells = '';
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) {
    const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    const on = finder ? (x % 6 === 0 || y % 6 === 0 || (x % 7 > 1 && x % 7 < 5 && y % 7 > 1 && y % 7 < 5) || (x > 13 && (x === 20 || (x > 15 && x < 19 && y > 1 && y < 5))) || (y > 13 && (y === 20 || (y > 15 && y < 19 && x > 1 && x < 5)))) : r() > .52;
    if (on) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  }
  el.innerHTML = `<svg viewBox="-1 -1 23 23" fill="#2A2620"><title>QR stand-in (QR library did not load)</title>${cells}</svg>`;
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  $('#screen').appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const ease = k => 1 - Math.pow(1 - k, 3);

// Count numbers up: <b data-count="1258" data-from="1240" data-prefix="+">
function countUp(root) {
  root.querySelectorAll('[data-count]').forEach(el => {
    const to = +el.dataset.count, from = +(el.dataset.from || 0), pre = el.dataset.prefix || '';
    const ms = +(el.dataset.ms || 900), delay = +(el.dataset.delay || 250);
    if (calm.matches || to === from) { el.textContent = pre + fmt(to); return; }
    el.textContent = pre + fmt(from);
    later(() => {
      const t0 = performance.now();
      const step = now => {
        if (!el.isConnected) return;
        const k = Math.min(1, (now - t0) / ms);
        el.textContent = pre + fmt(from + (to - from) * ease(k));
        if (k < 1) requestAnimationFrame(step);
        else { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
      };
      requestAnimationFrame(step);
    }, delay);
  });
}

// A burst of little paper scraps from the middle of an element
function confetti(from, n = 26) {
  if (calm.matches || !from) return;
  const screen = $('#screen');
  const sr = screen.getBoundingClientRect(), fr = from.getBoundingClientRect();
  const k = screen.offsetWidth / sr.width;                 // undo the device scale
  const box = document.createElement('div');
  box.className = 'confetti';
  box.style.left = ((fr.left + fr.width / 2 - sr.left) * k) + 'px';
  box.style.top = ((fr.top + fr.height / 3 - sr.top) * k) + 'px';
  const cols = ['#E0AE2E', '#2F6844', '#CFE6E3', '#A8432B', '#FBF7EE', '#0F3A46', '#E0AE2E'];
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    const a = Math.random() * Math.PI * 2, d = 120 + Math.random() * 170;
    s.style.cssText = `--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d * .8 + 90}px;--r:${(Math.random() * 720 - 360) | 0}deg;` +
      `background:${cols[i % cols.length]};width:${8 + Math.random() * 10}px;height:${10 + Math.random() * 12}px;animation-delay:${Math.random() * .12}s`;
    box.appendChild(s);
  }
  screen.appendChild(box);
  setTimeout(() => box.remove(), 1900);
}

// Filament-spool ring that fills toward the next print
function ring(value, from, label) {
  const f = v => Math.max(0, Math.min(1, v / PRINT_COST)).toFixed(3);
  const full = value >= PRINT_COST;
  return `<div class="ring ${full ? 'full' : ''}" style="--from:${f(from)};--to:${f(value)}">
    <svg viewBox="0 0 200 200" aria-hidden="true">
      <circle class="disc" cx="100" cy="100" r="96"/>
      <circle class="trk" cx="100" cy="100" r="78"/>
      <circle class="lines" cx="100" cy="100" r="90"/>
      <circle class="arc" cx="100" cy="100" r="78" pathLength="100"/>
      <circle class="hole" cx="100" cy="100" r="64"/>
    </svg>
    <div class="mid"><b data-count="${value}" data-from="${from}" data-delay="300">${fmt(from)}</b><span>${label || (full ? 'points · enough to print' : `of ${fmt(PRINT_COST)} for a print`)}</span></div>
    ${full ? '<span class="badge">Can print!</span>' : ''}
  </div>`;
}

const FISH = n => `<img class="fish swim ${n || ''}" src="assets/img/fish-clear.webp" alt="">`;

/* -------------------------------------------------------------- drawings */
const INK = '#2A2620';
const UL = `<svg viewBox="0 0 200 14" preserveAspectRatio="none" aria-hidden="true"><path d="M3 9C40 3 88 12 128 6s56-1 69 3" stroke="#E0AE2E" stroke-width="6" fill="none" stroke-linecap="round"/></svg>`;

function bottleSVG({ cap = true, label = true, liquid = false, cls = 'bottle' } = {}) {
  const body = 'M30 22 L50 22 L51 30 C52 38 67 45 68 62 L69 178 C69 189 63 195 53 196 L27 196 C17 195 11 189 11 178 L12 62 C13 45 28 38 29 30 Z';
  return `<svg class="${cls}" viewBox="0 0 80 204" aria-hidden="true">
    <path d="${body}" fill="#CFE6E3" fill-opacity=".8"/>
    ${liquid ? `<path d="M11.5 118 C28 113 48 123 68.7 116 L69 178 C69 189 63 195 53 196 L27 196 C17 195 11 189 11 178 Z" fill="#C9882A" opacity=".75"/>` : ''}
    <path d="M22 76 C20 108 20 150 22 178" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".85" fill="none"/>
    <path d="M12.5 66 C30 71 50 63 68 67 M12 152 C30 156 50 149 69 153" stroke="${INK}" stroke-width="1.8" fill="none" opacity=".55"/>
    ${label ? `<path d="M12 92 C30 96 50 89 69 93 L69 134 C50 130 30 137 12 133 Z" fill="#E0AE2E" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/><path d="M24 108 C34 110 44 106 56 108 M24 117 C32 118 40 115 48 117" stroke="${INK}" stroke-width="2" fill="none" opacity=".6"/>` : ''}
    <path d="${body}" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
    <path d="M27 22 L53 21" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>
    <path d="M19 196 C23 190 30 190 34 196 M46 196 C50 190 57 190 61 196" stroke="${INK}" stroke-width="2.4" fill="none"/>
    ${cap ? `<path d="M28 4 L52 3 C54 3 55 5 55 7 L55 19 L25 20 L25 7 C25 5 26 4 28 4 Z" fill="#2F6844" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M31 7v10M37 7v10M43 6v11M49 6v11" stroke="#1F4A33" stroke-width="2"/>` : `<path d="M31 22 L31 13 L49 13 L49 22" fill="#CFE6E3" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M31 16 L49 16" stroke="${INK}" stroke-width="1.6"/>`}
  </svg>`;
}

const cupSVG = (cls = 'bottle') => `<svg class="${cls}" viewBox="0 0 80 204" aria-hidden="true">
  <path d="M46 6 L40 52" stroke="${INK}" stroke-width="7" stroke-linecap="round"/><path d="M46 6 L40 52" stroke="#E0AE2E" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M6 50 C26 44 54 44 74 50 L72 62 L8 62 Z" fill="#FBF7EE" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
  <path d="M10 62 L70 62 L62 186 C61 192 57 195 51 195 L29 195 C23 195 19 192 18 186 Z" fill="#E8DCC4" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
  <path d="M16 112 C32 116 48 108 66 112 L63 156 C46 152 34 159 18 155 Z" fill="#C9882A" opacity=".55"/>
  <text x="40" y="92" text-anchor="middle" font-family="Nunito Sans,Arial" font-weight="900" font-size="15" fill="${INK}">PP 5</text></svg>`;

const ICON = {
  qr: `<svg width="38" height="38" viewBox="0 0 38 38" aria-hidden="true"><g fill="none" stroke="${INK}" stroke-width="3"><rect x="3" y="3" width="12" height="12" rx="2"/><rect x="23" y="3" width="12" height="12" rx="2"/><rect x="3" y="23" width="12" height="12" rx="2"/></g><path d="M23 23h5v5h-5zM30 30h5v5h-5zM30 23h5v4M23 31v4h4" fill="${INK}"/></svg>`,
  drop: `<svg width="34" height="40" viewBox="0 0 34 40" aria-hidden="true"><path d="M17 3v24M8 18l9 9 9-9" stroke="${INK}" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 36h26" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/></svg>`,
  tick: c => `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M5 16C8 18 11 22 12 25C15 16 20 9 26 4" stroke="${c}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  cross: `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M6 6C12 12 18 19 24 25M24 5C18 12 12 18 6 24" stroke="#A8432B" stroke-width="4" fill="none" stroke-linecap="round"/></svg>`,
  dot: `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="9" fill="none" stroke="${INK}" stroke-width="2.5" stroke-dasharray="4 4"/></svg>`,
  dash: `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M8 15h14" stroke="#6B604F" stroke-width="3" stroke-linecap="round"/></svg>`,
  empty: `<svg width="92" height="92" viewBox="0 0 96 96" aria-hidden="true"><g transform="translate(0 -6) rotate(150 50 46) scale(.82) translate(11 6)"><path d="M42 6h16l1 8c1 6 12 10 12 22v38c0 6-4 9-10 9H39c-6 0-10-3-10-9V36c0-12 11-16 12-22z" fill="#CFE6E3" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></g><path d="M48 70c-3 6-5 9-5 12a5 5 0 0 0 10 0c0-3-2-6-5-12zM62 78c-2 4-3 6-3 8a3.5 3.5 0 0 0 7 0c0-2-1-4-4-8z" fill="#C9882A" stroke="${INK}" stroke-width="2"/></svg>`,
  cap: `<svg width="92" height="92" viewBox="0 0 96 96" aria-hidden="true"><path d="M36 52h24l1 10c1 6 12 10 12 20v12H23V82c0-10 11-14 12-20z" fill="#CFE6E3" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M38 52v-7h20v7" fill="#CFE6E3" stroke="${INK}" stroke-width="3"/><g transform="rotate(-20 50 22)"><rect x="35" y="12" width="28" height="18" rx="4" fill="#2F6844" stroke="${INK}" stroke-width="3"/><path d="M41 15v12M47 15v12M53 15v12M59 15v12" stroke="#1F4A33" stroke-width="2"/></g><path d="M76 42c9-7 10-18 3-26" stroke="#A8432B" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M73 15l6 1 1-6" stroke="#A8432B" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  label: `<svg width="92" height="92" viewBox="0 0 96 96" aria-hidden="true"><path d="M38 4h20l1 8c1 6 14 10 14 22v54c0 4-3 6-7 6H30c-4 0-7-2-7-6V34c0-12 13-16 14-22z" fill="#CFE6E3" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M23 44c17 3 33-2 50 1v29c-17-3-33 2-50-1z" fill="#E0AE2E" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M73 45c10 4 17 14 15 30l-15-1z" fill="#EBCB72" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`,
  rinse: `<svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><g class="wob"><path d="M14 5C10 13 7 17 7 22a7 7 0 0 0 14 0c0-5-3-9-7-17z" fill="#CFE6E3" stroke="${INK}" stroke-width="2.5"/><path d="M29 14c-2 4-4 7-4 9a4.5 4.5 0 0 0 9 0c0-2-2-5-5-9z" fill="#CFE6E3" stroke="${INK}" stroke-width="2.5"/></g></svg>`,
  cut: `<svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><path d="M27 28c4 3 7 6 11 10" stroke="#2F6844" stroke-width="4" stroke-linecap="round"/><g class="spin"><circle cx="18" cy="18" r="13" fill="#FBF7EE" stroke="${INK}" stroke-width="2.5" stroke-dasharray="5 2"/><circle cx="18" cy="18" r="3.5" fill="${INK}"/></g></svg>`,
  pull: `<svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><path d="M12 4h16v10l-5 8h-6l-5-8z" fill="#E0AE2E" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/><path d="M20 22v15" stroke="#2F6844" stroke-width="4" stroke-linecap="round"/><g class="wob"><path d="M6 14c3-3-1-5 1-8M34 14c3-3-1-5 1-8" stroke="#A8432B" stroke-width="2.2" fill="none" stroke-linecap="round"/></g></svg>`,
  spool: `<svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><g class="spin"><circle cx="20" cy="20" r="16" fill="#2F6844" stroke="${INK}" stroke-width="2.5"/><path d="M20 8a12 12 0 1 1-11 7" stroke="#5E9C73" stroke-width="2" fill="none"/><circle cx="20" cy="20" r="5" fill="#FBF7EE" stroke="${INK}" stroke-width="2.5"/></g></svg>`,
  head: `<svg width="46" height="44" viewBox="0 0 46 44" aria-hidden="true"><rect x="3" y="3" width="40" height="24" rx="5" fill="#E0AE2E" stroke="${INK}" stroke-width="3"/><path d="M16 27h14l-4 10h-6z" fill="#A8432B" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`,
  spoolBig: `<svg class="spool" viewBox="0 0 58 58" aria-hidden="true"><circle cx="29" cy="29" r="26" fill="#2F6844" stroke="${INK}" stroke-width="3"/><path d="M29 12a17 17 0 1 1-15 9M29 18a11 11 0 1 1-9 5" stroke="#5E9C73" stroke-width="2" fill="none"/><circle cx="29" cy="29" r="6" fill="#FBF7EE" stroke="${INK}" stroke-width="3"/></svg>`,
  down: `<svg class="down-arrow" viewBox="0 0 52 70" aria-hidden="true"><path d="M20 4c-8 18 10 30 8 56" stroke="${INK}" stroke-width="3.5" fill="none" stroke-linecap="round"/><path d="M16 50l12 13 10-15" stroke="${INK}" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`
};

const ITEMS = {
  keychain: { name: 'Keychain', note: 'Hangs on your keys or bag.',
    art: `<svg width="84" height="76" viewBox="0 0 86 78" aria-hidden="true"><circle cx="22" cy="20" r="13" fill="none" stroke="${INK}" stroke-width="4"/><path d="M31 29l8 6" stroke="${INK}" stroke-width="4" stroke-linecap="round"/><g transform="rotate(14 58 50)"><rect x="36" y="30" width="44" height="40" rx="10" fill="#2F6844" stroke="${INK}" stroke-width="3"/><circle cx="46" cy="40" r="4" fill="#FBF7EE" stroke="${INK}" stroke-width="2"/><path d="M50 56c6-6 12 2 18-4" stroke="#E0AE2E" stroke-width="3" fill="none" stroke-linecap="round"/></g></svg>` },
  stand: { name: 'Phone stand', note: 'Holds your phone up on a desk.',
    art: `<svg width="84" height="76" viewBox="0 0 86 78" aria-hidden="true"><g transform="rotate(22 48 34)"><rect x="40" y="4" width="18" height="54" rx="4" fill="#FBF7EE" stroke="${INK}" stroke-width="3"/></g><path d="M8 72h68l-3-8H44l18-44-9-4-23 48H8z" fill="#2F6844" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>` },
  clips: { name: 'Cable clips', note: 'A set of four. Keeps desk cables tidy.',
    art: `<svg width="84" height="76" viewBox="0 0 86 78" aria-hidden="true">${[[18, 30], [48, 22], [26, 62], [58, 56]].map(([x, y]) => `<path d="M${x - 10} ${y + 6}a12 12 0 1 1 20 0" stroke="${INK}" stroke-width="11" fill="none" stroke-linecap="round"/><path d="M${x - 10} ${y + 6}a12 12 0 1 1 20 0" stroke="#2F6844" stroke-width="5.5" fill="none" stroke-linecap="round"/>`).join('')}</svg>` }
};

/* ------------------------------------------------------------- the views */
const FLOW = { prep: 1, insert: 2, checking: 3, rejected: 3, accepted: 4 };
const STEP_NAMES = ['Ready', 'Drop', 'Check', 'Points'];

const V = {};

V.attract = () => ({
  cls: 'attract', foot: false, html: `
  <p class="eyebrow">Recycle here · PET bottles only</p>
  <h1 class="h1">Got an empty <span class="u">bottle?${UL}</span></h1>
  <p class="lead">Drop it in. This kiosk turns it into 3D-printer filament on the spot, and you get points for it.</p>
  <div class="hero">
    <figure class="collage"><span class="tape"></span><img src="assets/img/collage.webp" alt="Paper collage: a green PET bottle with a plant growing out of it"></figure>
    <div class="note n1 tr"><span class="tape"></span><div class="big">1 g = 1 pt</div><p class="small">Every gram of PET you drop is one point.</p></div>
    <div class="note green n2 tl"><div class="big">1,000 pts</div><p class="small">unlocks a 3D print made from your own bottles.</p></div>
    ${FISH()}
  </div>
  <div class="btns">
    <button class="btn" data-go="pair">${ICON.qr}<span class="col">Use my points QR<small>Save points, or print with them</small></span></button>
    <button class="btn paper slim" data-act="guest">Start as guest</button>
  </div>
  <button class="link" data-go="how">How does it work?</button>`
});

V.how = () => ({
  foot: false, html: `
  <p class="eyebrow">How it works</p>
  <h2 class="h2">From your bottle to something you can hold</h2>
  <ol class="how">
    <li class="note torn tl"><div class="n">1</div><div class="who">You</div><h3 class="h3">Cap and label off</h3><p>They are not PET, so they come off before the bottle goes in.</p></li>
    <li class="note torn tr"><div class="n">2</div><div class="who">Kiosk</div><h3 class="h3">Check and weigh</h3><p>A camera checks it is a clean, empty PET bottle. A scale weighs it for your points.</p></li>
    <li class="note green torn t0"><div class="n">3</div><div class="who">Kiosk</div><h3 class="h3">Rinse</h3><p>A quick rinse inside the sealed chamber.</p></li>
    <li class="note green torn tl"><div class="n">4</div><div class="who">Kiosk</div><h3 class="h3">Cut a strip</h3><p>The bottle spins against a blade and becomes one long ribbon.</p></li>
    <li class="note green torn tr"><div class="n">5</div><div class="who">Kiosk</div><h3 class="h3">Heat-pull and spool</h3><p>The ribbon is pulled through a nozzle at about 240 °C and wound up as filament.</p></li>
    <li class="note green torn t0"><div class="n">6</div><div class="who">Kiosk</div><h3 class="h3">Print and tag</h3><p>At 1,000 points it prints your item, with a QR of how many of your bottles went in.</p></li>
  </ol>
  <p class="small" style="margin-top:16px">The blade and the heater sit in a sealed chamber that stays locked while they run.</p>
  <div class="btns"><button class="btn" data-go="attract">Got it, let's start</button></div>`
});

V.pair = () => ({
  foot: true, html: `
  <p class="eyebrow">Your points QR</p>
  <h2 class="h2">Hold your QR under the reader</h2>
  <p class="lead">Open your points QR on your phone and hold it under the small glass window at the bottom right.</p>
  <div class="pair-art"><div class="phone"><div class="qrbox qr" id="phoneQR"></div><p>My points QR</p></div>${ICON.down}</div>
  <div class="looking"><i></i><i></i><i></i><span class="small" style="margin-left:6px">Looking for a QR</span></div>
  <div class="btns two"><button class="btn paper slim" data-go="attract">Back</button><button class="btn paper slim" data-act="guest">Go as guest</button></div>`,
  after() {
    makeQR($('#phoneQR'), `PlastiCraft points QR (sample account ${SAMPLE_USER.id})`);
    $('#reader').dataset.s = 'scan';
    later(paired, 5000);                       // demo: pretend the reader finds it
  }
});

V.hello = () => {
  const p = points(), can = p >= PRINT_COST;
  return {
    foot: true, html: `
    <p class="eyebrow">Signed in · ${S.user.id}</p>
    <h2 class="h2">Hi! What would you like to do?</h2>
    <div class="acct">
      ${ring(p, 0, 'your points')}
      <div class="acct-notes">
        <div class="note tr"><div class="big" data-count="${S.user.bottles}">0</div><p class="small">bottles since your last print</p></div>
        <div class="note ${can ? 'green' : 'mint'} tl"><p class="h3">${can ? 'You can print now!' : `${fmt(PRINT_COST - p)} pts to go`}</p><p class="small">One print costs ${fmt(PRINT_COST)} points.</p></div>
      </div>
    </div>
    <p class="eyebrow section-label">You could print</p>
    <div class="minis">${Object.values(ITEMS).map((it, i) => `<div class="note mini ${['tl', 't0', 'tr'][i]}">${it.art}<b>${it.name}</b></div>`).join('')}</div>
    <div class="btns">
      <button class="btn ${can ? 'green' : ''}" data-act="pickFromHello" ${can ? '' : 'disabled'}><span class="col">Print with my points<small>${can ? `Uses ${fmt(PRINT_COST)} of your ${fmt(p)} points` : `Needs ${fmt(PRINT_COST)} points`}</small></span></button>
      <button class="btn ${can ? 'paper' : 'green'}" data-go="prep">${ICON.drop}Drop bottles</button>
    </div>`
  };
};

V.prep = () => ({
  foot: true, html: `
  <p class="eyebrow">Step 1 · Get it ready</p>
  <h2 class="h2">Three quick things before it goes in</h2>
  <div class="prep-list">
    <div class="note torn prep tl"><span class="num">1</span><div class="art">${ICON.empty}</div><div><h3 class="h3">Empty it</h3><p class="small">No drink left inside. A quick shake is enough.</p></div></div>
    <div class="note torn prep tr"><span class="num">2</span><div class="art">${ICON.cap}</div><div><h3 class="h3">Cap off</h3><p class="small">Caps are a different plastic. Put them in the general bin.</p></div></div>
    <div class="note torn prep t0"><span class="num">3</span><div class="art">${ICON.label}</div><div><h3 class="h3">Label off</h3><p class="small">Peel off the whole label. It is not PET either.</p></div></div>
  </div>
  <div class="btns"><button class="btn green" data-go="insert">Done, open the slot</button></div>`
});

V.insert = () => ({
  foot: true, html: `
  <p class="eyebrow">Step 2 · Drop it in</p>
  <h2 class="h2">The slot is open. Neck first, please.</h2>
  <ul class="remind" aria-label="Quick check"><li>${ICON.tick('#2F6844')}Empty</li><li>${ICON.tick('#2F6844')}Cap off</li><li>${ICON.tick('#2F6844')}Label off</li></ul>
  <div class="insert-art">${S.session.bottles ? `<div class="note green so-far tr"><div class="big">${fmt(S.session.grams)}</div><p class="small">pts so far · ${plural(S.session.bottles, 'bottle')}</p></div>` : ''}${bottleSVG({ cap: false, label: false })}<div class="mouth"></div>
    <p class="small" style="margin-top:14px">One bottle at a time. The flap closes by itself.</p>
    <div class="demo-hint">Demo: pick a bottle under <b>Drop a bottle</b> in the demo panel.</div>
  </div>
  <div class="btns"><button class="btn paper slim" data-act="end">${S.session.bottles ? "I'm done" : 'Cancel'}</button></div>`
});

function checkRows(b) {
  if (b.real) {                       // real scale: weight is measured, the camera checks are by hand in the demo build
    return {
      rows: [['Clear PET (#1) bottle', 'Checked by hand'], ['Cap off', 'Checked by hand'], ['Label off', 'Checked by hand'],
             ['Empty', b.fail === 'wet' ? `${b.g} g, too heavy` : `${b.g} g`]],
      failAt: b.fail === 'wet' ? 3 : -1
    };
  }
  const rows = [
    ['Clear PET (#1) bottle', b.fail === 'cup' ? 'No, PP cup' : 'Yes'],
    ['Cap off', b.fail === 'cap' ? 'Cap found' : 'Yes'],
    ['Label off', b.fail === 'label' ? 'Label found' : 'Yes'],
    ['Empty', b.fail === 'wet' ? `${b.g} g, too heavy` : `${b.g} g`]
  ];
  const failAt = { cup: 0, cap: 1, label: 2, wet: 3 }[b.fail];
  return { rows, failAt: failAt === undefined ? -1 : failAt };
}

function artFor(b) {
  if (b.fail === 'cup') return cupSVG();
  return bottleSVG({ cap: b.fail === 'cap', label: b.fail === 'label', liquid: b.fail === 'wet' });
}

V.checking = () => {
  const b = S.last, { rows } = checkRows(b);
  return {
    foot: true, html: `
    <p class="eyebrow">Step 3 · Checking</p>
    <h2 class="h2">Hold on, checking your bottle</h2>
    <div class="cam">${artFor(b)}<i class="corner c1"></i><i class="corner c2"></i><i class="corner c3"></i><i class="corner c4"></i><div class="line"></div><span class="rec">● CAMERA</span></div>
    <div class="scale"><span id="grams">0</span> g <small>on the scale</small></div>
    <ul class="checks" id="checks">${rows.map(r => `<li class="wait"><span class="mark">${ICON.dot}</span>${r[0]}<span class="val">…</span></li>`).join('')}</ul>`,
    after: runChecks
  };
};

const REJECT = {
  cap:   { title: 'The cap is still on', why: 'Caps are a different plastic, not PET. Twist it off, put it in the general bin, then try again.', retry: 'Cap is off, try again' },
  label: { title: 'The label is still on', why: 'Labels cannot go into filament. Peel it all off, then try again.', retry: 'Label is off, try again' },
  wet:   { title: "There's still drink inside", why: g => `The scale read ${g} g. That is too heavy for an empty bottle. Empty it at the sink, then try again.`, retry: "It's empty now, try again" },
  cup:   { title: 'We can only take PET bottles', why: 'This looks like a takeaway cup (PP plastic). Please use the normal recycling bin for it.', retry: 'Try a different bottle' }
};

V.rejected = () => {
  const b = S.last, R = REJECT[b.fail], why = typeof R.why === 'function' ? R.why(b.g) : R.why;
  return {
    foot: true, html: `
    <p class="eyebrow bad">Step 3 · Not this time</p>
    <h2 class="h2">${R.title}</h2>
    <ul class="remind" aria-label="What the camera found">${['PET bottle', 'Cap off', 'Label off', 'Empty'].map((n, i) => {
      const at = { cup: 0, cap: 1, label: 2, wet: 3 }[b.fail];
      return `<li class="${i === at ? 'bad' : i > at ? 'skip' : ''}">${i < at ? ICON.tick('#2F6844') : i === at ? ICON.cross : ICON.dot}${n}</li>`;
    }).join('')}</ul>
    <div class="note torn nope tl"><div class="row">${artFor(b)}<p class="lead" style="margin:0">${why}</p></div></div>
    <p class="small" style="margin-top:18px">The slot has handed your ${b.fail === 'cup' ? 'cup' : 'bottle'} back. You have not lost any points.</p>
    <div class="note mustard torn tip tr"><b>Good to know:</b> you don't need to wash your bottle. The kiosk rinses every one before it is cut.</div>
    <div class="btns"><button class="btn" data-go="insert">${R.retry}</button><button class="btn paper slim" data-act="end">${S.session.bottles ? "I'm done" : 'Cancel'}</button></div>`
  };
};

V.accepted = () => {
  const b = S.last;
  return {
    foot: true, html: `
    <p class="eyebrow">Step 4 · Points</p>
    <h2 class="h2">Bottle accepted!</h2>
    <div class="acc">
      <div class="note green torn win tl" id="winNote"><span class="tape"></span><div class="big" data-count="${b.g}" data-prefix="+" data-delay="150" data-ms="700">+0</div><p class="h3">points</p><p class="small">${fmt(b.g)} g of PET</p></div>
      ${ring(points(), points() - b.g, S.user ? null : 'pts to claim')}
    </div>
    <div class="note torn minitrack tr"><p class="eyebrow">Your bottle right now</p><ol id="track">${trackHTML()}</ol></div>
    <div class="tally">
      <div><b>${fmt(S.session.bottles)}</b><span>Bottles</span></div>
      <div><b>${fmt(S.session.grams)} g</b><span>This visit</span></div>
      <div><b>${fmt(points())}</b><span>${S.user ? 'Your points' : 'To claim'}</span></div>
    </div>
    ${S.user ? '' : '<p class="small" style="margin-top:10px;text-align:center">You get a QR to claim your points when you finish.</p>'}
    <div class="btns"><button class="btn" data-go="insert">${ICON.drop}Drop another bottle</button><button class="btn green slim" data-go="summary">I'm done</button></div>`,
    after() { paintMachine(); later(() => confetti($('#winNote')), 200); }
  };
};

function trackHTML() {
  return STAGES.map(st => `<li data-k="${st.k}"><div class="ico">${ICON[st.k]}</div><b>${st.name}</b><span data-n>0</span></li>`).join('');
}

V.summary = () => {
  const p = points(), g = S.session.grams;
  const goal = S.user ? (p >= PRINT_COST ? '' : `
    <div class="goal"><div class="row"><span>Next print</span><b>${fmt(PRINT_COST - p)} points to go</b></div>
    <div class="bar"><b style="width:${Math.min(100, p / PRINT_COST * 100)}%"></b></div></div>`) : `
    <div class="note torn claim tr"><div class="qr" id="claimQR"></div><div><h3 class="h3">Scan to keep your ${fmt(g)} points</h3><p class="small" style="margin-top:6px">Use your phone camera. This code is only for this visit and works once.</p></div></div>`;
  return {
    foot: true, html: `
    <p class="eyebrow">All done · thank you</p>
    <h2 class="h2">${plural(S.session.bottles, 'bottle')}, ${fmt(g)} g of PET</h2>
    ${S.user ? `<div class="acc">
      <div class="note green torn win tl"><span class="tape"></span><div class="big" data-count="${g}" data-prefix="+" data-delay="150">+0</div><p class="h3">points</p><p class="small">this visit</p></div>
      ${ring(p, p - g)}
    </div>` : `<div class="sum-top">
      <div class="note green torn tl"><div class="big">+${fmt(g)}</div><p class="small">points this visit</p></div>
      <div class="note torn tr"><div class="big">${fmt(p)}</div><p class="small">points waiting for you</p></div>
    </div>`}
    <div class="note torn track t0"><p class="eyebrow" style="margin:0">What your bottles are doing now</p><ol id="track">${trackHTML()}</ol>
      <div class="foot"><span>Inside the locked chamber</span><span id="spooled"></span></div></div>
    ${goal}
    <div class="btns">
      <button class="btn paper slim" data-go="insert">${ICON.drop}Add more bottles</button>
      <div class="btns two" style="margin:0;padding:0">${S.user ? `<button class="btn green" data-act="pickFromSummary" ${p < PRINT_COST ? 'disabled' : ''}>Get a print</button>` : ''}<button class="btn ${S.user ? 'paper' : 'green'}" data-act="finish" ${S.user ? '' : 'style="grid-column:1/-1"'}>Finish</button></div>
    </div>`,
    after() {
      if (!S.user) {
        S.claimCode = S.claimCode || Math.random().toString(36).slice(2, 8).toUpperCase();
        makeQR($('#claimQR'), `PlastiCraft demo claim ${S.claimCode}: ${g} points for ${S.session.bottles} bottles`);
      }
      paintMachine();
    }
  };
};

V.pick = () => {
  const p = points();
  return {
    foot: true, html: `
    <p class="eyebrow">Spend ${fmt(PRINT_COST)} points</p>
    <h2 class="h2">Pick what to print</h2>
    <p class="lead">Printed from the filament your bottles became, with a QR tag that says how many went in.</p>
    <div class="items">${Object.entries(ITEMS).map(([k, it], i) => `
      <button class="item note torn ${['tl', 'tr', 't0'][i]}" data-item="${k}" aria-pressed="${S.item === k}">
        <div class="art">${it.art}</div><div><h3 class="h3">${it.name}</h3><p class="small">${it.note}</p></div><span class="tick">${ICON.tick('#FBF7EE')}</span>
      </button>`).join('')}</div>
    <div class="cost"><span>Your points: <b>${fmt(p)}</b></span><span>After this print: <b>${fmt(p - PRINT_COST)}</b></span></div>
    <div class="btns two"><button class="btn paper" data-go="${S.pickFrom}">Back</button><button class="btn green" data-act="print">Print it</button></div>`
  };
};

V.printing = () => {
  const it = ITEMS[M.print.item];
  return {
    foot: true, html: `
    <p class="eyebrow">Printing · ${it.name}</p>
    <h2 class="h2">Your ${it.name.toLowerCase()} is on the printer</h2>
    <div class="printer"><div class="frame"></div><div class="rail"></div><div class="head">${ICON.head}</div><div class="part"><div class="fill" id="pfill" style="height:0"></div></div><div class="bed"></div>${ICON.spoolBig}</div>
    <div class="pbar"><div class="row"><span>Printing (demo speed)</span><b id="ppct">0%</b></div><div class="bar"><b id="pbar" style="width:0"></b></div></div>
    <div class="note torn tag-preview tl"><div class="qr" id="tagQR"></div><div><p class="eyebrow" style="margin:0">QR tag on your print</p><div class="big">${fmt(M.print.bottles)}</div><p class="small">of your bottles went into this</p></div></div>
    <p class="small" style="margin-top:14px">You can leave and come back. The pickup door opens for your points QR.</p>
    <div class="btns"><button class="btn paper slim" data-act="finish">Leave, I'll come back</button></div>`,
    after() {
      makeQR($('#tagQR'), `PlastiCraft print tag: ${it.name}, made from ${M.print.bottles} bottles (demo)`);
      paintMachine();
    }
  };
};

V.printed = () => {
  const it = ITEMS[M.print.item];
  return {
    foot: true, html: `
    <p class="eyebrow">Ready</p>
    <h2 class="h2">Done! Open the pickup door below.</h2>
    <div class="note green torn win done tl" id="winNote"><span class="tape"></span><div class="item-disc pop">${it.art}</div><p class="h3" style="margin-top:12px">${it.name}</p><p class="small">Made from ${plural(M.print.bottles, 'bottle')} of yours</p></div>
    <div class="note torn tag-preview tr"><div class="qr" id="tagQR"></div><div><p class="eyebrow" style="margin:0">On the tag</p><p class="lead" style="margin-top:4px">Scan it any time to see how many of your bottles went into it.</p></div></div>
    <div class="tally two"><div><b>${fmt(M.print.bottles)}</b><span>Bottles in it</span></div><div><b>${S.user ? fmt(points()) : '–'}</b><span>Points left</span></div></div>
    <div class="btns"><button class="btn" data-act="collect">I've got it</button></div>`,
    after() {
      makeQR($('#tagQR'), `PlastiCraft print tag: ${it.name}, made from ${M.print.bottles} bottles (demo)`);
      later(() => confetti($('#winNote'), 34), 250);
    }
  };
};

V.bye = () => ({
  foot: false, html: `
  <div class="bye">${FISH('f2')}${FISH()}${bottleSVG({ cap: false, label: false })}<h2 class="h1">Thank you!</h2><p class="lead">See you next bottle.</p><p class="small">Back to the start in <b id="byeN">8</b> s</p></div>
  <div class="btns"><button class="btn paper slim" data-act="restart">Back to start now</button></div>`,
  after() {
    let n = 8;
    every(() => { n--; const el = $('#byeN'); if (el) el.textContent = n; if (n <= 0) endVisit(); }, 1000);
  }
});

/* -------------------------------------------------------------- rendering */
function go(v) {
  clearTimers();
  closeOverlay();
  S.view = v;
  const out = V[v]();
  view.className = 'view' + (out.cls ? ' ' + out.cls : '');
  view.innerHTML = out.html;
  view.scrollTop = 0;
  tearAll(view, hash(v));
  drawFoot(out.foot);
  drawStatus();
  drawHardware();
  drawDemo();
  if (out.after) out.after();
  countUp(view);
  if (window.PlastiCraft && window.PlastiCraft.onView) window.PlastiCraft.onView(v);
}

function drawFoot(show) {
  foot.hidden = !show;
  if (!show) return;
  const at = FLOW[S.view];
  const steps = at ? `<ol class="steps" aria-label="Steps">${STEP_NAMES.map((n, i) => {
    const k = i + 1, cls = k < at ? 'done' : k === at ? 'now' : '';
    return `<li class="${cls}"><i>${k < at ? '✓' : k}</i>${k === at ? n : ''}</li>`;
  }).join('')}</ol>` : '<span></span>';
  const end = at ? `<button class="chip" data-act="end">End</button>` : '<span style="min-width:84px"></span>';
  foot.innerHTML = `<button class="chip" data-act="help">? Help</button>${steps}${end}`;
}

let shownPts = null;
function drawStatus() {
  const who = $('#who');
  if (['attract', 'bye', 'how', 'pair'].includes(S.view)) { who.innerHTML = '<span class="pill">Open</span>PET bottles only'; shownPts = null; return; }
  const p = points(), bump = shownPts !== null && p !== shownPts ? ' class="bump"' : '';
  if (S.user) who.innerHTML = `<span class="pill">${S.user.id}</span><b${bump}>${fmt(p)} pts</b>`;
  else who.innerHTML = `<span class="pill guest">Guest</span>${S.session.grams ? `<b${bump}>${fmt(p)} pts to claim</b>` : ''}`;
  shownPts = p;
}

function drawHardware() {
  const slot = $('#slot');
  slot.dataset.s = { insert: 'open', checking: 'busy', accepted: 'ok', rejected: 'back' }[S.view] || 'closed';
  if (S.view !== 'pair') $('#reader').dataset.s = '';
}

const NEXT = {
  attract: 'Tap <b>Use my points QR</b> to sign in with the sample account, or <b>Start as guest</b>.',
  how: 'Tap <b>Got it, let\'s start</b> on the kiosk.',
  pair: 'Tap <b>Show my points QR</b> below, or wait 5 seconds.',
  hello: 'The sample account has enough points. Print now, or drop bottles first.',
  prep: 'Tap <b>Done, open the slot</b> on the kiosk.',
  insert: 'Pick a bottle below. Green ones pass, red ones get handed back. You can also tap the glowing slot.',
  checking: 'Watch the camera and the scale check the bottle.',
  accepted: 'Drop another bottle, or tap <b>I\'m done</b>.',
  rejected: 'Tap the button to try again, then pick a clean bottle.',
  summary: () => S.user ? 'Tap <b>Get a print</b> to spend 1,000 points, or <b>Finish</b>.' : 'Guests scan the QR to keep their points. Tap <b>Finish</b> when done.',
  pick: 'Pick an item, then tap <b>Print it</b>.',
  printing: 'Printing runs at demo speed (16 s). Watch the pickup door on the kiosk.',
  printed: 'Tap <b>I\'ve got it</b>, or the glowing pickup door.',
  bye: 'Back to the start in a few seconds.'
};
function drawDemo() {
  const open = S.view === 'insert', pair = S.view === 'pair';
  document.querySelectorAll('[data-drop]').forEach(b => { b.disabled = !open; });
  const st = $('#slotState');
  st.textContent = open ? 'Slot open' : 'Slot closed';
  st.classList.toggle('on', open);
  $('#phoneBtn').disabled = !pair;
  document.querySelector('[data-grp=drop]').classList.toggle('live', open);
  document.querySelector('[data-grp=phone]').classList.toggle('live', pair);
  const n = NEXT[S.view];
  $('#demoNext').innerHTML = `<b>Next</b><span>${typeof n === 'function' ? n() : n || ''}</span>`;
}

/* ------------------------------------------------------- machine ticker */
function paintMachine() {
  const busy = M.jobs.length > 0, printing = M.print && !M.print.ready;
  $('#busy').hidden = !(busy || printing);
  const ch = $('#chamber');
  ch.dataset.s = busy || printing ? 'busy' : 'idle';
  $('#chamberText').textContent = busy ? `Chamber locked · ${STAGES[M.jobs[0].s].name}` : printing ? 'Printer running' : 'Chamber idle';

  const door = $('#door');
  door.dataset.s = !M.print ? 'closed' : M.print.ready ? 'ready' : 'busy';
  $('#doorText').textContent = !M.print ? '' : M.print.ready ? 'Ready' : 'Printing';
  const di = $('#doorItem');
  const want = M.print ? M.print.item : '';
  if (di.dataset.item !== want) { di.dataset.item = want; di.innerHTML = want ? ITEMS[want].art.replace('width="84" height="76"', 'width="62" height="56"') : ''; }

  const track = $('#track');
  if (track) {
    STAGES.forEach((st, i) => {
      const li = track.querySelector(`[data-k="${st.k}"]`);
      const n = M.jobs.filter(j => j.s === i).length;
      li.classList.toggle('on', n > 0);
      li.querySelector('[data-n]').textContent = n ? plural(n, 'bottle') : '–';
    });
    const sp = $('#spooled');
    if (sp) sp.textContent = `${plural(M.made, 'bottle')} spooled so far`;
  }
  if (S.view === 'printing' && M.print) {
    const pct = Math.floor(M.print.pct);
    $('#ppct').textContent = pct + '%';
    $('#pbar').style.width = pct + '%';
    $('#pfill').style.height = (pct / 100 * 96) + 'px';
  }
}

function tick() {
  const dt = .2;
  M.jobs.forEach(j => { j.t += dt; if (j.t >= STAGES[j.s].t) { j.s++; j.t = 0; } });
  const before = M.jobs.length;
  M.jobs = M.jobs.filter(j => j.s < STAGES.length);
  M.made += before - M.jobs.length;
  if (M.print && !M.print.ready) {
    M.print.pct = Math.min(100, M.print.pct + dt / PRINT_SECONDS * 100);
    if (M.print.pct >= 100) {
      M.print.ready = true;
      if (S.view === 'printing') go('printed');
    }
  }
  paintMachine();
}

/* ---------------------------------------------------------------- flows */
function paired() {
  if (S.view !== 'pair') return;
  S.user = { ...SAMPLE_USER };
  $('#reader').dataset.s = '';
  go('hello');
}

function drop(key) {
  if (S.view !== 'insert') return;
  S.last = { key, ...BOTTLES[key] };
  go('checking');
}

function runChecks() {
  const b = S.last, { rows, failAt } = checkRows(b);
  const lis = [...document.querySelectorAll('#checks li')];
  const grams = $('#grams');
  const t0 = performance.now();
  every(() => {                                   // scale counts up
    const k = Math.min(1, (performance.now() - t0) / 900);
    grams.textContent = Math.round(b.g * (1 - Math.pow(1 - k, 3)));
  }, 50);
  const last = failAt >= 0 ? failAt : rows.length - 1;
  lis.forEach((li, i) => later(() => {
    li.classList.remove('wait');
    if (i > last) { li.querySelector('.mark').innerHTML = ICON.dash; li.querySelector('.val').textContent = 'skipped'; return; }
    const bad = i === failAt;
    li.classList.add(bad ? 'no' : 'ok');
    li.querySelector('.mark').innerHTML = bad ? ICON.cross : ICON.tick('#2F6844');
    li.querySelector('.val').textContent = rows[i][1];
  }, 450 + Math.min(i, last + 1) * 450));
  later(() => failAt >= 0 ? go('rejected') : accept(), 450 + (last + 1) * 450 + 650);
}

function accept() {
  const g = S.last.g;
  S.session.bottles++;
  S.session.grams += g;
  if (S.user) { S.user.balance += g; S.user.bottles++; }
  M.jobs.push({ s: 0, t: 0 });
  go('accepted');
}

function startPrint() {
  if (M.print) { toast(M.print.ready ? 'Please collect the last print from the pickup door first.' : 'The printer is busy. Try again in a moment.'); return; }
  if (points() < PRINT_COST) { toast(`You need ${fmt(PRINT_COST)} points for a print.`); return; }
  M.print = { item: S.item, pct: 0, ready: false, bottles: S.user.bottles };
  S.user.balance -= PRINT_COST;
  S.user.bottles = 0;
  go('printing');
}

function collect() {
  if (!M.print || !M.print.ready) return;
  M.print = null;
  paintMachine();
  if (S.view === 'printed') go('bye');
  else toast('Print collected. Thanks!');
}

function endVisit() {
  S = fresh();
  go('attract');
}

function endOrSummary() {
  if (S.session.bottles) go('summary'); else endVisit();
}

/* -------------------------------------------------------------- overlays */
function openOverlay(kind, html) {
  overlayKind = kind;
  overlay.innerHTML = html;
  overlay.hidden = false;
  tearAll(overlay, hash(kind));
}
function closeOverlay() {
  if (overlayKind === 'idle' && overlay._t) clearInterval(overlay._t);
  overlay.hidden = true; overlay.innerHTML = ''; overlayKind = null;
}

function showHelp() {
  openOverlay('help', `<div class="note torn sheet"><span class="tape y"></span>
    <h2 class="h2">How to use</h2>
    <ol><li>Empty the bottle.</li><li>Take the cap and label off.</li><li>Drop it in the slot, neck first.</li><li>Save points with your QR, or claim them as a guest at the end.</li></ol>
    <p class="small" style="margin-top:14px">We only take clear PET (#1) drink bottles. Something stuck? Ask the staff nearby.</p>
    <div class="btns"><button class="btn" data-act="close">Got it</button></div></div>`);
}

function showIdle() {
  if (S.view === 'attract') { toast('The idle screen only shows during a visit. Start one first.'); return; }
  let n = IDLE_COUNT;
  const lose = !S.user && S.session.grams ? ' Your unclaimed points will be lost.' : '';
  openOverlay('idle', `<div class="note torn sheet"><h2 class="h2">Still there?</h2><div class="count" id="idleN">${n}</div>
    <p class="lead" style="text-align:center;margin:0">We will end this visit soon so the next person can start.${lose}</p>
    <div class="btns"><button class="btn" data-act="close">I'm still here</button></div></div>`);
  overlay._t = setInterval(() => {
    n--; const el = $('#idleN'); if (el) el.textContent = n;
    if (n <= 0) { clearInterval(overlay._t); endVisit(); }
  }, 1000);
}

/* ---------------------------------------------------------------- events */
const ACT = {
  guest() { S.user = null; go('prep'); },
  end: endOrSummary,
  finish() { go('bye'); },
  restart: endVisit,
  help: showHelp,
  close: closeOverlay,
  print: startPrint,
  pickFromHello() { S.pickFrom = 'hello'; go('pick'); },
  pickFromSummary() { S.pickFrom = 'summary'; go('pick'); },
  collect
};

$('#screen').addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if (t.dataset.go) go(t.dataset.go);
  else if (t.dataset.act && ACT[t.dataset.act]) ACT[t.dataset.act]();
  else if (t.dataset.item) {
    S.item = t.dataset.item;
    view.querySelectorAll('[data-item]').forEach(b => b.setAttribute('aria-pressed', b.dataset.item === S.item));
  }
});

$('#doorWin').addEventListener('click', collect);
$('#slot').addEventListener('click', () => drop('small'));   // shortcut: tap the open slot for a clean 500 ml bottle

$('#demo').addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  lastTouch = Date.now();
  if (t.dataset.drop) drop(t.dataset.drop);
  else if (t.dataset.demo === 'phone') paired();
  else if (t.dataset.demo === 'idle') showIdle();
  else if (t.dataset.demo === 'reset') { M = { jobs: [], made: 0, print: null }; endVisit(); paintMachine(); }
});

$('#idleTog').addEventListener('change', e => { idleOn = e.target.checked; lastTouch = Date.now(); });
document.addEventListener('pointerdown', () => { lastTouch = Date.now(); }, true);

setInterval(() => {
  if (!idleOn || overlayKind) return;
  if (['attract', 'bye', 'printing'].includes(S.view)) return;
  if (Date.now() - lastTouch > IDLE_MS) showIdle();
}, 1000);

/* ------------------------------------------------------------ clock, fit */
const clockFmt = new Intl.DateTimeFormat('en-MY', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kuala_Lumpur' });
const tickClock = () => { $('#clock').textContent = clockFmt.format(new Date()); };
tickClock(); setInterval(tickClock, 15000);

const wrap = $('#deviceWrap'), device = $('#device'), side = document.querySelector('.side');
const HW_IDS = ['hwLive', 'hwDemo', 'hwHeat', 'hwOff', 'hwTare'];
const LONG_NOTE = 'Heater stopped: too hot, or thermistor wires touching. Fix it, then press Demo heat to clear.';

// Keep room in the "Real hardware" group for the controls that appear after
// connecting, so nothing jumps or spills when the ESP32 connects.
function reserveHardwareSpace() {
  const hw = document.getElementById('hw');
  if (!hw) return;
  const grid = hw.querySelector('.grid'), more = document.getElementById('hwMore');
  const hidden = HW_IDS.map(id => document.getElementById(id)).filter(el => el && el.hidden);
  const oldText = more ? more.textContent : '';
  const connect = document.getElementById('hwConnect'), connectShown = connect && !connect.hidden;
  grid.style.minHeight = '';
  side.classList.add('measuring');
  hidden.forEach(el => { el.hidden = false; });
  if (connectShown) connect.hidden = true;           // measure the connected layout
  if (more && more.textContent.length < LONG_NOTE.length) more.textContent = LONG_NOTE;
  const need = grid.offsetHeight;
  hidden.forEach(el => { el.hidden = true; });
  if (connectShown) connect.hidden = false;
  if (more) more.textContent = oldText;
  side.classList.remove('measuring');
  grid.style.minHeight = need + 'px';
}

let fitting = false;
function fit() {
  if (fitting) return;
  fitting = true;
  try { fitNow(); } catch (e) { console.error('fit', e && e.message); }
  if (typeof mo !== 'undefined') mo.takeRecords();   // ignore the changes fit() made itself
  fitting = false;
}
function fitNow() {
  const W = device.offsetWidth, H = device.offsetHeight;
  const wide = innerWidth >= 900;
  side.style.zoom = '';
  if (wide) {
    // kiosk: as tall as the window allows, and at most about half the width
    const s = Math.max(.25, Math.min((innerHeight - 28) / H, (innerWidth * .5) / W, 1));
    device.style.transform = `scale(${s})`;
    wrap.style.width = W * s + 'px';
    wrap.style.height = H * s + 'px';
    reserveHardwareSpace();
    // demo remote: zoom it down only if it still runs past the bottom
    const room = innerHeight - 28;
    let z = 1;
    for (let i = 0; i < 4; i++) {
      const h = side.getBoundingClientRect().height;
      if (h <= room + 1) break;
      z = Math.max(.6, z * room / h * .99);
      side.style.zoom = z;
    }
  } else {
    const s = Math.max(.3, Math.min((innerWidth - 20) / W, 1));
    device.style.transform = `scale(${s})`;
    wrap.style.width = W * s + 'px';
    wrap.style.height = H * s + 'px';
    reserveHardwareSpace();
  }
}
addEventListener("resize", fit);
// refit when the hardware panel is added or changes (connect, disconnect, long messages)
let refit = 0;
var mo = new MutationObserver(list => {
  // live readings change several times a second; their space is already kept, so skip those
  if (fitting || refit || list.every(m => m.target.closest && m.target.closest('#hwLive, #hwN'))) return;
  refit = requestAnimationFrame(() => { refit = 0; fit(); });
});
mo.observe($('#demo'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);

/* ------------------------------------------- real hardware (js/hardware.js) */
window.PlastiCraft = {
  onView: null,                       // hardware.js sets this to open/close the real slot
  view: () => S.view,
  toast,
  realBottle(g, ok) {                 // a bottle weighed by the real load cell
    if (S.view !== 'insert') return false;
    S.last = { key: 'real', name: 'your bottle', g: Math.max(1, Math.round(g)), real: true, fail: ok ? undefined : 'wet' };
    go('checking');
    return true;
  }
};

/* ---------------------------------------------------------------- start */
tearAll(document.querySelector('.side'), 4242);
go('attract');
fit();
setInterval(tick, 200);
})();
