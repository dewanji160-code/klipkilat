// Frame-accurate MP4 export with WebCodecs + mp4-muxer.
// - Video frames are pulled from the <video> by playing it at up to 2x (requestVideoFrameCallback).
//   Every frame gets an exact timestamp, so the result never freezes or drifts. If the tab is hidden,
//   export pauses and resumes automatically when the user comes back.
// - Audio is decoded from the original file and encoded separately, so it is always in sync.
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.mjs';

const FPS = 30;
const AUDIO_SR = 48000;

export function webCodecsSupported() {
  return typeof window.VideoEncoder === 'function' && typeof window.AudioEncoder === 'function'
    && typeof window.VideoFrame === 'function' && typeof window.AudioData === 'function';
}

// Decode the whole file once at 48 kHz (cached per file).
let audioCache = { file: null, buffer: null };
export async function getAudio48k(file) {
  if (audioCache.file === file && audioCache.buffer) return audioCache.buffer;
  audioCache = { file: null, buffer: null };
  const ab = await file.arrayBuffer();
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const buffer = await new Ctx(2, AUDIO_SR, AUDIO_SR).decodeAudioData(ab);
  audioCache = { file, buffer };
  return buffer;
}

async function pickVideoConfig(width, height, bitrate) {
  const codecs = ['avc1.640028', 'avc1.4d0028', 'avc1.42002a', 'avc1.640033'];
  for (const codec of codecs) {
    const cfg = { codec, width, height, bitrate, framerate: FPS, latencyMode: 'quality', avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { cfg, mux: 'avc' }; } catch {}
  }
  const vp9 = { codec: 'vp09.00.40.08', width, height, bitrate, framerate: FPS };
  try { if ((await VideoEncoder.isConfigSupported(vp9)).supported) return { cfg: vp9, mux: 'vp9' }; } catch {}
  throw new Error('Encoder video ga tersedia di browser ini');
}

async function pickAudioConfig(channels) {
  const aac = { codec: 'mp4a.40.2', sampleRate: AUDIO_SR, numberOfChannels: channels, bitrate: 160000 };
  try { if ((await AudioEncoder.isConfigSupported(aac)).supported) return { cfg: aac, mux: 'aac' }; } catch {}
  const opus = { codec: 'opus', sampleRate: AUDIO_SR, numberOfChannels: channels, bitrate: 160000 };
  try { if ((await AudioEncoder.isConfigSupported(opus)).supported) return { cfg: opus, mux: 'opus' }; } catch {}
  return null;
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; video.removeEventListener('seeked', fin); resolve(); };
    video.addEventListener('seeked', fin);
    video.currentTime = t;
    setTimeout(fin, 3000);
  });
}

/**
 * opts: { video, file, clip, width, height, draw(t), isStopped(), onProgress(p) }
 * Returns a Blob (video/mp4).
 */
export async function exportMp4(opts) {
  const { video, file, clip, width, height, draw, isStopped, onProgress } = opts;
  const dur = clip.end - clip.start;

  // ---------- audio first (so a decode failure happens before we spend time on video)
  // If this fails (e.g. not enough memory for a long video) the caller falls back to the real-time recorder.
  const audioBuf = await getAudio48k(file);
  const channels = audioBuf ? Math.min(2, audioBuf.numberOfChannels) : 0;
  const audioPick = audioBuf ? await pickAudioConfig(channels) : null;

  const bitrate = width >= 1080 ? 12e6 : 7e6;
  const vPick = await pickVideoConfig(width, height, bitrate);

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: vPick.mux, width, height, frameRate: FPS },
    ...(audioPick && { audio: { codec: audioPick.mux, numberOfChannels: channels, sampleRate: AUDIO_SR } }),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encErr = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { encErr = e; } });
  venc.configure(vPick.cfg);

  // ---------- encode audio
  if (audioPick) {
    const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { encErr = e; } });
    aenc.configure(audioPick.cfg);
    const s0 = Math.max(0, Math.floor(clip.start * AUDIO_SR));
    const s1 = Math.min(audioBuf.length, Math.floor(clip.end * AUDIO_SR));
    const chans = [];
    for (let c = 0; c < channels; c++) chans.push(audioBuf.getChannelData(Math.min(c, audioBuf.numberOfChannels - 1)));
    const fade = Math.floor(AUDIO_SR * 0.012);
    const CH = 4800;
    for (let i = s0; i < s1; i += CH) {
      const n = Math.min(CH, s1 - i);
      const data = new Float32Array(n * channels);
      for (let c = 0; c < channels; c++) {
        const seg = chans[c].subarray(i, i + n);
        data.set(seg, c * n);
        // tiny fades so the clip doesn't start/end with a click
        for (let k = 0; k < n; k++) {
          const g = Math.min(1, (i + k - s0) / fade, (s1 - (i + k)) / fade);
          if (g < 1) data[c * n + k] *= Math.max(0, g);
        }
      }
      aenc.encode(new AudioData({ format: 'f32-planar', sampleRate: AUDIO_SR, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round(((i - s0) / AUDIO_SR) * 1e6), data }));
      if (aenc.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 0));
    }
    await aenc.flush();
    aenc.close();
  }

  // ---------- encode video frames
  const canvas = opts.canvas;
  let frameIndex = 0;
  let lastT = -1;
  const encodeAt = async (t) => {
    if (encErr) throw encErr;
    draw(t);
    const ts = Math.round((t - clip.start) * 1e6);
    const frame = new VideoFrame(canvas, { timestamp: ts, duration: Math.round(1e6 / FPS) });
    venc.encode(frame, { keyFrame: frameIndex % (FPS * 2) === 0 });
    frame.close();
    frameIndex++;
    lastT = t;
    onProgress?.(Math.min(1, (t - clip.start) / dur));
    while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
  };

  const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const step = 1 / FPS;

  // Play-based capture: fast while the tab is visible.
  const playSegment = (from) => new Promise((resolve, reject) => {
    let rate = 2;
    let started = performance.now(), mediaStart = from, encodedHere = 0;
    const finish = (pos) => { video.pause(); video.playbackRate = 1; resolve(pos); };
    const onFrame = async (_now, meta) => {
      try {
        const t = meta.mediaTime;
        if (isStopped() || t >= clip.end || video.ended) return finish(clip.end);
        if (document.hidden) return finish(lastT + step);
        if (t - lastT >= step - 0.004) {
          // pause while encoding if the encoder falls behind
          if (venc.encodeQueueSize > 4) { video.pause(); await encodeAt(t); await video.play(); }
          else await encodeAt(t);
          encodedHere++;
        }
        // adapt speed: if we capture well under the target fps, drop to 1x
        const mediaEl = t - mediaStart;
        if (rate > 1 && mediaEl > 1.5 && encodedHere / mediaEl < FPS * 0.75) { rate = 1; video.playbackRate = 1; }
        video.requestVideoFrameCallback(onFrame);
      } catch (e) { video.pause(); reject(e); }
    };
    seekTo(video, from).then(() => {
      video.playbackRate = rate;
      video.requestVideoFrameCallback(onFrame);
      video.play().catch(reject);
    });
  });

  // In a background tab Chrome stops decoding video frames, so we pause and wait until the user comes back.
  const waitVisible = () => new Promise((resolve) => {
    if (!document.hidden || isStopped()) return resolve();
    opts.onPause?.(true);
    const iv = setInterval(() => { if (!document.hidden || isStopped()) { clearInterval(iv); document.removeEventListener('visibilitychange', on); opts.onPause?.(false); resolve(); } }, 500);
    const on = () => { if (!document.hidden) { clearInterval(iv); document.removeEventListener('visibilitychange', on); opts.onPause?.(false); resolve(); } };
    document.addEventListener('visibilitychange', on);
  });

  if (!hasRVFC) throw new Error('requestVideoFrameCallback ga tersedia');
  let pos = clip.start;
  while (pos < clip.end - 0.001 && !isStopped()) {
    await waitVisible();
    if (isStopped()) break;
    pos = await playSegment(pos);
  }

  await venc.flush();
  venc.close();
  if (encErr) throw encErr;
  if (isStopped()) return null;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}
