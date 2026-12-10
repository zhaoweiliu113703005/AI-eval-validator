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
//     Promise 像一張「取餐號碼牌」：現在先拿到號碼牌，餐點（結果）好了才通知你。
//     async function 裡可以寫 await，意思是「在這裡等 Promise 有結果再往下執行」，
//     等待的時候網頁不會卡住，畫面和聲音照常運作。
//   AudioContext：瀏覽器內建的「聲音工廠」，所有播放、混音、淡入淡出都要透過它。
//   AudioBuffer：已經解碼好、放在記憶體裡、可以直接播放的一段聲音。
//   PCM：最原始的數位聲音格式，就是一連串「每個瞬間的音量數字」。
//   Δf（delta f）：閉環演算法算出來的「頻率差」，數字越大代表越需要專注 / 越不放鬆。
//   喚醒度（arousal）：0 = 很放鬆、1 = 很興奮專注，音樂會依這個數字調整。
//   Lyria RealTime：Google 的即時 AI 音樂生成模型，可以一邊播放一邊改風格。
//
// 這個檔案的閱讀順序建議：
//   backendBase（後端在哪）→ getJson / postJson（怎麼跟後端講話）→ health（後端活著嗎）
//   → loadStems / libraryTrack（備援音樂）→ arousalFromDf / lyriaRequest（閉環參數）
//   → LiveMusic 類別（真正的即時串流）。
// ============================================================

// app：全網站共用的狀態物件（裡面有使用者的設定 app.settings）
import { app } from './app.js';
// DEPLOY：部署設定（例如雲端後端的網址 DEPLOY.backendUrl）
import { DEPLOY } from './config.js';

// TIMEOUT_MS：連 AI 即時音樂時，最多等 10 秒收到第一段音訊，超過就算失敗
// （10000 毫秒 = 10 秒；太短容易誤判失敗，太長使用者要等很久才切到備援音樂）
const TIMEOUT_MS = 10000;
// clamp：把 x 限制在 lo ~ hi 之間
// 例：clamp(1.3, 0, 1) = 1、clamp(-2, 0, 1) = 0、clamp(0.5, 0, 1) = 0.5
// 呼叫者：arousalFromDf()、musicBpm()。
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** 網頁是不是在自己電腦上開的（localhost） */
// 輸出：true / false（看網址的主機名稱是不是本機）
// 呼叫者：backendBase()（決定後端網址），也可能被控制台頁面用來顯示提示。
// 三個名稱都代表「這台電腦自己」：localhost、IPv4 的 127.0.0.1、IPv6 的 [::1]。
export function isLocalPage() {
  // .includes(x)：陣列裡有沒有 x，有就回傳 true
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
// 呼叫者：getJson、postJson、fileUrl、LiveMusic.start ── 所有要連後端的地方都先問它。
export function backendBase() {
  // (A && B) || ''：有設定物件且有填網址就用它，否則用空字串；.trim() 去掉前後空白。
  // /\/+$/ 是「正規表達式」：\/ 代表斜線、+ 代表一個以上、$ 代表字串結尾 → 「結尾的一串斜線」
  const u = ((app.settings && app.settings.musicBackendUrl) || '').trim().replace(/\/+$/, '');
  // 規則 1：設定頁有填網址 → 直接用
  if (u) return u;
  // 規則 2：本機開啟，或 config.js 沒寫雲端網址 → 用網頁自己的網址（location.origin，例如 https://xxx.com）
  if (isLocalPage() || !DEPLOY.backendUrl) return location.origin;
  // 規則 3：其他情況 → 用 config.js 寫好的雲端後端網址
  return DEPLOY.backendUrl.replace(/\/+$/, '');
}

/** 雲端後端的展示密碼（只存在這台電腦的瀏覽器裡，送給後端檢查） */
// 輸入：無；回傳：密碼字串（沒設定就是空字串 ''）。
// 呼叫者：api.test、api.makeStems、lyriaRequest ── 需要用到後端 AI 額度的請求都要附上。
function accessCode() {
  return (app.settings && app.settings.musicAccessCode) || '';
}

// withTimeout：幫一個 Promise 加上時間限制。
// 用 Promise.race 讓「原本的工作」和「ms 毫秒後丟出 timeout 錯誤」賽跑，誰先完成就用誰的結果。
// 輸入：promise、ms 毫秒；輸出：新的 Promise（超時會失敗，錯誤訊息 'timeout'）
// 呼叫者：getJson、postJson、decodeFile、builtinStems。
// 為什麼需要：fetch 本身沒有「最多等幾秒」的設定，後端睡著時可能等非常久，網頁會一直卡在「載入中」。
function withTimeout(promise, ms) {
  // new Promise((_, rej) => ...)：建立一個「只會失敗」的 Promise；
  //   第一個參數 _（成功用的函式）用不到，所以取名為底線；ms 毫秒後呼叫 rej 讓它失敗。
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

// getJson：對後端發出 GET 請求並解析 JSON。
// 輸入：path 路徑（例如 '/api/health'）、ms 最多等幾毫秒；輸出：解析好的 JSON 物件。
// cache: 'no-store' = 不使用瀏覽器快取，每次都拿最新狀態；HTTP 狀態碼不是 2xx 就丟出錯誤
// 呼叫者：health() 和 api 物件裡的 GET 類功能（config、monitor、stems、library）。
async function getJson(path, ms = 3000) {
  // await：等到伺服器回應（或逾時）才往下走；r 是「回應物件」，還不是資料本身
  const r = await withTimeout(fetch(backendBase() + path, { cache: 'no-store' }), ms);
  // r.ok 是 true 代表狀態碼 200~299（成功）；例如 404 找不到、500 伺服器錯誤都會丟出錯誤
  // throw 會中斷函式，錯誤交給呼叫者的 try...catch 處理
  if (!r.ok) throw new Error('HTTP ' + r.status);
  // r.json() 也是 Promise：讀完回應內容並把 JSON 文字轉成物件
  return r.json();
}

// postJson：對後端發出 POST 請求，把 body 轉成 JSON 送出，再解析回應的 JSON。
// 輸入：path 路徑、body 要送的資料、ms 最多等幾毫秒（預設 30 秒）；輸出：回應的 JSON 物件。
// 呼叫者：api 物件裡的 POST 類功能（setKey、checkCode、test、makeStems、cancelStems）。
// 預設等比較久（30 秒），因為像「試播 AI 音樂」要等後端真的去產生音樂。
async function postJson(path, body, ms = 30000) {
  // fetch 的第二個參數：method 用 POST、標頭說明內容是 JSON、body 是 JSON 文字
  // （JSON.stringify 把物件轉成文字；body 沒給時用空物件 {}）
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
// 呼叫者：coach.js（開始練習前判斷要用 AI 即時音樂還是備援音樂），以及控制台頁面。
// 預設只等 2.5 秒：後端沒回應就快點放棄，改用備援，不要讓使用者乾等。
export async function health(ms = 2500) {
  // try...catch：try 裡面任何一步出錯（連不上、逾時、不是 JSON），都會跳到 catch
  try {
    const j = await getJson('/api/health', ms);
    // 三元運算子：後端有回 ok: true 才回傳整份資料，否則回傳 null
    return j && j.ok ? j : null;
  } catch (e) {
    // 出錯不往外丟，而是回傳 null，呼叫者只要判斷「有沒有」就好
    return null;
  }
}

/** 後端 API（控制台用） */
// 每個欄位都是一個呼叫後端的小函式：
//   config 讀後端設定；setKey 設定 Lyria 金鑰；checkCode 檢查存取密碼；test 試播 AI 音樂
//   monitor 讀取後端的即時監控紀錄（after = 只要這個編號之後的）
//   stems / makeStems / cancelStems 查詢 / 產生 / 取消預先生成的素材
//   library 查詢音樂庫（coach.js 透過 libraryTrack 用到）
// 寫法說明：config: () => getJson(...) 代表「config 是一個函式，呼叫時才去發請求」，
//   所以 api.config() 才會真的連線，單純寫 api.config 不會。
// 第三個數字（15000、50000、4000）是這個請求最多等幾毫秒，依工作需要多久而定。
// { ...body, code: ... }：「展開運算子」，把 body 的所有欄位複製一份，再加上 code 欄位。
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
// 例：檔名「my song.wav」→ 「my%20song.wav」（空白變成 %20）。
// 輸入：name 檔名；回傳：完整網址字串。呼叫者：decodeFile()，以及控制台的下載連結。
export function fileUrl(name) {
  return backendBase() + '/api/music/file/' + encodeURIComponent(name);
}

// decodeFile：從後端下載音樂檔（最多等 30 秒），再用 AudioContext 解碼成 AudioBuffer（可直接播放的音訊資料）。
// 輸入：ctx = AudioContext、name = 檔名；輸出：AudioBuffer
// 呼叫者：libraryTrack()、loadStems()。
async function decodeFile(ctx, name) {
  // 下載檔案（音檔較大，所以給 30 秒）
  const r = await withTimeout(fetch(fileUrl(name)), 30000);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  // r.arrayBuffer()：把檔案讀成「原始位元組」；decodeAudioData 再把 wav/mp3 等格式解成可播放的聲音
  return ctx.decodeAudioData(await r.arrayBuffer());
}

/** 從音樂庫拿最新的一首（AudioBuffer）；沒有就回傳 null */
// 實際回傳 { buffer, label }：label = 這首歌的提示詞（沒有就用檔名），任何錯誤都回傳 null
// 輸入：ctx = AudioContext（用來解碼）。
// 呼叫者：coach.js ── 當 AI 即時音樂和預先生成的素材都不能用時，改播音樂庫裡的一首（備援第 3 順位）。
export async function libraryTrack(ctx) {
  try {
    const j = await api.library();
    // j.tracks && j.tracks[0]：先確定 tracks 存在，再拿第一首（後端把最新的排在最前面）
    const t = j.tracks && j.tracks[0];
    // 音樂庫是空的 → 沒東西可播
    if (!t) return null;
    // 下載並解碼這首歌；label 用 || 寫法：有提示詞用提示詞，沒有就用檔名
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
// 呼叫者：coach.js ── AI 即時音樂連不上時的第 2 順位備援。
// 「素材（stems）」的用法：放鬆版和專注版同時播放，依心率調整兩者的音量比例（交叉淡化），
//   這樣即使沒有網路，音樂還是會隨心率「變得更放鬆」。
export async function loadStems(ctx, setId) {
  try {
    const j = await api.stems();
    // 有指定 setId → 用 find 找出 id 相同的那組；沒指定 → 拿第一組（最新的）。
    // (j.sets || [])：後端沒回 sets 時用空陣列，避免對 undefined 呼叫 find 而出錯
    const set = setId ? (j.sets || []).find((x) => x.id === setId) : (j.sets || [])[0];
    // 找到了：同時下載並解碼放鬆版和專注版（Promise.all = 兩件事一起做，都完成才繼續）
    if (set) {
      // const [calm, focus] = ...：陣列解構，把結果陣列的第 0、1 個分別取名為 calm、focus
      const [calm, focus] = await Promise.all([decodeFile(ctx, set.calm), decodeFile(ctx, set.focus)]);
      return { calm, focus, set };
    }
  } catch (e) {
    // 出錯只在開發者主控台留下警告，不中斷程式，接著改用內建素材
    console.warn('後端的 AI 音樂素材載入失敗，改用網站內建素材', e);
  }
  // 走到這裡代表：後端沒有素材、或連線出錯 → 改用網站內建的那一組
  return builtinStems(ctx);
}

/** 網站內建的 AI 音樂素材（music/stems.json），不需要後端 */
// 輸出：{ calm, focus, set }（set 會多一個 builtin: true 標記），失敗就回傳 null
// import.meta.url = 這個 JS 檔本身的網址，用它算出 ../music/ 資料夾的位置，不管網站放在哪個網址都找得到
// 呼叫者：loadStems()（後端拿不到素材時）。
async function builtinStems(ctx) {
  try {
    // new URL(相對路徑, 基準網址)：用「這個 JS 檔的位置」當基準，算出 music/ 資料夾的完整網址
    const base = new URL('../music/', import.meta.url);
    // 先讀 stems.json（素材清單，記錄放鬆版、專注版的檔名），只等 5 秒
    const r = await withTimeout(fetch(new URL('stems.json', base), { cache: 'no-store' }), 5000);
    if (!r.ok) return null;
    const set = await r.json();
    // 下面一行有兩個 await：先等下載完成（fetch），再等讀成位元組（arrayBuffer），最後交給 decodeAudioData 解碼
    // load：下載一個音檔（最多等 60 秒，檔案較大）並解碼成 AudioBuffer
    const load = async (name) => ctx.decodeAudioData(await (await withTimeout(fetch(new URL(name, base)), 60000)).arrayBuffer());
    // 兩個音檔同時下載，比一個一個下載快
    const [calm, focus] = await Promise.all([load(set.calm), load(set.focus)]);
    // { ...set, builtin: true }：複製 set 的所有欄位，再加上 builtin 標記，讓畫面知道「這是內建版」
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
// 輸入：df = 閉環算出的 Δf（Hz）、s = 使用者設定（裡面有 relaxMin、focusMax）。
// 回傳：0~1 的喚醒度。呼叫者：coach.js（素材模式時，決定放鬆版 / 專注版交叉淡化的比例）。
// 這是「線性換算」：把 lo~hi 這段範圍，等比例縮放成 0~1。
export function arousalFromDf(df, s) {
  const lo = s.relaxMin, hi = s.focusMax;
  // Number.isFinite：是正常的數字才是 true（NaN、Infinity、undefined 都是 false）
  // hi <= lo 代表設定錯了（範圍是 0 或負的），硬算會除以 0 或得到怪數字
  if (!Number.isFinite(df) || hi <= lo) return 0.4;
  // 例：lo = 6、hi = 20、df = 13 → (13 − 6) ÷ 14 = 0.5
  return clamp((df - lo) / (hi - lo), 0, 1);
}

/** 音樂速度：勾選「依靜息心率」時 = 靜息心率 × 0.9（限制 60–80 BPM），否則用設定值 */
// 輸入：s 設定、baseline 靜息（基線）心率；回傳：音樂速度（每分鐘幾拍）。
// 呼叫者：lyriaRequest()（沒有直接指定 bpm 時）。
// 為什麼 × 0.9：音樂比心跳稍慢一點，人的心跳有機會「跟著慢下來」，幫助放鬆。
// 為什麼限制 60–80：太慢的音樂聽起來拖沓、太快就不放鬆了。Math.round 四捨五入成整數。
export function musicBpm(s, baseline) {
  // 三個條件都成立才用心率計算：有勾選、基線是正常數字、基線大於 0
  if (s.musicBpmFromHr && Number.isFinite(baseline) && baseline > 0) return clamp(Math.round(baseline * 0.9), 60, 80);
  return s.musicBpm;
}

/** 給後端的閉環音樂換算設定 */
// 輸出：{ enabled: 是否啟用閉環（沒指定就看 musicAdaptive）, calm/focus: 放鬆/專注的提示詞,
//         df_lo/df_hi: Δf 的最低與最高（後端用來把 Δf 換成喚醒度）}
// 呼叫者：lyriaRequest()（組進開始訊息的 steer 欄位）。
// ?? 是「空值合併」：enabled 是 null 或 undefined（沒指定）時，才改用右邊的值；
//   右邊 s.musicAdaptive !== false 的意思是「除非設定明確寫 false，否則預設開啟閉環」。
// 欄位名稱用底線（df_lo）是配合 Python 後端的命名習慣。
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
// 呼叫者：lyriaRequest()。
// 'C_MAJOR_A_MINOR' = C 大調 / A 小調（同一組音，沒有升降記號，聽起來平和）；設定沒填時用它。
// guidance 預設 3.5：數字越大越「聽話」照提示詞做，太大可能讓音樂變僵硬。
// 用 ?? 而不是 ||：使用者如果把 guidance 設成 0，|| 會誤以為「沒填」而換成 3.5，?? 不會。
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
// 呼叫者：coach.js（開始播放 AI 即時音樂前）。
export function lyriaRequest(s, opts = {}) {
  // 有指定提示詞就用指定的，否則用設定頁的預設提示詞
  const prompt = opts.prompt || s.musicPrompt;
  // record 那一行：沒指定時，只有 client 是 'experiment'（實驗流程）才存檔，coach.js 傳 'coach' 就不存
  // config 那一行：有直接給 bpm 就用，沒有就呼叫 musicBpm 依基線心率算
  // df / arousal：是正常數字才送，否則送 null（JSON 不能表示 NaN）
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
// 呼叫者：coach.js。class（類別）像一個「藍圖」，new 出來的每個物件都有自己的 ws、saved 等資料。
// 資料流向：後端（Lyria 產生音樂）→ WebSocket 傳來一小段一小段 PCM → audio.pushMusicPcm 排隊播放。
export class LiveMusic {
  // 輸入：audio = AudioEngine，收到的音訊會交給它的 pushMusicPcm 播放
  //   ws：WebSocket 連線；saved：後端存進音樂庫的檔名
  // constructor：new LiveMusic(...) 時自動執行一次，負責設定初始值（一開始都還沒連線，所以多半是 null）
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
  // 呼叫者：coach.js，通常寫成 await live.start(req)，並用 try...catch 接住失敗、改用備援音樂。
  // 為什麼自己 new Promise：WebSocket 是用「事件」（onopen、onmessage…）通知的，
  //   不是 Promise，所以要手動包成 Promise，在適當的事件裡呼叫 resolve（成功）或 reject（失敗）。
  start(req) {
    return new Promise((resolve, reject) => {
      // 把 http:// 換成 ws://（https:// 換成 wss://），得到 WebSocket 網址
      const url = backendBase().replace(/^http/, 'ws') + '/ws/music';
      // /^http/：只換掉「開頭」的 http（^ 代表字串開頭），所以 https 也會變成 wss
      // gotAudio：是否已經收到第一段音訊
      let gotAudio = false;
      // settled：這個 Promise 是否已經有結果（成功或失敗只能決定一次）
      let settled = false;
      // done：只在第一次呼叫時生效，並取消逾時計時器
      // 輸入：fn = resolve 或 reject、v = 要交出去的結果或錯誤。
      // 為什麼需要：成功、錯誤、關閉、逾時都可能發生而且順序不一定，用它保證「只算第一個」。
      const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      // 10 秒內沒收到音訊 → 失敗並關閉連線
      const timer = setTimeout(() => { done(reject, new Error('timeout')); this.stop(); }, TIMEOUT_MS);
      // 註：上面的 timer 雖然寫在 done 下面，但 done 要等之後事件發生才會被呼叫，那時 timer 早已建立好
      let ws;
      // 網址格式錯誤時 new WebSocket 會直接丟錯 → 立刻失敗並結束
      try { ws = new WebSocket(url); } catch (e) { done(reject, e); return; }
      // 二進位資料（音訊）用 ArrayBuffer 格式接收
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      // 連線建立後，送出開始訊息
      // { type: 'start', ...req }：在 req 的所有欄位前面加上 type，讓後端知道這是「開始」訊息
      ws.onopen = () => ws.send(JSON.stringify({ type: 'start', ...req }));
      // 收到訊息：不是文字 = 音訊資料 → 交給聲音引擎播放（第一段到達時 Promise 成功）；
      // 是文字 = JSON 控制訊息，依 type 分別處理：
      //   error 錯誤、ready 連線資訊、format 音訊格式、steer 後端目前的調整狀態、
      //   saved 已存進音樂庫、filtered Lyria 因內容規則擋下某個提示詞
      ws.onmessage = (ev) => {
        // typeof 可以查資料的型別；音訊是 ArrayBuffer（不是 string）
        if (typeof ev.data !== 'string') {
          this.audio.pushMusicPcm(ev.data);
          // 第一段音訊到了 → 代表真的連上而且有聲音，start() 才算成功
          if (!gotAudio) { gotAudio = true; done(resolve, true); }
          return;
        }
        // 文字訊息：試著解析 JSON，格式壞掉就忽略這則訊息（不讓整個串流掛掉）
        let m = {};
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        // 後端回報錯誤（例如金鑰錯誤、密碼錯誤）：記下來，並讓 start() 失敗
        // err.hint：在錯誤物件上多掛一個欄位，存後端給的說明文字，畫面可以顯示給使用者看
        if (m.type === 'error') {
          this.lastError = { code: m.code || 'error', message: m.message || '' };
          const err = new Error(m.code || 'error');
          err.hint = m.message;
          done(reject, err);
        }
        if (m.type === 'ready') this.ready = m;
        // 音訊格式：取樣率（每秒幾個數字，預設 48000）和聲道數（預設 2 = 立體聲），播放 PCM 時需要知道
        if (m.type === 'format') this.audio.musicFormat = { rate: m.rate || 48000, channels: m.channels || 2 };
        // 有設定 onSteer 回呼才呼叫（畫面用來顯示目前音樂的喚醒度）
        if (m.type === 'steer') { this.steerState = m; if (this.onSteer) this.onSteer(m); }
        if (m.type === 'saved') this.saved = m.file;
        if (m.type === 'filtered') console.warn('Lyria 擋下提示詞：', m.text);
      };
      // 連線錯誤 → 失敗。連線關閉 → 如果還沒成功就算失敗；
      // 如果已經在播放中（gotAudio）而且這還是目前的連線（不是我們自己呼叫 stop 關掉的），就呼叫 onError 讓呼叫端改用備援
      ws.onerror = () => done(reject, new Error('ws_error'));
      ws.onclose = () => {
        // 如果之前已經成功，done 不會再生效（settled 已經是 true），所以這行只影響「還沒成功就斷線」的情況
        done(reject, new Error('closed'));
        // 錯誤代碼：優先用後端剛剛回報的錯誤代碼，沒有就用 'closed'
        if (gotAudio && this.ws === ws && this.onError) this.onError(new Error((this.lastError && this.lastError.code) || 'closed'));
      };
    });
  }

  /** 閉環指令：把這次的 Δf、模式、心率送給後端（後端換算後平順地調整音樂） */
  // 輸入：df = Δf；第二個參數是物件：mode 模式（放鬆 / 專注）、hr 心率、ramp 過渡秒數（預設 10 秒）。
  // 呼叫者：coach.js 的閉環，每 5 秒一次。ramp 10 秒 > 5 秒，讓音樂變化連續、不會一下子跳很大。
  // 回傳：無（只是送出訊息，不等後端回覆）。
  steer(df, { mode, hr, ramp = 10 } = {}) {
    this.send({ type: 'loop', df, mode, hr: Number.isFinite(hr) ? hr : null, ramp });
  }

  /** 直接指定喚醒度 0–1（控制台試玩） */
  // 輸入：value 喚醒度（0~1）、ramp 過渡秒數（預設 4 秒，試玩時希望快點聽到變化）。
  // 呼叫者：控制台頁面的滑桿；AI 臨場教練網站不會用到。
  setArousal(value, ramp = 4) {
    this.send({ type: 'arousal', value, ramp });
  }

  /** 播放中換風格（Lyria 會平順過渡） */
  // 輸入：prompts = [{ text: 提示詞, weight: 權重 }, ...]。呼叫者：控制台頁面。
  setPrompts(prompts) {
    this.send({ type: 'prompts', prompts });
  }

  // send：把物件轉成 JSON 文字送給後端；只有連線是「已開啟」狀態（readyState === 1）才送
  // readyState 的四種值：0 連線中、1 已開啟、2 關閉中、3 已關閉。只有 1 才能送，否則會出錯。
  // 呼叫者：steer、setArousal、setPrompts。連線不在時就安靜地不送（不丟錯）。
  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  // stop：結束串流。先把 this.ws 設成 null（這樣 onclose 不會誤以為是意外斷線），
  // 送出 stop 訊息讓後端好好收尾，1.5 秒後再關閉連線。
  // 呼叫者：coach.js（練習結束或切換到備援音樂時），以及 start() 的逾時處理。
  stop() {
    // 先用區域變數 ws 記住連線，因為下一行就要把 this.ws 清掉
    const ws = this.ws;
    this.ws = null;
    // 本來就沒有連線 → 不用做任何事
    if (!ws) return;
    // 為什麼等 1.5 秒才關：讓 stop 訊息有時間送到後端，後端才能好好存檔、結束 Lyria 連線。
    // try...catch 包起來：連線可能已經斷了，送訊息或關閉時出錯也不影響網頁
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'stop' })); } catch (e) { /* 已關閉 */ }
    setTimeout(() => { try { ws.close(); } catch (e) { /* 已關閉 */ } }, 1500);
  }
}
