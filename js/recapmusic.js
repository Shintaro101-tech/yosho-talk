// The recap's music: a small original piece, bright and bouncy with a light beat, played
// with Web Audio (no sound file). pluck(i) adds a note as a book lands (in C, like the piece).

const SCALE = [72, 74, 76, 79, 81, 84, 86, 88];
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

const STEP = 0.24; // seconds
const VOLUME = 1.2; // (peaks stay near a third of full level)
// Chords as MIDI notes (bass first), 8 steps each.
const CHORDS = [[48, 64, 67, 72], [55, 62, 67, 71], [57, 64, 69, 72], [53, 65, 69, 72], [48, 64, 67, 72], [52, 64, 67, 71], [53, 65, 69, 72], [55, 62, 67, 71]];
// The tune, as notes of the chord (-: none), two chords long.
const TUNE = ['3-2-312-', '2-32-13-'];

// The sound of it, on a live context or one that renders to a buffer.
function instrument(ctx) {
  const out = ctx.createGain();
  out.gain.value = VOLUME;
  // A short echo gives the notes some room.
  const echo = ctx.createDelay(1);
  echo.delayTime.value = STEP * 1.5;
  const back = ctx.createGain();
  back.gain.value = 0.28;
  out.connect(ctx.destination);
  out.connect(echo).connect(back).connect(echo);
  back.connect(ctx.destination);

  const note = (midi, at, { length = 1.2, level = 0.12, type = 'triangle', attack = 0.01 } = {}) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = hz(midi);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(level, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(g).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  };
  const drum = (at, level) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(120, at);
    osc.frequency.exponentialRampToValueAtTime(48, at + 0.1);
    g.gain.value = 0; // (or the first instant is at full level: a click)
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(level, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
    osc.connect(g).connect(out);
    osc.start(at);
    osc.stop(at + 0.2);
  };
  let noise = null;
  const hiss = (at, level, length) => {
    if (!noise) {
      noise = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.25), ctx.sampleRate);
      const w = noise.getChannelData(0);
      for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource();
    const high = ctx.createBiquadFilter();
    const g = ctx.createGain();
    src.buffer = noise;
    high.type = 'highpass';
    high.frequency.value = 6000;
    g.gain.value = 0; // (or the first instant is at full level: a click)
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(level, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(high).connect(g).connect(out);
    src.start(at);
    src.stop(at + length);
  };

  return {
    out,
    back,
    pluck(i, at) { note(SCALE[i % SCALE.length], at, { length: 0.9, level: 0.1, type: 'sine' }); },
    step(n, at) {
      const bar = Math.floor(n / 8);
      const chord = CHORDS[bar % CHORDS.length];
      const i = n % 8;
      if (i % 4 === 0) drum(at, 0.09);
      if (i % 4 === 2) hiss(at, 0.03, 0.09);
      hiss(at, i % 2 ? 0.012 : 0.006, 0.03);
      if (i === 0 || i === 3 || i === 6) note(chord[0] - 12, at, { length: 0.4, level: 0.1 });
      if (i % 2) chord.slice(1).forEach((m) => note(m, at, { length: 0.22, level: 0.03 }));
      const tune = TUNE[bar % 2][i];
      if (tune !== '-') note(chord[tune] + 12, at, { length: 0.5, level: 0.07 });
    },
  };
}

// The piece for the video file: `secs` long, plucks: [[seconds, i], …], fading at the end.
export async function renderMusic(secs, plucks) {
  const rate = 48000;
  const ctx = new OfflineAudioContext(1, Math.round(secs * rate), rate);
  const { out, back, pluck, step } = instrument(ctx);
  for (const g of [out, back]) {
    g.gain.setValueAtTime(g.gain.value, Math.max(0, secs - 2.5));
    g.gain.linearRampToValueAtTime(0, secs - 0.1);
  }
  for (let n = 0; 0.1 + n * STEP < secs; n++) step(n, 0.1 + n * STEP);
  for (const [at, i] of plucks) pluck(i, at);
  const sound = await ctx.startRendering();
  // Louder than in the app (a file is played among others), with the peaks rounded off.
  const wave = sound.getChannelData(0);
  const rms = Math.sqrt(wave.reduce((n, v) => n + v * v, 0) / wave.length);
  if (rms) for (let i = 0; i < wave.length; i++) wave[i] = 0.85 * Math.tanh((wave[i] * 0.12) / rms);
  return sound;
}

export function startMusic() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return { pluck() {}, pause() {}, resume() {}, mute() {}, stop() {} };
  const ctx = new Ctx();
  const { out, pluck, step: play } = instrument(ctx);
  let step = 0;
  let next = ctx.currentTime + 0.1;
  // Notes are set a little ahead of time; the timer only tops them up.
  const timer = setInterval(() => {
    if (ctx.state !== 'running') return;
    if (next < ctx.currentTime) next = ctx.currentTime + 0.05;
    while (next < ctx.currentTime + 0.6) {
      play(step, next);
      next += STEP;
      step++;
    }
  }, 150);

  return {
    pluck(i) { if (ctx.state === 'running') pluck(i, ctx.currentTime); },
    pause() { ctx.suspend(); },
    resume() { ctx.resume(); },
    mute(on) { out.gain.value = on ? 0 : VOLUME; },
    stop() { clearInterval(timer); ctx.close(); },
  };
}
