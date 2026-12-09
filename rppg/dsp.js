// ============================================================
// 數位訊號處理（DSP）工具
// rPPG 心率估計的核心步驟都在這裡：
//   1. resample  把不等間隔的影格取樣，內插成固定 30 Hz
//   2. pos       POS 演算法（Wang et al., 2017）從 RGB 取出脈搏訊號
//   3. bandpass  帶通濾波 0.7–3.0 Hz（42–180 BPM）
//   4. spectrum  加 Hann 視窗後做 FFT，得到功率譜
//   5. analyze   找功率譜峰值 → 心率；計算 SNR（訊號雜訊比）
// ============================================================

export function mean(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : NaN;
}

export function std(a) {
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return a.length ? Math.sqrt(s / a.length) : NaN;
}

export function median(a) {
  const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!b.length) return NaN;
  const mid = Math.floor(b.length / 2);
  return b.length % 2 ? b[mid] : (b[mid - 1] + b[mid]) / 2;
}

/**
 * 線性內插重新取樣
 * t：原始時間（秒，遞增），x：原始數值
 * 從 tStart 開始，以 fs 取樣 n 點
 */
export function resample(t, x, tStart, fs, n) {
  const out = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = tStart + i / fs;
    while (j < t.length - 2 && t[j + 1] < ti) j++;
    const t0 = t[j], t1 = t[j + 1] ?? t[j];
    const w = t1 > t0 ? Math.min(1, Math.max(0, (ti - t0) / (t1 - t0))) : 0;
    out[i] = x[j] * (1 - w) + (x[j + 1] ?? x[j]) * w;
  }
  return out;
}

/**
 * POS 演算法（Plane-Orthogonal-to-Skin，Wang et al., IEEE TBME 2017）
 * 想法：把每個短視窗（1.6 秒）的 RGB 先除以平均值（消除膚色與亮度差異），
 * 再投影到「與膚色方向正交的平面」上得到兩個訊號 S1、S2，
 * 用標準差比例把兩者相加，就能抵消大部分光照與動作造成的干擾。
 */
export function pos(r, g, b, fs, winSec = 1.6) {
  const N = r.length;
  const l = Math.ceil(winSec * fs);
  const H = new Float64Array(N);
  const s1 = new Float64Array(l);
  const s2 = new Float64Array(l);
  for (let n = l - 1; n < N; n++) {
    const m = n - l + 1;
    let mr = 0, mg = 0, mb = 0;
    for (let k = m; k <= n; k++) { mr += r[k]; mg += g[k]; mb += b[k]; }
    mr /= l; mg /= l; mb /= l;
    if (mr === 0 || mg === 0 || mb === 0) continue;
    for (let k = 0; k < l; k++) {
      const rn = r[m + k] / mr, gn = g[m + k] / mg, bn = b[m + k] / mb;
      s1[k] = gn - bn;              // 投影矩陣第一列 [0, 1, -1]
      s2[k] = -2 * rn + gn + bn;    // 投影矩陣第二列 [-2, 1, 1]
    }
    const sd2 = std(s2);
    const alpha = sd2 > 0 ? std(s1) / sd2 : 0;
    let mh = 0;
    for (let k = 0; k < l; k++) mh += s1[k] + alpha * s2[k];
    mh /= l;
    for (let k = 0; k < l; k++) H[m + k] += s1[k] + alpha * s2[k] - mh; // 重疊相加
  }
  return H;
}

/** 二階 Butterworth 濾波器係數（RBJ Audio EQ Cookbook） */
function biquad(type, f0, fs, Q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * f0) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Q);
  let b0, b1, b2;
  if (type === 'low') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
  else { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
  const a0 = 1 + alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

function runFilter(c, x) {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** 前後各濾一次（零相位），並在兩端做鏡射延伸以減少邊緣失真 */
function filtfilt(c, x, pad) {
  const n = x.length;
  pad = Math.min(pad, n - 1);
  const ext = new Float64Array(n + 2 * pad);
  for (let i = 0; i < pad; i++) ext[i] = 2 * x[0] - x[pad - i];
  ext.set(x, pad);
  for (let i = 0; i < pad; i++) ext[pad + n + i] = 2 * x[n - 1] - x[n - 2 - i];
  let y = runFilter(c, ext).reverse();
  y = runFilter(c, y).reverse();
  return y.slice(pad, pad + n);
}

/** 帶通濾波：高通 lo Hz + 低通 hi Hz */
export function bandpass(x, fs, lo = 0.7, hi = 3.0) {
  const m = mean(x);
  const centered = Float64Array.from(x, (v) => v - m);
  const pad = Math.round(fs);
  const hp = filtfilt(biquad('high', lo, fs), centered, pad);
  return filtfilt(biquad('low', hi, fs), hp, pad);
}

/** 快速傅立葉轉換（基 2，原地運算） */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k], ai = im[i + k];
        const br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ar + br; im[i + k] = ai + bi;
        re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** 功率譜：Hann 視窗 + 補零到 nfft 點 */
export function spectrum(x, fs, nfft = 2048) {
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const n = Math.min(x.length, nfft);
  for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  const half = nfft / 2;
  const power = new Float64Array(half);
  const freqs = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    power[k] = re[k] * re[k] + im[k] * im[k];
    freqs[k] = (k * fs) / nfft;
  }
  return { freqs, power };
}

/** 只取 fmin–fmax 頻帶內的功率譜 */
export function bandSpectrum(signal, fs, fmin = 0.7, fmax = 3.0) {
  const { freqs, power } = spectrum(signal, fs);
  const df = freqs[1];
  const kmin = Math.ceil(fmin / df);
  const kmax = Math.floor(fmax / df);
  return { freqs: Array.from(freqs.slice(kmin, kmax + 1)), power: Array.from(power.slice(kmin, kmax + 1)) };
}

/**
 * 在頻帶功率譜中找心率與 SNR
 * 心率 = 最高峰的頻率 × 60（拋物線內插讓精度比一格更細）
 * SNR = 10·log10（訊號區能量 ÷ 其餘頻帶能量）
 *   訊號區 = 基頻 ±0.1 Hz 與二倍頻 ±0.2 Hz（參考 de Haan & Jeanne, 2013 的作法）
 */
export function peakSnr(freqs, power) {
  const n = power.length;
  let k = 0;
  for (let i = 1; i < n; i++) if (power[i] > power[k]) k = i;
  let delta = 0;
  if (k > 0 && k < n - 1) {
    const a = power[k - 1], b = power[k], c = power[k + 1];
    const den = a - 2 * b + c;
    if (den !== 0) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  }
  const df = freqs[1] - freqs[0];
  const f0 = freqs[k] + delta * df;
  let sig = 0, noise = 0;
  for (let i = 0; i < n; i++) {
    const f = freqs[i];
    if (Math.abs(f - f0) <= 0.1 || Math.abs(f - 2 * f0) <= 0.2) sig += power[i];
    else noise += power[i];
  }
  const snr = noise > 0 && sig > 0 ? 10 * Math.log10(sig / noise) : -20;
  return { f0, hr: f0 * 60, snr };
}

/** 單一訊號的完整分析（相容舊版用法；power 正規化到最大值 = 1 方便畫圖） */
export function analyze(signal, fs, fmin = 0.7, fmax = 3.0) {
  const { freqs, power } = bandSpectrum(signal, fs, fmin, fmax);
  const pk = peakSnr(freqs, power);
  const maxP = Math.max(...power) || 1;
  return { ...pk, freqs, power: power.map((p) => p / maxP) };
}

/**
 * 多個 ROI 的功率譜加權合併（spectral fusion）
 * 每個 ROI 的功率譜先正規化（總和 = 1），再依 SNR 加權：訊號品質好的區域說話比較大聲。
 * list：[{ power, snr }]
 */
export function fuse(list) {
  const n = list[0].power.length;
  const out = new Array(n).fill(0);
  const ws = list.map((x) => Math.max(0, Math.pow(10, x.snr / 10) - 0.8));
  const allZero = ws.every((w) => w === 0);
  let wsum = 0;
  list.forEach((x, i) => {
    const w = allZero ? 1 : ws[i];
    const s = x.power.reduce((a, b) => a + b, 0) || 1;
    for (let k = 0; k < n; k++) out[k] += (w * x.power[k]) / s;
    wsum += w;
  });
  return out.map((v) => v / (wsum || 1));
}

/**
 * 時域迴歸：扣掉訊號 x 中「與背景波動同步」的成分（燈光頻閃、攝影機自動曝光）
 * x：某個 ROI 的某個顏色通道；refBP：背景亮度（已正規化並帶通濾波）
 * 做法：x 正規化後 ≈ β·背景 ＋ 其他（包含脈搏），用最小平方法求 β，再把 β·背景 扣掉。
 * 心跳和燈光的相位不同步，所以即使兩者頻率很接近，心跳也會被保留。
 */
export function removeReference(x, refBP, fs) {
  const m = mean(x);
  if (!(m > 0)) return x;
  const xn = Float64Array.from(x, (v) => v / m - 1);
  const xb = bandpass(xn, fs);
  let num = 0, den = 0;
  for (let i = 0; i < xb.length; i++) { num += xb[i] * refBP[i]; den += refBP[i] * refBP[i]; }
  const beta = den > 0 ? num / den : 0;
  return Float64Array.from(xn, (v, i) => m * (1 + v - beta * refBP[i]));
}

/**
 * 直接壓低某個頻率（舊方法，保留作比較用）
 * 缺點：如果真正的心跳剛好跟燈光同頻率，心跳也會被壓掉，所以系統改用 removeReference。
 */
export function suppress(power, freqs, f0, width = 0.12) {
  return power.map((p, i) => {
    const f = freqs[i];
    const hit = Math.abs(f - f0) <= width || Math.abs(f - 2 * f0) <= width || Math.abs(f - f0 / 2) <= width;
    return hit ? p * 0.05 : p;
  });
}

/** CHROM 演算法（de Haan & Jeanne, 2013）：診斷工具用來和 POS 比較 */
export function chrom(r, g, b, fs) {
  const mr = mean(r), mg = mean(g), mb = mean(b);
  const X = Float64Array.from(r, (v, i) => 3 * (v / mr) - 2 * (g[i] / mg));
  const Y = Float64Array.from(r, (v, i) => 1.5 * (v / mr) + g[i] / mg - 1.5 * (b[i] / mb));
  const xf = bandpass(X, fs), yf = bandpass(Y, fs);
  const alpha = std(yf) > 0 ? std(xf) / std(yf) : 0;
  return Float64Array.from(xf, (v, i) => v - alpha * yf[i]);
}

/** 只用綠色通道（最簡單的 rPPG）：診斷工具用來比較 */
export function greenOnly(g, fs) {
  const mg = mean(g);
  return bandpass(Float64Array.from(g, (v) => v / mg - 1), fs);
}
