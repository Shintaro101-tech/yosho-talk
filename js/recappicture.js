// The picture at the end of the recap (1080×1350 PNG, for saving and sharing): every
// cover of the period, the numbers and the app's logo. It has no name or notes in it.

const W = 1080;
const H = 1350;
export const ROUND = "'M PLUS Rounded 1c', 'Hiragino Sans', sans-serif";
export const SERIF = "Fraunces, Georgia, serif";

export const load = (src) => new Promise((resolve) => {
  if (!src) { resolve(null); return; }
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});
export const hue = (s = '') => [...s].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;

// urlOf(book): its cover as a data: or blob: URL (others would lock the canvas).
export async function recapPicture(d, urlOf) {
  const { period, books, talks, words, minutes } = d;
  const head = `${period.title}${books.length ? '読書の旅' : '英語の旅'}`;
  const stats = [
    books.length && [books.length, '冊', '読み終えた本'],
    minutes ? [minutes, '分', '英語でトーク'] : talks.length && [talks.length, '回', '英語でトーク'],
    words.length && [words.length, '', '出会った言葉'],
  ].filter(Boolean);
  const all = head + stats.flat().join('') + books.map((b) => b.title).join('');
  await Promise.race([
    Promise.all([document.fonts.load(`800 60px ${ROUND}`, all), document.fonts.load(`700 80px ${SERIF}`, '0123456789')]).catch(() => {}),
    new Promise((r) => setTimeout(r, 4000)),
  ]);
  const [logo, ...covers] = await Promise.all([load('assets/brand/logo-horizontal.svg'), ...books.map((b) => load(urlOf(b)))]);

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0B4A60');
  bg.addColorStop(1, '#042A38');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  g.textAlign = 'center';
  g.fillStyle = '#F6C21C';
  g.font = `600 34px ${SERIF}`;
  g.fillText('My Reading Journey', W / 2, 92);
  g.fillStyle = '#FFF9E3';
  g.font = `800 60px ${ROUND}`;
  g.fillText(head, W / 2, 172, W - 100);

  // Covers: the number of columns that makes them largest in the space there is.
  const area = { x: 70, y: 220, w: W - 140, h: 770 };
  if (books.length) {
    const gap = books.length > 30 ? 12 : 22;
    let best = { w: 0 };
    for (let cols = 1; cols <= books.length; cols++) {
      const rows = Math.ceil(books.length / cols);
      const w = Math.min((area.w - gap * (cols - 1)) / cols, ((area.h - gap * (rows - 1)) / rows) / 1.5, 330);
      if (w > best.w) best = { w, cols, rows };
    }
    const { w, cols, rows } = best;
    const h = w * 1.5;
    const top = area.y + (area.h - rows * h - (rows - 1) * gap) / 2;
    books.forEach((b, i) => {
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? books.length - cols * row : cols;
      const x = W / 2 - (inRow * w + (inRow - 1) * gap) / 2 + (i % cols) * (w + gap);
      drawCover(g, covers[i], b, x, top + row * (h + gap), w, h);
    });
  } else {
    g.font = `260px ${ROUND}`;
    g.fillText('🎙️', W / 2, area.y + area.h / 2 + 90);
  }

  // Numbers
  stats.forEach(([num, unit, label], i) => {
    const x = (W / (stats.length + 1)) * (i + 1);
    g.fillStyle = '#F6C21C';
    g.font = `700 92px ${SERIF}`;
    const nw = g.measureText(num).width;
    g.font = `800 40px ${ROUND}`;
    const uw = unit ? g.measureText(unit).width + 8 : 0;
    g.textAlign = 'left';
    g.font = `700 92px ${SERIF}`;
    g.fillText(num, x - (nw + uw) / 2, 1110);
    g.font = `800 40px ${ROUND}`;
    g.fillText(unit, x - (nw + uw) / 2 + nw + 8, 1110);
    g.textAlign = 'center';
    g.fillStyle = '#FFF9E3';
    g.font = `500 30px ${ROUND}`;
    g.fillText(label, x, 1160);
  });

  g.fillStyle = '#F6C21C';
  g.fillRect(0, H - 130, W, 130);
  if (logo) {
    const lh = 84;
    const lw = lh * (1024 / 220);
    g.drawImage(logo, (W - lw) / 2, H - 107, lw, lh);
  }
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/png'));
}

export function drawCover(g, img, book, x, y, w, h) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.45)';
  g.shadowBlur = 18;
  g.shadowOffsetY = 8;
  g.fillStyle = `hsl(${hue(book.title)} 42% 36%)`;
  g.fillRect(x, y, w, h);
  g.restore();
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  if (img) {
    const k = Math.max(w / img.width, h / img.height);
    g.drawImage(img, x + (w - img.width * k) / 2, y + (h - img.height * k) / 2, img.width * k, img.height * k);
  } else {
    // The title, a few characters a line.
    const size = Math.max(11, w / 8.5);
    g.fillStyle = '#fff';
    g.font = `700 ${size}px ${ROUND}`;
    const lines = [''];
    for (const ch of book.title) {
      if (g.measureText(lines.at(-1) + ch).width > w * 0.84) {
        // Break at the last space, when the line has one.
        const cut = lines.at(-1).lastIndexOf(' ');
        if (cut > 0 && ch !== ' ') { const rest = lines.at(-1).slice(cut + 1); lines[lines.length - 1] = lines.at(-1).slice(0, cut); lines.push(rest); } else lines.push('');
      }
      lines[lines.length - 1] += ch;
    }
    lines.slice(0, 6).forEach((l, i, a) => g.fillText(l.trim(), x + w / 2, y + h / 2 + (i - (a.length - 1) / 2) * size * 1.3));
  }
  g.restore();
}
