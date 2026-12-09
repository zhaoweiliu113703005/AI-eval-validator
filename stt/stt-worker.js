// Speech recognition (sherpa-onnx streaming Zipformer, zh + en) in a Web Worker.
// Why a worker: the sherpa-onnx WebAssembly loader and MediaPipe (face detection on the page) both use the
// global name "Module", so on the page they overwrite each other. A worker has its own globals, and the
// decoding also stays off the main thread that runs the camera analysis.
//
// Messages from the page:
//   { type: "init", dataUrl }                  load the runtime; the 199 MB model data comes from dataUrl
//   { type: "audio", samples, rate, gen }      16 kHz mono Float32Array
//   { type: "reset" }                          start a new answer
// Messages to the page:
//   { type: "progress", loaded, total } | { type: "ready" } | { type: "error", message }
//   { type: "result", text, endpoint, gen }    text = the sentence so far; endpoint = it just ended (silence)

let rec = null;
let stream = null;

// Hugging Face answers 404 when the Referer is a *.workers.dev page, so the model is fetched without a Referer.
// (The Emscripten loader calls fetch() itself, so the option is added here for every request.)
const plainFetch = self.fetch.bind(self);
self.fetch = (url, opts) => plainFetch(url, Object.assign({ referrerPolicy: "no-referrer" }, opts));

// Errors inside the loader (e.g. the download failing) must reach the page, or it would wait forever.
const report = (err) => postMessage({ type: "error", message: String((err && err.message) || err) });
self.addEventListener("unhandledrejection", (e) => report(e.reason));
self.addEventListener("error", (e) => report(e.message));

self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === "init") {
    if (self.Module) return;
    self.Module = {
      // the runtime (.wasm) sits next to this file; the model data is too big for Cloudflare and comes from dataUrl
      locateFile: (f) => (f.endsWith(".data") ? m.dataUrl : "") + f,
      setStatus: (msg) => {
        const r = /\((\d+)\/(\d+)\)/.exec(msg || "");
        if (r) postMessage({ type: "progress", loaded: Number(r[1]), total: Number(r[2]) });
      },
      onRuntimeInitialized: () => {
        try {
          rec = createOnlineRecognizer(self.Module);   // default config = the bundled zh-en Zipformer
          postMessage({ type: "ready" });
        } catch (err) {
          postMessage({ type: "error", message: String((err && err.message) || err) });
        }
      },
      onAbort: (why) => postMessage({ type: "error", message: "abort: " + why }),
    };
    try {
      importScripts("sherpa-onnx-asr.js", "sherpa-onnx-wasm-main-asr.js");
    } catch (err) {
      postMessage({ type: "error", message: String((err && err.message) || err) });
    }
  } else if (m.type === "audio") {
    if (!rec) return;
    try {
      if (!stream) stream = rec.createStream();
      stream.acceptWaveform(m.rate, m.samples);
      while (rec.isReady(stream)) rec.decode(stream);
      const text = rec.getResult(stream).text || "";
      const endpoint = rec.isEndpoint(stream);   // about 1 s of silence: this sentence is final
      if (endpoint) rec.reset(stream);
      postMessage({ type: "result", text, endpoint, gen: m.gen });
    } catch (err) {
      postMessage({ type: "error", message: String((err && err.message) || err) });
    }
  } else if (m.type === "reset") {
    if (rec && stream) rec.reset(stream);
  }
};
