// [AI Coach copy] Placeholder for the ME-rPPG deep-learning engine.
//
// The original project runs ME-rPPG next to POS for comparison. The coach site only uses POS (the original
// project's default), so this stub keeps rppg.js unchanged while skipping the ~30 MB model and onnxruntime.
// It always reports "off", which makes rppg.js use POS for everything.

export class MeRppg {
  constructor() {
    this.status = 'off';
    this.error = null;
    this.info = null;
    this.warmLeft = 0;
    this.stats = {};
    this.onBvp = null;
  }
  load() {}
  reset() {}
  cropBox() { return null; }
  pushVideo() {}
  pushRgba() {}
  analyze() { return { ready: false, progress: 0 }; }
  timing() { return null; }
}
