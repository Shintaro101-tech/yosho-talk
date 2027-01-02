// The recap's music: a small original piece, played with Web Audio (no sound file).
// Soft plucked notes over slow chords; pluck(i) adds a note as a book lands.

const STEP = 0.3; // seconds per note
// Chords as MIDI notes, 8 steps each.
const CHORDS = [[53, 60, 64, 69], [55, 59, 62, 69], [52, 59, 62, 67], [57, 60, 64, 71], [50, 57, 60, 65], [55, 60, 62, 67], [48, 55, 64, 67], [48, 55, 62, 67]];
const PATTERN = [0, 2, 1, 3, 2, 1, 3, 2];
const SCALE = [72, 74, 76, 79, 81, 84, 86, 88];
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

export function startMusic() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return { pluck() {}, pause() {}, resume() {}, mute() {}, stop() {} };
  const ctx = new Ctx();
  const out = ctx.createGain();
  out.gain.value = 0.5;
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

  let step = 0;
  let next = ctx.currentTime + 0.1;
  // Notes are set a little ahead of time; the timer only tops them up.
  const timer = setInterval(() => {
    if (ctx.state !== 'running') return;
    if (next < ctx.currentTime) next = ctx.currentTime + 0.05;
    while (next < ctx.currentTime + 0.6) {
      const chord = CHORDS[Math.floor(step / 8) % CHORDS.length];
      const i = step % 8;
      if (i === 0) chord.slice(0, 3).forEach((m) => note(m, next, { length: STEP * 8.5, level: 0.035, type: 'sine', attack: 0.5 }));
      note(chord[PATTERN[i]] + 12, next, { level: i % 4 ? 0.06 : 0.09 });
      next += STEP;
      step++;
    }
  }, 150);

  return {
    pluck(i) { if (ctx.state === 'running') note(SCALE[i % SCALE.length], ctx.currentTime, { length: 0.9, level: 0.1, type: 'sine' }); },
    pause() { ctx.suspend(); },
    resume() { ctx.resume(); },
    mute(on) { out.gain.value = on ? 0 : 0.5; },
    stop() { clearInterval(timer); ctx.close(); },
  };
}
