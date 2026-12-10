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
//   取樣頻率（Hz）：每秒取幾個點。30 Hz 就是一秒 30 個點，跟一般攝影機每秒 30 幀差不多。
//   視窗（window）：每次分析只看「最近 N 秒」的資料，像拿一個會往前滑動的框去框住資料。
//   中位數：把一串數字排好後取正中間那個，比平均值更不怕少數「離譜的值」。
//   BPM：beats per minute，每分鐘心跳次數。頻率 1 Hz（每秒 1 下）× 60 = 60 BPM。
//
// 【給初學者的閱讀順序建議】
//   1. 先看 RppgEngine 的 constructor 了解有哪些欄位。
//   2. 再看 start()：攝影機怎麼打開。
//   3. 然後看 onFrame()：每一幀怎麼把臉的膚色變成數字。
//   4. 接著看 process()：怎麼把數字變成心率。
//   5. 最後看 tickSecond()：怎麼決定「這個心率可不可以顯示給使用者看」。
//
// 【用一句話向老師解釋】
//   「我們用攝影機拍臉，每一幀量額頭和臉頰的平均顏色，累積 6～10 秒後，
//     用 POS 公式組合出脈搏波，再用 FFT 找出它每分鐘跳幾下；
//     訊噪比太低時寧可顯示『訊號不足』，也不顯示錯的數字。」
//
// 【為什麼看「綠色」】血液中的血紅素很會吸收綠光。心臟打出血液時，皮膚下血比較多，
//   反射回來的綠光就少一點點；POS 公式會同時利用 R、G、B 三色，但綠色貢獻最大。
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
// 下面這幾個數字是整支程式的「調整旋鈕」，改這裡就能改變整體行為：
//   FS：一秒取幾個點；MIN_SEC：資料至少要幾秒才開始算（太短的話 FFT 分不清頻率）；
//   WAVE_SEC：畫面上脈搏曲線要顯示幾秒；MAX_ROI_PX：取像素時畫布最大 512×512，避免太大太慢。
const FS = 30;          // 重新取樣頻率（Hz）
// 為什麼是 30 Hz：一般網路攝影機每秒拍 30 張；而心跳最快約 3 Hz（180 BPM），
// 依「取樣定理」，取樣頻率至少要是最高頻率的 2 倍（6 Hz）才不會失真，30 Hz 綽綽有餘
const MIN_SEC = 6;      // 至少累積 6 秒才開始估計心率
// MIN_SEC 的 6 秒內約有 6～10 次心跳，對 FFT 來說是「勉強可以分辨」的最短長度；
// WAVE_SEC 只影響畫面上顯示幾秒的波形，不影響心率計算
const WAVE_SEC = 6;     // 畫面上的脈搏波顯示最近 6 秒
const MAX_ROI_PX = 512; // ROI 取像素的最大邊長

// MediaPipe 臉部特徵點編號（478 點模型）
// 這些編號是 MediaPipe 官方「臉部網格」圖上固定的點號，例如 1 號永遠是鼻尖，不管是誰的臉都一樣
// forehead＝額頭中央、cheekL／cheekR＝左右臉頰、faceL／faceR＝左右臉的最外側（用來量臉寬）、nose＝鼻尖（用來偵測頭動）
const LM = { forehead: 151, cheekL: 50, cheekR: 280, faceL: 234, faceR: 454, nose: 1 };
// 三個 ROI 的代號：R1＝額頭、R2＝左頰、R3＝右頰（順序和 roiBoxes() 回傳的順序一致）
// 為什麼用三個區域而不是一個：任何一區都可能被頭髮、陰影或反光干擾，
// 三區各自算、再依品質加權合併，結果比只靠一區穩定得多
export const ROI_NAMES = ['R1', 'R2', 'R3'];

/**
 * 產生一個「標準常態分布」的亂數（平均 0、標準差 1）。
 * 用 Box–Muller 公式把兩個 0～1 的均勻亂數轉成常態亂數，只在模擬模式產生假訊號雜訊時使用。
 * 輸出：一個數字（大多落在 -3～3 之間）
 */
function randn() {
  // 常態分布亂數（Box–Muller），模擬模式用
  // u、v 是兩個 0～1 之間的均勻亂數
  let u = 0, v = 0;
  // Math.random() 可能剛好回傳 0，而 log(0) 是負無限大會壞掉，所以抽到 0 就重抽
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  // Box–Muller 公式：√(-2·ln u) × cos(2π v)，數學上保證結果是標準常態分布
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * 依臉寬佔畫面寬度的比例判斷距離
 * 輸入：faceSize＝臉寬 ÷ 畫面寬（0～1），量不到時為 null
 * 輸出：'far'（太遠，臉不到畫面 22%）、'near'（太近，超過 60%）、'ok'（剛好），或 null
 */
// 呼叫者：畫面上顯示「請靠近一點／請退後一點」的提示時使用（export 代表別的檔案可以 import 它）
export function distanceHint(faceSize) {
  // 還沒偵測到臉（沒有臉寬資料）就不給提示
  if (faceSize === null || faceSize === undefined) return null;
  // 0.22 與 0.6 是實測調出來的經驗值：臉太小像素太少訊號弱，臉太大則 ROI 容易跑出畫面
  if (faceSize < 0.22) return 'far';
  if (faceSize > 0.6) return 'near';
  return 'ok';
}

/**
 * 列出所有可用的攝影機（label 只有在「已經要求過一次攝影機權限」之後才會有名稱，
 * 否則瀏覽器會把名字藏起來，只給一串看不懂的 id）
 * 輸出：Promise，內容是攝影機裝置的陣列（瀏覽器不支援時回傳空陣列）
 */
// 呼叫者：設定頁的「選擇攝影機」下拉選單。
// async 函式：裡面可以用 await 等待需要時間的工作，呼叫它會得到一個 Promise（未來才會有的結果）。
export async function listCameras() {
  // ?. 是「可選串連」：navigator.mediaDevices 不存在時不會報錯，而是得到 undefined
  // 舊瀏覽器或非 https 網頁可能沒有這個功能，此時直接回傳空陣列
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  // await：等瀏覽器列出所有裝置（麥克風、喇叭、攝影機都在裡面）
  const devices = await navigator.mediaDevices.enumerateDevices();
  // filter：只留下 kind 是 'videoinput'（影像輸入＝攝影機）的裝置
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
// class（類別）就像一張「設計圖」：new RppgEngine(...) 會依設計圖做出一個引擎物件，
// 物件裡的資料用 this.xxx 存取，函式（方法）用 this.xxx() 呼叫。
export class RppgEngine {
  /**
   * 建構子：準備工作用的畫布與所有狀態欄位（此時還沒開攝影機）。
   * 輸入：videoEl＝用來播放攝影機畫面的 <video> 元素
   */
  constructor(videoEl) {
    // 呼叫者：coach.js 用 new RppgEngine(video) 建立一個引擎。
    this.video = videoEl;
    // 【canvas 取像素的原理】瀏覽器不能直接讀 <video> 每個像素的顏色，
    // 必須先把畫面「畫」到一塊看不見的 canvas 上，再用 getImageData() 讀出像素陣列。
    // scratch 這塊畫布不會顯示在網頁上，只是當作「草稿紙」。
    this.scratch = document.createElement('canvas');           // 取 ROI 像素用
    this.scratch.width = MAX_ROI_PX; this.scratch.height = MAX_ROI_PX;
    // willReadFrequently: true 告訴瀏覽器「我會很常讀像素」，讓它把畫布放在 CPU 記憶體，讀取比較快
    this.sctx = this.scratch.getContext('2d', { willReadFrequently: true });
    // tiny 是一塊非常小（32×18）的畫布：把整個畫面縮小畫上去，
    // 瀏覽器縮圖時會自動把顏色平均，所以讀這 576 個像素就能快速知道整體亮度
    this.tiny = document.createElement('canvas');               // 整個畫面的平均亮度
    // 32×18 剛好是 16:9 的比例，和 1280×720 的攝影機畫面一致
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
    // 預設值：分析最近 10 秒、SNR 門檻 0 dB（start() 時可以被覆蓋）
    this.windowSec = 10;
    this.snrMin = 0;
    // 事件監聽者：estimate＝每秒正式心率、update＝每 0.1 秒的即時資料、status＝狀態變化
    // 每種事件對應一個陣列，陣列裡放的是「收到通知時要執行的函式」
    this.listeners = { estimate: [], update: [], status: [] };
    // 給畫面顯示用的狀態（攝影機、模型、是否有臉、幀率、亮度、動作量、SNR、心率…）
    // null 代表「還沒有量到」，和 0（量到了、值是零）意思不同，畫面會顯示成「--」之類的空白
    this.status = {
      camera: 'off', model: 'off', face: false, fps: 0, width: 0, height: 0,
      brightness: null, motion: null, snr: null, hr: null, error: null, sim: false,
      faceSize: null, light: null, camLock: null,
    };
    // camInfo＝攝影機的資訊（名稱、解析度、曝光鎖定結果）；timers＝計時器編號，停止時要一一清除
    // rec 平常是 null（沒在錄製）；startRecording() 時才會變成一個記錄用的物件
    this.camInfo = null;
    this.rec = null;      // 診斷錄製中的原始資料
    this.timers = [];
    // 第二種演算法：ME-rPPG 深度學習（模型在背景執行緒，兩種方法同時計算）
    this.algorithm = 'pos';   // 主要演算法：'pos' 或 'merppg'（設定頁選擇）
    this.dl = new MeRppg();
    // 深度學習模型每算出一個脈搏值，就會呼叫 onBvp；這裡用箭頭函式把它轉交給 this.recordBvp()
    // （箭頭函式 (參數) => 動作 會記住外面的 this，所以裡面的 this 仍然是這個引擎）
    this.dl.onBvp = (t, v, ms) => this.recordBvp(t, v, ms);
    this.dlBox = null;        // 深度學習的臉部裁切外框（畫在預覽上）
    this.latestDl = null;
    this.simFlicker = 1;      // 模擬模式的燈光頻閃強度（測試用，0 = 關閉）
    this.simTruth = null;     // 模擬模式的「真實」心率（測試用）
    // 最後把所有訊號陣列清成空的，準備開始累積資料
    this.resetBuffers();
  }

  /**
   * 實際使用中的主要演算法（選了 ME-rPPG 但模型載入失敗時，自動退回 POS）
   * 輸出：'pos' 或 'merppg'
   */
  // 呼叫者：tickSecond() 決定要顯示哪一種心率時、以及畫面顯示目前演算法時。
  activeAlgo() {
    // 三元運算子「條件 ? A : B」：條件成立就得到 A，否則得到 B。
    // 這裡的條件是「使用者選了 merppg 而且模型沒有載入失敗」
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
    // 把函式放進這個事件的名單中
    this.listeners[evt].push(fn);
    // 回傳一個小函式：執行時用 filter 把 fn 從名單中剔除（留下所有「不是 fn」的函式）
    return () => { this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn); };
  }
  /** 發出事件：把 data 交給所有訂閱 evt 的函式 */
  // forEach：對陣列裡每一個函式都執行一次 fn(data)。引擎內部在有新結果時呼叫。
  emit(evt, data) { this.listeners[evt].forEach((fn) => fn(data)); }
  /** 更新部分狀態欄位（patch 只放要改的欄位），並通知所有 'status' 訂閱者 */
  // Object.assign(目標, 來源)：把 patch 裡的每個欄位複製到 this.status，沒提到的欄位保持原樣。
  // 例如 setStatus({ face: true }) 只會改 face，其他如 fps、snr 都不變。
  setStatus(patch) { Object.assign(this.status, patch); this.emit('status', this.status); }

  /**
   * 清空所有累積的訊號資料，從頭開始量。
   * 在啟動時、或訊號中斷（例如臉離開畫面太久）時呼叫。
   */
  resetBuffers() {
    // t＝每個樣本的時間戳（秒）；ch＝三個 ROI 的 RGB 平均值序列；bg＝背景區的 RGB 序列
    // 呼叫者：constructor、start()，以及 onFrame() 偵測到訊號中斷時。
    this.t = [];
    // map：ROI_NAMES 有 3 個名字，就產生 3 個 { r: [], g: [], b: [] } 物件，
    // 每個 ROI 都有自己的紅、綠、藍三條數列（注意物件外面要加小括號，否則 { } 會被當成函式本體）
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
  // 呼叫者：coach.js 或設定頁，在想要看到攝影機預覽時呼叫。
  attachPreview(canvas) {
    this.preview = canvas;
    // 有畫布才去調整大小（傳 null 時就什麼都不做）
    if (canvas) this.sizePreview();
  }

  /** 預覽畫布的長寬比跟著攝影機（16:9 或 4:3） */
  // 輸入：無（讀 this.preview 與 this.video）；改變：預覽畫布的 width / height。
  // 呼叫者：attachPreview()，以及攝影機開好之後。
  sizePreview() {
    const c = this.preview;
    // 沒有預覽畫布就不用做
    if (!c) return;
    // 「a || b」：a 是 0 或不存在時就用 b。攝影機還沒準備好時寬高是 0，就先假設 640×480
    const w = this.video.videoWidth || 640, h = this.video.videoHeight || 480;
    // 預覽寬度固定 640，高度依攝影機比例換算（例如 1280×720 → 640×360）
    const H = Math.round((640 * h) / w);
    // 只有尺寸真的不同才重設：重設 canvas 大小會清空畫面，沒必要就不要做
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
  // 呼叫者：coach.js（使用者按下開始練習時）。
  // 參數寫法 { sim = false, ... } = {} 叫「解構＋預設值」：呼叫時傳一個物件，沒給的欄位就用等號後的預設值；
  // 最後的 = {} 表示連物件都沒傳也沒關係。
  // 回傳：Promise（因為是 async），等攝影機真的開好才算完成。
  async start({ sim = false, windowSec = 10, snrMin = 0, lockCamera = true, algorithm = 'pos', cameraId = '' } = {}) {
    // 這三個設定就算引擎已經在跑也可以即時更新，所以先存起來
    this.windowSec = windowSec;
    this.snrMin = snrMin;
    this.algorithm = algorithm;
    // 已經在跑、而且模式與攝影機都沒換 → 不必重開攝影機，直接結束
    if (this.running && this.sim === sim && this.cameraId === cameraId) return;
    // 正在跑但換了模式或攝影機 → 先完整關掉舊的，再重新開始
    if (this.running) this.stop();
    // 記下新的模式與攝影機，標記為「運作中」，並清空舊資料
    this.sim = sim;
    this.cameraId = cameraId;
    this.running = true;
    this.resetBuffers();
    // 每 100 毫秒（0.1 秒）分析一次訊號；每 1000 毫秒（1 秒）正式輸出一次心率
    // setInterval(函式, 毫秒) 會每隔固定時間執行一次函式，並回傳一個編號；
    // 把編號存進 this.timers，stop() 時才能用 clearInterval 把它們停掉
    this.timers.push(setInterval(() => this.process(), 100));
    // 為什麼分兩種節奏：0.1 秒更新讓畫面上的波形看起來很流暢；
    // 但正式心率每秒一次就夠了，太頻繁反而會讓數字跳來跳去、音樂閉環也會過度反應
    this.timers.push(setInterval(() => this.tickSecond(), 1000));
    // 深度學習模型在背景載入（約 1–2 秒），不用等它；載入前送來的影格會被略過
    // 注意這裡沒有 await：故意不等它載入完成，讓攝影機可以同時開始啟動
    this.dl.load();

    // 模擬模式：不開攝影機，改由 startSim() 產生假的膚色訊號
    if (sim) { this.startSim(); return; }

    // 先告訴畫面「攝影機啟動中」，並清掉上一次留下的錯誤與鎖定結果
    this.setStatus({ camera: 'starting', error: null, sim: false, camLock: null, camFallback: false });
    // 想要的攝影機規格：理想 1280×720、每秒 30 幀（ideal＝盡量做到，做不到也不會失敗）
    const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    // try { ... } catch (e) { ... }：先「試著」做 try 裡的事，若出錯就跳到 catch 處理，網頁不會整個當掉
    try {
      // getUserMedia：向瀏覽器要求攝影機權限並開啟；有指定 cameraId 就只用那一台（exact）
      // 下面 video 欄位用了三元運算子：有 cameraId 就用「base 的所有設定（...base 展開）再加上 deviceId」，沒有就只用 base
      // await：等使用者按下「允許」、攝影機真的打開後才繼續往下
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: cameraId ? { ...base, deviceId: { exact: cameraId } } : base,
        audio: false,
      });
    } catch (e) {
      // 指定的攝影機不見了（拔掉、換孔位、deviceId 失效）：改用預設攝影機，而不是直接失敗
      // OverconstrainedError＝「要求的條件做不到」（找不到那個 deviceId）；NotFoundError＝「找不到裝置」
      if (cameraId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
        try {
          // 不指定 deviceId，讓瀏覽器自己挑預設攝影機
          this.stream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false });
          // 清掉失效的 cameraId，並標記「已改用預設攝影機」讓畫面可以提示使用者
          this.cameraId = '';
          this.setStatus({ camFallback: true });
        } catch (e2) {
          // 連預設攝影機都開不了（例如根本沒有攝影機）：真的放棄，停止引擎並回報錯誤
          this.running = false;
          this.clearTimers();
          // e2.name 是錯誤種類（例如 'NotAllowedError' 代表使用者拒絕），沒有 name 就把整個錯誤轉成文字
          this.setStatus({ camera: 'error', error: e2.name || String(e2) });
          // throw：把錯誤再丟出去，讓呼叫 start() 的 coach.js 知道失敗了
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
    // 一個串流可能含多條影像軌，攝影機通常只有一條，所以取第 [0] 條
    this.track = this.stream.getVideoTracks()[0];
    // srcObject：讓 <video> 直接播放這個即時串流（不是一般的影片網址）
    this.video.srcObject = this.stream;
    // play() 回傳 Promise，await 等它真的開始播放，之後才拿得到正確的 videoWidth / videoHeight
    await this.video.play();
    // 有些瀏覽器沒有 getSettings / getCapabilities，所以用三元運算子先檢查，沒有就記 null
    this.camInfo = {
      label: this.track.label,
      settings: this.track.getSettings ? this.track.getSettings() : null,
      capabilities: this.track.getCapabilities ? this.track.getCapabilities() : null,
      lock: 'pending',
    };
    // 現在知道攝影機真正的解析度了，重新調整預覽畫布的比例，並通知畫面「攝影機已開啟」
    this.sizePreview();
    this.setStatus({ camera: 'on', width: this.video.videoWidth, height: this.video.videoHeight });

    // 載入 MediaPipe 臉部模型；失敗只標記錯誤，不中斷（畫面仍會顯示，但量不到臉）
    try {
      await this.loadModel();
    } catch (e) {
      // 例如網路斷線、CDN 下載失敗：在開發者工具印出錯誤，並在狀態上標記模型錯誤
      console.error(e);
      this.setStatus({ model: 'error', error: 'model' });
    }
    // 開始逐幀處理影像
    // （就算模型載入失敗也會開始，只是每幀都因為沒有 landmarker 而找不到臉）
    this.frameLoop();
    // 等自動曝光穩定 3 秒後，鎖住曝光與白平衡，避免畫面自己忽亮忽暗
    // setTimeout 只執行一次（3000 毫秒後）；同樣把編號存進 timers，萬一 3 秒內就 stop() 了也能取消
    if (lockCamera) this.timers.push(setTimeout(() => this.lockCamera(), 3000));
  }

  /**
   * 停止量測：清除計時器、關閉攝影機（攝影機指示燈會熄滅），並把狀態改成關閉。
   * 累積的資料不會在這裡清掉，下次 start() 時才會 resetBuffers()。
   */
  // 呼叫者：coach.js（練習結束、離開頁面時），以及 start() 要換攝影機時。
  stop() {
    // 先把 running 設成 false：frameLoop() 看到後就不會再預約下一幀
    this.running = false;
    this.clearTimers();
    // 每一條軌道（影像軌）都要呼叫 stop()，攝影機才會真正關閉、指示燈才會熄滅
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    // 清掉影像軌與 <video> 的來源，畫面會變黑；再通知畫面「攝影機已關閉」
    this.track = null;
    this.video.srcObject = null;
    this.setStatus({ camera: 'off', face: false, fps: 0 });
  }

  /** 清除所有 setInterval / setTimeout 計時器（兩種都清，因為同一個陣列混放） */
  // 呼叫者：stop()，以及 start() 開攝影機失敗時。清完後把陣列換成空的。
  clearTimers() { this.timers.forEach((id) => { clearInterval(id); clearTimeout(id); }); this.timers = []; }

  /**
   * 鎖定曝光、白平衡、對焦（攝影機支援才做）
   * 鎖定後若畫面亮度變化超過 35%，代表鎖定值不合適，改回自動。
   * 為什麼要鎖：攝影機的「自動曝光／自動白平衡」會偷偷調整亮度與顏色，
   * 這種變化比心跳造成的膚色變化大得多，會蓋過脈搏訊號。
   * 結果記在 camInfo.lock 與 status.camLock（'locked' / 'unsupported' / 'failed' / 'reverted'）。
   */
  // 呼叫者：start() 在攝影機開啟 3 秒後用 setTimeout 呼叫。
  async lockCamera() {
    const tr = this.track;
    // 攝影機已關閉、瀏覽器不支援查詢能力、或還沒有攝影機資訊 → 什麼都不做
    if (!tr || !tr.getCapabilities || !this.camInfo) return;
    // caps＝攝影機「能做到」的設定；cur＝攝影機「目前」的設定值；adv＝要套用的新設定；done＝有加入的項目名稱
    // 例：caps.exposureMode 可能是 ['continuous', 'manual']，代表支援自動與手動兩種
    const caps = tr.getCapabilities();
    const cur = tr.getSettings();
    const adv = {};
    const done = [];
    // 三個項目都一樣：如果支援手動模式，就切成手動並固定在目前的數值
    // 曝光（exposure）：鏡頭「收光多久」，決定畫面亮暗。includes('manual') 檢查可選模式中有沒有「手動」
    if (caps.exposureMode && caps.exposureMode.includes('manual')) {
      adv.exposureMode = 'manual';
      // 有讀到目前的曝光時間，就固定在這個值（剛剛自動曝光已經調到適合的亮度）
      if (cur.exposureTime) adv.exposureTime = cur.exposureTime;
      done.push('exposure');
    }
    // 白平衡（white balance）：攝影機自動校正「偏黃／偏藍」的色調；colorTemperature 是色溫（K）
    if (caps.whiteBalanceMode && caps.whiteBalanceMode.includes('manual')) {
      adv.whiteBalanceMode = 'manual';
      if (cur.colorTemperature) adv.colorTemperature = cur.colorTemperature;
      done.push('whiteBalance');
    }
    // 對焦（focus）：自動對焦來回調整時畫面會微微變模糊，也會影響像素顏色
    if (caps.focusMode && caps.focusMode.includes('manual')) {
      adv.focusMode = 'manual';
      if (cur.focusDistance) adv.focusDistance = cur.focusDistance;
      done.push('focus');
    }
    // done.length 是 0（三項都不支援，例如多數筆電內建鏡頭）→ 記為「不支援」並結束
    if (!done.length) {
      this.camInfo.lock = 'unsupported';
      this.setStatus({ camLock: 'unsupported' });
      return;
    }
    // 記下鎖定前的亮度，套用設定後等 1.5 秒再比較
    const before = this.brightAvg;
    // 套用手動設定（可能失敗：有些攝影機說支援，實際上卻拒絕）
    try {
      // applyConstraints：要求攝影機套用新設定；advanced 陣列裡的設定是「盡量做到」
      await tr.applyConstraints({ advanced: [adv] });
    } catch (e) {
      // 攝影機拒絕設定 → 記錄失敗原因，維持自動模式
      this.camInfo.lock = 'failed: ' + (e.name || e);
      this.setStatus({ camLock: 'failed' });
      return;
    }
    // 這行是「暫停 1.5 秒」的常見寫法：建立一個 Promise，1500 毫秒後由 setTimeout 呼叫 r() 使它完成，
    // await 就會在這裡等 1.5 秒（期間 onFrame 仍會繼續更新 brightAvg）
    await new Promise((r) => setTimeout(r, 1500));
    const after = this.brightAvg;
    // 亮度相對變化 =｜後 − 前｜÷ 前；超過 0.35（35%）代表鎖定後畫面明顯變亮或變暗，不適合量測
    if (before && after && Math.abs(after - before) / before > 0.35) {
      // 'continuous' 就是持續自動調整，也就是改回自動模式
      try {
        await tr.applyConstraints({ advanced: [{ exposureMode: 'continuous', whiteBalanceMode: 'continuous' }] });
      } catch (e) { /* 改回自動失敗也沒關係 */ }
      // 記為「已還原」：試過鎖定，但效果不好所以改回自動
      this.camInfo.lock = 'reverted';
      this.setStatus({ camLock: 'reverted' });
      return;
    }
    // 成功：join('+') 把陣列接成文字，例如 'exposure+whiteBalance'，並記下鎖定後的設定以便診斷
    this.camInfo.lock = done.join('+');
    this.camInfo.settingsAfter = tr.getSettings();
    this.setStatus({ camLock: 'locked' });
  }

  /**
   * 載入 MediaPipe 臉部特徵點模型（已經載入過就不重複載入）。
   * 先嘗試用 GPU（顯示卡，較快），失敗再改用 CPU。
   * 設定 runningMode: 'VIDEO'（連續影片模式，會利用前一幀加速）、numFaces: 1（只找一張臉）。
   */
  // 呼叫者：start() 在攝影機開好之後。回傳 Promise，模型可以用時才完成。
  async loadModel() {
    // 已經載入過（例如 stop() 後又 start()）→ 直接回報就緒，省下好幾秒的下載時間
    if (this.landmarker) { this.setStatus({ model: 'ready' }); return; }
    // 通知畫面顯示「模型載入中」
    this.setStatus({ model: 'loading' });
    const fileset = await FilesetResolver.forVisionTasks(MP_WASM);   // 【AI 教練網站版本】從 CDN 載入，而不是原專案的 vendor/ 資料夾
    // options(delegate)：依照指定的運算裝置（'GPU' 或 'CPU'）產生模型設定
    // 寫成函式是因為 GPU 和 CPU 兩次只差 delegate 一個欄位，其他設定共用，不必寫兩遍
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: FACE_LANDMARKER, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
    // 先試 GPU：有些電腦（或瀏覽器設定）不支援 WebGL，就會丟出錯誤進到 catch
    try {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, options('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      // CPU 模式比較慢（每幀可能多花十幾毫秒），但幾乎所有電腦都能跑
      console.warn('GPU 模式失敗，改用 CPU', e);
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, options('CPU'));
      this.delegate = 'CPU';
    }
    // lastDetectTs：上一次呼叫偵測時用的時間戳，onFrame() 用它確保時間戳一直遞增
    this.lastDetectTs = 0;
    // 通知畫面「模型就緒」，之後每一幀都會開始找臉
    this.setStatus({ model: 'ready' });
  }

  // ---------- 每一幀 ----------
  /**
   * 逐幀處理迴圈：每當攝影機有新影格，就呼叫 onFrame()。
   * 優先用 requestVideoFrameCallback（每來一張新影格才觸發，還會附上拍攝時間 meta）；
   * 瀏覽器不支援時，退而用 requestAnimationFrame（跟著螢幕更新率觸發，沒有 meta）。
   * 引擎停止或切到模擬模式時，迴圈自動結束。
   */
  // 呼叫者：start() 在模型載入後呼叫一次；之後靠 step → schedule → step… 自己一直接下去。
  frameLoop() {
    const v = this.video;
    // step：處理一幀，然後預約下一幀（出錯只印出來，不讓迴圈中斷）
    const step = (now, meta) => {
      // 引擎已停止或改成模擬模式 → 直接 return，不再預約下一幀，迴圈就自然結束
      if (!this.running || this.sim) return;
      // 把 onFrame 包在 try 裡：就算某一幀出錯，也只印出錯誤，迴圈不會停
      try { this.onFrame(now, meta); } catch (e) { console.error(e); }
      // 處理完這一幀，預約下一幀
      schedule();
    };
    // schedule：預約「下一次」呼叫 step。三元運算子判斷瀏覽器有沒有 requestVideoFrameCallback：
    //   有 → 用它（新影格來時呼叫 step(now, meta)）；
    //   沒有 → 用 requestAnimationFrame，並包一層小函式把 meta 補成 null
    const schedule = () => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(step) : requestAnimationFrame((now) => step(now, null)));
    // 第一次預約，讓迴圈開始轉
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
  // 呼叫者：frameLoop() 裡的 step()，大約每秒 30 次。
  onFrame(now, meta) {
    const v = this.video;
    // readyState < 2：影片還沒有可用的畫面，先跳過
    if (v.readyState < 2) return;
    // 優先使用攝影機的拍攝時間（比程式收到影格的時間更準確）
    // 「A || B || C || D」會由左到右取第一個「有值」的：拍攝時間 → 預計顯示時間 → 瀏覽器給的 now → 現在時間
    // （meta && meta.captureTime 的意思是：meta 存在才去讀 captureTime，避免 meta 是 null 時報錯）
    const tMs = (meta && meta.captureTime) || (meta && meta.expectedDisplayTime) || now || performance.now();
    if (this.lastFrameT !== null && tMs <= this.lastFrameT) return; // 重複的影格
    this.lastFrameT = tMs;
    // 計數這一秒處理了幾幀；tickSecond() 每秒讀一次當作 fps，再歸零
    this.frameCount++;
    // W、H＝攝影機畫面的原始寬高（像素），例如 1280 和 720
    const W = v.videoWidth, H = v.videoHeight;

    // rois 先設為 null（代表這一幀還沒找到臉），lastLm 是這一幀的特徵點
    let rois = null;
    this.lastLm = null;
    // 模型載入好了才找臉（載入前的影格只會顯示，不會量測）
    if (this.landmarker) {
      // MediaPipe 的 VIDEO 模式要求時間戳一定要遞增，所以至少比上次大 1 毫秒
      // Math.max 取兩者較大的：通常就是現在時間，只有在時間「沒前進」時才用「上次 + 1」
      const ts = Math.max(performance.now(), this.lastDetectTs + 1);
      this.lastDetectTs = ts;
      // 深度學習推論：MediaPipe 神經網路從影像找出 478 個臉部特徵點
      // performance.now() 是精準到小數點的毫秒計時器；前後相減就是這段程式花的時間
      const t0 = performance.now();
      const res = this.landmarker.detectForVideo(v, ts);
      // dt＝這次找臉花了幾毫秒
      const dt = performance.now() - t0;
      // inferMs：找臉花了幾毫秒（指數平滑：新值只佔 5%，讓數字穩定不亂跳）
      this.inferMs = this.inferMs ? this.inferMs * 0.95 + dt * 0.05 : dt;
      // 取第一張臉的特徵點（沒找到臉就是 undefined，rois 維持 null）
      // res.faceLandmarks 是「每張臉一組點」的陣列；我們設定 numFaces: 1，所以最多只有 [0]
      const lm = res.faceLandmarks && res.faceLandmarks[0];
      // 有找到臉：用特徵點算出 ROI 方框，並記住特徵點（畫預覽、算頭動、深度學習裁切都會用到）
      if (lm) { rois = this.computeRois(lm, W, H); this.lastLm = lm; }
    }

    // 有臉才取樣；沒有臉就跳到下面的 else，記錄「沒有臉」
    if (rois) {
      // 三個臉部 ROI 只取膚色像素；背景區取所有像素；glob＝整個畫面的平均顏色（背景區超出畫面時的替代品）
      // map：對三個 ROI 方框各呼叫一次 sampleRect，得到三個 {r,g,b} 平均值（取不到時是 null）
      const samples = rois.list.map((q) => this.sampleRect(q, true));
      // 背景區存在才取樣（第二個參數 false＝不篩膚色，因為背景本來就不是皮膚）
      const bg = rois.bg ? this.sampleRect(rois.bg, false) : null;
      // 整個畫面的平均顏色（不論背景區是否可用，每幀都算，錄製時也會記下來）
      const glob = this.globalMean();
      // 至少有一個 ROI 取得到像素，才存入這一幀的樣本
      // some：只要陣列裡「有任何一個」不是 null 就回傳 true
      if (samples.some((x) => x)) {
        // tMs / 1000：毫秒換成秒；背景取不到時（bg 是 null）改用整個畫面的平均 glob
        this.pushSample(tMs / 1000, samples, bg || glob);
        // 深度學習：同一幀、同一組特徵點 → 臉部外框 → 36×36 → 背景執行緒推論
        this.dlBox = this.dl.cropBox(this.lastLm, W, H);
        // 有算出裁切框才把影像交給深度學習（本網站的空殼會回傳 null，所以這行實際上不會執行）
        if (this.dlBox) this.dl.pushVideo(v, this.dlBox, tMs / 1000);
        // 亮度 = 0.299R + 0.587G + 0.114B（人眼對綠色最敏感的標準亮度公式），取有效 ROI 的平均後再平滑
        // filter((x) => x)：去掉 null，只留下有取到值的 ROI
        const ok = samples.filter((x) => x);
        // reduce：把陣列「累加」成一個數字。s 是目前累計值（從 0 開始），x 是每個 ROI，最後除以個數得平均
        const lum = ok.reduce((s, x) => s + 0.299 * x.r + 0.587 * x.g + 0.114 * x.b, 0) / ok.length;
        // 第一次（brightAvg 還是 null）直接用這次的亮度；之後用「舊值 95% + 新值 5%」慢慢跟上，
        // 這種寫法叫「指數移動平均」，可以讓數字不會因為單一幀的雜訊亂跳
        this.brightAvg = this.brightAvg === null ? lum : this.brightAvg * 0.95 + lum * 0.05;
        // 正在做診斷錄製時，把這一幀的原始資料也記下來
        if (this.rec) this.recordFrame(tMs, rois, samples, bg, glob);
      }
      // 頭部移動量：鼻尖和上一幀相差幾個像素（平滑後存在 motionAvg；頭動太大會干擾訊號）
      if (this.lastNose) {
        // Math.hypot(dx, dy) = √(dx² + dy²)，也就是兩點之間的直線距離（畢氏定理）
        const d = Math.hypot(rois.nose.x - this.lastNose.x, rois.nose.y - this.lastNose.y);
        // 一樣是指數移動平均，新值佔 10%（比亮度的 5% 反應快一點）
        this.motionAvg = this.motionAvg * 0.9 + d * 0.1;
      }
      // 記住這一幀的鼻尖位置與臉大小，給下一幀比較、給距離提示使用
      this.lastNose = rois.nose;
      this.faceSize = rois.faceSize;
      // 只有在「狀態改變」（原本沒臉→現在有臉）時才通知，避免每幀都觸發 status 事件
      if (!this.status.face) this.setStatus({ face: true });
    } else if (this.status.face) {
      // 這一幀找不到臉（而上一刻還有）：清掉位置記錄，狀態改成「沒有臉」
      // 清掉鼻尖位置：下次找到臉時才不會把「消失前」和「重新出現」的位置差當成頭動
      this.lastNose = null;
      this.dlBox = null;
      this.setStatus({ face: false });
    }
    // 不管有沒有臉，都更新預覽畫面（沒臉時 rois 是 null，就只畫影像不畫框）
    this.drawPreview(rois);
  }

  /**
   * 由特徵點算出三個臉部 ROI 與一個背景參考區（座標為攝影機原解析度的像素）
   * 輸入：lm＝MediaPipe 的特徵點（x、y 是 0～1 的比例），W、H＝畫面寬高（像素）
   * 輸出：{ list: 三個 ROI 矩形, bg: 背景矩形或 null, nose: 鼻尖座標, faceW: 臉寬像素, faceSize: 臉寬÷畫面寬 }
   *       臉寬小於 30 像素（太遠或偵測錯誤）時回傳 null
   * ROI 大小都用臉寬的比例決定，所以人前後移動時框會跟著縮放。
   */
  // 呼叫者：onFrame()，每找到一次臉就呼叫一次。
  computeRois(lm, W, H) {
    // P(i)：把第 i 個特徵點從 0～1 的比例換成像素座標
    // 例如 x = 0.5、畫面寬 1280 → 第 640 個像素（畫面正中央）
    const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
    // a、b＝左右臉最外側的點；兩點距離就是「臉寬」（用 hypot 算，頭稍微歪也量得準）
    const a = P(LM.faceL), b = P(LM.faceR);
    const faceW = Math.hypot(b.x - a.x, b.y - a.y);
    // 臉寬不到 30 像素：臉太小（太遠）或偵測錯誤，ROI 會小到只有幾個像素，不如不量
    if (faceW < 30) return null;
    // rect(中心點, 寬, 高)：產生以 c 為中心的矩形（x, y 是左上角）
    // 「中心 − 一半寬度」就是左邊界；{ w, h } 是 { w: w, h: h } 的簡寫
    const rect = (c, w, h) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
    // fh＝額頭中央點的像素座標（額頭 ROI 與背景區的高度都以它為準）
    const fh = P(LM.forehead);
    // 為什麼選額頭與臉頰：這些地方皮膚薄、血管多、沒有鬍子和眉毛，脈搏造成的顏色變化最明顯
    // 下面的 ...rect(...) 是「展開運算子」：把 rect 回傳的 x、y、w、h 四個欄位直接放進這個物件裡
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
    // xMin／xMax：臉的左緣與右緣（用 min/max 是因為鏡像時 faceL 不一定在左邊）
    const xMin = Math.min(a.x, b.x), xMax = Math.max(a.x, b.x);
    // 先試左邊：從臉左緣往左退「間隔 + 方塊寬」
    let bx = xMin - 0.35 * faceW - s;
    // 左邊超出畫面（x 變成負數）→ 改放臉右緣再往右一段間隔
    if (bx < 0) bx = xMax + 0.35 * faceW;
    // 三元運算子：方塊完整在畫面內（右緣 ≤ W 且左緣 ≥ 0）才建立背景區，否則為 null；
    // y 用 Math.max(0, …) 避免方塊上緣跑到畫面上方外面
    const bg = bx + s <= W && bx >= 0 ? { name: 'BG', x: bx, y: Math.max(0, fh.y - s / 2), w: s, h: s } : null;
    // 一次把所有結果打包成一個物件回傳（{ list, bg } 是 { list: list, bg: bg } 的簡寫）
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
  // 呼叫者：onFrame()，每幀對三個 ROI（skin = true）與背景區（skin = false）各呼叫一次。
  // 為什麼要「平均」：單一像素雜訊很大，把幾百幾千個像素平均起來，雜訊會互相抵消，心跳造成的微小變化才看得出來。
  sampleRect(q, skin) {
    const v = this.video;
    // 把矩形限制在畫面範圍內（超出畫面的部分切掉）
    const x = Math.max(0, Math.round(q.x)), y = Math.max(0, Math.round(q.y));
    // 寬高不能超過「畫面右邊界 − 起點」，否則會讀到畫面外
    const w = Math.min(v.videoWidth - x, Math.round(q.w)), h = Math.min(v.videoHeight - y, Math.round(q.h));
    // 切完只剩不到 2×2 像素（矩形幾乎都在畫面外）→ 放棄
    if (w < 2 || h < 2) return null;
    // 把那一塊畫面畫到工作畫布上（太大時縮到最多 512 像素，以免太慢），再讀出每個像素的 RGBA
    // dw、dh＝實際畫到畫布上的寬高；一般 ROI 只有幾十到一百多像素，不會被縮小，保留原解析度
    const dw = Math.min(w, MAX_ROI_PX), dh = Math.min(h, MAX_ROI_PX);
    // drawImage 的 9 個參數：(來源, 來源x, 來源y, 來源寬, 來源高, 目標x, 目標y, 目標寬, 目標高)
    // 意思是「從影片切出 (x,y,w,h) 這塊，畫到畫布左上角 dw×dh 的範圍」
    this.sctx.drawImage(v, x, y, w, h, 0, 0, dw, dh);
    // getImageData(...).data 是一個很長的數字陣列（Uint8ClampedArray），每個值 0～255
    const d = this.sctx.getImageData(0, 0, dw, dh).data;
    // s 開頭＝膚色像素的累加（skin）；a 開頭＝所有有效像素的累加（all）
    // 每組有 4 個：r、g、b 的總和，以及 n（像素個數）；先全部歸零
    let sr = 0, sg = 0, sb = 0, sn = 0, ar = 0, ag = 0, ab = 0, an = 0;
    // 像素資料是 [R, G, B, A, R, G, B, A, ...]，所以每次跳 4 格
    for (let i = 0; i < d.length; i += 4) {
      // 第 i 格是紅、i+1 是綠、i+2 是藍（i+3 是透明度，用不到）
      const R = d[i], G = d[i + 1], B = d[i + 2];
      // continue：跳過這個像素，直接處理下一個。
      // 過曝（≥250，接近 255 的最大值）的像素已經「爆白」，顏色變化被截掉，看不到脈搏；
      // 太暗（亮度 < 25）的像素雜訊比訊號大，也不可靠
      if (R >= 250 || G >= 250 || B >= 250) continue;              // 過曝
      if (0.299 * R + 0.587 * G + 0.114 * B < 25) continue;        // 太暗
      // 通過亮度檢查的像素都先加進「全部」的累加
      ar += R; ag += G; ab += B; an++;
      // 不需要篩膚色（背景區）就不必算下面的 Cr、Cb
      if (!skin) continue;
      // RGB 轉成 Cr、Cb，落在膚色範圍（Cr 133～173、Cb 77～127）才算皮膚
      // 這兩條是國際標準（ITU-R BT.601 / JPEG）的 RGB→YCrCb 轉換公式，係數是固定的，不是自己亂訂的
      const cr = 128 + 0.5 * R - 0.4187 * G - 0.0813 * B;
      const cb = 128 - 0.1687 * R - 0.3313 * G + 0.5 * B;
      // 四個條件都成立（&& 是「而且」）才算膚色，加進膚色累加
      if (cr >= 133 && cr <= 173 && cb >= 77 && cb <= 127) { sr += R; sg += G; sb += B; sn++; }
    }
    // 有效像素少於 10 個，平均值不可靠 → 回傳 null，讓 pushSample() 沿用上一幀
    if (an < 10) return null;
    // 膚色像素至少佔 20% 才用膚色平均；不然（例如膚色判斷在特殊燈光下失準）就退回所有有效像素的平均
    if (skin && sn >= 0.2 * an) return { r: sr / sn, g: sg / sn, b: sb / sn, n: sn };
    // 平均＝總和 ÷ 個數
    return { r: ar / an, g: ag / an, b: ab / an, n: an };
  }

  /**
   * 整個畫面的平均顏色：把畫面縮成 32×18 的小圖再平均（又快又夠用）。
   * 輸出：{ r, g, b }。背景參考區放不進畫面時，用它代替背景訊號。
   */
  // 呼叫者：onFrame()，每幀一次。
  globalMean() {
    // 只給 5 個參數的 drawImage＝把整個影片縮放畫進 (0,0) 起、32×18 的範圍
    this.tctx.drawImage(this.video, 0, 0, 32, 18);
    const d = this.tctx.getImageData(0, 0, 32, 18).data;
    let r = 0, g = 0, b = 0;
    // 一樣每 4 格是一個像素（R、G、B、A），把三個顏色分別加總
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    // 像素個數＝陣列長度 ÷ 4（＝32 × 18 ＝ 576）
    const n = d.length / 4;
    return { r: r / n, g: g / n, b: b / n };
  }

  /**
   * 把一幀的量測值存進緩衝區。
   * 輸入：t＝時間（秒），samples：三個 ROI 的 {r,g,b}（某區取不到時沿用上一幀）；bg：背景 {r,g,b}
   * 緩衝區只保留最近「分析視窗 + 1 秒」的資料，更舊的從前面丟掉。
   */
  // 呼叫者：onFrame()（真實攝影機）與 startSim()（模擬模式），每一個樣本呼叫一次。
  // 改變：this.t、this.ch、this.bg 這幾條序列各多一個值（並可能從前面刪掉舊值）。
  pushSample(t, samples, bg) {
    // 臉部中斷超過 0.5 秒 → 清空緩衝，避免把不連續的訊號接在一起
    if (this.lastSampleT !== null && t - this.lastSampleT > 0.5) {
      // resetBuffers() 會把 faceSize 也清掉，但臉的大小其實沒變，所以先存起來、清完再放回去
      const keep = this.faceSize;
      this.resetBuffers();
      this.faceSize = keep;
    }
    // 記錄這個樣本的時間，並把時間放進時間序列
    this.lastSampleT = t;
    this.t.push(t);
    // 某個 ROI 這一幀取不到時：優先沿用它自己上一幀的值；連上一幀都沒有，就借用另一個有值的 ROI（fallback）
    // find：找出陣列中「第一個」有值（不是 null）的元素
    const fallback = samples.find((x) => x);
    // forEach((sm, i) => ...)：sm 是第 i 個 ROI 這一幀的取樣結果
    samples.forEach((sm, i) => {
      const c = this.ch[i];
      // 為什麼不能直接跳過：所有序列的長度必須和 this.t 一樣，否則時間和顏色會對不上。
      // 下一行的意思：有 sm 就用 sm；沒有的話，序列已有資料就用最後一筆（陣列[長度 − 1]），否則用 fallback
      const v = sm || (c.r.length ? { r: c.r[c.r.length - 1], g: c.g[c.g.length - 1], b: c.b[c.b.length - 1] } : fallback);
      // 把決定好的值分別放進這個 ROI 的紅、綠、藍序列
      c.r.push(v.r); c.g.push(v.g); c.b.push(v.b);
    });
    // 背景區的顏色也存一筆
    this.bg.r.push(bg.r); this.bg.g.push(bg.g); this.bg.b.push(bg.b);
    // 丟掉比「現在 − (視窗秒數 + 1)」還舊的資料（所有序列一起丟，保持長度一致）
    // 例：現在 t = 100 秒、視窗 10 秒 → 只保留 89 秒以後的資料
    const keepFrom = t - (this.windowSec + 1);
    // 多留 1 秒是為了重新取樣時，視窗最前面那一點的前後都還有原始資料可以內插
    // while 迴圈：只要最舊的那筆（索引 0）比 keepFrom 還早就一直刪
    while (this.t.length && this.t[0] < keepFrom) {
      // shift()：刪掉陣列的第一個元素（最舊的）
      this.t.shift();
      // [...this.ch, this.bg]：把三個 ROI 和背景區放進同一個陣列，用 for...of 逐一刪掉最舊的值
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
  // 呼叫者：start() 設定的 setInterval，每 100 毫秒一次（模擬模式也一樣）。
  process() {
    // 先用 POS 分析（本網站真正會用到的結果）
    const pos = this.processPos();
    // 再用深度學習分析（本網站是空殼，ready 永遠是 false）
    const dl = this.dl.analyze(this.windowSec, MIN_SEC, FS);
    // 深度學習有結果才記下心率、頻率、SNR；沒有就記 null
    this.latestDl = dl.ready ? { hr: dl.hr, f0: dl.f0, snr: dl.snr } : null;
    // algo＝目前實際使用的主要演算法（本網站一定是 'pos'）
    const algo = this.activeAlgo();
    // brief(x)：把一個演算法的完整結果精簡成摘要（好了就給心率與 SNR，還沒好就給進度）
    const brief = (x) => (x.ready ? { ready: true, hr: x.hr, snr: x.snr } : { ready: false, progress: x.progress || 0 });
    // base：不管資料夠不夠都會送出的共同欄位（目前演算法、有沒有臉、兩種演算法的摘要）
    // { ...brief(dl), status: ... }：先展開 brief 的欄位，再額外加上模型狀態與暖機剩餘時間
    const base = {
      algo, face: this.status.face,
      pos: brief(pos),
      dl: { ...brief(dl), status: this.dl.status, warmLeft: this.dl.warmLeft },
    };
    const P = algo === 'merppg' ? dl : pos;   // 畫面上的脈搏波與頻譜：顯示主要演算法的結果
    // 主要演算法還沒準備好（資料不到 6 秒）→ 只送出進度條需要的資料，然後結束
    if (!P.ready) {
      this.emit('update', { ...base, ready: false, progress: P.progress || 0 });
      return;
    }
    // 燈光干擾資訊只有 POS 會算（POS 會看背景區），所以從 pos 取
    const light = pos.ready ? pos.light : null;
    // 取脈搏波最後 6 秒（最多 180 點），並除以最大絕對值讓波形高度固定，方便畫圖
    // WAVE_SEC * FS ＝ 6 秒 × 每秒 30 點 ＝ 180 點
    const wN = Math.min(P.pulse.length, WAVE_SEC * FS);
    // slice(起點)：從「總長 − wN」切到最後，也就是最後 wN 點；Array.from 把特殊的數字陣列轉成一般陣列
    const wave = Array.from(P.pulse.slice(P.pulse.length - wN));
    // Math.max(...陣列)：「...」把陣列拆開成一個個參數；先用 map(Math.abs) 取絕對值。
    // 「|| 1」：最大值是 0（全平的波）時改用 1，避免後面除以 0
    const peak = Math.max(...wave.map(Math.abs)) || 1;
    // 頻譜的最大功率，用來把頻譜縮放到 0～1（畫圖時最高峰剛好頂到最上面）
    const maxP = Math.max(...P.power) || 1;
    // 送出完整的更新資料給畫面（coach.js 用來畫脈搏波、頻譜與即時心率）
    // reliable 欄位：SNR 是否達到使用者設定的門檻；rois 欄位只有 POS 有（各區的心率與 SNR）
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
  // 呼叫者：process()，每 0.1 秒一次。
  // 改變：除了回傳結果，也會把結果存到 this.latest，給 tickSecond() 使用。
  processPos() {
    // n＝目前緩衝區有幾個樣本（大約 30 × 秒數）
    const n = this.t.length;
    // span＝目前緩衝區涵蓋幾秒；fresh＝最近 1 秒內有新樣本（沒有就代表臉不見了或畫面卡住）
    // 三元運算子：至少 2 個樣本才算得出時間跨度（最後 − 最前），否則當作 0 秒
    const span = n > 1 ? this.t[n - 1] - this.t[0] : 0;
    const fresh = this.lastSampleT !== null && performance.now() / 1000 - this.lastSampleT < 1;
    // 資料不新鮮或不到 6 秒 → 還不能算；progress＝已累積秒數 ÷ 6（最多 1），給畫面畫進度條
    // 為什麼至少 6 秒：心跳約每秒 1 下，FFT 要看到好幾個完整週期才分辨得出準確的頻率
    if (!fresh || span < MIN_SEC) return { ready: false, progress: Math.min(1, span / MIN_SEC) };
    // win＝實際分析的秒數（最多 windowSec）；N＝重新取樣後的點數（秒數 × 30）；tStart＝分析起點時間
    // 例：已累積 8 秒、視窗設 10 秒 → win = 8；N = 8 × 30 = 240 點。Math.floor 是無條件捨去成整數
    // 視窗越長頻率解析度越好（數字越準），但心率改變時反應越慢；10 秒是兩者的折衷
    const win = Math.min(span, this.windowSec);
    const N = Math.floor(win * FS);
    // 起點＝最後一個樣本的時間往前推 N / 30 秒，這樣分析的就是「最近 win 秒」
    const tStart = this.t[n - 1] - N / FS;
    // 1) 背景參考區：背景不是皮膚，直接看亮度（綠色通道）有沒有週期性波動
    //    （不能用 POS：POS 會把單一來源的燈光波動自己抵消掉，就偵測不到了）
    //    步驟：綠色通道重新取樣成每秒 30 點 → greenOnly（除以平均值變成「相對變化」再帶通濾波）
    //          → 算 0.7～3 Hz 的功率譜 → 找最高峰與它的 SNR
    // 重新取樣（resample）：原始樣本的時間間隔不平均（有時 32 毫秒、有時 35 毫秒），
    // 這裡用「內插」算出每隔剛好 1/30 秒的值，FFT 才能正確換算頻率
    const bgG = dsp.resample(this.t, this.bg.g, tStart, FS, N);
    const bgSig = dsp.greenOnly(bgG, FS);
    // bandSpectrum：做 FFT，只回傳心跳頻率範圍內（0.7～3 Hz）的 freqs（頻率陣列）與 power（各頻率的能量）
    const bgSp = dsp.bandSpectrum(bgSig, FS);
    // peakSnr：在頻譜中找「能量最高的那根」，回傳它的頻率 f0 與 SNR
    const bg = dsp.peakSnr(bgSp.freqs, bgSp.power);
    // 背景的波動峰值 SNR ≥ 3 dB（明顯有規律的閃爍）才判定為「有燈光干擾」，記下頻閃頻率 f0
    // 3 dB 大約代表峰值能量是其他頻率的 2 倍；背景本來應該是「平的」，出現這麼明顯的峰就是燈在閃
    const light = bg.snr >= 3 ? { f0: bg.f0, snr: bg.snr } : null;

    // 2) 三個 ROI 各自分析；偵測到燈光干擾時，先扣掉與背景同步的成分再做 POS
    // pulseOf(c)：輸入一個 ROI 的 RGB 序列，輸出它的脈搏波
    //   重新取樣（變成等間隔 30 Hz）→（有燈光干擾時）扣掉背景成分 → POS 組合出脈搏 →
    //   帶通濾波（只留 0.7～3 Hz，也就是每分鐘 42～180 下的心跳範圍）
    const pulseOf = (c) => {
      // 用 let（不是 const）是因為下面有燈光干擾時會被替換成「扣掉背景後」的新陣列
      let r = dsp.resample(this.t, c.r, tStart, FS, N);
      let g = dsp.resample(this.t, c.g, tStart, FS, N);
      let b = dsp.resample(this.t, c.b, tStart, FS, N);
      // removeReference：用「迴歸」估計臉部訊號裡有多少是跟著背景一起閃的，再把那一部分減掉
      // （燈光同時照在臉和牆上，所以兩邊一起變的就是燈光，不是心跳）
      if (light) {
        r = dsp.removeReference(r, bgSig, FS);
        g = dsp.removeReference(g, bgSig, FS);
        b = dsp.removeReference(b, bgSig, FS);
      }
      // 由內往外讀：先 dsp.pos() 把 RGB 三條合成一條脈搏，再 dsp.bandpass() 濾掉心跳範圍外的頻率
      return dsp.bandpass(dsp.pos(r, g, b, FS), FS);
    };
    // 每個 ROI：脈搏波 → 功率譜（FFT 算出每個頻率的能量）→ 找峰值得到這區的心率與 SNR
    // this.ch 有三個 ROI，map 後 rois 也是三個結果，順序是 R1、R2、R3
    const rois = this.ch.map((c) => {
      const pulse = pulseOf(c);
      const sp = dsp.bandSpectrum(pulse, FS);
      // 回傳的物件把三樣東西合在一起：脈搏波 pulse、頻譜的 freqs/power（...sp 展開）、峰值的 hr/f0/snr（...peakSnr 展開）
      return { pulse, ...sp, ...dsp.peakSnr(sp.freqs, sp.power) };
    });

    // 3) 依各區 SNR 加權合併
    //    （spectral fusion：三區的功率譜疊在一起，訊號乾淨的區域權重較大，再從合併後的頻譜找心率）
    // 三區的頻率軸都一樣（同樣長度、同樣取樣頻率），所以拿第一區的就好
    const freqs = rois[0].freqs;
    // fused＝合併後的功率譜（一個陣列，每個頻率一個能量值）
    const fused = dsp.fuse(rois);
    // 從合併頻譜找最高峰：pk.f0＝峰值頻率（Hz），pk.hr＝f0 × 60（BPM），pk.snr＝訊噪比
    const pk = dsp.peakSnr(freqs, fused);

    // 記下這次的結果，每秒的 tickSecond() 會拿它來輸出（rois 保留各區自己的心率與 SNR）
    // bgSnr：背景區的 SNR（不管有沒有超過 3 dB 都記下，當作機器學習的「燈光干擾」特徵）
    this.latest = {
      hr: pk.hr, f0: pk.f0, snr: pk.snr, light, bgSnr: bg.snr,
      rois: rois.map((r) => ({ hr: r.hr, snr: r.snr })),
    };

    // 畫面上的脈搏波：用 SNR 最好的 ROI
    // reduce 在這裡用來「挑最大」：a 是目前最好的，遇到 SNR 更高的 b 就換成 b，最後留下 SNR 最高的那一區
    const best = rois.reduce((a, b) => (b.snr > a.snr ? b : a));
    // 回傳給 process() 使用：power 用合併後的頻譜，脈搏波用最好的那一區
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
  // 呼叫者：start() 設定的 setInterval，每 1000 毫秒一次。
  // 輸入：無（讀 this.latest、this.latestDl 等欄位）；輸出：無，結果透過 'estimate' 事件送出。
  // 收 'estimate' 事件的人：coach.js（顯示心率、交給 closedloop.js 決定要不要放放鬆音樂）。
  tickSecond() {
    // frameCount 是這一秒處理了幾幀，正好就是 fps（每秒幀數）
    const fps = this.frameCount;
    // 歸零，下一秒重新計數
    this.frameCount = 0;
    // fresh：最近 1 秒內有沒有新樣本（performance.now() 是毫秒，÷1000 換成秒再和 lastSampleT 比較）
    const fresh = this.lastSampleT !== null && performance.now() / 1000 - this.lastSampleT < 1;

    // 1) POS（第二版的作法）
    // 先準備一個「預設全部失敗」的結果物件，通過檢查才把欄位填上
    // hr＝正式心率、hrRaw＝未篩選的原始心率、snr＝訊噪比、passed＝是否通過品質把關
    const pos = { hr: null, hrRaw: null, snr: null, passed: false };
    let features = null, reliability = null;
    // L 是 latest 的簡寫：processPos() 最近一次算出的結果
    const L = this.latest;
    // 資料新鮮而且有分析結果，才進行判斷
    if (fresh && L) {
      // 原始心率與 SNR 不論通不通過都記下來（方便事後分析「被擋掉的值」是否真的不準）
      pos.hrRaw = L.hr;
      pos.snr = L.snr;
      // 最近 5 秒的原始估計（不論品質），用來算「心率穩定度」特徵
      // concat([L.hr])：在陣列後面接上這次的心率；slice(-5)：負數代表「從後面數」，只留最後 5 個
      this.rawRecent = (this.rawRecent || []).concat([L.hr]).slice(-5);
      // 算出這一秒的 8 個品質特徵（給機器學習模型與記錄用）
      features = this.features(L);
      // 品質把關：有訓練好的機器學習模型就用模型判斷，否則用 SNR 門檻
      // （可信度模型是用 POS 的訊號特徵訓練的，所以只用在 POS）
      // ok＝這一秒是否通過品質把關（true / false），下面兩種方法擇一決定
      let ok;
      // this.qualityModel 是外部（設定頁／coach.js）放進來的模型；沒放就是 undefined，會走 else
      if (this.qualityModel) {
        // reliability：模型預測的可信度（0～1 之間，越大越可信）
        reliability = predictReliability(this.qualityModel, features);
        // 可信度達到模型訓練時決定的門檻才算通過
        ok = reliability >= this.qualityModel.threshold;
      } else {
        // 沒有模型：SNR（dB）達到設定的門檻（預設 0 dB，訊號至少和雜訊一樣大）就通過
        ok = L.snr >= this.snrMin;
      }
      // 通過：加入最近 5 次清單（超過 5 個就丟掉最舊的），輸出中位數
      if (ok) {
        this.recent.push(L.hr);
        // 這種「push 新的、shift 舊的」寫法讓陣列永遠只保留最近 5 筆，像一個會滑動的小窗
        if (this.recent.length > 5) this.recent.shift();
        // 例如最近 5 次是 [72, 74, 120, 73, 75]，中位數是 74，那個離譜的 120 不會影響結果
        pos.hr = dsp.median(this.recent);
        // 標記「這一秒通過品質把關」
        pos.passed = true;
      } else {
        this.recent = []; // 訊號不足：不輸出心率，也不把舊值帶過去
      }
    } else {
      // 沒有新鮮資料（臉不見等）：穩定度的歷史也清掉
      // 下一次臉回來時，穩定度會從頭開始累積
      this.rawRecent = [];
    }

    // 2) ME-rPPG 深度學習：同樣的 SNR 門檻、同樣取最近 5 次中位數
    // （本網站的 merppg.js 是空殼，latestDl 永遠是 null，所以實際上一定走到最下面的 else）
    const dl = { hr: null, hrRaw: null, snr: null, passed: false };
    const D = this.latestDl;
    if (D) {
      dl.hrRaw = D.hr;
      dl.snr = D.snr;
      // 深度學習沒有訓練可信度模型，所以只能用 SNR 門檻把關
      if (D.snr >= this.snrMin) {
        this.recentDl.push(D.hr);
        if (this.recentDl.length > 5) this.recentDl.shift();
        dl.hr = dsp.median(this.recentDl);
        dl.passed = true;
      } else {
        // 沒通過：清空清單（和 POS 一樣，不把舊值帶過去）
        this.recentDl = [];
      }
    } else {
      // 深度學習沒有結果：清單也清空
      this.recentDl = [];
    }
    // 附上深度學習引擎的狀態與速度，給設定頁顯示（timing() 沒資料時回傳 null，所以用三元運算子檢查）
    const tm = this.dl.timing();
    // status＝模型狀態（本網站的空殼永遠是關閉）；warmLeft＝暖機還剩幾幀
    dl.status = this.dl.status;
    dl.ms = tm ? tm.mean : null;            // 最近每幀平均推論時間（毫秒）
    dl.warmLeft = this.dl.warmLeft;

    // 3) 主要演算法的結果放在最外層（hr、hrRaw、snr），舊的畫面與記錄程式不用改
    const algo = this.activeAlgo();
    // P＝主要演算法的結果（本網站永遠是 pos）
    const P = algo === 'merppg' ? dl : pos;
    // 有新鮮資料才回報燈光干擾，否則 null
    const light = fresh && L ? L.light : null;
    // 更新狀態列，並發出這一秒的正式結果
    // （setStatus 給「狀態列」用，偏向顯示；estimate 事件給「記錄與閉環音樂」用，欄位更完整）
    this.setStatus({ fps, hr: P.hr, snr: P.snr, brightness: this.brightAvg, motion: this.motionAvg, faceSize: this.faceSize, light, reliability, algo, dlStatus: this.dl.status });
    // face 欄位要「有臉」而且「資料新鮮」才算 true；
    // gate 欄位：主要演算法是 POS 且有可信度模型 → 'ml'（用機器學習把關），否則 'snr'；
    // valid 欄位：hr 不是 null 就代表這一秒有可用的心率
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
  // 呼叫者：tickSecond()，每秒一次。
  // 每個特徵的直覺意義：SNR 越高越好、三區心率越一致越好、心率越穩定越好、頭越不動越好、
  // 臉大小與亮度適中最好、背景燈光波動越小越好。模型會自己學出這些因素各佔多少比重。
  features(L) {
    // map：從三區的結果中只抽出心率，得到像 [72, 75, 70] 的陣列
    const hrs = L.rois.map((r) => r.hr);
    // 「|| 0」：值是 null 或 undefined 時改用 0，避免模型收到空值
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
  // 呼叫者：設定頁或實驗頁的「開始錄製」按鈕。
  // t0＝開始時間（之後每筆時間都記「距離開始幾毫秒」）；frames／dl／truth＝三張空表；
  // dlStats0＝深度學習計數器的「快照」（{ ...物件 } 是複製一份，之後原物件變了也不影響這份）
  startRecording() {
    // 只要 this.rec 不是 null，onFrame() 和 recordBvp() 就會開始寫入資料
    this.rec = { t0: performance.now(), frames: [], dl: [], truth: [], dlStats0: { ...this.dl.stats } };
  }

  /**
   * 深度學習每幀的輸出（背景執行緒算完才回來，所以另外存一張表）
   * 輸入：t＝影格時間（秒）、v＝BVP 脈搏值、ms＝推論花費毫秒；只有在錄製中才記錄
   */
  // 呼叫者：深度學習引擎的 onBvp 回呼（在 constructor 裡設定）。
  recordBvp(t, v, ms) {
    // 沒在錄製就不記
    if (!this.rec) return;
    // 一列三個值：[相對時間毫秒, BVP（四捨五入到小數 5 位）, 推論毫秒（小數 2 位）]
    // 「Math.round(x * 1e5) / 1e5」是保留小數 5 位的技巧（1e5 ＝ 100000）
    this.rec.dl.push([Math.round(t * 1000 - this.rec.t0), Math.round(v * 1e5) / 1e5, Math.round(ms * 100) / 100]);
  }

  /**
   * 記錄一幀的原始資料成一列（欄位順序對應 stopRecording() 裡的 columns）：
   * 時間、臉大小、三個 ROI 的 R/G/B/像素數、背景 R/G/B、整個畫面 R/G/B、頭部移動量
   */
  // 呼叫者：onFrame()（錄製中才呼叫）。改變：this.rec.frames 多一列。
  recordFrame(tMs, rois, samples, bg, glob) {
    // r2(x)：四捨五入到小數點後 2 位，讓檔案小一點
    // 例：r2(123.4567) → 12345.67 四捨五入成 12346 → 再 ÷100 得 123.46
    const r2 = (x) => Math.round(x * 100) / 100;
    // 一列的開頭：相對時間（毫秒）、臉大小（保留小數 5 位：先 ×1000 取 2 位，再 ÷1000）
    const row = [Math.round(tMs - this.rec.t0), r2(rois.faceSize * 1000) / 1000];
    // 每個 ROI 放 4 個值；該區沒取到（s 是 null）就放 null，像素數放 0
    for (const s of samples) row.push(s ? r2(s.r) : null, s ? r2(s.g) : null, s ? r2(s.b) : null, s ? s.n : 0);
    // 背景區 3 個值（背景區放不下時為 null），再接整個畫面的 3 個值與頭部移動量
    row.push(bg ? r2(bg.r) : null, bg ? r2(bg.g) : null, bg ? r2(bg.b) : null);
    // push 可以一次放好幾個值，依序接在陣列最後面
    row.push(r2(glob.r), r2(glob.g), r2(glob.b), r2(this.motionAvg));
    // 一列共 21 個值，正好對應 columns 的 21 個欄位名稱
    this.rec.frames.push(row);
  }

  /**
   * 停止診斷錄製，回傳整份錄製資料（沒有在錄製時回傳 null）。
   * 內容包含：欄位名稱 columns、每幀資料 frames、深度學習輸出 dl、模擬的真實心率、
   * 使用的演算法、影像大小、攝影機資訊等。
   */
  // 呼叫者：「停止錄製」按鈕；回傳的物件通常會被存成 JSON 檔下載。
  stopRecording() {
    // 先把錄製資料拿到區域變數，再把 this.rec 設成 null，onFrame 就不會再記錄
    const rec = this.rec;
    this.rec = null;
    if (!rec) return null;
    // s0＝開始錄製時的計數、s1＝現在的計數；兩者相減就是「錄製期間」的數量
    const s0 = rec.dlStats0, s1 = this.dl.stats;
    // columns 陣列：frames 每一列各個值的欄位名稱（順序要和 recordFrame() 一致）
    // 模擬模式沒有真的攝影機畫面，所以 video 欄位直接寫 1280×720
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
  // 呼叫者：onFrame()（每幀）與 startSim()（模擬模式）。
  drawPreview(rois) {
    const c = this.preview;
    // isConnected：這個畫布還掛在網頁上嗎？使用者切換頁面後畫布被移除，就不用再畫
    if (!c || !c.isConnected) return;
    this.sizePreview();
    // ctx＝畫布的「畫筆」，所有畫圖指令都透過它下達
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    // sx、sy：攝影機原解析度座標 → 預覽畫布座標 的縮放比例
    // 例：攝影機 1280 寬、預覽 640 寬 → sx = 0.5，ROI 座標乘 0.5 就對到預覽上的位置
    const sx = W / (this.video.videoWidth || W), sy = H / (this.video.videoHeight || H);
    // save()／restore()：先存下畫筆設定，畫完鏡像影像後還原，後面畫框時才不會也被翻轉。
    // 鏡像的做法：先把原點移到右邊（translate），再把 x 方向乘以 -1（scale），畫面就左右翻轉
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1); // 鏡像，看起來像照鏡子
    // 把攝影機目前這一幀縮放畫滿整個預覽畫布
    ctx.drawImage(this.video, 0, 0, W, H);
    ctx.restore();
    // 顯示神經網路找到的 478 個臉部特徵點（機器學習頁面用）
    // showLandmarks 由外部設定（預設沒有設定＝不顯示）
    if (this.showLandmarks && this.lastLm) {
      ctx.fillStyle = 'rgba(0,255,170,0.85)';
      // 每個點畫成 2×2 的小方塊；x 用「W − x」手動鏡像（因為已經 restore，畫筆沒有翻轉）
      for (const p of this.lastLm) ctx.fillRect(W - p.x * W - 1, p.y * H - 1, 2, 2);
    }
    // 沒有臉就不畫框，到這裡結束
    if (!rois) return;
    // 線寬 2 像素、字型 12px 等寬字
    ctx.lineWidth = 2;
    ctx.font = '12px Consolas, monospace';
    // box(矩形, 邊框色, 填充色, 虛線樣式)：畫一個半透明框並在上方寫出名稱（R1、R2、R3、BG）
    // box 裡第一行算的 x：鏡像後，原本矩形的「右緣」變成畫面上的「左緣」，所以用 W −（右緣 × 縮放）
    const box = (q, stroke, fill, dash) => {
      const x = W - (q.x + q.w) * sx; // 鏡像後的位置
      // setLineDash([5, 4])＝畫 5 像素、空 4 像素的虛線；空陣列 [] ＝實線
      ctx.setLineDash(dash || []);
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      // fillRect＝填滿半透明顏色；strokeRect＝畫外框線（座標都乘上 sx、sy 換到預覽大小）
      ctx.fillRect(x, q.y * sy, q.w * sx, q.h * sy);
      ctx.strokeRect(x, q.y * sy, q.w * sx, q.h * sy);
      // 畫完改回實線，然後用邊框色在框上方 4 像素處寫出名稱
      ctx.setLineDash([]);
      ctx.fillStyle = stroke;
      ctx.fillText(q.name, x, q.y * sy - 4);
    };
    // 綠色虛線：ME-rPPG 深度學習的裁切範圍（整張臉，縮成 36×36 送進神經網路）
    if (this.dlBox && this.dl.status === 'ready') box(this.dlBox, '#009E73', 'rgba(0,158,115,0)', [3, 3]);
    // 藍色實線：三個臉部 ROI（填充透明度 0.15，看得到底下的皮膚）
    // 這幾個顏色（#56B4E9、#E69F00、#009E73）取自色盲友善配色，色弱的人也分得出來
    rois.list.forEach((q) => box(q, '#56B4E9', 'rgba(86,180,233,0.15)'));
    // 橘色虛線：背景參考區（存在才畫）
    if (rois.bg) box(rois.bg, '#E69F00', 'rgba(230,159,0,0.10)', [5, 4]);
  }

  // ---------- 模擬訊號模式 ----------
  // 模擬三個 ROI（同一個脈搏、各自的雜訊）與背景；並加入「燈光頻閃」假訊號，
  // 用來測試背景抑制是否有效（臉與背景都會有同一個 1.7 Hz 的燈光波動）。
  // 不需要攝影機：用計時器每 1/30 秒產生一筆假樣本，直接走和真實攝影機一樣的 pushSample() 流程。
  // 呼叫者：start({ sim: true })。用途：沒有攝影機時展示，或檢查演算法算出的心率是否接近「已知的真實值」。
  // 輸入：無；改變：設定狀態、加入一個每 33 毫秒執行一次的計時器（stop() 時會被清掉）。
  startSim() {
    // 一次把狀態設好：假裝攝影機與模型都「就緒」、有臉、解析度 1280×720
    this.setStatus({ camera: 'sim', model: 'sim', sim: true, face: true, width: 1280, height: 720, error: null, camLock: null });
    // 攝影機資訊也填假的，讓診斷錄製時看得出這是模擬資料
    this.camInfo = { label: 'simulation', lock: 'sim' };
    // simHr＝目前的模擬心率；target＝它慢慢靠近的目標心率；phase＝脈搏波的相位；nextChange＝下次換目標的時間
    let simHr = 80, target = 80, phase = 0, nextChange = 0;
    // tPrev＝上一次產生樣本的時間（秒），用來算兩次之間經過多久
    let tPrev = performance.now() / 1000;
    // 假裝臉寬佔畫面 33%（在 distanceHint 的「剛好」範圍內）
    this.faceSize = 0.33;
    // 這個 setInterval 的箭頭函式一直寫到最後的 }, 1000 / FS)，每 1000/30 ≈ 33 毫秒執行一次
    this.timers.push(setInterval(() => {
      const t = performance.now() / 1000;
      // dt＝距離上一次經過幾秒（計時器不一定準時，所以用實際時間差，而不是假設剛好 1/30 秒）
      const dt = t - tPrev; tPrev = t;
      // 每 15～30 秒隨機換一個 70～96 BPM 的目標心率，模擬心率自然起伏
      // Math.random() 是 0～1，乘 26 加 70 就得到 70～96；下次換目標的時間＝現在 + 15～30 秒
      if (t > nextChange) { target = 70 + Math.random() * 26; nextChange = t + 15 + Math.random() * 15; }
      // 每次往目標靠近 1%（慢慢變化，不會突然跳），再加一點點隨機抖動
      simHr += (target - simHr) * 0.01 + randn() * 0.05;
      // 記下「標準答案」，測試時可以拿來和演算法的結果比對
      this.simTruth = simHr;
      // 錄製中：也把真實心率（保留 1 位小數）記到 truth 表
      if (this.rec) this.rec.truth.push([Math.round(t * 1000 - this.rec.t0), Math.round(simHr * 10) / 10]);
      // 依心率推進相位，產生脈搏波形 p（基本波 + 一點二倍頻，讓形狀更像真的脈搏）
      // simHr / 60 ＝ 每秒幾下（Hz）；乘上 2π 就是每秒轉幾個「弧度」；再乘 dt 得到這段時間轉了多少
      phase += 2 * Math.PI * (simHr / 60) * dt;
      // p 大約在 -1.35～1.35 之間擺動，每跳一下心臟就完成一個週期
      const p = Math.sin(phase) + 0.35 * Math.sin(2 * phase - 0.8);
      // illum＝環境照明：很慢的明暗漂移（0.07 Hz）加上一點雜訊
      // 0.07 Hz 約 14 秒一個週期，變化幅度 1%，比脈搏的 0.25% 大很多，用來測試濾波器能否濾掉慢漂移
      const illum = 1 + 0.01 * Math.sin(2 * Math.PI * 0.07 * t) + 0.002 * randn();
      // 「折疊」的意思：真實燈管頻閃很快（例如 120 Hz），但攝影機每秒只拍 30 張，
      // 太快的閃爍被拍成看起來很慢的假波動（就像影片中車輪看起來倒轉），剛好可能落在心跳範圍。
      // 1.7 Hz × 60 ＝ 102 BPM，故意選在心跳範圍內，測試程式能不能把它和真正的心跳分開
      const fl = this.simFlicker * 0.004 * Math.sin(2 * Math.PI * 1.7 * t); // 燈光頻閃的折疊假訊號（102 BPM）
      // face()：產生一個 ROI 的假膚色；脈搏在綠色通道最明顯（0.0025），和真實皮膚的特性一樣
      // 170、120、100 是一般膚色的平均 R、G、B；0.0010／0.0025／0.0016 代表脈搏只讓顏色變化 0.1%～0.25%，
      // 小到肉眼完全看不出來，真實 rPPG 訊號也差不多就是這麼小；randn() * 0.25 是攝影機的感光雜訊
      const face = () => ({
        r: 170 * illum * (1 + 0.0010 * p + 1.2 * fl) + randn() * 0.25,
        g: 120 * illum * (1 + 0.0025 * p + 1.0 * fl) + randn() * 0.25,
        b: 100 * illum * (1 + 0.0016 * p + 0.7 * fl) + randn() * 0.25,
      });
      // 三個 ROI 共用同一個脈搏、各自有獨立雜訊；背景沒有脈搏，只有照明與頻閃
      // 呼叫 face() 三次：脈搏 p 相同，但每次 randn() 不同，所以三區的雜訊各自獨立
      const samples = [face(), face(), face()];
      // 背景：灰色牆面（90、95、100），乘上照明與頻閃，再加一點雜訊
      const bg = { r: 90 * illum * (1 + 1.2 * fl) + randn() * 0.2, g: 95 * illum * (1 + 1.0 * fl) + randn() * 0.2, b: 100 * illum * (1 + 0.7 * fl) + randn() * 0.2 };
      // 和真實攝影機一樣：幀數 +1、把樣本放進緩衝區（之後的分析流程完全相同）
      this.frameCount++;
      this.pushSample(t, samples, bg);
      // 深度學習需要「影像」：合成一張 36×36 的假臉（膚色隨脈搏變化，背景只有燈光變化）
      if (this.dl.status === 'ready') this.dl.pushRgba(this.simFace(p, illum, fl), t);
      // 假的亮度與頭部移動量，讓狀態列和機器學習特徵也有數字可看
      // 亮度用第一個 ROI 算（公式和 onFrame 相同）；頭動量設成 0.3 附近的小數字（假裝幾乎沒動）
      this.brightAvg = 0.299 * samples[0].r + 0.587 * samples[0].g + 0.114 * samples[0].b;
      this.motionAvg = 0.3 + Math.abs(randn()) * 0.1;
      // 錄製中：模擬模式沒有真的 ROI，就做一個只有 faceSize 的假物件；
      // samples.map(...) 幫每個樣本補上「像素數 n = 500」，背景與整體畫面都用 bg
      if (this.rec) {
        const fakeRois = { faceSize: this.faceSize };
        this.recordFrame(t * 1000, fakeRois, samples.map((s) => ({ ...s, n: 500 })), bg, bg);
      }
      // 更新模擬的預覽畫面（會跟著脈搏閃動的假臉）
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
  // 呼叫者：startSim()（深度學習模型就緒時才呼叫；本網站的空殼永遠不會就緒，所以實際上不會執行）。
  simFace(p, illum, fl) {
    // S＝邊長 36 像素（ME-rPPG 模型要求的輸入大小）
    const S = 36;
    // 第一次呼叫時才建立影像緩衝與「遮罩」（哪些像素是背景／皮膚／五官），之後重複使用
    if (!this.simImg) {
      // Float32Array：固定長度、只能放小數的陣列，比一般陣列省記憶體也更快；每個像素 4 個值（RGBA）
      this.simImg = new Float32Array(S * S * 4);
      this.simMask = new Uint8Array(S * S); // 0 背景、1 皮膚、2 五官
      // 兩層迴圈走過每個像素 (x, y)，判斷它屬於哪一區
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          // 橢圓公式：((x − 中心x) / 半寬)² + ((y − 中心y) / 半高)² ≤ 1 就在橢圓內（** 2 是平方）
          // 眼睛：以 (11.5, 15) 和 (23.5, 15) 為圓心、半徑 2（半徑² = 4）的小圓；|| 表示「或」
          // 嘴巴：y 在 26～28、x 在 12.5～22.5 的細長方塊
          const inFace = ((x - 17.5) / 14) ** 2 + ((y - 19) / 17.5) ** 2 <= 1;
          const eye = (x - 11.5) ** 2 + (y - 15) ** 2 <= 4 || (x - 23.5) ** 2 + (y - 15) ** 2 <= 4;
          const mouth = Math.abs(y - 27) <= 1 && Math.abs(x - 17.5) <= 5;
          // 二維座標 (x, y) 存進一維陣列的位置是 y × 寬 + x。
          // 連續的三元運算子要這樣讀：不在臉內 → 0；否則（是眼睛或嘴巴 → 2，不是 → 1）
          this.simMask[y * S + x] = !inFace ? 0 : eye || mouth ? 2 : 1;
        }
      }
    }
    // img 只是 this.simImg 的短名字（指向同一塊記憶體，改 img 就是改 simImg）
    const img = this.simImg;
    // 三種區域這一幀的 RGB 顏色：皮膚（有脈搏＋頻閃）、五官（只有頻閃）、背景（只有頻閃）
    const skin = [170 * (1 + 0.0010 * p + 1.2 * fl), 120 * (1 + 0.0025 * p + 1.0 * fl), 100 * (1 + 0.0016 * p + 0.7 * fl)];
    // 每組都是 [R, G, B]；五官比較暗（70、50、45），背景是灰色牆（90、95、100）
    const feat = [70 * (1 + 1.2 * fl), 50 * (1 + 1.0 * fl), 45 * (1 + 0.7 * fl)];
    const back = [90 * (1 + 1.2 * fl), 95 * (1 + 1.0 * fl), 100 * (1 + 0.7 * fl)];
    // 走過全部 36×36 個像素，依遮罩挑顏色並寫進影像
    for (let j = 0; j < S * S; j++) {
      const m = this.simMask[j];
      // 遮罩 1 → 皮膚色、2 → 五官色、其他（0）→ 背景色
      const c = m === 1 ? skin : m === 2 ? feat : back;
      // k = 0、1、2 分別寫入 R、G、B；Math.min(255, Math.max(0, 值)) 把數值夾在 0～255 之間，避免超出顏色範圍
      for (let k = 0; k < 3; k++) img[j * 4 + k] = Math.min(255, Math.max(0, c[k] * illum + randn() * 1.5));
      // 第 4 個值是 A（不透明度），255 ＝ 完全不透明
      img[j * 4 + 3] = 255;
    }
    // 回傳同一塊緩衝（每次都覆寫，不會一直配置新記憶體）
    return img;
  }

  /**
   * 模擬模式的預覽畫面：畫一個深色背景＋一張橢圓形的「假臉」，
   * 臉的顏色會隨脈搏值 p 微微變亮變暗（肉眼看得出在「跳」），再畫上固定位置的 ROI 框與背景框，
   * 左上角寫「模擬訊號」提醒使用者這不是真的攝影機。
   * 輸入：p＝目前的脈搏值（約 -1.35～1.35）
   */
  // 呼叫者：startSim() 的計時器，每 1/30 秒一次。
  drawSimPreview(p) {
    const c = this.preview;
    // 沒有預覽畫布或已從網頁移除 → 不畫
    if (!c || !c.isConnected) return;
    // 模擬模式固定用 640×360（16:9），尺寸不同才重設
    if (c.width !== 640 || c.height !== 360) { c.width = 640; c.height = 360; }
    // 取得畫筆，並用 W、H 記住畫布大小（640、360）
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    // 先用深灰色把整個畫布塗滿，蓋掉上一幀的內容
    ctx.fillStyle = '#23282F';
    ctx.fillRect(0, 0, W, H);
    // 臉的灰階亮度隨脈搏變化，再偏紅一點做出膚色
    // p 在約 ±1.35 之間，所以 shade 大約在 62～78 之間變化（模擬用誇張的變化，真實的臉肉眼看不出來）
    const shade = 70 + p * 6;
    // 下一行用「樣板字串」（反引號）把數字組成 CSS 顏色，例如 rgb(90,70,65)；紅色多加 20、藍色少 5 讓它偏膚色
    ctx.fillStyle = `rgb(${shade + 20},${shade},${shade - 5})`;
    // 畫橢圓：ellipse(中心x, 中心y, 半寬, 半高, 旋轉角, 起始角, 結束角)，0 到 2π 就是畫一整圈
    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2 + 10, 105, 140, 0, 0, Math.PI * 2);
    // fill()：用剛剛設定的膚色填滿橢圓
    ctx.fill();
    ctx.strokeStyle = '#56B4E9';
    ctx.lineWidth = 2;
    // 藍框：額頭與左右臉頰三個 ROI（固定位置，只是示意）
    // strokeRect(左上x, 左上y, 寬, 高)：額頭框在正中間上方，兩個臉頰框左右對稱
    ctx.strokeRect(W / 2 - 60, 80, 120, 40);
    ctx.strokeRect(W / 2 - 85, 190, 44, 44);
    ctx.strokeRect(W / 2 + 41, 190, 44, 44);
    // 橘色虛線框：背景參考區
    // 虛線樣式：畫 5 像素、空 4 像素
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#E69F00';
    ctx.strokeRect(W / 2 - 200, 80, 60, 60);
    // 改回實線，再用淺橘色粗體字在左上角 (14, 28) 寫上提示文字
    ctx.setLineDash([]);
    ctx.fillStyle = '#FFD7B0';
    // 字型優先用「微軟正黑體」顯示中文，沒有的話用系統預設的無襯線字型
    ctx.font = 'bold 18px "Microsoft JhengHei", sans-serif';
    ctx.fillText('模擬訊號 SIMULATION', 14, 28);
  }
}
