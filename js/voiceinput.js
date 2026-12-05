// Voice input for a text field: 🎤 turns speech into text with the browser's own speech
// recognition (free), and 日 / EN picks the language it listens for (remembered per
// place). The text lands in the field, to check before sending.

import { $ } from './util.js';

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canListen = Boolean(Recognition);

const getLang = (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };
const setLang = (key, lang) => { try { localStorage.setItem(key, lang); } catch { /* not kept */ } };
const langLabel = (lang) => (lang === 'en-US' ? 'EN' : '日');

// The two buttons, or '' where the browser can't listen.
export function voiceButtonsHTML(langKey, defaultLang = 'ja-JP') {
  if (!canListen) return '';
  return `<span class="voice-btns">
    <button type="button" class="voice-lang" aria-label="音声入力の言語">${langLabel(getLang(langKey, defaultLang))}</button>
    <button type="button" class="voice-mic" aria-label="音声で入力" aria-pressed="false">🎤</button>
  </span>`;
}

// Wires the buttons inside root to field. append: add to what is already typed (else
// replace it); continuous: keep listening until 🎤 is pressed again.
// onDenied: called when the microphone or speech recognition isn't allowed.
export function attachVoice(root, field, { langKey, defaultLang = 'ja-JP', append = true, continuous = true, onDenied } = {}) {
  const mic = $('.voice-mic', root);
  const langBtn = $('.voice-lang', root);
  let rec = null;
  const stop = () => rec?.stop();
  if (!mic) return { stop };

  langBtn.onclick = () => {
    stop();
    const next = getLang(langKey, defaultLang) === 'en-US' ? 'ja-JP' : 'en-US';
    setLang(langKey, next);
    langBtn.textContent = langLabel(next);
  };
  mic.onclick = () => {
    if (rec) { stop(); return; }
    rec = new Recognition();
    rec.lang = getLang(langKey, defaultLang);
    rec.interimResults = true;
    rec.continuous = continuous;
    const before = append && field.value ? `${field.value.trimEnd()} ` : '';
    rec.onresult = (e) => {
      field.value = before + [...e.results].map((r) => r[0].transcript).join('');
      field.dispatchEvent(new Event('input'));
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') onDenied?.();
    };
    rec.onend = () => {
      rec = null;
      mic.classList.remove('on');
      mic.setAttribute('aria-pressed', 'false');
      field.focus();
    };
    rec.start();
    mic.classList.add('on');
    mic.setAttribute('aria-pressed', 'true');
  };
  return { stop };
}
