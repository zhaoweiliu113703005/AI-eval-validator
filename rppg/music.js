// ============================================================
// 音樂來源（給實驗流程與「AI 音樂後端控制台」用）
//
// 優先順序：
//   1. AI 即時生成：連到 Python 後端的 /ws/music，後端再轉接 Google Lyria RealTime。
//      閉環音樂：每 5 秒把閉環結果（Δf、模式、心率）送給後端，後端換算成 Lyria 的
//      提示詞權重、密度、明亮度並平順過渡（換算規則在 server/music_control.py）。
//   2. 預先生成的 AI 音樂素材：後端事先用 Lyria 錄好「放鬆版」與「專注版」，
//      實驗時在瀏覽器依閉環交叉淡化 → 沒網路也有閉環音樂。
//   3. 音樂庫：後端之前錄下來的 AI 音樂（固定一段，不隨閉環變化）。
//   4. 離線合成：程式自己合成的環境音樂（連後端都沒有時）。
//
// 同一位受試者的兩個音樂條件（A 與 B）要聽「同一段音樂」，才是公平的對照：
// 第一個音樂條件播放時順便錄下來（素材模式則記下交叉淡化的時間表），第二個條件原樣重播。
//
// 在 AI 臨場教練網站中：coach.js 用這個檔案的 health（檢查後端）、loadStems（載入素材）、
// libraryTrack（音樂庫）、arousalFromDf（Δf → 喚醒度）、lyriaRequest（組開始訊息）和 LiveMusic（即時串流）。
// api 物件裡的其他功能是原專案「控制台」頁面用的。
//
// 名詞：
//   WebSocket：瀏覽器和伺服器之間「一直開著」的雙向連線，適合持續傳送音訊這種即時資料。
//   Promise / async / await：處理「要等一下才有結果」的工作（例如網路請求）的寫法。
// ============================================================

import { app } from './app.js';
import { DEPLOY } from './config.js';

// TIMEOUT_MS：連 AI 即時音樂時，最多等 10 秒收到第一段音訊，超過就算失敗
const TIMEOUT_MS = 10000;
// clamp：把 x 限制在 lo ~ hi 之間
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** 網頁是不是在自己電腦上開的（localhost） */
// 輸出：true / false（看網址的主機名稱是不是本機）
export function isLocalPage() {
  return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
}

/**
 * 後端網址：
 *   1. 設定頁有填 → 用設定頁的
 *   2. 在自己電腦上開 → 跟網頁同一個（Python 後端同時提供網頁）
 *   3. 在 Vercel 上開 → js/config.js 寫的 Render 網址
 */
// （AI 臨場教練網站：config.js 的 backendUrl 是空的 → 用網站自己的網址，由 Cloudflare Worker 轉送到 Render）
// 輸出：後端網址字串，結尾不含斜線（.replace(/\/+$/, '') 會去掉結尾的 /）
export function backendBase() {
  const u = ((app.settings && app.settings.musicBackendUrl) || '').trim().replace(/\/+$/, '');
  if (u) return u;
  if (isLocalPage() || !DEPLOY.backendUrl) return location.origin;
  return DEPLOY.backendUrl.replace(/\/+$/, '');
}

/** 雲端後端的展示密碼（只存在這台電腦的瀏覽器裡，送給後端檢查） */
function accessCode() {
  return (app.settings && app.settings.musicAccessCode) || '';
}

// withTimeout：幫一個 Promise 加上時間限制。
// 用 Promise.race 讓「原本的工作」和「ms 毫秒後丟出 timeout 錯誤」賽跑，誰先完成就用誰的結果。
// 輸入：promise、ms 毫秒；輸出：新的 Promise（超時會失敗，錯誤訊息 'timeout'）
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

// getJson：對後端發出 GET 請求並解析 JSON。
// 輸入：path 路徑（例如 '/api/health'）、ms 最多等幾毫秒；輸出：解析好的 JSON 物件。
// cache: 'no-store' = 不使用瀏覽器快取，每次都拿最新狀態；HTTP 狀態碼不是 2xx 就丟出錯誤
async function getJson(path, ms = 3000) {
  const r = await withTimeout(fetch(backendBase() + path, { cache: 'no-store' }), ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// postJson：對後端發出 POST 請求，把 body 轉成 JSON 送出，再解析回應的 JSON。
// 輸入：path 路徑、body 要送的資料、ms 最多等幾毫秒（預設 30 秒）；輸出：回應的 JSON 物件。
async function postJson(path, body, ms = 30000) {
  const r = await withTimeout(fetch(backendBase() + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  }), ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/**
 * 查詢後端狀態：{ ok, lyria（有沒有金鑰）, library（音樂庫幾首）, stems（素材幾組）, cloud }；連不上回傳 null
 * ms：等多久。Render 免費主機閒置 15 分鐘會睡著，叫醒要約 1 分鐘 → 控制台與首頁用長一點的時間「叫醒」它
 */
export async function health(ms = 2500) {
  try {
    const j = await getJson('/api/health', ms);
    return j && j.ok ? j : null;
  } catch (e) {
    return null;
  }
}

/** 後端 API（控制台用） */
// 每個欄位都是一個呼叫後端的小函式：
//   config 讀後端設定；setKey 設定 Lyria 金鑰；checkCode 檢查存取密碼；test 試播 AI 音樂
//   monitor 讀取後端的即時監控紀錄（after = 只要這個編號之後的）
//   stems / makeStems / cancelStems 查詢 / 產生 / 取消預先生成的素材
//   library 查詢音樂庫（coach.js 透過 libraryTrack 用到）
export const api = {
  config: () => getJson('/api/config'),
  setKey: (key) => postJson('/api/config/key', { key }),
  checkCode: (code) => postJson('/api/code/check', { code }, 15000),
  test: () => postJson('/api/music/test', { code: accessCode() }, 50000),
  monitor: (after) => getJson('/api/monitor?after=' + (after || 0), 4000),
  stems: () => getJson('/api/music/stems'),
  makeStems: (body) => postJson('/api/music/stems', { ...body, code: accessCode() }),
  cancelStems: () => postJson('/api/music/stems/cancel', {}),
  library: () => getJson('/api/music/library'),
};

// fileUrl：組出後端某個音樂檔的下載網址。
// encodeURIComponent 會把檔名裡的特殊字元（空白、中文等）轉成網址可用的格式。
export function fileUrl(name) {
  return backendBase() + '/api/music/file/' + encodeURIComponent(name);
}

// decodeFile：從後端下載音樂檔（最多等 30 秒），再用 AudioContext 解碼成 AudioBuffer（可直接播放的音訊資料）。
// 輸入：ctx = AudioContext、name = 檔名；輸出：AudioBuffer
async function decodeFile(ctx, name) {
  const r = await withTimeout(fetch(fileUrl(name)), 30000);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return ctx.decodeAudioData(await r.arrayBuffer());
}

/** 從音樂庫拿最新的一首（AudioBuffer）；沒有就回傳 null */
// 實際回傳 { buffer, label }：label = 這首歌的提示詞（沒有就用檔名），任何錯誤都回傳 null
export async function libraryTrack(ctx) {
  try {
    const j = await api.library();
    const t = j.tracks && j.tracks[0];
    if (!t) return null;
    return { buffer: await decodeFile(ctx, t.file), label: t.prompt || t.file };
  } catch (e) {
    return null;
  }
}

/**
 * 載入最新一組預先生成的 AI 音樂素材 → { calm, focus, set }；沒有就回傳 null
 * 先問後端；後端沒有（或連不到、在睡覺）就用網站內建的那一組（music/ 資料夾，放上 Vercel 的版本）
 */
// 輸入：ctx = AudioContext、setId = 指定要哪一組（不給就拿最新的第一組）
export async function loadStems(ctx, setId) {
  try {
    const j = await api.stems();
    const set = setId ? (j.sets || []).find((x) => x.id === setId) : (j.sets || [])[0];
    // 找到了：同時下載並解碼放鬆版和專注版（Promise.all = 兩件事一起做，都完成才繼續）
    if (set) {
      const [calm, focus] = await Promise.all([decodeFile(ctx, set.calm), decodeFile(ctx, set.focus)]);
      return { calm, focus, set };
    }
  } catch (e) {
    console.warn('後端的 AI 音樂素材載入失敗，改用網站內建素材', e);
  }
  return builtinStems(ctx);
}

/** 網站內建的 AI 音樂素材（music/stems.json），不需要後端 */
// 輸出：{ calm, focus, set }（set 會多一個 builtin: true 標記），失敗就回傳 null
// import.meta.url = 這個 JS 檔本身的網址，用它算出 ../music/ 資料夾的位置，不管網站放在哪個網址都找得到
async function builtinStems(ctx) {
  try {
    const base = new URL('../music/', import.meta.url);
    const r = await withTimeout(fetch(new URL('stems.json', base), { cache: 'no-store' }), 5000);
    if (!r.ok) return null;
    const set = await r.json();
    // load：下載一個音檔（最多等 60 秒，檔案較大）並解碼成 AudioBuffer
    const load = async (name) => ctx.decodeAudioData(await (await withTimeout(fetch(new URL(name, base)), 60000)).arrayBuffer());
    const [calm, focus] = await Promise.all([load(set.calm), load(set.focus)]);
    return { calm, focus, set: { ...set, builtin: true } };
  } catch (e) {
    return null;
  }
}

/**
 * Δf → 喚醒度 a（0 = 最放鬆、1 = 最專注）
 * a = (Δf − 放鬆區最低) ÷ (專注區最高 − 放鬆區最低)；後端 music_control.py 用同一條公式
 */
// 以預設值為例：Δf = 6 Hz → 0、Δf = 20 Hz → 1、Δf = 10 Hz → 約 0.29。
// Δf 不是數字或設定不合理時回傳 0.4（偏放鬆的中間值）；結果限制在 0~1。
export function arousalFromDf(df, s) {
  const lo = s.relaxMin, hi = s.focusMax;
  if (!Number.isFinite(df) || hi <= lo) return 0.4;
  return clamp((df - lo) / (hi - lo), 0, 1);
}

/** 音樂速度：勾選「依靜息心率」時 = 靜息心率 × 0.9（限制 60–80 BPM），否則用設定值 */
export function musicBpm(s, baseline) {
  if (s.musicBpmFromHr && Number.isFinite(baseline) && baseline > 0) return clamp(Math.round(baseline * 0.9), 60, 80);
  return s.musicBpm;
}

/** 給後端的閉環音樂換算設定 */
// 輸出：{ enabled: 是否啟用閉環（沒指定就看 musicAdaptive）, calm/focus: 放鬆/專注的提示詞,
//         df_lo/df_hi: Δf 的最低與最高（後端用來把 Δf 換成喚醒度）}
export function steerSpec(s, enabled) {
  return {
    enabled: enabled ?? s.musicAdaptive !== false,
    calm: s.musicCalmPrompt, focus: s.musicFocusPrompt,
    df_lo: s.relaxMin, df_hi: s.focusMax,
  };
}

/** 整段音樂固定的設定（速度、調性、引導強度）＋閉環關閉時用的固定密度與明亮度 */
// 輸入：s 設定、bpm 速度。輸出給 Lyria 的設定：bpm 速度、scale 調性、guidance 遵守提示詞的程度、
// mute_drums 關掉鼓（放鬆用）、mute_bass 不關貝斯、density 音符密度、brightness 明亮度。
export function musicConfig(s, bpm) {
  return {
    bpm, scale: s.musicScale || 'C_MAJOR_A_MINOR', guidance: s.musicGuidance ?? 3.5,
    mute_drums: true, mute_bass: false, density: s.musicDensity, brightness: s.musicBrightness,
  };
}

/** 由設定組出要送給後端的開始訊息 */
// 輸入：s 設定；opts 可選參數：prompt 提示詞、client 呼叫者（coach.js 傳 'coach'）、record 是否存進音樂庫、
//       adaptive 是否開閉環、bpm、baseline 基線心率、df 初始 Δf、arousal 初始喚醒度
// 輸出：一個物件，LiveMusic.start 會把它加上 type: 'start' 後送給後端
export function lyriaRequest(s, opts = {}) {
  const prompt = opts.prompt || s.musicPrompt;
  return {
    client: opts.client || 'experiment',
    code: accessCode(),
    record: opts.record ?? (opts.client || 'experiment') === 'experiment',   // 只有實驗的音樂存進音樂庫
    prompt,
    prompts: [{ text: prompt, weight: 1 }],     // 舊版後端相容
    steer: steerSpec(s, opts.adaptive),
    config: musicConfig(s, opts.bpm ?? musicBpm(s, opts.baseline)),
    df: Number.isFinite(opts.df) ? opts.df : null,
    arousal: Number.isFinite(opts.arousal) ? opts.arousal : null,
  };
}

/**
 * 即時 AI 音樂串流
 * live.start() 成功（收到第一段音訊）才 resolve；失敗會 reject，呼叫端改用備援
 */
// 使用方式：new LiveMusic(audioEngine) → start(請求) → 播放中用 steer() 送閉環指令 → stop()
export class LiveMusic {
  // 輸入：audio = AudioEngine，收到的音訊會交給它的 pushMusicPcm 播放
  //   ws：WebSocket 連線；saved：後端存進音樂庫的檔名
  constructor(audio) {
    this.audio = audio;
    this.ws = null;
    this.saved = null;
    this.ready = null;       // 後端回報的連線資訊 { apiVersion, bpm, scale }
    this.steerState = null;  // 後端目前送給 Lyria 的參數 { a, target, prompts, config }
    this.onError = null;     // 播放途中斷線時呼叫（讓實驗流程改用備援，不會突然沒聲音）
    this.onSteer = null;     // 後端每調整一步就呼叫
    this.lastError = null;   // { code, message }
  }

  // start：連線到後端的 /ws/music 並開始串流。
  // 輸入：req = lyriaRequest() 組好的開始訊息；輸出：Promise（收到第一段音訊 → 成功；出錯/逾時 → 失敗）
  start(req) {
    return new Promise((resolve, reject) => {
      // 把 http:// 換成 ws://（https:// 換成 wss://），得到 WebSocket 網址
      const url = backendBase().replace(/^http/, 'ws') + '/ws/music';
      let gotAudio = false;
      // settled：這個 Promise 是否已經有結果（成功或失敗只能決定一次）
      let settled = false;
      // done：只在第一次呼叫時生效，並取消逾時計時器
      const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      // 10 秒內沒收到音訊 → 失敗並關閉連線
      const timer = setTimeout(() => { done(reject, new Error('timeout')); this.stop(); }, TIMEOUT_MS);
      let ws;
      try { ws = new WebSocket(url); } catch (e) { done(reject, e); return; }
      // 二進位資料（音訊）用 ArrayBuffer 格式接收
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      // 連線建立後，送出開始訊息
      ws.onopen = () => ws.send(JSON.stringify({ type: 'start', ...req }));
      // 收到訊息：不是文字 = 音訊資料 → 交給聲音引擎播放（第一段到達時 Promise 成功）；
      // 是文字 = JSON 控制訊息，依 type 分別處理：
      //   error 錯誤、ready 連線資訊、format 音訊格式、steer 後端目前的調整狀態、
      //   saved 已存進音樂庫、filtered Lyria 因內容規則擋下某個提示詞
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') {
          this.audio.pushMusicPcm(ev.data);
          if (!gotAudio) { gotAudio = true; done(resolve, true); }
          return;
        }
        let m = {};
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === 'error') {
          this.lastError = { code: m.code || 'error', message: m.message || '' };
          const err = new Error(m.code || 'error');
          err.hint = m.message;
          done(reject, err);
        }
        if (m.type === 'ready') this.ready = m;
        if (m.type === 'format') this.audio.musicFormat = { rate: m.rate || 48000, channels: m.channels || 2 };
        if (m.type === 'steer') { this.steerState = m; if (this.onSteer) this.onSteer(m); }
        if (m.type === 'saved') this.saved = m.file;
        if (m.type === 'filtered') console.warn('Lyria 擋下提示詞：', m.text);
      };
      // 連線錯誤 → 失敗。連線關閉 → 如果還沒成功就算失敗；
      // 如果已經在播放中（gotAudio）而且這還是目前的連線（不是我們自己呼叫 stop 關掉的），就呼叫 onError 讓呼叫端改用備援
      ws.onerror = () => done(reject, new Error('ws_error'));
      ws.onclose = () => {
        done(reject, new Error('closed'));
        if (gotAudio && this.ws === ws && this.onError) this.onError(new Error((this.lastError && this.lastError.code) || 'closed'));
      };
    });
  }

  /** 閉環指令：把這次的 Δf、模式、心率送給後端（後端換算後平順地調整音樂） */
  steer(df, { mode, hr, ramp = 10 } = {}) {
    this.send({ type: 'loop', df, mode, hr: Number.isFinite(hr) ? hr : null, ramp });
  }

  /** 直接指定喚醒度 0–1（控制台試玩） */
  setArousal(value, ramp = 4) {
    this.send({ type: 'arousal', value, ramp });
  }

  /** 播放中換風格（Lyria 會平順過渡） */
  setPrompts(prompts) {
    this.send({ type: 'prompts', prompts });
  }

  // send：把物件轉成 JSON 文字送給後端；只有連線是「已開啟」狀態（readyState === 1）才送
  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  // stop：結束串流。先把 this.ws 設成 null（這樣 onclose 不會誤以為是意外斷線），
  // 送出 stop 訊息讓後端好好收尾，1.5 秒後再關閉連線。
  stop() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'stop' })); } catch (e) { /* 已關閉 */ }
    setTimeout(() => { try { ws.close(); } catch (e) { /* 已關閉 */ } }, 1500);
  }
}
