// 振り返りムービー (#/recap): an animated look back at the books finished in a year (this
// year so far, the last 12 months, or an earlier year), made from what the app already
// keeps: covers, finish dates, stars, the learner's own notes, talks and words. It can be
// made at any time; nothing is sent anywhere and no AI is used.

import { $, $$, esc, toast, today, localDate, formatDate } from './util.js';
import { data, updateBook } from './store.js';
import { cacheCover } from './covers.js';
import { AVATARS, avatarKey, avatarHTML } from './avatars.js';
import { startMusic } from './recapmusic.js';
import { recapPicture } from './recappicture.js';

// ---------------------------------------------------------------- what to look back on
const finished = () => data.books.filter((b) => b.status === 'finished');

// Periods that can be chosen: this year so far, the last 12 months, earlier years with
// something in them.
function periods() {
  const now = today();
  const year = +now.slice(0, 4);
  const years = new Set([...finished().map((b) => b.finishDate), ...data.talks.map((t) => t.date)]
    .map((d) => +(d || '').slice(0, 4)).filter((y) => y && y < year));
  return [
    { key: String(year), tab: '今年', label: `${year}年`, from: `${year}-01-01`, to: now, ongoing: true, title: `${year}年、ここまでの` },
    { key: '12m', tab: '直近の1年間', label: 'この1年', from: localDate(new Date(year - 1, now.slice(5, 7) - 1, +now.slice(8) + 1)), to: now, ongoing: true, title: 'この1年間の' },
    ...[...years].sort((a, b) => b - a).map((y) => ({ key: String(y), tab: `${y}年`, label: `${y}年`, from: `${y}-01-01`, to: `${y}-12-31`, title: `${y}年の` })),
  ];
}

export function collect(p) {
  const within = (d) => d && d >= p.from && d <= p.to;
  const books = finished().filter((b) => within(b.finishDate)).sort((a, b) => a.finishDate.localeCompare(b.finishDate));
  const talks = data.talks.filter((t) => within(t.date));
  const words = data.vocab.filter((v) => v.createdAt && within(localDate(new Date(v.createdAt))));
  const minutes = Math.round(talks.reduce((n, t) => n + (t.durationSec || 0), 0) / 60);
  const count = (list) => Object.entries(list.reduce((n, k) => ({ ...n, [k]: (n[k] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0];
  const partner = count(talks.map((t) => Object.keys(AVATARS).find((k) => AVATARS[k].name === t.avatarName)).filter(Boolean));
  const month = count(books.map((b) => b.finishDate.slice(0, 7)));
  // The best loved: 4 stars or more, at most 3, shown in the order they were read.
  const loved = [...books].filter((b) => b.rating >= 4).sort((a, b) => b.rating - a.rating || Boolean(b.memo) - Boolean(a.memo)).slice(0, 3)
    .sort((a, b) => a.finishDate.localeCompare(b.finishDate));
  return { period: p, books, talks, words, minutes, partner, month, loved };
}
const hasAny = (d) => d.books.length || d.talks.length || d.words.length;

// ---------------------------------------------------------------- the page
export function renderRecap(el, [param]) {
  const list = periods();
  let chosen = list.find((p) => p.key === param)
    || [list[0], list[1], ...list.slice(2)].find((p) => collect(p).books.length)
    || list.find((p) => hasAny(collect(p))) || list[0];
  let close = null;
  let gone = false;

  const draw = () => {
    const d = collect(chosen);
    const undated = finished().filter((b) => !b.finishDate);
    el.innerHTML = `
      <a class="btn recap-back" href="#/books">← 本棚に戻る</a>
      <section class="hero">
        <div>
          <h1>Reading Recap</h1>
          <p class="tagline">読んだ本を、ムービーで振り返ろう。</p>
          <p class="muted">いつでも、何度でも作れます。</p>
        </div>
      </section>
      <div class="card recap-setup">
        <div class="seg recap-periods" role="group" aria-label="振り返る期間">
          ${list.map((p) => `<button data-p="${p.key}" class="${p === chosen ? 'on' : ''}" aria-pressed="${p === chosen}">${p.tab}</button>`).join('')}
        </div>
        <p class="mini muted">${formatDate(chosen.from)} 〜 ${formatDate(chosen.to)}</p>
        ${hasAny(d) ? `
        <p class="recap-sum"><span>📚 <strong>${d.books.length}</strong> 冊</span><span>🎙️ トーク <strong>${d.talks.length}</strong> 回</span><span>🗂️ 単語 <strong>${d.words.length}</strong></span></p>
        ${d.books.length ? `<div class="recap-strip">${d.books.map((b) => `<span data-cover-of="${b.id}">${coverHTML(b)}</span>`).join('')}</div>` : '<p class="mini muted">この期間に読み終えた本はまだありません。トークと単語で振り返ります。</p>'}
        <div class="rc-row"><button class="btn btn-primary btn-lg" id="play">▶ ムービーを見る</button><button class="btn btn-lg" id="make">🎞️ 動画ファイルを作る</button></div>
        <p class="mini muted">音楽が流れます。画面の右を押すと次へ、左を押すと前に戻ります。</p>`
        : '<p class="empty">この期間の記録はまだありません。本を「読了」にすると、ここで振り返れます。</p>'}
      </div>
      ${undated.length ? `
      <div class="card recap-undated">
        <h2>読了日のない本</h2>
        <p class="mini muted">読了日を入れると、その年の振り返りに入ります。だいたいの日付で大丈夫です。</p>
        ${undated.map((b) => `<label><span>${esc(b.title)}</span><input type="date" max="${today()}" data-date="${b.id}"></label>`).join('')}
      </div>` : ''}
      <p class="mini muted">本は読了日で選ばれます。日付を直すときは<a href="#/books">本棚</a>で本を開き、「編集」から変えられます。</p>`;
    $$('[data-p]', el).forEach((b) => (b.onclick = () => { chosen = list.find((p) => p.key === b.dataset.p); draw(); }));
    $$('[data-date]', el).forEach((i) => (i.onchange = () => {
      if (!i.value || i.value > today()) return;
      updateBook(i.dataset.date, { finishDate: i.value });
      toast('読了日を保存しました', 'success');
      // Its year may be a new one to choose.
      for (const p of periods()) if (!list.some((x) => x.key === p.key)) list.push(p);
      draw();
    }));
    const make = () => { close = openMaker(d, () => { close = null; $('#make', el)?.focus(); }); };
    if ($('#make', el)) $('#make', el).onclick = make;
    const play = $('#play', el);
    if (play) play.onclick = async () => {
      play.disabled = true;
      play.textContent = '準備しています…';
      const music = startMusic(); // made in the tap: phones only allow sound that starts there
      await Promise.race([loadCoverUrls(d.books), new Promise((r) => setTimeout(r, 5000))]);
      if (gone) { music.stop(); return; }
      close = openPlayer(d, music, (video) => { close = null; draw(); if (video) $('#make', el)?.click(); else $('#play', el)?.focus(); });
    };
    loadCoverUrls(d.books).then(() => $$('[data-cover-of]', el).forEach((s) => {
      const b = d.books.find((x) => x.id === s.dataset.coverOf);
      if (b && urls.has(b.cover)) s.innerHTML = coverHTML(b);
    }));
  };
  draw();
  return () => { gone = true; close?.(); };
}

// Covers as addresses on this device (they show at once and can go in the picture).
const urls = new Map(); // book.cover → data: or blob: URL
async function loadCoverUrls(books) {
  await Promise.all(books.map(async (b) => {
    if (!b.cover || urls.has(b.cover)) return;
    const url = /^(data|blob):/.test(b.cover) ? b.cover : await cacheCover(b.cover);
    if (url) urls.set(b.cover, url);
  }));
}
const hue = (s = '') => [...s].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
// A cover, drawn over a plain one with the title (seen when there is no picture).
function coverHTML(b) {
  const src = urls.get(b.cover) || (/^(https?|data|blob):/.test(b.cover || '') ? b.cover : '');
  return `<span class="rc-cover" style="--h:${hue(b.title)}"><b>${esc(b.title)}</b>${src ? `<img src="${esc(src)}" alt="" onerror="this.remove()">` : ''}</span>`;
}

// ---------------------------------------------------------------- scenes
// Each: { kind, bg, secs (none: stays), html, update(t, root, music) — t: seconds since it
// began — and v: the same words and times for the video file (recapvideo.js) }
function buildScenes(d) {
  const { period, books, talks, words, minutes, loved } = d;
  const n = books.length;
  const scenes = [];

  const journey = n ? '読書の旅' : '英語の旅';
  const dates = `${formatDate(period.from)} – ${formatDate(period.to)}`;
  scenes.push({
    kind: 'open',
    v: { title: [period.title, journey], dates },
    bg: 'night',
    secs: 5,
    html: `
      <div class="rc-open">
        <div class="rc-book3d" aria-hidden="true"><i class="rc-page"></i><i class="rc-page"></i><i class="rc-page"></i><i class="rc-front"></i></div>
        <div class="rc-stars" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="left:${(i * 37) % 97}%;top:${(i * 23) % 60}%;animation-delay:${(i % 7) * 0.3}s"></i>`).join('')}</div>
        <p class="rc-kicker rc-in" style="--d:1.3s">My Reading Journey</p>
        <h2 class="rc-title rc-in" style="--d:1.7s">${esc(period.title)}<br>${journey}</h2>
        <p class="rc-sub rc-in" style="--d:2.5s">${dates}</p>
      </div>`,
  });

  if (n) {
    const gap = n <= 12 ? 0.85 : Math.max(0.16, 10.5 / n);
    const start = 1.2;
    let shown = -1;
    const month = (i) => {
      const [y, m] = books[i].finishDate.split('-').map(Number);
      return period.key === '12m' ? `${y}年${m}月` : `${m}月`;
    };
    scenes.push({
      kind: 'shelf',
      v: { books, start, gap, month, plucks: books.map((_, i) => [start + gap * i, i]) },
      bg: 'shelf',
      secs: start + gap * n + 2.2,
      html: `
        <div class="rc-shelf">
          <p class="rc-month" aria-live="off">&nbsp;</p>
          <div class="rc-grid">
            ${books.map((b, i) => `<span class="rc-slot" style="--d:${(start + gap * i).toFixed(2)}s">${coverHTML(b)}</span>`).join('')}
          </div>
          <p class="rc-now">&nbsp;</p>
        </div>`,
      begin() { shown = -1; },
      update(t, root, music) {
        const i = Math.min(n - 1, Math.floor((t - start) / gap));
        if (i === shown || i < 0) return;
        shown = i;
        music.pluck(i);
        $('.rc-month', root).textContent = month(i);
        $('.rc-now', root).textContent = books[i].title;
      },
    });
  }

  const lovedText = (b, i) => ({ book: b, kicker: i ? 'この本も、大切な1冊' : 'とくに心に残った本', memoLabel: 'あなたのメモ', memo: b.memo && excerpt(b.memo, 70), read: `${formatDate(b.finishDate)} 読了` });
  loved.map(lovedText).forEach((v) => { const b = v.book; scenes.push({
    kind: 'loved',
    v,
    bg: 'loved',
    secs: b.memo ? 6 : 4.4,
    html: `
      <div class="rc-loved">
        <div class="rc-blur" aria-hidden="true">${coverHTML(b)}</div>
        <p class="rc-kicker rc-in" style="--d:.2s">${v.kicker}</p>
        <div class="rc-big rc-in" style="--d:.4s">${coverHTML(b)}</div>
        <h2 class="rc-booktitle rc-in" style="--d:.9s">${esc(b.title)}</h2>
        <p class="rc-rate" aria-label="★${b.rating}">${Array.from({ length: b.rating }, (_, k) => `<i style="--d:${1.2 + k * 0.14}s">★</i>`).join('')}</p>
        ${b.memo ? `<blockquote class="rc-memo rc-in" style="--d:2.1s"><small>${v.memoLabel}</small>${esc(v.memo)}</blockquote>` : `<p class="rc-sub rc-in" style="--d:2s">${v.read}</p>`}
      </div>`,
  }); });

  if (n) {
    const start = 0.6;
    const gap = Math.min(0.4, 3.2 / n);
    let count = -1;
    const [bestMonth, bestCount] = d.month || [];
    const before = period.ongoing ? 'ここまでに読んだ本は…' : '読み終えた本は…';
    const cheer = n === 1 ? '1冊を、最後まで読みきった！' : n < 5 ? `${n}つの物語を、最後まで！` : 'こんなに読んだんだ！';
    const most = bestCount >= 2 && n > bestCount ? `いちばん読んだのは ${+bestMonth.slice(5)}月（${bestCount}冊）` : '';
    scenes.push({
      kind: 'count',
      v: { books, start, gap, before, cheer, most, plucks: books.map((_, i) => [start + 0.35 + gap * i, i + 1]) },
      bg: 'sun',
      secs: start + gap * n + 4,
      html: `
        <div class="rc-count">
          <p class="rc-sub rc-in" style="--d:.1s">${before}</p>
          <p class="rc-number"><b>0</b><span>冊</span></p>
          <p class="rc-cheer rc-in" style="--d:${start + gap * n + 0.4}s">${cheer}</p>
          ${most ? `<p class="rc-sub rc-in" style="--d:${start + gap * n + 1.3}s">${most}</p>` : ''}
          <div class="rc-stack" style="--n:${n}">
            ${books.map((b, i) => `<span style="--h:${hue(b.title)};--w:${72 + (hue(b.title) % 24)}%;--x:${(hue(b.title) % 9) - 4}%;--d:${(start + gap * i).toFixed(2)}s">${n <= 16 ? esc(b.title) : ''}</span>`).join('')}
          </div>
        </div>`,
      begin() { count = -1; },
      update(t, root, music) {
        const c = Math.max(0, Math.min(n, Math.floor((t - start - 0.35) / gap) + 1));
        if (c === count) return;
        count = c;
        if (c) music.pluck(c);
        $('.rc-number b', root).textContent = c;
      },
    });
  }

  if (talks.length || words.length) {
    const terms = [...new Set(words.map((w) => w.term))].filter((t) => t.length <= 22).slice(0, 12);
    const rows = [
      talks.length && ['🎙️', talks.length, '回', '英語で本の話をした'],
      minutes && ['⏱️', minutes, '分', '英語を話した・聞いた'],
      words.length && ['🗂️', words.length, '', '新しく出会った言葉'],
    ].filter(Boolean);
    const kicker = n ? '読むだけじゃない' : 'この期間のがんばり';
    scenes.push({
      kind: 'stats',
      v: { kicker, rows, terms },
      bg: 'night',
      secs: 4.5 + rows.length * 0.7,
      html: `
        <div class="rc-stats">
          <p class="rc-kicker rc-in" style="--d:.1s">${kicker}</p>
          ${rows.map(([icon, num, unit, label], i) => `
          <div class="rc-stat rc-in" style="--d:${0.5 + i * 0.7}s"><span>${icon}</span><p><b data-to="${num}" data-at="${0.5 + i * 0.7}">0</b>${unit}</p><small>${label}</small></div>`).join('')}
          <div class="rc-terms">${terms.map((t, i) => `<i style="--d:${(1.6 + i * 0.22).toFixed(2)}s">${esc(t)}</i>`).join('')}</div>
        </div>`,
      update(t, root) {
        $$('[data-to]', root).forEach((b) => {
          const k = Math.max(0, Math.min(1, (t - b.dataset.at) / 1.1));
          b.textContent = Math.round(b.dataset.to * (1 - (1 - k) ** 3));
        });
      },
    });
  }

  const who = avatarKey(d.partner?.[0] || data.settings.avatar);
  const lines = praise(d, who);
  const at = [0.9, 2.9, 5.6];
  // The mouth moves while a line appears.
  const talking = (t) => at.some((a, i) => t > a && t < a + 0.5 + lines[i][0].length * 0.035) && Math.sin(t * 17) + Math.sin(t * 7.3) > 0;
  scenes.push({
    kind: 'praise',
    v: { who, lines, at, talking },
    bg: 'party',
    secs: 10.5,
    html: `
      <div class="rc-praise">
        <div class="rc-confetti" aria-hidden="true">${Array.from({ length: 36 }, (_, i) => `<i style="left:${(i * 29) % 100}%;--h:${[45, 195, 12, 150, 280][i % 5]};--d:${((i * 7) % 30) / 10}s;--t:${3 + (i % 5) * 0.5}s"></i>`).join('')}</div>
        <div class="rc-avatar rc-in" style="--d:.1s">${avatarHTML(who)}</div>
        <div class="rc-bubble">
          <b>${AVATARS[who].name}</b>
          ${lines.map(([en, ja], i) => `<p class="rc-in" style="--d:${at[i]}s"><span lang="en">${esc(en)}</span><small>${esc(ja)}</small></p>`).join('')}
        </div>
      </div>`,
    update(t, root) { $('.av', root)?.classList.toggle('mouth-open', talking(t)); },
  });

  scenes.push({
    kind: 'end',
    bg: 'night',
    last: true,
    html: `
      <div class="rc-end">
        <img class="rc-picture rc-in" style="--d:.1s" alt="${esc(period.label)}の振り返りの画像">
        <div class="rc-actions rc-in" style="--d:.6s">
          <button class="btn btn-primary" data-save disabled>画像を保存・シェア</button>
          <button class="btn" data-video>🎞️ 動画で保存</button>
          <button class="btn" data-again>↻ もう一度見る</button>
          <button class="btn" data-close>閉じる</button>
        </div>
      </div>`,
  });
  return scenes;
}

const excerpt = (s, max) => { const t = [...String(s).replace(/\s+/g, ' ').trim()]; return t.length > max ? `${t.slice(0, max).join('')}…` : t.join(''); };

// Makes the shelf's covers as large as they can be with all of them on the screen.
function fitShelf(root) {
  const grid = $('.rc-grid', root);
  if (!grid) return;
  const n = grid.children.length;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
  let best = 0;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    best = Math.max(best, Math.min((grid.clientWidth - gap * (cols - 1)) / cols, (grid.clientHeight - gap * (rows - 1)) / rows / 1.5));
  }
  grid.style.setProperty('--w', `${Math.floor(best * 10) / 10 - 0.5}px`);
}

// What the avatar says: [English, Japanese] × 3.
function praise(d, who) {
  const name = d.plain ? '' : data.settings.userName;
  const n = d.books.length;
  const second = n === 0 ? ['You kept showing up and using your English. That matters.', '英語を使い続けたこと、それがすごいんです。']
    : n === 1 ? ['You read a whole book, right to the last page. That takes patience.', '1冊を最後のページまで。根気がいることです。']
      : n < 6 ? [`${n} books, from the first page to the last. Be proud of that.`, `${n}冊も、最初のページから最後まで。誇っていいことです。`]
        : [`${n} books! Think of all those hours you spent with a story.`, `${n}冊も！物語と過ごした時間を思い出してみて。`];
  const closing = {
    emma: ['Well done. Honestly, I mean it.', '本当によく頑張ったね。心からそう思うよ。'],
    oliver: ["Take a moment to enjoy it. You've earned it.", 'ゆっくり味わって。あなたが頑張った証だから。'],
    noah: ['Good on you! That was a great effort.', 'やったね！すばらしい頑張りだったよ。'],
    chloe: ["You did it! I can't wait to see which story finds you next.", 'やったね！次はどんな物語に出会うのか、楽しみ！'],
  };
  return [[`${name ? `${name}, l` : 'L'}ook how far you've come!`, `${name ? `${name}さん、` : ''}こんなに進んできたんだね！`], second, closing[who] || closing.emma];
}

// Phones: the share sheet (save to photos, or send to an app). Else a download → true.
async function saveFile(blob, url, name) {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return false; } catch (err) { if (err.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  return true;
}

// ---------------------------------------------------------------- the video file
function openMaker(d, onClose) {
  const box = document.createElement('div');
  box.className = 'rc rc-maker';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '動画ファイルを作る');
  box.tabIndex = -1;
  document.body.appendChild(box);
  document.body.classList.add('rc-lock');
  const name = data.settings.userName;
  const memos = d.loved.some((b) => b.memo);
  const personal = [name && 'お名前', memos && '本のメモ'].filter(Boolean).join('と');
  let plain = false;
  let stop = null;
  let url = '';
  let lock = null;
  let closed = false;

  function ask(message = '') {
    box.innerHTML = `
      <div class="card">
        <h2>🎞️ 動画ファイルを作る</h2>
        ${message ? `<p class="rc-failed" role="alert">${message}</p>` : ''}
        <p>${esc(d.period.label)}の振り返りを、音楽つきの縦長の動画にします。この端末の中で作るので、どこにも送られません。</p>
        ${personal ? `<label class="rc-plain"><input type="checkbox" ${plain ? '' : 'checked'}> ${personal}も動画に入れる</label>
        <p class="mini muted">SNSなどで人に見せるときは、外しておくと安心です。</p>` : ''}
        <div class="rc-row"><button class="btn btn-primary" data-go>作る</button><button class="btn" data-x>やめる</button></div>
      </div>`;
    $('[data-go]', box).onclick = () => { plain = Boolean(personal) && !$('.rc-plain input', box).checked; run(); };
    $('[data-x]', box).onclick = close;
    box.focus();
  }
  async function run() {
    const mine = new AbortController();
    stop = mine;
    box.innerHTML = `
      <div class="card">
        <h2>動画を作っています…</h2>
        <progress max="1" value="0" aria-label="進みぐあい"></progress>
        <p class="rc-pct" aria-live="off">準備しています</p>
        <p class="mini muted">できあがるまで、この画面を開いたままにしてください。</p>
        <div class="rc-row"><button class="btn" data-x>やめる</button></div>
      </div>`;
    $('[data-x]', box).onclick = close;
    navigator.wakeLock?.request('screen').then((l) => { if (closed || stop !== mine) l.release(); else lock = l; }).catch(() => {});
    try {
      const { canMakeVideo, recapVideo } = await import('./recapvideo.js');
      if (!(await canMakeVideo())) { ask('お使いのブラウザでは動画を作れません。iPhone・iPad は iOS 16.4 以降の Safari、パソコンは最新の Chrome か Safari、Edge でお試しください。'); return; }
      const shown = plain ? { ...d, plain: true, loved: d.loved.map((b) => ({ ...b, memo: '' })) } : d;
      await Promise.race([loadCoverUrls(d.books), new Promise((r) => setTimeout(r, 15000))]);
      const urlOf = (b) => urls.get(b.cover);
      const blob = await recapVideo({
        scenes: buildScenes(shown),
        urlOf,
        picture: await recapPicture(d, urlOf),
        signal: mine.signal,
        onProgress(k) {
          if (mine.signal.aborted) return;
          $('progress', box).value = k;
          $('.rc-pct', box).textContent = `${Math.floor(k * 100)}%`;
        },
      });
      if (!mine.signal.aborted) done(blob);
    } catch (err) {
      if (mine.signal.aborted) return;
      console.warn('recap video', err);
      ask('動画を作れませんでした。ほかのアプリやタブを閉じてから、もう一度お試しください。');
    } finally {
      lock?.release().catch(() => {});
      lock = null;
      stop = null;
    }
  }
  function done(blob) {
    url = URL.createObjectURL(blob);
    const file = `yosho-talk-${d.period.key}.${blob.type === 'video/mp4' ? 'mp4' : 'mov'}`;
    box.innerHTML = `
      <div class="card">
        <h2>動画ができました</h2>
        <video src="${url}#t=3.5" controls playsinline preload="auto"></video>
        <div class="rc-row"><button class="btn btn-primary" data-save>保存・シェア</button><button class="btn" data-x>閉じる</button></div>
        <p class="mini muted">${Math.max(1, Math.round(blob.size / 1e6))}MB ・ 閉じると消えるので、先に保存してください。</p>
      </div>`;
    $('[data-save]', box).onclick = async () => { if (await saveFile(blob, url, file)) toast('動画を保存しました', 'success'); };
    $('[data-x]', box).onclick = close;
    $('[data-save]', box).focus();
  }
  function close() {
    if (closed) return;
    closed = true;
    stop?.abort();
    document.removeEventListener('keydown', onKey);
    document.body.classList.remove('rc-lock');
    box.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000); // a download may still read it
    onClose();
  }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ask();
  return close;
}

// ---------------------------------------------------------------- player
function openPlayer(d, music, onClose) {
  const scenes = buildScenes(d);
  const box = document.createElement('div');
  box.className = 'rc';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '振り返りムービー');
  box.tabIndex = -1;
  box.innerHTML = `
    <div class="rc-frame">
      <div class="rc-stage"></div>
      <div class="rc-bars" aria-hidden="true">${scenes.map(() => '<i><b></b></i>').join('')}</div>
      <div class="rc-tools">
        <button data-pause aria-label="一時停止">⏸</button>
        <button data-mute aria-label="音を消す">🔊</button>
        <button data-x aria-label="閉じる">✕</button>
      </div>
    </div>`;
  document.body.appendChild(box);
  document.body.classList.add('rc-lock');
  const stage = $('.rc-stage', box);
  const bars = $$('.rc-bars b', box);

  let at = -1;
  let t = 0;
  let last = 0;
  let paused = false;
  let muted = false;
  let raf = 0;
  let picture = null; // { blob, url }
  let closed = false;
  recapPicture(d, (b) => urls.get(b.cover)).then((blob) => {
    if (closed) return;
    picture = { blob, url: URL.createObjectURL(blob) };
    showPicture();
  }).catch((err) => { console.warn('recap picture', err); });

  function showPicture() {
    const img = $('.rc-picture', stage);
    if (!img || !picture) return;
    img.src = picture.url;
    $('[data-save]', stage).disabled = false;
  }

  function go(i) {
    at = Math.max(0, Math.min(scenes.length - 1, i));
    t = 0;
    const s = scenes[at];
    s.begin?.();
    stage.innerHTML = `<section class="rc-scene rc-bg-${s.bg}">${s.html}</section>`;
    fitShelf(stage);
    bars.forEach((b, k) => (b.style.transform = `scaleX(${k < at || (k === at && s.last) ? 1 : 0})`));
    if (s.last) {
      showPicture();
      $('[data-save]', stage).onclick = save;
      $('[data-video]', stage).onclick = () => close(true);
      $('[data-again]', stage).onclick = () => { setPaused(false); go(0); };
      $('[data-close]', stage).onclick = () => close();
    }
  }
  function frame(now) {
    const dt = Math.min(1, Math.max(0, now - last) / 1000); // (keeps up with the CSS animations)
    last = now;
    const s = scenes[at];
    if (!paused) {
      t += dt;
      s.update?.(t, stage, music);
      if (s.secs) {
        bars[at].style.transform = `scaleX(${Math.min(1, t / s.secs)})`;
        if (t >= s.secs) go(at + 1);
      }
    }
    raf = requestAnimationFrame(frame);
  }
  function setPaused(on) {
    paused = on;
    box.classList.toggle('paused', on);
    const b = $('[data-pause]', box);
    b.textContent = on ? '▶' : '⏸';
    b.setAttribute('aria-label', on ? '再生' : '一時停止');
    if (on) music.pause(); else music.resume();
  }
  async function save() {
    if (!picture) return;
    if (await saveFile(picture.blob, picture.url, `yosho-talk-${d.period.key}.png`)) toast('画像を保存しました', 'success');
  }
  function close(video = false) { // video: go on to make the video file
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    music.stop();
    document.removeEventListener('visibilitychange', onHide);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    document.body.classList.remove('rc-lock');
    box.remove();
    if (picture) setTimeout(() => URL.revokeObjectURL(picture.url), 30000); // a download may still read it
    onClose(video === true);
  }
  const onHide = () => { if (document.hidden) setPaused(true); };
  const onResize = () => fitShelf(stage); // (a phone or tablet turned round)
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight' && !scenes[at].last) { setPaused(false); go(at + 1); }
    else if (e.key === 'ArrowLeft') { setPaused(false); go(at - 1); }
    else if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); setPaused(!paused); }
  };
  document.addEventListener('visibilitychange', onHide);
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  $('[data-pause]', box).onclick = () => setPaused(!paused);
  $('[data-mute]', box).onclick = (e) => {
    muted = !muted;
    music.mute(muted);
    e.currentTarget.textContent = muted ? '🔇' : '🔊';
    e.currentTarget.setAttribute('aria-label', muted ? '音を出す' : '音を消す');
  };
  $('[data-x]', box).onclick = close;
  // Tap: the left third goes back, the rest goes on (not on the last scene's buttons).
  stage.onclick = (e) => {
    if (e.target.closest('button')) return;
    const r = stage.getBoundingClientRect();
    const back = e.clientX - r.left < r.width / 3;
    if (!back && scenes[at].last) return;
    setPaused(false);
    go(at + (back ? -1 : 1));
  };
  go(0);
  box.focus();
  raf = requestAnimationFrame((now) => { last = now; frame(now); });
  return close;
}
