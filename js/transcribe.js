// Transcription: local Whisper (worker) or Groq/OpenAI Whisper API.
import { decodeToMono16k, splitAtSilence, encodeWav, SR } from './audio.js';

let worker = null;
let reqId = 0;

function getWorker() {
  if (!worker) worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
  return worker;
}

function workerCall(payload, transfer, onMsg) {
  const w = getWorker();
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    const handler = (e) => {
      const m = e.data;
      if (m.type === 'load-progress') { onMsg?.(m); return; }
      if (m.type === 'error') { w.removeEventListener('message', handler); reject(new Error(m.message)); return; }
      if (m.type === 'loaded' || (m.type === 'result' && m.id === id)) {
        w.removeEventListener('message', handler);
        resolve(m);
      }
    };
    w.addEventListener('message', handler);
    w.postMessage({ ...payload, id }, transfer || []);
  });
}

export function cancelTranscription() {
  if (worker) { worker.terminate(); worker = null; }
}

const r2 = (n) => Math.round(n * 100) / 100;

// Turn segments into word list with estimated timings (proportional to length).
export function wordsFromSegments(segments) {
  const words = [];
  for (const s of segments) {
    const toks = s.text.trim().split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const dur = Math.max(0.05, s.end - s.start);
    const weights = toks.map((t) => t.length + 1);
    const sum = weights.reduce((a, b) => a + b, 0);
    let t = s.start;
    toks.forEach((tok, i) => {
      const d = (weights[i] / sum) * dur;
      words.push({ text: tok, start: r2(t), end: r2(t + d) });
      t += d;
    });
  }
  return words;
}

function cleanSegments(segs) {
  return segs
    .map((s) => ({ start: r2(s.start), end: r2(s.end), text: (s.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((s) => s.text && s.end > s.start && !/^\[.*\]$|^\(.*\)$/.test(s.text));
}

// --------------------------------------------------------------------

export async function transcribe(file, { engine, language, settings, onStage, onProgress, onText }) {
  onStage('audio');
  onProgress(0.02, 'Ambil audio dari video…');
  const samples = await decodeToMono16k(file);
  const totalSec = samples.length / SR;

  if (engine === 'local') return transcribeLocal(samples, totalSec, { language, settings, onStage, onProgress, onText });
  return transcribeApi(samples, totalSec, { engine, language, settings, onStage, onProgress, onText });
}

async function transcribeLocal(samples, totalSec, { language, settings, onStage, onProgress, onText }) {
  onStage('model');
  onProgress(0.05, 'Download model Whisper (cuma sekali)…');
  const files = {};
  const loaded = await workerCall({ type: 'load', model: settings.whisperModel }, null, (m) => {
    files[m.file] = m;
    let l = 0, t = 0;
    Object.values(files).forEach((f) => { l += f.loaded; t += f.total; });
    onProgress(0.05 + 0.1 * (l / t), `Download model… ${(l / 1e6).toFixed(0)} / ${(t / 1e6).toFixed(0)} MB`);
  });

  onStage('transcribe');
  const pieces = splitAtSilence(samples, 120);
  const segments = [];
  const startT = performance.now();
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const done = p.offset / totalSec;
    let eta = '';
    if (i > 0) {
      const el = (performance.now() - startT) / 1000;
      const rem = (el / done) * (1 - done);
      eta = ` · sisa ±${Math.ceil(rem / 60)} menit`;
    }
    onProgress(0.15 + 0.7 * done, `Transkrip ${fmt(p.offset)} / ${fmt(totalSec)} (${loaded.device === 'webgpu' ? 'GPU' : 'CPU'})${eta}`);
    const copy = new Float32Array(p.samples);
    const res = await workerCall({ type: 'transcribe', audio: copy, language }, [copy.buffer]);
    const pieceDur = p.samples.length / SR;
    for (const c of res.chunks) {
      const [a, b] = c.timestamp || [0, null];
      const s = p.offset + (a ?? 0);
      const e = p.offset + Math.min(b ?? pieceDur, pieceDur);
      segments.push({ start: s, end: Math.max(e, s + 0.3), text: c.text });
    }
    onText(res.text);
  }
  const segs = cleanSegments(segments);
  return { segments: segs, words: wordsFromSegments(segs), duration: totalSec };
}

async function transcribeApi(samples, totalSec, { engine, language, settings, onStage, onProgress, onText }) {
  const cfg = engine === 'groq'
    ? { url: 'https://api.groq.com/openai/v1/audio/transcriptions', key: settings.groqKey, model: 'whisper-large-v3-turbo' }
    : { url: 'https://api.openai.com/v1/audio/transcriptions', key: settings.openaiKey, model: 'whisper-1' };
  if (!cfg.key) throw new Error(`API key ${engine === 'groq' ? 'Groq' : 'OpenAI'} belum diisi. Buka ⚙ Setting dulu.`);

  onStage('model', true);
  onStage('transcribe');
  const pieces = splitAtSilence(samples, 600); // 10 min ≈ 19 MB WAV (< 25 MB limit)
  const segments = [];
  const words = [];
  const langCode = { indonesian: 'id', english: 'en' }[language];

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    onProgress(0.1 + 0.75 * (p.offset / totalSec), `Kirim bagian ${i + 1}/${pieces.length} ke ${engine === 'groq' ? 'Groq' : 'OpenAI'}…`);
    const fd = new FormData();
    fd.append('file', encodeWav(p.samples), `part${i}.wav`);
    fd.append('model', cfg.model);
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'segment');
    fd.append('timestamp_granularities[]', 'word');
    if (langCode) fd.append('language', langCode);

    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(cfg.url, { method: 'POST', headers: { Authorization: `Bearer ${cfg.key}` }, body: fd });
      if (res.status !== 429) break;
      const wait = Number(res.headers.get('retry-after')) || 20;
      onProgress(0.1 + 0.75 * (p.offset / totalSec), `Kena limit, nunggu ${wait} detik…`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Transkrip API gagal (${res.status}): ${t.slice(0, 200)}`);
    }
    const j = await res.json();
    (j.segments || []).forEach((s) => segments.push({ start: p.offset + s.start, end: p.offset + s.end, text: s.text }));
    (j.words || []).forEach((w) => words.push({ text: w.word.trim(), start: r2(p.offset + w.start), end: r2(p.offset + w.end) }));
    onText(j.text || '');
  }
  const segs = cleanSegments(segments);
  return { segments: segs, words: words.length > 10 ? words.filter((w) => w.text) : wordsFromSegments(segs), duration: totalSec };
}

export function fmt(sec) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
