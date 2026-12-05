// Voice input for a text field: 🎤 records, and pressing it again (or a minute passing)
// sends the recording through the relay to OpenAI's speech-to-text, which tells
// Japanese from English by itself. The text lands in the field, to check before sending.

import { $ } from './util.js';
import { relayPost, ensurePasscode } from './api.js';

export const canListen = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const MAX_SECONDS = 60;

// The button, or '' where the browser can't record.
export function voiceButtonHTML() {
  return canListen ? '<button type="button" class="voice-mic" aria-label="話して入力（日本語・英語）" aria-pressed="false">🎤</button>' : '';
}

// Wires the 🎤 inside root to field. kind: 'ask' | 'dict' (whose monthly count it uses).
// append: add to what is already typed (else replace it); oneLine: drop the full stop
// at the end (a word to look up). onError(message): when recording or the text fails.
export function attachVoice(root, field, { kind = 'ask', append = true, oneLine = false, onError } = {}) {
  const mic = $('.voice-mic', root);
  let recorder = null;
  let stream = null;
  let timer = 0;
  let cancelled = false;
  const stop = () => { if (recorder?.state === 'recording') recorder.stop(); };
  const cancel = () => { cancelled = true; stop(); };
  if (!mic) return { stop: cancel };

  const show = (state) => {
    mic.classList.toggle('on', state === 'rec');
    mic.classList.toggle('busy', state === 'busy');
    mic.disabled = state === 'busy';
    mic.setAttribute('aria-pressed', String(state === 'rec'));
    mic.textContent = state === 'busy' ? '⏳' : '🎤';
  };

  mic.onclick = async () => {
    if (recorder) { stop(); return; }
    if (!(await ensurePasscode())) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      onError?.('マイクが使えませんでした。ブラウザ（または iPhone の設定）でマイクを許可してください。');
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
    recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    cancelled = false;
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      clearTimeout(timer);
      const mime = (recorder.mimeType || type || 'audio/mp4').split(';')[0];
      recorder = null;
      const blob = new Blob(chunks, { type: mime });
      if (cancelled || blob.size < 1000) { show('idle'); return; } // closed, or a tap without speech
      show('busy');
      try {
        const res = await relayPost(`/transcribe?kind=${kind}`, blob);
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
        let text = String(j.text || '').trim();
        if (oneLine) text = text.replace(/[。．.!?！？]+$/, '');
        if (text) {
          field.value = (append && field.value.trim() ? `${field.value.trimEnd()} ` : '') + text;
          field.dispatchEvent(new Event('input'));
        }
      } catch (err) {
        onError?.(`音声を文字にできませんでした：${err.message}`);
      }
      show('idle');
      field.focus();
    };
    recorder.start();
    show('rec');
    timer = setTimeout(stop, MAX_SECONDS * 1000);
  };
  return { stop: cancel };
}
