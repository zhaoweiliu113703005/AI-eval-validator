// ============================================================
// 閉環調控規則（只用在條件 A）
// 每 5 秒讀一次心率，與「個人基線」比較：
//   心率 > 基線 × 1.10            → 放鬆模式：Δf 落在 6–10 Hz（α/θ）
//   心率 < 基線 × 1.05            → 專注模式：Δf 落在 14–20 Hz（β）
//   介於兩者之間                    → 維持原本模式（遲滯，避免來回切換）
// 模式內的 Δf 依「離門檻多遠」線性調整：
//   放鬆模式：剛超過門檻 = 10 Hz，超過基線 10% 以上 = 6 Hz
//   專注模式：剛低於門檻 = 14 Hz，低於門檻 10% 以上 = 20 Hz
// ============================================================

const clamp01 = (x) => Math.max(0, Math.min(1, x));

export class ClosedLoop {
  constructor(settings, baseline) {
    this.s = settings;
    this.baseline = baseline;
    this.up = baseline * settings.upRatio;     // 進入放鬆模式的門檻
    this.down = baseline * settings.downRatio; // 回到專注模式的門檻
    this.mode = null;
    this.switches = 0;
    this.df = null;
  }

  /** 傳入目前心率，回傳 { mode, df, changed } */
  update(hr) {
    const s = this.s;
    const prev = this.mode;
    if (hr === null || !Number.isFinite(hr)) {
      // 量不到心率時維持原狀；一開始就量不到則預設專注模式
      if (!this.mode) { this.mode = 'focus'; this.df = (s.focusMin + s.focusMax) / 2; }
      return { mode: this.mode, df: this.df, changed: false };
    }
    if (hr > this.up) this.mode = 'relax';
    else if (hr < this.down) this.mode = 'focus';
    else if (!this.mode) this.mode = 'focus';

    const span = 0.10 * this.baseline;
    if (this.mode === 'relax') {
      const k = clamp01((hr - this.up) / span);
      this.df = s.relaxMax - k * (s.relaxMax - s.relaxMin);
    } else {
      const k = clamp01((this.down - hr) / span);
      this.df = s.focusMin + k * (s.focusMax - s.focusMin);
    }
    this.df = Math.round(this.df * 10) / 10;
    const changed = prev !== null && prev !== this.mode;
    if (changed) this.switches++;
    return { mode: this.mode, df: this.df, changed };
  }
}
