// ============================================================
// 閉環調控規則（只用在條件 A）
// 每 5 秒讀一次心率，與「個人基線」比較：
//   心率 > 基線 × 1.10            → 放鬆模式：Δf 落在 6–10 Hz（α/θ）
//   心率 < 基線 × 1.05            → 專注模式：Δf 落在 14–20 Hz（β）
//   介於兩者之間                    → 維持原本模式（遲滯，避免來回切換）
// 模式內的 Δf 依「離門檻多遠」線性調整：
//   放鬆模式：剛超過門檻 = 10 Hz，超過基線 10% 以上 = 6 Hz
//   專注模式：剛低於門檻 = 14 Hz，低於門檻 10% 以上 = 20 Hz
//
// 名詞小解釋：
//   閉環（closed loop）：量到的結果（心率）會回頭影響輸出（音樂），輸出又影響身體，形成一個迴圈。
//   Δf（delta f）：雙耳節拍（binaural beat）左右耳兩個音的頻率差。例如左耳 200 Hz、右耳 208 Hz，
//                  大腦會感覺到 8 Hz 的「拍」。一般認為 α/θ 波（約 4–12 Hz）和放鬆有關，β 波（約 13–30 Hz）和專注有關。
//   基線（baseline）：使用者剛開始靜坐休息時量到的平均心率，當作「這個人平常的心率」。
//   遲滯（hysteresis）：進入和離開某個模式用不同的門檻，中間留一段緩衝區，避免心率在門檻附近抖動時一直切換。
//
// 在 AI 臨場教練網站中：coach.js 每 5 秒呼叫一次 update(心率)，
// 再把回傳的 df 交給 audio.js 調整雙耳節拍，並交給 music.js 調整 AI 音樂的風格。
// ============================================================

// clamp01：把數字限制在 0 到 1 之間（小於 0 變 0，大於 1 變 1）。
// 輸入：任意數字 x；輸出：0~1 之間的數字。
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// ClosedLoop：閉環控制器。記住目前的模式（relax 放鬆 / focus 專注）和 Δf，
// 每次收到新心率就決定要不要換模式、Δf 要調成多少。
export class ClosedLoop {
  // 建構子
  // 輸入：settings 設定（含 upRatio、downRatio、relaxMin/Max、focusMin/Max，見 coach.js 的 SETTINGS）
  //       baseline 個人基線心率（每分鐘幾下，bpm）
  constructor(settings, baseline) {
    this.s = settings;
    this.baseline = baseline;
    this.up = baseline * settings.upRatio;     // 進入放鬆模式的門檻
    this.down = baseline * settings.downRatio; // 回到專注模式的門檻
    // mode：目前模式，'relax' 或 'focus'；一開始還沒決定所以是 null
    this.mode = null;
    // switches：到目前為止模式切換了幾次（可用來統計）
    this.switches = 0;
    // df：目前的 Δf（單位 Hz）；一開始還沒算所以是 null
    this.df = null;
  }

  /** 傳入目前心率，回傳 { mode, df, changed } */
  // update：每 5 秒被呼叫一次的主要函式。
  // 輸入：hr 目前心率（bpm），量不到時是 null
  // 輸出：{ mode: 目前模式, df: 這次的 Δf（Hz，取到小數第一位）, changed: 這次有沒有切換模式 }
  update(hr) {
    const s = this.s;
    const prev = this.mode;
    if (hr === null || !Number.isFinite(hr)) {
      // 量不到心率時維持原狀；一開始就量不到則預設專注模式
      if (!this.mode) { this.mode = 'focus'; this.df = (s.focusMin + s.focusMax) / 2; }
      return { mode: this.mode, df: this.df, changed: false };
    }
    // 決定模式：高於上門檻 → 放鬆；低於下門檻 → 專注；
    // 在兩個門檻中間 → 保持原來的模式（遲滯）；如果還沒有模式就先用專注
    if (hr > this.up) this.mode = 'relax';
    else if (hr < this.down) this.mode = 'focus';
    else if (!this.mode) this.mode = 'focus';

    // span：「離門檻多遠才算調到最極端」的距離 = 基線的 10%
    const span = 0.10 * this.baseline;
    if (this.mode === 'relax') {
      // k = 心率超過上門檻多少（0 = 剛好在門檻，1 = 超過 10% 基線以上）
      // k 越大 → Δf 越往 relaxMin（6 Hz）靠，越偏向深度放鬆
      const k = clamp01((hr - this.up) / span);
      this.df = s.relaxMax - k * (s.relaxMax - s.relaxMin);
    } else {
      // k = 心率低於下門檻多少；k 越大 → Δf 越往 focusMax（20 Hz）靠
      // 注意：心率落在兩門檻中間且維持專注模式時，(this.down - hr) 是負的，clamp01 會讓 k = 0 → Δf = focusMin
      const k = clamp01((this.down - hr) / span);
      this.df = s.focusMin + k * (s.focusMax - s.focusMin);
    }
    // 四捨五入到小數第一位（例如 8.4 Hz），避免數字太瑣碎
    this.df = Math.round(this.df * 10) / 10;
    // 判斷這次是否「切換」了模式：第一次決定模式（prev 是 null）不算切換
    const changed = prev !== null && prev !== this.mode;
    if (changed) this.switches++;
    return { mode: this.mode, df: this.df, changed };
  }
}
