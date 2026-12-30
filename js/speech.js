// Reading English aloud, free of charge: recordings of real speakers for single words
// (Wikimedia Commons, the ones Wiktionary uses), otherwise the device's own voice. Devices carry
// voices of very different quality, so the most natural one is picked (or the one
// chosen in Settings).

import { data, save } from './store.js';
import { toast, esc } from './util.js';

// Joke and novelty voices (macOS and iOS ship many) are never picked automatically.
const NOVELTY = /Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Good News|Hysterical|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Ralph|Kathy|Princess|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley/i;

// Higher is more natural: neural voices (Edge "Natural"/"Online"), Apple's Premium and
// Enhanced downloads, Google's voices, then well-known good voices.
function score(v) {
  const n = v.name;
  let s = 0;
  if (NOVELTY.test(n)) s -= 100;
  if (/Natural|Online|Neural/i.test(n)) s += 50;
  if (/Premium|プレミアム/i.test(n)) s += 40;
  if (/Enhanced|拡張/i.test(n)) s += 30;
  if (/Google/i.test(n)) s += 20;
  if (/Ava|Zoe|Samantha|Allison|Aria|Jenny|Guy|Evan|Nathan|Daniel|Serena|Karen|Moira|Tessa|Libby|Sonia/i.test(n)) s += 10;
  const lang = v.lang.replace('_', '-');
  if (lang === 'en-US') s += 5;
  else if (lang === 'en-GB') s += 4;
  return s;
}

const lang = (v) => v.lang.replace('_', '-');

// English voices on this device, the most natural first.
export function englishVoices() {
  if (!('speechSynthesis' in window)) return [];
  return speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang)).sort((a, b) => score(b) - score(a));
}

// The voice to use: the one chosen in Settings (if this device has it), otherwise the
// most natural one — of the accent asked for ('us' / 'uk'), when there is one.
export function pickVoice(accent) {
  const voices = englishVoices();
  const want = accent === 'uk' ? 'en-GB' : accent === 'us' ? 'en-US' : null;
  const chosen = voices.find((v) => v.voiceURI === data.settings.ttsVoice);
  if (chosen && (!want || lang(chosen) === want)) return chosen;
  return (want && voices.find((v) => lang(v) === want)) || voices[0] || null;
}

// Voices arrive a moment after the page loads on some browsers.
export function onVoices(fn) {
  if ('speechSynthesis' in window) speechSynthesis.addEventListener('voiceschanged', fn);
}

export function setVoice(voiceURI) {
  data.settings.ttsVoice = voiceURI || '';
  save();
}

let utterance = null; // kept: some browsers drop a speech whose object is garbage-collected
let speakTimer = 0;

let hushedAt = 0; // when the voice was last cut off
function hush() {
  speechSynthesis.cancel();
  hushedAt = Date.now();
}

function stopSound() {
  clearTimeout(speakTimer);
  utterance = null;
  playing++;
  player?.pause();
}

// Reads text with the device's voice. accent: 'us' | 'uk' | undefined (any English).
export function speak(text, { accent, rate = 0.95 } = {}) {
  if (!text) return;
  if (!('speechSynthesis' in window)) { toast('この端末では音声を再生できません'); return; }
  stopSound();
  // Speaking right after cancel() is silently dropped by some browsers: wait a moment
  // then (only then: the first sound on a phone has to start right in the tap).
  if (speechSynthesis.speaking || speechSynthesis.pending) hush();
  const go = () => utter(text, pickVoice(accent), accent, rate);
  if (Date.now() - hushedAt < 80) speakTimer = setTimeout(go, 80);
  else go();
}

function utter(text, voice, accent, rate, retry = true) {
  const u = new SpeechSynthesisUtterance(text);
  if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = accent === 'uk' ? 'en-GB' : 'en-US';
  u.rate = rate;
  // A voice that comes over the network may fail or never start: use one on the device.
  const again = () => {
    if (!retry || utterance !== u) return;
    retry = false;
    hush();
    const local = englishVoices().filter((v) => v.localService && v !== voice);
    const other = local.find((v) => lang(v) === lang(u)) || local[0] || null;
    speakTimer = setTimeout(() => utter(text, other, accent, rate, false), 80);
  };
  // (utterance is another one by now if something else was asked for meanwhile)
  u.onstart = () => { if (utterance === u) clearTimeout(speakTimer); };
  u.onerror = (e) => { if (utterance === u && !['canceled', 'interrupted'].includes(e.error)) { clearTimeout(speakTimer); again(); } };
  utterance = u;
  speechSynthesis.resume(); // it may have been left paused (the app was in the background)
  speechSynthesis.speak(u);
  if (retry && voice && !voice.localService) speakTimer = setTimeout(again, 2500);
}

// Plays a recording; if it can't be played (or is too slow), fallback() speaks instead.
// Call it right in the tap.
let player = null;
let playing = 0;
export function playRecording(url, fallback) {
  stopSound();
  const id = playing;
  if ('speechSynthesis' in window) {
    if (speechSynthesis.speaking || speechSynthesis.pending) hush();
    // iPhone only lets the device's voice speak later if it was first used in a tap.
    if (!voiceUnlocked) {
      const silent = new SpeechSynthesisUtterance(' ');
      silent.volume = 0;
      speechSynthesis.speak(silent);
      voiceUnlocked = true;
    }
  }
  player ||= new Audio();
  const giveUp = () => {
    if (id !== playing) return; // another sound was asked for meanwhile
    clearTimeout(timer);
    fallback();
  };
  const timer = setTimeout(giveUp, 3000);
  player.onplaying = () => clearTimeout(timer);
  player.src = url;
  player.play().catch(giveUp);
}
let voiceUnlocked = false;

// Recordings by accent ({ us, uk, au }) for a word, remembered here so a word is looked
// up once ({} when it has none). Each is { src: mp3 URL, page, by, lic, licUrl }: most are
// under Creative Commons licences that ask for the author and licence to be shown.
const REC_KEY = 'yoshotalk:rec3';
['yoshotalk:rec', 'yoshotalk:rec2'].forEach((k) => localStorage.removeItem(k)); // older forms
const REC_MAX = 400;
const COMMONS = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*&redirects=1&prop=videoinfo&viprop=derivatives|url|extmetadata&viextmetadatafilter=Artist|Attribution|LicenseShortName|LicenseUrl&titles=';
const ACCENTS = ['us', 'uk', 'au'];
const BATCH = 16; // words per request (Commons takes 50 file names)
const isWord = (t) => /^[a-z][a-z'-]*$/i.test(t);
function savedRecordings() {
  try { return JSON.parse(localStorage.getItem(REC_KEY)) || {}; } catch { return {}; }
}

// A Commons file → a recording with its credit (null without an mp3 or a known licence).
function recording(page) {
  const v = page.videoinfo?.[0];
  const src = v?.derivatives?.find((d) => /\.mp3$/.test(d.src))?.src;
  const meta = (k) => plain(v.extmetadata?.[k]?.value);
  if (!src || !meta('LicenseShortName')) return null;
  const by = (meta('Attribution') || meta('Artist')).replace(/^No machine-readable author provided\.\s*(.+?) assumed.*$/, '$1');
  const licUrl = meta('LicenseUrl');
  return { src, page: v.descriptionurl, by: by.slice(0, 80) || '作者不明', lic: meta('LicenseShortName'), licUrl: /^https?:/.test(licUrl) ? licUrl : '' };
}
// Commons gives names as HTML: the text only.
const plain = (html) => (html ? new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, ' ').trim() : '');

// The credit line for recordings: [[label, recording]], e.g. [['米', rec]].
export function creditHTML(list) {
  const used = list.filter(([, r]) => r);
  if (!used.length) return '';
  const link = (href, text) => (href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
  return `発音の録音：${used.map(([label, r]) => `${label ? `${esc(label)} ` : ''}${link(r.page, r.by)}（${link(r.licUrl, r.lic)}）`).join('、')} / Wikimedia Commons`;
}

// Looks words up on Commons ("File:En-us-run.ogg") and remembers what is there.
// Resolves to { word: { us, uk, au } }, or {} when it can't be reached (tried again later).
async function lookUpRecordings(words) {
  const found = {};
  try {
    const titles = words.flatMap((w) => ACCENTS.map((a) => `File:En-${a}-${w}.ogg`));
    const res = await fetch(COMMONS + encodeURIComponent(titles.join('|')));
    if (!res.ok) return {};
    const { query } = await res.json();
    if (!query) return {};
    const byTitle = Object.fromEntries((query.pages || []).map((p) => [p.title, recording(p)]));
    const moved = Object.fromEntries((query.redirects || []).map((r) => [r.from, r.to]));
    for (const w of words) {
      found[w] = {};
      for (const a of ACCENTS) {
        const title = `File:En-${a}-${w}.ogg`;
        const rec = byTitle[moved[title] || title];
        if (rec) found[w][a] = rec;
      }
    }
  } catch { return {}; }
  const now = { ...savedRecordings(), ...found };
  const keys = Object.keys(now);
  for (const k of keys.slice(0, Math.max(0, keys.length - REC_MAX))) delete now[k];
  try { localStorage.setItem(REC_KEY, JSON.stringify(now)); } catch { /* full */ }
  return found;
}

export async function findRecordings(term) {
  const key = term.trim().toLowerCase();
  if (!isWord(key)) return {};
  return savedRecordings()[key] || (await lookUpRecordings([key]))[key] || {};
}

// Looks up recordings ahead of time (in the background), so that a tap can play one at
// once: phones only allow sound that starts right in the tap.
let fetching = false;
export async function prefetchRecordings(terms) {
  if (fetching) return;
  fetching = true;
  const saved = savedRecordings();
  const todo = [...new Set(terms.map((x) => String(x || '').trim().toLowerCase()))].filter((x) => isWord(x) && !saved[x]).slice(0, BATCH * 5);
  while (todo.length) await lookUpRecordings(todo.splice(0, BATCH));
  fetching = false;
}

// A word or phrase: a real speaker's recording when it is a single word that has one,
// otherwise the device's voice (and the recording is looked up for next time).
// Returns the recording played, if any: its credit has to be shown (creditHTML).
export function speakTerm(term) {
  const t = String(term || '').trim();
  if (isWord(t)) {
    const rec = savedRecordings()[t.toLowerCase()];
    const best = rec && (rec.us || rec.uk || rec.au);
    if (best) { playRecording(best.src, () => speak(t)); return best; }
    if (!rec) findRecordings(t);
  }
  speak(t);
  return null;
}
