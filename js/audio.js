// Audio helpers: decode video audio to 16 kHz mono, split into chunks, encode WAV.

export const SR = 16000;

export async function decodeToMono16k(file) {
  const buf = await file.arrayBuffer();
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(1, SR, SR);
  let audio;
  try {
    audio = await ctx.decodeAudioData(buf);
  } catch (e) {
    throw new Error('Audio dari video ini ga bisa dibaca browser. Coba konversi dulu ke MP4 (H.264 + AAC).');
  }
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const out = new Float32Array(audio.length);
  const chs = audio.numberOfChannels;
  for (let c = 0; c < chs; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / chs;
  }
  return out;
}

// Split samples into pieces of ~targetSec, cutting at the quietest moment near each boundary.
export function splitAtSilence(samples, targetSec = 300, searchSec = 4) {
  const pieces = [];
  const total = samples.length;
  const target = targetSec * SR;
  const win = Math.floor(SR * 0.1);
  let start = 0;
  while (start < total) {
    let end = Math.min(total, start + target);
    if (end < total) {
      const from = Math.max(start + win, end - searchSec * SR);
      const to = Math.min(total - win, end + searchSec * SR);
      let best = end, bestE = Infinity;
      for (let i = from; i < to; i += win) {
        let e = 0;
        for (let j = i; j < i + win; j += 4) e += samples[j] * samples[j];
        if (e < bestE) { bestE = e; best = i + (win >> 1); }
      }
      end = best;
    }
    pieces.push({ offset: start / SR, samples: samples.subarray(start, end) });
    start = end;
  }
  return pieces;
}

export function encodeWav(samples, sampleRate = SR) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
