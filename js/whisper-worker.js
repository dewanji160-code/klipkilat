// Runs Whisper inside the browser with transformers.js (no server needed).
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;

let asr = null;
let loadedKey = '';

async function hasWebGPU() {
  try {
    if (!self.navigator?.gpu) return false;
    const a = await self.navigator.gpu.requestAdapter();
    return !!a;
  } catch { return false; }
}

async function load(model) {
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      self.postMessage({ type: 'load-progress', file: p.file, loaded: p.loaded, total: p.total });
    }
  };
  if (await hasWebGPU()) {
    try {
      asr = await pipeline('automatic-speech-recognition', model, {
        device: 'webgpu',
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        progress_callback,
      });
      return 'webgpu';
    } catch (e) {
      console.warn('WebGPU gagal, pindah ke WASM', e);
    }
  }
  asr = await pipeline('automatic-speech-recognition', model, { dtype: 'q8', device: 'wasm', progress_callback });
  return 'wasm';
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') {
      if (!asr || loadedKey !== msg.model) {
        const device = await load(msg.model);
        loadedKey = msg.model;
        self.postMessage({ type: 'loaded', device });
      } else {
        self.postMessage({ type: 'loaded', device: 'cached' });
      }
    } else if (msg.type === 'transcribe') {
      const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: 'transcribe' };
      if (msg.language && msg.language !== 'auto') opts.language = msg.language;
      const out = await asr(msg.audio, opts);
      self.postMessage({ type: 'result', id: msg.id, chunks: out.chunks || [], text: out.text || '' });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String(err?.message || err) });
  }
};
