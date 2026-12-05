// Voice input for a text field: 🎤 records; it stops when 🎤 is pressed again, when the
// form is sent (send / search finishes the recording first), after a few seconds of
// silence, when the app goes to the background, or after a minute. While recording,
// the button turns into a sound meter with a stop mark and a line above or below says
// how to stop; the recording so far is sent through the relay to OpenAI's speech-to-text
// every couple of seconds (only when something new was said), so the text fills in as
// you speak, and the whole recording once more at the end for the final text. The model
// tells Japanese from English by itself.

import { $ } from './util.js';
import { relayPost, ensurePasscode } from './api.js';

export const canListen = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const MAX_SECONDS = 60;
const PARTIAL_EVERY = 2500; // ms between "so far" transcripts
const QUIET_AFTER_SPEECH = 4000; // ms of silence after speaking that ends a recording
const QUIET_AT_START = 8000; // ms of silence before anything is said
const SPEECH_LEVEL = 0.03; // loudness (0–1) that counts as speaking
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
  let pending = null; // the final transcript on its way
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

    // Every frame: the sound meter, and the silence check.
    let raf = 0;
    let analyser = null;
    if (audioCtx) {
      audioCtx.resume?.();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
    }
    const samples = new Uint8Array(512);
    const shape = [0.55, 0.8, 1, 0.8, 0.55];
    let level = 0;
    // Hearing works only while the audio context runs (a phone may keep it suspended):
    // otherwise no meter and no silence check, just the time limit.
    const hearing = () => analyser && audioCtx.state === 'running';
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

    // The recording so far, a couple of seconds at a time — only when something new was
    // said since the last time (skipped while one is on its way).
    const partialTimer = setInterval(async () => {
      if (partialBusy || done || !chunks.length) return;
      if (hearing() && spokeAt <= sentUpTo) return;
      sentUpTo = spokeAt;
      partialBusy = true;
      try {
        const text = await transcribe(true);
        if (!done && text) put(text);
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
      audioCtx?.close();
      session = null;
      const size = chunks.reduce((n, c) => n + c.size, 0);
      if (cancelled || size < 1000 || (couldHear && !spokeAt)) { // dropped, or nothing was said
        done = true;
        if (cancelled || !lastText) field.value = original;
        show('idle');
        resolveDone();
        return;
      }
      show('busy');
      pending = finished;
      try {
        const text = await transcribe(false);
        done = true;
        if (text) put(text);
      } catch (err) {
        done = true;
        onError?.(`音声を文字にできませんでした：${err.message}`);
      }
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
