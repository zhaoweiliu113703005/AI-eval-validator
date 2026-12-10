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
//
// 在 AI 臨場教練網站中：rppg.js 只 import 了 predictReliability，
// 而且只有在引擎被設定了 qualityModel（訓練好的模型）時才會使用；coach.js 沒有設定模型，
// 所以網站上實際是用「SNR 門檻」判斷心率可不可信。訓練、交叉驗證、ROC、示範資料等函式是原專案的研究工具。
//
// 名詞：
//   特徵（feature）：描述一筆資料的數字，例如 SNR、頭部移動量。
//   sigmoid：把任何數字壓到 0~1 之間的 S 形函數，可以當成機率。
//   過度擬合（overfitting）：模型把訓練資料「背起來」，遇到新資料反而不準。
//   權重（weight）：每個特徵前面乘的數字，代表這個特徵「有多重要」、是加分還是扣分。
//   梯度（gradient）：損失對每個權重的「斜率」，告訴我們權重該往大調還是往小調。
//
// 給初學者的一句話版本（可以直接跟老師這樣說明）：
//   「我們把每一秒的訊號品質整理成 8 個數字，用邏輯迴歸學出每個數字的重要程度，
//     最後輸出一個 0~1 的機率，代表這一秒的心率有多可信。」
//
// 這個檔案用到的 JavaScript 小技巧：
//   export：讓別的檔案可以用 import 拿到這個函式或常數。
//   (x) => ...：箭頭函式，就是「輸入 x，回傳 ... 的結果」的簡寫函式。
//   陣列方法 map / filter / reduce / forEach：
//     map    = 對每個元素做同一件事，產生「一樣長」的新陣列
//     filter = 只留下符合條件的元素
//     reduce = 把整個陣列「累加」成一個值（例如加總）
//     forEach = 對每個元素做事，但不產生新陣列
//   條件 ? A : B：三元運算子，條件成立就用 A，否則用 B。
// ============================================================

/** 8 個輸入特徵（由 rppg.js 的 features() 每秒算出） */
// 每個特徵：key = 程式裡的名稱、zh / en = 中英文顯示名稱、unit = 單位
// 使用者：toXY()、train() 用它決定「特徵的順序」；畫面上顯示特徵名稱時也會讀它。
// 注意：順序很重要！模型的第 j 個權重對應的就是這裡的第 j 個特徵。
// 各特徵白話說明：
//   snr         = 心跳訊號比雜訊強多少（dB，越大越清楚）
//   roiSnrMean  = 額頭、左臉頰、右臉頰三個區域各自 SNR 的平均
//   roiSpread   = 三個區域量到的心率差多少（差越多越不可信）
//   hrStability = 最近 5 秒心率跳來跳去的程度
//   motion      = 頭部移動了幾個像素
//   faceSize    = 臉佔畫面的比例（太小代表坐太遠）
//   brightness  = 臉部平均亮度（0~255）
//   lightSnr    = 背景燈光閃爍的強度（燈會閃就可能造成假心率）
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
// 輸入：rppg = 攝影機量到的心率、ref = 血氧機（參考標準）的心率；輸出：1 或 0
// 呼叫者：makeDemoData()（產生模擬資料時），以及原專案校正頁面記錄真實資料時。
// 例子：ref = 80 → 容許誤差 = max(5, 8) = 8，所以 rppg 在 72~88 之間算「可信」。
//       ref = 40 → 容許誤差 = max(5, 4) = 5，低心率時至少給 5 BPM 的寬容。
export function labelOf(rppg, ref) {
  // Math.abs = 取絕對值（不管多估或少估，都只看差多少）
  return Math.abs(rppg - ref) <= Math.max(5, 0.1 * ref) ? 1 : 0;
}

// sigmoid(z) = 1 / (1 + e^(-z))：z 很大 → 接近 1，z 很小 → 接近 0，z = 0 → 0.5。
// 先把 z 限制在 -30~30，避免 e 的次方太大造成數值溢位。
// （sigmoid(30) 已經是 0.99999999999991，再大也沒差，所以截斷不影響結果）
// 輸入：一個數字 z；回傳：0~1 之間的數字。呼叫者：train() 和 predictReliability()。
// Math.max(-30, Math.min(30, z)) 的意思：先取「z 和 30 的較小者」，再取「它和 -30 的較大者」，
// 結果就是把 z 夾在 -30 到 30 之間（常見的「夾住」寫法，英文叫 clamp）。
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** 樣本 → 特徵矩陣 X 與標籤 y */
// 輸入：samples = [{ features: {...}, label: 0/1, ... }]
// 輸出：X = 每筆樣本一列、每個特徵一欄的二維陣列（缺值或非數字當 0）；y = 標籤陣列
// 呼叫者：crossValidate()（每一折要訓練前先轉換），以及原專案的訓練頁面。
// 為什麼要轉：train() 只認得「純數字的表格」，不認得 { snr: ..., motion: ... } 這種物件。
export function toXY(samples) {
  // 兩層 map：外層對每一筆樣本 s、內層對每一個特徵 f，取出 s.features 裡對應的值。
  // Number(...) 把值轉成數字；轉不出來會得到 NaN，NaN || 0 就會變成 0（|| 的意思是「左邊不能用就用右邊」）。
  const X = samples.map((s) => FEATURES.map((f) => Number(s.features[f.key]) || 0));
  const y = samples.map((s) => s.label);
  return { X, y };
}

/** 標準化：每個特徵減平均、除以標準差，讓不同單位的特徵可以公平比較 */
// （例如亮度是 0~255、頭部位移是 0~幾個像素，不標準化的話數字大的特徵會主導訓練）
// 輸入：X 特徵矩陣；輸出：{ mu: 每個特徵的平均, sd: 每個特徵的標準差（是 0 時改用 1，避免除以 0）}
// 呼叫者：train()（訓練一開始）。
export function fitScaler(X) {
  // d = 特徵數（每列有幾欄）、n = 樣本數（共有幾列）
  const d = X[0].length, n = X.length;
  // Array(d).fill(0)：建立長度 d、內容全是 0 的陣列，當作累加用的「計數器」
  const mu = Array(d).fill(0), sd = Array(d).fill(0);
  // 第一輪：每個值除以 n 再加起來 = 平均（mu，希臘字母 μ 常用來代表平均）
  for (const row of X) row.forEach((v, j) => { mu[j] += v / n; });
  // 第二輪：(值 − 平均)² 的平均 = 變異數；** 2 是「平方」的意思
  for (const row of X) row.forEach((v, j) => { sd[j] += (v - mu[j]) ** 2 / n; });
  // 變異數開根號 = 標準差；若標準差是 0（所有值都一樣），Math.sqrt(0) || 1 會得到 1
  return { mu, sd: sd.map((v) => Math.sqrt(v) || 1) };
}
// scale：用 fitScaler 的結果標準化一列特徵：(值 − 平均) ÷ 標準差
// 輸入：row 一列特徵、sc = { mu, sd }；回傳：新的一列（原本的 row 不會被改動）。
// 例：亮度平均 130、標準差 20，某秒亮度 150 → (150 − 130) ÷ 20 = 1，代表「比平均亮 1 個標準差」。
// 呼叫者：train()。（predictReliability() 沒呼叫它，而是在自己的公式裡做同樣的換算）
const scale = (row, sc) => row.map((v, j) => (v - sc.mu[j]) / sc.sd[j]);

/**
 * 訓練邏輯迴歸（批次梯度下降＋L2 正則化）
 * lr：學習率；epochs：訓練回合數；l2：權重懲罰，避免過度擬合
 * 類別不平衡時（例如「可信」比「不可信」多很多），依比例加權，避免模型只猜多數類
 * onEpoch(epoch, loss)：每回合呼叫一次，畫訓練曲線用
 */
// 輸入：X 特徵矩陣、y 標籤（0/1）
// 輸出：模型 { w: 每個特徵的權重, b: 偏差, mu/sd: 標準化用的平均與標準差, features: 特徵名稱, history: 每回合的損失 }
// 呼叫者：crossValidate()（每一折訓練一次），以及原專案的訓練頁面。
// 參數寫法 { lr = 0.1, ... } = {}：叫「解構＋預設值」，呼叫時沒給的參數就用 = 後面的預設值；
//   最後的 = {} 代表連第三個參數整個都沒傳也沒關係。
// 梯度下降的白話比喻：蒙著眼睛下山，每一步都摸摸腳下哪邊比較低（梯度），
//   往低的方向走一小步（步伐大小 = 學習率 lr），走 epochs 步後就會接近山谷（損失最小）。
export function train(X, y, { lr = 0.1, epochs = 400, l2 = 0.01, onEpoch = null } = {}) {
  // 先把特徵標準化（記下 mu、sd，預測時要用同樣的方式換算）
  const sc = fitScaler(X);
  const Z = X.map((r) => scale(r, sc));
  const n = Z.length, d = Z[0].length;
  // 類別權重 cw：少數類別的權重比較大（例如可信 90 筆、不可信 10 筆 → 不可信每筆的權重是 5）
  // npos = 可信（標籤 1）的筆數；nneg = 不可信（標籤 0）的筆數
  const npos = y.filter((v) => v === 1).length, nneg = n - npos;
  // 公式 n / (2 × 該類筆數)：兩類筆數一樣多時權重都是 1；
  // 三元運算子 npos ? ... : 1 是為了避免某類 0 筆時除以 0
  const cw = { 1: npos ? n / (2 * npos) : 1, 0: nneg ? n / (2 * nneg) : 1 };
  // 權重和偏差都從 0 開始
  let w = Array(d).fill(0), b = 0;
  // history 記錄每回合的損失，之後可以畫成「訓練曲線」，看損失有沒有越來越低
  const history = [];
  // 每一回合（epoch）看過全部資料一次，算出平均梯度後更新一次權重（批次梯度下降）
  for (let ep = 0; ep < epochs; ep++) {
    // gw、gb：梯度（「往哪個方向調、損失會變大」的指標），loss：這回合的平均損失
    const gw = Array(d).fill(0);
    let gb = 0, loss = 0;
    for (let i = 0; i < n; i++) {
      // p：模型目前預測第 i 筆「可信」的機率 = sigmoid(w·x + b)
      // reduce 的寫法：起始值是 b，然後把「第 j 個特徵 × 第 j 個權重」一個一個加上去
      const p = sigmoid(Z[i].reduce((s, v, j) => s + v * w[j], b));
      // c：這筆資料的類別權重（少數類別比較大）
      const c = cw[y[i]];
      // err = 預測機率 − 真實答案：例如真實是 1、預測 0.8 → err = −0.2，表示要把機率再往上推
      // 下面兩行：把每筆資料的梯度平均起來（除以 n），整個回合結束後才一起更新權重
      const err = (p - y[i]) * c;                       // 交叉熵損失對 z 的梯度
      for (let j = 0; j < d; j++) gw[j] += (err * Z[i][j]) / n;
      gb += err / n;
      // 交叉熵損失：預測越有信心卻猜錯，損失越大（+1e-12 是避免 log(0) 變成負無限大）
      loss += (-c * (y[i] * Math.log(p + 1e-12) + (1 - y[i]) * Math.log(1 - p + 1e-12))) / n;
    }
    // L2 正則化：權重太大會被懲罰，讓模型不要太依賴單一特徵（減少過度擬合）
    for (let j = 0; j < d; j++) { gw[j] += l2 * w[j]; loss += (l2 / 2) * w[j] * w[j]; }
    // 梯度指向「損失變大」的方向，所以要「減掉」梯度 × 學習率，才會往損失變小的方向走
    w = w.map((v, j) => v - lr * gw[j]);                // 往損失下降的方向走一小步
    b -= lr * gb;
    history.push(loss);
    // 有傳 onEpoch 回呼函式才呼叫（例如畫面要即時更新訓練曲線）
    if (onEpoch) onEpoch(ep, loss);
  }
  // 回傳整個模型：除了 w、b，也要存 mu、sd 和特徵順序，預測時才能用一模一樣的方式換算
  return { w, b, mu: sc.mu, sd: sc.sd, features: FEATURES.map((f) => f.key), history };
}

/** 用模型算「可信」的機率；features 是 { snr, roiSnrMean, … } 物件 */
// 輸出：0~1 的機率；沒有模型或沒有特徵時回傳 null。
// 計算方式和訓練時相同：依模型的特徵順序取值 → 標準化 → 加權加總 + b → sigmoid
// 呼叫者：rppg.js 的心率引擎（每秒一次，且只有設定了 qualityModel 時），以及本檔的 crossValidate()。
// 回傳 null 的意思是「沒辦法判斷」，呼叫的一方就會改用 SNR 門檻。
export function predictReliability(model, features) {
  // ! 是「不是」：沒有模型或沒有特徵時，直接回傳 null 結束
  if (!model || !features) return null;
  // 依照模型訓練時的特徵順序，把物件轉成一列數字（缺值當 0）
  const x = model.features.map((k) => Number(features[k]) || 0);
  // reduce 從 model.b 開始累加：每個特徵先標準化 (v − 平均) ÷ 標準差，再乘上權重
  const z = x.reduce((s, v, j) => s + ((v - model.mu[j]) / model.sd[j]) * model.w[j], model.b);
  return sigmoid(z);
}

/**
 * 分組 K 折交叉驗證
 * 同一次校正（同一位受試者）的資料只會出現在同一折，避免「考試題目在練習時看過」的資料洩漏
 * 回傳每個樣本「在沒看過它的模型」上的預測機率
 */
// 輸入：samples 樣本（每筆有 group 組別）、k 折數、opts 其他訓練參數（傳給 train）
// 輸出：{ probs: 每個樣本的預測機率（沒被預測到是 null）, k: 實際折數, groups: 組別數 }
// 「K 折」：把資料分成 k 份，每次拿 1 份當考題、其他 k-1 份訓練，輪流 k 次。
// 呼叫者：原專案的研究 / 訓練頁面（AI 臨場教練網站本身不會呼叫）。
// { k = 5, ...opts }：k 單獨拿出來（預設 5），其餘參數（lr、epochs…）全部收進 opts 物件，再原封不動傳給 train()。
export function crossValidate(samples, { k = 5, ...opts } = {}) {
  // 找出所有不重複的組別；折數 kk 至少 2、最多等於組別數
  // new Set(...) 會自動去掉重複值；[...集合] 再把它展開回一般陣列
  const groups = [...new Set(samples.map((s) => s.group))];
  const kk = Math.max(2, Math.min(k, groups.length));
  // 每個組別輪流分配到第 0、1、2…折
  // i % kk 是「除以 kk 的餘數」：kk = 3 時，組別依序分到 0,1,2,0,1,2…
  // Object.fromEntries 把 [[組別, 折號], ...] 變成 { 組別: 折號 } 的查詢表
  const foldOf = Object.fromEntries(groups.map((g, i) => [g, i % kk]));
  // probs 先全部填 null，代表「還沒被預測」
  const probs = Array(samples.length).fill(null);
  for (let f = 0; f < kk; f++) {
    // 不在第 f 折的拿來訓練；在第 f 折的記下索引拿來測試
    const trainS = samples.filter((s) => foldOf[s.group] !== f);
    // testIdx 的寫法：先把「屬於第 f 折的」換成自己的索引 i、其他換成 -1，再用 filter 把 -1 去掉
    const testIdx = samples.map((s, i) => (foldOf[s.group] === f ? i : -1)).filter((i) => i >= 0);
    // 訓練或測試資料是空的、或訓練資料只有一種標籤（學不出東西）→ 跳過這折
    if (!trainS.length || !testIdx.length || new Set(trainS.map((s) => s.label)).size < 2) continue;
    // const { X, y } = ...：解構賦值，把回傳物件裡的 X、y 直接拿出來變成兩個變數
    const { X, y } = toXY(trainS);
    const m = train(X, y, opts);
    // 用「沒看過這些資料」的模型 m 來預測測試資料，結果放回原本的位置
    for (const i of testIdx) probs[i] = predictReliability(m, samples[i].features);
  }
  return { probs, k: kk, groups: groups.length };
}

/** 混淆矩陣與常用指標（門檻 thr 以上判為「可信」） */
// 輸入：y 真實標籤、scores 預測機率（null 的跳過不算）、thr 門檻
// 混淆矩陣四格：tp 真陽性（可信且判可信）、fp 假陽性（不可信卻判可信）、
//               tn 真陰性（不可信且擋下）、fn 假陰性（可信卻被擋下）
// 輸出：四格數量與準確率、敏感度、特異度、精確度（分母是 0 時為 NaN）
// 呼叫者：原專案的研究頁面（比較模型與「只看 SNR」規則用）。
// 白話：thr = 0.5 代表「模型覺得有一半以上機會可信，就判為可信」。
export function evaluate(y, scores, thr = 0.5) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  // 逐筆比對：t = 真實標籤、i = 第幾筆
  y.forEach((t, i) => {
    // 這筆沒有預測值就跳過（forEach 裡的 return 只是「跳過這一筆」，不是結束整個函式）
    if (scores[i] === null || scores[i] === undefined) return;
    // 機率 ≥ 門檻 → 預測 1（可信），否則預測 0
    const pred = scores[i] >= thr ? 1 : 0;
    // 依「預測」和「真實」的組合，把這筆放進混淆矩陣四格中的一格
    if (pred === 1 && t === 1) tp++; else if (pred === 1) fp++; else if (t === 0) tn++; else fn++;
  });
  const n = tp + fp + tn + fn;
  // 下面每個指標都用「分母 ? 分子 / 分母 : NaN」：分母是 0 時回傳 NaN（Not a Number，代表無法計算）
  return {
    // n, tp, ... 是簡寫：等同 n: n, tp: tp, ...
    n, tp, fp, tn, fn,
    // accuracy 準確率：全部讀數中判斷正確的比例
    accuracy: n ? (tp + tn) / n : NaN,
    sensitivity: tp + fn ? tp / (tp + fn) : NaN,   // 真的可信的讀數中，有多少被判為可信
    specificity: tn + fp ? tn / (tn + fp) : NaN,   // 真的不可信的讀數中，有多少被擋下來
    precision: tp + fp ? tp / (tp + fp) : NaN,     // 判為可信的讀數中，有多少真的可信
  };
}

/** ROC 曲線與 AUC：把門檻從高到低掃過一遍；AUC = 0.5 是亂猜，1.0 是完美 */
// ROC 曲線：橫軸 = 假陽性率（不可信的被誤判為可信的比例），縱軸 = 真陽性率（可信的被正確判出的比例）；
// 每個門檻對應曲線上一個點。AUC = 曲線下的面積。
// 輸入：y 真實標籤、scores 預測分數；輸出：{ points: [[F, T], ...] 曲線上的點, auc }
// 只有一種標籤時無法計算，回傳對角線和 NaN
// 呼叫者：原專案的研究頁面（畫 ROC 圖、比較 AUC）。
// AUC 的白話意義：隨機挑一筆「可信」和一筆「不可信」，模型給「可信」那筆較高分的機率。
export function roc(y, scores) {
  // 把標籤和分數配成一對 { t, s }，並去掉沒有分數的
  const pts = y.map((t, i) => ({ t, s: scores[i] })).filter((p) => p.s !== null && p.s !== undefined);
  // P = 可信的數量、N = 不可信的數量
  const P = pts.filter((p) => p.t === 1).length, N = pts.length - P;
  // 只有一種標籤時，假陽性率或真陽性率的分母會是 0，無法畫曲線
  if (!P || !N) return { points: [[0, 0], [1, 1]], auc: NaN };
  // 分數由高到低排序：門檻逐步降低，每多放進一筆，就更新 tp 或 fp
  // sort 的比較函式回傳 b.s − a.s：結果為正就把 b 排前面，所以是「由大到小」
  pts.sort((a, b) => b.s - a.s);
  // 曲線從 (0, 0) 開始：門檻最高時什麼都不判為可信
  const points = [[0, 0]];
  // prevF、prevT：上一個點的座標，用來和這個點組成梯形
  let tp = 0, fp = 0, auc = 0, prevF = 0, prevT = 0;
  for (let i = 0; i < pts.length; i++) {
    // 門檻降到這筆的分數：這筆被判為可信，真的可信 → tp 加 1，不可信 → fp 加 1
    if (pts[i].t === 1) tp++; else fp++;
    // 分數相同的幾筆要一起處理，所以只在「下一筆分數不同」或最後一筆時才加一個點
    if (i === pts.length - 1 || pts[i + 1].s !== pts[i].s) {
      // F = 假陽性率（橫軸）、T = 真陽性率（縱軸）
      const F = fp / N, T = tp / P;
      // 梯形面積 = (底 = F 增加量) × (上底 + 下底 = T + prevT) ÷ 2，全部加起來就是 AUC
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
// 輸入：nGroups 模擬幾次校正（幾位受試者）、perGroup 每次幾筆
// 輸出：樣本陣列 [{ group, features, rppg, ref, label, demo: true }, ...]
// 呼叫者：原專案的訓練頁面「使用示範資料」按鈕（AI 臨場教練網站本身不會呼叫）。
// 預設 10 組 × 12 筆 = 120 筆樣本。
export function makeDemoData(nGroups = 10, perGroup = 12) {
  // randn：產生「標準常態分布」的隨機數（平均 0、標準差 1），用 Box–Muller 方法由兩個均勻隨機數換算
  // while (!u) u = Math.random()：Math.random() 可能剛好是 0，而 log(0) 是負無限大，所以抽到 0 就重抽
  const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const out = [];
  // 外層迴圈：每一組 = 一位模擬受試者的一次校正
  for (let g = 0; g < nGroups; g++) {
    const person = randn() * 0.5;                        // 每個人的基本訊號品質不同
    const lamp = Math.random() < 0.3;                    // 這次校正的環境有沒有頻閃的燈
    // 內層迴圈：這次校正中的每一秒（一筆樣本）
    // Math.random() < 0.3 這類寫法：產生 0~1 的隨機數，小於 0.3 的機率就是 30%
    for (let i = 0; i < perGroup; i++) {
      const s = person + randn();                        // 訊號條件（距離、光線）
      const flicker = lamp && Math.random() < 0.5;       // 這一秒被燈光假峰值主導
      const moving = Math.random() < 0.12;               // 這一秒頭在動
      // artifact（假訊號）：燈光頻閃或頭在動，任一個發生就算
      const artifact = flicker || moving;
      const pos = () => 0.6 + 0.4 * Math.abs(randn());   // 正的隨機倍數
      // 依上面的情況產生 8 個特徵：訊號好（s 大）→ SNR 高、各區差異小、心率穩定、臉較大較亮；
      // 頭在動 → 位移、各區差異、心率跳動變大；有燈 / 頻閃 → 背景燈光波動變大
      // 這些係數（1.5、1.8、0.8…）是為了讓模擬資料「看起來像」實測現象而手動挑的，不是量測結果。
      // Math.exp(-s)：s 越大（訊號越好）值越小，用來表示「訊號好 → 差異與跳動都變小」。
      // faceSize 用 Math.min / Math.max 夾在 0.1~0.6 之間，避免出現不合理的臉部大小。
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
      // ref：模擬的真實心率（70~105 BPM）；err：模擬的 rPPG 誤差
      const ref = 70 + Math.random() * 35;
      // err 是一個多行的三元運算子：有假訊號 → 隨機多估或少估 10~35 BPM；
      // 沒有假訊號 → 訊號夠好（s > -0.2）時誤差約 ±2.5，訊號弱時誤差可到 ±22
      // (Math.random() < 0.5 ? -1 : 1)：一半機率是 −1、一半是 1，用來決定誤差的正負號
      const err = artifact
        ? (Math.random() < 0.5 ? -1 : 1) * (10 + Math.random() * 25)   // 抓到假峰值：差很多
        : randn() * (s > -0.2 ? 2.5 : 22);                              // 訊號弱時誤差也大
      // 存成一筆樣本：group 用反引號字串組出「DEMO-1、DEMO-2…」；label 用 labelOf 依誤差自動標記；
      // demo: true 用來提醒「這是假資料」
      out.push({ group: `DEMO-${g + 1}`, features: f, rppg: ref + err, ref, label: labelOf(ref + err, ref), demo: true });
    }
  }
  return out;
}
