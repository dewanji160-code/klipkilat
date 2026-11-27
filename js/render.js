// Draws the 9:16 frame: video layout (crop / blur / facecam split), title, subtitles, layers.

export const PRESETS = {
  bold:    { name: 'BOLD',    sub: 'Gaya Hormozi', font: 'Anton', weight: 400, fill: '#ffffff', stroke: '#000000', strokeW: 0.16, box: null, shadow: true },
  karaoke: { name: 'KARAOKE', sub: 'Kotak warna', font: 'Inter', weight: 900, fill: '#ffffff', stroke: '#000000', strokeW: 0.1, box: 'word', shadow: false },
  clean:   { name: 'Clean',   sub: 'Minimalis', font: 'Inter', weight: 800, fill: '#ffffff', stroke: null, strokeW: 0, box: 'line', shadow: false },
  neon:    { name: 'NEON',    sub: 'Glow', font: 'Inter', weight: 900, fill: '#ffffff', stroke: '#000000', strokeW: 0.08, box: null, shadow: 'glow' },
};
export const COLORS = ['#c6ff3d', '#ffe600', '#ff3d7f', '#3dd6ff', '#ff8a1f', '#ffffff'];

const EMOJI = [
  [/\b(uang|duit|juta|miliar|kaya|money|rich|million|cuan|gaji)\b/i, '💰'],
  [/\b(lucu|ketawa|wkwk|haha|ngakak|funny|lol)\b/i, '😂'],
  [/\b(cinta|sayang|love|pacar)\b/i, '❤️'],
  [/\b(api|panas|hot|fire|keren|gokil|mantap)\b/i, '🔥'],
  [/\b(kaget|shock|gila|parah|crazy|insane|astaga)\b/i, '🤯'],
  [/\b(rahasia|secret)\b/i, '🤫'],
  [/\b(sedih|nangis|sad|cry)\b/i, '😢'],
  [/\b(bisnis|business|kerja|karir|usaha)\b/i, '💼'],
  [/\b(otak|mikir|pinter|ide|idea|smart|think)\b/i, '🧠'],
  [/\b(waktu|jam|time|menit)\b/i, '⏰'],
  [/\b(salah|jangan|stop|never|bahaya|danger)\b/i, '🚫'],
  [/\b(sukses|menang|win|success|juara)\b/i, '🏆'],
  [/\b(makan|food|lapar)\b/i, '🍔'],
  [/\b(hp|handphone|phone|aplikasi|app)\b/i, '📱'],
  [/\b(tips|cara|trik|how)\b/i, '💡'],
];
export function emojiFor(text) {
  for (const [re, e] of EMOJI) if (re.test(text)) return e;
  return null;
}

// Group the clip's words into short caption "pages".
export function buildGroups(words, perGroup) {
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) groups.push({ words: cur, start: cur[0].start, end: cur[cur.length - 1].end }); cur = []; };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = cur[cur.length - 1];
    if (prev && (w.start - prev.end > 0.7)) flush();
    cur.push(w);
    if (cur.length >= perGroup || /[.!?,;:]$/.test(w.text)) flush();
  }
  flush();
  for (let i = 0; i < groups.length - 1; i++) {
    if (groups[i + 1].start - groups[i].end < 0.5) groups[i].end = groups[i + 1].start;
  }
  return groups;
}

// -------------------------------------------------------- face tracking

let detector = null, detectorLoading = null, lastDetect = 0;
export async function ensureFaceDetector() {
  if (detector) return detector;
  if (!detectorLoading) {
    detectorLoading = (async () => {
      const V = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
      const vision = await import(`${V}/vision_bundle.mjs`);
      const fileset = await vision.FilesetResolver.forVisionTasks(`${V}/wasm`);
      const make = (delegate) => vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
          delegate,
        },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.5,
      });
      try { detector = await make('GPU'); } catch { detector = await make('CPU'); }
      return detector;
    })().catch((e) => { detectorLoading = null; throw e; });
  }
  return detectorLoading;
}

// state.camX = smoothed center x (0..1 of video width)
export function updateFace(video, state) {
  if (!detector || video.readyState < 2 || (video.paused && !state.forceDetect)) return;
  const now = performance.now();
  if (now - lastDetect < 120) return;
  lastDetect = now;
  state.forceDetect = false;
  try {
    const res = detector.detectForVideo(video, now);
    const faces = (res.detections || []).map((d) => d.boundingBox).filter(Boolean);
    if (!faces.length) return;
    faces.sort((a, b) => b.width * b.height - a.width * a.height);
    const f = faces[0];
    const cx = (f.originX + f.width / 2) / video.videoWidth;
    if (state.targetX == null || Math.abs(cx - state.targetX) > 0.04) state.targetX = cx;
    if (state.snap) { state.camX = state.targetX; state.snap = false; }
  } catch (e) { /* ignore single-frame errors */ }
}

// -------------------------------------------------------- helpers

const supportsFilter = (() => {
  try { const c = document.createElement('canvas').getContext('2d'); c.filter = 'blur(2px)'; return c.filter === 'blur(2px)'; } catch { return false; }
})();

function wrap(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && line) { out.push(line); line = w; } else line = test;
    }
    out.push(line);
  }
  return out;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else { ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); }
  ctx.closePath();
}

function isLight(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
}

// -------------------------------------------------------- video layout

// Returns geometry info used for drag-to-pan.
export function videoGeometry(clip, vw, vh, W, H) {
  const zoom = clip.zoom || 1;
  const panX = (clip.cropX ?? 50) / 100, panY = (clip.panY ?? 50) / 100;
  if (clip.frame === 'split') {
    const topH = Math.round(H * (clip.splitRatio || 0.42));
    return { kind: 'split', topH, botH: H - topH, zoom, panX, panY };
  }
  if (clip.frame === 'blur') {
    const fgW = W * zoom, fgH = vh * (fgW / vw);
    return { kind: 'blur', fgW, fgH, zoom, panX, panY };
  }
  const sc = Math.max(W / vw, H / vh) * zoom;
  return { kind: 'fill', sc, srcW: W / sc, srcH: H / sc, zoom, panX, panY };
}

function drawCover(ctx, video, vw, vh, dx, dy, dw, dh, zoom, cx, cy) {
  const sc = Math.max(dw / vw, dh / vh) * zoom;
  const sw = dw / sc, sh = dh / sc;
  let sx = cx * vw - sw / 2, sy = cy * vh - sh / 2;
  sx = Math.max(0, Math.min(vw - sw, sx));
  sy = Math.max(0, Math.min(vh - sh, sy));
  ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawVideo(ctx, video, clip, state, W, H) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  const g = videoGeometry(clip, vw, vh, W, H);

  if (g.kind === 'blur') {
    const sc = Math.max(W / vw, H / vh) * 1.1;
    ctx.save();
    if (supportsFilter) ctx.filter = `blur(${Math.round(W * 0.04)}px) brightness(0.6)`;
    ctx.drawImage(video, (W - vw * sc) / 2, (H - vh * sc) / 2, vw * sc, vh * sc);
    ctx.restore();
    if (!supportsFilter) { ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, 0, W, H); }
    const extraX = Math.max(0, (g.fgW - W) / 2);
    const fx = (W - g.fgW) / 2 + (0.5 - g.panX) * 2 * extraX;
    const fy = H * g.panY - g.fgH / 2;
    ctx.drawImage(video, fx, fy, g.fgW, g.fgH);
    return;
  }

  if (g.kind === 'split') {
    const cam = clip.cam || { x: 0.72, y: 0.04, w: 0.26 };
    const topFirst = clip.camOnTop !== false;
    const camY = topFirst ? 0 : g.botH, gameY = topFirst ? g.topH : 0;
    // facecam area: take a rect from the source with the same aspect as the target area
    const cw = Math.min(vw, cam.w * vw);
    const ch = Math.min(vh, cw * (g.topH / W));
    const cx = Math.max(0, Math.min(vw - cw, cam.x * vw));
    const cy = Math.max(0, Math.min(vh - ch, cam.y * vh));
    ctx.drawImage(video, cx, cy, cw, ch, 0, camY, W, g.topH);
    drawCover(ctx, video, vw, vh, 0, gameY, W, g.botH, g.zoom, g.panX, g.panY);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, (topFirst ? g.topH : g.botH) - Math.round(H * 0.002), W, Math.round(H * 0.004));
    return;
  }

  // fill (crop 9:16)
  let cx = g.panX;
  if (clip.autoFace && state.camX != null) {
    if (state.targetX != null) state.camX += (state.targetX - state.camX) * 0.07;
    cx = state.camX;
  }
  drawCover(ctx, video, vw, vh, 0, 0, W, H, g.zoom, cx, g.panY);
}

// -------------------------------------------------------- main draw

/**
 * t       = time in the source video (seconds)
 * layers  = visible layers for this clip
 * opts    = { selectedLayer, preview }
 */
export function drawFrame(ctx, video, clip, style, words, state, t, layers = [], opts = {}) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!clip) return;
  drawVideo(ctx, video, clip, state, W, H);

  const rel = t - clip.start;
  const len = clip.end - clip.start;
  const showTitle = clip.title && style.titleMode !== 'off' && (style.titleMode === 'always' || rel < Number(style.titleMode));
  if (showTitle) drawTitle(ctx, clip.title, W, H);

  drawCaptions(ctx, words, style, t, W, H, state);

  state.boxes = [];
  for (const L of layers) {
    if (!layerVisible(L, rel, len)) continue;
    const box = drawLayer(ctx, L, W, H, rel, len, state);
    if (box) state.boxes.push({ id: L.id, ...box });
  }

  if (style.bar) {
    const p = Math.max(0, Math.min(1, rel / len));
    ctx.fillStyle = 'rgba(255,255,255,.25)';
    ctx.fillRect(0, H - H * 0.008, W, H * 0.008);
    ctx.fillStyle = style.color;
    ctx.fillRect(0, H - H * 0.008, W * p, H * 0.008);
  }

  // selection outline (preview only)
  if (opts.preview && opts.selectedLayer) {
    const b = state.boxes.find((x) => x.id === opts.selectedLayer);
    if (b) {
      ctx.save();
      ctx.strokeStyle = '#c6ff3d';
      ctx.lineWidth = Math.max(2, W * 0.004);
      ctx.setLineDash([W * 0.015, W * 0.01]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.restore();
    }
  }
}

function drawTitle(ctx, title, W, H) {
  const size = Math.round(W * 0.058);
  ctx.font = `800 ${size}px Inter, sans-serif`;
  const lines = wrap(ctx, title, W * 0.78).slice(0, 3);
  const lh = size * 1.25;
  const padX = size * 0.6, padY = size * 0.45;
  const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const boxH = lines.length * lh + padY * 2;
  const x = (W - boxW) / 2, y = H * 0.1;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = size * 0.6;
  roundRect(ctx, x, y, boxW, boxH, size * 0.4);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#0b0b0f';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y + padY + lh * i + lh / 2));
}

// -------------------------------------------------------- layers

export function layerVisible(L, rel, len) {
  if (L.hidden) return false;
  const d = Number(L.dur) || 2;
  if (L.timing === 'start') return rel < d;
  if (L.timing === 'end') return rel >= len - d;
  if (L.timing === 'range') return rel >= (Number(L.from) || 0) && rel < (Number(L.to) || len);
  return true;
}

function layerAlpha(L, rel, len) {
  // short fade in/out for timed layers
  if (!L.timing || L.timing === 'all') return 1;
  const d = Number(L.dur) || 2;
  let a = 0, b = len;
  if (L.timing === 'start') b = d;
  if (L.timing === 'end') a = len - d;
  if (L.timing === 'range') { a = Number(L.from) || 0; b = Number(L.to) || len; }
  const f = 0.2;
  return Math.max(0, Math.min(1, (rel - a) / f, (b - rel) / f));
}

function drawLayer(ctx, L, W, H, rel, len, state) {
  const alpha = (L.opacity ?? 1) * layerAlpha(L, rel, len);
  const cx = L.x * W, cy = L.y * H;
  ctx.save();
  ctx.globalAlpha = alpha;
  let box = null;

  if (L.type === 'image') {
    const img = state.images?.get(L.id);
    if (img && img.complete && img.naturalWidth) {
      const w = L.w * W;
      const h = w * (img.naturalHeight / img.naturalWidth);
      const x = cx - w / 2, y = cy - h / 2;
      if (L.round) {
        ctx.save();
        ctx.beginPath(); ctx.arc(cx, cy, Math.min(w, h) / 2, 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(img, x, y, w, h);
        ctx.restore();
      } else ctx.drawImage(img, x, y, w, h);
      box = { x, y, w, h };
    }
  } else {
    const size = Math.round((L.size || 0.06) * W);
    ctx.font = `${L.weight || 800} ${size}px ${L.font || 'Inter'}, Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = wrap(ctx, L.text || '', W * 0.88);
    const lh = size * 1.22;
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width), 10);
    const th = lines.length * lh;
    const padX = size * 0.5, padY = size * 0.3;
    let x = cx - tw / 2 - padX, y = cy - th / 2 - padY;
    const bw = tw + padX * 2, bh = th + padY * 2;
    if (L.bg === 'box') {
      ctx.fillStyle = L.boxColor || '#000000';
      roundRect(ctx, x, y, bw, bh, size * 0.3);
      ctx.fill();
    }
    lines.forEach((ln, i) => {
      const ly = cy - th / 2 + lh * i + lh / 2;
      if (L.bg === 'stroke') {
        ctx.lineJoin = 'round';
        ctx.lineWidth = size * 0.14;
        ctx.strokeStyle = '#000';
        ctx.strokeText(ln, cx, ly);
      } else if (L.bg !== 'box') {
        ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = size * 0.3;
      }
      ctx.fillStyle = L.bg === 'box' && L.color === (L.boxColor || '#000000') ? (isLight(L.color) ? '#000' : '#fff') : (L.color || '#ffffff');
      ctx.fillText(ln, cx, ly);
      ctx.shadowBlur = 0;
    });
    box = { x, y, w: bw, h: bh };
  }
  ctx.restore();
  return box;
}

// -------------------------------------------------------- captions

function drawCaptions(ctx, words, style, t, W, H, state) {
  if (!words?.length || !state.groups) return;
  // if lines overlap, show the one that started most recently
  let g = null;
  for (const x of state.groups) if (t >= x.start - 0.05 && t < x.end + 0.25) g = x;
  if (!g) return;

  const P = PRESETS[style.preset] || PRESETS.bold;
  const size = Math.round(W * 0.085 * (style.size / 100) * (P.font === 'Anton' ? 1.15 : 1));
  const font = `${P.weight} ${size}px ${P.font}, Inter, sans-serif`;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const space = ctx.measureText(' ').width;
  const toks = g.words.map((w) => {
    const text = style.upper ? w.text.toUpperCase() : w.text;
    return { ...w, disp: text, w: ctx.measureText(text).width };
  });

  const maxW = W * 0.86;
  const lines = [[]];
  let lw = 0;
  toks.forEach((tk) => {
    if (lw + tk.w > maxW && lines[lines.length - 1].length) { lines.push([]); lw = 0; }
    lines[lines.length - 1].push(tk);
    lw += tk.w + space;
  });
  const lh = size * 1.18;
  const totalH = lines.length * lh;
  const y0 = H * (style.posY / 100) - totalH / 2;

  if (style.emoji) {
    const em = emojiFor(g.words.map((w) => w.text).join(' '));
    if (em) {
      const es = size * 1.1;
      const pop = Math.min(1, Math.max(0, (t - g.start) / 0.15));
      ctx.save();
      ctx.font = `${es * (0.6 + 0.4 * pop)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(em, W / 2, y0 - es * 0.75);
      ctx.restore();
      ctx.font = font; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    }
  }

  lines.forEach((line, li) => {
    const lineW = line.reduce((a, tk) => a + tk.w, 0) + space * (line.length - 1);
    let x = (W - lineW) / 2;
    const y = y0 + lh * li + lh / 2;

    if (P.box === 'line') {
      ctx.fillStyle = 'rgba(0,0,0,.6)';
      roundRect(ctx, x - size * 0.35, y - lh / 2, lineW + size * 0.7, lh, size * 0.25);
      ctx.fill();
    }

    line.forEach((tk) => {
      const active = t >= tk.start && t < tk.end + 0.02;
      const spoken = t >= tk.start;
      let scale = 1;
      if (style.pop && active) scale = 1 + 0.14 * Math.max(0, 1 - (t - tk.start) / 0.15);
      const cx = x + tk.w / 2;

      ctx.save();
      ctx.translate(cx, y);
      ctx.scale(scale, scale);
      if (P.box === 'word' && active) {
        ctx.fillStyle = style.color;
        roundRect(ctx, -tk.w / 2 - size * 0.18, -lh * 0.46, tk.w + size * 0.36, lh * 0.92, size * 0.18);
        ctx.fill();
      }
      let fill = P.fill;
      if (active && P.box !== 'word') fill = style.color;
      if (P.box === 'word' && active) fill = isLight(style.color) ? '#0b0b0f' : '#ffffff';
      if (P.box === 'line' && !spoken) fill = 'rgba(255,255,255,.55)';

      if (P.shadow === true) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = size * 0.25; ctx.shadowOffsetY = size * 0.06; }
      if (P.shadow === 'glow' && active) { ctx.shadowColor = style.color; ctx.shadowBlur = size * 0.6; }
      if (P.stroke && !(P.box === 'word' && active)) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = size * P.strokeW;
        ctx.strokeStyle = P.stroke;
        ctx.strokeText(tk.disp, -tk.w / 2, 0);
        ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      }
      ctx.fillStyle = fill;
      ctx.fillText(tk.disp, -tk.w / 2, 0);
      ctx.restore();
      x += tk.w + space;
    });
  });
}

// -------------------------------------------------------- misc

export function pickMime() {
  const list = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return list.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

export function toSrt(words, clipStart, perGroup = 6) {
  const groups = buildGroups(words, perGroup);
  const ts = (s) => {
    s = Math.max(0, s - clipStart);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60), ms = Math.round((s % 1) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  return groups.map((g, i) => `${i + 1}\n${ts(g.start)} --> ${ts(g.end)}\n${g.words.map((w) => w.text).join(' ')}\n`).join('\n');
}
