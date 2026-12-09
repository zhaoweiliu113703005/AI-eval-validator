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
// ============================================================

import { app } from './app.js';
import { DEPLOY } from './config.js';

const TIMEOUT_MS = 10000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** 網頁是不是在自己電腦上開的（localhost） */
export function isLocalPage() {
  return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
}

/**
 * 後端網址：
 *   1. 設定頁有填 → 用設定頁的
 *   2. 在自己電腦上開 → 跟網頁同一個（Python 後端同時提供網頁）
 *   3. 在 Vercel 上開 → js/config.js 寫的 Render 網址
 */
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

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function getJson(path, ms = 3000) {
  const r = await withTimeout(fetch(backendBase() + path, { cache: 'no-store' }), ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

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

export function fileUrl(name) {
  return backendBase() + '/api/music/file/' + encodeURIComponent(name);
}

async function decodeFile(ctx, name) {
  const r = await withTimeout(fetch(fileUrl(name)), 30000);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return ctx.decodeAudioData(await r.arrayBuffer());
}

/** 從音樂庫拿最新的一首（AudioBuffer）；沒有就回傳 null */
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
export async function loadStems(ctx, setId) {
  try {
    const j = await api.stems();
    const set = setId ? (j.sets || []).find((x) => x.id === setId) : (j.sets || [])[0];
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
async function builtinStems(ctx) {
  try {
    const base = new URL('../music/', import.meta.url);
    const r = await withTimeout(fetch(new URL('stems.json', base), { cache: 'no-store' }), 5000);
    if (!r.ok) return null;
    const set = await r.json();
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
export function steerSpec(s, enabled) {
  return {
    enabled: enabled ?? s.musicAdaptive !== false,
    calm: s.musicCalmPrompt, focus: s.musicFocusPrompt,
    df_lo: s.relaxMin, df_hi: s.focusMax,
  };
}

/** 整段音樂固定的設定（速度、調性、引導強度）＋閉環關閉時用的固定密度與明亮度 */
export function musicConfig(s, bpm) {
  return {
    bpm, scale: s.musicScale || 'C_MAJOR_A_MINOR', guidance: s.musicGuidance ?? 3.5,
    mute_drums: true, mute_bass: false, density: s.musicDensity, brightness: s.musicBrightness,
  };
}

/** 由設定組出要送給後端的開始訊息 */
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
export class LiveMusic {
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

  start(req) {
    return new Promise((resolve, reject) => {
      const url = backendBase().replace(/^http/, 'ws') + '/ws/music';
      let gotAudio = false;
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      const timer = setTimeout(() => { done(reject, new Error('timeout')); this.stop(); }, TIMEOUT_MS);
      let ws;
      try { ws = new WebSocket(url); } catch (e) { done(reject, e); return; }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: 'start', ...req }));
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

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  stop() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'stop' })); } catch (e) { /* 已關閉 */ }
    setTimeout(() => { try { ws.close(); } catch (e) { /* 已關閉 */ } }, 1500);
  }
}
