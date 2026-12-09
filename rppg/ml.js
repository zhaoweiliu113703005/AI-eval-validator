// ============================================================
// 機器學習：訊號可信度模型（自己從零實作，不用外部套件）
//
// 問題：rPPG 有時量得準、有時不準（坐太遠、燈光干擾、頭在動）。
//       能不能讓電腦「學會」判斷這一秒的心率可不可信？
//
// 監督式學習流程：
//   1. 資料：校正驗證時，同時記錄 rPPG 與血氧機讀數，以及當下的 8 個訊號特徵
//   2. 標籤：誤差 ≤ max(5 BPM, 10%) 為「可信」(1)，否則為「不可信」(0)
//            （ANSI/AAMI EC13 心率監測器的準確度標準）
//   3. 模型：邏輯迴歸（logistic regression）
//            p = sigmoid(w1·x1 + w2·x2 + … + w8·x8 + b)，p 是「可信」的機率
//   4. 訓練：梯度下降法，讓預測機率與真實標籤的差距（交叉熵損失）越來越小
//   5. 評估：分組交叉驗證（同一位受試者的資料不會同時出現在訓練與測試），
//            計算準確率、敏感度、特異度、ROC 曲線與 AUC，並和「只看 SNR」的規則比較
//   6. 部署：把學到的權重存起來，心率引擎每秒用它判斷可信度
// ============================================================

/** 8 個輸入特徵（由 rppg.js 的 features() 每秒算出） */
export const FEATURES = [
  { key: 'snr', zh: '合併 SNR', en: 'Fused SNR', unit: 'dB' },
  { key: 'roiSnrMean', zh: '三區平均 SNR', en: 'Mean ROI SNR', unit: 'dB' },
  { key: 'roiSpread', zh: '三區心率差異', en: 'ROI HR spread', unit: 'BPM' },
  { key: 'hrStability', zh: '5 秒內心率跳動', en: 'HR jitter (5 s)', unit: 'BPM' },
  { key: 'motion', zh: '頭部位移', en: 'Head motion', unit: 'px' },
  { key: 'faceSize', zh: '臉部大小', en: 'Face size', unit: '' },
  { key: 'brightness', zh: '臉部亮度', en: 'Brightness', unit: '' },
  { key: 'lightSnr', zh: '背景燈光波動', en: 'Background flicker', unit: 'dB' },
];

/** 標籤：與參考心率的誤差在 max(5 BPM, 10%) 以內 → 1（可信） */
export function labelOf(rppg, ref) {
  return Math.abs(rppg - ref) <= Math.max(5, 0.1 * ref) ? 1 : 0;
}

const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** 樣本 → 特徵矩陣 X 與標籤 y */
export function toXY(samples) {
  const X = samples.map((s) => FEATURES.map((f) => Number(s.features[f.key]) || 0));
  const y = samples.map((s) => s.label);
  return { X, y };
}

/** 標準化：每個特徵減平均、除以標準差，讓不同單位的特徵可以公平比較 */
export function fitScaler(X) {
  const d = X[0].length, n = X.length;
  const mu = Array(d).fill(0), sd = Array(d).fill(0);
  for (const row of X) row.forEach((v, j) => { mu[j] += v / n; });
  for (const row of X) row.forEach((v, j) => { sd[j] += (v - mu[j]) ** 2 / n; });
  return { mu, sd: sd.map((v) => Math.sqrt(v) || 1) };
}
const scale = (row, sc) => row.map((v, j) => (v - sc.mu[j]) / sc.sd[j]);

/**
 * 訓練邏輯迴歸（批次梯度下降＋L2 正則化）
 * lr：學習率；epochs：訓練回合數；l2：權重懲罰，避免過度擬合
 * 類別不平衡時（例如「可信」比「不可信」多很多），依比例加權，避免模型只猜多數類
 * onEpoch(epoch, loss)：每回合呼叫一次，畫訓練曲線用
 */
export function train(X, y, { lr = 0.1, epochs = 400, l2 = 0.01, onEpoch = null } = {}) {
  const sc = fitScaler(X);
  const Z = X.map((r) => scale(r, sc));
  const n = Z.length, d = Z[0].length;
  const npos = y.filter((v) => v === 1).length, nneg = n - npos;
  const cw = { 1: npos ? n / (2 * npos) : 1, 0: nneg ? n / (2 * nneg) : 1 };
  let w = Array(d).fill(0), b = 0;
  const history = [];
  for (let ep = 0; ep < epochs; ep++) {
    const gw = Array(d).fill(0);
    let gb = 0, loss = 0;
    for (let i = 0; i < n; i++) {
      const p = sigmoid(Z[i].reduce((s, v, j) => s + v * w[j], b));
      const c = cw[y[i]];
      const err = (p - y[i]) * c;                       // 交叉熵損失對 z 的梯度
      for (let j = 0; j < d; j++) gw[j] += (err * Z[i][j]) / n;
      gb += err / n;
      loss += (-c * (y[i] * Math.log(p + 1e-12) + (1 - y[i]) * Math.log(1 - p + 1e-12))) / n;
    }
    for (let j = 0; j < d; j++) { gw[j] += l2 * w[j]; loss += (l2 / 2) * w[j] * w[j]; }
    w = w.map((v, j) => v - lr * gw[j]);                // 往損失下降的方向走一小步
    b -= lr * gb;
    history.push(loss);
    if (onEpoch) onEpoch(ep, loss);
  }
  return { w, b, mu: sc.mu, sd: sc.sd, features: FEATURES.map((f) => f.key), history };
}

/** 用模型算「可信」的機率；features 是 { snr, roiSnrMean, … } 物件 */
export function predictReliability(model, features) {
  if (!model || !features) return null;
  const x = model.features.map((k) => Number(features[k]) || 0);
  const z = x.reduce((s, v, j) => s + ((v - model.mu[j]) / model.sd[j]) * model.w[j], model.b);
  return sigmoid(z);
}

/**
 * 分組 K 折交叉驗證
 * 同一次校正（同一位受試者）的資料只會出現在同一折，避免「考試題目在練習時看過」的資料洩漏
 * 回傳每個樣本「在沒看過它的模型」上的預測機率
 */
export function crossValidate(samples, { k = 5, ...opts } = {}) {
  const groups = [...new Set(samples.map((s) => s.group))];
  const kk = Math.max(2, Math.min(k, groups.length));
  const foldOf = Object.fromEntries(groups.map((g, i) => [g, i % kk]));
  const probs = Array(samples.length).fill(null);
  for (let f = 0; f < kk; f++) {
    const trainS = samples.filter((s) => foldOf[s.group] !== f);
    const testIdx = samples.map((s, i) => (foldOf[s.group] === f ? i : -1)).filter((i) => i >= 0);
    if (!trainS.length || !testIdx.length || new Set(trainS.map((s) => s.label)).size < 2) continue;
    const { X, y } = toXY(trainS);
    const m = train(X, y, opts);
    for (const i of testIdx) probs[i] = predictReliability(m, samples[i].features);
  }
  return { probs, k: kk, groups: groups.length };
}

/** 混淆矩陣與常用指標（門檻 thr 以上判為「可信」） */
export function evaluate(y, scores, thr = 0.5) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  y.forEach((t, i) => {
    if (scores[i] === null || scores[i] === undefined) return;
    const pred = scores[i] >= thr ? 1 : 0;
    if (pred === 1 && t === 1) tp++; else if (pred === 1) fp++; else if (t === 0) tn++; else fn++;
  });
  const n = tp + fp + tn + fn;
  return {
    n, tp, fp, tn, fn,
    accuracy: n ? (tp + tn) / n : NaN,
    sensitivity: tp + fn ? tp / (tp + fn) : NaN,   // 真的可信的讀數中，有多少被判為可信
    specificity: tn + fp ? tn / (tn + fp) : NaN,   // 真的不可信的讀數中，有多少被擋下來
    precision: tp + fp ? tp / (tp + fp) : NaN,     // 判為可信的讀數中，有多少真的可信
  };
}

/** ROC 曲線與 AUC：把門檻從高到低掃過一遍；AUC = 0.5 是亂猜，1.0 是完美 */
export function roc(y, scores) {
  const pts = y.map((t, i) => ({ t, s: scores[i] })).filter((p) => p.s !== null && p.s !== undefined);
  const P = pts.filter((p) => p.t === 1).length, N = pts.length - P;
  if (!P || !N) return { points: [[0, 0], [1, 1]], auc: NaN };
  pts.sort((a, b) => b.s - a.s);
  const points = [[0, 0]];
  let tp = 0, fp = 0, auc = 0, prevF = 0, prevT = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].t === 1) tp++; else fp++;
    if (i === pts.length - 1 || pts[i + 1].s !== pts[i].s) {
      const F = fp / N, T = tp / P;
      auc += ((F - prevF) * (T + prevT)) / 2;           // 梯形法求面積
      points.push([F, T]);
      prevF = F; prevT = T;
    }
  }
  return { points, auc };
}

/**
 * 示範資料（模擬）：沒有真實校正資料時，用來展示整個訓練流程
 * ⚠️ 這些數字是程式隨機產生的，不是真實量測，不能當成研究結果，也不能部署使用。
 *
 * 模擬 rPPG 三種已知的情況：
 *   1. 訊號弱（坐太遠、太暗）：SNR 低，誤差大 —— 只看 SNR 就擋得下來
 *   2. 燈光頻閃：在錯的頻率出現很強的假峰值 —— SNR 看起來很高，心率卻是錯的
 *   3. 頭部晃動：晃動也會產生假峰值，SNR 也可能很高
 * 2、3 是「只看 SNR」擋不住、需要同時看其他特徵（背景燈光、頭部位移、心率跳動）的情況，
 * 正是我們實測遇到的問題。
 */
export function makeDemoData(nGroups = 10, perGroup = 12) {
  const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const out = [];
  for (let g = 0; g < nGroups; g++) {
    const person = randn() * 0.5;                        // 每個人的基本訊號品質不同
    const lamp = Math.random() < 0.3;                    // 這次校正的環境有沒有頻閃的燈
    for (let i = 0; i < perGroup; i++) {
      const s = person + randn();                        // 訊號條件（距離、光線）
      const flicker = lamp && Math.random() < 0.5;       // 這一秒被燈光假峰值主導
      const moving = Math.random() < 0.12;               // 這一秒頭在動
      const artifact = flicker || moving;
      const pos = () => 0.6 + 0.4 * Math.abs(randn());   // 正的隨機倍數
      const f = {
        snr: 1.5 + 1.8 * s + (artifact ? 1.0 : 0) + randn() * 0.8,    // 假峰值會讓 SNR 偏高
        roiSnrMean: 1 + 1.6 * s + (artifact ? 0.7 : 0) + randn() * 0.8,
        roiSpread: 1 + 3 * Math.exp(-s) * pos() + (moving ? 4 * pos() : 0),
        hrStability: 0.8 + 2 * Math.exp(-s) * pos() + (moving ? 6 * pos() : 0),
        motion: 0.3 + 0.2 * Math.abs(randn()) + (moving ? 1.5 * pos() : 0),
        faceSize: Math.min(0.6, Math.max(0.1, 0.3 + 0.05 * s + randn() * 0.05)),
        brightness: 135 + 18 * s + randn() * 20,
        lightSnr: (lamp ? 4 : 0) + (flicker ? 3 : 0) + randn() * 1.5,
      };
      const ref = 70 + Math.random() * 35;
      const err = artifact
        ? (Math.random() < 0.5 ? -1 : 1) * (10 + Math.random() * 25)   // 抓到假峰值：差很多
        : randn() * (s > -0.2 ? 2.5 : 22);                              // 訊號弱時誤差也大
      out.push({ group: `DEMO-${g + 1}`, features: f, rppg: ref + err, ref, label: labelOf(ref + err, ref), demo: true });
    }
  }
  return out;
}
