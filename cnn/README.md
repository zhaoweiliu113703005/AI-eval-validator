# 表情 CNN（臉部表情辨識模型）

這是我們自己訓練的臉部表情模型，用在網站「即時分析」面板裡的「表情」那一格。
模型只需要在 Google Colab 上訓練**一次**，之後就直接在**使用者自己的瀏覽器裡**執行
（用 onnxruntime-web 這個套件）。攝影機畫面**完全不會上傳**到任何伺服器。

這個資料夾裡的檔案：

| 檔案 | 用途 |
|---|---|
| `train_expression_cnn.ipynb` | v1 訓練筆記本：用 FER2013 原始標籤（7 種表情）訓練 |
| `train_expression_cnn_ferplus.ipynb` | v2 訓練筆記本：同樣的圖片，改用 FERPlus 標籤（8 種表情）訓練。**網站目前用的是這一版** |
| `confusion_matrix.png` | v1 在測試集上的混淆矩陣（給報告用） |
| `confusion_matrix_ferplus.png` | v2 在測試集上的混淆矩陣（給報告用） |

訓練好的模型檔放在網站根目錄的 `models/` 資料夾：`models/expression_cnn.onnx`（模型本體，約 5 MB）
和 `models/expression_labels.json`（標籤名稱、前處理參數、測試準確率）。

> 名詞小辭典
> - **CNN（卷積神經網路）**：專門處理圖片的神經網路，會用很多小的「濾鏡」掃過圖片，一層一層找出邊緣、五官形狀等特徵。
> - **ONNX**：一種通用的模型檔案格式。PyTorch 訓練好的模型轉成 ONNX 之後，瀏覽器裡的 onnxruntime-web 就能直接讀取並執行。
> - **Colab**：Google 提供的免費線上 Python 筆記本環境，可以借用 GPU（顯示卡）來加速訓練。
> - **準確率（accuracy）**：在模型從沒看過的測試圖片上，猜對表情的比例。

## 整體流程（Pipeline）

```
camera frame ──► face detection (MediaPipe, in browser) ──► crop face, grayscale, 48x48
             ──► expression CNN (ONNX, in browser) ──► 8 expression probabilities (v1: 7)
             ──► "tension" score, compared with the user's own warm-up baseline
```

用文字說明每一步：

1. **攝影機畫面**：使用者在面試或簡報練習時打開鏡頭，瀏覽器拿到即時影像。
2. **找臉（MediaPipe 臉部偵測）**：用 Google 的 MediaPipe BlazeFace 小模型找出畫面中的臉在哪裡（一樣在瀏覽器裡跑）。
   如果畫面中有好幾張臉，取面積最大的那一張。
3. **裁切成 48x48 灰階**：在臉的周圍多留一點邊（約 1.15 倍），裁成正方形，縮小到 48x48 像素，
   再把彩色轉成灰階。這樣做是為了跟訓練資料（FER2013 的臉都是 48x48 灰階、置中的大頭照）長得一樣。
4. **正規化**：每個像素值 `x = (pixel/255 − 0.5) / 0.5`，也就是把 0–255 換算成 −1 到 1。訓練時也是這樣算，兩邊必須一致。
5. **表情 CNN（ONNX）**：模型輸出 8 個數字（logits），經過 softmax 變成 8 種表情各自的機率，加起來等於 1。
6. **緊張分數**：把 5 種「負面」表情（生氣、厭惡、恐懼、難過、輕蔑）的機率加總，
   再和**使用者自己剛開始時的狀態（暖身基準線）**比較。比基準高越多，就代表越緊張。

## 資料集：FER2013 與 FERPlus

### FER2013（v1 使用）

- 2013 年 Kaggle 比賽公開的臉部表情資料集，共 **35,887 張** 48x48 灰階人臉。
- 每張圖只有一個標籤，共 **7 種表情**：angry（生氣）、disgust（厭惡）、fear（恐懼）、happy（開心）、
  neutral（中性／面無表情）、sad（難過）、surprise（驚訝）。
- 已知問題：標籤很「吵」（有不少標錯的圖），而且各類別數量很不平均（例如 disgust 只有幾百張）。
  連人類在這個資料集上的一致程度也只有約 65%。

### FERPlus（v2 使用，網站目前的版本）

- 微軟把 FER2013 的**每一張圖重新請 10 個人標註**（MIT 授權，github.com/microsoft/FERPlus）。
  圖片完全一樣，只是標籤變得乾淨很多。
- 多了一種表情 **contempt（輕蔑）**，所以總共 **8 種表情**。網站用的標籤順序（見 `models/expression_labels.json`）：
  `neutral, happy, surprise, sad, angry, disgust, fear, contempt`。
- 每張圖存的是「10 個人各投給哪個表情」的**票數**。我們不是只取最多票的那一個，而是把票數轉成**機率分佈**
  （例如 7 票開心、3 票驚訝 → 開心 0.7、驚訝 0.3），讓模型學「這張臉大家的看法分佈」，這叫做**軟標籤（soft labels）**。
- 清理規則：沒有圖片名稱的、最高票是「unknown（看不出來）」或「NF（不是臉）」的圖會被丟掉；
  只有 1 票的零星選項會被去掉（常見的 FERPlus 清理方式），避免單一標註者的雜訊。
- 資料切分沿用原本的 `Usage` 欄位：Training（訓練）／PublicTest（驗證）／PrivateTest（最後測試）。

## 模型架構

v1 和 v2 用**完全相同**的模型架構，差別只在最後輸出幾種表情（7 或 8）。

| | |
|---|---|
| 輸入 | `input`：float32，形狀 `[batch, 1, 48, 48]`（batch 張圖、1 個灰階通道、48x48），`x = (pixel/255 − 0.5) / 0.5` |
| 特徵層 | 4 個卷積區塊，通道數 32→64→128→256。每個區塊 = 2 次「3x3 卷積 + BatchNorm + ReLU」，再接 max-pool（圖片長寬減半）和 dropout |
| 圖片大小變化 | 48 → 24 → 12 → 6 → 3 |
| 分類層 | 全域平均池化（把 3x3 的特徵圖平均成一個值）→ 全連接層 256→128 → ReLU → Dropout 0.5 → 全連接層 128→8（v1 為 7） |
| 大小 | 約 120 萬個參數，ONNX 檔約 5 MB，小到可以在瀏覽器裡即時執行 |
| 輸出 | `logits`：形狀 `[batch, 8]`，要再做 softmax 才是機率 |

名詞簡單說明：
- **BatchNorm**：把每一層的數值調整到穩定的範圍，讓訓練更快、更穩。
- **ReLU**：把負數變成 0 的簡單函數，讓網路可以學非線性的規則。
- **Max-pool**：每 2x2 格子只留最大值，圖片變小一半，保留最明顯的特徵。
- **Dropout**：訓練時隨機關掉一部分神經元，避免模型死背訓練資料（過擬合）。

## 訓練方式

| 項目 | v1（FER2013） | v2（FERPlus） |
|---|---|---|
| 損失函數 | 交叉熵 + 類別權重（少見的類別權重較高）+ label smoothing 0.1 | 軟標籤交叉熵（和 10 人投票的機率分佈比較） |
| 優化器 | AdamW，學習率 2e-3，weight decay 1e-4 | 同左 |
| 學習率排程 | One-cycle（先升後降） | 同左 |
| 資料增強 | 隨機裁切縮放、左右翻轉、旋轉 ±10 度、亮度／對比調整 | 同左，再加上隨機擦除一小塊（RandomErasing） |
| 訓練輪數 | 40 epochs | 50 epochs |
| 其他 | 混合精度（float16，加速）；保留驗證集上最好的那一輪 | 同左 |

- **資料增強（augmentation）**：每次訓練時把圖片隨機做小變化，讓模型看過更多樣的臉，比較不會死背。只用在訓練集。
- **類別權重**：v1 的 FER2013 各類別數量差很多，所以把少見類別的錯誤算得比較重，權重夾在 0.3–3.0 之間，避免 disgust 主導。
- **Label smoothing**：不要求模型 100% 確定，給正確答案 0.9 左右的目標，減少過度自信。

## 自己訓練一次（免費，約 30 分鐘）

1. 在 Google Colab 開啟 `train_expression_cnn.ipynb`（v1）或 `train_expression_cnn_ferplus.ipynb`（v2）
   （File → Upload notebook）。
2. Runtime → Change runtime type → 選 **T4 GPU**。
3. Runtime → **Run all**。資料集會自動從 Kaggle 下載；
   如果 Kaggle 要求登入，照筆記本第 2 步的說明操作（在新的 cell 執行 `kagglehub.login()`）。
   v2 如果 Kaggle 拒絕下載，請先打開 FER2013 比賽頁面，在 Rules 分頁按一次「I Understand and Accept」。
4. 最後一個 cell 會下載三個檔案。前兩個放到網站 repo 的 `models/` 資料夾裡（直接覆蓋舊檔）：
   - `expression_cnn.onnx`：模型本體（約 5 MB）
   - `expression_labels.json`：標籤名稱、前處理參數、測試準確率
   - `confusion_matrix.png`（v2 為 `confusion_matrix_ferplus.png`）：混淆矩陣圖，放報告用

v2 輸出的檔名和 v1 一樣，所以網站程式碼**不用改**，只要替換 `models/` 裡的兩個檔案、重新整理網頁即可。

## ONNX 匯出

訓練完成後，筆記本會把 PyTorch 模型轉成 ONNX 檔：

- 輸入名稱 `input`、輸出名稱 `logits`，第 0 維（batch 數量）設為可變動，所以一次可以放 1 張或多張圖。
- 使用 ONNX opset 17。
- 匯出後會用 `onnx.checker` 檢查檔案格式，再用 onnxruntime 跑 8 張隨機圖，
  確認 ONNX 和 PyTorch 的輸出差距小於 0.001（確定轉檔沒有改變模型的行為）。
- 同時寫出 `expression_labels.json`：記錄標籤順序、輸入大小、mean/std、測試準確率。
  網站是從這個檔案讀取標籤順序和前處理參數的，所以兩個檔案一定要一起換。

## 結果：準確率 82.4%（v2，網站目前使用）

測試集為 FERPlus 的 PrivateTest，答案用 10 人投票的多數決，詳見 `confusion_matrix_ferplus.png`：

| | |
|---|---|
| 測試準確率 | 82.2%；加上「鏡像平均」後為 **82.4%** |
| 表現好的類別 | happy 0.93、surprise 0.88、neutral 0.87、angry 0.82 |
| 表現差的類別 | sad 0.58（常被當成 neutral）、fear 0.35（常被當成 surprise）、disgust 0.17（常被當成 angry）、contempt 0.00（被當成 neutral／angry） |
| 輸出 | `logits`：`[batch, 8]`，標籤順序在 `expression_labels.json` |

- **鏡像平均（mirror averaging，一種 test-time augmentation）**：把同一張臉左右翻轉再跑一次，兩次的機率取平均，
  可以多換一點點準確率。這只用在筆記本的測試；網站裡每張畫面只跑一次（對應 82.2% 那個數字），
  但網站會把連續幾張畫面的結果平滑起來，效果類似。
- **為什麼弱的類別這麼弱**：disgust、fear、contempt 在 FERPlus 裡訓練圖片非常少，所以模型很少單獨猜它們。
- **為什麼這不影響網站**：緊張分數是把所有負面類別（angry、disgust、fear、sad、contempt）**加總**，
  所以負面類別「之間」互相認錯（例如 disgust 被認成 angry）並不會改變分數。
- **注意**：v2 的準確率是用比較乾淨的 FERPlus 標籤算的，**不能直接和 v1 的 FER2013 數字比較**。
- v1 的模型檔另外備份在 repo 外面。

## v1 模型（舊版，參考用）

| | |
|---|---|
| 資料集 | FER2013：35,887 張 48x48 灰階人臉，7 種標籤（angry, disgust, fear, happy, neutral, sad, surprise） |
| 架構 | 同上：4 個卷積區塊（32→64→128→256 通道，2 次 3x3 卷積 + BatchNorm + ReLU、max-pool、dropout），全域平均池化，2 層全連接層 |
| 大小 | 約 120 萬參數，ONNX 約 5 MB |
| 訓練 | AdamW、one-cycle 學習率、label smoothing 0.1、類別權重（FER2013 類別不平均）、輕度資料增強、40 epochs |
| 預期準確率 | FER2013 測試集約 63–67%（人類在這個資料集上的一致程度約 65%） |
| 輸入 | `input`：float32 `[batch, 1, 48, 48]`，`x = (pixel/255 − 0.5) / 0.5` |
| 輸出 | `logits`：`[batch, 7]`，要再做 softmax |

## 網站（瀏覽器）怎麼使用這個模型

實際程式在網站根目錄的 `app.js`（搜尋 `expression analysis`）：

1. **只有打開鏡頭才載入**：第一次開鏡頭時，才從 CDN 載入 onnxruntime-web（WASM 版，單執行緒）
   和 MediaPipe 臉部偵測，並讀取 `models/expression_cnn.onnx` 和 `models/expression_labels.json`。
   載入失敗的話，表情格子會顯示失敗訊息，下次開鏡頭會再試一次。
2. **每秒分析 4 次**（不是每一張畫面都跑），以節省電腦資源。
3. **前處理和訓練一致**：裁正方形臉部 → 縮到 48x48 → 用 `0.299R + 0.587G + 0.114B` 轉灰階 →
   用 json 裡的 mean/std 正規化 → 送進模型 → softmax 得到 8 個機率。
4. **平滑**：新結果只佔 30%、舊結果佔 70%（指數平滑），大約平均過去一秒，避免顯示的表情一直跳動。
5. **暖身基準線**：偵測到臉之後的前 **30 秒**當作這位使用者「自己平常的樣子」，記錄負面表情比例的平均值。
6. **相對緊張程度**：之後每次都算「負面表情比例 − 基準線」，差超過 0.08 顯示「有點緊張」，超過 0.2 顯示「緊張」。
   這樣天生臉比較嚴肅的人也不會一直被判成緊張。
7. 畫面上會在臉的位置畫框，並顯示目前最可能的表情和百分比。表情和心率（rPPG）會一起放在報告裡比較。

使用原則：

- 不要對使用者說「你在害怕」。機率只拿來當**相對的緊張訊號**：和使用者自己的暖身狀態比較，並搭配心率、說話速度一起看。
- **表情不等於情緒**。FER2013 已知在不同族群、不同光線下有偏差，所以報告應該描述「變化」
  （例如「第 3 題時你的表情看起來比較緊繃」），而不是診斷感受。
- 單一負面類別（fear、disgust、contempt）準確率很低，網站**從不單獨使用**它們，只看負面類別的總和。
