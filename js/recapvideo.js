// The recap as a video file (1080×1920, 30 frames a second, with the music). Every frame is
// drawn on a canvas and encoded on this device (WebCodecs), so it doesn't have to be played
// through, and nothing is sent anywhere. The scenes, their words and times come from
// recap.js (scene.kind and scene.v); this file is how they look on the canvas.

import { AVATARS, overlayBoxes } from './avatars.js';
import { drawCover, load, hue, ROUND, SERIF } from './recappicture.js';
import { renderMusic } from './recapmusic.js';
import { movie } from './mp4.js';

const W = 1080;
const H = 1920;
const FPS = 30;
const U = W / 100; // as --u in the player: 1% of the width
const GOLD = '#F6C21C';
const CREAM = '#FFF9E3';
const INK = '#063C4F';
const END_SECS = 5;

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const out = (k) => 1 - (1 - k) ** 3.5;
const inOut = (k) => (k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) ** 2);
const mix = (a, b, k) => a + (b - a) * k;
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.ceil(w), height: Math.ceil(h) });

// ---------------------------------------------------------------- text
const font = (g, weight, size, family = ROUND) => { g.font = `${weight} ${size * U}px ${family}`; };
// Lines of at most `max` px: breaks between words, or between Japanese characters (not
// before 、。 and the like).
function wrap(g, s, max, most = 9) {
  const bits = String(s).match(/[\u0021-\u024F\u2010-\u2027]+\s*|[^\u0021-\u024F\u2010-\u2027][、。，．！？…」』）ー〜]*/gu) || [];
  const lines = [''];
  const add = (bit) => {
    const now = lines.at(-1);
    if (now && g.measureText((now + bit).trimEnd()).width > max) lines.push('');
    lines[lines.length - 1] += lines.at(-1) ? bit : bit.trimStart();
  };
  for (const b of bits) (g.measureText(b.trimEnd()).width > max ? [...b] : [b]).forEach(add);
  if (lines.length > most) {
    lines.length = most;
    let l = lines[most - 1].trimEnd();
    while (l && g.measureText(`${l}…`).width > max) l = [...l].slice(0, -1).join('');
    lines[most - 1] = `${l}…`;
  }
  return lines.map((l) => l.trimEnd());
}
// Text whose line box starts at y (as in CSS), centred on x unless told otherwise.
function say(g, lines, x, y, size, lh, align = 'center') {
  g.textAlign = align;
  g.textBaseline = 'middle';
  [].concat(lines).forEach((l, i) => g.fillText(l, x, y + (i + 0.5) * size * lh * U));
}
// Appears from a little below, `d` seconds into the scene.
function rise(g, t, d, draw) {
  const k = out(clamp((t - d) / 0.8));
  if (!k) return;
  g.save();
  g.globalAlpha *= k;
  g.translate(0, (1 - k) * 5 * U);
  draw();
  g.restore();
}
// Springs up around (x, y).
function spring(g, t, d, x, y, draw) {
  const k = clamp((t - d) / 0.5);
  if (!k) return;
  const s = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2; // goes a little past 1, then settles
  g.save();
  g.globalAlpha *= clamp(k * 3);
  g.translate(x, y);
  g.rotate((1 - k) ** 2 * -1);
  g.scale(Math.max(0, s), Math.max(0, s));
  draw();
  g.restore();
}
function round(g, x, y, w, h, r, fill) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fillStyle = fill;
  g.fill();
}

// ---------------------------------------------------------------- backgrounds
const BACK = {
  night(g) { const b = g.createRadialGradient(W / 2, H * 0.3, 0, W / 2, H * 0.3, H * 0.62); b.addColorStop(0, '#0F5A73'); b.addColorStop(1, '#042A38'); return b; },
  shelf(g) { return down(g, '#FFF9E3', '#F3E3B8'); },
  sun(g) { return down(g, '#F9D255', '#F6C21C'); },
  loved() { return '#042A38'; },
};
BACK.party = BACK.night;
function down(g, a, b) { const l = g.createLinearGradient(0, 0, 0, H); l.addColorStop(0, a); l.addColorStop(1, b); return l; }

// A cover with its shadow, drawn once.
function sprite(img, book, w) {
  const pad = 30;
  const c = canvas(w + pad * 2, w * 1.5 + pad * 2);
  const g = c.getContext('2d');
  g.textAlign = 'center';
  drawCover(g, img, book, pad, pad, w, w * 1.5);
  return { c, pad, w, h: w * 1.5 };
}

// ---------------------------------------------------------------- scenes
// Each: (g, v, art) → draw(t). What can be measured or drawn once is done before.
const SCENES = {
  open(g, v, art) {
    const w = 40 * U;
    const h = 54 * U;
    const x = W / 2 + 17 * U - w / 2; // the spine is near the middle once it is open
    const y = H * 0.27;
    const side = (paint) => { const c = canvas(w * 2, h * 2); const q = c.getContext('2d'); q.scale(2, 2); q.beginPath(); q.roundRect(0, 0, w, h, [U, 3 * U, 3 * U, U]); q.clip(); paint(q); return c; };
    const page = side((q) => { const l = q.createLinearGradient(0, 0, w, 0); l.addColorStop(0, '#E9D9AE'); l.addColorStop(0.18, '#FFFDF4'); q.fillStyle = l; q.fillRect(0, 0, w, h); });
    // The mark is the right way round on both sides of the cover.
    const cover = (over) => side((q) => {
      q.fillStyle = GOLD;
      q.fillRect(0, 0, w, h);
      const s = w * 0.58;
      q.save();
      q.translate(w / 2, h / 2);
      if (over) q.scale(-1, 1);
      if (art.mark) q.drawImage(art.mark, -s / 2, -s / 2, s, s);
      q.restore();
      q.fillStyle = 'rgba(6,60,79,.16)';
      q.fillRect(0, 0, 3 * U, h);
    });
    const front = cover(false);
    const inside = cover(true);
    // Turned on its left edge by `angle`, in narrow strips (past 90° they run right to left).
    const turn = (c, angle) => {
      if (!angle) { g.drawImage(c, x, y, w, h); return; }
      const p = 220 * U;
      const at = (q) => { const s = p / (p - q * Math.sin(angle)); return { x: x + w / 2 + (q * Math.cos(angle) - w / 2) * s, s }; };
      const N = 216;
      const cut = c.width / N;
      for (let i = 0; i < N; i++) {
        const a = at((w * i) / N);
        const b = at((w * (i + 1)) / N);
        const wide = b.x - a.x; // negative when it is turned over
        const more = i < N - 1 ? 1.25 : 1; // a little under the next strip: no gaps
        g.save();
        g.translate(a.x, y + (h / 2) * (1 - a.s));
        g.scale(wide < 0 ? -1 : 1, 1);
        g.drawImage(c, cut * i, 0, Math.min(cut * more, c.width - cut * i), c.height, 0, 0, Math.abs(wide) * more, h * a.s);
        g.restore();
      }
    };
    const k = (t, d) => inOut(clamp((t - d) / 1.5)) * ((172 * Math.PI) / 180);
    return (t) => {
      for (let i = 0; i < 14; i++) {
        const s = 0.5 - 0.5 * Math.cos(((t + (i % 7) * 0.3) / 2.2) * Math.PI);
        g.globalAlpha = 0.1 + 0.8 * s;
        g.fillStyle = GOLD;
        g.beginPath();
        g.arc(W * (0.06 + 0.0088 * ((i * 37) % 97)), H * (0.06 + 0.88 * (((i * 23) % 60) / 100)), 0.6 * U * (0.5 + 0.5 * s), 0, 7);
        g.fill();
      }
      g.globalAlpha = 1;
      rise(g, t, 0, () => {
        g.save();
        g.shadowColor = 'rgba(0,0,0,.35)';
        g.shadowBlur = 6 * U;
        g.shadowOffsetY = 2 * U;
        turn(page, 0);
        g.restore();
        turn(page, k(t, 1.15));
        turn(page, k(t, 0.85));
        const angle = k(t, 0.55);
        turn(angle > Math.PI / 2 ? inside : front, angle);
      });
      const top = y + h + 8 * U;
      rise(g, t, 1.3, () => { g.fillStyle = GOLD; font(g, 600, 5, SERIF); say(g, 'My Reading Journey', W / 2, top, 5, 1.6); });
      rise(g, t, 1.7, () => { g.fillStyle = CREAM; font(g, 800, 9.4); say(g, v.title, W / 2, top + 10.5 * U, 9.4, 1.4); });
      rise(g, t, 2.5, () => { g.fillStyle = CREAM; g.globalAlpha *= 0.9; font(g, 400, 4); say(g, v.dates, W / 2, top + 39.5 * U, 4, 1.6); });
    };
  },

  shelf(g, v, art) {
    const n = v.books.length;
    const gap = 2.4 * U;
    const area = { x: 4 * U, y: 24 * U, w: 92 * U, h: H - 46 * U };
    let best = { w: 0 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const w = Math.min((area.w - gap * (cols - 1)) / cols, (area.h - gap * (rows - 1)) / rows / 1.5, 54 * U);
      if (w > best.w) best = { w, cols, rows };
    }
    const { w, cols, rows } = best;
    const h = w * 1.5;
    const top = area.y + (area.h - rows * h - (rows - 1) * gap) / 2;
    const places = v.books.map((b, i) => {
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? n - cols * row : cols;
      return { s: sprite(art.cover(b), b, w), x: W / 2 - (inRow * w + (inRow - 1) * gap) / 2 + (i % cols) * (w + gap), y: top + row * (h + gap) };
    });
    // Books that have landed stay on their own layer.
    const layer = canvas(W, H);
    const l = layer.getContext('2d');
    let landed = 0;
    return (t) => {
      const i = Math.min(n - 1, Math.floor((t - v.start) / v.gap));
      while (landed < n && t >= v.start + v.gap * landed + 0.6) { const p = places[landed++]; l.drawImage(p.s.c, p.x - p.s.pad, p.y - p.s.pad); }
      g.drawImage(layer, 0, 0);
      for (let k = landed; k < n && t > v.start + v.gap * k; k++) {
        const p = places[k];
        const q = (t - v.start - v.gap * k) / 0.6;
        const a = out(clamp(q / 0.7));
        const b = clamp((q - 0.7) / 0.3);
        g.save();
        g.globalAlpha = a;
        g.translate(p.x + w / 2, p.y + h / 2 + (q < 0.7 ? mix(-14, 1, a) : mix(1, 0, b)) * U);
        g.rotate(((q < 0.7 ? mix(-7, 1, a) : mix(1, 0, b)) * Math.PI) / 180);
        g.scale(mix(1.15, 1, a), mix(1.15, 1, a));
        g.drawImage(p.s.c, -w / 2 - p.s.pad, -h / 2 - p.s.pad);
        g.restore();
      }
      if (i < 0) return;
      g.fillStyle = INK;
      font(g, 700, 11, SERIF);
      say(g, v.month(i), W / 2, 8 * U, 11, 1.2);
      font(g, 700, 4.4);
      say(g, wrap(g, v.books[i].title, 88 * U, 2), W / 2, H - 19 * U, 4.4, 1.4);
    };
  },

  loved(g, v, art) {
    const b = v.book;
    const img = art.cover(b);
    // Blurred by drawing it very small, then large (canvas blur is missing in older Safari).
    let back = canvas(16, 28);
    const q = back.getContext('2d');
    q.fillStyle = `hsl(${hue(b.title)} 42% 36%)`;
    q.fillRect(0, 0, 16, 28);
    if (img) { const k = Math.max(16 / img.width, 28 / img.height); q.imageSmoothingQuality = 'high'; q.drawImage(img, (16 - img.width * k) / 2, (28 - img.height * k) / 2, img.width * k, img.height * k); }
    for (const s of [4, 16]) { const c = canvas(16 * s, 28 * s); const z = c.getContext('2d'); z.imageSmoothingQuality = 'high'; z.drawImage(back, 0, 0, c.width, c.height); back = c; }
    const big = sprite(img, b, 50 * U);
    font(g, 800, 6);
    const title = wrap(g, b.title, 88 * U, 2);
    font(g, 400, 4.1);
    const memo = v.memo && wrap(g, v.memo, 79 * U, 5);
    const memoH = memo ? (7 + 3.2 * 1.6 + memo.length * 4.1 * 1.6) * U : 6.4 * U;
    const tall = (8 + 3.5 + 75 + 3.5 + title.length * 6 * 1.35 + 3.5 + 8 + 3.5) * U + memoH;
    const y0 = (H - tall) / 2;
    const yBook = y0 + 11.5 * U;
    const yTitle = yBook + 78.5 * U;
    const yRate = yTitle + (title.length * 8.1 + 3.5) * U;
    const yMemo = yRate + 11.5 * U;
    return (t) => {
      g.drawImage(back, -W * 0.06, -H * 0.06, W * 1.12, H * 1.12);
      g.fillStyle = 'rgba(0,0,0,.62)';
      g.fillRect(0, 0, W, H);
      rise(g, t, 0.2, () => { g.fillStyle = GOLD; font(g, 600, 5, SERIF); say(g, v.kicker, W / 2, y0, 5, 1.6); });
      rise(g, t, 0.4, () => {
        const f = Math.cos((t / 5) * Math.PI); // 1 → -1
        g.translate(W / 2, yBook + 37.5 * U + 1.5 * U * f);
        g.rotate((-1.2 * f * Math.PI) / 180);
        g.drawImage(big.c, -big.w / 2 - big.pad, -big.h / 2 - big.pad);
      });
      rise(g, t, 0.9, () => { g.fillStyle = CREAM; font(g, 800, 6); say(g, title, W / 2, yTitle, 6, 1.35); });
      for (let k = 0; k < b.rating; k++) {
        spring(g, t, 1.2 + k * 0.14, W / 2 + (k - (b.rating - 1) / 2) * 8.4 * U, yRate + 4 * U, () => { g.fillStyle = GOLD; font(g, 400, 8); say(g, '★', 0, -4 * U, 8, 1); });
      }
      if (memo) {
        rise(g, t, 2.1, () => {
          round(g, 6 * U, yMemo, 88 * U, memoH, 4 * U, 'rgba(255,249,227,.14)');
          g.fillStyle = GOLD;
          font(g, 400, 3.2);
          say(g, v.memoLabel, W / 2, yMemo + 3.5 * U, 3.2, 1.6);
          g.fillStyle = CREAM;
          font(g, 400, 4.1);
          say(g, memo, W / 2, yMemo + 8.6 * U, 4.1, 1.6);
        });
      } else rise(g, t, 2, () => { g.fillStyle = CREAM; font(g, 400, 4); say(g, v.read, W / 2, yMemo, 4, 1.6); });
    };
  },

  count(g, v) {
    const n = v.books.length;
    const top = 78 * U;
    const bottom = H - 7 * U;
    const h = Math.min(11 * U, (bottom - top) / n);
    const wide = 76 * U;
    font(g, 700, 3.1);
    const pile = v.books.map((b, i) => {
      const s = hue(b.title);
      const w = (wide * (72 + (s % 24))) / 100;
      return { w, x: W / 2 - w / 2 + (wide * ((s % 9) - 4)) / 200, y: bottom - (i + 1) * h, s, label: n <= 16 ? wrap(g, b.title, w - 7 * U, 1)[0] : '' };
    });
    return (t) => {
      g.fillStyle = INK;
      rise(g, t, 0.1, () => { font(g, 400, 4); say(g, v.before, W / 2, 11 * U, 4, 1.6); });
      const c = clamp(Math.floor((t - v.start - 0.35) / v.gap) + 1, 0, n);
      font(g, 700, 32, SERIF);
      const nw = g.measureText(c).width;
      font(g, 800, 9);
      const uw = g.measureText('冊').width;
      const x = (W - nw - uw - 2 * U) / 2;
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      g.fillText('冊', x + nw + 2 * U, 46 * U);
      font(g, 700, 32, SERIF);
      g.fillText(c, x, 46 * U);
      rise(g, t, v.start + v.gap * n + 0.4, () => { font(g, 800, 6.4); say(g, v.cheer, W / 2, 53 * U, 6.4, 1.6); });
      if (v.most) rise(g, t, v.start + v.gap * n + 1.3, () => { font(g, 400, 4); say(g, v.most, W / 2, 65 * U, 4, 1.6); });
      pile.forEach((p, i) => {
        const k = clamp((t - v.start - v.gap * i) / 0.45);
        if (!k) return;
        g.save();
        g.globalAlpha = clamp(k / 0.3);
        g.translate(p.x, p.y - (1 - k ** 2.2) * 0.6 * H);
        g.beginPath();
        g.roundRect(0, 0, p.w, h, Math.min(0.8 * U, h / 3));
        g.clip();
        g.fillStyle = `hsl(${p.s} 45% 38%)`;
        g.fillRect(0, 0, p.w, h);
        g.fillStyle = 'rgba(255,255,255,.16)';
        g.fillRect(0, 0, 2.5 * U, h);
        g.fillStyle = 'rgba(0,0,0,.18)';
        g.fillRect(0, h - 0.5 * U, p.w, 0.5 * U);
        g.fillStyle = '#fff';
        font(g, 700, 3.1);
        if (p.label) say(g, p.label, p.w / 2, h / 2 - 1.55 * U, 3.1, 1);
        g.restore();
      });
    };
  },

  stats(g, v) {
    font(g, 600, 4, SERIF);
    const rows = [[]]; // of word pills
    let x = 0;
    v.terms.forEach((s, i) => {
      const w = g.measureText(s).width + 6.8 * U;
      if (x && x + w > 88 * U) { rows.push([]); x = 0; }
      rows.at(-1).push({ s, w, i });
      x += w + 2 * U;
    });
    const card = 25 * U;
    const tall = 8 * U + v.rows.length * (card + 4 * U) + (v.terms.length ? 4 * U + rows.length * 10 * U : 0);
    const y0 = (H - tall) / 2;
    return (t) => {
      rise(g, t, 0.1, () => { g.fillStyle = GOLD; font(g, 600, 5, SERIF); say(g, v.kicker, W / 2, y0, 5, 1.6); });
      v.rows.forEach(([icon, num, unit, label], i) => {
        const at = 0.5 + i * 0.7;
        const y = y0 + 12 * U + i * (card + 4 * U);
        rise(g, t, at, () => {
          round(g, 6 * U, y, 88 * U, card, 4 * U, 'rgba(255,249,227,.1)');
          g.fillStyle = CREAM;
          font(g, 400, 10);
          say(g, icon, 17.5 * U, y + card / 2 - 5 * U, 10, 1);
          font(g, 700, 12, SERIF);
          const k = clamp((t - at) / 1.1);
          const now = Math.round(num * (1 - (1 - k) ** 3));
          const nw = g.measureText(now).width;
          g.textAlign = 'left';
          g.textBaseline = 'alphabetic';
          g.fillStyle = GOLD;
          g.fillText(now, 28 * U, y + 14 * U);
          g.fillStyle = CREAM;
          font(g, 800, 5);
          g.fillText(unit, 28 * U + nw + 1 * U, y + 14 * U);
          font(g, 400, 3.7);
          g.fillText(label, 28 * U, y + 20.5 * U);
        });
      });
      const top = y0 + 12 * U + v.rows.length * (card + 4 * U);
      if (v.terms.length) rows.forEach((row, r) => {
        let left = (W - row.reduce((n, p) => n + p.w, 0) - (row.length - 1) * 2 * U) / 2;
        for (const p of row) {
          const mid = left + p.w / 2;
          spring(g, t, 1.6 + p.i * 0.22, mid, top + (r * 10 + 4) * U, () => {
            round(g, -p.w / 2, -4 * U, p.w, 8 * U, 4 * U, GOLD);
            g.fillStyle = INK;
            font(g, 600, 4, SERIF);
            say(g, p.s, 0, -2 * U, 4, 1);
          });
          left += p.w + 2 * U;
        }
      });
    };
  },

  praise(g, v, art) {
    const d = 62 * U;
    const inner = 78 * U;
    const parts = v.lines.map(([en, ja]) => {
      font(g, 700, 4.7);
      const e = wrap(g, en, inner);
      font(g, 400, 3.5);
      const j = wrap(g, ja, inner);
      return { e, j, h: (2.2 + e.length * 4.7 * 1.35 + j.length * 3.5 * 1.6) * U };
    });
    const bubble = (8 + 7.4) * U + parts.reduce((n, p) => n + p.h, 0);
    const y0 = (H - d - 4 * U - bubble) / 2;
    const yb = y0 + d + 4 * U;
    const face = (t) => {
      const a = AVATARS[v.who].art;
      const s = d / a.view.size;
      const o = overlayBoxes(v.who);
      g.save();
      g.beginPath();
      g.arc(W / 2, y0 + d / 2, d / 2, 0, 7);
      g.fillStyle = '#F3E6C8';
      g.fill();
      g.clip();
      if (art.room) { const k = Math.max(d / art.room.width, d / art.room.height); g.drawImage(art.room, W / 2 - (art.room.width * k) / 2, y0 + (d - art.room.height * k) / 2, art.room.width * k, art.room.height * k); }
      g.translate(W / 2 - d / 2 - a.view.x * s, y0 - a.view.y * s);
      g.scale(s, s);
      const put = (img, b) => { if (img) g.drawImage(img, b.x, b.y, b.w, b.h); };
      put(art.face, { x: 0, y: 0, w: 1254, h: 1254 });
      if (t % 3.7 > 3.55) put(art.eyes, o.eyes);
      if (v.talking(t)) put(art.mouth, o.mouth);
      g.restore();
      g.strokeStyle = GOLD;
      g.lineWidth = 1.4 * U;
      g.beginPath();
      g.arc(W / 2, y0 + d / 2, d / 2 - 0.7 * U, 0, 7);
      g.stroke();
    };
    return (t) => {
      rise(g, t, 0.1, () => face(t));
      for (let i = 0; i < 36; i++) {
        const wait = ((i * 7) % 30) / 10;
        if (t < wait) continue;
        const k = ((t - wait) / (3 + (i % 5) * 0.5)) % 1;
        g.save();
        g.translate((((i * 29) % 100) / 100) * W + (1.1 + 8 * k) * U, (-0.04 + 1.12 * k) * H + 1.8 * U);
        g.rotate(k * 4 * Math.PI);
        g.fillStyle = `hsl(${[45, 195, 12, 150, 280][i % 5]} 85% 62%)`;
        g.fillRect(-1.1 * U, -1.8 * U, 2.2 * U, 3.6 * U);
        g.restore();
      }
      round(g, 6 * U, yb, 88 * U, bubble, 5 * U, CREAM);
      g.fillStyle = INK;
      font(g, 700, 4.6, SERIF);
      say(g, AVATARS[v.who].name, 11 * U, yb + 4 * U, 4.6, 1.6, 'left');
      let y = yb + 11.4 * U;
      parts.forEach((p, i) => {
        const top = y + 2.2 * U;
        rise(g, t, v.at[i], () => {
          g.fillStyle = INK;
          font(g, 700, 4.7);
          say(g, p.e, 11 * U, top, 4.7, 1.35, 'left');
          g.fillStyle = '#55666E';
          font(g, 400, 3.5);
          say(g, p.j, 11 * U, top + p.e.length * 4.7 * 1.35 * U, 3.5, 1.6, 'left');
        });
        y += p.h;
      });
    };
  },

  end(g, v, art) {
    const w = 88 * U;
    const h = w * 1.25;
    return (t) => {
      rise(g, t, 0.1, () => {
        g.save();
        g.shadowColor = 'rgba(0,0,0,.5)';
        g.shadowBlur = 10 * U;
        g.shadowOffsetY = 3 * U;
        round(g, (W - w) / 2, (H - h) / 2, w, h, 3 * U, '#042A38');
        g.restore();
        g.save();
        g.beginPath();
        g.roundRect((W - w) / 2, (H - h) / 2, w, h, 3 * U);
        g.clip();
        g.drawImage(art.picture, (W - w) / 2, (H - h) / 2, w, h);
        g.restore();
      });
      g.fillStyle = `rgba(2,30,40,${clamp((t - END_SECS + 0.9) / 0.8)})`;
      g.fillRect(0, 0, W, H);
    };
  },
};

// ---------------------------------------------------------------- pictures and letters
async function gather(scenes, urlOf, picture) {
  const books = new Set(scenes.flatMap((s) => s.v?.books || (s.v?.book ? [s.v.book] : [])));
  const who = scenes.find((s) => s.kind === 'praise').v.who;
  const dir = AVATARS[who].art.dir;
  const pictureUrl = URL.createObjectURL(picture);
  const covers = new Map();
  // Every letter that will be drawn (the Japanese font comes in pieces).
  const words = `0123456789年月冊My Reading Journey★${JSON.stringify(scenes.map((s) => s.v || ''))}${scenes.map((s) => (s.v?.month ? s.v.books.map((_, i) => s.v.month(i)).join('') : '')).join('')}`;
  const fonts = [[400, ROUND], [700, ROUND], [800, ROUND], [600, SERIF], [700, SERIF]].map(([w, f]) => document.fonts.load(`${w} 40px ${f}`, words));
  const [mark, face, eyes, mouth, room, pic] = await Promise.all([
    load('assets/brand/logo-mark.svg'), load(`${dir}/base.webp`), load(`${dir}/eyes-closed.png`), load(`${dir}/mouth-open.png`), load(`${dir}/background.jpg`), load(pictureUrl),
    ...[...books].map(async (b) => covers.set(b.cover, await load(urlOf(b)))),
    Promise.race([Promise.all(fonts).catch(() => {}), new Promise((r) => setTimeout(r, 8000))]),
  ]);
  URL.revokeObjectURL(pictureUrl);
  return { mark, face, eyes, mouth, room, picture: pic, cover: (b) => covers.get(b.cover) };
}

// ---------------------------------------------------------------- encoding
const VIDEO = { width: W, height: H, framerate: FPS, bitrate: 6_000_000, latencyMode: 'realtime', avc: { format: 'avc' } };
async function videoConfig() {
  // Baseline first: its frames are stored in the order they are shown.
  for (const codec of ['avc1.42E028', 'avc1.420028', 'avc1.4D0028', 'avc1.640028']) {
    const config = { ...VIDEO, codec };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch {}
  }
  return null;
}
export const canMakeVideo = async () => 'VideoEncoder' in window && 'roundRect' in CanvasRenderingContext2D.prototype && Boolean(await videoConfig());

async function encodeSound(buffer) {
  const rate = buffer.sampleRate;
  const mono = buffer.getChannelData(0);
  const config = { codec: 'mp4a.40.2', sampleRate: rate, numberOfChannels: 2, bitrate: 128000 };
  try {
    if ('AudioEncoder' in window && (await AudioEncoder.isConfigSupported(config)).supported) {
      const packets = [];
      let failed = null;
      const enc = new AudioEncoder({
        output(chunk) {
          const d = new Uint8Array(chunk.byteLength);
          chunk.copyTo(d);
          packets.push(d);
        },
        error(e) { failed = e; },
      });
      enc.configure(config);
      for (let i = 0; i < mono.length; i += 9600) {
        const part = mono.subarray(i, i + 9600);
        const both = new Float32Array(part.length * 2);
        both.set(part);
        both.set(part, part.length);
        const a = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: part.length, numberOfChannels: 2, timestamp: Math.round((i / rate) * 1e6), data: both });
        enc.encode(a);
        a.close();
      }
      await enc.flush();
      enc.close();
      // What the sound is (AAC-LC, 48 kHz, stereo) is written out here: Safari describes it in
      // another form than Chrome, and a file made from that plays without sound.
      if (!failed && packets.length) return { rate, channels: 2, asc: Uint8Array.of(0x11, 0x90), packets };
    }
  } catch (err) { console.warn('recap video: AAC', err); }
  const pcm = new DataView(new ArrayBuffer(mono.length * 2));
  mono.forEach((s, i) => pcm.setInt16(i * 2, clamp(s, -1, 1) * 32767, true));
  return { rate, channels: 1, pcm: new Uint8Array(pcm.buffer) };
}
const bytes = (d) => new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));

// Lets the page breathe; unlike a timer, it isn't slowed down in a tab behind others.
const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

// scenes: from recap.js; picture: the last scene's PNG; onProgress(0–1); signal: to stop.
// → Blob (video/mp4, or video/quicktime where AAC can't be made)
export async function recapVideo({ scenes, urlOf, picture, onProgress, signal }) {
  const config = await videoConfig();
  if (!config) throw new Error('unsupported');
  const art = await gather(scenes, urlOf, picture);
  signal.throwIfAborted();
  const c = canvas(W, H);
  const g = c.getContext('2d', { alpha: false });

  const list = [];
  const plucks = [];
  let total = 0;
  for (const s of scenes) {
    const secs = s.secs || END_SECS;
    (s.v?.plucks || []).forEach(([at, i]) => plucks.push([total + at, i]));
    list.push({ ...s, from: total, secs });
    total += secs;
  }
  const count = Math.round(total * FPS);
  const sound = await encodeSound(await renderMusic(count / FPS, plucks));
  signal.throwIfAborted();

  const frames = [];
  let avcC = null;
  let failed = null;
  let lastTime = -1;
  const enc = new VideoEncoder({
    output(chunk, meta) {
      if (chunk.timestamp <= lastTime) failed ||= new Error('frame order');
      lastTime = chunk.timestamp;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({ data, key: chunk.type === 'key' });
      const desc = meta?.decoderConfig?.description;
      if (desc && !avcC) avcC = bytes(desc);
    },
    error(e) { failed = e; },
  });
  try {
    enc.configure(config);
    let at = -1;
    let draw = null;
    for (let f = 0; f < count; f++) {
      const now = f / FPS;
      while (at + 1 < list.length && now >= list[at + 1].from - 1e-6) { at++; draw = null; }
      const s = list[at];
      g.save();
      draw ||= SCENES[s.kind](g, s.v, art);
      const t = now - s.from;
      g.fillStyle = BACK[s.bg](g);
      g.fillRect(0, 0, W, H);
      draw(t);
      g.restore();
      if (t < 0.5) { g.fillStyle = `rgba(2,30,40,${1 - t / 0.5})`; g.fillRect(0, 0, W, H); }
      const frame = new VideoFrame(c, { timestamp: Math.round(now * 1e6), duration: Math.round(1e6 / FPS) });
      enc.encode(frame, { keyFrame: f % (FPS * 2) === 0 });
      frame.close();
      while (enc.encodeQueueSize > 4 && !failed) await new Promise((r) => { enc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 40); });
      if (f % 4 === 0) { onProgress(f / count); await breathe(); }
      if (failed) throw failed;
      signal.throwIfAborted();
    }
    await enc.flush();
    if (failed) throw failed;
    if (!avcC || frames.length !== count) throw new Error(`frames ${frames.length}/${count}`);
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
  onProgress(1);
  return movie({ width: W, height: H, fps: FPS, frames, avcC, sound });
}
