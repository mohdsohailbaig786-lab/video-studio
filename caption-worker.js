/* Speech-to-text worker. Runs Whisper in the browser through transformers.js (fixed version from jsDelivr).
   Model files are stored by the browser after the first download, so the next run starts without a download. */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODELS = {
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small'
};
let asr = null;
let loading = null;
let loadedKey = '';

function post(m) { self.postMessage(m); }

function load(key) {
  const name = MODELS[key] || MODELS.base;
  if (asr && loadedKey === name) return Promise.resolve(asr);
  if (loading && loadedKey === name) return loading;
  loadedKey = name;
  asr = null;
  const files = {};
  loading = pipeline('automatic-speech-recognition', name, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p) => {
      if (!p || !p.file) return;
      if (p.status === 'progress') files[p.file] = p.progress || 0;
      else if (p.status === 'done') files[p.file] = 100;
      else return;
      post({ type: 'progress', file: p.file, pct: files[p.file] });
    }
  }).then((r) => { asr = r; return r; }, (err) => {
    loading = null; asr = null; loadedKey = '';
    throw err;
  });
  return loading;
}

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === 'load') {
      await load(m.model);
      post({ type: 'ready', id: m.id });
    } else if (m.type === 'run') {
      const model = await load(m.model);
      const out = await model(m.audio, {
        language: m.language || undefined,
        task: 'transcribe',
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5
      });
      post({ type: 'result', id: m.id, chunks: (out && out.chunks) || [], text: out ? out.text : '' });
    }
  } catch (err) {
    post({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
