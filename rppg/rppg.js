// ============================================================
// rPPG 心率量測引擎（第二版：依實測結果改良）
//
// 流程：攝影機影格（1280×720，用攝影機的拍攝時間戳）
//      → MediaPipe 臉部特徵點 → 三個 ROI（額頭、左頰、右頰）＋ 一個背景參考區
//      → 每幀用「原解析度」取 ROI 內膚色像素的 RGB 平均（各區分開存）
//      → 每 0.1 秒：各區各自做 POS → 帶通濾波 → 功率譜
//                    → 依各區 SNR 加權合併（spectral fusion）
//                    → 背景也出現的頻率（燈光頻閃）予以抑制 → 心率與 SNR
//      → 每 1 秒：SNR 達到門檻才輸出心率（取最近 5 次中位數），否則輸出「訊號不足」
//
// 改良原因（2026/11 實測）：坐遠時臉變小、天花板 LED 燈干擾，
// SNR 常低於 0 dB，舊版仍會輸出一個錯誤的數字（例如 50 幾）。
//
// 第三版（2026/11）：同時跑第二種演算法「ME-rPPG 深度學習」（js/merppg.js）
//      → 同一個 MediaPipe 結果算出臉部外框 → 裁切縮成 36×36 → 背景執行緒的神經網路
//      → 每幀一個 BVP 值 → 與 POS 用同一套頻譜方法算心率與 SNR
//   兩種方法每一秒都會同時算出心率；設定裡的「主要演算法」決定哪一個拿去顯示、閉環與記錄主欄位。
// ============================================================

// [AI Coach copy] MediaPipe comes from the same CDN build the site already uses for the expression CNN,
// instead of the 23 MB local vendor/ folder of the original project.
import { FaceLandmarker, FilesetResolver } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
const MP_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const FACE_LANDMARKER = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
import * as dsp from './dsp.js';
import { predictReliability } from './ml.js';
import { MeRppg } from './merppg.js';

const FS = 30;          // 重新取樣頻率（Hz）
const MIN_SEC = 6;      // 至少累積 6 秒才開始估計心率
const WAVE_SEC = 6;     // 畫面上的脈搏波顯示最近 6 秒
const MAX_ROI_PX = 512; // ROI 取像素的最大邊長

// MediaPipe 臉部特徵點編號（478 點模型）
const LM = { forehead: 151, cheekL: 50, cheekR: 280, faceL: 234, faceR: 454, nose: 1 };
export const ROI_NAMES = ['R1', 'R2', 'R3'];

function randn() {
  // 常態分布亂數（Box–Muller），模擬模式用
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 依臉寬佔畫面寬度的比例判斷距離 */
export function distanceHint(faceSize) {
  if (faceSize === null || faceSize === undefined) return null;
  if (faceSize < 0.22) return 'far';
  if (faceSize > 0.6) return 'near';
  return 'ok';
}

/**
 * 列出所有可用的攝影機（label 只有在「已經要求過一次攝影機權限」之後才會有名稱，
 * 否則瀏覽器會把名字藏起來，只給一串看不懂的 id）
 */
export async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}

export class RppgEngine {
  constructor(videoEl) {
    this.video = videoEl;
    this.scratch = document.createElement('canvas');           // 取 ROI 像素用
    this.scratch.width = MAX_ROI_PX; this.scratch.height = MAX_ROI_PX;
    this.sctx = this.scratch.getContext('2d', { willReadFrequently: true });
    this.tiny = document.createElement('canvas');               // 整個畫面的平均亮度
    this.tiny.width = 32; this.tiny.height = 18;
    this.tctx = this.tiny.getContext('2d', { willReadFrequently: true });
    this.preview = null;
    this.landmarker = null;
    this.stream = null;
    this.track = null;
    this.running = false;
    this.sim = false;
    this.windowSec = 10;
    this.snrMin = 0;
    this.listeners = { estimate: [], update: [], status: [] };
    this.status = {
      camera: 'off', model: 'off', face: false, fps: 0, width: 0, height: 0,
      brightness: null, motion: null, snr: null, hr: null, error: null, sim: false,
      faceSize: null, light: null, camLock: null,
    };
    this.camInfo = null;
    this.rec = null;      // 診斷錄製中的原始資料
    this.timers = [];
    // 第二種演算法：ME-rPPG 深度學習（模型在背景執行緒，兩種方法同時計算）
    this.algorithm = 'pos';   // 主要演算法：'pos' 或 'merppg'（設定頁選擇）
    this.dl = new MeRppg();
    this.dl.onBvp = (t, v, ms) => this.recordBvp(t, v, ms);
    this.dlBox = null;        // 深度學習的臉部裁切外框（畫在預覽上）
    this.latestDl = null;
    this.simFlicker = 1;      // 模擬模式的燈光頻閃強度（測試用，0 = 關閉）
    this.simTruth = null;     // 模擬模式的「真實」心率（測試用）
    this.resetBuffers();
  }

  /** 實際使用中的主要演算法（選了 ME-rPPG 但模型載入失敗時，自動退回 POS） */
  activeAlgo() {
    return this.algorithm === 'merppg' && this.dl.status !== 'error' ? 'merppg' : 'pos';
  }

  // ---------- 事件 ----------
  on(evt, fn) {
    this.listeners[evt].push(fn);
    return () => { this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn); };
  }
  emit(evt, data) { this.listeners[evt].forEach((fn) => fn(data)); }
  setStatus(patch) { Object.assign(this.status, patch); this.emit('status', this.status); }

  resetBuffers() {
    this.t = [];
    this.ch = ROI_NAMES.map(() => ({ r: [], g: [], b: [] })); // 三個 ROI 各自的 RGB
    this.bg = { r: [], g: [], b: [] };                         // 背景參考區
    this.recent = [];
    this.recentDl = [];
    this.rawRecent = [];
    this.latest = null;
    this.latestDl = null;
    if (this.dl) this.dl.reset(); // 訊號中斷：深度學習模型的「記憶」也一起清掉
    this.frameCount = 0;
    this.lastSampleT = null;
    this.lastFrameT = null;
    this.lastNose = null;
    this.motionAvg = 0;
    this.brightAvg = null;
    this.faceSize = null;
  }

  attachPreview(canvas) {
    this.preview = canvas;
    if (canvas) this.sizePreview();
  }

  /** 預覽畫布的長寬比跟著攝影機（16:9 或 4:3） */
  sizePreview() {
    const c = this.preview;
    if (!c) return;
    const w = this.video.videoWidth || 640, h = this.video.videoHeight || 480;
    const H = Math.round((640 * h) / w);
    if (c.width !== 640 || c.height !== H) { c.width = 640; c.height = H; }
  }

  // ---------- 啟動 / 停止 ----------
  async start({ sim = false, windowSec = 10, snrMin = 0, lockCamera = true, algorithm = 'pos', cameraId = '' } = {}) {
    this.windowSec = windowSec;
    this.snrMin = snrMin;
    this.algorithm = algorithm;
    if (this.running && this.sim === sim && this.cameraId === cameraId) return;
    if (this.running) this.stop();
    this.sim = sim;
    this.cameraId = cameraId;
    this.running = true;
    this.resetBuffers();
    this.timers.push(setInterval(() => this.process(), 100));
    this.timers.push(setInterval(() => this.tickSecond(), 1000));
    // 深度學習模型在背景載入（約 1–2 秒），不用等它；載入前送來的影格會被略過
    this.dl.load();

    if (sim) { this.startSim(); return; }

    this.setStatus({ camera: 'starting', error: null, sim: false, camLock: null, camFallback: false });
    const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: cameraId ? { ...base, deviceId: { exact: cameraId } } : base,
        audio: false,
      });
    } catch (e) {
      // 指定的攝影機不見了（拔掉、換孔位、deviceId 失效）：改用預設攝影機，而不是直接失敗
      if (cameraId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
        try {
          this.stream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false });
          this.cameraId = '';
          this.setStatus({ camFallback: true });
        } catch (e2) {
          this.running = false;
          this.clearTimers();
          this.setStatus({ camera: 'error', error: e2.name || String(e2) });
          throw e2;
        }
      } else {
        this.running = false;
        this.clearTimers();
        this.setStatus({ camera: 'error', error: e.name || String(e) });
        throw e;
      }
    }
    this.track = this.stream.getVideoTracks()[0];
    this.video.srcObject = this.stream;
    await this.video.play();
    this.camInfo = {
      label: this.track.label,
      settings: this.track.getSettings ? this.track.getSettings() : null,
      capabilities: this.track.getCapabilities ? this.track.getCapabilities() : null,
      lock: 'pending',
    };
    this.sizePreview();
    this.setStatus({ camera: 'on', width: this.video.videoWidth, height: this.video.videoHeight });

    try {
      await this.loadModel();
    } catch (e) {
      console.error(e);
      this.setStatus({ model: 'error', error: 'model' });
    }
    this.frameLoop();
    // 等自動曝光穩定 3 秒後，鎖住曝光與白平衡，避免畫面自己忽亮忽暗
    if (lockCamera) this.timers.push(setTimeout(() => this.lockCamera(), 3000));
  }

  stop() {
    this.running = false;
    this.clearTimers();
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    this.track = null;
    this.video.srcObject = null;
    this.setStatus({ camera: 'off', face: false, fps: 0 });
  }

  clearTimers() { this.timers.forEach((id) => { clearInterval(id); clearTimeout(id); }); this.timers = []; }

  /**
   * 鎖定曝光、白平衡、對焦（攝影機支援才做）
   * 鎖定後若畫面亮度變化超過 35%，代表鎖定值不合適，改回自動。
   */
  async lockCamera() {
    const tr = this.track;
    if (!tr || !tr.getCapabilities || !this.camInfo) return;
    const caps = tr.getCapabilities();
    const cur = tr.getSettings();
    const adv = {};
    const done = [];
    if (caps.exposureMode && caps.exposureMode.includes('manual')) {
      adv.exposureMode = 'manual';
      if (cur.exposureTime) adv.exposureTime = cur.exposureTime;
      done.push('exposure');
    }
    if (caps.whiteBalanceMode && caps.whiteBalanceMode.includes('manual')) {
      adv.whiteBalanceMode = 'manual';
      if (cur.colorTemperature) adv.colorTemperature = cur.colorTemperature;
      done.push('whiteBalance');
    }
    if (caps.focusMode && caps.focusMode.includes('manual')) {
      adv.focusMode = 'manual';
      if (cur.focusDistance) adv.focusDistance = cur.focusDistance;
      done.push('focus');
    }
    if (!done.length) {
      this.camInfo.lock = 'unsupported';
      this.setStatus({ camLock: 'unsupported' });
      return;
    }
    const before = this.brightAvg;
    try {
      await tr.applyConstraints({ advanced: [adv] });
    } catch (e) {
      this.camInfo.lock = 'failed: ' + (e.name || e);
      this.setStatus({ camLock: 'failed' });
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
    const after = this.brightAvg;
    if (before && after && Math.abs(after - before) / before > 0.35) {
      try {
        await tr.applyConstraints({ advanced: [{ exposureMode: 'continuous', whiteBalanceMode: 'continuous' }] });
      } catch (e) { /* 改回自動失敗也沒關係 */ }
      this.camInfo.lock = 'reverted';
      this.setStatus({ camLock: 'reverted' });
      return;
    }
    this.camInfo.lock = done.join('+');
    this.camInfo.settingsAfter = tr.getSettings();
    this.setStatus({ camLock: 'locked' });
  }

  async loadModel() {
    if (this.landmarker) { this.setStatus({ model: 'ready' }); return; }
    this.setStatus({ model: 'loading' });
    const fileset = await FilesetResolver.forVisionTasks(MP_WASM);   // [AI Coach copy] CDN instead of vendor/
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: FACE_LANDMARKER, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
    try {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, options('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU 模式失敗，改用 CPU', e);
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, options('CPU'));
      this.delegate = 'CPU';
    }
    this.lastDetectTs = 0;
    this.setStatus({ model: 'ready' });
  }

  // ---------- 每一幀 ----------
  frameLoop() {
    const v = this.video;
    const step = (now, meta) => {
      if (!this.running || this.sim) return;
      try { this.onFrame(now, meta); } catch (e) { console.error(e); }
      schedule();
    };
    const schedule = () => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(step) : requestAnimationFrame((now) => step(now, null)));
    schedule();
  }

  onFrame(now, meta) {
    const v = this.video;
    if (v.readyState < 2) return;
    // 優先使用攝影機的拍攝時間（比程式收到影格的時間更準確）
    const tMs = (meta && meta.captureTime) || (meta && meta.expectedDisplayTime) || now || performance.now();
    if (this.lastFrameT !== null && tMs <= this.lastFrameT) return; // 重複的影格
    this.lastFrameT = tMs;
    this.frameCount++;
    const W = v.videoWidth, H = v.videoHeight;

    let rois = null;
    this.lastLm = null;
    if (this.landmarker) {
      const ts = Math.max(performance.now(), this.lastDetectTs + 1);
      this.lastDetectTs = ts;
      // 深度學習推論：MediaPipe 神經網路從影像找出 478 個臉部特徵點
      const t0 = performance.now();
      const res = this.landmarker.detectForVideo(v, ts);
      const dt = performance.now() - t0;
      this.inferMs = this.inferMs ? this.inferMs * 0.95 + dt * 0.05 : dt;
      const lm = res.faceLandmarks && res.faceLandmarks[0];
      if (lm) { rois = this.computeRois(lm, W, H); this.lastLm = lm; }
    }

    if (rois) {
      const samples = rois.list.map((q) => this.sampleRect(q, true));
      const bg = rois.bg ? this.sampleRect(rois.bg, false) : null;
      const glob = this.globalMean();
      if (samples.some((x) => x)) {
        this.pushSample(tMs / 1000, samples, bg || glob);
        // 深度學習：同一幀、同一組特徵點 → 臉部外框 → 36×36 → 背景執行緒推論
        this.dlBox = this.dl.cropBox(this.lastLm, W, H);
        if (this.dlBox) this.dl.pushVideo(v, this.dlBox, tMs / 1000);
        const ok = samples.filter((x) => x);
        const lum = ok.reduce((s, x) => s + 0.299 * x.r + 0.587 * x.g + 0.114 * x.b, 0) / ok.length;
        this.brightAvg = this.brightAvg === null ? lum : this.brightAvg * 0.95 + lum * 0.05;
        if (this.rec) this.recordFrame(tMs, rois, samples, bg, glob);
      }
      if (this.lastNose) {
        const d = Math.hypot(rois.nose.x - this.lastNose.x, rois.nose.y - this.lastNose.y);
        this.motionAvg = this.motionAvg * 0.9 + d * 0.1;
      }
      this.lastNose = rois.nose;
      this.faceSize = rois.faceSize;
      if (!this.status.face) this.setStatus({ face: true });
    } else if (this.status.face) {
      this.lastNose = null;
      this.dlBox = null;
      this.setStatus({ face: false });
    }
    this.drawPreview(rois);
  }

  /** 由特徵點算出三個臉部 ROI 與一個背景參考區（座標為攝影機原解析度的像素） */
  computeRois(lm, W, H) {
    const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
    const a = P(LM.faceL), b = P(LM.faceR);
    const faceW = Math.hypot(b.x - a.x, b.y - a.y);
    if (faceW < 30) return null;
    const rect = (c, w, h) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
    const fh = P(LM.forehead);
    const list = [
      { name: 'R1', ...rect(fh, 0.42 * faceW, 0.16 * faceW) },
      { name: 'R2', ...rect(P(LM.cheekL), 0.18 * faceW, 0.18 * faceW) },
      { name: 'R3', ...rect(P(LM.cheekR), 0.18 * faceW, 0.18 * faceW) },
    ];
    // 背景參考區：臉的旁邊、與額頭同高（不是皮膚，所以不會有脈搏，只有燈光與曝光的變化）
    const s = 0.3 * faceW;
    const xMin = Math.min(a.x, b.x), xMax = Math.max(a.x, b.x);
    let bx = xMin - 0.35 * faceW - s;
    if (bx < 0) bx = xMax + 0.35 * faceW;
    const bg = bx + s <= W && bx >= 0 ? { name: 'BG', x: bx, y: Math.max(0, fh.y - s / 2), w: s, h: s } : null;
    return { list, bg, nose: P(LM.nose), faceW, faceSize: faceW / W };
  }

  /**
   * 用原解析度取一個矩形區域的 RGB 平均
   * skin = true：只取膚色像素（YCrCb 範圍），排除眉毛、頭髮、陰影；也排除過曝與過暗的像素
   */
  sampleRect(q, skin) {
    const v = this.video;
    const x = Math.max(0, Math.round(q.x)), y = Math.max(0, Math.round(q.y));
    const w = Math.min(v.videoWidth - x, Math.round(q.w)), h = Math.min(v.videoHeight - y, Math.round(q.h));
    if (w < 2 || h < 2) return null;
    const dw = Math.min(w, MAX_ROI_PX), dh = Math.min(h, MAX_ROI_PX);
    this.sctx.drawImage(v, x, y, w, h, 0, 0, dw, dh);
    const d = this.sctx.getImageData(0, 0, dw, dh).data;
    let sr = 0, sg = 0, sb = 0, sn = 0, ar = 0, ag = 0, ab = 0, an = 0;
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2];
      if (R >= 250 || G >= 250 || B >= 250) continue;              // 過曝
      if (0.299 * R + 0.587 * G + 0.114 * B < 25) continue;        // 太暗
      ar += R; ag += G; ab += B; an++;
      if (!skin) continue;
      const cr = 128 + 0.5 * R - 0.4187 * G - 0.0813 * B;
      const cb = 128 - 0.1687 * R - 0.3313 * G + 0.5 * B;
      if (cr >= 133 && cr <= 173 && cb >= 77 && cb <= 127) { sr += R; sg += G; sb += B; sn++; }
    }
    if (an < 10) return null;
    if (skin && sn >= 0.2 * an) return { r: sr / sn, g: sg / sn, b: sb / sn, n: sn };
    return { r: ar / an, g: ag / an, b: ab / an, n: an };
  }

  globalMean() {
    this.tctx.drawImage(this.video, 0, 0, 32, 18);
    const d = this.tctx.getImageData(0, 0, 32, 18).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    return { r: r / n, g: g / n, b: b / n };
  }

  /** samples：三個 ROI 的 {r,g,b}（某區取不到時沿用上一幀）；bg：背景 {r,g,b} */
  pushSample(t, samples, bg) {
    // 臉部中斷超過 0.5 秒 → 清空緩衝，避免把不連續的訊號接在一起
    if (this.lastSampleT !== null && t - this.lastSampleT > 0.5) {
      const keep = this.faceSize;
      this.resetBuffers();
      this.faceSize = keep;
    }
    this.lastSampleT = t;
    this.t.push(t);
    const fallback = samples.find((x) => x);
    samples.forEach((sm, i) => {
      const c = this.ch[i];
      const v = sm || (c.r.length ? { r: c.r[c.r.length - 1], g: c.g[c.g.length - 1], b: c.b[c.b.length - 1] } : fallback);
      c.r.push(v.r); c.g.push(v.g); c.b.push(v.b);
    });
    this.bg.r.push(bg.r); this.bg.g.push(bg.g); this.bg.b.push(bg.b);
    const keepFrom = t - (this.windowSec + 1);
    while (this.t.length && this.t[0] < keepFrom) {
      this.t.shift();
      for (const c of [...this.ch, this.bg]) { c.r.shift(); c.g.shift(); c.b.shift(); }
    }
  }

  // ---------- 每 0.1 秒：分析（兩種演算法都算） ----------
  process() {
    const pos = this.processPos();
    const dl = this.dl.analyze(this.windowSec, MIN_SEC, FS);
    this.latestDl = dl.ready ? { hr: dl.hr, f0: dl.f0, snr: dl.snr } : null;
    const algo = this.activeAlgo();
    const brief = (x) => (x.ready ? { ready: true, hr: x.hr, snr: x.snr } : { ready: false, progress: x.progress || 0 });
    const base = {
      algo, face: this.status.face,
      pos: brief(pos),
      dl: { ...brief(dl), status: this.dl.status, warmLeft: this.dl.warmLeft },
    };
    const P = algo === 'merppg' ? dl : pos;   // 畫面上的脈搏波與頻譜：顯示主要演算法的結果
    if (!P.ready) {
      this.emit('update', { ...base, ready: false, progress: P.progress || 0 });
      return;
    }
    const light = pos.ready ? pos.light : null;
    const wN = Math.min(P.pulse.length, WAVE_SEC * FS);
    const wave = Array.from(P.pulse.slice(P.pulse.length - wN));
    const peak = Math.max(...wave.map(Math.abs)) || 1;
    const maxP = Math.max(...P.power) || 1;
    this.emit('update', {
      ...base,
      ready: true,
      wave: wave.map((v) => v / peak),
      spectrum: { freqs: P.freqs, power: P.power.map((p) => p / maxP), f0: P.f0, bgF0: light ? light.f0 : null },
      hrInst: P.hr,
      snr: P.snr,
      reliable: P.snr >= this.snrMin,
      rois: pos.ready ? this.latest.rois : null,
      light,
    });
  }

  /** POS：三區 ROI ＋ 背景迴歸消除 ＋ 加權合併（第二版的方法，內容不變） */
  processPos() {
    const n = this.t.length;
    const span = n > 1 ? this.t[n - 1] - this.t[0] : 0;
    const fresh = this.lastSampleT !== null && performance.now() / 1000 - this.lastSampleT < 1;
    if (!fresh || span < MIN_SEC) return { ready: false, progress: Math.min(1, span / MIN_SEC) };
    const win = Math.min(span, this.windowSec);
    const N = Math.floor(win * FS);
    const tStart = this.t[n - 1] - N / FS;
    // 1) 背景參考區：背景不是皮膚，直接看亮度（綠色通道）有沒有週期性波動
    //    （不能用 POS：POS 會把單一來源的燈光波動自己抵消掉，就偵測不到了）
    const bgG = dsp.resample(this.t, this.bg.g, tStart, FS, N);
    const bgSig = dsp.greenOnly(bgG, FS);
    const bgSp = dsp.bandSpectrum(bgSig, FS);
    const bg = dsp.peakSnr(bgSp.freqs, bgSp.power);
    const light = bg.snr >= 3 ? { f0: bg.f0, snr: bg.snr } : null;

    // 2) 三個 ROI 各自分析；偵測到燈光干擾時，先扣掉與背景同步的成分再做 POS
    const pulseOf = (c) => {
      let r = dsp.resample(this.t, c.r, tStart, FS, N);
      let g = dsp.resample(this.t, c.g, tStart, FS, N);
      let b = dsp.resample(this.t, c.b, tStart, FS, N);
      if (light) {
        r = dsp.removeReference(r, bgSig, FS);
        g = dsp.removeReference(g, bgSig, FS);
        b = dsp.removeReference(b, bgSig, FS);
      }
      return dsp.bandpass(dsp.pos(r, g, b, FS), FS);
    };
    const rois = this.ch.map((c) => {
      const pulse = pulseOf(c);
      const sp = dsp.bandSpectrum(pulse, FS);
      return { pulse, ...sp, ...dsp.peakSnr(sp.freqs, sp.power) };
    });

    // 3) 依各區 SNR 加權合併
    const freqs = rois[0].freqs;
    const fused = dsp.fuse(rois);
    const pk = dsp.peakSnr(freqs, fused);

    this.latest = {
      hr: pk.hr, f0: pk.f0, snr: pk.snr, light, bgSnr: bg.snr,
      rois: rois.map((r) => ({ hr: r.hr, snr: r.snr })),
    };

    // 畫面上的脈搏波：用 SNR 最好的 ROI
    const best = rois.reduce((a, b) => (b.snr > a.snr ? b : a));
    return { ready: true, pulse: best.pulse, freqs, power: fused, hr: pk.hr, f0: pk.f0, snr: pk.snr, light };
  }

  // ---------- 每 1 秒：輸出給實驗記錄 ----------
  tickSecond() {
    const fps = this.frameCount;
    this.frameCount = 0;
    const fresh = this.lastSampleT !== null && performance.now() / 1000 - this.lastSampleT < 1;

    // 1) POS（第二版的作法）
    const pos = { hr: null, hrRaw: null, snr: null, passed: false };
    let features = null, reliability = null;
    const L = this.latest;
    if (fresh && L) {
      pos.hrRaw = L.hr;
      pos.snr = L.snr;
      // 最近 5 秒的原始估計（不論品質），用來算「心率穩定度」特徵
      this.rawRecent = (this.rawRecent || []).concat([L.hr]).slice(-5);
      features = this.features(L);
      // 品質把關：有訓練好的機器學習模型就用模型判斷，否則用 SNR 門檻
      // （可信度模型是用 POS 的訊號特徵訓練的，所以只用在 POS）
      let ok;
      if (this.qualityModel) {
        reliability = predictReliability(this.qualityModel, features);
        ok = reliability >= this.qualityModel.threshold;
      } else {
        ok = L.snr >= this.snrMin;
      }
      if (ok) {
        this.recent.push(L.hr);
        if (this.recent.length > 5) this.recent.shift();
        pos.hr = dsp.median(this.recent);
        pos.passed = true;
      } else {
        this.recent = []; // 訊號不足：不輸出心率，也不把舊值帶過去
      }
    } else {
      this.rawRecent = [];
    }

    // 2) ME-rPPG 深度學習：同樣的 SNR 門檻、同樣取最近 5 次中位數
    const dl = { hr: null, hrRaw: null, snr: null, passed: false };
    const D = this.latestDl;
    if (D) {
      dl.hrRaw = D.hr;
      dl.snr = D.snr;
      if (D.snr >= this.snrMin) {
        this.recentDl.push(D.hr);
        if (this.recentDl.length > 5) this.recentDl.shift();
        dl.hr = dsp.median(this.recentDl);
        dl.passed = true;
      } else {
        this.recentDl = [];
      }
    } else {
      this.recentDl = [];
    }
    const tm = this.dl.timing();
    dl.status = this.dl.status;
    dl.ms = tm ? tm.mean : null;            // 最近每幀平均推論時間（毫秒）
    dl.warmLeft = this.dl.warmLeft;

    // 3) 主要演算法的結果放在最外層（hr、hrRaw、snr），舊的畫面與記錄程式不用改
    const algo = this.activeAlgo();
    const P = algo === 'merppg' ? dl : pos;
    const light = fresh && L ? L.light : null;
    this.setStatus({ fps, hr: P.hr, snr: P.snr, brightness: this.brightAvg, motion: this.motionAvg, faceSize: this.faceSize, light, reliability, algo, dlStatus: this.dl.status });
    this.emit('estimate', {
      hr: P.hr, hrRaw: P.hrRaw, snr: P.snr, algo, pos, dl,
      face: this.status.face && fresh, fps,
      brightness: this.brightAvg, motion: this.motionAvg, faceSize: this.faceSize, light,
      features, reliability, gate: algo === 'pos' && this.qualityModel ? 'ml' : 'snr',
      valid: P.hr !== null,
    });
  }

  /**
   * 機器學習用的 8 個訊號特徵（每秒一組）
   * 這些數字描述「這一秒的量測條件好不好」，模型用它們預測這次心率可不可信。
   */
  features(L) {
    const hrs = L.rois.map((r) => r.hr);
    return {
      snr: L.snr,                                                // 合併後的訊號雜訊比
      roiSnrMean: L.rois.reduce((s, r) => s + r.snr, 0) / L.rois.length, // 三區平均 SNR
      roiSpread: dsp.std(hrs),                                   // 三區心率的差異：越一致越可信
      hrStability: this.rawRecent.length > 1 ? dsp.std(this.rawRecent) : 0, // 最近 5 秒估計跳動多大
      motion: this.motionAvg || 0,                               // 頭部位移
      faceSize: this.faceSize || 0,                              // 臉寬 / 畫面寬（距離）
      brightness: this.brightAvg || 0,                           // 臉部亮度
      lightSnr: L.bgSnr,                                         // 背景週期波動（燈光干擾）
    };
  }

  // ---------- 診斷錄製 ----------
  startRecording() {
    this.rec = { t0: performance.now(), frames: [], dl: [], truth: [], dlStats0: { ...this.dl.stats } };
  }

  /** 深度學習每幀的輸出（背景執行緒算完才回來，所以另外存一張表） */
  recordBvp(t, v, ms) {
    if (!this.rec) return;
    this.rec.dl.push([Math.round(t * 1000 - this.rec.t0), Math.round(v * 1e5) / 1e5, Math.round(ms * 100) / 100]);
  }

  recordFrame(tMs, rois, samples, bg, glob) {
    const r2 = (x) => Math.round(x * 100) / 100;
    const row = [Math.round(tMs - this.rec.t0), r2(rois.faceSize * 1000) / 1000];
    for (const s of samples) row.push(s ? r2(s.r) : null, s ? r2(s.g) : null, s ? r2(s.b) : null, s ? s.n : 0);
    row.push(bg ? r2(bg.r) : null, bg ? r2(bg.g) : null, bg ? r2(bg.b) : null);
    row.push(r2(glob.r), r2(glob.g), r2(glob.b), r2(this.motionAvg));
    this.rec.frames.push(row);
  }

  stopRecording() {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return null;
    const s0 = rec.dlStats0, s1 = this.dl.stats;
    return {
      columns: ['t_ms', 'face_size', 'R1_r', 'R1_g', 'R1_b', 'R1_n', 'R2_r', 'R2_g', 'R2_b', 'R2_n', 'R3_r', 'R3_g', 'R3_b', 'R3_n', 'BG_r', 'BG_g', 'BG_b', 'ALL_r', 'ALL_g', 'ALL_b', 'motion'],
      frames: rec.frames,
      // ME-rPPG：每幀的 BVP 輸出與推論時間；sent／skipped／warm 是這段錄製期間送出、跳過、暖機的幀數
      dl: {
        columns: ['t_ms', 'bvp', 'infer_ms'],
        samples: rec.dl,
        status: this.dl.status,
        error: this.dl.error,
        info: this.dl.info,
        sent: s1.sent - s0.sent, skipped: s1.skipped - s0.skipped, warm: s1.warm - s0.warm,
      },
      truth: this.sim ? rec.truth : undefined, // 模擬模式的真實心率 [t_ms, BPM]
      algorithm: this.activeAlgo(),
      video: this.sim ? { width: 1280, height: 720 } : { width: this.video.videoWidth, height: this.video.videoHeight },
      camera: this.camInfo,
      sim: this.sim,
    };
  }

  // ---------- 預覽畫面 ----------
  drawPreview(rois) {
    const c = this.preview;
    if (!c || !c.isConnected) return;
    this.sizePreview();
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    const sx = W / (this.video.videoWidth || W), sy = H / (this.video.videoHeight || H);
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1); // 鏡像，看起來像照鏡子
    ctx.drawImage(this.video, 0, 0, W, H);
    ctx.restore();
    // 顯示神經網路找到的 478 個臉部特徵點（機器學習頁面用）
    if (this.showLandmarks && this.lastLm) {
      ctx.fillStyle = 'rgba(0,255,170,0.85)';
      for (const p of this.lastLm) ctx.fillRect(W - p.x * W - 1, p.y * H - 1, 2, 2);
    }
    if (!rois) return;
    ctx.lineWidth = 2;
    ctx.font = '12px Consolas, monospace';
    const box = (q, stroke, fill, dash) => {
      const x = W - (q.x + q.w) * sx; // 鏡像後的位置
      ctx.setLineDash(dash || []);
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.fillRect(x, q.y * sy, q.w * sx, q.h * sy);
      ctx.strokeRect(x, q.y * sy, q.w * sx, q.h * sy);
      ctx.setLineDash([]);
      ctx.fillStyle = stroke;
      ctx.fillText(q.name, x, q.y * sy - 4);
    };
    // 綠色虛線：ME-rPPG 深度學習的裁切範圍（整張臉，縮成 36×36 送進神經網路）
    if (this.dlBox && this.dl.status === 'ready') box(this.dlBox, '#009E73', 'rgba(0,158,115,0)', [3, 3]);
    rois.list.forEach((q) => box(q, '#56B4E9', 'rgba(86,180,233,0.15)'));
    if (rois.bg) box(rois.bg, '#E69F00', 'rgba(230,159,0,0.10)', [5, 4]);
  }

  // ---------- 模擬訊號模式 ----------
  // 模擬三個 ROI（同一個脈搏、各自的雜訊）與背景；並加入「燈光頻閃」假訊號，
  // 用來測試背景抑制是否有效（臉與背景都會有同一個 1.7 Hz 的燈光波動）。
  startSim() {
    this.setStatus({ camera: 'sim', model: 'sim', sim: true, face: true, width: 1280, height: 720, error: null, camLock: null });
    this.camInfo = { label: 'simulation', lock: 'sim' };
    let simHr = 80, target = 80, phase = 0, nextChange = 0;
    let tPrev = performance.now() / 1000;
    this.faceSize = 0.33;
    this.timers.push(setInterval(() => {
      const t = performance.now() / 1000;
      const dt = t - tPrev; tPrev = t;
      if (t > nextChange) { target = 70 + Math.random() * 26; nextChange = t + 15 + Math.random() * 15; }
      simHr += (target - simHr) * 0.01 + randn() * 0.05;
      this.simTruth = simHr;
      if (this.rec) this.rec.truth.push([Math.round(t * 1000 - this.rec.t0), Math.round(simHr * 10) / 10]);
      phase += 2 * Math.PI * (simHr / 60) * dt;
      const p = Math.sin(phase) + 0.35 * Math.sin(2 * phase - 0.8);
      const illum = 1 + 0.01 * Math.sin(2 * Math.PI * 0.07 * t) + 0.002 * randn();
      const fl = this.simFlicker * 0.004 * Math.sin(2 * Math.PI * 1.7 * t); // 燈光頻閃的折疊假訊號（102 BPM）
      const face = () => ({
        r: 170 * illum * (1 + 0.0010 * p + 1.2 * fl) + randn() * 0.25,
        g: 120 * illum * (1 + 0.0025 * p + 1.0 * fl) + randn() * 0.25,
        b: 100 * illum * (1 + 0.0016 * p + 0.7 * fl) + randn() * 0.25,
      });
      const samples = [face(), face(), face()];
      const bg = { r: 90 * illum * (1 + 1.2 * fl) + randn() * 0.2, g: 95 * illum * (1 + 1.0 * fl) + randn() * 0.2, b: 100 * illum * (1 + 0.7 * fl) + randn() * 0.2 };
      this.frameCount++;
      this.pushSample(t, samples, bg);
      // 深度學習需要「影像」：合成一張 36×36 的假臉（膚色隨脈搏變化，背景只有燈光變化）
      if (this.dl.status === 'ready') this.dl.pushRgba(this.simFace(p, illum, fl), t);
      this.brightAvg = 0.299 * samples[0].r + 0.587 * samples[0].g + 0.114 * samples[0].b;
      this.motionAvg = 0.3 + Math.abs(randn()) * 0.1;
      if (this.rec) {
        const fakeRois = { faceSize: this.faceSize };
        this.recordFrame(t * 1000, fakeRois, samples.map((s) => ({ ...s, n: 500 })), bg, bg);
      }
      this.drawSimPreview(p);
    }, 1000 / FS));
  }

  /**
   * 模擬模式給深度學習用的 36×36 假臉（RGBA，數值 0–255）
   * 膚色區（橢圓）：顏色 × 照明 ×（1 + 脈搏 + 頻閃），每個像素加一點雜訊
   * 眼睛、嘴巴：較暗、沒有脈搏；背景：只有照明與頻閃
   * 注意：這是「合成」影像，跟模型訓練時看過的真人臉不一樣，只用來測試程式流程與推論速度。
   */
  simFace(p, illum, fl) {
    const S = 36;
    if (!this.simImg) {
      this.simImg = new Float32Array(S * S * 4);
      this.simMask = new Uint8Array(S * S); // 0 背景、1 皮膚、2 五官
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          const inFace = ((x - 17.5) / 14) ** 2 + ((y - 19) / 17.5) ** 2 <= 1;
          const eye = (x - 11.5) ** 2 + (y - 15) ** 2 <= 4 || (x - 23.5) ** 2 + (y - 15) ** 2 <= 4;
          const mouth = Math.abs(y - 27) <= 1 && Math.abs(x - 17.5) <= 5;
          this.simMask[y * S + x] = !inFace ? 0 : eye || mouth ? 2 : 1;
        }
      }
    }
    const img = this.simImg;
    const skin = [170 * (1 + 0.0010 * p + 1.2 * fl), 120 * (1 + 0.0025 * p + 1.0 * fl), 100 * (1 + 0.0016 * p + 0.7 * fl)];
    const feat = [70 * (1 + 1.2 * fl), 50 * (1 + 1.0 * fl), 45 * (1 + 0.7 * fl)];
    const back = [90 * (1 + 1.2 * fl), 95 * (1 + 1.0 * fl), 100 * (1 + 0.7 * fl)];
    for (let j = 0; j < S * S; j++) {
      const m = this.simMask[j];
      const c = m === 1 ? skin : m === 2 ? feat : back;
      for (let k = 0; k < 3; k++) img[j * 4 + k] = Math.min(255, Math.max(0, c[k] * illum + randn() * 1.5));
      img[j * 4 + 3] = 255;
    }
    return img;
  }

  drawSimPreview(p) {
    const c = this.preview;
    if (!c || !c.isConnected) return;
    if (c.width !== 640 || c.height !== 360) { c.width = 640; c.height = 360; }
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    ctx.fillStyle = '#23282F';
    ctx.fillRect(0, 0, W, H);
    const shade = 70 + p * 6;
    ctx.fillStyle = `rgb(${shade + 20},${shade},${shade - 5})`;
    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2 + 10, 105, 140, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#56B4E9';
    ctx.lineWidth = 2;
    ctx.strokeRect(W / 2 - 60, 80, 120, 40);
    ctx.strokeRect(W / 2 - 85, 190, 44, 44);
    ctx.strokeRect(W / 2 + 41, 190, 44, 44);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#E69F00';
    ctx.strokeRect(W / 2 - 200, 80, 60, 60);
    ctx.setLineDash([]);
    ctx.fillStyle = '#FFD7B0';
    ctx.font = 'bold 18px "Microsoft JhengHei", sans-serif';
    ctx.fillText('模擬訊號 SIMULATION', 14, 28);
  }
}
