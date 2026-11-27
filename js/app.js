import { transcribe, cancelTranscription, fmt } from './transcribe.js';
import { pickClips, aiReady, DEFAULT_MODELS, clipLabel } from './ai.js';
import { drawFrame, buildGroups, ensureFaceDetector, updateFace, PRESETS, COLORS, pickMime, toSrt } from './render.js';
import { exportMp4, webCodecsSupported } from './export.js';

const $ = (id) => document.getElementById(id);
const video = $('srcVideo');
const canvas = $('preview');
const ctx = canvas.getContext('2d');

// ---------------------------------------------------------------- storage
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

const DEFAULT_SETTINGS = {
  provider: 'none',
  groqKey: '', groqModel: DEFAULT_MODELS.groq,
  openaiKey: '', openaiModel: DEFAULT_MODELS.openai,
  anthropicKey: '', anthropicModel: DEFAULT_MODELS.anthropic,
  customBase: '', customKey: '', customModel: '',
  whisperModel: 'Xenova/whisper-base',
};
const DEFAULT_STYLE = { preset: 'bold', color: COLORS[0], perGroup: 3, size: 100, posY: 72, upper: true, pop: true, emoji: true, bar: false, titleMode: '3' };

let settings = { ...DEFAULT_SETTINGS, ...store.get('kk_settings', {}) };
let style = { ...DEFAULT_STYLE, ...store.get('kk_style', {}) };

// ---------------------------------------------------------------- app state
const app = {
  file: null,
  url: null,
  transcript: null, // {segments, words, duration}
  clips: [],
  current: -1,
  cancelled: false,
  exporting: null,
};
const render = { camX: null, targetX: null, snap: true, groups: null, groupsKey: '' };

// ---------------------------------------------------------------- helpers
function toast(msg, isErr = false, ms = 4000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('err', isErr);
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function show(view) {
  ['viewUpload', 'viewProgress', 'viewWork'].forEach((v) => $(v).classList.toggle('hidden', v !== view));
  $('btnNew').classList.toggle('hidden', view === 'viewUpload');
}
function parseTime(str) {
  const parts = String(str).trim().split(':').map(Number);
  if (parts.some(isNaN)) return NaN;
  return parts.reduce((a, b) => a * 60 + b, 0);
}
function fmtPrecise(sec) {
  const m = Math.floor(sec / 60), s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}
function seek(t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = t;
    setTimeout(done, 1500);
  });
}
const curClip = () => app.clips[app.current];
const slug = (s) => (s || 'klip').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'klip';

// Raw (unshifted) words around the clip; wide margin so shifting can pull words in.
function clipWordsRaw(clip) {
  const src = clip.words || app.transcript?.words || [];
  const m = 4 + (clip.end - clip.start) * 1.2;
  return src.filter((w) => w.end > clip.start - m && w.start < clip.end + m);
}
// Subtitle timing transform: offset (seconds) + speed (1 = normal, >1 = text runs faster).
function toDisp(c, t) { return c.start + (t + (c.subOffset || 0) - c.start) / (c.subSpeed || 1); }
function toRaw(c, T) { return c.start + (T - c.start) * (c.subSpeed || 1) - (c.subOffset || 0); }
// Words with the clip's subtitle offset applied, limited to the clip.
function clipWords(clip) {
  if (clip.lines) {
    return clip.lines.flatMap((L) => L.words).sort((a, b) => a.start - b.start)
      .map((w) => ({ text: w.text, start: toDisp(clip, w.start), end: toDisp(clip, w.end), ref: w }))
      .filter((w) => w.end > clip.start && w.start < clip.end);
  }
  return clipWordsRaw(clip)
    .map((w) => ({ text: w.text, start: toDisp(clip, w.start), end: toDisp(clip, w.end), ref: w }))
    .filter((w) => w.end > clip.start && w.start < clip.end);
}
// Caption "lines" shown one at a time. Auto-built from words, or the clip's own edited lines.
function groupsFor(c) {
  if (!c.lines) return buildGroups(clipWords(c), style.perGroup);
  return c.lines
    .map((L) => {
      const words = L.words.map((w) => ({ text: w.text, start: toDisp(c, w.start), end: toDisp(c, w.end), ref: w }));
      return { line: L, words, start: words[0].start, end: words[words.length - 1].end };
    })
    .filter((g) => g.words.length && g.end > c.start && g.start < c.end)
    .sort((a, b) => a.start - b.start);
}
// Switch the clip to editable lines (keeps current timing).
function ensureLines(c) {
  if (c.lines) return;
  c.lines = buildGroups(clipWords(c), style.perGroup)
    .map((g) => ({ words: g.words.map((w) => ({ text: w.text, start: toRaw(c, w.start), end: toRaw(c, w.end) })) }));
}

// ---------------------------------------------------------------- settings UI
function updateBadge() {
  const b = $('aiBadge');
  const on = aiReady(settings);
  const names = { groq: 'Groq', openai: 'OpenAI', anthropic: 'Claude', custom: 'Custom' };
  b.textContent = on ? `AI: ${names[settings.provider]}` : 'AI: mode dasar';
  b.classList.toggle('on', on);
}
function openSettings() {
  const map = { setProvider: 'provider', setGroqKey: 'groqKey', setGroqModel: 'groqModel', setOpenaiKey: 'openaiKey', setOpenaiModel: 'openaiModel',
    setAnthropicKey: 'anthropicKey', setAnthropicModel: 'anthropicModel', setCustomBase: 'customBase', setCustomKey: 'customKey', setCustomModel: 'customModel', setWhisper: 'whisperModel' };
  Object.entries(map).forEach(([id, k]) => { $(id).value = settings[k] ?? ''; });
  showProv();
  $('settingsDlg').showModal();
  $('btnSaveSettings').onclick = () => {
    Object.entries(map).forEach(([id, k]) => { settings[k] = $(id).value.trim(); });
    store.set('kk_settings', settings);
    updateBadge();
    toast('Setting disimpan ✓');
  };
}
function showProv() {
  const p = $('setProvider').value;
  document.querySelectorAll('.prov').forEach((el) => el.classList.toggle('show', el.dataset.prov === p));
}
$('setProvider').addEventListener('change', showProv);
$('btnSettings').addEventListener('click', openSettings);

// ---------------------------------------------------------------- upload
function setFile(file) {
  if (!file) return;
  if (!/^(video|audio)\//.test(file.type) && !/\.(mp4|mov|webm|mkv|m4v|mp3|wav|m4a)$/i.test(file.name)) {
    toast('File-nya harus video ya bro', true);
    return;
  }
  app.file = file;
  if (app.url) URL.revokeObjectURL(app.url);
  app.url = URL.createObjectURL(file);
  const tv = $('thumbVideo');
  tv.src = app.url;
  tv.onloadedmetadata = () => {
    tv.currentTime = Math.min(5, tv.duration / 3);
    $('fileMeta').textContent = `${fmt(tv.duration)} · ${(file.size / 1e6).toFixed(0)} MB${tv.videoWidth ? ` · ${tv.videoWidth}×${tv.videoHeight}` : ''}`;
  };
  $('fileName').textContent = file.name;
  $('fileMeta').textContent = `${(file.size / 1e6).toFixed(0)} MB`;
  $('dropzone').classList.add('hidden');
  $('fileInfo').classList.remove('hidden');
  $('btnProcess').disabled = false;
}
$('fileInput').addEventListener('change', (e) => setFile(e.target.files[0]));
$('btnChangeFile').addEventListener('click', () => $('fileInput').click());
const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', (e) => setFile(e.dataTransfer.files[0]));

$('optEngine').value = store.get('kk_engine', 'local');
$('optEngine').addEventListener('change', () => store.set('kk_engine', $('optEngine').value));

// ---------------------------------------------------------------- processing
const STAGES = ['audio', 'model', 'transcribe', 'ai'];
function setStage(name, skip = false) {
  const idx = STAGES.indexOf(name);
  document.querySelectorAll('#stageList li').forEach((li) => {
    const i = STAGES.indexOf(li.dataset.stage);
    if (i === idx) { li.className = skip ? 'skip' : 'active'; }
    else if (i < idx && !li.classList.contains('skip')) li.className = 'done';
    else if (i > idx) li.className = '';
  });
}
function setProgress(p, text) {
  $('progressFill').style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
  if (text) $('progressText').textContent = text;
}
function cacheKey(f) { return `kk_tr_${f.name}_${f.size}_${f.lastModified}_${$('optLang').value}`; }

function clipOpts() {
  const [min, max] = $('optDuration').value.split('-').map(Number);
  return { min, max, count: Number($('optCount').value), onWarn: (m) => toast(m, true, 6000) };
}

$('btnProcess').addEventListener('click', async () => {
  if (!app.file) return;
  app.cancelled = false;
  show('viewProgress');
  $('liveTranscript').textContent = '';
  setProgress(0, 'Mulai…');
  try {
    const key = cacheKey(app.file);
    const cached = store.get(key, null);
    if (cached?.segments?.length) {
      ['audio', 'model', 'transcribe'].forEach((s) => setStage(s, false));
      setStage('ai');
      setProgress(0.85, 'Transkrip video ini udah ada di cache, langsung lanjut ✓');
      app.transcript = cached;
    } else {
      app.transcript = await transcribe(app.file, {
        engine: $('optEngine').value,
        language: $('optLang').value,
        settings,
        onStage: setStage,
        onProgress: setProgress,
        onText: (t) => { const el = $('liveTranscript'); el.textContent += t + ' '; el.scrollTop = el.scrollHeight; },
      });
      if (app.cancelled) return;
      if (!app.transcript.segments.length) throw new Error('Ga ada suara/omongan yang kedeteksi di video ini.');
      store.set(key, app.transcript);
    }
    if (app.cancelled) return;
    setStage('ai');
    setProgress(0.88, aiReady(settings) ? 'AI lagi milih momen terbaik…' : 'Milih momen terbaik (mode dasar)…');
    const clips = await pickClips(app.transcript, clipOpts(), settings, (p, t) => setProgress(0.88 + 0.1 * p, t));
    if (app.cancelled) return;
    if (!clips.length) throw new Error('Ga nemu momen yang cocok. Coba ganti durasi klip.');
    setProgress(1, 'Beres!');
    await openWorkspace(clips);
  } catch (e) {
    if (app.cancelled) return;
    console.error(e);
    show('viewUpload');
    toast(e.message || String(e), true, 8000);
  }
});

$('btnCancel').addEventListener('click', () => {
  app.cancelled = true;
  cancelTranscription();
  show('viewUpload');
  toast('Dibatalin');
});

// ---------------------------------------------------------------- workspace
const defaultsForClip = (c) => ({ frame: $('optFrame').value, autoFace: true, cropX: 50, panY: 50, zoom: 1, splitRatio: 0.42, camOnTop: true, cam: { x: 0.72, y: 0.04, w: 0.26 }, ...c });
$('optFrame').value = store.get('kk_frame', 'blur');
$('optFrame').addEventListener('change', () => store.set('kk_frame', $('optFrame').value));

async function openWorkspace(clips) {
  app.clips = clips.map(defaultsForClip);
  layers = layers.filter((L) => L.scope === 'all'); // clip-only layers belong to old sessions
  saveLayers();
  show('viewWork');
  video.src = app.url;
  await new Promise((r) => { if (video.readyState >= 1) r(); else video.onloadedmetadata = r; });
  try { await Promise.all(['400 40px Anton', '900 40px Inter', '800 40px Inter'].map((f) => document.fonts.load(f))); } catch {}
  renderClipList();
  selectClip(0);
  if (app.clips.some((c) => c.autoFace && c.frame === 'fill')) ensureFaceDetector().catch(() => toast('Deteksi wajah gagal dimuat, pakai geser manual aja', true));
}

function scoreClass(s) { return s >= 75 ? '' : s >= 55 ? 'mid' : 'low'; }
function renderClipList() {
  $('clipCount').textContent = `(${app.clips.length})`;
  const list = $('clipList');
  list.innerHTML = '';
  app.clips.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'clip-card' + (i === app.current ? ' active' : '');
    b.innerHTML = `<div class="clip-top"><span class="score ${scoreClass(c.score)}">🔥 ${c.score}</span><span class="clip-time"></span></div><div class="clip-title"></div>${c.exported ? '<div class="clip-done">✓ udah di-export</div>' : ''}`;
    b.querySelector('.clip-time').textContent = clipLabel(c);
    b.querySelector('.clip-title').textContent = c.title || '(tanpa judul)';
    b.onclick = () => selectClip(i);
    list.appendChild(b);
  });
}

async function selectClip(i) {
  if (app.exporting) return;
  app.current = i;
  const c = curClip();
  document.querySelectorAll('.clip-card').forEach((el, j) => el.classList.toggle('active', j === i));
  if (!c) { drawNow(); return; }
  video.pause();
  render.snap = true; render.targetX = null; render.camX = 0.5; render.forceDetect = true;
  fillEditor();
  await seek(c.start);
  render.forceDetect = true;
  updateFace(video, render);
  drawNow();
}

function fillEditor() {
  const c = curClip();
  if (!c) return;
  $('edTitle').value = c.title || '';
  $('edStart').value = fmtPrecise(c.start);
  $('edEnd').value = fmtPrecise(c.end);
  $('edReason').textContent = c.reason || '';
  fillVideoTab();
  $('edWords').value = clipWords(c).map((w) => w.text).join(' ');
  fillTiming();
  renderLayerList();
}

function fillVideoTab() {
  const c = curClip(); if (!c) return;
  document.querySelectorAll('#frameSeg button').forEach((b) => b.classList.toggle('active', b.dataset.frame === c.frame));
  $('edZoom').value = Math.round((c.zoom || 1) * 100);
  $('zoomVal').textContent = `${Math.round((c.zoom || 1) * 100)}%`;
  $('edAutoFace').checked = !!c.autoFace;
  $('autoFaceRow').classList.toggle('hidden', c.frame !== 'fill');
  $('splitBox').classList.toggle('hidden', c.frame !== 'split');
  if (c.frame === 'split') {
    c.cam = c.cam || { x: 0.72, y: 0.04, w: 0.26 };
    $('edCamW').value = Math.round(c.cam.w * 100);
    $('edSplit').value = Math.round((c.splitRatio || 0.42) * 100);
    $('splitVal').textContent = `${Math.round((c.splitRatio || 0.42) * 100)}%`;
    $('edCamTop').checked = c.camOnTop !== false;
  }
}

function updateCardLabel() {
  const c = curClip();
  const card = document.querySelectorAll('.clip-card')[app.current];
  if (!card || !c) return;
  card.querySelector('.clip-time').textContent = clipLabel(c);
  card.querySelector('.clip-title').textContent = c.title || '(tanpa judul)';
}

// editor bindings
$('edTitle').addEventListener('input', (e) => { curClip().title = e.target.value; updateCardLabel(); drawNow(); });
function setBound(which, val) {
  const c = curClip();
  if (!c || isNaN(val)) return;
  const dur = video.duration || Infinity;
  if (which === 'start') c.start = Math.max(0, Math.min(val, c.end - 1));
  else c.end = Math.min(dur, Math.max(val, c.start + 1));
  $('edStart').value = fmtPrecise(c.start);
  $('edEnd').value = fmtPrecise(c.end);
  updateCardLabel();
  render.groupsKey = '';
  seek(which === 'start' ? c.start : Math.max(c.start, c.end - 2)).then(drawNow);
}
$('edStart').addEventListener('change', (e) => setBound('start', parseTime(e.target.value)));
$('edEnd').addEventListener('change', (e) => setBound('end', parseTime(e.target.value)));
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
  const c = curClip(); if (!c) return;
  const k = b.dataset.nudge; setBound(k, c[k] + Number(b.dataset.d) * 0.5);
}));
$('btnSetStart').addEventListener('click', () => setBound('start', video.currentTime));
$('btnSetEnd').addEventListener('click', () => setBound('end', video.currentTime));
// ---------------------------------------------------------------- video tab
document.querySelectorAll('#frameSeg button').forEach((b) => b.addEventListener('click', async () => {
  const c = curClip(); if (!c) return;
  c.frame = b.dataset.frame;
  fillVideoTab(); drawNow();
  if (c.frame === 'fill' && c.autoFace) ensureFaceDetector().then(() => { render.snap = true; render.forceDetect = true; }).catch(() => {});
}));
$('edZoom').addEventListener('input', (e) => { curClip().zoom = Number(e.target.value) / 100; $('zoomVal').textContent = `${e.target.value}%`; drawNow(); });
$('btnCenter').addEventListener('click', () => { const c = curClip(); c.cropX = 50; c.panY = 50; c.autoFace = false; fillVideoTab(); drawNow(); });
$('btnResetVideo').addEventListener('click', () => { const c = curClip(); c.cropX = 50; c.panY = 50; c.zoom = 1; fillVideoTab(); drawNow(); });
$('edAutoFace').addEventListener('change', async (e) => {
  const c = curClip(); c.autoFace = e.target.checked; fillVideoTab();
  if (c.autoFace) {
    try { await ensureFaceDetector(); render.snap = true; render.forceDetect = true; updateFace(video, render); }
    catch { toast('Deteksi wajah gagal dimuat', true); c.autoFace = false; fillVideoTab(); }
  }
  drawNow();
});
$('edCamW').addEventListener('input', (e) => { const c = curClip(); c.cam.w = Number(e.target.value) / 100; drawNow(); });
$('edSplit').addEventListener('input', (e) => { const c = curClip(); c.splitRatio = Number(e.target.value) / 100; $('splitVal').textContent = `${e.target.value}%`; drawNow(); });
$('edCamTop').addEventListener('change', (e) => { curClip().camOnTop = e.target.checked; drawNow(); });
$('btnFrameAll').addEventListener('click', () => {
  const c = curClip(); if (!c) return;
  app.clips.forEach((x) => {
    Object.assign(x, { frame: c.frame, autoFace: c.autoFace, cropX: c.cropX, panY: c.panY, zoom: c.zoom, splitRatio: c.splitRatio, camOnTop: c.camOnTop, cam: c.cam ? { ...c.cam } : undefined });
  });
  $('optFrame').value = c.frame; store.set('kk_frame', c.frame);
  toast(`Pengaturan video diterapin ke ${app.clips.length} klip ✓`);
});

// facecam picker: shows the full source frame with a draggable rectangle
const picker = $('camPicker');
const pctx = picker.getContext('2d');
function drawPicker() {
  const c = curClip();
  if (!c || c.frame !== 'split' || $('splitBox').classList.contains('hidden') || !video.videoWidth) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  const pw = picker.width, ph = Math.round(pw * vh / vw);
  if (picker.height !== ph) picker.height = ph;
  pctx.drawImage(video, 0, 0, pw, ph);
  const W = canvas.width, topH = W * 16 / 9 * (c.splitRatio || 0.42);
  const cw = c.cam.w * vw, ch = Math.min(vh, cw * (topH / W));
  const x = Math.max(0, Math.min(vw - cw, c.cam.x * vw)), y = Math.max(0, Math.min(vh - ch, c.cam.y * vh));
  const s = pw / vw;
  pctx.fillStyle = 'rgba(0,0,0,.45)';
  pctx.fillRect(0, 0, pw, ph);
  pctx.drawImage(video, x, y, cw, ch, x * s, y * s, cw * s, ch * s);
  pctx.strokeStyle = '#c6ff3d'; pctx.lineWidth = 2;
  pctx.strokeRect(x * s + 1, y * s + 1, cw * s - 2, ch * s - 2);
}
(() => {
  let drag = null;
  picker.addEventListener('pointerdown', (e) => {
    const c = curClip(); if (!c?.cam) return;
    picker.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, cx: c.cam.x, cy: c.cam.y };
  });
  picker.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const c = curClip(); const r = picker.getBoundingClientRect();
    c.cam.x = Math.max(0, Math.min(1 - c.cam.w, drag.cx + (e.clientX - drag.x) / r.width));
    c.cam.y = Math.max(0, Math.min(0.95, drag.cy + (e.clientY - drag.y) / r.height));
    drawNow();
  });
  ['pointerup', 'pointercancel'].forEach((ev) => picker.addEventListener(ev, () => { drag = null; }));
})();

// ---------------------------------------------------------------- layers
let layers = store.get('kk_layers', []);
const images = new Map();
render.images = images;
let selectedLayer = null;

function saveLayers() {
  if (!store.set('kk_layers', layers)) toast('Gambar kegedean buat disimpen permanen, tapi tetap kepake sampai halaman ditutup', true);
}
function loadImage(L) {
  if (L.type !== 'image' || images.has(L.id)) return;
  const img = new Image();
  img.onload = () => drawNow();
  img.src = L.src;
  images.set(L.id, img);
}
layers.forEach(loadImage);

function layersFor(c) { return layers.filter((L) => L.scope === 'all' || L.scope === c?.id); }
const selLayer = () => layers.find((L) => L.id === selectedLayer);

function addLayer(L) {
  layers.push({ id: 'L' + Date.now().toString(36), x: 0.5, y: 0.5, opacity: 1, timing: 'all', dur: 2.5, scope: 'all', ...L });
  const n = layers[layers.length - 1];
  loadImage(n);
  selectedLayer = n.id;
  saveLayers(); renderLayerList(); drawNow();
}

function renderLayerList() {
  const c = curClip();
  const list = $('layerList');
  list.innerHTML = '';
  const vis = layersFor(c);
  $('layerEmpty').classList.toggle('hidden', vis.length > 0);
  vis.slice().reverse().forEach((L) => {
    const b = document.createElement('button');
    b.className = 'layer-item' + (L.id === selectedLayer ? ' active' : '');
    const thumb = L.type === 'image' ? `<img alt="" src="${L.src}">` : '<span class="lt">T</span>';
    const when = { all: 'selalu', start: 'awal', end: 'akhir', range: 'atur' }[L.timing] || '';
    b.innerHTML = `${thumb}<span class="ln"></span><span class="lm">${when}${L.scope === 'all' ? ' · semua' : ''}</span>`;
    b.querySelector('.ln').textContent = L.type === 'image' ? (L.name || 'Gambar') : (L.text || 'Teks');
    b.onclick = () => { selectedLayer = L.id; renderLayerList(); drawNow(); };
    list.appendChild(b);
  });
  fillLayerProps();
}

function fillLayerProps() {
  const L = selLayer();
  $('layerProps').classList.toggle('hidden', !L);
  if (!L) return;
  const isText = L.type === 'text';
  $('lpTextRow').classList.toggle('hidden', !isText);
  $('lpTextStyle').classList.toggle('hidden', !isText);
  $('lpRoundRow').classList.toggle('hidden', isText);
  $('lpText').value = L.text || '';
  $('lpSize').value = isText ? Math.round((L.size || 0.06) * 1000) : Math.round(L.w * 100);
  $('lpSize').min = isText ? 20 : 4; $('lpSize').max = isText ? 160 : 100;
  $('lpColor').value = L.color || '#ffffff';
  $('lpBg').value = L.bg || 'shadow';
  $('lpBoxColor').value = L.boxColor || '#000000';
  $('lpBoxRow').classList.toggle('hidden', L.bg !== 'box');
  $('lpRound').checked = !!L.round;
  $('lpOpacity').value = Math.round((L.opacity ?? 1) * 100);
  $('lpTiming').value = L.timing || 'all';
  $('lpDur').value = L.dur ?? 2.5;
  $('lpFrom').value = L.from ?? 0;
  $('lpTo').value = L.to ?? 5;
  $('lpDurRow').classList.toggle('hidden', !['start', 'end'].includes(L.timing));
  $('lpRangeRow').classList.toggle('hidden', L.timing !== 'range');
  $('lpScope').value = L.scope === 'all' ? 'all' : 'clip';
}

function bindLayer(id, ev, fn) {
  $(id).addEventListener(ev, (e) => { const L = selLayer(); if (!L) return; fn(L, e.target); saveLayers(); renderLayerList(); drawNow(); });
}
bindLayer('lpText', 'input', (L, el) => { L.text = el.value; });
bindLayer('lpSize', 'input', (L, el) => { if (L.type === 'text') L.size = Number(el.value) / 1000; else L.w = Number(el.value) / 100; });
bindLayer('lpColor', 'input', (L, el) => { L.color = el.value; });
bindLayer('lpBg', 'change', (L, el) => { L.bg = el.value; });
bindLayer('lpBoxColor', 'input', (L, el) => { L.boxColor = el.value; });
bindLayer('lpRound', 'change', (L, el) => { L.round = el.checked; });
bindLayer('lpOpacity', 'input', (L, el) => { L.opacity = Number(el.value) / 100; });
bindLayer('lpTiming', 'change', (L, el) => { L.timing = el.value; });
bindLayer('lpDur', 'change', (L, el) => { L.dur = Math.max(0.3, Number(el.value) || 2.5); });
bindLayer('lpFrom', 'change', (L, el) => { L.from = Math.max(0, Number(el.value) || 0); });
bindLayer('lpTo', 'change', (L, el) => { L.to = Math.max(0.3, Number(el.value) || 5); });
bindLayer('lpScope', 'change', (L, el) => { L.scope = el.value === 'all' ? 'all' : curClip()?.id; });
bindLayer('lpCenter', 'click', (L) => { L.x = 0.5; });
$('lpDelete').addEventListener('click', () => {
  layers = layers.filter((L) => L.id !== selectedLayer);
  images.delete(selectedLayer);
  selectedLayer = null;
  saveLayers(); renderLayerList(); drawNow();
});

$('btnAddText').addEventListener('click', () => addLayer({ type: 'text', text: '@namachannel', size: 0.05, color: '#ffffff', bg: 'shadow', y: 0.88 }));
$('btnAddEnd').addEventListener('click', () => addLayer({ type: 'text', text: 'Follow buat part selanjutnya! 👉', size: 0.06, color: '#000000', bg: 'box', boxColor: style.color, y: 0.5, timing: 'end', dur: 2.5 }));
$('btnAddImage').addEventListener('click', () => $('imgInput').click());
$('imgInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const src = await shrinkImage(f, 600);
    addLayer({ type: 'image', name: f.name.replace(/\.[^.]+$/, ''), src, w: 0.22, x: 0.82, y: 0.07, opacity: 0.95 });
    toast('Gambar ditambahin. Geser di preview buat atur posisinya ✓');
  } catch { toast('Gambar ga bisa dibaca', true); }
});
function shrinkImage(file, max) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL(file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.9));
    };
    img.onerror = reject;
    img.src = url;
  });
}

// ---------------------------------------------------------------- drag & zoom in preview
(() => {
  let drag = null;
  const toCanvas = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height), sx: canvas.width / r.width };
  };
  const hitLayer = (p) => {
    const boxes = render.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return b.id;
    }
    return null;
  };
  canvas.addEventListener('pointerdown', (e) => {
    const c = curClip(); if (!c || app.exporting) return;
    const p = toCanvas(e);
    const id = hitLayer(p);
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
    if (id) {
      selectedLayer = id;
      const L = selLayer();
      drag = { kind: 'layer', p, lx: L.x, ly: L.y };
      openTab('layer');
      renderLayerList();
    } else {
      if (selectedLayer) { selectedLayer = null; renderLayerList(); }
      drag = { kind: 'video', p, cx: c.cropX ?? 50, cy: c.panY ?? 50 };
    }
    drawNow();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const c = curClip();
    const p = toCanvas(e);
    const dx = p.x - drag.p.x, dy = p.y - drag.p.y;
    const W = canvas.width, H = canvas.height;
    if (drag.kind === 'layer') {
      const L = selLayer(); if (!L) return;
      L.x = Math.max(0, Math.min(1, drag.lx + dx / W));
      L.y = Math.max(0, Math.min(1, drag.ly + dy / H));
      // snap to center
      if (Math.abs(L.x - 0.5) < 0.015) L.x = 0.5;
    } else {
      const vw = video.videoWidth || 1, vh = video.videoHeight || 1;
      const zoom = c.zoom || 1;
      if (c.autoFace && c.frame === 'fill') { c.autoFace = false; fillVideoTab(); }
      if (c.frame === 'blur') {
        const fgW = W * zoom, extra = Math.max(1, (fgW - W) / 2);
        c.cropX = Math.max(0, Math.min(100, drag.cx - (dx / (2 * extra)) * 100));
        c.panY = Math.max(0, Math.min(100, drag.cy + (dy / H) * 100));
      } else {
        const areaH = c.frame === 'split' ? H * (1 - (c.splitRatio || 0.42)) : H;
        const sc = Math.max(W / vw, areaH / vh) * zoom;
        c.cropX = Math.max(0, Math.min(100, drag.cx - (dx / (vw * sc)) * 100));
        c.panY = Math.max(0, Math.min(100, drag.cy - (dy / (vh * sc)) * 100));
      }
    }
    drawNow();
  });
  const end = () => { if (drag?.kind === 'layer') saveLayers(); drag = null; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    const c = curClip(); if (!c || app.exporting) return;
    e.preventDefault();
    const f = e.deltaY < 0 ? 1.06 : 1 / 1.06;
    const id = hitLayer(toCanvas(e));
    const L = id && layers.find((x) => x.id === id);
    if (L) {
      selectedLayer = L.id;
      if (L.type === 'text') L.size = Math.max(0.02, Math.min(0.16, (L.size || 0.06) * f));
      else L.w = Math.max(0.04, Math.min(1, L.w * f));
      saveLayers(); renderLayerList();
    } else {
      c.zoom = Math.max(1, Math.min(3, (c.zoom || 1) * f));
      fillVideoTab();
    }
    drawNow();
  }, { passive: false });
})();

$('btnApplyWords').addEventListener('click', () => {
  const c = curClip(); if (!c) return;
  if (c.lines) { c.words = c.lines.flatMap((L) => L.words).sort((a, b) => a.start - b.start); delete c.lines; }
  const orig = clipWords(c);
  const toks = $('edWords').value.trim().split(/\s+/).filter(Boolean);
  if (!toks.length || !orig.length) return;
  let words;
  if (toks.length === orig.length) {
    words = orig.map((w, i) => ({ ...w, text: toks[i] }));
  } else {
    const s = orig[0].start, e = orig[orig.length - 1].end;
    const weights = toks.map((t) => t.length + 1);
    const sum = weights.reduce((a, b) => a + b, 0);
    let t = s;
    words = toks.map((tk, i) => { const d = (weights[i] / sum) * (e - s); const w = { text: tk, start: t, end: t + d }; t += d; return w; });
  }
  const keep = clipWordsRaw(c).filter((w) => !orig.some((o) => o.ref === w)).map((w) => ({ text: w.text, start: w.start, end: w.end }));
  c.words = [...keep, ...words.map((w) => ({ text: w.text, start: toRaw(c, w.start), end: toRaw(c, w.end) }))].sort((a, b) => a.start - b.start);
  c.subVer = (c.subVer || 0) + 1;
  render.groupsKey = '';
  renderLines(); drawNow();
  toast('Subtitle diupdate ✓');
});
$('btnResetWords').addEventListener('click', () => { const c = curClip(); delete c.words; delete c.lines; c.subOffset = 0; c.subSpeed = 1; c.subVer = (c.subVer || 0) + 1; render.groupsKey = ''; fillEditor(); drawNow(); });

// ---------------------------------------------------------------- subtitle timing
function fillTiming() {
  const c = curClip(); if (!c) return;
  const off = c.subOffset || 0;
  $('edOffset').value = Math.round(off * 100);
  $('offVal').textContent = `${off > 0 ? '+' : ''}${off.toFixed(2)} detik`;
  const sp = Math.round((c.subSpeed || 1) * 100);
  $('edSpeed').value = sp;
  $('speedVal').textContent = `${sp}%`;
  renderLines();
}
function setOffset(v) {
  const c = curClip(); if (!c) return;
  c.subOffset = Math.max(-10, Math.min(10, Math.round(v * 100) / 100));
  render.groupsKey = '';
  fillTiming(); drawNow();
}
$('edOffset').addEventListener('input', (e) => setOffset(Number(e.target.value) / 100));
document.querySelectorAll('[data-off]').forEach((b) => b.addEventListener('click', () => setOffset((curClip()?.subOffset || 0) + Number(b.dataset.off))));
$('btnOffReset').addEventListener('click', () => { const c = curClip(); if (c) c.subSpeed = 1; setOffset(0); });
$('edSpeed').addEventListener('input', (e) => {
  const c = curClip(); if (!c) return;
  c.subSpeed = Number(e.target.value) / 100;
  render.groupsKey = '';
  fillTiming(); drawNow();
});
$('btnOffAll').addEventListener('click', () => {
  const c = curClip(); if (!c) return;
  app.clips.forEach((x) => { x.subOffset = c.subOffset || 0; x.subSpeed = c.subSpeed || 1; });
  render.groupsKey = '';
  toast(`Timing subtitle diterapin ke ${app.clips.length} klip ✓`);
});

let lineRows = [];
function renderLines() {
  const c = curClip(); const list = $('lineList');
  list.innerHTML = ''; lineRows = [];
  if (!c) return;
  const groups = groupsFor(c);
  $('lineEmpty').classList.toggle('hidden', groups.length > 0);
  groups.forEach((g, i) => {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `<div class="lr-top"><button class="lt" title="Lompat ke baris ini">${fmtPrecise(Math.max(0, g.start - c.start))}</button><input class="lx" type="text" /></div>
      <div class="lr-btns"><button data-a="here" title="Baris ini mulai di posisi video sekarang">⏱ Mulai</button><button data-a="endhere" title="Baris ini selesai (ilang) di posisi video sekarang">⏹ Selesai</button><button data-a="l" title="Lebih cepat 0.1 detik">◀</button><button data-a="r" title="Lebih lambat 0.1 detik">▶</button><button data-a="del" title="Hapus baris">✕</button></div>`;
    const inp = row.querySelector('.lx');
    inp.value = g.words.map((w) => w.text).join(' ');
    inp.addEventListener('change', () => editLine(i, inp.value));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    row.querySelector('.lt').onclick = () => { seek(Math.max(c.start, g.start - 0.2)).then(drawNow); };
    row.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => {
      const a = b.dataset.a;
      if (a === 'l') shiftLine(i, -0.1);
      else if (a === 'r') shiftLine(i, 0.1);
      else if (a === 'here') shiftLine(i, video.currentTime - g.start, true);
      else if (a === 'endhere') endLineHere(i);
      else if (a === 'del') deleteLine(i);
    });
    list.appendChild(row);
    lineRows.push({ row, start: g.start, end: g.end });
  });
}
function lineGroup(c, i) { ensureLines(c); return groupsFor(c)[i]; }
function afterLineEdit(c, seekTo) {
  c.lines = c.lines.filter((L) => L.words.length);
  c.subVer = (c.subVer || 0) + 1;
  render.groupsKey = '';
  renderLines();
  $('edWords').value = clipWords(c).map((w) => w.text).join(' ');
  if (seekTo != null) seek(Math.max(c.start, seekTo)).then(drawNow); else drawNow();
}
// Move/stretch a line so it spans [ns, ne] on screen; words keep their relative timing.
function setLineSpan(c, line, ns, ne) {
  const ws = line.words;
  const os = toDisp(c, ws[0].start), oe = toDisp(c, ws[ws.length - 1].end);
  const k = (ne - ns) / Math.max(0.01, oe - os);
  ws.forEach((w) => {
    const a = ns + (toDisp(c, w.start) - os) * k, b = ns + (toDisp(c, w.end) - os) * k;
    w.start = toRaw(c, a); w.end = toRaw(c, b);
  });
}
function shiftLine(i, d, stay = false) {
  const c = curClip(); if (!c) return;
  const g = lineGroup(c, i); if (!g) return;
  setLineSpan(c, g.line, g.start + d, g.end + d);
  afterLineEdit(c, stay ? null : g.start + d - 0.5);
}
function endLineHere(i) {
  const c = curClip(); if (!c) return;
  const g = lineGroup(c, i); if (!g) return;
  const T = video.currentTime;
  if (T <= g.start + 0.15) { toast('Posisi video harus setelah baris ini mulai', true); return; }
  setLineSpan(c, g.line, g.start, T);
  afterLineEdit(c);
}
function deleteLine(i) {
  const c = curClip(); if (!c) return;
  const g = lineGroup(c, i); if (!g) return;
  c.lines = c.lines.filter((L) => L !== g.line);
  afterLineEdit(c);
}
function editLine(i, text) {
  const c = curClip(); if (!c) return;
  const g = lineGroup(c, i); if (!g) return;
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const w = g.line.words;
  g.line.words = toks.length ? spreadWords(toks, w[0].start, w[w.length - 1].end) : [];
  afterLineEdit(c);
}
function spreadWords(toks, s, e) {
  const weights = toks.map((t) => t.length + 1);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let t = s;
  return toks.map((tk, k) => { const d = (weights[k] / sum) * (e - s); const w = { text: tk, start: t, end: t + d }; t += d; return w; });
}
function addLineAtCursor() {
  const c = curClip(); if (!c) return;
  const toks = $('newLine').value.trim().split(/\s+/).filter(Boolean);
  if (!toks.length) { $('newLine').focus(); return; }
  ensureLines(c);
  const s0 = Math.max(c.start, Math.min(video.currentTime, c.end - 0.5));
  const dur = Math.max(0.8, Math.min(4, toks.length * 0.38));
  c.lines.push({ words: spreadWords(toks, s0, s0 + dur).map((w) => ({ text: w.text, start: toRaw(c, w.start), end: toRaw(c, w.end) })) });
  $('newLine').value = '';
  afterLineEdit(c);
  toast('Baris ditambahin ✓');
}
$('btnAddLine').addEventListener('click', addLineAtCursor);
$('newLine').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLineAtCursor(); } });
// ---- tap-to-sync: play the clip and tap each time a new line starts
let tap = null;
function setTapUI() {
  $('btnTapStart').classList.toggle('hidden', !!tap);
  $('tapLive').classList.toggle('hidden', !tap);
  if (tap) $('tapInfo').textContent = tap.k < tap.lines.length
    ? `Ketuk pas streamer mulai ngomong: "${tap.lines[tap.k].words.map((w) => w.text).join(' ')}" (${tap.k + 1}/${tap.lines.length})`
    : 'Ketuk sekali lagi pas kalimat terakhir selesai.';
}
async function startTap() {
  const c = curClip(); if (!c || app.exporting) return;
  ensureLines(c);
  const lines = groupsFor(c).map((g) => g.line);
  if (!lines.length) { toast('Belum ada baris subtitle buat diketuk', true); return; }
  ensureAudio(); await audio.ac.resume();
  tap = { c, lines, k: 0 };
  setTapUI();
  await seek(c.start);
  video.play();
}
function doTap() {
  if (!tap) return;
  const c = tap.c, T = video.currentTime;
  const prev = tap.lines[tap.k - 1];
  if (prev) { const ps = toDisp(c, prev.words[0].start); if (T > ps + 0.1) setLineSpan(c, prev, ps, T - 0.03); }
  if (tap.k < tap.lines.length) {
    const L = tap.lines[tap.k];
    const s0 = toDisp(c, L.words[0].start), e0 = toDisp(c, L.words[L.words.length - 1].end);
    setLineSpan(c, L, T, T + (e0 - s0));
    tap.k++;
    c.subVer = (c.subVer || 0) + 1; render.groupsKey = '';
    setTapUI();
  } else finishTap();
}
function finishTap() {
  if (!tap) return;
  const c = tap.c;
  tap = null;
  video.pause();
  afterLineEdit(c);
  setTapUI();
  toast('Timing dari ketukan lu udah kesimpen ✓');
}
$('btnTapStart').addEventListener('click', startTap);
$('btnTap').addEventListener('click', doTap);
$('btnTapStop').addEventListener('click', finishTap);

function highlightLine(t) {
  if (!lineRows.length || $('lineList').offsetParent === null) return;
  lineRows.forEach((r) => r.row.classList.toggle('active', t >= r.start && t < r.end + 0.2));
}

$('btnDeleteClip').addEventListener('click', () => {
  if (!curClip() || !confirm('Hapus klip ini?')) return;
  app.clips.splice(app.current, 1);
  renderClipList();
  selectClip(Math.min(app.current, app.clips.length - 1));
});
$('btnAddClip').addEventListener('click', () => {
  const t = video.currentTime || 0;
  const c = defaultsForClip({ id: 'm' + Date.now(), start: t, end: Math.min(video.duration || t + 30, t + 30), title: 'Klip manual', reason: '', score: 50 });
  app.clips.push(c);
  renderClipList();
  selectClip(app.clips.length - 1);
});
$('btnRerun').addEventListener('click', async () => {
  if (!app.transcript || app.exporting) return;
  toast('Milih ulang momen…', false, 20000);
  try {
    const clips = await pickClips(app.transcript, clipOpts(), settings, (p, t) => toast(t, false, 20000));
    if (clips.length) { app.clips = clips.map(defaultsForClip); renderClipList(); selectClip(0); toast(`Dapet ${clips.length} klip ✓`); }
  } catch (e) { toast(e.message, true); }
});

// tabs
function openTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach((b) => b.classList.toggle('hidden', b.dataset.body !== name));
  if (name === 'video') { fillVideoTab(); drawPicker(); }
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => openTab(t.dataset.tab)));

// ---------------------------------------------------------------- style panel
function buildStyleUI() {
  const grid = $('presetGrid');
  grid.innerHTML = '';
  Object.entries(PRESETS).forEach(([k, p]) => {
    const b = document.createElement('button');
    b.className = 'preset' + (style.preset === k ? ' active' : '');
    b.style.fontFamily = `${p.font}, Inter`;
    b.innerHTML = `${p.name}<small>${p.sub}</small>`;
    b.onclick = () => { style.preset = k; saveStyle(); buildStyleUI(); };
    grid.appendChild(b);
  });
  const sw = $('swatches');
  sw.innerHTML = '';
  COLORS.forEach((c) => {
    const s = document.createElement('button');
    s.type = 'button';
    s.className = 'swatch' + (style.color === c ? ' active' : '');
    s.style.background = c;
    s.onclick = () => { style.color = c; saveStyle(); buildStyleUI(); };
    sw.appendChild(s);
  });
  $('stWords').value = style.perGroup; $('wplVal').textContent = style.perGroup;
  $('stSize').value = style.size; $('sizeVal').textContent = style.size + '%';
  $('stPosY').value = style.posY;
  $('stUpper').checked = style.upper; $('stPop').checked = style.pop; $('stEmoji').checked = style.emoji; $('stBar').checked = style.bar;
  $('stTitleMode').value = style.titleMode;
}
function saveStyle() { store.set('kk_style', style); render.groupsKey = ''; if (typeof renderLines === 'function' && curClip()) renderLines(); drawNow(); }
[['stWords', 'perGroup', Number], ['stSize', 'size', Number], ['stPosY', 'posY', Number], ['stTitleMode', 'titleMode', String]].forEach(([id, k, cast]) => {
  $(id).addEventListener('input', (e) => { style[k] = cast(e.target.value); $('wplVal').textContent = style.perGroup; $('sizeVal').textContent = style.size + '%'; saveStyle(); });
});
[['stUpper', 'upper'], ['stPop', 'pop'], ['stEmoji', 'emoji'], ['stBar', 'bar']].forEach(([id, k]) => {
  $(id).addEventListener('change', (e) => { style[k] = e.target.checked; saveStyle(); });
});

// ---------------------------------------------------------------- preview loop
function ensureGroups(c) {
  const words = clipWords(c);
  const key = `${c.id}|${c.start}|${c.end}|${style.perGroup}|${words.length}|${c.subOffset || 0}|${c.subSpeed || 1}|${c.subVer || 0}`;
  if (key !== render.groupsKey) { render.groups = groupsFor(c); render.groupsKey = key; }
  return words;
}
// Draw the frame for source time t (defaults to the video's current time).
function drawAt(t, preview = true) {
  const c = curClip();
  if (!c) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); return; }
  const words = ensureGroups(c);
  if (c.autoFace && c.frame === 'fill') updateFace(video, render);
  drawFrame(ctx, video, c, style, words, render, t, layersFor(c), { preview, selectedLayer });
}
function drawNow() {
  if (app.exporting) return;
  const c = curClip();
  drawAt(video.currentTime, true);
  drawPicker();
  if (!c) return;
  const rel = Math.max(0, video.currentTime - c.start), dur = c.end - c.start;
  $('scrub').value = Math.round((rel / dur) * 1000);
  $('timeLabel').textContent = `${fmt(rel)} / ${fmt(dur)}`;
  $('btnPlay').textContent = video.paused ? '▶' : '❚❚';
  highlightLine(video.currentTime);
}
function loop() {
  const c = curClip();
  if (!$('viewWork').classList.contains('hidden') && c && !app.exporting) {
    if (!video.paused && video.currentTime >= c.end) {
      if (tap) { if (tap.k >= tap.lines.length) doTap(); else finishTap(); }
      video.pause();
      seek(c.start).then(drawNow);
    }
    drawNow();
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------------------------------------------------------------- audio graph
let audio = null;
function ensureAudio() {
  if (audio) return audio;
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const src = ac.createMediaElementSource(video);
  const speaker = ac.createGain();
  const dest = ac.createMediaStreamDestination();
  src.connect(speaker).connect(ac.destination);
  src.connect(dest);
  audio = { ac, speaker, dest };
  return audio;
}

async function togglePlay() {
  const c = curClip(); if (!c || app.exporting) return;
  ensureAudio(); await audio.ac.resume();
  if (video.paused) {
    if (video.currentTime < c.start || video.currentTime >= c.end - 0.1) await seek(c.start);
    video.play();
  } else video.pause();
}
$('btnPlay').addEventListener('click', togglePlay);
$('scrub').addEventListener('input', (e) => {
  const c = curClip(); if (!c || app.exporting) return;
  video.currentTime = c.start + (Number(e.target.value) / 1000) * (c.end - c.start);
  render.snap = true; render.forceDetect = true;
});
video.addEventListener('seeked', () => { if (!app.exporting) drawNow(); });
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !$('viewWork').classList.contains('hidden')) {
    e.preventDefault();
    if (tap) { if (!e.repeat) doTap(); return; }
    togglePlay();
  }
});

// ---------------------------------------------------------------- export
function srtFromGroups(groups, clipStart) {
  const ts = (x) => {
    x = Math.max(0, x - clipStart);
    const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), sec = Math.floor(x % 60), ms = Math.round((x % 1) * 1000) % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  return groups.map((g, i) => `${i + 1}\n${ts(g.start)} --> ${ts(g.end)}\n${g.words.map((w) => w.text).join(' ')}\n`).join('\n');
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// Background-safe timer for the MediaRecorder fallback (worker timers keep running in hidden tabs).
const ticker = new Worker(URL.createObjectURL(new Blob(
  ['let iv;onmessage=(e)=>{clearInterval(iv);if(e.data>0)iv=setInterval(()=>postMessage(0),e.data);};'],
  { type: 'text/javascript' },
)));

const baseTitle = document.title;
async function exportClip(index, label = '') {
  const c = app.clips[index];
  if (!c) return false;
  await selectClip(index);
  ensureAudio(); await audio.ac.resume();

  const res = Number($('optRes').value);
  const W = res, H = Math.round(res * 16 / 9);
  app.exporting = { stop: false };
  $('exportOverlay').classList.remove('hidden');
  $('exportText').textContent = `${label}Export "${c.title || 'klip'}"…`;
  $('exportFill').style.width = '0%';
  video.pause();
  audio.speaker.gain.value = 0;
  canvas.width = W; canvas.height = H;
  render.snap = true; render.forceDetect = true; render.camX = render.camX ?? 0.5;

  const onProgress = (p) => { $('exportFill').style.width = `${Math.round(p * 100)}%`; };
  let blob = null, ext = 'mp4';
  try {
    if (webCodecsSupported()) {
      try {
        blob = await exportMp4({
          video, file: app.file, clip: c, width: W, height: H, canvas,
          draw: (t) => { render.forceDetect = true; drawAt(t, false); },
          isStopped: () => app.exporting.stop,
          onProgress,
          onPause: (paused) => {
            $('exportText').textContent = paused ? '⏸ Export di-pause karena lu pindah tab. Balik ke sini buat lanjut.' : `${label}Export "${c.title || 'klip'}"…`;
            document.title = paused ? '⏸ Balik ke KlipKilat buat lanjut export' : baseTitle;
          },
        });
      } catch (e) {
        if (app.exporting.stop) throw e;
        console.warn('WebCodecs export gagal, pakai cara lama', e);
        blob = undefined;
      }
    }
    if (blob === undefined || (!webCodecsSupported() && blob === null)) {
      const r = await exportWithRecorder(c, onProgress);
      blob = r?.blob || null; ext = r?.ext || 'webm';
    }
  } finally {
    video.pause(); video.playbackRate = 1;
    audio.speaker.gain.value = 1;
    canvas.width = 720; canvas.height = 1280;
    const stopped = app.exporting.stop;
    app.exporting = null;
    $('exportOverlay').classList.add('hidden');
    await seek(c.start); drawNow();
    if (stopped) { toast('Export dihentikan'); blob = null; }
  }
  if (!blob) return false;
  download(blob, `${String(index + 1).padStart(2, '0')}-${slug(c.title)}.${ext}`);
  c.exported = true;
  renderClipList();
  return true;
}

// Old real-time method, only used when WebCodecs is missing (e.g. older browsers).
async function exportWithRecorder(c, onProgress) {
  if (!window.MediaRecorder || !canvas.captureStream) throw new Error('Browser ini ga support export video. Pakai Chrome/Edge versi terbaru ya.');
  await seek(c.start);
  const stream = canvas.captureStream(0);
  const vTrack = stream.getVideoTracks()[0];
  const at = audio.dest.stream.getAudioTracks()[0];
  if (at) stream.addTrack(at);
  const mime = pickMime();
  const rec = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), videoBitsPerSecond: canvas.width >= 1080 ? 12e6 : 7e6 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r));
  const push = () => { drawAt(video.currentTime, false); vTrack.requestFrame?.(); };
  push();
  rec.start();
  await video.play();
  await new Promise((resolve) => {
    ticker.onmessage = () => {
      push();
      onProgress((video.currentTime - c.start) / (c.end - c.start));
      if (video.currentTime >= c.end || video.ended || app.exporting.stop) { ticker.postMessage(0); ticker.onmessage = null; resolve(); }
    };
    ticker.postMessage(1000 / 30);
  });
  video.pause();
  rec.stop();
  await stopped;
  vTrack.stop();
  if (app.exporting.stop) return null;
  const type = (mime || 'video/webm').split(';')[0];
  return { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' };
}

$('btnExport').addEventListener('click', async () => {
  try { await exportClip(app.current); toast('Klip ke-download ✓'); }
  catch (e) { app.exporting = null; $('exportOverlay').classList.add('hidden'); toast(e.message, true, 7000); }
});
$('btnExportAll').addEventListener('click', async () => {
  try {
    for (let i = 0; i < app.clips.length; i++) {
      const ok = await exportClip(i, `[${i + 1}/${app.clips.length}] `);
      if (!ok) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    toast('Semua klip selesai ✓');
  } catch (e) { app.exporting = null; $('exportOverlay').classList.add('hidden'); toast(e.message, true, 7000); }
});
$('btnStopExport').addEventListener('click', () => { if (app.exporting) app.exporting.stop = true; });
$('btnSrt').addEventListener('click', () => {
  const c = curClip(); if (!c) return;
  download(new Blob([srtFromGroups(groupsFor(c), c.start)], { type: 'text/plain' }), `${slug(c.title)}.srt`);
});

$('btnNew').addEventListener('click', () => {
  if (app.exporting) return;
  if (!confirm('Mulai video baru? Klip yang belum di-export bakal hilang.')) return;
  cancelTranscription();
  app.cancelled = true;
  video.pause();
  app.clips = []; app.current = -1;
  $('dropzone').classList.remove('hidden');
  $('fileInfo').classList.add('hidden');
  $('btnProcess').disabled = true;
  $('fileInput').value = '';
  app.file = null;
  show('viewUpload');
});

// ---------------------------------------------------------------- init
buildStyleUI();
updateBadge();
