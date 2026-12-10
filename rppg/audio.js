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
//   取樣率（sample rate）：每秒用幾個數字描述聲音，例如 48000 = 每秒 48000 個數字。
//   AudioBuffer：一段已經放在記憶體裡、可以直接播放的聲音資料（像一個裝滿數字的陣列）。
//   BufferSource：負責「播放某個 AudioBuffer」的節點，每個只能 start 一次。
//   ctx.currentTime：聲音系統的時鐘（秒），從建立 AudioContext 開始一直往上數，
//                    排程時都寫成「now + 幾秒」。
//
// 聲音的整條路線（訊號流）大致如下：
//   左耳振盪器 ─┐
//               ├→ ChannelMerger（左右分開）─┐
//   右耳振盪器 ─┘                             │
//   音樂來源 → musicGain →（單聲道）→（EQ）──┼→ out（這個條件的淡入淡出）→ master（總音量）→ 喇叭
//   粉紅噪音 ─────────────────────────────────┘
//
// 這個檔案的閱讀順序建議：
//   constructor / ensure（準備聲音系統）→ start（開始播放）→ setDeltaF / tick（閉環調整 Δf）
//   → pushMusicPcm（AI 串流音樂）→ startStems / setMusicArousal（素材交叉淡化）→ stop / stopNow（停止）
//   → 後面的 channelReport、maskReport、testChannel、demoBinaural 是檢查與示範用的工具，
//     renderAmbient 是最後一道備援（程式自己合成音樂）。
// ============================================================

// dbToGain：把分貝（dB）換成振幅倍數（gain）。例如 0 dB → 1 倍、-20 dB → 0.1 倍。
// 輸入：db 分貝數；輸出：要乘上的倍數。
// 公式 10^(db/20)：Math.pow(10, x) 就是 10 的 x 次方。例如 -14 dB → 10^(-0.7) ≈ 0.2 倍。
// 呼叫者：start()（設定純音、噪音、音樂的音量）以及其他需要用 dB 設定音量的地方。
const dbToGain = (db) => Math.pow(10, db / 20);
// 取樣率要跟後端送來的音訊一致，否則播放速度和音高會跑掉（例如用 44100 播 48000 的資料，聲音會變慢變低）
const MUSIC_RATE = 48000;          // AI 音樂串流的取樣率（Lyria：48 kHz 立體聲 16-bit）
// 為什麼要上限：錄音是存在瀏覽器記憶體裡的，48000 × 2 聲道 × 600 秒 ≈ 5760 萬個數字，再多會吃太多記憶體
const MAX_RECORD_SEC = 600;        // 最多錄 10 分鐘

// AudioEngine：聲音引擎。負責雙耳節拍純音、背景音樂（各種來源）、淡入淡出與各種檢查工具。
// 使用者：coach.js 會 new 一個 AudioEngine，練習開始時呼叫 start()，之後每 5 秒呼叫 setDeltaF() 調整 Δf，
//         收到 AI 音樂時由 music.js 的 LiveMusic 呼叫 pushMusicPcm()，結束時呼叫 stop(淡出秒數)。
// export：讓別的檔案可以 import { AudioEngine } 來使用。
export class AudioEngine {
  // 建構子：只設定初始值，真正的 AudioContext 要等 ensure()（使用者點擊後）才建立。
  //   ctx：AudioContext；nodes：目前播放中這個條件的所有節點（沒在播放時是 null）
  //   carrier：載波頻率（左耳的音高，Hz）；df：目前的 Δf（右耳 = carrier + df）
  // 輸入：無；回傳：新的 AudioEngine 物件（由 new AudioEngine() 自動呼叫）。
  constructor() {
    this.ctx = null;
    this.nodes = null;
    // 200 Hz：預設載波頻率。雙耳節律的研究通常用幾百 Hz 的低音，人耳對太高的音比較難感受到拍頻
    this.carrier = 200;
    // Δf 一開始是 0（左右耳同頻、沒有拍頻），start() 時才會設成真正的值
    this.df = 0;
    this.ramp = null;    // 目前的 Δf 漸變 {from, to, t0, dur}
    // playing：是否正在播放
    this.playing = false;
    // recording：錄下 AI 音樂串流的資料（給下一個條件重播用；不錄時是 null）
    this.recording = null;
    // musicInfo：目前播的是哪種音樂（source = 來源，例如 AI 串流 / 素材 / 離線；label = 顯示名稱），給畫面顯示用
    this.musicInfo = null; // { source, label }
  }

  /** 第一次使用者點擊後才能建立 AudioContext（瀏覽器規定） */
  // ensure：確保聲音系統已經建立好而且在運作。
  // 第一次呼叫：建立 AudioContext、總音量節點 master（預設 0.6，接到喇叭），並先做好 10 秒粉紅噪音。
  // 之後每次呼叫：如果 AudioContext 被瀏覽器暫停（suspended）了，就把它喚醒。
  // 呼叫者：start()、testChannel()、demoBinaural() 等要發出聲音的函式，一開始都先 await this.ensure()；
  //   coach.js 在使用者按下開始的那一刻也會先呼叫一次（趁還在「點擊事件」裡，瀏覽器才允許建立聲音系統）。
  // 為什麼是 async：ctx.resume() 會回傳 Promise（要等瀏覽器真的把聲音系統打開），所以要 await。
  // 為什麼瀏覽器有這個規定：避免網頁一打開就自己發出聲音嚇到使用者，所以要等使用者先點擊。
  async ensure() {
    // 還沒建立過（this.ctx 是 null）才建立，避免重複建立好幾個聲音工作台
    if (!this.ctx) {
      // 舊版 Safari 只有 webkitAudioContext，所以兩個都試
      // (A || B)：A 存在就用 A，否則用 B；外面再用 new 建立物件
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      // master：總音量旋鈕，所有聲音最後都會經過它再到喇叭
      this.master = this.ctx.createGain();
      // 0.6：預設總音量 60%，留一點空間，避免多種聲音疊加後超過 1 而破音
      this.master.gain.value = 0.6;
      // ctx.destination 就是喇叭 / 耳機
      this.master.connect(this.ctx.destination);
      // 先做好 10 秒的粉紅噪音，循環播放就夠用了（做太長會花比較多時間和記憶體）
      this.noiseBuffer = this.makePinkNoise(10);
    }
    // 'suspended' = 暫停中（例如分頁切到背景、或還沒有使用者點擊）；resume() 讓它恢復運作
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  // setVolume：設定總音量 v（0~1）。
  // setTargetAtTime 會在約 0.05 秒內平順地變過去，避免音量突然跳動發出「啪」聲。
  // 呼叫者：start()（套用設定的音量），以及畫面上的音量滑桿。回傳：無。
  // setTargetAtTime(目標值, 開始時間, 時間常數)：像指數曲線一樣慢慢靠近目標；時間常數 0.05 秒 → 約 0.15 秒內幾乎到位。
  setVolume(v) {
    // 還沒呼叫過 ensure()（沒有 master）時不做事，避免出錯
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** 產生 seconds 秒的立體聲粉紅噪音（Paul Kellet 濾波法），左右聲道各自獨立 */
  // 粉紅噪音：比白噪音（所有頻率一樣大聲）「低頻多、高頻少」的雜訊，聽起來像下雨聲，比較柔和。
  // 做法：先產生白噪音 w，再通過幾個不同速度的簡單濾波器（b0~b6）加總，得到粉紅噪音。
  // 輸入：seconds 秒數；輸出：AudioBuffer（雙聲道音訊資料）。
  // 呼叫者：ensure()（第一次建立聲音系統時）。
  makePinkNoise(seconds) {
    // sr：這台電腦聲音系統的取樣率（常見 44100 或 48000）
    const sr = this.ctx.sampleRate;
    // createBuffer(聲道數, 總取樣點數, 取樣率)：取樣點數 = 每秒幾點 × 秒數，Math.floor 取整數
    const buf = this.ctx.createBuffer(2, Math.floor(sr * seconds), sr);
    // ch = 0 是左聲道、ch = 1 是右聲道，各自算一次，所以左右的噪音不一樣（聽起來比較寬廣自然）
    for (let ch = 0; ch < 2; ch++) {
      // getChannelData：拿到這個聲道的數字陣列（Float32Array），直接改裡面的數字就等於在「寫聲音」
      const d = buf.getChannelData(ch);
      // b0~b6：每個濾波器的「記憶」（上一個值），peak：目前看到的最大音量（用來正規化）
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, peak = 0;
      for (let i = 0; i < d.length; i++) {
        // w：-1 ~ 1 的隨機數（白噪音的一個取樣點）
        const w = Math.random() * 2 - 1;
        // 下面這些係數是 Paul Kellet 公開的經典數值，不是我們自己調的。
        // 每一行的形式都是「新值 = 舊值 × 接近 1 的數 + 白噪音 × 小數」：
        //   乘的數越接近 1，記憶越久、變化越慢 → 保留越多低頻；加總後高頻相對變少，就成了粉紅噪音。
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        // 把所有濾波器的輸出加起來，再加一點原始白噪音，就是這個取樣點的粉紅噪音
        d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
        // b6 是「上一點的白噪音」，所以要在加總之後才更新（下一點才會用到）
        b6 = w * 0.115926;
        // 記錄最大的絕對值，等一下用來把整段縮放到 -1 ~ 1
        peak = Math.max(peak, Math.abs(d[i]));
      }
      // 為什麼要正規化：加總後數值可能超過 1，超過 1 的部分播放時會被「削掉」而產生破音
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
  // 呼叫者：coach.js（開始練習時，條件 A：tones + music），以及原專案的實驗流程（條件 A / B / C）。
  // 改變的東西：this.carrier、this.df、this.ramp、this.nodes、this.playing、this.recording。
  // 整體步驟：準備聲音系統 → 停掉舊聲音 → 建立淡入用的 out → 依 opts 加入純音 / 噪音 / 音樂 → 記錄節點。
  async start(opts) {
    // 一定要先確保 AudioContext 存在並在運作，否則下面的 createXxx 都會失敗
    await this.ensure();
    // 先立刻停掉之前在播的聲音
    this.stopNow();
    // 把 this.ctx 存成較短的區域變數 ctx，下面寫起來比較簡潔（指向同一個 AudioContext）
    const ctx = this.ctx;
    // now：聲音系統目前的時間（秒），所有排程都以它為起點
    const now = ctx.currentTime;
    this.carrier = opts.carrier;
    // opts.df || 0：沒給 Δf 就當 0（左右耳同頻，沒有拍頻）
    this.df = opts.df || 0;
    // 清掉上一次可能還沒做完的 Δf 漸變
    this.ramp = null;
    // ??：只有 opts.volume 是 null / undefined 時才用 0.6（用 ?? 的好處是 volume = 0 靜音時不會被換掉）
    this.setVolume(opts.volume ?? 0.6);

    const out = ctx.createGain();       // 這個條件的總音量（淡入淡出用）
    // 從 0 開始、2 秒內淡入到 1
    // 為什麼要淡入：聲音突然從無到有，耳機裡會聽到「啪」一聲，也會嚇到人；2 秒慢慢變大比較舒服。
    // setValueAtTime 先「釘住」起點，linearRampToValueAtTime 才知道要從哪裡開始畫直線
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(1, now + 2);
    out.connect(this.master);
    // nodes：記錄這次建立的節點；sources = 所有「會發聲的來源」，停止時要一個個關掉
    const nodes = { out, sources: [] };

    // ---- 雙耳節拍純音 ----
    // 兩個正弦波振盪器：左耳 carrier Hz、右耳 carrier + Δf Hz，
    // 用 ChannelMerger（聲道合併器）把它們分別放進左聲道（0）和右聲道（1），確保兩耳完全分開
    if (opts.tones) {
      // merger：有 2 個輸入口的聲道合併器（輸入 0 → 左聲道、輸入 1 → 右聲道）
      const merger = ctx.createChannelMerger(2);
      // gl、gr：左、右耳純音各自的音量（兩邊設成一樣大）
      const gl = ctx.createGain(), gr = ctx.createGain();
      gl.gain.value = dbToGain(opts.toneDb);
      gr.gain.value = dbToGain(opts.toneDb);
      const oscL = ctx.createOscillator(), oscR = ctx.createOscillator();
      // 'sine' = 正弦波，最「乾淨」的純音，只有單一頻率，拍頻才會清楚
      oscL.type = 'sine'; oscR.type = 'sine';
      oscL.frequency.value = this.carrier;              // 左耳（只接到合併器的第 0 聲道）
      oscR.frequency.value = this.carrier + this.df;    // 右耳（只接到合併器的第 1 聲道）
      // connect 可以串起來寫：A.connect(B).connect(C) = A → B → C。
      // connect(merger, 0, 1) 的兩個數字：「從我的第 0 個輸出」接到「merger 的第 1 個輸入（右聲道）」
      oscL.connect(gl).connect(merger, 0, 0);
      oscR.connect(gr).connect(merger, 0, 1);
      merger.connect(out);
      // 聲道量測：把純音的左右聲道分開送進兩個頻譜分析器（不影響播放）
      // splitter（聲道分離器）跟 merger 相反：把立體聲拆回左、右兩路。
      // 一個節點可以同時 connect 到好幾個地方，所以 merger 同時接 out（去喇叭）和 splitter（去量測）
      const splitter = ctx.createChannelSplitter(2);
      merger.connect(splitter);
      nodes.anL = ctx.createAnalyser(); nodes.anR = ctx.createAnalyser();
      // fftSize = 32768：FFT（快速傅立葉轉換，把聲音拆成各個頻率有多大聲）用很長的一段，
      // 頻率解析度才夠細（48 kHz ÷ 32768 ≈ 1.5 Hz 一格），能分辨只差幾 Hz 的左右耳音；不做時間平滑
      for (const an of [nodes.anL, nodes.anR]) { an.fftSize = 32768; an.smoothingTimeConstant = 0; }
      // splitter 的第 0 個輸出（左）接 anL、第 1 個輸出（右）接 anR。分析器不用接到喇叭也能運作
      splitter.connect(nodes.anL, 0);
      splitter.connect(nodes.anR, 1);
      // 兩個振盪器在「同一個時間點」開始，左右耳的相位才會對齊
      oscL.start(now); oscR.start(now);
      // 記住右耳振盪器，之後 setDeltaF 只要改它的頻率就能改變 Δf
      nodes.oscR = oscR;
      // push 可以一次加入好幾個元素
      nodes.sources.push(oscL, oscR);
    }
    // ---- 粉紅噪音背景（循環播放）----
    // （AI 臨場教練網站不會走這段，因為 coach.js 不開粉紅噪音）
    if (opts.noise) {
      // BufferSource：播放 ensure() 時預先做好的 10 秒噪音；loop = true 播完自動從頭再播
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      // 噪音的音量節點：src → g → out
      const g = ctx.createGain();
      g.gain.value = dbToGain(opts.noiseDb);
      src.connect(g).connect(out);
      src.start(now);
      // 加進 sources，停止時一起關掉
      nodes.sources.push(src);
    }
    if (opts.music) {
      // 音樂的路徑：音量 →（合併成單聲道）→（載波附近降一點音量）→ 輸出
      // 這兩個處理在 A、B 兩組完全相同，所以兩組的音樂仍然一模一樣，只差在有沒有雙耳節律純音
      // mg：音樂的音量。沒指定時用 -14 dB（約 0.2 倍），讓音樂當「背景」，不要蓋過雙耳節律純音
      const mg = ctx.createGain();
      mg.gain.value = dbToGain(opts.musicDb ?? -14);
      // tail：目前這條路線的「最後一個節點」。每多加一個處理，就把它接在 tail 後面，再把 tail 換成新節點
      let tail = mg;
      if (opts.musicMono) {
        // 左右聲道平均成一個聲道，再同時送到兩耳 → 音樂本身完全沒有左右差異，不會干擾雙耳節律
        // 技巧：用一個音量為 1 的 Gain 節點，強制它「只有 1 個聲道」（explicit = 照我說的聲道數），
        //   瀏覽器就會依喇叭規則（speakers）自動把左右混成一個聲道；之後接到立體聲輸出時再複製到兩耳
        const mono = ctx.createGain();
        mono.channelCount = 1;
        mono.channelCountMode = 'explicit';
        mono.channelInterpretation = 'speakers';
        // 接在目前路線的尾巴後面，並把「尾巴」換成 mono
        tail.connect(mono);
        tail = mono;
      }
      if (opts.musicCarveDb && opts.musicCarveDb < 0) {
        // 在載波～載波＋20 Hz 一帶把音樂降低幾 dB，純音比較不會被音樂蓋住
        // peaking 濾波器：只調整「中心頻率附近」一段頻率的音量（中心 = 載波 + 10 Hz，Q 越大範圍越窄）
        const eq = ctx.createBiquadFilter();
        eq.type = 'peaking';
        // 中心頻率：載波 + 10 Hz，剛好在左耳（載波）和右耳（載波 + Δf）兩個純音的中間附近
        eq.frequency.value = (opts.carrier || 200) + 10;
        // Q = 2.5：在 210 Hz 附近大約影響 ±40 Hz 的範圍，夠窄所以不會把整首音樂的低音都削掉
        eq.Q.value = 2.5;
        // 負的 dB = 降低音量（例如 -6 dB 約變一半）；上面的 if 已經確保它是負數
        eq.gain.value = opts.musicCarveDb;
        // 同樣的技巧：接上 eq，尾巴換成 eq
        tail.connect(eq);
        tail = eq;
      }
      // 處理完的音樂接到 out，和純音一起淡入淡出
      tail.connect(out);
      // 遮蔽檢查：量音樂在載波附近有多大聲（和純音比較）
      // 分析器只「旁聽」，不會改變聲音；設定和純音的分析器一樣（32768 點 FFT、不做時間平滑），兩邊才能公平比較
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
      // （coach.js 用 stream；AI 連不上時改用 stems 或 buffer）
      if (opts.music.type === 'buffer') {
        const src = ctx.createBufferSource();
        src.buffer = opts.music.buffer;
        src.loop = true; // 錄音比聲音期短時從頭循環
        // 接到音樂入口 mg，和純音同時（now）開始
        src.connect(mg);
        src.start(now);
        nodes.sources.push(src);
      } else if (opts.music.type === 'stream') {
        // nextTime：下一段音訊應該從幾秒開始播（0 = 還沒有任何一段）；chunks：已收到幾段
        nodes.stream = { nextTime: 0, chunks: 0 };
        // 三元運算子：要錄音就準備一個空的錄音盒（parts 存每一段、samples 記總長度），不錄就是 null
        this.recording = opts.record ? { parts: [], samples: 0 } : null;
      } else if (opts.music.type === 'stems') {
        this.nodes = nodes;
        // 第三個參數 false = 不是「中途切換」，所以不需要額外淡入（out 本身已經在淡入了）
        this.startStems(opts.music, now, false);
      }
    }
    // 全部建好後才存進 this.nodes，其他函式（setDeltaF、pushMusicPcm…）就能找到這些節點
    this.nodes = nodes;
    this.playing = true;
  }

  /**
   * 收到一段 AI 音樂串流（16-bit 整數、左右交錯、48 kHz）→ 依序排進播放時間軸
   * 同時存一份到錄音，給下一個音樂條件重播
   */
  // 輸入：arrayBuffer = 後端透過 WebSocket 送來的一段原始音訊（PCM：沒有壓縮的取樣值）
  // 名詞：PCM 16-bit = 每個取樣點是 -32768 ~ 32767 的整數；「左右交錯」= 左、右、左、右… 依序排列
  // 呼叫者：music.js 的 LiveMusic（每收到一段 WebSocket 二進位訊息就呼叫一次，大約每秒好幾次）。
  // 回傳：無。改變的東西：排一個新的 BufferSource 到時間軸上、n.stream.nextTime 往後推、錄音資料變多。
  // 白話比喻：像在排火車車廂，每收到一節車廂（一段音訊），就接在上一節的尾巴，火車才不會斷開。
  pushMusicPcm(arrayBuffer) {
    const n = this.nodes;
    // 已經不是串流模式（例如已停止或改用備援）就丟掉這段
    if (!n || !n.stream || !n.musicGain) return;
    // this.musicFormat 是 LiveMusic 收到後端的 format 訊息時設定的；還沒收到就假設 48 kHz 立體聲
    const fmt = this.musicFormat || { rate: MUSIC_RATE, channels: 2 }; // 後端會先告訴我們格式
    // ch：聲道數。只有明確是 1 才當單聲道，其他情況都當立體聲（2）
    const ch = fmt.channels === 1 ? 1 : 2;
    // Int16Array：用「每 2 個位元組 = 一個 16-bit 整數」的方式看待這段原始資料（不複製，只是換個角度讀）
    const i16 = new Int16Array(arrayBuffer);
    // frames：這段有幾個時間點（每個時間點包含 ch 個聲道的值）
    const frames = Math.floor(i16.length / ch);
    // 空的片段（0 個時間點）就不用處理
    if (!frames) return;
    // 建一個立體聲、長度 frames、取樣率跟後端一樣的 AudioBuffer（瀏覽器會自動換算成喇叭的取樣率）
    const buf = this.ctx.createBuffer(2, frames, fmt.rate);
    // L、R：左右聲道的數字陣列，下面的迴圈會把資料填進去
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    // 把整數換成 Web Audio 用的 -1 ~ 1 小數（除以 32768）；
    // 單聲道時 ch - 1 = 0，左右都取同一個值
    // 立體聲時：第 i 個時間點的左聲道在位置 2i、右聲道在 2i + 1（因為左、右、左、右交錯排）
    // 32768 = 2 的 15 次方，是 16-bit 整數的最大範圍，除以它就變成 -1 ~ 1
    for (let i = 0; i < frames; i++) {
      L[i] = i16[ch * i] / 32768;
      R[i] = i16[ch * i + ch - 1] / 32768;
    }
    // 每一段音訊都用一個新的 BufferSource 播放（BufferSource 只能 start 一次，用完即丟）
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(n.musicGain);
    const now = this.ctx.currentTime;
    // 緩衝：第一段或斷流後，延後 0.4 秒開始，避免一段一段斷斷續續
    // 判斷方式：預定的開始時間已經「快來不及」（不到現在 + 0.05 秒）→ 代表前面沒有排隊中的音訊了。
    // 0.4 秒是在「延遲小」和「網路偶爾慢一點也不會斷」之間取的折衷
    if (n.stream.nextTime < now + 0.05) n.stream.nextTime = now + 0.4;
    // 排在上一段結束的時間點播放，下一段再接在這段後面 → 一段接一段無縫播放
    src.start(n.stream.nextTime);
    // buf.duration：這段音訊有幾秒長；下一段就從「這段結束」的時間開始
    n.stream.nextTime += buf.duration;
    // chunks 計數可以讓畫面知道「已經開始收到音樂了」
    n.stream.chunks++;
    // 加入 sources 清單：停止時才能一起關掉
    n.sources.push(src);
    // 播完就從 sources 清單移除，避免清單越來越長
    // onended：播完時瀏覽器自動呼叫。indexOf 找出它在陣列中的位置（找不到是 -1），splice(i, 1) 從位置 i 刪掉 1 個
    src.onended = () => { const i = n.sources.indexOf(src); if (i >= 0) n.sources.splice(i, 1); };
    // 有開錄音、而且還沒超過 10 分鐘上限，才把這段存起來
    if (this.recording && this.recording.samples < MAX_RECORD_SEC * fmt.rate) {
      // 錄音一律存成左右交錯的立體聲
      // （單聲道時把每個值重複兩次：k >> 1 就是 k 除以 2 取整數）
      // 立體聲：slice 複製一份（不能直接存 i16，因為它只是借用 arrayBuffer 的資料）
      // 單聲道：Int16Array.from({ length: 長度 }, 產生函式) 建立新陣列，第 k 格填 i16[k >> 1]（0,0,1,1,2,2…）
      const st = ch === 2 ? i16.slice(0, frames * 2) : Int16Array.from({ length: frames * 2 }, (_, k) => i16[k >> 1]);
      // 為什麼存 16-bit 整數而不是小數：整數每個只佔 2 位元組，小數（Float32）要 4 位元組，省一半記憶體
      this.recording.parts.push(st);
      this.recording.samples += frames;
      // 記下取樣率，takeRecording() 重建 AudioBuffer 時要用
      this.recording.rate = fmt.rate;
    }
  }

  /** 播放途中改播一段音樂（AI 串流中斷時的備援；也可直接用來播錄音） */
  // 輸入：buffer = 要播放的 AudioBuffer；會循環播放，並在 2 秒內淡入。
  // 呼叫者：coach.js（LiveMusic 的 onError 觸發、改用音樂庫的歌時）。回傳：無。
  // 注意：已經排進時間軸的串流片段還是會播完（最多不到 1 秒），之後只剩這段新音樂。
  playMusicBuffer(buffer) {
    const n = this.nodes;
    // 沒有在播放、或這個條件沒有音樂通道 → 不做事
    if (!n || !n.musicGain) return;
    if (n.stream) n.stream = null; // 不再排入新的串流片段
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    // g：這段備援音樂自己的淡入節點（0 → 1，2 秒），讓切換時不會突然冒出來
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(1, now + 2);
    // 接到 musicGain：和原本的串流走同一條路（同樣的音量、單聲道、EQ 處理）
    src.connect(g).connect(n.musicGain);
    src.start(now);
    // 記進 sources，stop() 時才會一起停掉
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
  // 呼叫者：start()（一開始就用素材時）、playMusicStems()（播放途中切換過來時）。回傳：無。
  // 為什麼叫「等功率」：如果用直線（放鬆 1−a、專注 a），a = 0.5 時兩者各 0.5，聽起來會比較小聲；
  //   用 cos / sin 時 a = 0.5 兩者各約 0.707，0.707² + 0.707² = 1，聽起來音量一樣大。
  startStems(m, when, fadeIn) {
    const ctx = this.ctx;
    const n = this.nodes;
    const env = ctx.createGain();      // 中途切換過來時淡入
    // 三元運算子：要淡入就從 0 開始，不用淡入就直接是 1
    env.gain.setValueAtTime(fadeIn ? 0 : 1, when);
    if (fadeIn) env.gain.linearRampToValueAtTime(1, when + 2);
    // 路線：素材 → gC / gF（交叉淡化）→ env（整體淡入）→ musicGain（音樂入口）
    env.connect(n.musicGain);
    // gC：放鬆版（calm）的音量節點；gF：專注版（focus）的音量節點
    const gC = ctx.createGain(), gF = ctx.createGain();
    // first：一開始的喚醒度。重播時用時間表第一筆的「到 a」，否則用 a0（沒有則 0.4）
    const first = m.timeline && m.timeline.length ? m.timeline[0][2] : (m.a0 ?? 0.4);
    // (first × π) ÷ 2：把 0~1 的喚醒度換成 0~90 度（用弧度表示，π/2 = 90 度），再取 cos / sin
    gC.gain.setValueAtTime(Math.cos((first * Math.PI) / 2), when);
    gF.gain.setValueAtTime(Math.sin((first * Math.PI) / 2), when);
    // 兩個素材同時從同一個時間點開始循環播放（兩者長度一樣，所以會一直對齊）
    // for...of 加上 [buf, g] 解構：第一圈 buf = 放鬆版、g = gC；第二圈 buf = 專注版、g = gF。
    // 這樣同一段程式碼就能處理兩個素材，不用寫兩次
    for (const [buf, g] of [[m.calm, gC], [m.focus, gF]]) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      // 循環播放：素材播完會自動從頭再播，所以練習多久都不會沒聲音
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
      // slice(1)：跳過第 0 筆（那是起始值，上面已經設好了），其餘每一筆都在「開始時間 + t 秒」排程
      for (const [t, from, to, dur] of m.timeline.slice(1)) this.scheduleStems(from, to, dur, when + t);
      // map((x) => x.slice())：把時間表每一筆都複製一份（深一層的複製），避免改到原本那份時間表
      n.stems.timeline = m.timeline.map((x) => x.slice());
      n.stems.replay = true;
    }
    // 不再接收 AI 串流的片段（如果之前是串流模式）
    if (n.stream) n.stream = null;
  }

  /** 播放途中改用 AI 音樂素材（AI 串流中斷時的備援） */
  // 輸入：m = music.js 的 loadStems() 回傳的 { calm, focus }，再加上 a0（目前的喚醒度）。
  // 呼叫者：coach.js（AI 即時音樂斷線時）。回傳：無。
  // 用 currentTime 立刻開始，並傳 true 讓素材 2 秒淡入，聽起來是自然地換成另一段音樂。
  playMusicStems(m) {
    if (!this.nodes || !this.nodes.musicGain) return;
    // 只挑出需要的三個欄位傳過去（不傳 timeline，所以不是重播模式，閉環可以繼續調整）
    this.startStems({ calm: m.calm, focus: m.focus, a0: m.a0 }, this.ctx.currentTime, true);
  }

  /** 在時間 at 開始，用 dur 秒把喚醒度從 from 平順變到 to（分 8 段直線逼近等功率曲線） */
  // 為什麼分 8 段：Web Audio 只有「直線」或「指數」變化，沒有 cos/sin 曲線，
  // 所以把曲線切成 8 小段，每段用直線連起來，近似出等功率的變化。
  // 輸入：from 起點喚醒度、to 終點喚醒度、dur 過渡秒數、at 從聲音時鐘的第幾秒開始。
  // 呼叫者：startStems()（重播時間表）、setMusicArousal()（閉環即時調整）。回傳：無。
  scheduleStems(from, to, dur, at) {
    // this.nodes && this.nodes.stems：先確定 nodes 存在才去拿 stems，否則會出錯
    const st = this.nodes && this.nodes.stems;
    if (!st) return;
    // 過渡時間至少 0.05 秒（避免除以 0 或瞬間跳變）
    dur = Math.max(0.05, dur);
    // K = 8 段：段數越多越接近真正的曲線，但排程越多；8 段已經聽不出差別
    const K = 8;
    // 放鬆版用 cos、專注版用 sin，各自排程
    // 函式也可以放進陣列：f 在第一圈是 Math.cos、第二圈是 Math.sin，下面 f(...) 就會呼叫對應的函式
    for (const [g, f] of [[st.gC, Math.cos], [st.gF, Math.sin]]) {
      // p：這個素材的音量參數（AudioParam），可以排程未來的變化
      const p = g.gain;
      // 先取消 at 之後原本排好的變化，並「停在當下的值」；
      // 舊瀏覽器沒有 cancelAndHoldAtTime，就改成取消後手動設定起點的值
      // if (p.cancelAndHoldAtTime)：先檢查這個瀏覽器有沒有這個功能（有才呼叫），這叫「功能偵測」
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(at);
      else { p.cancelScheduledValues(at); p.setValueAtTime(f((from * Math.PI) / 2), at); }
      // 第 k 段的終點：喚醒度 = from + (to − from) × k/K（走了 k/K 的路），時間 = at + dur × k/K；
      // 在這個時間點把音量直線拉到 cos 或 sin(喚醒度 × 90°)
      for (let k = 1; k <= K; k++) p.linearRampToValueAtTime(f(((from + ((to - from) * k) / K) * Math.PI) / 2), at + (dur * k) / K);
    }
  }

  /** 閉環指令（素材模式）：喚醒度在 rampSec 秒內平順變到 target，並記進時間表（給下一個條件重播） */
  // 輸入：target 目標喚醒度（0~1）、rampSec 過渡秒數。不在素材模式或是重播中就不做事。
  // 呼叫者：coach.js 的閉環（素材模式時，每 5 秒一次，target 由 music.js 的 arousalFromDf 算出）。
  // 過渡 10 秒比呼叫間隔 5 秒長，所以音樂一直在「慢慢滑」，不會出現明顯的段落感。
  setMusicArousal(target, rampSec = 10) {
    const st = this.nodes && this.nodes.stems;
    // 重播中（st.replay）要完全照舊時間表，所以忽略新的指令
    if (!st || st.replay) return;
    // now：此刻的聲音時鐘（秒），這次過渡就從現在開始
    const now = this.ctx.currentTime;
    // 從「此刻實際的喚醒度」開始變（可能還在上一次過渡的途中）
    const from = this.musicArousal();
    this.scheduleStems(from, target, rampSec, now);
    // r3：四捨五入到小數第 3 位，讓時間表的數字精簡
    const r3 = (x) => Math.round(x * 1000) / 1000;
    // 記一筆：[距離開始幾秒, 從, 到, 過渡秒數]，格式和 startStems 重播時讀的一樣
    st.timeline.push([r3(now - st.t0), r3(from), r3(target), rampSec]);
  }

  /** 目前的喚醒度（素材模式；沒有素材時回傳 null） */
  // 做法：x = 從開始到現在經過幾秒；依序走過時間表中已經開始的每一筆變化，
  // 算出在那筆過渡中走到了幾成（k = 0~1），用直線內插得到目前的值。
  // 呼叫者：setMusicArousal()（找起點，從「此刻實際的喚醒度」開始變）。
  // 為什麼要自己算：Web Audio 排程的值不方便直接讀回「此刻」是多少，所以用時間表重新推算。
  musicArousal() {
    const st = this.nodes && this.nodes.stems;
    if (!st) return null;
    // x：素材開始播放到現在經過了幾秒
    const x = this.ctx.currentTime - st.t0;
    // 先用起始值（第 0 筆的「到 a」）
    let a = st.timeline[0][2];
    // 時間表是照時間先後排的，遇到「還沒開始」的那筆（t > x）就可以停了（break 跳出迴圈）
    for (const [t, from, to, dur] of st.timeline) {
      if (t > x) break;
      // 三元運算子：dur > 0 才算比例（最多 1 = 已完成），dur 是 0 代表瞬間完成，直接當 1
      const k = dur > 0 ? Math.min(1, (x - t) / dur) : 1;
      a = from + (to - from) * k;
    }
    return a;
  }

  /** 素材模式的時間表（同一個陣列，條件結束後拿去給下一個條件重播） */
  // 呼叫者：原專案的實驗流程（第一個音樂條件結束時存下來，第二個條件傳回 startStems 的 m.timeline）。
  // 回傳：時間表陣列；不是素材模式時回傳 null。
  stemsTimeline() {
    return this.nodes && this.nodes.stems ? this.nodes.stems.timeline : null;
  }

  /** 取出錄好的音樂（AudioBuffer），沒有錄到就回傳 null */
  // 取出後就清空錄音；錄不到 5 秒也當作沒錄到（太短不適合循環重播）。
  // 呼叫者：原專案的實驗流程（條件 A 或 B 的第一個音樂條件結束後）；AI 臨場教練網站不錄音。
  takeRecording() {
    // 先拿出來、再清空：之後就算又呼叫一次，也不會拿到同一份錄音
    const r = this.recording;
    this.recording = null;
    // 取樣率：錄音時記下的值；沒有就用預設的 48000
    const rate = (r && r.rate) || MUSIC_RATE;
    // rate × 5 = 5 秒的取樣點數
    if (!r || r.samples < rate * 5) return null;
    // 建一個剛好能裝下全部錄音的立體聲 AudioBuffer
    const buf = this.ctx.createBuffer(2, r.samples, rate);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    // k：目前寫到第幾個時間點（跨越所有片段一直往上數）
    let k = 0;
    // 把每一段「左右交錯的 16-bit 整數」拆回左、右聲道，並換成 -1 ~ 1 的小數
    // 外層：每一段錄音；內層：每次跳 2 格（i += 2），因為一個時間點佔「左、右」兩格
    for (const p of r.parts) {
      for (let i = 0; i < p.length; i += 2) { L[k] = p[i] / 32768; R[k] = p[i + 1] / 32768; k++; }
    }
    // 頭尾各淡入淡出 1 秒，循環播放時才不會「喀」一聲
    // fade：淡入淡出的長度（取樣點數）= 1 秒（rate 個點），但不超過全長的 1/4（避免很短的錄音整段都在淡）
    const fade = Math.min(rate, Math.floor(k / 4));
    // 開頭第 i 點和結尾倒數第 i 點都乘上 g = i/fade（0 → 接近 1），開頭漸大、結尾漸小
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      L[i] *= g; R[i] *= g; L[k - 1 - i] *= g; R[k - 1 - i] *= g;
    }
    return buf;
  }

  /** 讓 Δf 在 rampSec 秒內平滑變到 target（只改右耳頻率） */
  // 輸入：target 新的 Δf（Hz）、rampSec 過渡秒數。沒有純音（例如條件 C）就不做事。
  // 每 5 秒由 coach.js 的閉環呼叫一次。
  // 回傳：無。改變的東西：右耳振盪器的頻率排程、this.ramp、this.df。
  // 為什麼只改右耳：左耳固定在 carrier，右耳 = carrier + Δf，只改右耳就能改變兩耳的差（拍頻）。
  // 為什麼要慢慢滑 10 秒：頻率突然跳動聽起來很突兀，也可能讓人分心；慢慢變化比較不會被察覺。
  setDeltaF(target, rampSec = 10) {
    // 沒有在播放、或這個條件沒有純音 → 沒東西可調
    if (!this.nodes || !this.nodes.oscR) return;
    const now = this.ctx.currentTime;
    // 從「此刻實際的 Δf」開始滑（上一次的漸變可能還沒結束）
    const from = this.currentDeltaF();
    // f：右耳振盪器的「頻率」參數（AudioParam），可以排程未來的變化
    const f = this.nodes.oscR.frequency;
    // 取消原本排好的變化 → 設定起點 → 直線滑到 carrier + target；並記下這次漸變的資訊
    f.cancelScheduledValues(now);
    f.setValueAtTime(this.carrier + from, now);
    f.linearRampToValueAtTime(this.carrier + target, now + rampSec);
    // { from, ... }：屬性簡寫，等同 from: from；currentDeltaF() 會用這些資訊推算漸變途中的值
    this.ramp = { from, to: target, t0: now, dur: rampSec };
    // this.df 存的是「目標值」（漸變結束後的 Δf）
    this.df = target;
  }

  /** 目前實際播放中的 Δf（考慮漸變過程） */
  // k = 漸變已經完成幾成（0~1），用直線內插算出目前的值；沒有漸變時直接回傳 this.df。
  // 呼叫者：setDeltaF()（找起點）；需要知道「此刻實際 Δf」的地方也可以呼叫。回傳：數字（Hz）。
  // 例：從 10 Hz 滑到 6 Hz、共 10 秒，過了 5 秒 → k = 0.5 → 10 + (6 − 10) × 0.5 = 8 Hz。
  currentDeltaF() {
    if (!this.ramp || !this.ctx) return this.df;
    // Math.min(1, ...)：時間超過 dur 後 k 停在 1（漸變已完成），不會繼續往下算
    const k = Math.min(1, (this.ctx.currentTime - this.ramp.t0) / this.ramp.dur);
    return this.ramp.from + (this.ramp.to - this.ramp.from) * k;
  }

  /**
   * 實際量測左右聲道的純音頻率（證明左右耳確實分開）
   * 回傳 { L: {f, db}, R: {f, db}, crossL, crossR }
   *   crossL = 左聲道裡「右耳頻率」的強度（相對左耳主頻，dB）；越低代表串音越少
   */
  //   mask = 遮蔽檢查的結果（見 maskReport）；沒有純音時回傳 null
  // 呼叫者：原專案的實驗流程畫面（顯示「左耳 200 Hz、右耳 206 Hz」這種量測結果）；AI 臨場教練網站沒有用到。
  // 為什麼要量：用實際播放出來的聲音證明「左右耳確實是不同頻率、而且沒有互相混到」，
  //   這是雙耳節律能成立的前提，報告時可以拿來當證據。
  channelReport() {
    const n = this.nodes;
    // 沒有純音分析器（例如沒開純音）就無法量測
    if (!n || !n.anL) return null;
    const sr = this.ctx.sampleRate;
    // read：從一個頻譜分析器讀出頻譜（每一格頻率的音量 dB），在 80–600 Hz 之間找最大聲的那一格（= 純音的頻率）
    //   binHz：每一格代表幾 Hz；回傳 { f: 頻率, db: 音量, spec: 整個頻譜, binHz }
    const read = (an) => {
      // frequencyBinCount = fftSize 的一半（16384 格）：FFT 的結果只有前一半有用（後一半是鏡像）
      const d = new Float32Array(an.frequencyBinCount);
      // 把「此刻」的頻譜填進 d：d[i] = 第 i 格頻率的音量（dB，通常是負數，越接近 0 越大聲）
      an.getFloatFrequencyData(d);
      // 例：48000 ÷ 32768 ≈ 1.46 Hz，所以 d[137] 大約代表 200 Hz
      const binHz = sr / an.fftSize;
      // 80–600 Hz：載波的合理範圍，只在這裡找，避免被極低頻的雜訊或高頻干擾誤判
      // Math.floor 向下取整、Math.ceil 向上取整，讓範圍「寧可多包一點」
      const k0 = Math.floor(80 / binHz), k1 = Math.ceil(600 / binHz);
      // 找最大值的標準寫法：先假設第一格最大，逐格比較，遇到更大的就記下它的位置 k
      let k = k0;
      for (let i = k0; i <= k1; i++) if (d[i] > d[k]) k = i;
      // 拋物線內插（dB 尺度）讓頻率更精確
      // （用最高點和左右兩格畫一條拋物線，拋物線頂點的位置比「格子中心」更接近真正的頻率；delta 介於 -0.5~0.5 格）
      // a、b、c：最高點左邊一格、最高點、右邊一格的音量
      const a = d[k - 1], b = d[k], c = d[k + 1];
      // den：拋物線公式的分母；是 0 代表三點在一直線上（沒有明顯的頂點），就不修正（delta = 0）
      const den = a - 2 * b + c;
      // 修正量限制在 ±0.5 格內：頂點不應該跑出最高點這一格的範圍
      const delta = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
      // 頻率 = (格子編號 + 修正量) × 每格幾 Hz
      return { f: (k + delta) * binHz, db: b, spec: d, binHz };
    };
    // 分別量左耳和右耳
    const L = read(n.anL), R = read(n.anR);
    // levelAt：在頻譜 x 中，取頻率 f 附近（前後各一格）最大的音量（dB）
    // 為什麼看前後各一格：頻率不一定剛好落在格子中心，能量會分散到隔壁格
    const levelAt = (x, f) => {
      // 頻率 f 對應到第幾格（四捨五入）
      const k = Math.round(f / x.binHz);
      return Math.max(x.spec[k - 1], x.spec[k], x.spec[k + 1]);
    };
    // 差不到 2 格（約 3 Hz）就分辨不出來，當作同頻
    const sameFreq = Math.abs(L.f - R.f) < 2 * L.binHz; // Δf = 0 時兩耳同頻，串音無法區分
    // 串音（crosstalk）：左聲道裡混進了多少右耳的聲音。
    //   例：crossL = -60 代表混進來的右耳聲音比左耳主音小 60 dB（只剩 1/1000），可以說左右完全分開。
    // 三元運算子：同頻時無法區分，回傳 null（畫面會顯示「無法量測」）
    // maskReport 用左右耳中「比較小聲」的那個純音來比，是最保守的檢查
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
  // 呼叫者：channelReport()。
  // 「遮蔽」（masking）：大的聲音會把頻率相近的小聲音「蓋掉」，讓人聽不到。音樂如果在載波附近太大聲，
  //   雙耳節律純音就會被蓋住而失去效果，所以要量。
  maskReport(toneDb) {
    const n = this.nodes;
    // 沒有音樂分析器、或純音音量不是正常數字 → 無法比較
    if (!n || !n.anM || !Number.isFinite(toneDb)) return null;
    const an = n.anM;
    // 和 channelReport 的 read 一樣：讀出音樂此刻的頻譜
    const d = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(d);
    const binHz = this.ctx.sampleRate / an.fftSize;
    // k0 至少是 1：第 0 格是「直流」（0 Hz），不是真的聲音，不列入
    const k0 = Math.max(1, Math.floor((this.carrier - 15) / binHz));
    const k1 = Math.ceil((this.carrier + 35) / binHz);
    // mx：範圍內音樂最大聲的音量。從 -Infinity（負無限大）開始，任何數都比它大
    let mx = -Infinity;
    for (let k = k0; k <= k1; k++) if (d[k] > mx) mx = d[k];
    // -160 dB 幾乎等於完全沒聲音（瀏覽器在靜音時會回報非常小的數字）
    if (!Number.isFinite(mx) || mx < -160) return null; // 音樂還沒開始（完全安靜）
    // 例：純音 -30 dB、音樂 -45 dB → 回傳 15，代表純音比音樂大 15 dB，聽得很清楚
    return toneDb - mx;
  }

  /** 淡出後停止 */
  // 輸入：fadeSec 淡出秒數。
  // 步驟：總音量從目前的值直線降到 0 → 所有聲音來源在淡出結束後停止 → 稍後把節點從喇叭斷開。
  // this.nodes 立刻設成 null，所以停止過程中送來的新串流片段等都會被忽略。
  // 呼叫者：coach.js（練習結束時，聲音慢慢消失）、stopNow()（fadeSec = 0.05）。回傳：無。
  stop(fadeSec = 2) {
    // 本來就沒有在播放 → 不用做事
    if (!this.nodes) return;
    // 解構：從 this.nodes 拿出 out（總淡出節點）和 sources（所有發聲來源）
    const { out, sources } = this.nodes;
    const now = this.ctx.currentTime;
    // 先取消之後排好的變化（例如還在進行的 2 秒淡入），
    // 再把「現在的音量」釘成起點，最後從這裡直線降到 0 —— 這樣不管原本在什麼狀態都能平順淡出
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + fadeSec);
    // sources.slice()：先複製一份清單再逐一處理，因為停止時 onended 會從原清單刪除項目，邊走邊刪容易漏掉。
    // 每個來源都排在「淡出結束後再多 0.05 秒」停止；已經停止的來源再呼叫 stop 會出錯，所以用 try...catch 包住
    sources.slice().forEach((s) => { try { s.stop(now + fadeSec + 0.05); } catch (e) { /* 已停止 */ } });
    // setTimeout 的時間單位是毫秒，所以「秒 × 1000」；多等 0.2 秒確保聲音真的都停了才斷開
    setTimeout(() => { try { out.disconnect(); } catch (e) { /* 已斷開 */ } }, (fadeSec + 0.2) * 1000);
    // 注意：這裡不用等淡出結束就清空，聲音節點會在背景照排程自己淡出
    this.nodes = null;
    this.playing = false;
  }

  // stopNow：幾乎立刻停止（只用 0.05 秒極短淡出，避免「喀」聲）
  // 呼叫者：start()（開始新條件前先清掉舊的，避免兩組聲音疊在一起）。
  // if (this.nodes)：沒有在播放就不用停。
  // 「喀」聲的原因：聲波在不是 0 的位置被突然切斷，喇叭振膜瞬間跳回原位就會發出喀一聲。
  stopNow() { if (this.nodes) this.stop(0.05); }

  /** 耳機左右聲道測試：只在某一邊播 1 秒的提示音 */
  // 輸入：side = 'L'（左耳，440 Hz）或其他值（右耳，660 Hz）。
  // 用 StereoPanner（左右聲道定位）把聲音完全放到一邊（-1 = 最左、1 = 最右），前後各有很短的淡入淡出。
  // 呼叫者：原專案耳機測試畫面的「左耳 / 右耳」按鈕（AI 臨場教練網站沒有用到）。
  // 回傳：Promise（聲音排程好就完成，不等播完）。用途：確認耳機左右沒有戴反，雙耳節律才會正確。
  // 為什麼左右用不同音高：440 Hz（A4，「啦」）和 660 Hz 差很多，使用者更容易分辨是哪一邊。
  async testChannel(side) {
    await this.ensure();
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    // 沒有設定 type，振盪器預設就是 sine（正弦波）
    osc.frequency.value = side === 'L' ? 440 : 660;
    const g = ctx.createGain();
    // 音量包絡（envelope）：0 → 0.05 秒升到 0.25 → 維持到 0.9 秒 → 0.1 秒降到 0
    // 0.25 的音量不大，避免使用者耳機音量開很大時被嚇到
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.25, now + 0.05);
    g.gain.setValueAtTime(0.25, now + 0.9);
    g.gain.linearRampToValueAtTime(0, now + 1);
    // 三元運算子：'L' → -1（全部在左耳），其他 → 1（全部在右耳）
    const pan = ctx.createStereoPanner();
    pan.pan.value = side === 'L' ? -1 : 1;
    // 直接接到 master（不經過條件的 out），所以就算正在播放其他聲音也能測試
    osc.connect(g).connect(pan).connect(this.master);
    osc.start(now);
    // 比音量歸零（1 秒）晚一點點才停止，確保停止時已經完全安靜
    osc.stop(now + 1.05);
  }

  /**
   * 雙耳節律示範：
   *   第 1 段：只有左耳 200 Hz（2.5 秒）
   *   第 2 段：只有右耳 204 Hz（2.5 秒）
   *   第 3 段：兩耳同時（10 秒）→ 會聽到每秒 4 下的「嗚哇」；拿掉一邊耳機，嗚哇就消失
   * onStep(stepIndex) 讓畫面顯示目前在哪一段
   */
  // 呼叫者：原專案說明頁的「試聽雙耳節律」按鈕（AI 臨場教練網站沒有用到）。
  // 回傳：Promise（排程好就完成，示範本身約 16 秒）。
  // 這是讓使用者「親耳體驗」拍頻的教學功能：先分別聽左右兩個音，再一起聽，就能感受到差別。
  async demoBinaural(onStep) {
    await this.ensure();
    // 如果上一次示範還在跑，先把它停掉，避免兩個示範疊在一起
    if (this.demoStop) this.demoStop();
    const ctx = this.ctx;
    // 延後 0.1 秒開始：給瀏覽器一點時間把所有排程設定好，開頭才不會被切掉
    const t0 = ctx.currentTime + 0.1;
    // 和 start() 一樣：用 merger 把左右耳完全分開
    const merger = ctx.createChannelMerger(2);
    const gl = ctx.createGain(), gr = ctx.createGain();
    // 一開始兩邊都靜音，之後由 on() 決定什麼時候發聲
    gl.gain.value = 0; gr.gain.value = 0;
    const oscL = ctx.createOscillator(), oscR = ctx.createOscillator();
    // 200 和 204 Hz：相差 4 Hz → 每秒 4 下拍頻，速度剛好容易聽出來
    oscL.frequency.value = 200; oscR.frequency.value = 204;
    // 左振盪器 → 左音量 → 左聲道；右振盪器 → 右音量 → 右聲道；合併後直接接到總音量 master
    oscL.connect(gl).connect(merger, 0, 0);
    oscR.connect(gr).connect(merger, 0, 1);
    merger.connect(this.master);
    // level：示範時每個純音的音量（0.22，和耳機測試差不多，舒服不刺耳）
    const level = 0.22;
    // on：讓音量節點 g 在時間 a 到 b 之間「發聲」（0.1 秒淡入、0.1 秒淡出），其他時間是 0
    const on = (g, a, b) => { g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(level, a + 0.1); g.gain.setValueAtTime(level, b - 0.1); g.gain.linearRampToValueAtTime(0, b); };
    // 時間表：左耳 0~2.5 秒 → 停 0.3 秒 → 右耳 2.8~5.3 秒 → 停 0.3 秒 → 兩耳一起 5.6~15.6 秒
    on(gl, t0, t0 + 2.5);
    on(gr, t0 + 2.8, t0 + 5.3);
    on(gl, t0 + 5.6, t0 + 15.6);
    on(gr, t0 + 5.6, t0 + 15.6);
    // 振盪器從頭到尾都在跑，只是靠音量決定聽不聽得到；15.8 秒（最後淡出後）才真的停止
    oscL.start(t0); oscR.start(t0);
    oscL.stop(t0 + 15.8); oscR.stop(t0 + 15.8);
    // 在每一段開始時（以及結束時，i = 3）通知畫面
    // map 把 4 個時間點（毫秒）各自變成一個 setTimeout 計時器，回傳的計時器編號存成陣列，之後可以取消。
    // + 100 毫秒是配合上面 t0 延後的 0.1 秒；onStep && onStep(i)：有傳 onStep 才呼叫
    // 0、2800、5600、15700 毫秒 = 第 1、2、3 段開始和示範結束的時間（對應上面的時間表）
    const timers = [0, 2800, 5600, 15700].map((ms, i) => setTimeout(() => onStep && onStep(i), ms + 100));
    // demoStop：提前中止示範的函式（清掉計時器、停止振盪器、斷開節點）
    // 呼叫者：畫面的「停止示範」按鈕，或下一次 demoBinaural() 開始時。
    // 這個函式是「閉包」：它記得這次示範的 timers、oscL、oscR、merger，之後呼叫時還能用到它們
    this.demoStop = () => {
      // forEach(clearTimeout)：把每個計時器編號都交給 clearTimeout 取消
      timers.forEach(clearTimeout);
      try { oscL.stop(); oscR.stop(); } catch (e) { /* 已停止 */ }
      try { merger.disconnect(); } catch (e) { /* 已斷開 */ }
      // 清掉自己，代表「目前沒有示範在跑」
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
  // 呼叫者：coach.js 的備援函式，在後端、素材、音樂庫都拿不到音樂時（第 4 順位的最後備援）；
  //   拿到的 AudioBuffer 再用 start({ music: { type: 'buffer', buffer } }) 或 playMusicBuffer() 播放。
  // 為什麼是 async：startRendering() 要花一點時間算（通常不到 1 秒），回傳的是 Promise。
  // 為什麼用固定種子：A、B 兩個條件、每位受試者聽到的離線音樂都完全相同，實驗才公平。
  async renderAmbient(seconds = 64) {
    // 快取（cache）：算過就直接用，不用每次重算
    if (this.ambientCache) return this.ambientCache;
    const sr = 48000;
    // tail：多算 6 秒，讓最後的音符和殘響自然消失（之後再疊回開頭）
    const tail = 6;
    // OfflineAudioContext(聲道數, 總取樣點數, 取樣率)：2 聲道、(64 + 6) 秒長、48 kHz
    const off = new OfflineAudioContext(2, sr * (seconds + tail), sr);
    // 種子 20261105：只是一個固定的起始數字（看起來像日期），換別的數字會得到另一首不同的音樂
    let seed = 20261105;
    // rand：自製的「偽隨機數」產生器（線性同餘法），種子固定，所以每次產生的數字順序都一樣 → 音樂每次都相同
    //   1664525 和 1013904223 是常用的經典參數；>>> 0 把結果限制成 32 位元的正整數（等於除以 2^32 取餘數）；
    //   最後除以 4294967296（= 2^32）變成 0~1 之間的小數，用法就跟 Math.random() 一樣
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    // midi：把 MIDI 音符編號換成頻率（69 號 = A4 = 440 Hz，每差 12 號差一個八度）
    const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

    // 殘響：用衰減的雜訊當作房間的衝擊響應
    // 衝擊響應（impulse response）：在房間裡拍一下手，錄到的「回音如何慢慢消失」的聲音。
    // 這裡長度 3 秒；每一點 = 隨機雜訊 × (1 − 進度)³，越後面越小聲，模擬回音漸漸消失
    const ir = off.createBuffer(2, sr * 3, sr);
    // 左右聲道各自用不同的雜訊，殘響聽起來比較寬廣
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      // i / d.length = 進度（0 → 1）；(1 − 進度)³ 從 1 很快降到 0，回音一開始大、後面迅速變小
      for (let i = 0; i < d.length; i++) d[i] = (rand() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    }
    // Convolver（摺積器）：用上面的衝擊響應，讓聲音聽起來像在房間裡（加上回音）
    // 「摺積」的白話：把每一個聲音都套上這段回音的形狀再疊加，結果就像在那個房間裡演奏
    const verb = off.createConvolver();
    verb.buffer = ir;
    // 混音：原聲（dry）0.8 倍 + 殘響（verb）0.35 倍
    const verbGain = off.createGain(); verbGain.gain.value = 0.35;
    const dry = off.createGain(); dry.gain.value = 0.8;
    // 低通濾波器（lowpass）：只讓 2200 Hz 以下的聲音通過，去掉刺耳的高頻，聲音更柔和
    const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    // 路線分成兩條，最後在 off.destination（離線輸出）相加：
    //   lp → dry → 輸出（乾淨的原聲）
    //   lp → verb → verbGain → 輸出（加了回音的聲音）
    lp.connect(dry).connect(off.destination);
    lp.connect(verb).connect(verbGain).connect(off.destination);

    // 4 個和弦的 MIDI 音符（第一個是低音）：Cmaj7、Am7、Fmaj7、G6
    // 例：Cmaj7 = [48 低音 C3, 60 C4, 64 E4, 67 G4, 71 B4]；每差 1 號 = 差一個半音（鋼琴上相鄰的鍵）
    const chords = [[48, 60, 64, 67, 71], [45, 57, 60, 64, 67], [41, 57, 60, 64, 69], [43, 55, 59, 62, 64]];
    const step = seconds / 8; // 8 個和弦（4 個和弦重複兩次）
    // 64 秒 ÷ 8 = 每個和弦 8 秒
    for (let c = 0; c < 8; c++) {
      // c % 4：c 除以 4 的餘數（0,1,2,3,0,1,2,3），讓 4 個和弦輪流出現兩次
      const notes = chords[c % 4];
      // t：這個和弦從第幾秒開始
      const t = c * step;
      // 和弦鋪底：每個音用兩個振盪器，音高各偏 -4 / +4 音分（cent，半音的 1/100），
      // 兩者微微不同步會產生溫暖、飽滿的「合唱」感。低音用正弦波、其他音用三角波；
      // 每個和弦 2.5 秒淡入、結束時 3 秒淡出（和下一個和弦重疊），並依音的高低左右擺放
      // forEach((m, j) => ...)：m = 音符編號、j = 它是和弦中的第幾個音（0 = 低音）
      notes.forEach((m, j) => {
        for (const detune of [-4, 4]) {
          const o = off.createOscillator();
          // 三角波（triangle）比正弦波多一點泛音，聽起來比較像樂器，但仍然柔和
          o.type = j === 0 ? 'sine' : 'triangle';
          o.frequency.value = midi(m);
          o.detune.value = detune;
          const g = off.createGain();
          // 低音 0.10、其他音 0.045：低音只有一個但要撐住整體；其他 4 個音 × 2 個振盪器，各自小聲一點以免太吵
          const peak = (j === 0 ? 0.10 : 0.045);
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(peak, t + 2.5);
          g.gain.setValueAtTime(peak, t + step - 0.5);
          g.gain.linearRampToValueAtTime(0, t + step + 2.5);
          const pan = off.createStereoPanner();
          // (j − 2) × 0.25：j = 0~4 → -0.5, -0.25, 0, 0.25, 0.5，五個音從左到右散開
          pan.pan.value = (j - 2) * 0.25;
          o.connect(g).connect(pan).connect(lp);
          // 比淡出結束（step + 2.5）再晚 0.1 秒才停，確保停止時音量已經是 0
          o.start(t); o.stop(t + step + 2.6);
        }
      });
      // 鐘聲琶音：每 1 秒一個和弦內的高八度音
      // 約 35% 的機率跳過（留白），音符位置和左右擺放也稍微隨機，聽起來比較自然
      for (let k = 0; k < step; k += 1) {
        // continue：跳過這一圈剩下的程式，直接進入下一圈（這一秒就不放鐘聲）
        if (rand() < 0.35) continue;
        // notes[1 + 0~3]：從和弦的第 2~5 個音（不含低音）隨機挑一個；+ 12 = 高一個八度
        const m = notes[1 + Math.floor(rand() * 4)] + 12;
        // tt：實際發聲時間，在整秒後隨機晚 0~0.2 秒，避免像節拍器一樣死板
        const tt = t + k + rand() * 0.2;
        const o = off.createOscillator();
        o.type = 'sine';
        o.frequency.value = midi(m);
        const g = off.createGain();
        // 鐘聲的音量形狀：0.02 秒快速敲響到 0.05，再用「指數」方式在 2.5 秒內慢慢消失，
        //   這很像真的鐘或鋼琴：敲下去最大聲，然後餘音越來越小。
        //   指數變化不能變到 0（數學上永遠到不了），所以終點用很小的 0.0005
        g.gain.setValueAtTime(0, tt);
        g.gain.linearRampToValueAtTime(0.05, tt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0005, tt + 2.5);
        const pan = off.createStereoPanner();
        // rand() × 1.2 − 0.6：隨機落在 -0.6 ~ 0.6（偏左到偏右，但不會只在一邊耳朵）
        pan.pan.value = rand() * 1.2 - 0.6;
        // 鐘聲也接到 lp（低通濾波器），和和弦一起經過同樣的柔化和殘響
        o.connect(g).connect(pan).connect(lp);
        o.start(tt); o.stop(tt + 2.6);
      }
    }
    // 開始離線運算，等整段聲音算完
    // 上面所有的 start / stop / ramp 都只是「排程」；這一行才真正開始計算，await 等到全部算完
    const full = await off.startRendering();
    // 把超過 seconds 的尾巴疊回開頭，做成無縫循環
    // 最後再正規化：讓最大的振幅剛好是 0.9（留一點空間，避免破音）
    // n：最後成品的取樣點數（剛好 seconds 秒，不含尾巴）
    const n = sr * seconds;
    // 三元運算子：已經有 AudioContext 就用它建 buffer；還沒有（使用者還沒點擊）就直接 new AudioBuffer
    const buf = this.ctx ? this.ctx.createBuffer(2, n, sr) : new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
    for (let ch = 0; ch < 2; ch++) {
      // src：算好的完整聲音（含 6 秒尾巴）；dst：要交出去的成品
      const src = full.getChannelData(ch), dst = buf.getChannelData(ch);
      // subarray(0, n)：取前 n 個點（不複製，只是「看其中一段」）；set 再把它們整批複製進 dst
      dst.set(src.subarray(0, n));
      // 尾巴第 i 點疊加到開頭第 i − n 點：循環播放時，結尾的回音會自然地延續到開頭，聽不出接縫
      for (let i = n; i < src.length; i++) dst[i - n] += src[i];
      // 找最大振幅，然後把整段乘上 0.9 ÷ peak，讓最大值剛好是 0.9
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(dst[i]));
      if (peak > 0) for (let i = 0; i < n; i++) dst[i] *= 0.9 / peak;
    }
    // 存進快取，下次呼叫直接回傳
    this.ambientCache = buf;
    return buf;
  }
}
// ============================================================
// AudioEngine 類別結束。
// 給報告用的重點整理：
//   1. 雙耳節律 = 左耳 carrier Hz、右耳 carrier + Δf Hz，兩耳完全分開（ChannelMerger），大腦自己產生 Δf 的拍頻。
//   2. 閉環 = coach.js 每 5 秒依心率算出新的 Δf，呼叫 setDeltaF()，右耳頻率在 10 秒內慢慢滑過去。
//   3. 音樂 = 疊在純音上面的背景，有 4 種來源（AI 串流 → 預生成素材 → 音樂庫 → 離線合成），一個不行就換下一個。
//   4. 所有音量變化都用「慢慢變」（ramp），避免突兀的聲音和喀聲。
// ============================================================
