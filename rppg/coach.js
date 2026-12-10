// ============================================================
// coach.js：AI 臨場教練主頁面（根目錄的 app.js，一般 <script> 載入的程式）
//           與隊友的 rPPG 閉環系統之間的「橋樑」（glue，膠水程式）
//
// 這個資料夾裡其他檔案，都是從隊友的專案（rppg-binaural）複製過來、只做最少修改的版本，
// 改過的地方都標了「[AI Coach copy]／[AI Coach 複製版]」。這個模組只負責把它們接起來給面試頁面用：
//   攝影機 → RppgEngine（用 POS 方法算心率，每秒輸出一次估計值）
//   音樂   → ClosedLoop（每 5 秒：拿心率和基線比，決定放鬆/專注模式與雙耳節拍的 Δf）
//          → AudioEngine（播放雙耳節拍音 + 音樂），音樂來源依照原專案的優先順序：
//             Lyria 即時 AI 音樂（隊友在 Render 上的後端）→ 預先生成好的音軌 stems（music/ 資料夾）
//             → 後端的音樂庫 → 瀏覽器自己合成的離線音樂
//
// 分工：主頁面決定「什麼時候」開始放音樂（使用者按下接受「你好像有點緊張」的提示之後）；
//       這個模組決定「怎麼放」，做法和隊友實驗中的「條件 A」完全一樣。
//
// 主頁面怎麼用這個模組（都是 export 出去的函式）：
//   startCamera() / stopCamera()  開關攝影機與心率偵測
//   onEstimate(fn)                訂閱每秒的心率結果
//   prepareMusic()                進入面試時先喚醒後端、預先下載音軌
//   startMusic({...}) / stopMusic()  開始 / 停止閉環音樂
//   setVolume(v) / isPlaying()    調音量 / 查詢是否正在播放
// ============================================================

// 匯入其他模組：
//   RppgEngine：心率引擎（攝影機 → 心率）
//   ClosedLoop：閉環規則（心率 → 模式與 Δf）
//   AudioEngine：聲音引擎（雙耳節拍 + 音樂播放）
//   music：音樂來源相關工具（連後端、Lyria 即時音樂、預錄音軌等）
//   app：共用設定物件（music.js 會從這裡讀設定）
import { RppgEngine } from './rppg.js';
import { ClosedLoop } from './closedloop.js';
import { AudioEngine } from './audio.js';
import * as music from './music.js';
import { app } from './app.js';

// 隊友專案的預設值（原本在 js/storage.js 的 DEFAULT_SETTINGS），這裡只留教練網站用得到的。
// 欄位說明：
//   restSec：量基線時的休息秒數；windowSec：算心率用的時間窗長度（秒）
//   snrMin：訊號品質（SNR，訊號雜訊比）最低門檻，0 = 不過濾；lockCamera：鎖定攝影機曝光/白平衡
//   hrAlgorithm：心率演算法，'pos'
//   upRatio / downRatio：進入放鬆 / 回到專注的門檻（基線的 1.10 倍 / 1.05 倍）
//   relaxMin/Max、focusMin/Max：放鬆與專注模式的 Δf 範圍（Hz）
//   loopIntervalSec：閉環多久更新一次（秒）；rampSec：Δf 改變時花幾秒慢慢滑過去
//   carrierHz：雙耳節拍的載波頻率（左右耳基本音高，Hz）
//   toneDb / noiseDb / musicDb：節拍音、背景雜訊、音樂的音量（dB，分貝，負越多越小聲）
//   masterVolume：總音量（0~1）
//   musicMode：'ai' = 優先用 Lyria AI 即時音樂
//   musicPrompt / musicCalmPrompt / musicFocusPrompt：給 AI 音樂的文字描述（整體 / 放鬆 / 專注）
//   musicBpm：音樂速度（每分鐘幾拍）；musicDensity、musicBrightness：音符密度、明亮度（閉環關閉時用的固定值）
//   musicBackendUrl、musicAccessCode：音樂後端網址與存取密碼（空 = 用預設）
//   musicAdaptive：音樂是否跟著閉環調整；musicBpmFromHr：音樂速度改用「基線心率 × 0.9」（限 60–80）
//   musicScale：音階（C 大調 / A 小調）；musicGuidance：AI 有多嚴格遵守文字描述
//   musicMono：音樂轉成單聲道（避免干擾左右耳不同的節拍音）
//   musicCarveDb：在音樂中把節拍音附近的頻率壓低幾 dB，讓節拍音更清楚
export const SETTINGS = {
  restSec: 30,           // 基線休息時間 = 原專案「示範模式」的長度（demoRestSec）
  windowSec: 10, snrMin: 0, lockCamera: true, hrAlgorithm: 'pos',
  upRatio: 1.10, downRatio: 1.05,
  relaxMin: 6, relaxMax: 10, focusMin: 14, focusMax: 20,
  loopIntervalSec: 5, rampSec: 10,
  carrierHz: 200, toneDb: -20, noiseDb: -30, masterVolume: 0.6,
  musicMode: 'ai',
  musicPrompt: 'Calm ambient music with soft piano and warm synth pads, slow and gentle, relaxing, no drums',
  musicBpm: 70, musicDensity: 0.3, musicBrightness: 0.4, musicDb: -14,
  musicBackendUrl: '', musicAccessCode: '',
  musicAdaptive: true,
  musicCalmPrompt: 'Very slow and sparse, soft sustained warm pads, gentle, deeply relaxing, peaceful',
  musicFocusPrompt: 'Steady gentle pulse, clear light piano, flowing and bright, attentive, focused',
  musicBpmFromHr: true, musicScale: 'C_MAJOR_A_MINOR', musicGuidance: 3.5,
  musicMono: true, musicCarveDb: -9,
};
// 把上面的設定複製進共用的 app.settings，讓 music.js 讀得到（例如後端網址、存取密碼）
Object.assign(app.settings, SETTINGS);

// ---------- 心率 ----------
// engine：心率引擎（RppgEngine）。一開始是 null，第一次開攝影機時才建立，之後重複使用同一個。
let engine = null;

// engineVideo：取得（或建立）給心率引擎專用的 <video> 元素。
// 原因：主頁面切換畫面時會重畫 #app 裡的內容，裡面的 <video> 會被刪掉，
// 所以引擎要一個永遠留在頁面上的 <video>，放在 #app 外面、做得很小又看不見（2x2 像素、透明）。
// 畫面上看得到的攝影機小視窗，播放的是同一個影像串流。
// 輸出：那個 <video> 元素。
function engineVideo() {
  let v = document.getElementById('rppgVideo');
  // 頁面上還沒有 → 建立一個：靜音、在頁面內播放（iPhone 需要 playsInline）、自動播放，
  // 並設成 aria-hidden，讓螢幕閱讀器忽略它
  if (!v) {
    v = Object.assign(document.createElement('video'), { id: 'rppgVideo', muted: true, playsInline: true, autoplay: true });
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
  }
  return v;
}

/** 打開攝影機（1280x720、每秒 30 張、鎖定曝光）並開始用 POS 算心率。回傳 MediaStream（攝影機影像串流）。 */
// 主頁面拿到回傳的串流後，可以把它接到畫面上的攝影機小視窗。
export async function startCamera() {
  if (!engine) engine = new RppgEngine(engineVideo());
  const s = SETTINGS;
  await engine.start({ windowSec: s.windowSec, snrMin: s.snrMin, lockCamera: s.lockCamera, algorithm: s.hrAlgorithm });
  return engine.stream;
}

// stopCamera：關掉攝影機並停止心率偵測（還沒開過就什麼都不做）。
export function stopCamera() {
  if (engine) engine.stop();
}

/** 訂閱心率結果：每秒呼叫一次 fn({ hr, snr, face, ... })；訊號太弱時 hr 是 null。回傳一個「取消訂閱」的函式。 */
// hr = 心率（bpm）；snr = 訊號品質；face = 有沒有偵測到臉。
// 如果引擎還沒建立，回傳一個什麼都不做的取消函式，讓呼叫端不用另外判斷。
export function onEstimate(fn) {
  return engine ? engine.on('estimate', fn) : () => {};
}

// ---------- 閉環音樂 ----------
// audio：整個頁面共用的一個聲音引擎
const audio = new AudioEngine();
let backendState = null;   // 隊友後端的狀態 { lyria, library, stems, ... }；連不上或後端在睡覺時是 null
// stemsCache：預錄音軌（stems）的載入結果快取，只下載一次
let stemsCache = null;
let ctl = null;            // 目前正在播放的那一段音樂的控制資料（沒在播放時是 null）

/**
 * 面試頁一打開就會呼叫（不需要使用者點擊）：先檢查後端狀態，並預先下載網站內建的音軌，
 * 讓使用者按下接受提示時，音樂可以很快開始。
 */
// 沒有輸出（只是把結果存在 backendState，以及讓瀏覽器快取音檔）。
export async function prepareMusic() {
  // Render 的免費主機閒置 15 分鐘就會睡著，叫醒大約要 1 分鐘，所以這裡最多等 90 秒：
  // 等候室和前幾題回答的時間，足夠讓它在音樂提示出現前醒過來。
  backendState = await music.health(90000);
  // 讀取 music/stems.json（記錄內建音軌的檔名），再把「放鬆版」和「專注版」兩個音檔先抓下來，
  // 只是為了讓瀏覽器存進快取；失敗了也沒關係（.catch 直接忽略）
  fetch(new URL('../music/stems.json', import.meta.url)).then((r) => r.json()).then((set) => {
    for (const f of [set.calm, set.focus]) fetch(new URL('../music/' + f, import.meta.url)).catch(() => {});
  }).catch(() => {});
}

// getStems：載入預先生成的 AI 音樂素材（放鬆版 + 專注版）。
// 第一次呼叫才真的去下載解碼，之後都回傳同一個 Promise（快取），不會重複下載。
// 輸出：Promise，結果是 { calm, focus, set } 或 null（找不到素材）。
function getStems() {
  if (!stemsCache) stemsCache = music.loadStems(audio.ctx).then((x) => x || null);
  return stemsCache;
}

// fallbackMusic：最後的備援音樂。
// 後端音樂庫有歌（library > 0）就拿最新一首；否則用瀏覽器自己合成一段離線環境音樂。
// 輸出：{ buffer: 音訊資料 AudioBuffer, info: { source: 來源, label: 顯示名稱 } }
async function fallbackMusic() {
  if (backendState && backendState.library > 0) {
    const t = await music.libraryTrack(audio.ctx);
    if (t) return { buffer: t.buffer, info: { source: 'library', label: t.label } };
  }
  return { buffer: await audio.renderAmbient(), info: { source: 'offline', label: 'offline' } };
}

/**
 * 開始隊友實驗中的「條件 A」（雙耳節拍音 + 音樂，兩者都跟著閉環調整）。
 * 必須在使用者「點擊」的事件裡呼叫（瀏覽器規定：使用者操作過之後才能播放聲音）。
 *   baseline：等候室量到的靜息心率（量不到時是 null）
 *   hr：      最新的心率（不知道時是 null）
 *   volume：  總音量 0~1（預設用 SETTINGS.masterVolume）
 *   onInfo(info)：音樂來源確定或改變時呼叫（{ source: 'connecting' | 'ai' | 'stems' | 'library' | 'offline', ... }）
 *   onLoop(r)：   每 5 秒呼叫一次，{ mode: 'relax' | 'focus', df, hr }
 */
// 沒有回傳值；播放狀態存在模組變數 ctl 裡，用 stopMusic() 停止。
export async function startMusic({ baseline, hr, volume = SETTINGS.masterVolume, onInfo, onLoop } = {}) {
  await audio.ensure();            // 第一件事就做這個：趁還在「點擊事件」裡時建立/喚醒聲音系統
  // 如果之前有音樂在放，先用 0.3 秒淡出停掉
  stopMusic(0.3);
  const s = SETTINGS;
  const base = Number.isFinite(baseline) ? baseline : 80;   // 沒量到基線時，用隊友專案的預設值 80 bpm
  const loop = new ClosedLoop(s, base);
  // 音樂提示只有在心率偏高時才會出現，所以一開始就從「放鬆」這邊開始，
  // 即使現在沒有心率讀數也一樣（例如沒開攝影機、按示範按鈕時）：
  // 這時假裝心率 = 基線 × (1.10 + 0.05)，剛好高於放鬆門檻。
  const r0 = loop.update(Number.isFinite(hr) ? hr : base * (s.upRatio + 0.05));
  // c：這一段音樂的所有控制資料
  //   loop 閉環控制器；live Lyria 即時音樂連線；steer 每 5 秒用來調整音樂的函式（依音樂來源不同而換）
  //   info 目前音樂來源資訊；timer 每 5 秒的計時器；lastHr 最新心率；off 取消心率訂閱的函式
  //   history 閉環紀錄 [[時間, 模式, Δf, 心率], ...]
  const c = { loop, live: null, steer: () => {}, info: null, timer: 0, lastHr: hr, off: null, history: [] };
  ctl = c;
  // setInfo：更新音樂來源資訊；只有在這段音樂還是「目前這段」時才通知主頁面
  // （ctl === c 的檢查會在很多地方出現：避免舊的、已被停止的音樂流程還在亂更新畫面或播放）
  const setInfo = (info) => { c.info = info; if (ctl === c && onInfo) onInfo(info); };
  // opts：交給聲音引擎的播放參數（載波頻率、節拍音/雜訊音量、總音量、不要粉紅雜訊、要節拍音、
  //       初始 Δf、音樂音量、音樂轉單聲道、在載波附近把音樂壓低幾 dB）
  const opts = {
    carrier: s.carrierHz, toneDb: s.toneDb, noiseDb: s.noiseDb, volume, noise: false,
    tones: true, df: r0.df, musicDb: s.musicDb, musicMono: s.musicMono, musicCarveDb: s.musicCarveDb,
  };
  // a0：初始「喚醒度」（0 = 最放鬆、1 = 最專注），由初始 Δf 換算而來，用來決定放鬆版/專注版音軌的混合比例
  const a0 = music.arousalFromDf(r0.df, s);
  // useStems：改用預錄音軌（stems）。playNow = true 表示現在就在播放途中切換過去（會淡入）；
  // 同時把 steer 換成「依 Δf 調整兩個音軌的交叉淡化比例」
  const useStems = (st, playNow) => {
    if (playNow) audio.playMusicStems({ calm: st.calm, focus: st.focus, a0 });
    c.steer = (r) => audio.setMusicArousal(music.arousalFromDf(r.df, s), s.rampSec);
  };
  // stemsInfo：把音軌資料整理成要通知主頁面的來源資訊（來源、描述文字、速度）
  const stemsInfo = (st) => ({ source: 'stems', label: st.set.prompt, bpm: st.set.bpm });

  // 音樂播放期間，持續訂閱心率，把最新的值記在 c.lastHr，給閉環使用
  c.off = onEstimate((e) => { c.lastHr = e.hr; });
  // tick：閉環的「一拍」，每 5 秒執行一次：
  //   1. 用最新心率更新閉環 → 得到模式與 Δf
  //   2. 讓雙耳節拍的 Δf 在 rampSec 秒內慢慢滑到新值
  //   3. 依音樂來源調整音樂（Lyria 或預錄音軌）
  //   4. 記錄到 history，並通知主頁面
  const tick = () => {
    if (ctl !== c) return;
    const r = c.loop.update(c.lastHr);
    audio.setDeltaF(r.df, s.rampSec);
    c.steer({ ...r, hr: c.lastHr });
    c.history.push([Date.now(), r.mode, r.df, c.lastHr]);
    if (onLoop) onLoop({ ...r, hr: c.lastHr });
  };
  // 先把一開始的結果記錄下來並通知主頁面（不用等第一個 5 秒）
  c.history.push([Date.now(), r0.mode, r0.df, hr]);
  if (onLoop) onLoop({ ...r0, hr });

  // 如果設定為 AI 音樂，而且後端有 Lyria 金鑰 → 用第 1 順位；否則走 else 的備援路線
  if (s.musicMode === 'ai' && backendState && backendState.lyria) {
    // 1. 透過隊友的後端連 Lyria 即時音樂；節拍音現在就開始，音樂收到後才會淡入
    await audio.start({ ...opts, music: { type: 'stream' } });
    setInfo({ source: 'connecting' });
    const live = new music.LiveMusic(audio);
    c.live = live;
    // Lyria 模式的 steer：把 Δf、模式、心率送給後端，由後端換算成音樂參數
    c.steer = (r) => { if (c.live) c.live.steer(r.df, { mode: r.mode, hr: r.hr, ramp: s.rampSec }); };
    // useFallback：Lyria 連線失敗或中途斷線時，改用備援音樂（只會切換一次，c.fellBack 用來記錄）
    //   reason：失敗原因（會一起通知主頁面）
    //   順序：預錄音軌 → 音樂庫 / 離線合成
    //   每次 await 之後都要再檢查 ctl === c 和 audio.playing，因為等待期間使用者可能已經停止音樂
    const useFallback = async (reason) => {
      if (c.fellBack || ctl !== c) return;
      c.fellBack = true;
      c.live = null;
      live.stop();
      c.steer = () => {};
      const st = await getStems();
      if (ctl !== c || !audio.playing) return;
      if (st) { useStems(st, true); setInfo({ ...stemsInfo(st), fallbackReason: reason }); return; }
      const fb = await fallbackMusic();
      if (ctl !== c || !audio.playing) return;
      audio.playMusicBuffer(fb.buffer);
      setInfo({ ...fb.info, fallbackReason: reason });
    };
    // 播放途中斷線 → 用備援
    live.onError = (e) => useFallback(e.message);
    // 開始連線：送出開始訊息（設定、基線、初始 Δf、開啟閉環、標明來自教練網站）。
    // 收到第一段音訊就成功 → 回報來源（後端是測試假資料時標成 'test'，否則 'ai'）；失敗 → 用備援
    live.start(music.lyriaRequest(s, { baseline: base, df: r0.df, adaptive: true, client: 'coach' }))
      .then(() => setInfo({ source: backendState.fake ? 'test' : 'ai', label: s.musicPrompt }))
      .catch((e) => useFallback(e.message));
  } else {
    // 2. 預先生成的音軌（由閉環控制交叉淡化）→ 找不到的話用 3./4. 音樂庫或離線音樂
    const st = await getStems();
    if (ctl !== c) return;
    // 有音軌：直接以 stems 模式開始播放；fallbackReason 說明為什麼沒用 Lyria
    //   （有連到後端但沒金鑰 = 'no_key'；連不到後端 = 'no_backend'）
    if (st) {
      await audio.start({ ...opts, music: { type: 'stems', calm: st.calm, focus: st.focus, a0 } });
      useStems(st, false);
      setInfo({ ...stemsInfo(st), fallbackReason: backendState ? 'no_key' : 'no_backend' });
    } else {
      // 連音軌都沒有：用一段固定的音樂（音樂庫或離線合成）循環播放，音樂本身不跟閉環變化，
      // 但雙耳節拍的 Δf 仍然會由 tick 調整
      const fb = await fallbackMusic();
      if (ctl !== c) return;
      await audio.start({ ...opts, music: { type: 'buffer', buffer: fb.buffer } });
      setInfo({ ...fb.info, fallbackReason: 'no_stems' });
    }
  }
  // 全部準備好之後（而且沒有被中途停止），開始每 loopIntervalSec（5）秒執行一次 tick
  if (ctl === c) c.timer = setInterval(tick, s.loopIntervalSec * 1000);
}

/** 停止音樂和節拍音（在 fadeSec 秒內淡出）。回傳閉環紀錄 [[時間, 模式, Δf, 心率], ...]；本來就沒在播放則回傳 null。 */
export function stopMusic(fadeSec = 2) {
  const c = ctl;
  // 先把 ctl 設成 null：所有還在等待中的舊流程（例如 useFallback）看到 ctl !== c 就會自己放棄
  ctl = null;
  if (!c) return null;
  // 依序：停計時器、取消心率訂閱、關閉 Lyria 連線、聲音淡出停止
  clearInterval(c.timer);
  if (c.off) c.off();
  if (c.live) c.live.stop();
  if (audio.playing) audio.stop(fadeSec);
  return c.history;
}

/** 0..1 */
// setVolume：設定總音量，v 介於 0（靜音）到 1（最大）。
export function setVolume(v) { audio.setVolume(v); }

// isPlaying：目前是否正在播放閉環音樂（有 ctl 就是在播放）。回傳 true / false。
export const isPlaying = () => !!ctl;

// 給開發者在瀏覽器主控台測試用：可以假裝送出一筆心率，例如
//   (await import('./rppg/coach.js')).debug.engine.emit('estimate', { hr: 90, face: true })
// 用 getter（get engine()）是為了每次讀取都拿到「當下」的 engine，而不是載入時的 null。
export const debug = { get engine() { return engine; } };
