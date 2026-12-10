// ============================================================
// 聲音引擎（Web Audio API）— 第二版：加入音樂
//
// 雙耳節律：左耳播 carrier Hz、右耳播 carrier + Δf Hz 的純音（左右聲道完全分開），
//          大腦會「聽到」兩者相差的 Δf Hz 拍頻。兩耳的聲音會在腦中融合成「一個在頭中間的聲音」，
//          所以感覺兩耳都有聲音是正常的；拿掉一邊耳機，拍頻就會消失。
// 音樂層：AI 即時生成的音樂（串流）、預先生成的 AI 音樂素材（放鬆版／專注版交叉淡化）、
//         錄好的音樂（重播）、或程式合成的離線環境音樂。
//         音樂是兩耳相同的背景（可合併成單聲道），雙耳節律純音疊在底下（「音樂＋底層純音」）。
// 粉紅噪音：不使用音樂時的背景（第一版的做法）。
//
// 條件 A：音樂 ＋ 雙耳節律（Δf 由閉環調整）
// 條件 B：同一段音樂（設定可加左右同頻純音 Δf = 0）
// 條件 C：不播任何聲音
//
// 在 AI 臨場教練網站中：coach.js 只用「條件 A」（音樂 ＋ 雙耳節律，Δf 跟著心率每 5 秒調整），
// 不使用粉紅噪音；錄音／重播、聲道量測、耳機測試、示範等功能是原專案的實驗流程在用的。
//
// Web Audio API 小常識（看懂這個檔案需要的）：
//   AudioContext（this.ctx）：瀏覽器裡的「聲音工作台」，所有聲音節點都在它裡面建立。
//   節點（node）：一個處理步驟，例如振盪器 Oscillator（產生純音）、Gain（調音量）、
//                 BiquadFilter（濾波器，調整某些頻率的大小）、Analyser（頻譜分析器）。
//   connect()：把節點串起來，聲音沿著串好的路線流到喇叭（ctx.destination）。
//   AudioParam（例如 gain.gain、osc.frequency）：可以排程「在某個時間點慢慢變到某個值」，
//                 例如 linearRampToValueAtTime = 直線慢慢變過去，用來做淡入淡出、平順調整頻率。
//   dB（分貝）：表示音量大小的對數單位；每少 20 dB，振幅變成 1/10。
// ============================================================

// dbToGain：把分貝（dB）換成振幅倍數（gain）。例如 0 dB → 1 倍、-20 dB → 0.1 倍。
// 輸入：db 分貝數；輸出：要乘上的倍數。
const dbToGain = (db) => Math.pow(10, db / 20);
const MUSIC_RATE = 48000;          // AI 音樂串流的取樣率（Lyria：48 kHz 立體聲 16-bit）
const MAX_RECORD_SEC = 600;        // 最多錄 10 分鐘

// AudioEngine：聲音引擎。負責雙耳節拍純音、背景音樂（各種來源）、淡入淡出與各種檢查工具。
export class AudioEngine {
  // 建構子：只設定初始值，真正的 AudioContext 要等 ensure()（使用者點擊後）才建立。
  //   ctx：AudioContext；nodes：目前播放中這個條件的所有節點（沒在播放時是 null）
  //   carrier：載波頻率（左耳的音高，Hz）；df：目前的 Δf（右耳 = carrier + df）
  constructor() {
    this.ctx = null;
    this.nodes = null;
    this.carrier = 200;
    this.df = 0;
    this.ramp = null;    // 目前的 Δf 漸變 {from, to, t0, dur}
    // playing：是否正在播放
    this.playing = false;
    // recording：錄下 AI 音樂串流的資料（給下一個條件重播用；不錄時是 null）
    this.recording = null;
    this.musicInfo = null; // { source, label }
  }

  /** 第一次使用者點擊後才能建立 AudioContext（瀏覽器規定） */
  // ensure：確保聲音系統已經建立好而且在運作。
  // 第一次呼叫：建立 AudioContext、總音量節點 master（預設 0.6，接到喇叭），並先做好 10 秒粉紅噪音。
  // 之後每次呼叫：如果 AudioContext 被瀏覽器暫停（suspended）了，就把它喚醒。
  async ensure() {
    if (!this.ctx) {
      // 舊版 Safari 只有 webkitAudioContext，所以兩個都試
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      this.master.connect(this.ctx.destination);
      this.noiseBuffer = this.makePinkNoise(10);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  // setVolume：設定總音量 v（0~1）。
  // setTargetAtTime 會在約 0.05 秒內平順地變過去，避免音量突然跳動發出「啪」聲。
  setVolume(v) {
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** 產生 seconds 秒的立體聲粉紅噪音（Paul Kellet 濾波法），左右聲道各自獨立 */
  // 粉紅噪音：比白噪音（所有頻率一樣大聲）「低頻多、高頻少」的雜訊，聽起來像下雨聲，比較柔和。
  // 做法：先產生白噪音 w，再通過幾個不同速度的簡單濾波器（b0~b6）加總，得到粉紅噪音。
  // 輸入：seconds 秒數；輸出：AudioBuffer（雙聲道音訊資料）。
  makePinkNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(2, Math.floor(sr * seconds), sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, peak = 0;
      for (let i = 0; i < d.length; i++) {
        // w：-1 ~ 1 的隨機數（白噪音的一個取樣點）
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
        b6 = w * 0.115926;
        peak = Math.max(peak, Math.abs(d[i]));
      }
      for (let i = 0; i < d.length; i++) d[i] /= peak; // 正規化到 ±1
    }
    return buf;
  }

  /**
   * 開始播放某個條件的聲音
   * opts: {
   *   tones: 是否有純音, df: 初始 Δf, carrier, toneDb,
   *   noise: 是否有粉紅噪音, noiseDb,
   *   music: null | { type: 'stream' } | { type: 'buffer', buffer: AudioBuffer }, musicDb, record: 是否錄下串流,
   *   volume
   * }
   */
  // （music 也可以是 { type: 'stems', calm, focus, a0 }：預先生成的放鬆版/專注版素材，見 startStems；
  //   另外 musicMono = 合併成單聲道，musicCarveDb = 在載波附近把音樂降低幾 dB）
  // 沒有回傳值；建立好的節點存在 this.nodes。
  async start(opts) {
    await this.ensure();
    // 先立刻停掉之前在播的聲音
    this.stopNow();
    const ctx = this.ctx;
    // now：聲音系統目前的時間（秒），所有排程都以它為起點
    const now = ctx.currentTime;
    this.carrier = opts.carrier;
    this.df = opts.df || 0;
    this.ramp = null;
    this.setVolume(opts.volume ?? 0.6);

    const out = ctx.createGain();       // 這個條件的總音量（淡入淡出用）
    // 從 0 開始、2 秒內淡入到 1
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(1, now + 2);
    out.connect(this.master);
    // nodes：記錄這次建立的節點；sources = 所有「會發聲的來源」，停止時要一個個關掉
    const nodes = { out, sources: [] };

    // ---- 雙耳節拍純音 ----
    // 兩個正弦波振盪器：左耳 carrier Hz、右耳 carrier + Δf Hz，
    // 用 ChannelMerger（聲道合併器）把它們分別放進左聲道（0）和右聲道（1），確保兩耳完全分開
    if (opts.tones) {
      const merger = ctx.createChannelMerger(2);
      const gl = ctx.createGain(), gr = ctx.createGain();
      gl.gain.value = dbToGain(opts.toneDb);
      gr.gain.value = dbToGain(opts.toneDb);
      const oscL = ctx.createOscillator(), oscR = ctx.createOscillator();
      oscL.type = 'sine'; oscR.type = 'sine';
      oscL.frequency.value = this.carrier;              // 左耳（只接到合併器的第 0 聲道）
      oscR.frequency.value = this.carrier + this.df;    // 右耳（只接到合併器的第 1 聲道）
      oscL.connect(gl).connect(merger, 0, 0);
      oscR.connect(gr).connect(merger, 0, 1);
      merger.connect(out);
      // 聲道量測：把純音的左右聲道分開送進兩個頻譜分析器（不影響播放）
      const splitter = ctx.createChannelSplitter(2);
      merger.connect(splitter);
      nodes.anL = ctx.createAnalyser(); nodes.anR = ctx.createAnalyser();
      // fftSize = 32768：FFT（快速傅立葉轉換，把聲音拆成各個頻率有多大聲）用很長的一段，
      // 頻率解析度才夠細（48 kHz ÷ 32768 ≈ 1.5 Hz 一格），能分辨只差幾 Hz 的左右耳音；不做時間平滑
      for (const an of [nodes.anL, nodes.anR]) { an.fftSize = 32768; an.smoothingTimeConstant = 0; }
      splitter.connect(nodes.anL, 0);
      splitter.connect(nodes.anR, 1);
      oscL.start(now); oscR.start(now);
      // 記住右耳振盪器，之後 setDeltaF 只要改它的頻率就能改變 Δf
      nodes.oscR = oscR;
      nodes.sources.push(oscL, oscR);
    }
    // ---- 粉紅噪音背景（循環播放）----
    if (opts.noise) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = dbToGain(opts.noiseDb);
      src.connect(g).connect(out);
      src.start(now);
      nodes.sources.push(src);
    }
    if (opts.music) {
      // 音樂的路徑：音量 →（合併成單聲道）→（載波附近降一點音量）→ 輸出
      // 這兩個處理在 A、B 兩組完全相同，所以兩組的音樂仍然一模一樣，只差在有沒有雙耳節律純音
      const mg = ctx.createGain();
      mg.gain.value = dbToGain(opts.musicDb ?? -14);
      let tail = mg;
      if (opts.musicMono) {
        // 左右聲道平均成一個聲道，再同時送到兩耳 → 音樂本身完全沒有左右差異，不會干擾雙耳節律
        const mono = ctx.createGain();
        mono.channelCount = 1;
        mono.channelCountMode = 'explicit';
        mono.channelInterpretation = 'speakers';
        tail.connect(mono);
        tail = mono;
      }
      if (opts.musicCarveDb && opts.musicCarveDb < 0) {
        // 在載波～載波＋20 Hz 一帶把音樂降低幾 dB，純音比較不會被音樂蓋住
        // peaking 濾波器：只調整「中心頻率附近」一段頻率的音量（中心 = 載波 + 10 Hz，Q 越大範圍越窄）
        const eq = ctx.createBiquadFilter();
        eq.type = 'peaking';
        eq.frequency.value = (opts.carrier || 200) + 10;
        eq.Q.value = 2.5;
        eq.gain.value = opts.musicCarveDb;
        tail.connect(eq);
        tail = eq;
      }
      tail.connect(out);
      // 遮蔽檢查：量音樂在載波附近有多大聲（和純音比較）
      nodes.anM = ctx.createAnalyser();
      nodes.anM.fftSize = 32768;
      nodes.anM.smoothingTimeConstant = 0;
      tail.connect(nodes.anM);
      // 所有音樂來源都接到 musicGain（音樂的入口），之後中途換來源也接這裡
      nodes.musicGain = mg;
      // 依音樂類型開始播放：
      //   buffer：一段固定的音訊，循環播放
      //   stream：AI 即時串流；這裡只先準備好排程狀態，音訊之後由 pushMusicPcm 一段段送進來
      //   stems：放鬆版 + 專注版素材同時播放，用交叉淡化控制（先設 this.nodes，因為 startStems 會用到）
      if (opts.music.type === 'buffer') {
        const src = ctx.createBufferSource();
        src.buffer = opts.music.buffer;
        src.loop = true; // 錄音比聲音期短時從頭循環
        src.connect(mg);
        src.start(now);
        nodes.sources.push(src);
      } else if (opts.music.type === 'stream') {
        nodes.stream = { nextTime: 0, chunks: 0 };
        this.recording = opts.record ? { parts: [], samples: 0 } : null;
      } else if (opts.music.type === 'stems') {
        this.nodes = nodes;
        this.startStems(opts.music, now, false);
      }
    }
    this.nodes = nodes;
    this.playing = true;
  }

  /**
   * 收到一段 AI 音樂串流（16-bit 整數、左右交錯、48 kHz）→ 依序排進播放時間軸
   * 同時存一份到錄音，給下一個音樂條件重播
   */
  // 輸入：arrayBuffer = 後端透過 WebSocket 送來的一段原始音訊（PCM：沒有壓縮的取樣值）
  // 名詞：PCM 16-bit = 每個取樣點是 -32768 ~ 32767 的整數；「左右交錯」= 左、右、左、右… 依序排列
  pushMusicPcm(arrayBuffer) {
    const n = this.nodes;
    // 已經不是串流模式（例如已停止或改用備援）就丟掉這段
    if (!n || !n.stream || !n.musicGain) return;
    const fmt = this.musicFormat || { rate: MUSIC_RATE, channels: 2 }; // 後端會先告訴我們格式
    const ch = fmt.channels === 1 ? 1 : 2;
    const i16 = new Int16Array(arrayBuffer);
    // frames：這段有幾個時間點（每個時間點包含 ch 個聲道的值）
    const frames = Math.floor(i16.length / ch);
    if (!frames) return;
    const buf = this.ctx.createBuffer(2, frames, fmt.rate);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    // 把整數換成 Web Audio 用的 -1 ~ 1 小數（除以 32768）；
    // 單聲道時 ch - 1 = 0，左右都取同一個值
    for (let i = 0; i < frames; i++) {
      L[i] = i16[ch * i] / 32768;
      R[i] = i16[ch * i + ch - 1] / 32768;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(n.musicGain);
    const now = this.ctx.currentTime;
    // 緩衝：第一段或斷流後，延後 0.4 秒開始，避免一段一段斷斷續續
    if (n.stream.nextTime < now + 0.05) n.stream.nextTime = now + 0.4;
    // 排在上一段結束的時間點播放，下一段再接在這段後面 → 一段接一段無縫播放
    src.start(n.stream.nextTime);
    n.stream.nextTime += buf.duration;
    n.stream.chunks++;
    n.sources.push(src);
    // 播完就從 sources 清單移除，避免清單越來越長
    src.onended = () => { const i = n.sources.indexOf(src); if (i >= 0) n.sources.splice(i, 1); };
    if (this.recording && this.recording.samples < MAX_RECORD_SEC * fmt.rate) {
      // 錄音一律存成左右交錯的立體聲
      // （單聲道時把每個值重複兩次：k >> 1 就是 k 除以 2 取整數）
      const st = ch === 2 ? i16.slice(0, frames * 2) : Int16Array.from({ length: frames * 2 }, (_, k) => i16[k >> 1]);
      this.recording.parts.push(st);
      this.recording.samples += frames;
      this.recording.rate = fmt.rate;
    }
  }

  /** 播放途中改播一段音樂（AI 串流中斷時的備援；也可直接用來播錄音） */
  // 輸入：buffer = 要播放的 AudioBuffer；會循環播放，並在 2 秒內淡入。
  playMusicBuffer(buffer) {
    const n = this.nodes;
    if (!n || !n.musicGain) return;
    if (n.stream) n.stream = null; // 不再排入新的串流片段
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(1, now + 2);
    src.connect(g).connect(n.musicGain);
    src.start(now);
    n.sources.push(src);
  }

  /**
   * 預先生成的 AI 音樂素材：放鬆版與專注版同時循環播放，依「喚醒度 a」等功率交叉淡化
   *   放鬆版音量 = cos(a × 90°)、專注版音量 = sin(a × 90°)（兩者平方和永遠 = 1，總音量不變）
   * m = { calm, focus, a0, timeline }
   *   timeline：重播用。第一個音樂條件記下的 [[秒, 從 a, 到 a, 過渡秒數], …]，照表重新排程 → 兩個條件聽到完全一樣的音樂
   */
  // 其他輸入：when = 從哪個時間點開始播放；fadeIn = 是否用 2 秒淡入（播放途中切換過來時用）
  // 喚醒度 a：0 = 全部放鬆版、1 = 全部專注版，中間值兩者混合。
  startStems(m, when, fadeIn) {
    const ctx = this.ctx;
    const n = this.nodes;
    const env = ctx.createGain();      // 中途切換過來時淡入
    env.gain.setValueAtTime(fadeIn ? 0 : 1, when);
    if (fadeIn) env.gain.linearRampToValueAtTime(1, when + 2);
    env.connect(n.musicGain);
    // gC：放鬆版（calm）的音量節點；gF：專注版（focus）的音量節點
    const gC = ctx.createGain(), gF = ctx.createGain();
    // first：一開始的喚醒度。重播時用時間表第一筆的「到 a」，否則用 a0（沒有則 0.4）
    const first = m.timeline && m.timeline.length ? m.timeline[0][2] : (m.a0 ?? 0.4);
    gC.gain.setValueAtTime(Math.cos((first * Math.PI) / 2), when);
    gF.gain.setValueAtTime(Math.sin((first * Math.PI) / 2), when);
    // 兩個素材同時從同一個時間點開始循環播放（兩者長度一樣，所以會一直對齊）
    for (const [buf, g] of [[m.calm, gC], [m.focus, gF]]) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(g).connect(env);
      src.start(when);
      n.sources.push(src);
    }
    // 記錄素材模式的狀態：兩個音量節點、開始時間 t0、喚醒度時間表（第一筆 = 開始時的值）
    n.stems = { gC, gF, t0: when, timeline: [[0, first, first, 0]] };
    // 重播模式：照著上一個條件的時間表，把每次的變化都事先排程好；
    // 標記 replay = true 後，setMusicArousal 會忽略閉環指令，確保聽到的和上次完全相同
    if (m.timeline) {
      for (const [t, from, to, dur] of m.timeline.slice(1)) this.scheduleStems(from, to, dur, when + t);
      n.stems.timeline = m.timeline.map((x) => x.slice());
      n.stems.replay = true;
    }
    // 不再接收 AI 串流的片段（如果之前是串流模式）
    if (n.stream) n.stream = null;
  }

  /** 播放途中改用 AI 音樂素材（AI 串流中斷時的備援） */
  playMusicStems(m) {
    if (!this.nodes || !this.nodes.musicGain) return;
    this.startStems({ calm: m.calm, focus: m.focus, a0: m.a0 }, this.ctx.currentTime, true);
  }

  /** 在時間 at 開始，用 dur 秒把喚醒度從 from 平順變到 to（分 8 段直線逼近等功率曲線） */
  // 為什麼分 8 段：Web Audio 只有「直線」或「指數」變化，沒有 cos/sin 曲線，
  // 所以把曲線切成 8 小段，每段用直線連起來，近似出等功率的變化。
  scheduleStems(from, to, dur, at) {
    const st = this.nodes && this.nodes.stems;
    if (!st) return;
    // 過渡時間至少 0.05 秒（避免除以 0 或瞬間跳變）
    dur = Math.max(0.05, dur);
    const K = 8;
    // 放鬆版用 cos、專注版用 sin，各自排程
    for (const [g, f] of [[st.gC, Math.cos], [st.gF, Math.sin]]) {
      const p = g.gain;
      // 先取消 at 之後原本排好的變化，並「停在當下的值」；
      // 舊瀏覽器沒有 cancelAndHoldAtTime，就改成取消後手動設定起點的值
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(at);
      else { p.cancelScheduledValues(at); p.setValueAtTime(f((from * Math.PI) / 2), at); }
      for (let k = 1; k <= K; k++) p.linearRampToValueAtTime(f(((from + ((to - from) * k) / K) * Math.PI) / 2), at + (dur * k) / K);
    }
  }

  /** 閉環指令（素材模式）：喚醒度在 rampSec 秒內平順變到 target，並記進時間表（給下一個條件重播） */
  // 輸入：target 目標喚醒度（0~1）、rampSec 過渡秒數。不在素材模式或是重播中就不做事。
  setMusicArousal(target, rampSec = 10) {
    const st = this.nodes && this.nodes.stems;
    if (!st || st.replay) return;
    const now = this.ctx.currentTime;
    // 從「此刻實際的喚醒度」開始變（可能還在上一次過渡的途中）
    const from = this.musicArousal();
    this.scheduleStems(from, target, rampSec, now);
    // r3：四捨五入到小數第 3 位，讓時間表的數字精簡
    const r3 = (x) => Math.round(x * 1000) / 1000;
    st.timeline.push([r3(now - st.t0), r3(from), r3(target), rampSec]);
  }

  /** 目前的喚醒度（素材模式；沒有素材時回傳 null） */
  // 做法：x = 從開始到現在經過幾秒；依序走過時間表中已經開始的每一筆變化，
  // 算出在那筆過渡中走到了幾成（k = 0~1），用直線內插得到目前的值。
  musicArousal() {
    const st = this.nodes && this.nodes.stems;
    if (!st) return null;
    const x = this.ctx.currentTime - st.t0;
    let a = st.timeline[0][2];
    for (const [t, from, to, dur] of st.timeline) {
      if (t > x) break;
      const k = dur > 0 ? Math.min(1, (x - t) / dur) : 1;
      a = from + (to - from) * k;
    }
    return a;
  }

  /** 素材模式的時間表（同一個陣列，條件結束後拿去給下一個條件重播） */
  stemsTimeline() {
    return this.nodes && this.nodes.stems ? this.nodes.stems.timeline : null;
  }

  /** 取出錄好的音樂（AudioBuffer），沒有錄到就回傳 null */
  // 取出後就清空錄音；錄不到 5 秒也當作沒錄到（太短不適合循環重播）。
  takeRecording() {
    const r = this.recording;
    this.recording = null;
    const rate = (r && r.rate) || MUSIC_RATE;
    if (!r || r.samples < rate * 5) return null;
    const buf = this.ctx.createBuffer(2, r.samples, rate);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    let k = 0;
    // 把每一段「左右交錯的 16-bit 整數」拆回左、右聲道，並換成 -1 ~ 1 的小數
    for (const p of r.parts) {
      for (let i = 0; i < p.length; i += 2) { L[k] = p[i] / 32768; R[k] = p[i + 1] / 32768; k++; }
    }
    // 頭尾各淡入淡出 1 秒，循環播放時才不會「喀」一聲
    const fade = Math.min(rate, Math.floor(k / 4));
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      L[i] *= g; R[i] *= g; L[k - 1 - i] *= g; R[k - 1 - i] *= g;
    }
    return buf;
  }

  /** 讓 Δf 在 rampSec 秒內平滑變到 target（只改右耳頻率） */
  // 輸入：target 新的 Δf（Hz）、rampSec 過渡秒數。沒有純音（例如條件 C）就不做事。
  // 每 5 秒由 coach.js 的閉環呼叫一次。
  setDeltaF(target, rampSec = 10) {
    if (!this.nodes || !this.nodes.oscR) return;
    const now = this.ctx.currentTime;
    // 從「此刻實際的 Δf」開始滑（上一次的漸變可能還沒結束）
    const from = this.currentDeltaF();
    const f = this.nodes.oscR.frequency;
    // 取消原本排好的變化 → 設定起點 → 直線滑到 carrier + target；並記下這次漸變的資訊
    f.cancelScheduledValues(now);
    f.setValueAtTime(this.carrier + from, now);
    f.linearRampToValueAtTime(this.carrier + target, now + rampSec);
    this.ramp = { from, to: target, t0: now, dur: rampSec };
    this.df = target;
  }

  /** 目前實際播放中的 Δf（考慮漸變過程） */
  // k = 漸變已經完成幾成（0~1），用直線內插算出目前的值；沒有漸變時直接回傳 this.df。
  currentDeltaF() {
    if (!this.ramp || !this.ctx) return this.df;
    const k = Math.min(1, (this.ctx.currentTime - this.ramp.t0) / this.ramp.dur);
    return this.ramp.from + (this.ramp.to - this.ramp.from) * k;
  }

  /**
   * 實際量測左右聲道的純音頻率（證明左右耳確實分開）
   * 回傳 { L: {f, db}, R: {f, db}, crossL, crossR }
   *   crossL = 左聲道裡「右耳頻率」的強度（相對左耳主頻，dB）；越低代表串音越少
   */
  //   mask = 遮蔽檢查的結果（見 maskReport）；沒有純音時回傳 null
  channelReport() {
    const n = this.nodes;
    if (!n || !n.anL) return null;
    const sr = this.ctx.sampleRate;
    // read：從一個頻譜分析器讀出頻譜（每一格頻率的音量 dB），在 80–600 Hz 之間找最大聲的那一格（= 純音的頻率）
    //   binHz：每一格代表幾 Hz；回傳 { f: 頻率, db: 音量, spec: 整個頻譜, binHz }
    const read = (an) => {
      const d = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(d);
      const binHz = sr / an.fftSize;
      const k0 = Math.floor(80 / binHz), k1 = Math.ceil(600 / binHz);
      let k = k0;
      for (let i = k0; i <= k1; i++) if (d[i] > d[k]) k = i;
      // 拋物線內插（dB 尺度）讓頻率更精確
      // （用最高點和左右兩格畫一條拋物線，拋物線頂點的位置比「格子中心」更接近真正的頻率；delta 介於 -0.5~0.5 格）
      const a = d[k - 1], b = d[k], c = d[k + 1];
      const den = a - 2 * b + c;
      const delta = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
      return { f: (k + delta) * binHz, db: b, spec: d, binHz };
    };
    const L = read(n.anL), R = read(n.anR);
    // levelAt：在頻譜 x 中，取頻率 f 附近（前後各一格）最大的音量（dB）
    const levelAt = (x, f) => {
      const k = Math.round(f / x.binHz);
      return Math.max(x.spec[k - 1], x.spec[k], x.spec[k + 1]);
    };
    const sameFreq = Math.abs(L.f - R.f) < 2 * L.binHz; // Δf = 0 時兩耳同頻，串音無法區分
    return {
      L: { f: L.f, db: L.db },
      R: { f: R.f, db: R.db },
      crossL: sameFreq ? null : levelAt(L, R.f) - L.db,
      crossR: sameFreq ? null : levelAt(R, L.f) - R.db,
      mask: this.maskReport(Math.min(L.db, R.db)),
    };
  }

  /**
   * 遮蔽檢查：純音比「載波附近最大聲的音樂成分」大幾 dB
   * 正值＝純音比較大聲、聽得到；負值＝音樂可能把純音蓋住（可以把音樂調小或加大「載波附近降低」）
   */
  // 輸入：toneDb = 純音的音量（dB，取左右耳中較小的）；輸出：相差幾 dB，或 null（沒有音樂/量不到）
  // 檢查範圍：載波 -15 Hz ~ 載波 +35 Hz（涵蓋左右耳兩個純音可能的位置）
  maskReport(toneDb) {
    const n = this.nodes;
    if (!n || !n.anM || !Number.isFinite(toneDb)) return null;
    const an = n.anM;
    const d = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(d);
    const binHz = this.ctx.sampleRate / an.fftSize;
    const k0 = Math.max(1, Math.floor((this.carrier - 15) / binHz));
    const k1 = Math.ceil((this.carrier + 35) / binHz);
    let mx = -Infinity;
    for (let k = k0; k <= k1; k++) if (d[k] > mx) mx = d[k];
    if (!Number.isFinite(mx) || mx < -160) return null; // 音樂還沒開始（完全安靜）
    return toneDb - mx;
  }

  /** 淡出後停止 */
  // 輸入：fadeSec 淡出秒數。
  // 步驟：總音量從目前的值直線降到 0 → 所有聲音來源在淡出結束後停止 → 稍後把節點從喇叭斷開。
  // this.nodes 立刻設成 null，所以停止過程中送來的新串流片段等都會被忽略。
  stop(fadeSec = 2) {
    if (!this.nodes) return;
    const { out, sources } = this.nodes;
    const now = this.ctx.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + fadeSec);
    sources.slice().forEach((s) => { try { s.stop(now + fadeSec + 0.05); } catch (e) { /* 已停止 */ } });
    setTimeout(() => { try { out.disconnect(); } catch (e) { /* 已斷開 */ } }, (fadeSec + 0.2) * 1000);
    this.nodes = null;
    this.playing = false;
  }

  // stopNow：幾乎立刻停止（只用 0.05 秒極短淡出，避免「喀」聲）
  stopNow() { if (this.nodes) this.stop(0.05); }

  /** 耳機左右聲道測試：只在某一邊播 1 秒的提示音 */
  // 輸入：side = 'L'（左耳，440 Hz）或其他值（右耳，660 Hz）。
  // 用 StereoPanner（左右聲道定位）把聲音完全放到一邊（-1 = 最左、1 = 最右），前後各有很短的淡入淡出。
  async testChannel(side) {
    await this.ensure();
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.frequency.value = side === 'L' ? 440 : 660;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.25, now + 0.05);
    g.gain.setValueAtTime(0.25, now + 0.9);
    g.gain.linearRampToValueAtTime(0, now + 1);
    const pan = ctx.createStereoPanner();
    pan.pan.value = side === 'L' ? -1 : 1;
    osc.connect(g).connect(pan).connect(this.master);
    osc.start(now);
    osc.stop(now + 1.05);
  }

  /**
   * 雙耳節律示範：
   *   第 1 段：只有左耳 200 Hz（2.5 秒）
   *   第 2 段：只有右耳 204 Hz（2.5 秒）
   *   第 3 段：兩耳同時（10 秒）→ 會聽到每秒 4 下的「嗚哇」；拿掉一邊耳機，嗚哇就消失
   * onStep(stepIndex) 讓畫面顯示目前在哪一段
   */
  async demoBinaural(onStep) {
    await this.ensure();
    if (this.demoStop) this.demoStop();
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.1;
    const merger = ctx.createChannelMerger(2);
    const gl = ctx.createGain(), gr = ctx.createGain();
    gl.gain.value = 0; gr.gain.value = 0;
    const oscL = ctx.createOscillator(), oscR = ctx.createOscillator();
    oscL.frequency.value = 200; oscR.frequency.value = 204;
    oscL.connect(gl).connect(merger, 0, 0);
    oscR.connect(gr).connect(merger, 0, 1);
    merger.connect(this.master);
    const level = 0.22;
    // on：讓音量節點 g 在時間 a 到 b 之間「發聲」（0.1 秒淡入、0.1 秒淡出），其他時間是 0
    const on = (g, a, b) => { g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(level, a + 0.1); g.gain.setValueAtTime(level, b - 0.1); g.gain.linearRampToValueAtTime(0, b); };
    on(gl, t0, t0 + 2.5);
    on(gr, t0 + 2.8, t0 + 5.3);
    on(gl, t0 + 5.6, t0 + 15.6);
    on(gr, t0 + 5.6, t0 + 15.6);
    oscL.start(t0); oscR.start(t0);
    oscL.stop(t0 + 15.8); oscR.stop(t0 + 15.8);
    // 在每一段開始時（以及結束時，i = 3）通知畫面
    const timers = [0, 2800, 5600, 15700].map((ms, i) => setTimeout(() => onStep && onStep(i), ms + 100));
    // demoStop：提前中止示範的函式（清掉計時器、停止振盪器、斷開節點）
    this.demoStop = () => {
      timers.forEach(clearTimeout);
      try { oscL.stop(); oscR.stop(); } catch (e) { /* 已停止 */ }
      try { merger.disconnect(); } catch (e) { /* 已斷開 */ }
      this.demoStop = null;
    };
  }

  /**
   * 離線備援音樂：用程式合成一段 64 秒、可無縫循環的環境音樂（固定隨機種子，每次都一樣）
   * 和弦進行：Cmaj7 → Am7 → Fmaj7 → G6，柔和的合成器鋪底＋鐘聲琶音＋殘響。
   * 每個音符在左右耳的「頻率完全相同」（只有音量左右分配），所以音樂本身不會產生雙耳節律。
   */
  // 輸入：seconds 音樂長度（預設 64 秒）；輸出：AudioBuffer。做過一次就存在 ambientCache，下次直接回傳。
  // OfflineAudioContext：「離線」聲音工作台，不會發出聲音，而是盡快把整段聲音算好存成資料。
  async renderAmbient(seconds = 64) {
    if (this.ambientCache) return this.ambientCache;
    const sr = 48000;
    // tail：多算 6 秒，讓最後的音符和殘響自然消失（之後再疊回開頭）
    const tail = 6;
    const off = new OfflineAudioContext(2, sr * (seconds + tail), sr);
    let seed = 20261105;
    // rand：自製的「偽隨機數」產生器（線性同餘法），種子固定，所以每次產生的數字順序都一樣 → 音樂每次都相同
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    // midi：把 MIDI 音符編號換成頻率（69 號 = A4 = 440 Hz，每差 12 號差一個八度）
    const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

    // 殘響：用衰減的雜訊當作房間的衝擊響應
    const ir = off.createBuffer(2, sr * 3, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = (rand() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    }
    // Convolver（摺積器）：用上面的衝擊響應，讓聲音聽起來像在房間裡（加上回音）
    const verb = off.createConvolver();
    verb.buffer = ir;
    // 混音：原聲（dry）0.8 倍 + 殘響（verb）0.35 倍
    const verbGain = off.createGain(); verbGain.gain.value = 0.35;
    const dry = off.createGain(); dry.gain.value = 0.8;
    // 低通濾波器（lowpass）：只讓 2200 Hz 以下的聲音通過，去掉刺耳的高頻，聲音更柔和
    const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    lp.connect(dry).connect(off.destination);
    lp.connect(verb).connect(verbGain).connect(off.destination);

    // 4 個和弦的 MIDI 音符（第一個是低音）：Cmaj7、Am7、Fmaj7、G6
    const chords = [[48, 60, 64, 67, 71], [45, 57, 60, 64, 67], [41, 57, 60, 64, 69], [43, 55, 59, 62, 64]];
    const step = seconds / 8; // 8 個和弦（4 個和弦重複兩次）
    for (let c = 0; c < 8; c++) {
      const notes = chords[c % 4];
      const t = c * step;
      // 和弦鋪底：每個音用兩個振盪器，音高各偏 -4 / +4 音分（cent，半音的 1/100），
      // 兩者微微不同步會產生溫暖、飽滿的「合唱」感。低音用正弦波、其他音用三角波；
      // 每個和弦 2.5 秒淡入、結束時 3 秒淡出（和下一個和弦重疊），並依音的高低左右擺放
      notes.forEach((m, j) => {
        for (const detune of [-4, 4]) {
          const o = off.createOscillator();
          o.type = j === 0 ? 'sine' : 'triangle';
          o.frequency.value = midi(m);
          o.detune.value = detune;
          const g = off.createGain();
          const peak = (j === 0 ? 0.10 : 0.045);
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(peak, t + 2.5);
          g.gain.setValueAtTime(peak, t + step - 0.5);
          g.gain.linearRampToValueAtTime(0, t + step + 2.5);
          const pan = off.createStereoPanner();
          pan.pan.value = (j - 2) * 0.25;
          o.connect(g).connect(pan).connect(lp);
          o.start(t); o.stop(t + step + 2.6);
        }
      });
      // 鐘聲琶音：每 1 秒一個和弦內的高八度音
      // 約 35% 的機率跳過（留白），音符位置和左右擺放也稍微隨機，聽起來比較自然
      for (let k = 0; k < step; k += 1) {
        if (rand() < 0.35) continue;
        const m = notes[1 + Math.floor(rand() * 4)] + 12;
        const tt = t + k + rand() * 0.2;
        const o = off.createOscillator();
        o.type = 'sine';
        o.frequency.value = midi(m);
        const g = off.createGain();
        g.gain.setValueAtTime(0, tt);
        g.gain.linearRampToValueAtTime(0.05, tt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0005, tt + 2.5);
        const pan = off.createStereoPanner();
        pan.pan.value = rand() * 1.2 - 0.6;
        o.connect(g).connect(pan).connect(lp);
        o.start(tt); o.stop(tt + 2.6);
      }
    }
    // 開始離線運算，等整段聲音算完
    const full = await off.startRendering();
    // 把超過 seconds 的尾巴疊回開頭，做成無縫循環
    // 最後再正規化：讓最大的振幅剛好是 0.9（留一點空間，避免破音）
    const n = sr * seconds;
    const buf = this.ctx ? this.ctx.createBuffer(2, n, sr) : new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
    for (let ch = 0; ch < 2; ch++) {
      const src = full.getChannelData(ch), dst = buf.getChannelData(ch);
      dst.set(src.subarray(0, n));
      for (let i = n; i < src.length; i++) dst[i - n] += src[i];
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(dst[i]));
      if (peak > 0) for (let i = 0; i < n; i++) dst[i] *= 0.9 / peak;
    }
    this.ambientCache = buf;
    return buf;
  }
}
