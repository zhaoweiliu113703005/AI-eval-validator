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
//
// 【AI 臨場教練網站的版本】
//   本網站只用 POS：merppg.js 在這裡只是一個「永遠回報關閉」的空殼，
//   所以 ME-rPPG 相關的程式碼會執行，但不會真的產生深度學習的心率。
//   這支引擎由 coach.js 建立與啟動，量到的心率再交給閉環音樂（closedloop.js / music.js）使用。
//
// 【名詞小辭典】（第一次看程式的人先讀這裡）
//   rPPG：remote photoplethysmography，「遠距光體積變化描記」。心臟每跳一下，臉部皮膚
//         血液量會變多一點，膚色（尤其綠色）就會有極微小的明暗變化，攝影機拍得到。
//   ROI：Region of Interest，「感興趣區域」，也就是我們拿來分析的那一小塊皮膚。
//   POS：Plane-Orthogonal-to-Skin，一種把 R、G、B 三條訊號組合成「脈搏波」的公式，
//        能抵消大部分「光線變亮變暗」與「頭微微晃動」造成的干擾。
//   帶通濾波：只留下某個頻率範圍（例如每分鐘 42～180 下）的變化，太慢（漂移）和太快（雜訊）都濾掉。
//   FFT／功率譜：把一段波形拆成「各種頻率各佔多少能量」，能量最高的那個頻率就是心跳頻率。
//   SNR：Signal-to-Noise Ratio，訊噪比（單位 dB）。心跳那個頻率的能量 ÷ 其他頻率的能量，
//        越高代表訊號越乾淨、心率越可信；0 dB 表示訊號和雜訊一樣大。
//   BVP：Blood Volume Pulse，血液容積脈搏波，就是畫面上看到的那條脈搏曲線。
// ============================================================

// 【AI 教練網站版本】MediaPipe 直接從 CDN（網路上的公開檔案伺服器）載入，
// 和網站表情辨識 CNN 用的是同一個版本，這樣就不用像原專案那樣放一個 23 MB 的本機 vendor/ 資料夾。
// FaceLandmarker：MediaPipe 的「臉部特徵點偵測器」，可以在臉上找出 478 個點（眼角、鼻尖、臉頰…）。
// FilesetResolver：負責下載 MediaPipe 需要的 WASM（在瀏覽器裡跑的高速程式碼）檔案。
import { FaceLandmarker, FilesetResolver } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
// MP_WASM：MediaPipe 的 WASM 檔案所在網址；FACE_LANDMARKER：臉部特徵點模型檔（float16 版）的網址
const MP_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const FACE_LANDMARKER = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
// dsp.js：訊號處理工具（重新取樣、POS、濾波、頻譜…）
import * as dsp from './dsp.js';
// ml.js：小型機器學習模型，依照訊號品質特徵預測「這次心率可不可信」
import { predictReliability } from './ml.js';
// merppg.js：深度學習 rPPG（本網站是空殼，永遠是關閉狀態）
import { MeRppg } from './merppg.js';

// ---------- 重要常數 ----------
// 攝影機每幀的時間間隔不一定平均，所以先把資料「重新取樣」成固定每秒 30 點（30 Hz），
// 之後的濾波與 FFT 都需要等間隔的資料才算得準。
const FS = 30;          // 重新取樣頻率（Hz）
const MIN_SEC = 6;      // 至少累積 6 秒才開始估計心率
const WAVE_SEC = 6;     // 畫面上的脈搏波顯示最近 6 秒
const MAX_ROI_PX = 512; // ROI 取像素的最大邊長

// MediaPipe 臉部特徵點編號（478 點模型）
// forehead＝額頭中央、cheekL／cheekR＝左右臉頰、faceL／faceR＝左右臉的最外側（用來量臉寬）、nose＝鼻尖（用來偵測頭動）
const LM = { forehead: 151, cheekL: 50, cheekR: 280, faceL: 234, faceR: 454, nose: 1 };
// 三個 ROI 的代號：R1＝額頭、R2＝左頰、R3＝右頰（順序和 roiBoxes() 回傳的順序一致）
export const ROI_NAMES = ['R1', 'R2', 'R3'];

/**
 * 產生一個「標準常態分布」的亂數（平均 0、標準差 1）。
 * 用 Box–Muller 公式把兩個 0～1 的均勻亂數轉成常態亂數，只在模擬模式產生假訊號雜訊時使用。
 * 輸出：一個數字（大多落在 -3～3 之間）
 */
function randn() {
  // 常態分布亂數（Box–Muller），模擬模式用
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * 依臉寬佔畫面寬度的比例判斷距離
 * 輸入：faceSize＝臉寬 ÷ 畫面寬（0～1），量不到時為 null
 * 輸出：'far'（太遠，臉不到畫面 22%）、'near'（太近，超過 60%）、'ok'（剛好），或 null
 */
export function distanceHint(faceSize) {
  if (faceSize === null || faceSize === undefined) return null;
  if (faceSize < 0.22) return 'far';
  if (faceSize > 0.6) return 'near';
  return 'ok';
}

/**
 * 列出所有可用的攝影機（label 只有在「已經要求過一次攝影機權限」之後才會有名稱，
 * 否則瀏覽器會把名字藏起來，只給一串看不懂的 id）
 * 輸出：Promise，內容是攝影機裝置的陣列（瀏覽器不支援時回傳空陣列）
 */
export async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}

/**
 * RppgEngine：整個心率量測引擎。
 * 使用方式：new RppgEngine(<video> 元素) → start() 開攝影機 → 用 on('estimate' / 'update' / 'status') 收結果 → stop() 關閉。
 * 內部有三個節奏：
 *   1. 每一幀（requestVideoFrameCallback）：找臉、取 ROI 的平均膚色 → onFrame()
 *   2. 每 0.1 秒：POS + 濾波 + 頻譜，算出「目前」的心率與脈搏波 → process()
 *   3. 每 1 秒：檢查 SNR、取中位數，正式發出一次心率 → tickSecond()
 */
export class RppgEngine {
  /**
   * 建構子：準備工作用的畫布與所有狀態欄位（此時還沒開攝影機）。
   * 輸入：videoEl＝用來播放攝影機畫面的 <video> 元素
   */
  constructor(videoEl) {
    this.video = videoEl;
    this.scratch = document.createElement('canvas');           // 取 ROI 像素用
    this.scratch.width = MAX_ROI_PX; this.scratch.height = MAX_ROI_PX;
    this.sctx = this.scratch.getContext('2d', { willReadFrequently: true });
    this.tiny = document.createElement('canvas');               // 整個畫面的平均亮度
    this.tiny.width = 32; this.tiny.height = 18;
    this.tctx = this.tiny.getContext('2d', { willReadFrequently: true });
    // preview＝顯示預覽（畫上 ROI 框）的畫布，可不設；landmarker＝MediaPipe 臉部特徵點偵測器（載入後才有）
    // stream＝攝影機的影像串流；track＝串流中的影像軌（可用來鎖定曝光等設定）
    // running＝引擎是否正在運作；sim＝是否為模擬模式（不用攝影機，自己產生假訊號）
    // windowSec＝分析視窗長度（用最近幾秒的資料算心率）；snrMin＝SNR 門檻（dB），低於此值就不輸出心率
    this.preview = null;
    this.landmarker = null;
    this.stream = null;
    this.track = null;
    this.running = false;
    this.sim = false;
    this.windowSec = 10;
    this.snrMin = 0;
    // 事件監聽者：estimate＝每秒正式心率、update＝每 0.1 秒的即時資料、status＝狀態變化
    this.listeners = { estimate: [], update: [], status: [] };
    // 給畫面顯示用的狀態（攝影機、模型、是否有臉、幀率、亮度、動作量、SNR、心率…）
    this.status = {
      camera: 'off', model: 'off', face: false, fps: 0, width: 0, height: 0,
      brightness: null, motion: null, snr: null, hr: null, error: null, sim: false,
      faceSize: null, light: null, camLock: null,
    };
    // camInfo＝攝影機的資訊（名稱、解析度、曝光鎖定結果）；timers＝計時器編號，停止時要一一清除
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

  /**
   * 實際使用中的主要演算法（選了 ME-rPPG 但模型載入失敗時，自動退回 POS）
   * 輸出：'pos' 或 'merppg'
   */
  activeAlgo() {
    return this.algorithm === 'merppg' && this.dl.status !== 'error' ? 'merppg' : 'pos';
  }

  // ---------- 事件 ----------
  // 簡單的「訂閱／通知」機制：別的程式（例如 coach.js）用 on() 登記想收的事件，引擎用 emit() 通知。

  /**
   * 訂閱事件。
   * 輸入：evt＝事件名稱（'estimate' / 'update' / 'status'），fn＝收到資料時要執行的函式
   * 輸出：一個「取消訂閱」函式，呼叫它就不會再收到通知
   */
  on(evt, fn) {
    this.listeners[evt].push(fn);
    return () => { this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn); };
  }
  /** 發出事件：把 data 交給所有訂閱 evt 的函式 */
  emit(evt, data) { this.listeners[evt].forEach((fn) => fn(data)); }
  /** 更新部分狀態欄位（patch 只放要改的欄位），並通知所有 'status' 訂閱者 */
  setStatus(patch) { Object.assign(this.status, patch); this.emit('status', this.status); }

  /**
   * 清空所有累積的訊號資料，從頭開始量。
   * 在啟動時、或訊號中斷（例如臉離開畫面太久）時呼叫。
   */
  resetBuffers() {
    // t＝每個樣本的時間戳（秒）；ch＝三個 ROI 的 RGB 平均值序列；bg＝背景區的 RGB 序列
    this.t = [];
    this.ch = ROI_NAMES.map(() => ({ r: [], g: [], b: [] })); // 三個 ROI 各自的 RGB
    this.bg = { r: [], g: [], b: [] };                         // 背景參考區
    // recent＝最近 5 次「通過品質把關」的 POS 心率（每秒一筆），取中位數輸出用；recentDl＝同上，ME-rPPG 版本
    // rawRecent＝最近 5 秒未經品質篩選的原始心率（算「心率穩定度」特徵用）
    // latest／latestDl＝最近一次 POS／ME-rPPG 的分析結果
    this.recent = [];
    this.recentDl = [];
    this.rawRecent = [];
    this.latest = null;
    this.latestDl = null;
    if (this.dl) this.dl.reset(); // 訊號中斷：深度學習模型的「記憶」也一起清掉
    // frameCount＝這一秒內處理了幾幀（算 fps 用）；lastSampleT／lastFrameT＝上一個樣本／上一幀的時間
    // lastNose＝上一幀鼻尖位置（算頭部移動量用）；motionAvg＝平滑後的頭部移動量
    // brightAvg＝平滑後的臉部亮度；faceSize＝臉寬佔畫面寬度的比例
    this.frameCount = 0;
    this.lastSampleT = null;
    this.lastFrameT = null;
    this.lastNose = null;
    this.motionAvg = 0;
    this.brightAvg = null;
    this.faceSize = null;
  }

  /**
   * 指定一個畫布當作預覽畫面（會畫出攝影機影像與 ROI 框）。
   * 輸入：canvas＝<canvas> 元素；傳 null 代表不要預覽
   */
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
  /**
   * 啟動量測。
   * 輸入（一個設定物件，都有預設值）：
   *   sim＝是否用模擬模式、windowSec＝分析視窗秒數、snrMin＝SNR 門檻（dB）、
   *   lockCamera＝是否嘗試鎖定攝影機的自動曝光／白平衡、algorithm＝主要演算法、cameraId＝要用哪一台攝影機
   * 動作：已經在跑而且設定相同就直接返回；否則重新開始，設定每 0.1 秒與每 1 秒的計時器，
   *       再開啟攝影機（或模擬訊號）。
   */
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
    // 每 100 毫秒（0.1 秒）分析一次訊號；每 1000 毫秒（1 秒）正式輸出一次心率
    this.timers.push(setInterval(() => this.process(), 100));
    this.timers.push(setInterval(() => this.tickSecond(), 1000));
    // 深度學習模型在背景載入（約 1–2 秒），不用等它；載入前送來的影格會被略過
    this.dl.load();

    // 模擬模式：不開攝影機，改由 startSim() 產生假的膚色訊號
    if (sim) { this.startSim(); return; }

    this.setStatus({ camera: 'starting', error: null, sim: false, camLock: null, camFallback: false });
    // 想要的攝影機規格：理想 1280×720、每秒 30 幀（ideal＝盡量做到，做不到也不會失敗）
    const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    try {
      // getUserMedia：向瀏覽器要求攝影機權限並開啟；有指定 cameraId 就只用那一台（exact）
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
        // 其他錯誤（例如使用者拒絕權限）：停止引擎並把錯誤往外丟給呼叫者處理
        this.running = false;
        this.clearTimers();
        this.setStatus({ camera: 'error', error: e.name || String(e) });
        throw e;
      }
    }
    // 把攝影機畫面接到 <video> 元素上播放，並記下攝影機的名稱、目前設定與可調整的能力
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

    // 載入 MediaPipe 臉部模型；失敗只標記錯誤，不中斷（畫面仍會顯示，但量不到臉）
    try {
      await this.loadModel();
    } catch (e) {
      console.error(e);
      this.setStatus({ model: 'error', error: 'model' });
    }
    // 開始逐幀處理影像
    this.frameLoop();
    // 等自動曝光穩定 3 秒後，鎖住曝光與白平衡，避免畫面自己忽亮忽暗
    if (lockCamera) this.timers.push(setTimeout(() => this.lockCamera(), 3000));
  }

  /**
   * 停止量測：清除計時器、關閉攝影機（攝影機指示燈會熄滅），並把狀態改成關閉。
   * 累積的資料不會在這裡清掉，下次 start() 時才會 resetBuffers()。
   */
  stop() {
    this.running = false;
    this.clearTimers();
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    this.track = null;
    this.video.srcObject = null;
    this.setStatus({ camera: 'off', face: false, fps: 0 });
  }

  /** 清除所有 setInterval / setTimeout 計時器（兩種都清，因為同一個陣列混放） */
  clearTimers() { this.timers.forEach((id) => { clearInterval(id); clearTimeout(id); }); this.timers = []; }

  /**
   * 鎖定曝光、白平衡、對焦（攝影機支援才做）
   * 鎖定後若畫面亮度變化超過 35%，代表鎖定值不合適，改回自動。
   * 為什麼要鎖：攝影機的「自動曝光／自動白平衡」會偷偷調整亮度與顏色，
   * 這種變化比心跳造成的膚色變化大得多，會蓋過脈搏訊號。
   * 結果記在 camInfo.lock 與 status.camLock（'locked' / 'unsupported' / 'failed' / 'reverted'）。
   */
  async lockCamera() {
    const tr = this.track;
    if (!tr || !tr.getCapabilities || !this.camInfo) return;
    // caps＝攝影機「能做到」的設定；cur＝攝影機「目前」的設定值；adv＝要套用的新設定；done＝有加入的項目名稱
    const caps = tr.getCapabilities();
    const cur = tr.getSettings();
    const adv = {};
    const done = [];
    // 三個項目都一樣：如果支援手動模式，就切成手動並固定在目前的數值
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
    // 記下鎖定前的亮度，套用設定後等 1.5 秒再比較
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

  /**
   * 載入 MediaPipe 臉部特徵點模型（已經載入過就不重複載入）。
   * 先嘗試用 GPU（顯示卡，較快），失敗再改用 CPU。
   * 設定 runningMode: 'VIDEO'（連續影片模式，會利用前一幀加速）、numFaces: 1（只找一張臉）。
   */
  async loadModel() {
    if (this.landmarker) { this.setStatus({ model: 'ready' }); return; }
    this.setStatus({ model: 'loading' });
    const fileset = await FilesetResolver.forVisionTasks(MP_WASM);   // 【AI 教練網站版本】從 CDN 載入，而不是原專案的 vendor/ 資料夾
    // options(delegate)：依照指定的運算裝置（'GPU' 或 'CPU'）產生模型設定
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
  /**
   * 逐幀處理迴圈：每當攝影機有新影格，就呼叫 onFrame()。
   * 優先用 requestVideoFrameCallback（每來一張新影格才觸發，還會附上拍攝時間 meta）；
   * 瀏覽器不支援時，退而用 requestAnimationFrame（跟著螢幕更新率觸發，沒有 meta）。
   * 引擎停止或切到模擬模式時，迴圈自動結束。
   */
  frameLoop() {
    const v = this.video;
    // step：處理一幀，然後預約下一幀（出錯只印出來，不讓迴圈中斷）
    const step = (now, meta) => {
      if (!this.running || this.sim) return;
      try { this.onFrame(now, meta); } catch (e) { console.error(e); }
      schedule();
    };
    const schedule = () => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(step) : requestAnimationFrame((now) => step(now, null)));
    schedule();
  }

  /**
   * 處理一張攝影機影格（rPPG 的資料收集步驟）。
   * 輸入：now＝瀏覽器給的時間（毫秒），meta＝影格資訊（可能含 captureTime 拍攝時間），可為 null
   * 主要工作：
   *   1. 用 MediaPipe 找臉部特徵點 → 算出三個 ROI 與背景區的位置
   *   2. 取各區膚色像素的 RGB 平均，存入 this.ch / this.bg（一幀一個樣本）
   *   3. 順便計算臉部 ROI 的平均亮度、頭部移動量、臉的大小，供品質判斷與提示使用
   *   4. 把臉部裁切交給深度學習引擎（本網站為空殼）、畫預覽
   * 輸出：無（結果累積在緩衝區裡，由 process() 每 0.1 秒拿去分析）
   */
  onFrame(now, meta) {
    const v = this.video;
    // readyState < 2：影片還沒有可用的畫面，先跳過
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
      // MediaPipe 的 VIDEO 模式要求時間戳一定要遞增，所以至少比上次大 1 毫秒
      const ts = Math.max(performance.now(), this.lastDetectTs + 1);
      this.lastDetectTs = ts;
      // 深度學習推論：MediaPipe 神經網路從影像找出 478 個臉部特徵點
      const t0 = performance.now();
      const res = this.landmarker.detectForVideo(v, ts);
      const dt = performance.now() - t0;
      // inferMs：找臉花了幾毫秒（指數平滑：新值只佔 5%，讓數字穩定不亂跳）
      this.inferMs = this.inferMs ? this.inferMs * 0.95 + dt * 0.05 : dt;
      // 取第一張臉的特徵點（沒找到臉就是 undefined，rois 維持 null）
      const lm = res.faceLandmarks && res.faceLandmarks[0];
      if (lm) { rois = this.computeRois(lm, W, H); this.lastLm = lm; }
    }

    if (rois) {
      // 三個臉部 ROI 只取膚色像素；背景區取所有像素；glob＝整個畫面的平均顏色（背景區超出畫面時的替代品）
      const samples = rois.list.map((q) => this.sampleRect(q, true));
      const bg = rois.bg ? this.sampleRect(rois.bg, false) : null;
      const glob = this.globalMean();
      // 至少有一個 ROI 取得到像素，才存入這一幀的樣本
      if (samples.some((x) => x)) {
        this.pushSample(tMs / 1000, samples, bg || glob);
        // 深度學習：同一幀、同一組特徵點 → 臉部外框 → 36×36 → 背景執行緒推論
        this.dlBox = this.dl.cropBox(this.lastLm, W, H);
        if (this.dlBox) this.dl.pushVideo(v, this.dlBox, tMs / 1000);
        // 亮度 = 0.299R + 0.587G + 0.114B（人眼對綠色最敏感的標準亮度公式），取有效 ROI 的平均後再平滑
        const ok = samples.filter((x) => x);
        const lum = ok.reduce((s, x) => s + 0.299 * x.r + 0.587 * x.g + 0.114 * x.b, 0) / ok.length;
        this.brightAvg = this.brightAvg === null ? lum : this.brightAvg * 0.95 + lum * 0.05;
        // 正在做診斷錄製時，把這一幀的原始資料也記下來
        if (this.rec) this.recordFrame(tMs, rois, samples, bg, glob);
      }
      // 頭部移動量：鼻尖和上一幀相差幾個像素（平滑後存在 motionAvg；頭動太大會干擾訊號）
      if (this.lastNose) {
        const d = Math.hypot(rois.nose.x - this.lastNose.x, rois.nose.y - this.lastNose.y);
        this.motionAvg = this.motionAvg * 0.9 + d * 0.1;
      }
      this.lastNose = rois.nose;
      this.faceSize = rois.faceSize;
      if (!this.status.face) this.setStatus({ face: true });
    } else if (this.status.face) {
      // 這一幀找不到臉（而上一刻還有）：清掉位置記錄，狀態改成「沒有臉」
      this.lastNose = null;
      this.dlBox = null;
      this.setStatus({ face: false });
    }
    this.drawPreview(rois);
  }

  /**
   * 由特徵點算出三個臉部 ROI 與一個背景參考區（座標為攝影機原解析度的像素）
   * 輸入：lm＝MediaPipe 的特徵點（x、y 是 0～1 的比例），W、H＝畫面寬高（像素）
   * 輸出：{ list: 三個 ROI 矩形, bg: 背景矩形或 null, nose: 鼻尖座標, faceW: 臉寬像素, faceSize: 臉寬÷畫面寬 }
   *       臉寬小於 30 像素（太遠或偵測錯誤）時回傳 null
   * ROI 大小都用臉寬的比例決定，所以人前後移動時框會跟著縮放。
   */
  computeRois(lm, W, H) {
    // P(i)：把第 i 個特徵點從 0～1 的比例換成像素座標
    const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
    const a = P(LM.faceL), b = P(LM.faceR);
    const faceW = Math.hypot(b.x - a.x, b.y - a.y);
    if (faceW < 30) return null;
    // rect(中心點, 寬, 高)：產生以 c 為中心的矩形（x, y 是左上角）
    const rect = (c, w, h) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
    const fh = P(LM.forehead);
    // R1 額頭：寬 0.42、高 0.16 倍臉寬；R2／R3 左右臉頰：0.18 倍臉寬的正方形
    const list = [
      { name: 'R1', ...rect(fh, 0.42 * faceW, 0.16 * faceW) },
      { name: 'R2', ...rect(P(LM.cheekL), 0.18 * faceW, 0.18 * faceW) },
      { name: 'R3', ...rect(P(LM.cheekR), 0.18 * faceW, 0.18 * faceW) },
    ];
    // 背景參考區：臉的旁邊、與額頭同高（不是皮膚，所以不會有脈搏，只有燈光與曝光的變化）
    // 邊長 s＝0.3 倍臉寬；先放在臉的左邊（留 0.35 倍臉寬的間隔），超出畫面就改放右邊，
    // 兩邊都放不下則不使用背景區（bg = null）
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
   * 輸入：q＝矩形 {x, y, w, h}（像素），skin＝是否只取膚色
   * 輸出：{ r, g, b, n }＝平均顏色與用到的像素數；有效像素少於 10 個（或矩形太小）時回傳 null
   * YCrCb：另一種表示顏色的方式，Y＝亮度、Cr＝偏紅程度、Cb＝偏藍程度；人的膚色在 Cr/Cb 上落在固定範圍內，
   *        所以用 Cr/Cb 判斷「是不是皮膚」比直接看 RGB 更不受明暗影響。
   */
  sampleRect(q, skin) {
    const v = this.video;
    // 把矩形限制在畫面範圍內（超出畫面的部分切掉）
    const x = Math.max(0, Math.round(q.x)), y = Math.max(0, Math.round(q.y));
    const w = Math.min(v.videoWidth - x, Math.round(q.w)), h = Math.min(v.videoHeight - y, Math.round(q.h));
    if (w < 2 || h < 2) return null;
    // 把那一塊畫面畫到工作畫布上（太大時縮到最多 512 像素，以免太慢），再讀出每個像素的 RGBA
    const dw = Math.min(w, MAX_ROI_PX), dh = Math.min(h, MAX_ROI_PX);
    this.sctx.drawImage(v, x, y, w, h, 0, 0, dw, dh);
    const d = this.sctx.getImageData(0, 0, dw, dh).data;
    // s 開頭＝膚色像素的累加（skin）；a 開頭＝所有有效像素的累加（all）
    let sr = 0, sg = 0, sb = 0, sn = 0, ar = 0, ag = 0, ab = 0, an = 0;
    // 像素資料是 [R, G, B, A, R, G, B, A, ...]，所以每次跳 4 格
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2];
      if (R >= 250 || G >= 250 || B >= 250) continue;              // 過曝
      if (0.299 * R + 0.587 * G + 0.114 * B < 25) continue;        // 太暗
      ar += R; ag += G; ab += B; an++;
      if (!skin) continue;
      // RGB 轉成 Cr、Cb，落在膚色範圍（Cr 133～173、Cb 77～127）才算皮膚
      const cr = 128 + 0.5 * R - 0.4187 * G - 0.0813 * B;
      const cb = 128 - 0.1687 * R - 0.3313 * G + 0.5 * B;
      if (cr >= 133 && cr <= 173 && cb >= 77 && cb <= 127) { sr += R; sg += G; sb += B; sn++; }
    }
    if (an < 10) return null;
    // 膚色像素至少佔 20% 才用膚色平均；不然（例如膚色判斷在特殊燈光下失準）就退回所有有效像素的平均
    if (skin && sn >= 0.2 * an) return { r: sr / sn, g: sg / sn, b: sb / sn, n: sn };
    return { r: ar / an, g: ag / an, b: ab / an, n: an };
  }

  /**
   * 整個畫面的平均顏色：把畫面縮成 32×18 的小圖再平均（又快又夠用）。
   * 輸出：{ r, g, b }。背景參考區放不進畫面時，用它代替背景訊號。
   */
  globalMean() {
    this.tctx.drawImage(this.video, 0, 0, 32, 18);
    const d = this.tctx.getImageData(0, 0, 32, 18).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    return { r: r / n, g: g / n, b: b / n };
  }

  /**
   * 把一幀的量測值存進緩衝區。
   * 輸入：t＝時間（秒），samples：三個 ROI 的 {r,g,b}（某區取不到時沿用上一幀）；bg：背景 {r,g,b}
   * 緩衝區只保留最近「分析視窗 + 1 秒」的資料，更舊的從前面丟掉。
   */
  pushSample(t, samples, bg) {
    // 臉部中斷超過 0.5 秒 → 清空緩衝，避免把不連續的訊號接在一起
    if (this.lastSampleT !== null && t - this.lastSampleT > 0.5) {
      const keep = this.faceSize;
      this.resetBuffers();
      this.faceSize = keep;
    }
    this.lastSampleT = t;
    this.t.push(t);
    // 某個 ROI 這一幀取不到時：優先沿用它自己上一幀的值；連上一幀都沒有，就借用另一個有值的 ROI（fallback）
    const fallback = samples.find((x) => x);
    samples.forEach((sm, i) => {
      const c = this.ch[i];
      const v = sm || (c.r.length ? { r: c.r[c.r.length - 1], g: c.g[c.g.length - 1], b: c.b[c.b.length - 1] } : fallback);
      c.r.push(v.r); c.g.push(v.g); c.b.push(v.b);
    });
    this.bg.r.push(bg.r); this.bg.g.push(bg.g); this.bg.b.push(bg.b);
    // 丟掉比「現在 − (視窗秒數 + 1)」還舊的資料（所有序列一起丟，保持長度一致）
    const keepFrom = t - (this.windowSec + 1);
    while (this.t.length && this.t[0] < keepFrom) {
      this.t.shift();
      for (const c of [...this.ch, this.bg]) { c.r.shift(); c.g.shift(); c.b.shift(); }
    }
  }

  // ---------- 每 0.1 秒：分析（兩種演算法都算） ----------
  /**
   * 每 0.1 秒執行一次：分別用 POS 與 ME-rPPG 分析目前累積的訊號，
   * 再發出 'update' 事件，給畫面畫「脈搏波、頻譜、即時心率、SNR」。
   * 資料還不夠時（不到 6 秒），只送出 ready: false 與進度 progress（0～1）。
   * update 事件的重要欄位：
   *   wave＝最近 6 秒的脈搏波（已縮放到 -1～1）、spectrum＝頻譜（功率已縮放到 0～1，f0＝心跳頻率、bgF0＝燈光頻閃頻率）、
   *   hrInst＝即時心率、snr＝訊噪比、reliable＝SNR 是否達到門檻、rois＝各區品質、light＝燈光干擾資訊
   */
  process() {
    const pos = this.processPos();
    const dl = this.dl.analyze(this.windowSec, MIN_SEC, FS);
    this.latestDl = dl.ready ? { hr: dl.hr, f0: dl.f0, snr: dl.snr } : null;
    const algo = this.activeAlgo();
    // brief(x)：把一個演算法的完整結果精簡成摘要（好了就給心率與 SNR，還沒好就給進度）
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
    // 取脈搏波最後 6 秒（最多 180 點），並除以最大絕對值讓波形高度固定，方便畫圖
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

  /**
   * POS：三區 ROI ＋ 背景迴歸消除 ＋ 加權合併（第二版的方法，內容不變）
   * 輸出：資料不足時 { ready: false, progress }；
   *       足夠時 { ready: true, hr, f0, snr, pulse（脈搏波）, freqs/power（頻譜）, light（燈光干擾）, ... }
   */
  processPos() {
    const n = this.t.length;
    // span＝目前緩衝區涵蓋幾秒；fresh＝最近 1 秒內有新樣本（沒有就代表臉不見了或畫面卡住）
    const span = n > 1 ? this.t[n - 1] - this.t[0] : 0;
    const fresh = this.lastSampleT !== null && performance.now() / 1000 - this.lastSampleT < 1;
    if (!fresh || span < MIN_SEC) return { ready: false, progress: Math.min(1, span / MIN_SEC) };
    // win＝實際分析的秒數（最多 windowSec）；N＝重新取樣後的點數（秒數 × 30）；tStart＝分析起點時間
    const win = Math.min(span, this.windowSec);
    const N = Math.floor(win * FS);
    const tStart = this.t[n - 1] - N / FS;
    // 1) 背景參考區：背景不是皮膚，直接看亮度（綠色通道）有沒有週期性波動
    //    （不能用 POS：POS 會把單一來源的燈光波動自己抵消掉，就偵測不到了）
    //    步驟：綠色通道重新取樣成每秒 30 點 → greenOnly（除以平均值變成「相對變化」再帶通濾波）
    //          → 算 0.7～3 Hz 的功率譜 → 找最高峰與它的 SNR
    const bgG = dsp.resample(this.t, this.bg.g, tStart, FS, N);
    const bgSig = dsp.greenOnly(bgG, FS);
    const bgSp = dsp.bandSpectrum(bgSig, FS);
    const bg = dsp.peakSnr(bgSp.freqs, bgSp.power);
    // 背景的波動峰值 SNR ≥ 3 dB（明顯有規律的閃爍）才判定為「有燈光干擾」，記下頻閃頻率 f0
    const light = bg.snr >= 3 ? { f0: bg.f0, snr: bg.snr } : null;

    // 2) 三個 ROI 各自分析；偵測到燈光干擾時，先扣掉與背景同步的成分再做 POS
    // pulseOf(c)：輸入一個 ROI 的 RGB 序列，輸出它的脈搏波
    //   重新取樣（變成等間隔 30 Hz）→（有燈光干擾時）扣掉背景成分 → POS 組合出脈搏 →
    //   帶通濾波（只留 0.7～3 Hz，也就是每分鐘 42～180 下的心跳範圍）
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
    // 每個 ROI：脈搏波 → 功率譜（FFT 算出每個頻率的能量）→ 找峰值得到這區的心率與 SNR
    const rois = this.ch.map((c) => {
      const pulse = pulseOf(c);
      const sp = dsp.bandSpectrum(pulse, FS);
      return { pulse, ...sp, ...dsp.peakSnr(sp.freqs, sp.power) };
    });

    // 3) 依各區 SNR 加權合併
    //    （spectral fusion：三區的功率譜疊在一起，訊號乾淨的區域權重較大，再從合併後的頻譜找心率）
    const freqs = rois[0].freqs;
    const fused = dsp.fuse(rois);
    const pk = dsp.peakSnr(freqs, fused);

    // 記下這次的結果，每秒的 tickSecond() 會拿它來輸出（rois 保留各區自己的心率與 SNR）
    this.latest = {
      hr: pk.hr, f0: pk.f0, snr: pk.snr, light, bgSnr: bg.snr,
      rois: rois.map((r) => ({ hr: r.hr, snr: r.snr })),
    };

    // 畫面上的脈搏波：用 SNR 最好的 ROI
    const best = rois.reduce((a, b) => (b.snr > a.snr ? b : a));
    return { ready: true, pulse: best.pulse, freqs, power: fused, hr: pk.hr, f0: pk.f0, snr: pk.snr, light };
  }

  // ---------- 每 1 秒：輸出給實驗記錄 ----------
  /**
   * 每秒執行一次：決定這一秒「正式」的心率，發出 'estimate' 事件（閉環音樂與記錄都用這個）。
   * 做法：最新一次分析結果要通過品質把關（機器學習模型或 SNR 門檻），
   *       通過的值放進最近 5 次的清單，輸出它們的中位數（中位數不怕偶爾一次離譜的值）；
   *       沒通過就輸出 null（畫面顯示「訊號不足」），並清空清單。
   * estimate 事件主要欄位：hr＝心率（或 null）、hrRaw＝未篩選的原始值、snr、pos／dl＝兩種演算法各自結果、
   *   valid＝是否有心率、features／reliability＝機器學習特徵與可信度、gate＝用哪種方式把關（'ml' 或 'snr'）
   */
  tickSecond() {
    // frameCount 是這一秒處理了幾幀，正好就是 fps（每秒幀數）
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
      // 通過：加入最近 5 次清單（超過 5 個就丟掉最舊的），輸出中位數
      if (ok) {
        this.recent.push(L.hr);
        if (this.recent.length > 5) this.recent.shift();
        pos.hr = dsp.median(this.recent);
        pos.passed = true;
      } else {
        this.recent = []; // 訊號不足：不輸出心率，也不把舊值帶過去
      }
    } else {
      // 沒有新鮮資料（臉不見等）：穩定度的歷史也清掉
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
    // 更新狀態列，並發出這一秒的正式結果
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
   * 輸入：L＝processPos() 存下的最新結果（this.latest）
   * 輸出：含 8 個數字欄位的物件（std＝標準差，表示數字「分散／跳動」的程度）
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
  // 「診斷錄製」：把每一幀的原始數值記下來，停止時打包成一份資料，方便事後離線分析與除錯。

  /** 開始診斷錄製：建立空的記錄表，並記下開始時間與深度學習引擎目前的統計數字 */
  startRecording() {
    this.rec = { t0: performance.now(), frames: [], dl: [], truth: [], dlStats0: { ...this.dl.stats } };
  }

  /**
   * 深度學習每幀的輸出（背景執行緒算完才回來，所以另外存一張表）
   * 輸入：t＝影格時間（秒）、v＝BVP 脈搏值、ms＝推論花費毫秒；只有在錄製中才記錄
   */
  recordBvp(t, v, ms) {
    if (!this.rec) return;
    this.rec.dl.push([Math.round(t * 1000 - this.rec.t0), Math.round(v * 1e5) / 1e5, Math.round(ms * 100) / 100]);
  }

  /**
   * 記錄一幀的原始資料成一列（欄位順序對應 stopRecording() 裡的 columns）：
   * 時間、臉大小、三個 ROI 的 R/G/B/像素數、背景 R/G/B、整個畫面 R/G/B、頭部移動量
   */
  recordFrame(tMs, rois, samples, bg, glob) {
    // r2(x)：四捨五入到小數點後 2 位，讓檔案小一點
    const r2 = (x) => Math.round(x * 100) / 100;
    const row = [Math.round(tMs - this.rec.t0), r2(rois.faceSize * 1000) / 1000];
    for (const s of samples) row.push(s ? r2(s.r) : null, s ? r2(s.g) : null, s ? r2(s.b) : null, s ? s.n : 0);
    row.push(bg ? r2(bg.r) : null, bg ? r2(bg.g) : null, bg ? r2(bg.b) : null);
    row.push(r2(glob.r), r2(glob.g), r2(glob.b), r2(this.motionAvg));
    this.rec.frames.push(row);
  }

  /**
   * 停止診斷錄製，回傳整份錄製資料（沒有在錄製時回傳 null）。
   * 內容包含：欄位名稱 columns、每幀資料 frames、深度學習輸出 dl、模擬的真實心率、
   * 使用的演算法、影像大小、攝影機資訊等。
   */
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
  /**
   * 在預覽畫布上畫出攝影機畫面（左右鏡像），再疊上 ROI 框。
   * 輸入：rois＝computeRois() 的結果（沒有臉時為 null，就只畫畫面）
   * 顏色：藍色框＝三個臉部 ROI、橘色虛線框＝背景參考區、綠色虛線＝ME-rPPG 裁切範圍
   * 預覽畫布不存在或已經不在網頁上時，直接跳過。
   */
  drawPreview(rois) {
    const c = this.preview;
    if (!c || !c.isConnected) return;
    this.sizePreview();
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    // sx、sy：攝影機原解析度座標 → 預覽畫布座標 的縮放比例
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
    // box(矩形, 邊框色, 填充色, 虛線樣式)：畫一個半透明框並在上方寫出名稱（R1、R2、R3、BG）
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
  // 不需要攝影機：用計時器每 1/30 秒產生一筆假樣本，直接走和真實攝影機一樣的 pushSample() 流程。
  startSim() {
    this.setStatus({ camera: 'sim', model: 'sim', sim: true, face: true, width: 1280, height: 720, error: null, camLock: null });
    this.camInfo = { label: 'simulation', lock: 'sim' };
    // simHr＝目前的模擬心率；target＝它慢慢靠近的目標心率；phase＝脈搏波的相位；nextChange＝下次換目標的時間
    let simHr = 80, target = 80, phase = 0, nextChange = 0;
    let tPrev = performance.now() / 1000;
    this.faceSize = 0.33;
    this.timers.push(setInterval(() => {
      const t = performance.now() / 1000;
      const dt = t - tPrev; tPrev = t;
      // 每 15～30 秒隨機換一個 70～96 BPM 的目標心率，模擬心率自然起伏
      if (t > nextChange) { target = 70 + Math.random() * 26; nextChange = t + 15 + Math.random() * 15; }
      simHr += (target - simHr) * 0.01 + randn() * 0.05;
      this.simTruth = simHr;
      if (this.rec) this.rec.truth.push([Math.round(t * 1000 - this.rec.t0), Math.round(simHr * 10) / 10]);
      // 依心率推進相位，產生脈搏波形 p（基本波 + 一點二倍頻，讓形狀更像真的脈搏）
      phase += 2 * Math.PI * (simHr / 60) * dt;
      const p = Math.sin(phase) + 0.35 * Math.sin(2 * phase - 0.8);
      // illum＝環境照明：很慢的明暗漂移（0.07 Hz）加上一點雜訊
      const illum = 1 + 0.01 * Math.sin(2 * Math.PI * 0.07 * t) + 0.002 * randn();
      const fl = this.simFlicker * 0.004 * Math.sin(2 * Math.PI * 1.7 * t); // 燈光頻閃的折疊假訊號（102 BPM）
      // face()：產生一個 ROI 的假膚色；脈搏在綠色通道最明顯（0.0025），和真實皮膚的特性一樣
      const face = () => ({
        r: 170 * illum * (1 + 0.0010 * p + 1.2 * fl) + randn() * 0.25,
        g: 120 * illum * (1 + 0.0025 * p + 1.0 * fl) + randn() * 0.25,
        b: 100 * illum * (1 + 0.0016 * p + 0.7 * fl) + randn() * 0.25,
      });
      // 三個 ROI 共用同一個脈搏、各自有獨立雜訊；背景沒有脈搏，只有照明與頻閃
      const samples = [face(), face(), face()];
      const bg = { r: 90 * illum * (1 + 1.2 * fl) + randn() * 0.2, g: 95 * illum * (1 + 1.0 * fl) + randn() * 0.2, b: 100 * illum * (1 + 0.7 * fl) + randn() * 0.2 };
      this.frameCount++;
      this.pushSample(t, samples, bg);
      // 深度學習需要「影像」：合成一張 36×36 的假臉（膚色隨脈搏變化，背景只有燈光變化）
      if (this.dl.status === 'ready') this.dl.pushRgba(this.simFace(p, illum, fl), t);
      // 假的亮度與頭部移動量，讓狀態列和機器學習特徵也有數字可看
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
   * 輸入：p＝脈搏值、illum＝照明強度、fl＝頻閃量；輸出：長度 36×36×4 的 Float32Array
   */
  simFace(p, illum, fl) {
    const S = 36;
    // 第一次呼叫時才建立影像緩衝與「遮罩」（哪些像素是背景／皮膚／五官），之後重複使用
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
    // 三種區域這一幀的 RGB 顏色：皮膚（有脈搏＋頻閃）、五官（只有頻閃）、背景（只有頻閃）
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

  /**
   * 模擬模式的預覽畫面：畫一個深色背景＋一張橢圓形的「假臉」，
   * 臉的顏色會隨脈搏值 p 微微變亮變暗（肉眼看得出在「跳」），再畫上固定位置的 ROI 框與背景框，
   * 左上角寫「模擬訊號」提醒使用者這不是真的攝影機。
   * 輸入：p＝目前的脈搏值（約 -1.35～1.35）
   */
  drawSimPreview(p) {
    const c = this.preview;
    if (!c || !c.isConnected) return;
    if (c.width !== 640 || c.height !== 360) { c.width = 640; c.height = 360; }
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    ctx.fillStyle = '#23282F';
    ctx.fillRect(0, 0, W, H);
    // 臉的灰階亮度隨脈搏變化，再偏紅一點做出膚色
    const shade = 70 + p * 6;
    ctx.fillStyle = `rgb(${shade + 20},${shade},${shade - 5})`;
    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2 + 10, 105, 140, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#56B4E9';
    ctx.lineWidth = 2;
    // 藍框：額頭與左右臉頰三個 ROI（固定位置，只是示意）
    ctx.strokeRect(W / 2 - 60, 80, 120, 40);
    ctx.strokeRect(W / 2 - 85, 190, 44, 44);
    ctx.strokeRect(W / 2 + 41, 190, 44, 44);
    // 橘色虛線框：背景參考區
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#E69F00';
    ctx.strokeRect(W / 2 - 200, 80, 60, 60);
    ctx.setLineDash([]);
    ctx.fillStyle = '#FFD7B0';
    ctx.font = 'bold 18px "Microsoft JhengHei", sans-serif';
    ctx.fillText('模擬訊號 SIMULATION', 14, 28);
  }
}
