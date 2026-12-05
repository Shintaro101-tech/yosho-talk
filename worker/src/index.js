// 洋書トーク API relay (Cloudflare Worker)
//
// Holds the OpenAI API key so the browser never sees it.
// Callers are either app accounts (Supabase login: "Authorization: Bearer <token>"),
// whose monthly use is limited by their plan, or the owner with the passcode.
//   GET  /check          -> passcode check
//   GET  /me             -> the account's plan and this month's usage
//   POST /redeem         -> { code }: an invite code turns a new account into a trial
//   POST /usage/talk     -> { seconds }: talk time, reported by the app every minute
//   POST /account/delete -> deletes the account and all its data
//   POST /live/sessions  -> OpenAI POST /v1/live/sessions (GPT-Live WebRTC SDP exchange)
//   POST /responses      -> OpenAI POST /v1/responses   ({ kind }: dict | ask | feedback | visual)
//   POST /voices         -> OpenAI POST /v1/audio/voices (prompt-to-voice: create a custom voice)
//   GET  /cover?isbn=…   -> a Japanese book's cover image (no passcode; images only)
//   POST /images         -> Pixabay image search for the dictionary ({ q } → a few pictures)
//   POST /illustrations  -> OpenAI POST /v1/images/generations ({ prompt } → { src: data URL });
//                           AI-ALT's board pictures. Owner (passcode) and admin accounts only.
//
// Only the WebRTC handshake passes through here; the voice audio itself flows
// directly between the browser and OpenAI.
//
// Secrets (wrangler secret put): OPENAI_API_KEY, PASSCODE, PIXABAY_KEY (optional),
//   SUPABASE_SERVICE_KEY, INVITE_CODE (accounts)
// Vars (wrangler.toml): ALLOWED_ORIGINS, BACKEND_MODEL, LIGHT_MODEL, SUPABASE_URL,
//   IMAGE_MODEL, IMAGE_QUALITY, TRANSCRIBE_MODEL (voice input; default gpt-transcribe),
//   LIVE_TRANSCRIBE_MODEL (live voice input; default gpt-live-transcribe)

const OPENAI = 'https://api.openai.com/v1';
const MAX_BODY = 200_000;
const MAX_AUDIO = 2_000_000; // about a minute of speech

// The jobs the app sends to /responses. Each has its own monthly limit (plans table) and
// model: feedback after a talk uses the main model, the short jobs the cheaper one.
// dict: dictionary entries, ask: the question chat, visual: photo keywords for word-book
// words (made in the background, so the learner never sees this count), book: a web
// search for a book the model may not know (new books), once per book; it is counted
// with visual (counts: the job whose limit and count it shares).
const JOBS = {
  dict: { light: true, limit: '今月の辞書の利用回数が上限に達しました' },
  ask: { light: true, limit: '今月の質問チャットの利用回数が上限に達しました' },
  feedback: { light: false, limit: '今月のフィードバックの回数が上限に達しました' },
  visual: { light: true, limit: '今月の単語の写真キーワードの作成が上限に達しました' },
  book: { light: true, counts: 'visual', webSearch: true, limit: '今月の本の情報の検索が上限に達しました' },
};
// Old app versions send only "light".
const jobOf = (body) => (JOBS[body.kind] ? body.kind : body.light ? 'dict' : 'feedback');

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const originOk = allowed.includes(origin);
    const cors = originOk
      ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Passcode, Authorization',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      }
      : { Vary: 'Origin' };

    if (req.method === 'OPTIONS') return new Response(null, { status: originOk ? 204 : 403, headers: cors });
    if (!originOk) return error(403, 'This origin is not allowed.', cors);

    // Covers: before the rate limit (a book search asks for up to 12 at once).
    const url = new URL(req.url);
    // Live voice input (a WebSocket; it signs in with its first message).
    if (url.pathname === '/transcribe/live') return liveTranscribe(req, env);
    if (req.method === 'GET' && url.pathname === '/cover') return bookCover(url.searchParams.get('isbn'), cors);

    // Requests per minute: per login (people on one school network share an IP address),
    // otherwise per IP address (this also slows down passcode guessing).
    const token = (req.headers.get('Authorization') || '').match(/^Bearer (.+)$/)?.[1];
    const limiter = token ? env.ACCOUNT_LIMITER || env.LIMITER : env.LIMITER;
    if (limiter) {
      const key = token ? `t:${(await sha256(new TextEncoder().encode(token))).slice(0, 32)}` : req.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await limiter.limit({ key });
      if (!success) return error(429, '短い時間に操作が多すぎました。1分ほど待ってからもう一度お試しください。', cors);
    }

    if (!env.PASSCODE || !env.OPENAI_API_KEY) return error(500, 'Server is not configured (missing secrets).', cors);
    const { pathname } = url;
    // Older app versions sent uncounted "so far" transcripts (partial=1): no longer taken.
    if (pathname === '/transcribe' && url.searchParams.get('partial')) return error(400, 'Partial transcripts are no longer supported.', cors);

    // Who is calling: an account (limited by its plan) or the owner (passcode, no limits).
    let account = null;
    if (token && env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY) {
      account = await loadAccount(env, token);
      if (!account) return error(401, 'ログインの有効期限が切れました。もう一度ログインしてください。', cors, 'LOGIN');
    } else if (!(await sameText(req.headers.get('X-Passcode') || '', env.PASSCODE))) {
      return error(401, 'Wrong passcode.', cors);
    }

    if (req.method === 'GET' && pathname === '/check') return json({ ok: true }, 200, cors);

    if (account) {
      if (req.method === 'GET' && pathname === '/me') return json(publicAccount(account), 200, cors);

      if (req.method === 'POST' && pathname === '/redeem') {
        const code = String((await req.json().catch(() => ({}))).code || '').trim();
        if (!env.INVITE_CODE || !code || !(await sameText(code.toLowerCase(), env.INVITE_CODE.toLowerCase()))) {
          return error(400, '招待コードが違います。', cors, 'CODE');
        }
        if (account.plan === 'free') {
          await supabase(env, `/rest/v1/profiles?id=eq.${account.id}`, { method: 'PATCH', body: JSON.stringify({ plan: 'trial' }) });
        }
        return json(publicAccount(await loadAccount(env, token)), 200, cors);
      }

      if (req.method === 'POST' && pathname === '/usage/talk') {
        // At most a little over a minute per report (the app reports every minute).
        const seconds = Math.min(75, Math.max(0, Math.round(Number((await req.json().catch(() => ({}))).seconds) || 0)));
        const usage = await addUsage(env, account, seconds);
        return json(publicAccount({ ...account, usage }), 200, cors);
      }

      if (req.method === 'POST' && pathname === '/account/delete') {
        const res = await supabase(env, `/auth/v1/admin/users/${account.id}`, { method: 'DELETE' });
        if (!res.ok) return error(502, 'アカウントを削除できませんでした。時間をおいてもう一度お試しください。', cors);
        return json({ ok: true }, 200, cors);
      }

      // Everything below uses OpenAI: check this month's allowance first.
      // (Photo searches are free, so every account may use them.)
      if (pathname === '/voices' && account.plan !== 'admin') return error(403, 'この機能は管理者だけが使えます。', cors);
      if (pathname === '/live/sessions') {
        if (account.limits.talk_minutes <= 0) return error(402, '招待コードを入力すると、トークを使えるようになります。', cors, 'PLAN');
        if (account.limits.talk_minutes * 60 - account.usage.talk_seconds < 30) return error(402, '今月のトーク時間を使い切りました。来月1日にリセットされます。', cors, 'TALK_LIMIT');
        // The app reports the talk time itself, a minute at a time (POST /usage/talk).
      } else if (req.method === 'POST' && pathname === '/transcribe') {
        // Voice input for the question chat or the dictionary: counted with that job, once
        // per recording.
        const job = url.searchParams.get('kind') === 'dict' ? 'dict' : 'ask';
        const limit = account.limits[`${job}_calls`];
        if (limit <= 0) return error(402, '招待コードを入力すると、この機能を使えるようになります。', cors, 'PLAN');
        if (account.usage[`${job}_calls`] >= limit) return error(402, `${JOBS[job].limit}。来月1日にリセットされます。`, cors, 'AI_LIMIT');
        await addUsage(env, account, 0, job);
      } else if (req.method === 'POST' && pathname === '/responses') {
        const job = jobOf(await req.clone().json().catch(() => ({})));
        const counter = JOBS[job].counts || job;
        const limit = account.limits[`${counter}_calls`];
        if (limit <= 0) return error(402, '招待コードを入力すると、この機能を使えるようになります。', cors, 'PLAN');
        if (account.usage[`${counter}_calls`] >= limit) return error(402, `${JOBS[job].limit}。来月1日にリセットされます。`, cors, 'AI_LIMIT');
        await addUsage(env, account, 0, counter);
      }
    }

    // AI illustrations for AI-ALT's board: a landscape JPEG, returned as a data URL.
    if (req.method === 'POST' && pathname === '/illustrations') {
      if (account && account.plan !== 'admin') return error(403, 'この機能は管理者だけが使えます。', cors);
      let prompt = '';
      try { prompt = String((await req.json()).prompt || '').trim().slice(0, 1000); } catch { /* checked below */ }
      if (prompt.length < 3) return error(400, 'Describe the picture.', cors);
      const upstream = await fetch(`${OPENAI}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: env.IMAGE_MODEL || 'gpt-image-2.6-flare',
          prompt: `A clear, friendly illustration for an English class of Japanese university students, shown on a classroom screen. Bright flat colours, simple shapes, easy to understand from the back of the room. No words, letters or numbers anywhere in the picture.\n\nPicture: ${prompt}`,
          size: '1536x1024',
          quality: env.IMAGE_QUALITY || 'medium',
          output_format: 'jpeg',
          output_compression: 82,
          n: 1,
        }),
      });
      if (upstream.status === 401) return error(502, 'OpenAI rejected the API key. Check OPENAI_API_KEY on the relay.', cors);
      const j = await upstream.json().catch(() => ({}));
      if (!upstream.ok) return error(upstream.status === 400 ? 400 : 502, j.error?.message || `OpenAI returned ${upstream.status}.`, cors);
      const b64 = j.data?.[0]?.b64_json;
      if (!b64) return error(502, 'No picture came back.', cors);
      return json({ src: `data:image/jpeg;base64,${b64}` }, 200, cors);
    }

    if (req.method === 'POST' && pathname === '/images') {
      if (!env.PIXABAY_KEY) return error(501, 'Image search is not set up (PIXABAY_KEY).', cors);
      let q = '';
      try { q = String((await req.json()).q || '').trim().slice(0, 100); } catch { /* checked below */ }
      if (!q) return error(400, 'Give a search word.', cors);
      const params = new URLSearchParams({ key: env.PIXABAY_KEY, q, lang: 'en', safesearch: 'true', per_page: '6', orientation: 'horizontal' });
      const upstream = await fetch(`https://pixabay.com/api/?${params}`);
      if (!upstream.ok) return error(502, `Pixabay returned ${upstream.status}.`, cors);
      const { hits = [] } = await upstream.json();
      // Only what the app shows: the picture, its Pixabay page and who made it.
      const images = hits.map((h) => ({ src: h.webformatURL, page: h.pageURL, user: h.user, tags: h.tags }));
      return json({ images }, 200, cors);
    }

    // Speech → text (voice input), Japanese or English, told apart by the model.
    if (req.method === 'POST' && pathname === '/transcribe') {
      const type = (req.headers.get('Content-Type') || '').split(';')[0].trim();
      if (!/^audio\/(webm|mp4|m4a|x-m4a|mpeg|ogg|wav|aac)$/.test(type)) return error(415, 'Send the recording as audio.', cors);
      const audio = await req.arrayBuffer();
      if (audio.byteLength < 200) return error(400, 'The recording is empty.', cors);
      if (audio.byteLength > MAX_AUDIO) return error(413, '録音が長すぎます（1分まで）。', cors);
      const ext = { webm: 'webm', ogg: 'ogg', wav: 'wav', mpeg: 'mp3' }[type.split('/')[1]] || 'm4a';
      const form = new FormData();
      form.append('file', new Blob([audio], { type }), `voice.${ext}`);
      form.append('model', env.TRANSCRIBE_MODEL || 'gpt-transcribe');
      form.append('languages[]', 'ja');
      form.append('languages[]', 'en');
      form.append('prompt', 'A Japanese learner of English asking about English words, phrases and books. They may speak Japanese, English, or Japanese with English words mixed in; write English words in English letters.');
      const upstream = await fetch(`${OPENAI}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: form,
      });
      if (upstream.status === 401) return error(502, 'OpenAI rejected the API key. Check OPENAI_API_KEY on the relay.', cors);
      const j = await upstream.json().catch(() => ({}));
      if (!upstream.ok) return error(502, j.error?.message || `OpenAI returned ${upstream.status}.`, cors);
      return json({ text: String(j.text || '').trim() }, 200, cors);
    }

    if (req.method === 'POST' && (pathname === '/live/sessions' || pathname === '/responses' || pathname === '/voices')) {
      const text = await req.text();
      if (text.length > MAX_BODY) return error(413, 'Request too large.', cors);
      let body;
      try { body = JSON.parse(text); } catch { return error(400, 'Invalid JSON.', cors); }

      // Pin the models server-side so the key can't be used for anything else.
      if (pathname === '/live/sessions') {
        if (!body.session || body.transport?.type !== 'webrtc') return error(400, 'Invalid session request.', cors);
        body.session.model = 'gpt-live-1.1';
        if (body.session.delegation?.type === 'responses') {
          body.session.delegation.responses = { ...body.session.delegation.responses, model: env.BACKEND_MODEL };
        }
      } else if (pathname === '/voices') {
        // Only prompt-generated voices, with a short name and description.
        const name = String(body.name || '').slice(0, 60);
        const prompt = String(body.prompt || '').slice(0, 2000);
        if (!name || prompt.length < 20) return error(400, 'Give a name and a voice description.', cors);
        body = { type: 'prompt', model: 'auto', name, prompt };
      } else {
        const job = JOBS[jobOf(body)];
        body = {
          model: job.light ? env.LIGHT_MODEL || 'gpt-5.4-mini' : env.BACKEND_MODEL,
          instructions: body.instructions,
          input: body.input,
          text: body.text,
          max_output_tokens: 4000,
          ...(job.webSearch && { tools: [{ type: 'web_search' }] }),
        };
      }

      const upstream = await fetch(OPENAI + (pathname === '/voices' ? '/audio/voices' : pathname), {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      // 401 from the relay means "wrong passcode" to the app, so report a bad key differently.
      if (upstream.status === 401) return error(502, 'OpenAI rejected the API key. Check OPENAI_API_KEY on the relay.', cors);
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { ...cors, 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
      });
    }

    return error(404, 'Not found.', cors);
  },
};

// Live voice input: the browser streams its microphone (PCM16, 24 kHz, base64) over a
// WebSocket; this relays it to OpenAI's realtime transcription and sends the text
// back as it comes. The first message signs in: { type: 'auth', token | passcode, kind }.
// Only audio and "end of a phrase" go up, so the key can't be used for anything else.
// An account's recording is counted once, when its first phrase is sent (nothing said:
// not counted). A session ends LIVE_SECONDS after OpenAI is connected whatever happens
// (it is paid by the minute; the app records at most a minute).
const LIVE_SECONDS = 80;
const SIGN_IN_SECONDS = 20;
const LIVE_EVENTS = new Set([
  'input_audio_buffer.committed',
  'conversation.item.input_audio_transcription.delta',
  'conversation.item.input_audio_transcription.completed',
  'conversation.item.input_audio_transcription.failed',
  'error',
]);

async function liveTranscribe(req, env) {
  if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket.', { status: 426 });
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  let upstream = null;
  let signingIn = false;
  let closed = false;
  let account = null;
  let job = 'ask';
  let counted = false;
  const tell = (obj) => { try { server.send(JSON.stringify(obj)); } catch { /* gone */ } };
  const close = (reason = '') => {
    if (closed) return;
    closed = true;
    clearTimeout(limit);
    if (reason) tell({ type: 'relay.error', message: reason });
    try { server.close(1000, 'done'); } catch { /* gone */ }
    try { upstream?.close(1000, 'done'); } catch { /* gone */ }
  };
  let limit = setTimeout(() => close('Sign-in took too long.'), SIGN_IN_SECONDS * 1000);

  server.addEventListener('close', () => close());
  server.addEventListener('message', async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return close('Invalid message.'); }
    if (upstream) {
      if (msg.type === 'input_audio_buffer.append' && typeof msg.audio === 'string' && msg.audio.length < 200_000) {
        upstream.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: msg.audio }));
      } else if (msg.type === 'input_audio_buffer.commit') {
        upstream.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
        if (account && !counted) {
          counted = true;
          await addUsage(env, account, 0, job);
        }
      }
      return;
    }
    if (signingIn || msg.type !== 'auth') return;
    signingIn = true;
    if (!env.OPENAI_API_KEY || !env.PASSCODE) return close('Server is not configured (missing secrets).');
    job = msg.kind === 'dict' ? 'dict' : 'ask';
    const token = msg.token && env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY ? String(msg.token) : '';
    // Requests per minute, as for the other routes: per login, else per IP address.
    const limiter = token ? env.ACCOUNT_LIMITER || env.LIMITER : env.LIMITER;
    if (limiter) {
      const key = token ? `t:${(await sha256(new TextEncoder().encode(token))).slice(0, 32)}` : req.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await limiter.limit({ key });
      if (!success) return close('短い時間に操作が多すぎました。1分ほど待ってからもう一度お試しください。');
    }
    if (token) {
      account = await loadAccount(env, token);
      if (!account) return close('ログインの有効期限が切れました。もう一度ログインしてください。');
      const max = account.limits[`${job}_calls`];
      if (max <= 0) return close('招待コードを入力すると、この機能を使えるようになります。');
      if (account.usage[`${job}_calls`] >= max) return close(`${JOBS[job].limit}。来月1日にリセットされます。`);
    } else if (!(await sameText(String(msg.passcode || ''), env.PASSCODE))) {
      return close('Wrong passcode.');
    }
    const res = await fetch(`${OPENAI}/realtime?intent=transcription`, {
      headers: { Upgrade: 'websocket', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    }).catch(() => null);
    if (!res?.webSocket) return close(`OpenAI did not accept the connection (${res?.status || 'network'}).`);
    if (closed) { try { res.webSocket.close(); } catch { /* gone */ } return; }
    upstream = res.webSocket;
    upstream.accept();
    clearTimeout(limit);
    limit = setTimeout(() => close(), LIVE_SECONDS * 1000);
    upstream.send(JSON.stringify({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: { model: env.LIVE_TRANSCRIBE_MODEL || 'gpt-live-transcribe', languages: ['ja', 'en'] },
            turn_detection: null,
          },
        },
      },
    }));
    upstream.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (LIVE_EVENTS.has(m.type)) tell(m);
    });
    upstream.addEventListener('close', () => close());
    upstream.addEventListener('error', () => close('The connection to OpenAI failed.'));
    tell({ type: 'relay.ready' });
  });
  return new Response(null, { status: 101, webSocket: client });
}

// A book's cover by ISBN-13, from the first source that has one: openBD, 版元ドットコム,
// then Google Books. Google answers with a grey "no image" picture instead of an error,
// so that picture is recognised by its SHA-256 and skipped.
const GOOGLE_NO_COVER = 'a9af512c1e52ed9cafd06b8f212bf13940976703ee3a38573df558e28ce31a21';

async function bookCover(isbn, cors) {
  if (!/^97[89]\d{10}$/.test(isbn || '')) return error(400, 'Give a 13-digit ISBN.', cors);
  const sources = [
    async () => (await (await fetch(`https://api.openbd.jp/v1/get?isbn=${isbn}`)).json())?.[0]?.summary?.cover,
    async () => `https://www.hanmoto.com/bd/img/${isbn}.jpg`,
    async () => `https://books.google.com/books/content?vid=ISBN${isbn}&printsec=frontcover&img=1&zoom=1`,
  ];
  for (const source of sources) {
    try {
      const src = await source();
      if (!src) continue;
      const res = await fetch(src);
      const type = res.headers.get('Content-Type') || '';
      if (!res.ok || !type.startsWith('image/')) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 1000 || (await sha256(buf)) === GOOGLE_NO_COVER) continue;
      return new Response(buf, { headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' } });
    } catch { /* try the next source */ }
  }
  return error(404, 'No cover found.', cors);
}

async function sha256(buf) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time comparison of two strings (via their SHA-256 digests).
async function sameText(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
function error(status, message, headers, code) {
  return json({ error: { message, ...(code ? { code } : {}) } }, status, headers);
}

// ---------------------------------------------------------------- accounts (Supabase)

// Calls Supabase with the service key (it can read and write every account's rows).
function supabase(env, path, init = {}) {
  const key = env.SUPABASE_SERVICE_KEY;
  return fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: {
      apikey: key,
      'Content-Type': 'application/json',
      ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), // legacy service_role key
      ...init.headers,
    },
  });
}

// This month in Japan time, e.g. "2026-10" (usage resets on the 1st, JST).
const monthJST = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);

// The signed-in account behind a login token, with its plan and this month's usage.
async function loadAccount(env, token) {
  const who = await supabase(env, '/auth/v1/user', { headers: { Authorization: `Bearer ${token}` } });
  if (!who.ok) return null;
  const { id, email } = await who.json();
  const month = monthJST();
  const [profiles, usage] = await Promise.all([
    supabase(env, `/rest/v1/profiles?id=eq.${id}&select=plan,plans(label,${LIMITS.join(',')})`).then((r) => r.json()),
    supabase(env, `/rest/v1/usage?user_id=eq.${id}&month=eq.${month}&select=${COUNTS.join(',')}`).then((r) => r.json()),
  ]);
  const p = profiles?.[0] || { plan: 'free', plans: { label: '未登録' } };
  return {
    id, email, month,
    plan: p.plan,
    label: p.plans?.label || p.plan,
    limits: Object.fromEntries(LIMITS.map((k) => [k, p.plans?.[k] ?? 0])),
    usage: counts(usage?.[0]),
  };
}

const COUNTERS = Object.keys(JOBS).filter((j) => !JOBS[j].counts);
const LIMITS = ['talk_minutes', ...COUNTERS.map((j) => `${j}_calls`)];
const COUNTS = ['talk_seconds', ...COUNTERS.map((j) => `${j}_calls`)];
const counts = (row) => Object.fromEntries(COUNTS.map((k) => [k, row?.[k] ?? 0]));

// Adds talk seconds and/or one call of a job to this month's usage.
async function addUsage(env, account, seconds, job = null) {
  const res = await supabase(env, '/rest/v1/rpc/add_usage', {
    method: 'POST',
    body: JSON.stringify({ p_user: account.id, p_month: account.month, p_seconds: seconds, p_job: job }),
  });
  const row = await res.json();
  const u = Array.isArray(row) ? row[0] : row;
  return u?.talk_seconds != null ? counts(u) : account.usage;
}

const publicAccount = (a) => ({ email: a.email, plan: a.plan, label: a.label, month: a.month, limits: a.limits, usage: a.usage });
