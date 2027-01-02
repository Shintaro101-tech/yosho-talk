// Puts encoded video (H.264) and sound in one file: MP4 with AAC, or MOV with plain PCM
// where the browser can't make AAC (iPhones before iOS 26, some others).
//
// movie({ width, height, fps, frames: [{ data, key }], avcC,
//   sound: { rate, channels, asc, packets: [Uint8Array] }   AAC, 1024 samples a packet
//        | { rate, channels, pcm: Uint8Array } })           16-bit little-endian
// → Blob

const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u8 = (...n) => Uint8Array.from(n);
const u16 = (...n) => Uint8Array.from(n.flatMap((v) => [(v >> 8) & 255, v & 255]));
const u32 = (...n) => Uint8Array.from(n.flatMap((v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]));
const zeros = (n) => new Uint8Array(n);
function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const box = (type, ...parts) => { const body = join(parts); return join([u32(body.length + 8), text(type), body]); };
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts); // version 0
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

export function movie({ width, height, fps, frames, avcC, sound }) {
  const aac = Boolean(sound.packets);
  const sampleBytes = sound.channels * 2;
  const soundSamples = aac ? sound.packets.length * 1024 : sound.pcm.length / sampleBytes;
  const seconds = Math.max(frames.length / fps, soundSamples / sound.rate);

  // About a second of pictures, then the sound that goes with it, and so on.
  const body = [];
  let size = 0;
  const put = (d) => { body.push(d); size += d.length; };
  const video = { offsets: [], counts: [] };
  const audio = { offsets: [], counts: [] };
  let done = 0; // packets or samples of sound already in
  const total = aac ? sound.packets.length : soundSamples;
  const perSecond = aac ? sound.rate / 1024 : sound.rate;
  for (let f = 0; f < frames.length; f += fps) {
    const group = frames.slice(f, f + fps);
    video.offsets.push(size);
    video.counts.push(group.length);
    group.forEach((x) => put(x.data));
    const end = f + fps >= frames.length ? total : Math.min(total, Math.round(((f + fps) / fps) * perSecond));
    if (end <= done) continue;
    audio.offsets.push(size);
    audio.counts.push(end - done);
    if (aac) sound.packets.slice(done, end).forEach(put);
    else put(sound.pcm.subarray(done * sampleBytes, end * sampleBytes));
    done = end;
  }

  const stsc = (counts) => {
    const runs = counts.map((n, i) => [i + 1, n, 1]).filter(([, n], i) => i === 0 || n !== counts[i - 1]);
    return full('stsc', 0, u32(runs.length, ...runs.flat()));
  };
  const track = (id, { duration, scale, kind, header, entry, tables, dims }) => box('trak',
    full('tkhd', 3, u32(0, 0, id, 0, Math.round(seconds * 1000), 0, 0), u16(0, 0, dims ? 0 : 0x100, 0), MATRIX, u32(...(dims || [0, 0]).map((v) => v * 65536))),
    box('mdia',
      full('mdhd', 0, u32(0, 0, scale, duration), u16(0x55c4, 0)),
      full('hdlr', 0, u32(0), text(kind), zeros(12), text(dims ? 'Video\0' : 'Sound\0')),
      box('minf', header, box('dinf', full('dref', 0, u32(1), full('url ', 1))),
        box('stbl', full('stsd', 0, u32(1), entry), ...tables))));

  const moov = (base) => box('moov',
    full('mvhd', 0, u32(0, 0, 1000, Math.round(seconds * 1000), 0x10000), u16(0x100, 0), zeros(8), MATRIX, zeros(24), u32(3)),
    track(1, {
      dims: [width, height], scale: fps * 1000, duration: frames.length * 1000, kind: 'vide',
      header: full('vmhd', 1, zeros(8)),
      entry: box('avc1', zeros(6), u16(1), zeros(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24, 0xffff), box('avcC', avcC)),
      tables: [
        full('stts', 0, u32(1, frames.length, 1000)),
        full('stss', 0, u32(frames.filter((x) => x.key).length), ...frames.flatMap((x, i) => (x.key ? [u32(i + 1)] : []))),
        stsc(video.counts),
        full('stsz', 0, u32(0, frames.length, ...frames.map((x) => x.data.length))),
        full('stco', 0, u32(video.offsets.length, ...video.offsets.map((o) => o + base))),
      ],
    }),
    track(2, {
      scale: sound.rate, duration: soundSamples, kind: 'soun',
      header: full('smhd', 0, zeros(4)),
      entry: box(aac ? 'mp4a' : 'sowt', zeros(6), u16(1), zeros(8), u16(sound.channels, 16, 0, 0), u32(sound.rate * 65536), ...(aac ? [esds(sound.asc)] : [])),
      tables: [
        full('stts', 0, u32(1, total, aac ? 1024 : 1)),
        stsc(audio.counts),
        aac ? full('stsz', 0, u32(0, total, ...sound.packets.map((p) => p.length))) : full('stsz', 0, u32(sampleBytes, total)),
        full('stco', 0, u32(audio.offsets.length, ...audio.offsets.map((o) => o + base))),
      ],
    }));

  const ftyp = aac ? box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41')) : box('ftyp', text('qt  '), u32(512), text('qt  '));
  // The tables come first (so it plays while loading); their size doesn't depend on `base`.
  const head = ftyp.length + moov(0).length + 8;
  return new Blob([ftyp, moov(head), u32(size + 8), text('mdat'), ...body], { type: aac ? 'video/mp4' : 'video/quicktime' });
}

function esds(asc) {
  const part = (tag, ...d) => { const b = join(d); return join([u8(tag, b.length), b]); };
  return full('esds', 0, part(3, u16(0), u8(0),
    part(4, u8(0x40, 0x15, 0, 0, 0), u32(128000, 128000), part(5, asc)),
    part(6, u8(2))));
}
