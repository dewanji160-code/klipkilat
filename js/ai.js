// Picks the best moments from a transcript: with an LLM (if a key is set) or with heuristics.
import { fmt } from './transcribe.js';

export const DEFAULT_MODELS = {
  groq: 'llama-3.3-70b-versatile',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-5-5',
};

export function aiReady(s) {
  if (s.provider === 'groq') return !!s.groqKey;
  if (s.provider === 'openai') return !!s.openaiKey;
  if (s.provider === 'anthropic') return !!s.anthropicKey;
  if (s.provider === 'custom') return !!(s.customBase && s.customModel);
  return false;
}

export async function pickClips(transcript, opts, settings, onProgress) {
  let clips = [];
  if (aiReady(settings)) {
    try {
      clips = await pickWithLLM(transcript, opts, settings, onProgress);
    } catch (e) {
      console.warn(e);
      opts.onWarn?.(`AI gagal (${e.message}). Pakai mode dasar dulu.`);
      clips = [];
    }
  }
  if (!clips.length) clips = pickWithHeuristics(transcript, opts);
  return clips
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.count)
    .map((c, i) => ({ ...c, id: `c${Date.now().toString(36)}${i}` }));
}

// ---------------------------------------------------------------- LLM

const SYSTEM = `Kamu adalah editor video short-form (TikTok, Reels, YouTube Shorts) kelas dunia.
Tugasmu: dari transkrip ber-timestamp, pilih momen yang paling berpotensi viral sebagai klip berdiri sendiri.
Kriteria klip bagus:
- 1-3 detik pertama punya HOOK kuat (pertanyaan, pernyataan berani, fakta mengejutkan, konflik, emosi).
- Bisa dipahami tanpa konteks sebelumnya, punya awal dan akhir yang jelas (ide selesai, punchline, kesimpulan).
- Isi bernilai: lucu, kontroversial, insight, tips praktis, cerita personal, atau emosional.
- Mulai tepat di awal kalimat, selesai di akhir kalimat. Jangan potong di tengah kalimat.
Balas HANYA JSON valid dengan format:
{"clips":[{"start":12.3,"end":48.9,"title":"judul hook singkat maks 8 kata, bahasa sama dengan video","reason":"alasan singkat kenapa ini bakal viral","score":87}]}
score = 0-100 potensi viral. start/end dalam detik (angka), ambil dari timestamp transkrip.`;

function buildTranscriptText(segments, from = 0, to = Infinity) {
  return segments
    .filter((s) => s.start >= from && s.start < to)
    .map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text}`)
    .join('\n');
}

async function pickWithLLM(tr, opts, settings, onProgress) {
  // Chunk transcript so it fits free-tier token limits (~18k chars per call)
  const chunks = [];
  let cur = [], len = 0;
  for (const s of tr.segments) {
    const l = s.text.length + 20;
    if (len + l > 18000 && cur.length) { chunks.push(cur); cur = []; len = 0; }
    cur.push(s); len += l;
  }
  if (cur.length) chunks.push(cur);

  const perChunk = Math.max(2, Math.ceil((opts.count * 1.6) / chunks.length));
  const all = [];
  for (let i = 0; i < chunks.length; i++) {
    onProgress?.(i / chunks.length, `AI lagi baca transkrip bagian ${i + 1}/${chunks.length}…`);
    const segs = chunks[i];
    const user = `Durasi tiap klip: ${opts.min}-${opts.max} detik.
Pilih sampai ${perChunk} klip terbaik (boleh lebih sedikit kalau memang ga ada yang bagus). Jangan tumpang tindih.

TRANSKRIP:
${buildTranscriptText(segs)}`;
    const text = await chat(settings, SYSTEM, user);
    const json = parseJson(text);
    (json.clips || []).forEach((c) => all.push(c));
  }

  const snapped = all
    .map((c) => snapClip(tr.segments, Number(c.start), Number(c.end), opts))
    .map((c, i) => c && ({ ...c, title: String(all[i].title || '').trim(), reason: String(all[i].reason || '').trim(), score: clampScore(all[i].score), source: 'ai' }))
    .filter(Boolean);
  return dedupe(snapped);
}

function clampScore(s) { s = Math.round(Number(s) || 50); return Math.max(1, Math.min(99, s)); }

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  throw new Error('Jawaban AI bukan JSON');
}

async function chat(s, system, user) {
  if (s.provider === 'anthropic') {
    const res = await fetchRetry('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.anthropicKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: s.anthropicModel || DEFAULT_MODELS.anthropic,
        max_tokens: 4000,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    const j = await res.json();
    return (j.content || []).map((b) => b.text || '').join('');
  }

  const cfg = {
    groq: { base: 'https://api.groq.com/openai/v1', key: s.groqKey, model: s.groqModel || DEFAULT_MODELS.groq },
    openai: { base: 'https://api.openai.com/v1', key: s.openaiKey, model: s.openaiModel || DEFAULT_MODELS.openai },
    custom: { base: (s.customBase || '').replace(/\/+$/, ''), key: s.customKey, model: s.customModel },
  }[s.provider];

  const body = {
    model: cfg.model,
    temperature: 0.4,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_object' },
  };
  const headers = { 'content-type': 'application/json' };
  if (cfg.key) headers.Authorization = `Bearer ${cfg.key}`;
  let res = await fetchRetry(`${cfg.base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, true);
  if (res.status === 400) {
    delete body.response_format; // some providers don't support it
    res = await fetchRetry(`${cfg.base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) });
  } else if (!res.ok) {
    throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
  }
  const j = await res.json();
  return j.choices?.[0]?.message?.content || '';
}

async function fetchRetry(url, init, allow400 = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, init);
    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      const wait = Number(res.headers.get('retry-after')) || 15 * (attempt + 1);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (res.ok || (allow400 && res.status === 400)) return res;
    throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
  }
  throw new Error('Kena rate limit terus, coba lagi sebentar lagi');
}

// --------------------------------------------------------- snapping

// Snap a rough [start,end] to sentence/segment boundaries and enforce duration.
export function snapClip(segments, start, end, opts) {
  if (!isFinite(start) || !isFinite(end) || !segments.length) return null;
  let si = segments.findIndex((s) => s.end > start + 0.3);
  if (si < 0) return null;
  // prefer a segment that starts near the requested start
  if (Math.abs(segments[si].start - start) > 1.5 && si + 1 < segments.length && segments[si + 1].start - start < 2) si++;
  let ei = si;
  while (ei + 1 < segments.length && segments[ei + 1].start < end - 0.5) ei++;
  // enforce min duration
  while (segments[ei].end - segments[si].start < opts.min && ei + 1 < segments.length) ei++;
  // enforce max duration (allow small overflow)
  while (segments[ei].end - segments[si].start > opts.max + 8 && ei > si) ei--;
  const s = segments[si].start, e = segments[ei].end;
  if (e - s < Math.min(8, opts.min * 0.5)) return null;
  return { start: Math.max(0, s - 0.15), end: e + 0.25 };
}

function overlap(a, b) {
  const o = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return o / Math.min(a.end - a.start, b.end - b.start);
}

function dedupe(clips) {
  const out = [];
  [...clips].sort((a, b) => b.score - a.score).forEach((c) => {
    if (!out.some((o) => overlap(o, c) > 0.35)) out.push(c);
  });
  return out;
}

// ------------------------------------------------------- heuristics

const HOOK = /\b(kenapa|gimana|bagaimana|apa(kah)?|rahasia|jangan|ternyata|sebenarnya|sebenernya|gila|parah|serius|bayangin|pernah|kesalahan|salah|cara|tips|trik|penting|pertama|kalian|lo|lu|gue|gua|banget|nggak|ga|jujur|fakta|bohong|uang|duit|juta|miliar|why|how|what|never|secret|mistake|truth|actually|crazy|insane|money|million|stop|nobody|everyone)\b/i;
const EMO = /\b(anjir|wkwk|haha|astaga|wow|gokil|takut|sedih|marah|bangga|nangis|cinta|benci|kaget|shock|love|hate|scared|amazing|terrible|best|worst|terbaik|terburuk)\b/i;
const FILLER = /\b(eh|em|emm|hmm|uh|um|anu|apa namanya|like)\b/gi;

export function pickWithHeuristics(tr, opts) {
  const segs = tr.segments;
  const cands = [];
  for (let i = 0; i < segs.length; i++) {
    let j = i;
    while (j + 1 < segs.length && segs[j].end - segs[i].start < opts.min) j++;
    const dur = segs[j].end - segs[i].start;
    if (dur < opts.min * 0.7 || dur > opts.max + 8) continue;
    // try to extend until a sentence ends, within max
    while (j + 1 < segs.length && !/[.!?]["']?$/.test(segs[j].text) && segs[j + 1].end - segs[i].start <= opts.max) j++;

    const window = segs.slice(i, j + 1);
    const text = window.map((s) => s.text).join(' ');
    const first = segs[i].text;
    const words = text.split(/\s+/).length;
    const d = segs[j].end - segs[i].start;
    const wps = words / d;

    let score = 40;
    if (/\?/.test(first)) score += 14;
    if (HOOK.test(first)) score += 12;
    score += Math.min(12, (text.match(/\?/g) || []).length * 3);
    score += Math.min(10, (text.match(/!/g) || []).length * 3);
    score += Math.min(10, (text.match(HOOK_G()) || []).length * 1.2);
    score += Math.min(10, (text.match(EMO_G()) || []).length * 3);
    score += Math.min(6, (text.match(/\d+/g) || []).length * 2);
    score += wps > 2.2 && wps < 4.2 ? 6 : wps < 1.4 ? -10 : 0;
    score -= Math.min(10, (text.match(FILLER) || []).length * 1.5);
    if (/^(dan|terus|jadi|tapi|and|so|but|yang)\b/i.test(first)) score -= 8; // starts mid-thought
    if (/[.!?]["']?$/.test(segs[j].text)) score += 4;

    cands.push({
      start: Math.max(0, segs[i].start - 0.15),
      end: segs[j].end + 0.25,
      score: clampScore(score),
      title: makeTitle(first),
      reason: 'Dipilih otomatis berdasarkan hook di awal, energi bicara, dan kata-kata yang memancing emosi. Masukin API key di Setting biar AI yang milih.',
      source: 'heuristic',
    });
  }
  return dedupe(cands);
}

function HOOK_G() { return new RegExp(HOOK.source, 'gi'); }
function EMO_G() { return new RegExp(EMO.source, 'gi'); }

function makeTitle(text) {
  const sentence = text.split(/(?<=[.!?])\s/)[0].replace(/[.,]+$/, '');
  const w = sentence.split(/\s+/);
  return w.length > 9 ? w.slice(0, 9).join(' ') + '…' : sentence;
}

export function clipLabel(c) { return `${fmt(c.start)} – ${fmt(c.end)} · ${Math.round(c.end - c.start)}s`; }
