// Voice input for a text field: 🎤 records, and pressing it again (or a minute passing)
// stops. While recording, the button turns into a sound meter, and the recording so far
// is sent through the relay to OpenAI's speech-to-text every couple of seconds, so the
// text fills in as you speak; the whole recording is sent once more at the end for the
// final text. The model tells Japanese from English by itself.

import { $ } from './util.js';
import { relayPost, ensurePasscode } from './api.js';

export const canListen = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const MAX_SECONDS = 60;
const PARTIAL_EVERY = 2500; // ms between "so far" transcripts
const BARS = 5;

// The button, or '' where the browser can't record.
export function voiceButtonHTML() {
  return canListen
    ? `<button type="button" class="voice-mic" aria-label="話して入力（日本語・英語）" aria-pressed="false"><span class="voice-icon">🎤</span><span class="voice-bars" aria-hidden="true">${'<i></i>'.repeat(BARS)}</span></button>`
    : '';
}

// Wires the 🎤 inside root to field. kind: 'ask' | 'dict' (whose monthly count it uses).
// append: add to what is already typed (else replace it); oneLine: drop the full stop
// at the end (a word to look up). onError(message): when recording or the text fails.
export function attachVoice(root, field, { kind = 'ask', append = true, oneLine = false, onError } = {}) {
  const mic = $('.voice-mic', root);
  let session = null;
  const cancel = () => session?.stop(true);
  if (!mic) return { stop: cancel };
  const bars = [...mic.querySelectorAll('.voice-bars i')];

  const show = (state) => {
    mic.classList.toggle('on', state === 'rec');
    mic.classList.toggle('busy', state === 'busy');
    mic.setAttribute('aria-pressed', String(state === 'rec'));
    mic.setAttribute('aria-label', state === 'rec' ? '録音を止める' : '話して入力（日本語・英語）');
    field.readOnly = state !== 'idle';
    field.classList.toggle('voice-listening', state === 'rec');
  };

  const tidy = (text) => {
    text = String(text || '').trim();
    return oneLine ? text.replace(/[。．.!?！？]+$/, '') : text;
  };

  mic.onclick = async () => {
    if (session) { session.stop(false); return; }
    if (mic.classList.contains('busy')) return;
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
    let partialBusy = false;
    let done = false;
    let lastText = '';

    // Sound meter: the bars follow the loudness of the microphone.
    let raf = 0;
    if (audioCtx) {
      audioCtx.resume?.();
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const shape = [0.55, 0.8, 1, 0.8, 0.55];
      let level = 0;
      const draw = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += (v - 128) ** 2;
        const rms = Math.sqrt(sum / data.length) / 128; // 0 … 1
        level = Math.max(rms * 4.5, level * 0.85); // quick rise, gentle fall
        bars.forEach((b, i) => {
          const h = Math.min(1, level * shape[i] * (0.8 + Math.random() * 0.4));
          b.style.transform = `scaleY(${0.15 + h * 0.85})`;
        });
        raf = requestAnimationFrame(draw);
      };
      draw();
    }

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
    // The recording so far, a couple of seconds at a time (skipped while one is on its way).
    const partialTimer = setInterval(async () => {
      if (partialBusy || done || !chunks.length) return;
      partialBusy = true;
      try {
        const text = await transcribe(true);
        if (!done && text) put(text);
      } catch { /* the final text still comes */ }
      partialBusy = false;
    }, PARTIAL_EVERY);

    const finish = async (cancelled) => {
      clearInterval(partialTimer);
      clearTimeout(limitTimer);
      cancelAnimationFrame(raf);
      bars.forEach((b) => (b.style.transform = ''));
      stream.getTracks().forEach((t) => t.stop());
      audioCtx?.close();
      session = null;
      const size = chunks.reduce((n, c) => n + c.size, 0);
      if (cancelled || size < 1000) { // closed, or a tap without speech
        done = true;
        if (cancelled) field.value = original;
        show('idle');
        return;
      }
      show('busy');
      try {
        const text = await transcribe(false);
        done = true;
        if (text) put(text);
      } catch (err) {
        done = true;
        onError?.(`音声を文字にできませんでした：${err.message}`);
      }
      show('idle');
      field.focus();
    };

    let cancelledStop = false;
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => finish(cancelledStop);
    recorder.start(1000); // a chunk every second, so the recording so far can be sent
    const limitTimer = setTimeout(() => session?.stop(false), MAX_SECONDS * 1000);
    session = {
      stop(cancelled) {
        cancelledStop = cancelled;
        if (recorder.state === 'recording') recorder.stop();
      },
    };
    show('rec');
  };
  return { stop: cancel };
}
