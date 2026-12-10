// ============================================================
// 數位訊號處理（DSP）工具
// rPPG 心率估計的核心步驟都在這裡：
//   1. resample  把不等間隔的影格取樣，內插成固定 30 Hz
//   2. pos       POS 演算法（Wang et al., 2017）從 RGB 取出脈搏訊號
//   3. bandpass  帶通濾波 0.7–3.0 Hz（42–180 BPM）
//   4. spectrum  加 Hann 視窗後做 FFT，得到功率譜
//   5. analyze   找功率譜峰值 → 心率；計算 SNR（訊號雜訊比）
//
// 背景知識（給第一次接觸的同學）：
//   rPPG（遠端光體積變化描記）：心臟每跳一次，臉部皮膚下的血量會微微變化，
//         皮膚顏色（尤其綠色）跟著有極小的明暗起伏。攝影機拍下來，就能從顏色變化算出心跳。
//   取樣率 fs：每秒有幾個資料點（這裡是 30 Hz = 每秒 30 個）。
//   Hz（赫茲）：每秒幾次。心率 72 BPM（每分鐘 72 下）= 1.2 Hz。
//   帶通濾波（bandpass）：只留下某個頻率範圍（這裡 0.7–3.0 Hz）的變化，
//         把太慢的（例如光線慢慢變暗）和太快的（雜訊）都濾掉。
//   FFT（快速傅立葉轉換）：把「隨時間變化的訊號」拆成「各種頻率各有多強」。
//   功率譜（power spectrum）：每個頻率的強度（能量）。心跳的頻率會在功率譜上形成一個高峰。
//   SNR（訊號雜訊比，單位 dB）：心跳那個高峰的能量和其他雜訊能量的比值，越高表示訊號越可靠。
//
// 這個檔案只有純計算函式（沒有畫面、沒有攝影機），由 rppg.js 呼叫。
// ============================================================

// mean：平均值。輸入：數字陣列 a；輸出：平均數（空陣列回傳 NaN = 不是數字）
export function mean(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : NaN;
}

// std：標準差（數值「上下起伏有多大」）。輸入：數字陣列 a；輸出：標準差
export function std(a) {
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return a.length ? Math.sqrt(s / a.length) : NaN;
}

// median：中位數（排序後最中間的值，比平均數更不怕極端值）。
// 會先過濾掉不是有限數字的值（NaN、Infinity）；偶數個時取中間兩個的平均。
// 輸入：數字陣列 a；輸出：中位數（沒有有效數字時回傳 NaN）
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
// 為什麼需要：攝影機實際的影格間隔不會剛好一樣（有時 33 毫秒、有時 40 毫秒），
// 但 FFT 等計算需要「等間隔」的資料，所以先換算成固定每秒 fs 點。
// 線性內插：要算時間 ti 的值，就找出它前後兩個原始點，依距離遠近按比例混合兩者的值。
// 輸出：長度 n 的 Float64Array（64 位元小數陣列）
export function resample(t, x, tStart, fs, n) {
  const out = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    // ti：第 i 個新取樣點的時間
    const ti = tStart + i / fs;
    // 往前移動 j，直到 t[j] ≤ ti ≤ t[j+1]（因為時間遞增，j 不用每次從頭找）
    while (j < t.length - 2 && t[j + 1] < ti) j++;
    // ?? 的意思：左邊是 undefined/null 時改用右邊（處理只有一個點的情況）
    const t0 = t[j], t1 = t[j + 1] ?? t[j];
    // w：ti 在 t0 到 t1 之間的位置比例（0~1）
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
// 輸入：r、g、b = 臉部區域每個時間點的平均紅/綠/藍值（已重新取樣成固定 fs）；winSec = 短視窗長度（秒）
// 輸出：H = 脈搏訊號（BVP，血液體積脈波），長度與輸入相同
// 做法是「滑動視窗」：視窗每次往後移一格，每個視窗算出一小段訊號，再全部疊加起來（overlap-add）。
export function pos(r, g, b, fs, winSec = 1.6) {
  const N = r.length;
  // l：一個視窗有幾個點（1.6 秒 × 30 Hz = 48 點）
  const l = Math.ceil(winSec * fs);
  const H = new Float64Array(N);
  const s1 = new Float64Array(l);
  const s2 = new Float64Array(l);
  // n = 視窗最後一點的位置；m = 視窗第一點的位置
  for (let n = l - 1; n < N; n++) {
    const m = n - l + 1;
    // 算這個視窗內 R、G、B 各自的平均值
    let mr = 0, mg = 0, mb = 0;
    for (let k = m; k <= n; k++) { mr += r[k]; mg += g[k]; mb += b[k]; }
    mr /= l; mg /= l; mb /= l;
    // 平均是 0（例如全黑畫面）就不能除，跳過這個視窗
    if (mr === 0 || mg === 0 || mb === 0) continue;
    // 每個值除以平均（時間正規化），再投影成 s1、s2 兩個訊號
    for (let k = 0; k < l; k++) {
      const rn = r[m + k] / mr, gn = g[m + k] / mg, bn = b[m + k] / mb;
      s1[k] = gn - bn;              // 投影矩陣第一列 [0, 1, -1]
      s2[k] = -2 * rn + gn + bn;    // 投影矩陣第二列 [-2, 1, 1]
    }
    // alpha = s1 的起伏 ÷ s2 的起伏；h = s1 + alpha·s2（調整比例讓兩者的干擾互相抵消）
    const sd2 = std(s2);
    const alpha = sd2 > 0 ? std(s1) / sd2 : 0;
    // 先算出 h 的平均 mh，再把「h - 平均」加進 H（去掉直流成分，只留起伏）
    let mh = 0;
    for (let k = 0; k < l; k++) mh += s1[k] + alpha * s2[k];
    mh /= l;
    for (let k = 0; k < l; k++) H[m + k] += s1[k] + alpha * s2[k] - mh; // 重疊相加
  }
  return H;
}

/** 二階 Butterworth 濾波器係數（RBJ Audio EQ Cookbook） */
// 輸入：type = 'low'（低通：留下比 f0 慢的變化）或其他值（高通：留下比 f0 快的變化）；
//       f0 = 截止頻率（Hz）；fs = 取樣率；Q = 品質因數，1/√2 就是 Butterworth（通過範圍內最平坦、不起伏）
// 輸出：濾波器的 5 個係數 { b0, b1, b2, a1, a2 }（已經除以 a0），給 runFilter 使用
// 「二階」= 每次計算會用到前兩個輸入和前兩個輸出；Biquad 是這種濾波器的通稱。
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

// runFilter：用 biquad 係數 c 對訊號 x 從頭到尾濾一次。
// 每個輸出 = 目前與前兩個輸入的加權和 − 前兩個輸出的加權和（x1、x2、y1、y2 記住「前一個、前兩個」的值）
// 輸入：c 係數、x 訊號；輸出：濾波後的訊號 y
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
// 為什麼要前後各一次：只濾一次會讓訊號「往後延遲」（相位偏移）；
// 先正向濾、把結果倒過來再濾一次、再倒回來，延遲剛好互相抵消（零相位）。
// 鏡射延伸：濾波器剛開始時需要「熱身」，會讓頭尾失真；所以先在頭尾各接上 pad 個鏡射（翻轉）的點，
// 濾完再把這些多出來的點切掉。
// 輸入：c 係數、x 訊號、pad 延伸點數；輸出：濾波後的訊號（長度與 x 相同）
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
// 只留下 lo ~ hi Hz（預設 0.7–3.0 Hz = 每分鐘 42–180 下）的變化，也就是合理心跳的範圍。
// 步驟：先扣掉平均值 → 高通濾波（去掉太慢的漂移）→ 低通濾波（去掉太快的雜訊）。延伸長度 = 1 秒的點數。
// 輸入：x 訊號、fs 取樣率、lo/hi 頻率範圍；輸出：濾波後的訊號
export function bandpass(x, fs, lo = 0.7, hi = 3.0) {
  const m = mean(x);
  const centered = Float64Array.from(x, (v) => v - m);
  const pad = Math.round(fs);
  const hp = filtfilt(biquad('high', lo, fs), centered, pad);
  return filtfilt(biquad('low', hi, fs), hp, pad);
}

/** 快速傅立葉轉換（基 2，原地運算） */
// 輸入：re 實部、im 虛部（長度必須是 2 的次方，例如 2048）；
// 「原地運算」= 結果直接寫回 re、im，沒有回傳值。
// 結果中第 k 格代表頻率 k × fs ÷ n 的成分（用複數表示大小和相位）。
// 演算法（Cooley–Tukey）：
//   第一段：位元反轉排列（把資料重新排序，讓之後可以由小到大合併）
//   第二段：由長度 2、4、8… 逐層合併「蝴蝶運算」，cr/ci 是每一步要乘上的旋轉因子（單位圓上的點）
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
// Hann 視窗：把訊號頭尾慢慢壓到 0（像淡入淡出），避免訊號被「硬切」造成假的頻率成分（頻譜洩漏）。
// 補零：訊號後面補 0 到 2048 點，讓頻譜的格子更密（30 Hz ÷ 2048 ≈ 0.015 Hz 一格 ≈ 0.9 BPM），方便找峰值。
// 輸入：x 訊號、fs 取樣率、nfft FFT 點數；輸出：{ freqs: 每格的頻率, power: 每格的功率 }（只取前半，因為後半是鏡像）
export function spectrum(x, fs, nfft = 2048) {
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const n = Math.min(x.length, nfft);
  for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  // 功率 = 實部² + 虛部²（該頻率成分的能量）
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
// 算出完整功率譜後，只留下心跳可能出現的頻率範圍（預設 0.7–3.0 Hz）。
// 輸出：{ freqs, power }，都是一般陣列
export function bandSpectrum(signal, fs, fmin = 0.7, fmax = 3.0) {
  const { freqs, power } = spectrum(signal, fs);
  // df：每一格的頻率間隔；kmin/kmax：範圍的第一格和最後一格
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
// 二倍頻：心跳波形不是完美的正弦波，所以在「心跳頻率 × 2」的地方也會有一個小峰，它也算訊號。
// 輸入：freqs、power（bandSpectrum 的結果）
// 輸出：{ f0: 心跳頻率（Hz）, hr: 心率（BPM）, snr: 訊號雜訊比（dB；算不出來時是 -20）}
export function peakSnr(freqs, power) {
  const n = power.length;
  // 找功率最大的那一格 k
  let k = 0;
  for (let i = 1; i < n; i++) if (power[i] > power[k]) k = i;
  // 拋物線內插：用最高點和左右兩格畫拋物線，頂點位置 delta（-0.5~0.5 格）讓頻率更準
  let delta = 0;
  if (k > 0 && k < n - 1) {
    const a = power[k - 1], b = power[k], c = power[k + 1];
    const den = a - 2 * b + c;
    if (den !== 0) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  }
  const df = freqs[1] - freqs[0];
  const f0 = freqs[k] + delta * df;
  // 把每一格的能量分成「訊號」（基頻或二倍頻附近）和「雜訊」（其他），分別加總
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
// 輸入：signal 訊號、fs 取樣率、fmin/fmax 頻率範圍
// 輸出：{ f0, hr, snr, freqs, power }（peakSnr 的結果再加上頻帶內的功率譜）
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
// ROI（Region of Interest，感興趣區域）：臉上用來取顏色的區塊，例如額頭、左右臉頰。
// 輸出：合併後的功率譜（陣列），最後除以權重總和。
export function fuse(list) {
  const n = list[0].power.length;
  const out = new Array(n).fill(0);
  // 權重：把 SNR 從 dB 換回比值（10^(snr/10)），再減 0.8，負的當 0 → 訊號太差的區域權重為 0
  const ws = list.map((x) => Math.max(0, Math.pow(10, x.snr / 10) - 0.8));
  // 如果每個區域的權重都是 0，就改成大家權重一樣（都算 1），避免全部被丟掉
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
// 最小平方法：找一個 β，讓「x − β·背景」剩下的波動最小；公式 β = Σ(x·背景) ÷ Σ(背景²)。
// 輸出：處理後的 x（尺度跟原本一樣）；平均值不是正數時直接回傳原本的 x
export function removeReference(x, refBP, fs) {
  const m = mean(x);
  if (!(m > 0)) return x;
  // xn：除以平均再減 1 → 變成「相對變化量」（例如 0.01 = 比平均亮 1%）
  const xn = Float64Array.from(x, (v) => v / m - 1);
  // 用帶通後的版本來估 β，這樣只比較心跳頻率範圍內的波動
  const xb = bandpass(xn, fs);
  let num = 0, den = 0;
  for (let i = 0; i < xb.length; i++) { num += xb[i] * refBP[i]; den += refBP[i] * refBP[i]; }
  const beta = den > 0 ? num / den : 0;
  // 扣掉 β·背景，再換回原本的尺度（× 平均）
  return Float64Array.from(xn, (v, i) => m * (1 + v - beta * refBP[i]));
}

/**
 * 直接壓低某個頻率（舊方法，保留作比較用）
 * 缺點：如果真正的心跳剛好跟燈光同頻率，心跳也會被壓掉，所以系統改用 removeReference。
 */
// 輸入：power 功率譜、freqs 頻率、f0 要壓低的頻率、width 範圍（±Hz）
// 輸出：新的功率譜；在 f0、2×f0、f0÷2 附近的格子乘上 0.05（壓到 5%），其他不變
export function suppress(power, freqs, f0, width = 0.12) {
  return power.map((p, i) => {
    const f = freqs[i];
    const hit = Math.abs(f - f0) <= width || Math.abs(f - 2 * f0) <= width || Math.abs(f - f0 / 2) <= width;
    return hit ? p * 0.05 : p;
  });
}

/** CHROM 演算法（de Haan & Jeanne, 2013）：診斷工具用來和 POS 比較 */
// 想法和 POS 類似：RGB 先各自除以平均，組合成兩個「色度訊號」X、Y，帶通濾波後
// 用 X − α·Y（α = X 起伏 ÷ Y 起伏）抵消光線與動作的干擾。和 POS 不同的是整段一次算，不分小視窗。
// 輸入：r、g、b 顏色序列、fs 取樣率；輸出：脈搏訊號
export function chrom(r, g, b, fs) {
  const mr = mean(r), mg = mean(g), mb = mean(b);
  const X = Float64Array.from(r, (v, i) => 3 * (v / mr) - 2 * (g[i] / mg));
  const Y = Float64Array.from(r, (v, i) => 1.5 * (v / mr) + g[i] / mg - 1.5 * (b[i] / mb));
  const xf = bandpass(X, fs), yf = bandpass(Y, fs);
  const alpha = std(yf) > 0 ? std(xf) / std(yf) : 0;
  return Float64Array.from(xf, (v, i) => v - alpha * yf[i]);
}

/** 只用綠色通道（最簡單的 rPPG）：診斷工具用來比較 */
// 血液對綠光吸收最明顯，所以只看綠色也能看到脈搏，只是比較容易受光線與動作干擾。
// 做法：綠色值換成相對變化量（÷ 平均 − 1）後做帶通濾波。輸出：脈搏訊號
export function greenOnly(g, fs) {
  const mg = mean(g);
  return bandpass(Float64Array.from(g, (v) => v / mg - 1), fs);
}
