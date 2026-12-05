// Voice input for a text field: 🎤 records; it stops when 🎤 is pressed again, when the
// form is sent (send / search finishes the recording first), after a few seconds of
// silence, when the app goes to the background, or after a minute. While recording,
// the button turns into a sound meter with a stop mark, and a line above or below says
// how to stop.
//
// The text comes live: the microphone is streamed (only while someone is speaking)
// through the relay to OpenAI's realtime transcription, and words appear as they are
// said. Should that fail, the recording itself (always kept as well) is transcribed
// instead: the part so far every couple of seconds, and all of it at the end. The
// models tell Japanese from English by themselves.

import { $ } from './util.js';
import { relayPost, ensurePasscode, relaySocketUrl, relaySocketAuth } from './api.js';

export const canListen = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const MAX_SECONDS = 60;
const PARTIAL_EVERY = 2500; // ms between "so far" transcripts (when not live)
const QUIET_AFTER_SPEECH = 4000; // ms of silence after speaking that ends a recording
const QUIET_AT_START = 8000; // ms of silence before anything is said
const SPEECH_LEVEL = 0.03; // loudness (0–1) that counts as speaking
const PHRASE_GAP = 600; // ms of silence that ends a phrase (sent off to be finished)
const PRE_ROLL = 300; // ms of sound kept from just before speech starts
const LIVE_RATE = 24000; // what the realtime transcription takes (PCM16 mono)
const BARS = 5;

// The button, or '' where the browser can't record.
export function voiceButtonHTML() {
  return canListen
    ? `<button type="button" class="voice-mic" aria-label="話して入力（日本語・英語）" aria-pressed="false"><span class="voice-icon">🎤</span><span class="voice-stop" aria-hidden="true"></span><span class="voice-bars" aria-hidden="true">${'<i></i>'.repeat(BARS)}</span></button>`
    : '';
}

// Wires the 🎤 inside root to field. kind: 'ask' | 'dict' (whose monthly count it uses).
// append: add to what is already typed (else replace it); oneLine: drop the full stop
// at the end (a word to look up). sendLabel: the form's button, named in the hint.
// hint: [element, 'beforebegin' | 'afterend'] — where the "recording" line goes.
// onError(message): when recording or the text fails.
// Returns { finish, cancel }: finish() ends a recording and resolves once its final
// text is in the field (at once when not recording); cancel() drops it.
export function attachVoice(root, field, { kind = 'ask', append = true, oneLine = false, sendLabel = '送信', hint, onError } = {}) {
  const mic = $('.voice-mic', root);
  let session = null; // the recording now, if any
  let pending = null; // the final text on its way
  const finish = () => (session ? session.stop(false) : pending || Promise.resolve());
  const cancel = () => { session?.stop(true); };
  if (!mic) return { finish, cancel };
  const bars = [...mic.querySelectorAll('.voice-bars i')];

  const note = document.createElement('p');
  note.className = 'voice-hint';
  note.setAttribute('role', 'status');
  note.hidden = true;
  const [hintEl, hintPos] = hint || [root, 'afterend'];
  hintEl.insertAdjacentElement(hintPos, note);
  const say = (html) => { note.innerHTML = html; note.hidden = !html; };

  const show = (state) => {
    mic.classList.toggle('on', state === 'rec');
    mic.classList.toggle('busy', state === 'busy');
    mic.setAttribute('aria-pressed', String(state === 'rec'));
    mic.setAttribute('aria-label', state === 'rec' ? '録音を止める' : '話して入力（日本語・英語）');
    field.readOnly = state !== 'idle';
    field.classList.toggle('voice-listening', state === 'rec');
    if (state === 'busy') say('<span class="voice-dot busy"></span>文字にしています…');
    if (state === 'idle') say('');
  };

  const tidy = (text) => {
    text = String(text || '').trim();
    return oneLine ? text.replace(/[。．.!?！？]+$/, '') : text;
  };

  mic.onclick = async () => {
    if (session) { session.stop(false); return; }
    if (pending) return;
    // Made inside the tap: phones only allow sound processing that starts in one.
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = AudioCtx ? new AudioCtx() : null;
    if (!(await ensurePasscode())) { audioCtx?.close(); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      audioCtx?.close();
      onError?.('マイクが使えませんでした。ブラウザ（または iPhone の設定）でマイクを許可してください。');
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const mime = () => (recorder.mimeType || type || 'audio/mp4').split(';')[0];
    const chunks = [];
    const before = append && field.value.trim() ? `${field.value.trimEnd()} ` : '';
    const original = field.value;
    const startedAt = Date.now();
    let spokeAt = 0; // when speech was last heard (0: not yet)
    let sentUpTo = 0; // spokeAt when the last "so far" transcript was asked for
    let partialBusy = false;
    let done = false;
    let lastText = '';

    const put = (text) => {
      if (text === lastText) return;
      lastText = text;
      field.value = before + text;
      field.dispatchEvent(new Event('input'));
    };
    const transcribe = async (partial) => {
      const res = await relayPost(`/transcribe?kind=${kind}${partial ? '&partial=1' : ''}`, new Blob(chunks, { type: mime() }));
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      return tidy(j.text);
    };

    let analyser = null;
    let source = null;
    if (audioCtx) {
      audioCtx.resume?.();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source = audioCtx.createMediaStreamSource(stream);
      source.connect(analyser);
    }
    // Hearing works only while the audio context runs (a phone may keep it suspended):
    // otherwise no meter, no live text and no silence check, just the time limit.
    const hearing = () => analyser && audioCtx.state === 'running';

    // ---- live text
    const live = startLive({ audioCtx, source, kind, hearing, onText: (text) => { if (!done) put(tidy(text)); } });

    // ---- every frame: the sound meter, the silence check and the hint
    let raf = 0;
    const samples = new Uint8Array(512);
    const shape = [0.55, 0.8, 1, 0.8, 0.55];
    let level = 0;
    const tick = () => {
      const now = Date.now();
      if (hearing()) {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const v of samples) sum += (v - 128) ** 2;
        const rms = Math.sqrt(sum / samples.length) / 128; // 0 … 1
        if (rms > SPEECH_LEVEL) spokeAt = now;
        level = Math.max(rms * 4.5, level * 0.85); // quick rise, gentle fall
        bars.forEach((b, i) => {
          b.style.transform = `scaleY(${0.15 + Math.min(1, level * shape[i] * (0.8 + Math.random() * 0.4)) * 0.85})`;
        });
        // Silence: stop by itself (nobody pays for a recording left running).
        if (spokeAt ? now - spokeAt > QUIET_AFTER_SPEECH : now - startedAt > QUIET_AT_START) { session?.stop(false); return; }
      }
      const secs = Math.floor((now - startedAt) / 1000);
      if (secs >= MAX_SECONDS) { session?.stop(false); return; }
      say(`<span class="voice-dot"></span>聞き取り中 ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} ・ <b>■</b>か「${sendLabel}」で終了 <small>（黙ると自動で止まります）</small>`);
      raf = requestAnimationFrame(tick);
    };

    // ---- not live: the recording so far, a couple of seconds at a time — only when
    // something new was said since the last time (skipped while one is on its way)
    const partialTimer = setInterval(async () => {
      if (live.active() || partialBusy || done || !chunks.length) return;
      if (hearing() && spokeAt <= sentUpTo) return;
      sentUpTo = spokeAt;
      partialBusy = true;
      try {
        const text = await transcribe(true);
        if (!done && !live.active() && text) put(text);
      } catch { /* the final text still comes */ }
      partialBusy = false;
    }, PARTIAL_EVERY);

    const onHide = () => { if (document.hidden) session?.stop(false); };
    document.addEventListener('visibilitychange', onHide);

    let resolveDone;
    const finished = new Promise((r) => (resolveDone = r));
    const end = async (cancelled) => {
      const couldHear = hearing();
      clearInterval(partialTimer);
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onHide);
      bars.forEach((b) => (b.style.transform = ''));
      stream.getTracks().forEach((t) => t.stop());
      session = null;
      const size = chunks.reduce((n, c) => n + c.size, 0);
      if (cancelled || size < 1000 || (couldHear && !spokeAt)) { // dropped, or nothing was said
        done = true;
        live.close();
        audioCtx?.close();
        if (cancelled || !lastText) field.value = original;
        show('idle');
        resolveDone();
        return;
      }
      show('busy');
      pending = finished;
      // Live: the last phrase is finished off; otherwise (or if that gave nothing) the
      // whole recording is transcribed.
      let text = live.active() ? tidy(await live.finish()) : '';
      audioCtx?.close();
      if (!text) {
        try {
          text = await transcribe(false);
        } catch (err) {
          onError?.(`音声を文字にできませんでした：${err.message}`);
        }
      }
      done = true;
      if (text) { lastText = ''; put(text); }
      pending = null;
      show('idle');
      field.focus();
      resolveDone();
    };

    let cancelledStop = false;
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => end(cancelledStop);
    recorder.start(1000); // a chunk every second, so the recording so far can be sent
    session = {
      stop(cancelled) {
        cancelledStop = cancelled;
        if (recorder.state === 'recording') recorder.stop();
        return finished;
      },
    };
    show('rec');
    tick();
  };
  return { finish, cancel };
}

// Live transcription through the relay's WebSocket. Sound goes up only around speech
// (with a moment before it); a pause ends a phrase, which is then finished by the
// model. onText(text) gets everything heard so far, each time it grows.
// active(): whether it is working; finish(): ends the last phrase and resolves with the
// final text (or '' if it failed); close(): drops it.
function startLive({ audioCtx, source, kind, hearing, onText }) {
  const off = { active: () => false, finish: async () => '', close() {} };
  if (!audioCtx || !source || !audioCtx.createScriptProcessor || !window.WebSocket) return off;

  let ws = null;
  let ready = false;
  let failed = false;
  const queue = []; // messages waiting for the connection
  const order = []; // phrase ids, in order
  const phrases = new Map(); // id → { text, done }
  let waiting = null; // resolves finish() once every phrase is done
  const fail = (why) => {
    if (failed) return;
    failed = true;
    console.warn('Live voice input unavailable, using the recording instead:', why);
    try { ws?.close(); } catch { /* gone */ }
    waiting?.();
  };
  const send = (obj) => {
    if (failed) return;
    const text = JSON.stringify(obj);
    if (ready) ws.send(text);
    else if (queue.length < 400) queue.push(text);
  };
  const joined = () => order.map((id) => phrases.get(id)?.text.trim()).filter(Boolean)
    .reduce((all, t) => (!all ? t : /[A-Za-z0-9.,!?]$/.test(all) && /^[A-Za-z0-9]/.test(t) ? `${all} ${t}` : all + t), '');
  const phrase = (id) => {
    if (!phrases.has(id)) { phrases.set(id, { text: '', done: false }); order.push(id); }
    return phrases.get(id);
  };
  const allDone = () => order.every((id) => phrases.get(id).done);

  (async () => {
    try {
      ws = new WebSocket(relaySocketUrl('/transcribe/live'));
      const timer = setTimeout(() => fail('timeout'), 6000);
      ws.onopen = async () => ws.send(JSON.stringify({ type: 'auth', kind, ...(await relaySocketAuth()) }));
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'relay.ready') {
          clearTimeout(timer);
          ready = true;
          queue.splice(0).forEach((t) => ws.send(t));
        } else if (m.type === 'relay.error' || m.type === 'error') {
          fail(m.message || m.error?.message || 'error');
        } else if (m.type === 'input_audio_buffer.committed') {
          phrase(m.item_id);
        } else if (m.type === 'conversation.item.input_audio_transcription.delta') {
          phrase(m.item_id).text += m.delta || '';
          onText(joined());
        } else if (m.type === 'conversation.item.input_audio_transcription.completed') {
          Object.assign(phrase(m.item_id), { text: m.transcript || '', done: true });
          onText(joined());
          if (allDone()) waiting?.();
        } else if (m.type === 'conversation.item.input_audio_transcription.failed') {
          phrase(m.item_id).done = true;
          if (allDone()) waiting?.();
        }
      };
      ws.onclose = () => { if (!ready || waiting === null) fail('closed'); else waiting?.(); };
      ws.onerror = () => fail('connection');
    } catch (err) {
      fail(err.message);
    }
  })();

  // Microphone → PCM16 at 24 kHz, sent around speech only.
  const proc = audioCtx.createScriptProcessor(2048, 1, 1);
  const mute = audioCtx.createGain();
  mute.gain.value = 0;
  source.connect(proc);
  proc.connect(mute).connect(audioCtx.destination); // some browsers only run it when connected
  const ratio = audioCtx.sampleRate / LIVE_RATE;
  const preRoll = []; // recent quiet frames
  let preRollMs = 0;
  let talkingUntil = 0; // keep sending until this time (a pause ends the phrase)
  let unsentMs = 0; // sound sent since the last end of a phrase
  proc.onaudioprocess = (e) => {
    if (failed || !hearing()) return;
    const input = e.inputBuffer.getChannelData(0);
    let sum = 0;
    for (const v of input) sum += v * v;
    const loud = Math.sqrt(sum / input.length) > SPEECH_LEVEL;
    const now = Date.now();
    const frame = toPcm16(input, ratio);
    const ms = (input.length / audioCtx.sampleRate) * 1000;
    if (loud) {
      if (now > talkingUntil) {
        preRoll.splice(0).forEach((f) => send(append(f)));
        unsentMs += preRollMs;
        preRollMs = 0;
      }
      talkingUntil = now + PHRASE_GAP;
    }
    if (now <= talkingUntil) {
      send(append(frame));
      unsentMs += ms;
    } else {
      if (unsentMs > 120) { send({ type: 'input_audio_buffer.commit' }); unsentMs = 0; }
      preRoll.push(frame);
      preRollMs += ms;
      while (preRollMs > PRE_ROLL && preRoll.length > 1) { preRoll.shift(); preRollMs -= ms; }
    }
  };
  const stopAudio = () => { try { proc.disconnect(); source.disconnect(proc); } catch { /* gone */ } };

  return {
    active: () => !failed && (ready || queue.length > 0 || order.length > 0),
    async finish() {
      stopAudio();
      if (failed) return '';
      if (unsentMs > 120) send({ type: 'input_audio_buffer.commit' });
      unsentMs = 0;
      // Wait for the last phrases (at most 5 s), then close.
      await new Promise((resolve) => {
        if (order.length && allDone() && !queue.length && ready) { resolve(); return; }
        const t = setTimeout(resolve, 5000);
        waiting = () => { clearTimeout(t); resolve(); };
        // A phrase just sent is only known once it is committed: check again shortly.
        setTimeout(() => { if (order.length && allDone()) waiting?.(); }, 1500);
      });
      const text = failed && !order.length ? '' : joined();
      try { ws?.close(); } catch { /* gone */ }
      return text;
    },
    close() { stopAudio(); fail('closed by the app'); },
  };
}

const append = (pcm) => ({ type: 'input_audio_buffer.append', audio: pcm });

// Float samples at the context's rate → 16-bit PCM at 24 kHz, as base64.
function toPcm16(input, ratio) {
  const n = Math.floor(input.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / (to - from)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
