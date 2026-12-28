// The three local models, in a worker so the caveman's video never stutters.
// Phonon (the voice) needs Transformers.js 4.4, which is still a pre-release.
import { pipeline, env, TextStreamer } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0-next.3';

env.allowLocalModels = false;
const HF = 'https://huggingface.co/onnx-community';
// "Grub the Ogre", one of Phonon's Apache-2.0 voices.
const VOICE = `${HF}/phonon-31m-en-ONNX/resolve/main/voices/cYtsRSxV5q9IMehn.bin`;

// The small brain answers in 1 to 2 seconds; the big one (?big) takes 4 to 8 and guesses a little better.
const SMALL = [['gemma-4-E2B-it-ONNX', 'q4f16'], ['gemma-4-E2B-it-ONNX', 'q4']];
const BIG = [['gemma-4-E4B-it-ONNX', 'q4f16'], ['gemma-4-E4B-it-ONNX', 'q4'], ...SMALL];
const EARS = [
  ['cohere-transcribe-2.0-nano-ONNX', 'q4', 'webgpu', { language: 'en' }],
  ['cohere-transcribe-2.0-nano-ONNX', 'q4', 'wasm', { language: 'en' }],
  ['whisper-base.en', 'q8', 'wasm', {}],
];

let llm, asr, asrOptions, tts, voice;

// Hugging Face's download network returns passing 502s; wait and ask again.
async function patient(make, tries = 4) {
  for (let i = 1; ; i++) {
    try { return await make(); }
    catch (e) {
      if (i >= tries || !/bad gateway|fetch|network|50\d|unavailable|timeout/i.test(String(e?.message || e))) throw e;
      await new Promise((r) => setTimeout(r, i * 4000));
    }
  }
}
async function first(candidates, make) {
  let last;
  for (const c of candidates) {
    try { return await patient(() => make(c)); }
    catch (e) { console.warn('model failed', c[0], c[1], e); last = e; }
  }
  throw last;
}

async function load(big) {
  // The same cache the first solo version used, so nothing downloads twice.
  try { env.useCustomCache = true; env.customCache = await caches.open('hf-transformers-v1'); } catch {}
  const files = new Map();
  const progress_callback = (d) => {
    if (d.status !== 'progress' || !d.total) return;
    files.set(d.name + d.file, [d.loaded, d.total]);
    let got = 0, all = 0;
    for (const [l, t] of files.values()) { got += l; all += t; }
    postMessage({ type: 'progress', got, all });
  };

  postMessage({ type: 'stage', text: 'voice' });
  try {
    tts = await patient(() => pipeline('text-to-speech', 'onnx-community/phonon-31m-en-ONNX', { dtype: 'q4', device: 'webgpu', progress_callback }));
    voice = await patient(async () => {
      const r = await fetch(VOICE);
      if (!r.ok) throw new Error(`voice fetch ${r.status}`);
      return new Float32Array(await r.arrayBuffer());
    });
    postMessage({ type: 'model', part: 'voice', name: 'phonon-31m' });
  } catch (e) { console.warn('his own voice failed; using the computer voice', e); tts = null; }

  postMessage({ type: 'stage', text: 'ears' });
  asr = await first(EARS, async ([m, dtype, device, options]) => {
    const p = await pipeline('automatic-speech-recognition', `onnx-community/${m}`, { dtype, device, progress_callback });
    await p(new Float32Array(16000), options); // fail here, not mid-game
    asrOptions = options;
    postMessage({ type: 'model', part: 'ears', name: `${m} (${device})` });
    return p;
  });

  postMessage({ type: 'stage', text: 'brain' });
  llm = await first(big ? BIG : SMALL, async ([m, dtype]) => {
    const p = await pipeline('text-generation', `onnx-community/${m}`, { device: 'webgpu', dtype, progress_callback });
    postMessage({ type: 'model', part: 'brain', name: `${m} ${dtype}` });
    return p;
  });
}

const jobs = {
  async load({ big }) { await load(big); return true; },
  async hear({ audio }) { return (await asr(audio, asrOptions)).text || ''; },
  async say({ text }) {
    if (!tts) return null;
    const out = await tts(text, { speaker_embeddings: voice });
    return { audio: out.audio, rate: out.sampling_rate };
  },
  async think({ messages, max, stop }) {
    let text = '';
    const streamer = new TextStreamer(llm.tokenizer, { skip_prompt: true, skip_special_tokens: true, callback_function: (c) => { text += c; } });
    await llm(messages, { max_new_tokens: max, do_sample: false, return_full_text: false, stop_strings: [stop], streamer });
    return text;
  },
};

// One job at a time: the models share one graphics chip.
let chain = Promise.resolve();
onmessage = ({ data }) => {
  chain = chain.then(async () => {
    try { postMessage({ type: 'done', id: data.id, result: await jobs[data.job](data) }); }
    catch (e) { postMessage({ type: 'done', id: data.id, error: String(e?.message || e) }); }
  });
};
