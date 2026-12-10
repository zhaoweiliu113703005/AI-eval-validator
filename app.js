/* AI 臨場教練 — 網站前端（負責人：劉昭緯）
   鏡頭分析（心率、表情、臉部朝向）和語音轉文字都在使用者的瀏覽器裡執行；
   題目、追問與回饋則由 AI 產生，透過 worker/ 資料夾裡的 Cloudflare Worker（一個放在雲端的小型後端程式）取得。

   ===== 這個檔案在做什麼 =====
   整個網站的畫面與互動都寫在這一個檔案裡。index.html 只放一個空的容器，
   這支程式會依網址的 # 後面那段（例如 #setup）決定要畫出哪一頁，這叫做「路由（routing）」。
   全部程式包在一個「立即執行的函式（IIFE）」裡：(function () { ... })();
   這樣裡面的變數不會跑到全域，也不會和別的檔案互相干擾。

   ===== 頁面（路由）=====
   #intro      首頁：介紹網站功能，有「開始練習」和「看範例報告」按鈕
   #setup      設定頁：選模式（模擬面試／課堂報告）、填職缺與履歷、上傳檔案
   #prep       準備頁：等 AI 出題、量 30 秒平靜心率、下載語音辨識模型
   #interview  面試頁：暖身問名字 → 逐題作答（送到 /api/answer）→ 必要時追問
   #present    報告頁：暖身問組別 → 完整報告（即時逐字稿）→ 教授依內容提問
   #report     回饋報告頁：圖表、統計數字、AI 逐題回饋（/api/report），失敗可重試

   ===== 檔案內的段落（由上到下）=====
    1. 文字（I18N）：中文 zh、英文 en 兩套介面文字
    2. 狀態（state）：整個網站共用的資料，和幾個小工具函式
    3. 共用元件：假人臉 SVG、鏡頭區塊
    4. AI 面試官頭像：預先產生的表情圖片疊在一起，切換顯示
    5. 後端題目與準備頁：建立練習、向 /api/start 拿題目、準備頁畫面
    6. 畫面（views）：首頁動畫與首頁
    7. 檔案附件：讀 PDF（pdf.js）、Word / PowerPoint（解壓縮 docx / pptx）成文字
    8. 設定頁、面試頁、報告模式頁的畫面
    9. 報告資料：範例資料、錄下這次練習、把資料整理成報告模型
   10. 表情 vs 心率每 30 秒的交叉比對
   11. 報告頁：儀表、統計卡、折線圖、AI 回饋
   12. 頂端列與 render()（畫出目前頁面）、換頁時的處理
   13. 鏡頭
   14. 表情分析：MediaPipe 找臉 + 我們自己訓練的 CNN（用 onnxruntime-web 在瀏覽器執行）
   15. 心率（rPPG）與閉環音樂：使用 rppg/coach.js（隊友的系統）
   16. 語速與贅字統計
   17. 語音轉文字：stt/stt-worker.js 裡的 sherpa-onnx 模型
   18. 作答流程：聆聽 →「完成作答」→ /api/answer → 面試官說話 → 再聆聽
   19. 報告模式流程：報告 → 教授提問 → 作答
   20. 暖身：問名字／組別，從回答中猜出名字或組號
   21. 逐字稿與作答區塊
   22. 文字轉語音（瀏覽器內建的語音合成）
   23. 事件處理：點擊、輸入、拖放檔案、換頁、啟動 */
// ===== 給初學者的名詞小辭典（看不懂下面的程式時，可以回來這裡查）=====
// 變數（variable）：有名字的「盒子」，用來存資料。
//   const 宣告的盒子不能再換成別的東西；let 宣告的可以重新指定新的值。
// 函式（function）：一段有名字、可以重複使用的程式。有兩種寫法：
//   function 名字(參數) { ... }，以及「箭頭函式」(參數) => 結果。
// 參數（parameter）：呼叫函式時丟進去的資料。回傳值（return）：函式做完後交回來的結果。
// 陣列（array）：用 [ ] 包起來、有順序的一串資料，例如 ["a", "b"]；
//   用 [0]、[1] 取出第幾個（注意：從 0 開始算）。
// 物件（object）：用 { } 包起來、「名稱: 值」成對的資料，例如 { lang: "zh" }；用 .lang 取出值。
// 字串（string）：文字資料，用 "..." 或 '...' 包起來。
//   用反引號 `...` 包起來的叫「樣板字串（template literal）」：可以跨很多行，
//   而且可以用 ${ 運算式 } 把變數的值直接嵌進文字裡。這個檔案大量用它來組出一大段 HTML。
// DOM（Document Object Model）：瀏覽器把網頁上每個標籤都變成 JavaScript 可以操作的物件。
//   例如 document.getElementById("x") 找到 id="x" 的元素，
//   再改它的 textContent（文字）、innerHTML（裡面的 HTML）或 classList（CSS 樣式名稱）。
// 事件（event）：使用者或瀏覽器發生的事，例如點擊、捲動、圖片載入失敗。
//   用 addEventListener("事件名稱", 函式) 登記「發生時要執行哪個函式」。
// 回呼函式（callback）：先交給別人、等某件事發生後才會被呼叫的函式。
//   例如 setTimeout(函式, 1000) 會在 1000 毫秒（1 秒）後呼叫那個函式。
// Promise／async／await：網路請求這類「要等一下才有結果」的工作，會回傳一個 Promise（承諾之後給結果）。
//   在 async 函式裡寫 await，就能「等它完成再往下執行」；等待的時候畫面不會卡住。
// localStorage：瀏覽器提供的小型儲存空間，用「鍵: 值」存文字，關掉網頁再打開仍然存在。
// 三元運算子「條件 ? A : B」：條件成立就得到 A，否則得到 B，是 if / else 的簡短寫法。
// &&（而且）和 ||（或者）：a && b 是 a 成立才看 b；a || b 是 a 沒有值（例如 null、""、0）時改用 b，常用來給預設值。
(function () {
  // "use strict"：嚴格模式。讓 JavaScript 對常見錯誤（例如忘了宣告變數就使用）直接報錯，比較容易抓到 bug。
  "use strict";

  // ==================== 1. 文字（I18N）====================
  // I18N 是「國際化（internationalization）」的縮寫。
  // 這裡存放所有畫面上的文字：zh 是繁體中文、en 是英文，兩邊的屬性名稱要一模一樣，
  // 程式用 t.xxx 取出目前語言的文字（t 在下面的 state 段落設定）。
  // 文字中的 {n}、{name} 等是「佔位符」，程式會用 .replace() 換成實際的數字或名字。
  // I18N 本身是一個大物件，裡面只有兩個屬性：zh 和 en，各自又是一個物件，裝著一模一樣的「屬性名稱」。
  // 例如 I18N.zh.brand 是 "AI 臨場教練"，I18N.en.brand 是 "AI Practice Coach"。
  // 有些值是陣列（用 [ ] 包起來），代表一組有順序的文字，例如清單或卡片；程式會用 .map() 一個一個畫出來。
  const I18N = {
    // ----- 繁體中文 -----
    // zh 這個物件裡的每一個「屬性名稱: 文字」，在下面的 en 裡都有一個同名的英文版本。
    zh: {
      // 頂端列：網站名稱與「首頁」按鈕
      // brand 顯示在頂端列左邊；home 是回到首頁的按鈕文字。
      brand: "AI 臨場教練", home: "首頁",
      // 首頁（#intro）：大標題、介紹文字、範例報告預覽卡片、五個功能說明卡片
      // heroKicker：大標題上方的三個小標語（陣列），viewIntro() 會把每一個變成一個 <li> 清單項目。
      heroKicker: ["模擬面試", "課堂報告", "即時回饋"],
      // heroTitle：大標題分成兩行（陣列的第 0 個和第 1 個），第二行前面會加上星形小圖示。
      heroTitle: ["上場之前，", "先在這裡練一次。"],
      // introBody：大標題下面的一段介紹文字。
      introBody: "AI 扮演面試官或台下聽眾，依你的履歷或報告內容提問；同時在瀏覽器裡分析表情、臉部朝向、心率與語速，結束後給你逐題回饋。",
      // introStart／introSample：首頁兩個按鈕的文字（開始練習、看範例報告）。
      introStart: "開始練習", introSample: "看範例報告",
      // introAlt：給「看不到圖的人」（例如使用螢幕報讀軟體的視障者）聽的圖片說明文字。
      introAlt: "範例報告預覽：綜合分數 7.4，各項表現，以及作答過程的緊張程度曲線",
      // hc 開頭的屬性是首頁三張預覽卡片（hero card）上的文字；Meta 是卡片右上角的小字。
      hcBars: "表現分析", hcBarsMeta: "5 項",
      // hcBarItems：每一項是 [名稱, 數值]，數值 0–100 會變成長條的寬度百分比（74 → 寬度 74%）。
      hcBarItems: [["回答內容", 74], ["臉正對鏡頭", 71], ["語速穩定", 58], ["表情放鬆", 66], ["心率平穩", 62]], hcSample: "範例",
      // hcScore 綜合分數卡的標題；hcCurve 緊張程度曲線卡的標題。
      hcScore: "綜合分數", hcCurve: "緊張程度", hcCurveMeta: "5 題",
      // introFeat：首頁下方五張功能卡片，每張是 [標題, 說明]；順序要和 FEAT_ICONS（卡片圖示）一致。
      introFeat: [
        ["模擬面試", "AI 面試官依你的履歷出題，回答有問題才追問，每題最多 1 次。"],
        ["課堂報告", "完整講完你的報告，AI 全程不打斷，結束後依內容提出 2–4 個問題。"],
        ["即時分析", "心率與表情和你在等候室時比較，再加上臉部朝向與語速，找出哪一題最緊張。"],
        ["放鬆一下", "偵測到你很緊張時，可以選擇一邊回答、一邊播放依心率自動調整的音樂與雙耳節拍。"],
        ["中英文都能練", "提問和追問用你選的練習語言，回饋報告跟著網頁的語言，中文、英文都可以。"]
      ],
      // 設定頁（#setup）：標題、步驟 1 選模式、步驟 2 填練習內容
      // title、lede：設定頁的大標題和標題下面的一句說明。
      title: "設定這次練習",
      lede: "選擇模式、貼上職缺與履歷，就可以開始。",
      // step1／step2／step3 中間的空白是「全形空白」（　），讓數字和文字之間隔開一點。
      step1: "1　選擇練習模式", interview: "模擬面試", interviewDesc: "AI 面試官依你的履歷出題，回答不夠具體會追問。",
      present: "課堂報告", presentDesc: "完整講完你的報告，AI 全程不打斷，結束後再提問。",
      step2: "2　練習內容", track: "應徵領域", job: "應徵職缺", otherJob: "其他（依職缺說明出題）",
      // 應徵領域清單：每一個領域的格式是 [領域名稱, 職缺清單]。
      // zh 和 en 的順序與數量必須完全相同，因為程式記的是「第幾個」，這樣切換語言後原本的選擇才不會跑掉。
      tracks: [
        ["金融", ["投資銀行部暑期實習", "商業銀行儲備幹部實習", "投信研究部實習", "金融科技新創 BD 實習", "會計師事務所財務顧問實習"]],
        ["企管／顧問／行銷", ["管理顧問實習", "行銷企劃實習", "儲備幹部（MA）", "產品經理實習"]],
        ["軟體／資料", ["軟體工程實習", "資料分析實習", "機器學習工程實習", "前端工程實習"]],
        ["人資／使用者研究", ["人力資源實習", "使用者研究實習", "市場調查研究員", "社會企業專案助理"]],
        ["公共政策／國際組織", ["政策分析實習", "智庫研究助理", "國際組織實習", "公共事務實習"]],
        ["國際商務", ["跨國企業業務實習", "國際行銷實習", "供應鏈管理實習", "海外市場拓展實習"]]
      ],
      // 設定頁：職缺說明欄位（jdPh 的 Ph 是 placeholder，輸入框裡淡淡的提示文字）
      jd: "職缺說明（選填）", jdPh: "貼上職缺的工作內容、條件要求與加分條件。",
      jdHint: "貼了之後，AI 會挑出這個職缺最重視的能力來出題與評分；沒貼就依領域和職缺名稱出題。",
      // 設定頁右側摘要欄：練習模式、分析項目、準備清單
      // 屬性名稱結尾的 I 代表 interview（面試模式），P 代表 present（報告模式）；後面很多名稱都用這個規則。
      modeLabel: "練習模式", modeShortI: "依履歷出題，回答不具體會追問", modeShortP: "完整講完報告，AI 再依內容提問",
      analysis: "分析項目", ready: "準備清單", readyCam: "鏡頭與麥克風：開始後會請你允許", readyPhones: "請戴耳機：放鬆音樂和面試官的聲音才不會被麥克風收進去", readyYes: "已提供", readyNo: "尚未提供",
      // 上傳檔案（職缺說明／履歷）的按鈕、說明與錯誤訊息
      // fileTypes 裡的「10MB」要和程式裡的 MAX_FILE（檔案大小上限）一致。
      uploadFile: "上傳檔案", fileTypes: "PDF、Word（.docx）、TXT、MD・最大 10MB・也可以拖曳到上方；檔案的文字會放進文字框",
      fileSent: "已把檔案的文字放進上面的文字框，AI 讀的就是這段，可以再修改。", fileReading: "正在讀取檔案的文字…", errNoText: "讀不到這個檔案的文字（可能是掃描檔或圖片），請直接把文字貼上。", removeFile: "移除檔案",
      errType: "只支援 PDF、Word（.docx）、TXT、Markdown（.md）。舊版 .doc 請先另存成 .docx；圖片請改貼文字。", errBig: "檔案超過 10 MB。",
      // 履歷欄位
      resume: "你的履歷", resumePh: "貼上學歷、實習、社團、競賽經歷，面試官會從這裡挑題目深入追問。",
      // 課堂報告模式的設定：課程主題、上傳簡報、報告後提問數、練習語言
      // slidesRead 裡有兩個佔位符：{name} 會換成檔名，{n} 會換成讀到的頁數（見 slidesNote()）。
      course: "課程與報告主題", coursePh: "例：深度學習概論／期中專題報告", upload: "上傳簡報", uploadHint: "支援 .pptx、.pdf，AI 會參考投影片的文字提問", slidesReading: "正在讀取投影片的文字…", slidesRead: "{name}：已讀出 {n} 頁的文字，AI 提問時會參考", slidesFail: "讀不到這份簡報的文字（可能是圖片或掃描檔），AI 會只依你的口頭報告提問。",
      // qcount、speakLang：兩個下拉選單的標題。
      qcount: "報告後提問數", speakLang: "練習語言",
      // 設定頁步驟 3：分析項目、放鬆音樂選項、隱私說明
      step3: "3　分析項目", relaxOpt: "偵測到我很緊張時，提示我可以一邊回答、一邊播放依心率調整的音樂（需戴耳機）",
      privacy: "鏡頭畫面和聲音只在你的瀏覽器裡分析，不會上傳。送給 AI 的只有文字和數字：履歷、職缺說明、作答逐字稿，以及心率與表情的統計數字（用來出題、評分與調整音樂）。",
      // 開始按鈕文字與題號格式
      // qLabel 的 {n} 會換成題號，例如「第 3 題」。
      startI: "開始模擬面試", startP: "開始報告練習", starting: "正在準備題目…", qLabel: "第 {n} 題",
      // 四種感測（分析）項目：[名稱, 使用的技術]
      // sensors 的順序要和 SENSOR_ICONS（表情、眼睛、愛心、麥克風四個圖示）一致。
      sensors: [["表情辨識", "自訓練 CNN"], ["臉部朝向", "MediaPipe 臉部偵測"], ["心率偵測", "rPPG，只用鏡頭"], ["語音辨識", "即時逐字稿、語速、贅字"]],
      // on：分析項目旁邊顯示「已開啟」的小標籤。
      on: "已開啟",
      // 面試頁（#interview）：結束按鈕、題目進度、面試官名稱與狀態、鏡頭相關文字
      end: "結束並看報告",
      // steps：面試五個階段的名稱，面試頁上方的進度標籤會用到：答過的標成 done，目前這題標成 now。
      steps: ["自我介紹", "應徵動機", "行為題", "專業知識", "履歷深入"],
      // ivName 面試官名稱；ivListen／ivSpeak 是頭像下方的狀態文字（setTalking() 會切換）。
      ivName: "AI 面試官", ivListen: "聆聽中", ivSpeak: "說話中",
      local: "影像只在本機分析", hrTag: "臉部區域：心率偵測", recording: "作答中", camOn: "開啟鏡頭", camOff: "關閉鏡頭", camFail: "無法開啟鏡頭，請檢查瀏覽器權限。",
      // 面試頁預設顯示用的範例追問題目，以及逐字稿、停止作答等按鈕
      followTag: "第 3 題・追問", question: "你提到期限很趕，最後的結果是什麼？你怎麼知道這個做法有效？",
      // liveTx：逐字稿區塊的標題。
      liveTx: "即時逐字稿",
      stop: "停止作答", repeat: "再唸一次題目",
      // 偵測到緊張時跳出的提示框，和閉環音樂播放卡片的文字
      alertTitle: "你好像有點緊張", alertBody: "你的表情和心率看起來比在等候室時緊繃。要不要一邊回答，一邊在背景播放依心率調整的音樂？",
      // listen／keepGoing：緊張提示框的兩個按鈕。
      listen: "播放放鬆音樂", keepGoing: "不用了",
      // alertBodyHr 的 {pct} 會換成「心率比平靜時高出幾 %」。
      alertBodyHr: "心率比在等候室時高出約 {pct}%。要不要一邊回答，一邊在背景播放音樂？音樂會依你的心率自動調整。",
      musicTitle: "閉環音樂播放中", musicBody: "音樂和雙耳節拍在背景播放，面試照常進行。每 5 秒依心率調整：心率偏高時放鬆，平穩後轉為專注。",
      musicMode: "模式", modeRelax: "放鬆", modeFocus: "專注", beat: "雙耳節拍", musicSrc: "音樂",
      // musicSrcs 是一個物件：鍵（connecting、ai…）是音樂來源的代號，值是要顯示給使用者看的名稱。
      musicSrcs: { connecting: "連線 AI 即時音樂中…", ai: "AI 即時生成（Lyria）", test: "測試音源", stems: "預先生成的 AI 音樂", library: "AI 音樂庫", offline: "程式合成音樂" },
      // musicFail：音樂播放失敗時的提示。
      musicFail: "音樂無法播放，請再試一次。",
      // 等候室：開始前量平靜心率時的文字
      restTitle: "等候室", restBody: "面試官馬上就來。請自然坐好、看著鏡頭、頭部不要動，正在量你平靜時的心率。",
      // restLeft 的 {n} 會換成倒數剩下的秒數。
      restLeft: "還剩 {n} 秒", restMore: "訊號還不夠，再量一下（最多 60 秒）", restFace: "找不到臉，請面向鏡頭", restSkip: "跳過，直接開始",
      // 暖身對話：面試模式問名字（I），報告模式問組別（P）；不計分
      // warmReplyI 的 {name} 會換成從使用者回答中猜出來的名字。
      warmTag: "暖身", warmAskI: "你好，我是今天的面試官。開始之前，先請問怎麼稱呼你？", warmReplyI: "好的，{name}你好，很高興認識你。我們開始吧。",
      warmReplyNoName: "好的，很高興認識你。我們開始吧。", warmAskP: "好，請問你們是第幾組？", warmReplyP: "好，第 {n} 組，請開始報告。", warmReplyPNo: "好，請開始報告。",
      // 準備頁（#prep）：AI 出題、平靜心率、語音辨識模型下載三項進度
      prepTitle: "題目準備中", prepSub: "AI 正在依你的職缺和履歷出題；同時量 30 秒平靜心率，作為之後判斷緊張的基準。兩件都完成就會自動開始面試。",
      // {n} 換成題數；{b} 換成平靜心率（bpm）；{p} 換成下載進度百分比。
      prepQ: "AI 出題", prepQWait: "出題中…", prepQDone: "已出好 {n} 題", prepQSample: "AI 暫時無法出題，先用 {n} 題範例題目",
      prepHr: "平靜心率（約 30 秒）", prepCam: "開啟鏡頭中…", prepHrDone: "完成・{b} bpm", prepHrNone: "沒有量到，面試中仍會即時顯示心率",
      prepStt: "語音辨識模型", prepSttWait: "下載中 {p}%（第一次約 200 MB）", prepSttDone: "已就緒", prepSttFail: "無法使用，面試時改用打字作答",
      // prepTip、prepSkip、prepBack、prepWaitQ：準備頁的提示、按鈕和「題目還沒好」的說明（paintPrep() 會切換）。
      prepTip: "請自然坐好、臉在畫面中、頭部不要動，慢慢呼吸。", prepSkip: "跳過心率量測", prepBack: "返回設定", prepWaitQ: "心率量好了，題目還在準備，好了會自動開始。",
      // 心率小卡的說明文字（bpm = 每分鐘心跳次數），以及音樂播放卡片的音量、停止按鈕
      hrRest: "量測中", hrCalm: "bpm・平靜時 {b}", hrWeak: "訊號不足，請靠近鏡頭、光線充足", hrNoBase: "bpm・沒有量到平靜心率",
      musicElapsed: "已播放", volume: "音量", stopMusic: "停止音樂",
      // 面試頁右側「即時分析」面板：四個小卡 [名稱, 數值, 說明, 進度條百分比]，以及表情模型的狀態文字
      // tension／high／tensionNote：「綜合緊張程度」小卡的標題、等級和說明。
      liveTitle: "即時分析", tension: "綜合緊張程度", high: "偏高", tensionNote: "綜合表情與心率，和你在等候室時的狀態比較",
      // metrics 每一項是陣列 [名稱, 數值, 說明, 進度條百分比]；"—" 代表還沒有數值，最後的 0 代表進度條是空的。
      metrics: [["臉部朝向", "—", "臉正對鏡頭的時間", 0], ["表情", "—", "表情辨識 CNN", 0], ["心率", "—", "bpm", 0], ["語速", "—", "開始說話後計算", 0]],
      // expr.levels 依緊繃程度排列：第 0 個「放鬆」、第 1 個「略緊繃」、第 2 個「緊繃」。
      // expr.names 是表情代號對應的中文名稱；這些代號就是表情辨識 CNN 會輸出的類別。
      expr: { loading: "載入表情模型中…", fail: "表情模型載入失敗", noFace: "找不到臉，請面向鏡頭", warm: "暖身中，建立基準", levels: ["放鬆", "略緊繃", "緊繃"],
        names: { angry: "生氣", disgust: "厭惡", fear: "害怕", happy: "開心", neutral: "中性", sad: "難過", surprise: "驚訝", contempt: "輕蔑" } },
      // 課堂報告頁（#present）：兩個階段名稱、範例投影片、聆聽提示、範例問題、即時指標
      presentSub: "課堂報告模式",
      phase1: "報告中", phase2: "AI 提問",
      // 下面這幾行（投影片 4 / 12 等）是範例畫面用的假內容，讓畫面在還沒有真實資料時也有東西可看。
      slideNo: "投影片 4 / 12", slideTitle: "系統架構：哪些是我們自己訓練的模型", slideBody: "表情辨識與語音情緒兩個 CNN 自行訓練，Gemini、Whisper、MediaPipe 則串接現成模型。",
      prev: "上一張", next: "下一張", elapsed: "已報告", suggest: "建議 8 分鐘",
      listenTitle: "AI 正在聆聽，不會打斷你", listenBody: "請把報告完整講完。AI 會記下你講的內容（有上傳投影片也會參考），結束後再提問。",
      done: "我講完了，開始提問", qaTitle: "AI 根據你的報告提出 3 個問題", redo: "重新報告", answerBtn: "開始回答",
      // qa：範例的報告後提問，每一項是 [標題, 問題內容]。
      qa: [["問題 1", "你們這份報告最核心的結論是什麼？支持它的證據是什麼？"], ["問題 2", "你們的資料或案例是怎麼挑選的？可能有什麼偏誤？"], ["問題 3", "如果再多一個月，你們會怎麼改進這份研究？"], ["問題 4", "這個結果可以推廣到其他情境嗎？有什麼限制？"]],
      // pMetrics：報告頁右側的四個即時指標 [名稱, 數值]，數值一開始是 "—"。
      pMetrics: [["眼神接觸", "—"], ["表情", "—"], ["語速", "—"], ["心率", "—"]],
      pNote: "眼神接觸以臉是否正對鏡頭估計；語速來自即時逐字稿。",
      // 回饋報告頁（#report）：標題、總分，以及「範例報告」用的假資料（摘要、統計、圖表說明）
      // reportSub 是範例報告的副標題（範例職缺與模式）；真實報告會改用 reportSubI／reportSubP 組出副標題。
      reportHead: "回饋報告", reportSub: "投資銀行部暑期實習・模擬面試", again: "再練一次",
      total: "總分", sampleBadge: "範例報告",
      summary: "內容有具體經驗，結構清楚；主要可以加強的是講出結果與數字，以及第 3 題開始的緊張感。",
      // stats：範例報告的四張統計卡，每張是 [名稱, 數值, 說明]。
      stats: [["臉正對鏡頭", "71%", "低於 60% 會提醒"], ["平均語速", "偏快", "每分鐘 248 字"], ["贅字", "14 次", "「然後」最多"], ["平均心率", "89", "bpm・暖身 78"]],
      // scoreAria：給螢幕報讀軟體念的總分說明（aria 是無障礙屬性）。statOk／statWarn 是統計卡上「達標／留意」的標籤。
      scoreAria: "範例總分 7.4 分（滿分 10 分）", statOk: "達標", statWarn: "留意",
      curveTitle: "緊張程度與心率變化",
      chartHint: "滑過圖表，或點一下圖表後用鍵盤左右鍵，可以看每個時間點的數值。",
      // chart 開頭的是圖表的標題（chartXxx）和副標題（chartXxxSub）。
      chartTension: "綜合緊張程度", chartTensionSub: "0–100・綜合表情與心率，和等候室時比較",
      chartHr: "心率", chartHrSub: "bpm・虛線是暖身時的心率",
      peak: "最高", warmup: "暖身",
      musicOn: "音樂播放中",
      // tensionAlt／hrAlt：兩張範例折線圖的文字說明（給看不到圖的人）。
      tensionAlt: "緊張程度折線圖：第 3 題升到最高 88，開始播放放鬆音樂後，第 4 題降到 48",
      hrAlt: "心率折線圖：第 3 題升到最高 98 bpm，開始播放放鬆音樂後，第 4 題降到 86 bpm",
      // tableShow：把圖表的數字用表格列出來的按鈕文字（同樣是為了無障礙）。
      tableShow: "查看資料表", tblTime: "時間", tblPhase: "階段",
      // curveNote：範例報告圖表下面的文字說明。
      curveNote: "第 3 題（行為題）被追問時緊張程度最高，心率升到 98 bpm；開始在背景播放放鬆音樂後，心率在第 4 題降到 86 bpm，之後維持穩定。",
      // 逐題回饋區塊的標題文字
      perQ: "逐題回饋", good: "做得好的地方", fix: "可以改進", youSaid: "你說的原句", better: "改進版本參考",
      // fillNote：提醒使用者「〔請填入〕」要換成自己的真實經驗。
      fillNote: "〔請填入〕的部分請換成你自己的真實經驗，系統不會替你編造數字。",
      // 範例報告的五題逐題回饋，每一題的格式：
      // [標題, 主題, 分數, 題目, 做得好的地方, 你說的原句, 可以改進, 改進版本參考, 標籤清單]
      qs: [
        // 每一題陣列的第 3 個（從 0 算起），也就是 q[3]，是題目文字；ensureSession() 會拿它來當範例題目。
        // state.sel 預設是 2，所以打開範例報告時會先展開下面的第 3 題。
        ["第 1 題・自我介紹", "自我介紹", "7.8", "請簡單自我介紹。", "開場先講學校科系與想應徵的方向，條理清楚，時間控制得宜。", "我平常也滿喜歡投資的", "「喜歡投資」太籠統，可以換成一段具體經驗，讓面試官記得你。", "我在大二開始〔請填入：具體的投資或研究經驗〕，這讓我對〔請填入：產業或主題〕特別感興趣。", ["結構清楚", "可再具體"]],
        ["第 2 題・應徵動機", "為什麼選投資銀行", "7.2", "為什麼想走投資銀行？為什麼是我們？", "有提到喜歡高強度的團隊工作，也連結到過去的社團經驗。", "因為貴公司很有名", "沒有說明你對這間公司做過什麼研究，理由太容易套用到任何公司。", "我注意到貴公司近年在〔請填入：具體交易或業務〕的表現，這和我在〔請填入：經歷〕培養的能力相符。", ["缺少公司研究"]],
        ["第 3 題・行為題（追問 1 次）", "期限壓力下完成任務", "6.6", "分享一次你在很緊的期限下完成任務的經驗。", "情境交代清楚，也說明了你如何把工作拆成三個部分分工，行動描述具體。", "最後大家都覺得做得還不錯", "結果太模糊。面試官想知道具體成果：有沒有準時交件？品質如何被肯定？被追問後仍沒有補上數字。", "我們最後提前〔請填入：提前幾小時〕完成，報告拿到〔請填入：成績或評價〕。這次之後，我養成在期限前先排出檢查時間的習慣。", ["STAR：缺少結果（R）", "語速偏快", "心率高峰"]],
        ["第 4 題・財金專業", "三表連動", "7.5", "折舊增加 10 元，三張財務報表會怎麼變？", "正確說出淨利下降與現金流量表加回折舊，觀念正確。", "現金應該也會減少吧", "忽略了稅盾效果：折舊增加會讓所得稅減少，現金其實是增加的。", "淨利減少〔稅後金額〕，但折舊是非現金費用要加回，加上稅盾，現金反而增加〔折舊 × 稅率〕。", ["觀念大致正確", "漏掉稅盾"]],
        ["第 5 題・履歷深入", "個案競賽的貢獻", "7.9", "你在個案競賽中的具體貢獻是什麼？", "清楚說出自己負責財務模型，以及團隊最後的名次。", "我主要是幫忙做一些分析", "「幫忙」會讓貢獻聽起來很小，可以直接說明你負責的部分與成果。", "我負責建立〔請填入：模型或分析名稱〕，找出〔請填入：關鍵發現〕，成為我們提案的核心論點。", ["有成果", "用詞可更主動"]]
      ],
      // 等級名稱、語速單位與名稱、各統計卡的說明（面試頁和報告頁共用）
      // levelNames、paceNames 都是依「低 → 高」排列的三個等級，程式用 0、1、2 取出對應的名稱。
      levelNames: ["低", "中", "偏高"], paceUnit: "字/分", paceNames: ["偏慢", "適中", "偏快"], eyeSub: "臉正對鏡頭的時間", paceSub: "這一題的語速",
      // stFillSub 的 {w} 會換成出現最多次的贅字，例如「然後」。
      stEye: "臉正對鏡頭", stEyeSub: "臉正對鏡頭的時間（估計）", stPace: "平均語速", stFill: "贅字", stFillSub: "最多：{w}", stNoSpeech: "沒有作答紀錄",
      // 課堂報告的實際流程文字：逐字稿、教授出題、結束語
      presHint: "請在另一個視窗播放簡報，這裡會即時把你講的話轉成文字；講完後教授會依內容提問。", presTx: "報告逐字稿",
      // qaTitleN 的 {n} 會換成教授實際提問的題數。
      presDone: "我講完了，開始提問", presMaking: "教授正在看你的報告內容出題…", qaTitleN: "教授根據你的報告提出 {n} 個問題", presNoTalk: "還沒有聽到報告內容，請先講一段再結束。",
      // presEnd：教授問完最後一題時說的話；profName：報告模式頭像的名稱。
      presEnd: "問題就到這裡，謝謝你的報告。", profName: "AI 教授",
      // 作答流程：按鈕、狀態提示、語音辨識與麥克風的訊息、面試結束
      ansStart: "開始作答", ansDone: "完成作答", ansThinking: "面試官思考中…", ansSpeaking: "面試官說話中…",
      ansListening: "聆聽中：說完請按「完成作答」", ansEmpty: "沒有聽到回答，請再說一次。", txIdle: "面試官唸完題目後會開始聆聽，你說的話會即時出現在這裡。",
      // sttLoading 的 {p} 會換成語音辨識模型的下載進度（%）。
      sttLoading: "語音辨識模型下載中 {p}%（第一次約 200 MB，之後瀏覽器會記住）。下載完成前可以先打字作答。", sttFail: "語音辨識無法使用，請直接打字作答。", micLevel: "麥克風音量", typePh: "在這裡輸入你的回答",
      micFail: "無法使用麥克風，請檢查瀏覽器權限；也可以直接打字作答。", followLabel: "第 {n} 題・追問",
      // ivEnd：面試官最後說的話；ended／toReport：結束畫面的文字和按鈕。
      ivEnd: "今天的面試就到這裡，謝謝你。", ended: "面試結束，辛苦了！", toReport: "看回饋報告",
      // 真實報告：AI 回饋載入中／失敗／重試，以及沒有作答時的說明
      // aiFail 的 {r} 會換成失敗原因（例如「逾時」或錯誤代碼）。
      aiLoading: "AI 正在依你的回答評分、寫逐題回饋，大約 10 到 30 秒…", aiFail: "AI 回饋暫時無法產生（{r}），可能是 AI 服務太忙。請等幾秒再按「重新產生」。", aiRetry: "重新產生",
      realNoteAi: "心率、表情與音樂是這次練習的實際量測；總分與逐題回饋由 AI 依你的回答產生。", shortNoteAi: "這次練習不到 30 秒，心率與表情的資料不夠畫圖；總分與逐題回饋由 AI 依你的回答產生。", fuOnce: "・追問 1 次", noAnswers: "這次沒有作答紀錄，所以沒有逐題回饋。", noAnsHead: "這次沒有回答任何題目，所以沒有總分。至少回答一題，AI 才會依你的回答評分並給建議。", noChart: "這次練習不到 30 秒，心率與表情的資料不夠畫成圖。",
      // sep 是分隔符號「・」，用來把兩段文字接起來，例如「模擬面試・投資銀行部暑期實習」。
      reportSubI: "模擬面試", reportSubP: "課堂報告", sep: "・",
      // 真實報告的圖表、圖例、統計卡與心率說明文字
      // chartExpr：真實報告中「表情緊繃程度」圖表的標題。
      chartExpr: "表情緊繃程度", chartExprSub: "負面表情比例 %・虛線是暖身時（表情辨識 CNN）",
      chartHrSubReal: "bpm・虛線是等候室的平靜心率", chartEmpty: "這段時間沒有可靠的讀數",
      exprAltReal: "表情緊繃程度折線圖（這次練習的實測資料）", hrAltReal: "心率折線圖（這次練習的實測資料）",
      // legendRelax／legendFocus：圖表下方圖例，代表音樂在「放鬆」或「專注」模式的時段。
      legendRelax: "音樂・放鬆模式", legendFocus: "音樂・專注模式",
      realNote: "心率、表情與音樂紀錄是這次練習的實際量測，存在這個瀏覽器分頁裡；影像不會上傳，送給 AI 的只有統計數字。",
      // realStats：真實報告上方四張統計卡的標題。
      realStats: { avgHr: "平均心率", peakHr: "最高心率", tense: "表情緊繃時間", music: "背景音樂" },
      // {b} 平靜心率、{at} 發生的時間點；stMusicSub 的 {r}／{f} 是放鬆／專注模式各播放多久。
      stBase: "bpm・等候室 {b}", stNoBase: "bpm・沒有量到平靜心率", stAt: "bpm・{at}", stTenseSub: "和暖身時的表情比較（CNN）",
      stMusicSub: "放鬆 {r}・專注 {f}", stNoMusic: "這次沒有播放", stNone: "—",
      // realCurve 的 {peak} 最高心率、{at} 出現的時間、{base} 平靜心率。
      realCurve: "心率最高 {peak} bpm，出現在 {at}；等候室的平靜心率是 {base} bpm。", realCurveNoBase: "心率最高 {peak} bpm，出現在 {at}。",
      // musicCurve 的 {m} 會換成音樂總共播放的時間。
      musicCurve: "背景音樂共播放 {m}，色帶標出放鬆與專注模式的時段。",
      // 「表情與心率交叉比對」區塊：說明、判斷標準、四種狀態 [名稱, 建議]
      mixTitle: "表情與心率交叉比對",
      mixIntro: "心率（rPPG）量的是身體內部的緊張，也是音樂閉環的依據；表情（自訓練 CNN）是面試官或聽眾看得到的樣子。每 30 秒比對一次，兩者不一致的時段最值得注意。",
      mixRule: "判斷標準：心率比平靜時高 10% 以上算「內心緊張」（和音樂閉環的門檻相同）；負面表情比例比暖身時高 8 個百分點以上算「看起來緊張」。",
      // mixKinds：四種「心率 × 表情」的組合，每種是 [狀態名稱, 給使用者的建議]。
      // both = 內外都緊張、inner = 只有心裡緊張、outer = 只有表情緊張、calm = 都穩定。
      mixKinds: {
        both: ["內外都緊張", "心率升高，表情也看得出來。回答前先停一拍、慢慢吸氣，先講結論再補細節。"],
        inner: ["內心緊張，表情穩住了", "身體很緊張，但從表情看不出來，這是很好的控制。專心把內容講清楚就好。"],
        outer: ["其實不緊張，但看起來緊繃", "心率平穩，表情卻偏負面（例如皺眉、嘴角下垂）。對方只看得到表情：練習放鬆眉頭，在段落結尾帶點微笑。"],
        calm: ["穩定", "心率和表情都接近平常的狀態。"]
      },
      // pp 是「百分點（percentage point）」：例如 20% 變成 28%，是增加了 8 個百分點。
      mixShare: "{p}% 的時間", mixMoments: "值得注意的時段", mixHr: "心率 {v}", mixFace: "負面表情 {v}", pp: " 個百分點",
      // mixNone：資料不夠、無法比對時的說明；mixNoMoments：比對了但沒有不一致時段時的說明。
      mixNone: "這次沒有同時量到足夠的心率與表情（需要開著鏡頭、完成等候室，並持續至少 1 分鐘），所以無法比對。",
      mixNoMoments: "沒有表情和心率明顯不一致的時段。",
      // 頁尾的免責說明
      demo: "影像與聲音只在這台裝置分析；題目、追問與回饋由 AI 產生，僅供練習參考。"
    },
    // ----- English：英文版，屬性與上面的 zh 一一對應（分組說明同上）-----
    en: {
      // 頂端列：網站名稱與「首頁」按鈕
      brand: "AI Practice Coach", home: "Home",
      // 首頁（#intro）：標語、大標題、介紹文字、預覽卡片、五張功能卡片
      heroKicker: ["Mock interviews", "Class presentations", "Live feedback"],
      heroTitle: ["Rehearse it here,", "before the real thing."],
      introBody: "AI plays your interviewer or your audience and asks about your resume or your talk, while your browser reads your expression, face direction, heart rate, and pace. You get feedback on every question.",
      introStart: "Start practicing", introSample: "See a sample report",
      introAlt: "Sample report preview: overall score 7.4, per-skill results, and a nervousness curve over the session",
      hcBars: "Performance", hcBarsMeta: "5 skills",
      hcBarItems: [["Answers", 74], ["Facing camera", 71], ["Steady pace", 58], ["Relaxed face", 66], ["Steady heart", 62]], hcSample: "Sample",
      hcScore: "Overall score", hcCurve: "Nervousness", hcCurveMeta: "5 questions",
      introFeat: [
        ["Mock interview", "An AI interviewer asks about your resume and follows up only when an answer has a real gap, at most once per question."],
        ["Class presentation", "Give your full talk without interruption. The AI then asks 2–4 questions about your content."],
        ["Live analysis", "Heart rate and expression are compared with the waiting room, plus face direction and pace, to find where you got nervous."],
        ["Take a breath", "When you seem very nervous, you can play music and binaural beats that adjust to your heart rate while you keep answering."],
        ["Chinese or English", "Questions and follow-ups use your practice language; the feedback report follows the website language. Both Chinese and English work."]
      ],
      // 設定頁（#setup）：標題、步驟 1 選模式、步驟 2 填練習內容
      title: "Set up your practice",
      lede: "Pick a mode, add the job and your resume, and you are ready to start.",
      step1: "1　Choose a mode", interview: "Mock interview", interviewDesc: "An AI interviewer asks questions based on your resume and follows up on vague answers.",
      present: "Class presentation", presentDesc: "Give your full presentation without interruption. The AI asks questions afterward.",
      step2: "2　Practice details", track: "Field", job: "Position", otherJob: "Other (questions based on the job description)",
      // 應徵領域清單：順序與數量必須和上面 zh 的 tracks 完全相同（程式記的是「第幾個」）
      tracks: [
        ["Finance", ["Investment Banking Summer Intern", "Commercial Bank Management Associate", "Asset Management Research Intern", "Fintech Startup BD Intern", "Financial Advisory (Big Four) Intern"]],
        ["Business / Consulting / Marketing", ["Management Consulting Intern", "Marketing Planning Intern", "Management Associate (MA)", "Product Manager Intern"]],
        ["Software / Data", ["Software Engineering Intern", "Data Analyst Intern", "Machine Learning Engineering Intern", "Front-end Engineering Intern"]],
        ["HR / User Research", ["Human Resources Intern", "User Research Intern", "Market Research Analyst", "Social Enterprise Project Assistant"]],
        ["Public Policy / International Organizations", ["Policy Analyst Intern", "Think Tank Research Assistant", "International Organization Intern", "Public Affairs Intern"]],
        ["International Business", ["International Sales Intern", "Global Marketing Intern", "Supply Chain Management Intern", "Overseas Market Development Intern"]]
      ],
      // 設定頁：職缺說明欄位
      jd: "Job description (optional)", jdPh: "Paste the responsibilities, requirements, and nice-to-haves from the job posting.",
      jdHint: "If you paste it, the AI focuses its questions and scoring on what this job values most. Otherwise it uses the field and position name.",
      // 設定頁右側摘要欄：練習模式、分析項目、準備清單
      modeLabel: "Practice mode", modeShortI: "Questions from your resume, with follow-ups", modeShortP: "Give your full talk, then answer questions",
      analysis: "Analysis", ready: "Checklist", readyCam: "Camera and mic: you will be asked when it starts", readyPhones: "Please wear headphones, so the music and the interviewer’s voice are not picked up by your mic", readyYes: "Added", readyNo: "Not yet",
      // 上傳檔案的按鈕、說明與錯誤訊息
      uploadFile: "Upload file", fileTypes: "PDF, Word (.docx), TXT, MD · up to 10 MB · or drag it onto the box; the file’s text goes into the box",
      fileSent: "The file’s text is now in the box above. That text is what the AI reads, and you can edit it.", fileReading: "Reading the file’s text…", errNoText: "No text could be read from this file (it may be a scan or an image). Paste the text instead.", removeFile: "Remove file",
      errType: "Only PDF, Word (.docx), TXT, and Markdown (.md) are supported. Save old .doc files as .docx first; for images, paste the text instead.", errBig: "The file is larger than 10 MB.",
      // 履歷欄位
      resume: "Your resume", resumePh: "Paste your education, internships, clubs, and competitions. The interviewer will pick from these.",
      // 課堂報告模式的設定：課程主題、上傳簡報、報告後提問數、練習語言
      course: "Course and topic", coursePh: "e.g. Intro to Deep Learning / Midterm project", upload: "Upload slides", uploadHint: ".pptx or .pdf; the AI uses the slide text for its questions", slidesReading: "Reading the slide text…", slidesRead: "{name}: text read from {n} pages; the AI will use it for its questions", slidesFail: "No text could be read from these slides (they may be images or a scan). The AI will ask about your talk only.",
      qcount: "Questions after presentation", speakLang: "Practice language",
      // 設定頁步驟 3：分析項目、放鬆音樂選項、隱私說明
      step3: "3　Analysis", relaxOpt: "When I seem very nervous, offer music that adjusts to my heart rate while I keep answering (headphones needed)",
      privacy: "Camera video and audio are analyzed only in your browser and never uploaded. Only text and numbers go to the AI: your resume, the job description, your answer transcript, and heart-rate and expression statistics (for questions, scoring, and the music).",
      // 開始按鈕文字與題號格式；四種感測項目
      startI: "Start mock interview", startP: "Start presentation practice", starting: "Preparing questions…", qLabel: "Question {n}",
      sensors: [["Facial expression", "Self-trained CNN"], ["Face direction", "MediaPipe face detection"], ["Heart rate", "rPPG, camera only"], ["Speech", "Live transcript, pace, fillers"]],
      on: "On",
      // 面試頁（#interview）：結束按鈕、題目進度、面試官名稱與狀態、鏡頭相關文字
      end: "End and see report",
      steps: ["Intro", "Motivation", "Behavioral", "Technical", "Resume"],
      ivName: "AI interviewer", ivListen: "Listening", ivSpeak: "Speaking",
      local: "Video analyzed on this device only", hrTag: "Face: heart rate", recording: "Answering", camOn: "Turn on camera", camOff: "Turn off camera", camFail: "Couldn’t open the camera. Check your browser permissions.",
      // 面試頁預設顯示的範例追問題目，以及逐字稿、停止作答等按鈕
      followTag: "Question 3 · Follow-up", question: "You mentioned a tight deadline. What was the final outcome, and how do you know it worked?",
      liveTx: "Live transcript",
      stop: "Stop answering", repeat: "Repeat question",
      // 偵測到緊張時跳出的提示框，和閉環音樂播放卡片的文字
      alertTitle: "You seem a bit nervous", alertBody: "Your expression and heart rate look more tense than in the waiting room. Want background music that adapts to your heart rate while you keep answering?",
      listen: "Play relaxing music", keepGoing: "No thanks",
      alertBodyHr: "Your heart rate is about {pct}% above your waiting-room level. Want some background music while you keep answering? It adjusts to your heart rate.",
      musicTitle: "Closed-loop music on", musicBody: "Music and binaural beats play in the background while the interview continues. Every 5 s they follow your heart rate: relax when it is high, focus once it settles.",
      musicMode: "Mode", modeRelax: "Relax", modeFocus: "Focus", beat: "binaural beat", musicSrc: "Music",
      musicSrcs: { connecting: "Connecting to live AI music…", ai: "Live AI music (Lyria)", test: "Test tone", stems: "Pre-generated AI music", library: "AI music library", offline: "Synthesized music" },
      musicFail: "The music couldn’t start. Please try again.",
      // 等候室：開始前量平靜心率時的文字
      restTitle: "Waiting room", restBody: "Your interviewer will be right with you. Sit naturally, look at the camera, and keep your head still while we measure your resting heart rate.",
      restLeft: "{n} s left", restMore: "Signal still weak, measuring a bit longer (up to 60 s)", restFace: "No face found. Face the camera.", restSkip: "Skip and start",
      // 暖身對話：面試模式問名字（I），報告模式問組別（P）
      warmTag: "Warm-up", warmAskI: "Hello, I'm your interviewer today. Before we start, what should I call you?", warmReplyI: "Nice to meet you, {name}. Let's begin.",
      warmReplyNoName: "Nice to meet you. Let's begin.", warmAskP: "All right, which group are you?", warmReplyP: "All right, group {n}, please begin.", warmReplyPNo: "All right, please begin.",
      // 準備頁（#prep）：AI 出題、平靜心率、語音辨識模型下載三項進度
      prepTitle: "Preparing your questions", prepSub: "The AI is writing questions from your job and resume. Meanwhile we measure about 30 s of resting heart rate as your calm baseline. The interview starts by itself when both are done.",
      prepQ: "AI questions", prepQWait: "Writing…", prepQDone: "{n} questions ready", prepQSample: "The AI is unavailable right now; using {n} sample questions",
      prepHr: "Resting heart rate (about 30 s)", prepCam: "Turning on the camera…", prepHrDone: "Done · {b} bpm", prepHrNone: "Not measured; heart rate still shows live during the interview",
      prepStt: "Speech recognition model", prepSttWait: "Downloading {p}% (about 200 MB the first time)", prepSttDone: "Ready", prepSttFail: "Unavailable; you can type your answers",
      prepTip: "Sit naturally, keep your face in view and your head still, and breathe slowly.", prepSkip: "Skip the heart-rate check", prepBack: "Back to setup", prepWaitQ: "Heart rate done. The questions are still coming; the interview starts as soon as they are ready.",
      // 心率小卡，以及音樂播放卡片的音量、停止按鈕
      hrRest: "Measuring", hrCalm: "bpm · resting {b}", hrWeak: "Weak signal: move closer, add light", hrNoBase: "bpm · no resting rate",
      musicElapsed: "Playing for", volume: "Volume", stopMusic: "Stop music",
      // 面試頁右側「即時分析」面板與表情模型的狀態文字
      liveTitle: "Live analysis", tension: "Overall nervousness", high: "High", tensionNote: "Combines expression and heart rate, compared with the waiting room",
      metrics: [["Face direction", "—", "Time facing the camera", 0], ["Expression", "—", "Expression CNN", 0], ["Heart rate", "—", "bpm", 0], ["Pace", "—", "Measured once you speak", 0]],
      expr: { loading: "Loading expression model…", fail: "Couldn’t load the expression model", noFace: "No face found. Face the camera.", warm: "Warming up", levels: ["Relaxed", "A bit tense", "Tense"],
        names: { angry: "Angry", disgust: "Disgust", fear: "Fear", happy: "Happy", neutral: "Neutral", sad: "Sad", surprise: "Surprise", contempt: "Contempt" } },
      // 課堂報告頁（#present）：階段名稱、範例投影片、聆聽提示、範例問題、即時指標
      presentSub: "Presentation mode",
      phase1: "Presenting", phase2: "AI questions",
      slideNo: "Slide 4 / 12", slideTitle: "System architecture: which models we trained ourselves", slideBody: "We trained two CNNs for facial expression and speech emotion, and integrated Gemini, Whisper, and MediaPipe.",
      prev: "Previous slide", next: "Next slide", elapsed: "Elapsed", suggest: "8 min suggested",
      listenTitle: "The AI is listening and won’t interrupt", listenBody: "Give your full presentation. The AI notes what you say (and your slides, if you uploaded them), then asks questions at the end.",
      done: "I’m done, start Q&A", qaTitle: "The AI has 3 questions about your presentation", redo: "Present again", answerBtn: "Start answering",
      qa: [["Question 1", "What is the main conclusion of your presentation, and what evidence supports it?"], ["Question 2", "How did you choose your data or cases, and what bias could that introduce?"], ["Question 3", "With one more month, how would you improve this study?"], ["Question 4", "Would this result hold in other settings? What are its limits?"]],
      pMetrics: [["Eye contact", "—"], ["Expression", "—"], ["Pace", "—"], ["Heart rate", "—"]],
      pNote: "Eye contact is estimated from whether your face points at the camera; pace comes from the live transcript.",
      // 回饋報告頁（#report）：標題、總分，以及範例報告的假資料
      reportHead: "Feedback report", reportSub: "Investment Banking Summer Intern · Mock interview", again: "Practice again",
      total: "Overall", sampleBadge: "Sample report",
      summary: "Your answers include concrete experiences and clear structure. Focus on stating results with numbers, and on the nervousness that starts at question 3.",
      stats: [["Facing camera", "71%", "Flagged below 60%"], ["Avg. pace", "Fast", "158 words per min"], ["Fillers", "14", "“like” most often"], ["Avg. heart rate", "89", "bpm · warm-up 78"]],
      scoreAria: "Sample overall score 7.4 out of 10", statOk: "On target", statWarn: "Watch",
      curveTitle: "Nervousness and heart rate",
      chartHint: "Hover over a chart, or click it and use the left/right arrow keys, to see each moment.",
      chartTension: "Overall nervousness", chartTensionSub: "0–100 · expression and heart rate vs. the waiting room",
      chartHr: "Heart rate", chartHrSub: "bpm · dashed line is your warm-up rate",
      peak: "Peak", warmup: "Warm-up",
      musicOn: "Music on",
      tensionAlt: "Line chart of nervousness: peaks at 88 on question 3, falls to 48 by question 4 after the relaxing music starts",
      hrAlt: "Line chart of heart rate: peaks at 98 bpm on question 3, falls to 86 bpm by question 4 after the relaxing music starts",
      tableShow: "Show data table", tblTime: "Time", tblPhase: "Stage",
      curveNote: "Nervousness peaked during the follow-up on question 3 (behavioral), with heart rate at 98 bpm. After relaxing background music started, heart rate fell to 86 bpm by question 4 and stayed steady.",
      // 逐題回饋區塊的標題文字
      perQ: "Question by question", good: "What went well", fix: "What to improve", youSaid: "What you said", better: "Suggested version",
      fillNote: "Replace the [Fill in] parts with your own real experience. The system never invents numbers for you.",
      // 範例報告的五題逐題回饋（格式和 zh 的 qs 相同）
      qs: [
        ["Q1 · Self-introduction", "Self-introduction", "7.8", "Please briefly introduce yourself.", "You opened with your school, major, and target role. Clear and well timed.", "I also kind of like investing", "“Like investing” is too general. Replace it with one concrete experience the interviewer will remember.", "In my second year I started [Fill in: a specific investing or research experience], which got me interested in [Fill in: industry or topic].", ["Clear structure", "Be more specific"]],
        ["Q2 · Motivation", "Why investment banking", "7.2", "Why investment banking, and why us?", "You mentioned enjoying intense teamwork and linked it to your club experience.", "because your company is famous", "No sign of research on this firm. The reason could apply to any company.", "I noticed your firm’s recent work on [Fill in: a specific deal or business], which matches the skills I built in [Fill in: experience].", ["No company research"]],
        ["Q3 · Behavioral (1 follow-up)", "Finishing under a tight deadline", "6.6", "Tell me about a time you finished a task under a very tight deadline.", "You set up the situation clearly and explained how you split the work into three parts. Your actions were specific.", "in the end everyone thought it went pretty well", "The result is vague. The interviewer wants concrete outcomes: did you deliver on time, and how was the quality recognized? You still didn’t add numbers after the follow-up.", "We finished [Fill in: how many hours] early, and the report received [Fill in: grade or feedback]. Since then, I always schedule review time before a deadline.", ["STAR: missing result (R)", "Fast pace", "Heart rate peak"]],
        ["Q4 · Finance", "Linking the three statements", "7.5", "If depreciation rises by 10, how do the three statements change?", "You correctly said net income falls and depreciation is added back in the cash flow statement.", "cash should go down too, right", "You missed the tax shield: higher depreciation lowers taxes, so cash actually increases.", "Net income falls by [after-tax amount], but depreciation is non-cash and added back; with the tax shield, cash rises by [depreciation × tax rate].", ["Mostly correct", "Missed tax shield"]],
        ["Q5 · Resume", "Your role in a case competition", "7.9", "What exactly did you contribute in the case competition?", "You clearly said you built the financial model and shared the team’s final ranking.", "I mainly helped with some analysis", "“Helped” makes your role sound small. State what you owned and what it achieved.", "I built [Fill in: model or analysis], which revealed [Fill in: key finding] and became the core of our pitch.", ["Has results", "Use stronger verbs"]]
      ],
      // 等級名稱與語速單位（英文用 wpm = words per minute，每分鐘幾個英文字；中文則算每分鐘幾個字）
      levelNames: ["Low", "Medium", "High"], paceUnit: "wpm", paceNames: ["Slow", "Good", "Fast"], eyeSub: "Time facing the camera", paceSub: "Pace of this answer",
      stEye: "Facing camera", stEyeSub: "Time facing the camera (estimate)", stPace: "Avg. pace", stFill: "Fillers", stFillSub: "Most: {w}", stNoSpeech: "No answers recorded",
      // 課堂報告的實際流程文字：逐字稿、教授出題、結束語
      presHint: "Play your slides in another window. What you say is transcribed here live; when you finish, the professor asks questions about it.", presTx: "Presentation transcript",
      presDone: "I’m done, start Q&A", presMaking: "The professor is reading your talk and preparing questions…", qaTitleN: "The professor has {n} questions about your presentation", presNoTalk: "I haven’t heard your presentation yet. Please speak for a while first.",
      presEnd: "That’s all my questions. Thank you for your presentation.", profName: "AI professor",
      // 作答流程：按鈕、狀態提示、語音辨識與麥克風的訊息、面試結束
      ansStart: "Start answering", ansDone: "Done answering", ansThinking: "The interviewer is thinking…", ansSpeaking: "The interviewer is speaking…",
      ansListening: "Listening: press “Done answering” when you finish", ansEmpty: "I didn’t catch an answer. Please try again.", txIdle: "After the interviewer reads the question, it starts listening and your words appear here live.",
      sttLoading: "Downloading the speech model {p}% (about 200 MB the first time; the browser keeps it). You can type your answer until it is ready.", sttFail: "Speech recognition isn’t available. Please type your answer.", micLevel: "Microphone level", typePh: "Type your answer here",
      micFail: "Couldn’t use the microphone. Check browser permissions, or type your answer.", followLabel: "Question {n} · Follow-up",
      ivEnd: "That’s all for today’s interview. Thank you.", ended: "Interview finished. Well done!", toReport: "See feedback report",
      // 真實報告：AI 回饋載入中／失敗／重試，以及沒有作答時的說明
      aiLoading: "The AI is scoring your answers and writing feedback, about 10 to 30 seconds…", aiFail: "AI feedback isn’t available right now ({r}); the AI service may be busy. Wait a few seconds, then press “Try again”.", aiRetry: "Try again",
      realNoteAi: "Heart rate, expression, and music are measured from this session; the score and per-question feedback are written by the AI from your answers.", shortNoteAi: "This session was under 30 seconds, so there is not enough heart-rate and expression data for charts; the score and per-question feedback are written by the AI from your answers.", fuOnce: " · 1 follow-up", noAnswers: "No answers were recorded this time, so there is no per-question feedback.", noAnsHead: "You did not answer any question this time, so there is no score. Answer at least one question and the AI will score it and give suggestions.", noChart: "This session was under 30 seconds, so there is not enough heart-rate and expression data to draw charts.",
      reportSubI: "Mock interview", reportSubP: "Class presentation", sep: " · ",
      // 真實報告的圖表、圖例、統計卡與心率說明文字
      chartExpr: "Facial tension", chartExprSub: "Share of negative expressions, % · dashed line is your warm-up (expression CNN)",
      chartHrSubReal: "bpm · dashed line is your waiting-room resting rate", chartEmpty: "No reliable readings in this period",
      exprAltReal: "Line chart of facial tension (measured in this session)", hrAltReal: "Line chart of heart rate (measured in this session)",
      legendRelax: "Music · relax mode", legendFocus: "Music · focus mode",
      realNote: "Heart rate, expression, and music are measured from this session and kept in this browser tab. Video is never uploaded; only summary numbers go to the AI.",
      realStats: { avgHr: "Avg. heart rate", peakHr: "Peak heart rate", tense: "Time looking tense", music: "Background music" },
      stBase: "bpm · resting {b}", stNoBase: "bpm · no resting rate", stAt: "bpm · {at}", stTenseSub: "Expression vs. your warm-up (CNN)",
      stMusicSub: "Relax {r} · Focus {f}", stNoMusic: "Not played this time", stNone: "—",
      realCurve: "Heart rate peaked at {peak} bpm ({at}); your waiting-room resting rate was {base} bpm.", realCurveNoBase: "Heart rate peaked at {peak} bpm ({at}).",
      musicCurve: "Background music played for {m}; the bands mark relax and focus modes.",
      // 「表情與心率交叉比對」區塊
      mixTitle: "Expression vs. heart rate",
      mixIntro: "Heart rate (rPPG) measures tension inside your body and drives the closed-loop music. Expression (our own CNN) is what your interviewer or audience can see. Every 30 s the two are compared; moments where they disagree matter most.",
      mixRule: "Rules: heart rate 10% or more above resting counts as tense inside (the same threshold as the music loop); negative expressions 8 points or more above your warm-up count as looking tense.",
      mixKinds: {
        both: ["Tense, and it shows", "Your heart rate rose and your face showed it. Pause for a beat, breathe slowly, and lead with your conclusion."],
        inner: ["Tense inside, calm face", "Your body was tense but your face didn’t show it. That is good control; just focus on making your point clearly."],
        outer: ["Calm inside, looks tense", "Your heart rate was steady but your expression looked negative (frowning, mouth corners down). Others only see your face: relax your brows and smile at the end of a point."],
        calm: ["Steady", "Heart rate and expression were both close to your normal."]
      },
      mixShare: "{p}% of the time", mixMoments: "Moments to look at", mixHr: "Heart rate {v}", mixFace: "Negative expressions {v}", pp: " pts",
      mixNone: "Not enough heart rate and expression data to compare (keep the camera on, finish the waiting room, and practice for at least 1 minute).",
      mixNoMoments: "No moments where expression and heart rate clearly disagreed.",
      // 頁尾的免責說明
      demo: "Video and audio are analyzed on this device only. Questions, follow-ups, and feedback are written by AI, for practice only."
    }
  };

  // ==================== 2. 狀態（state）====================
  // state 是整個網站共用的「狀態」物件：目前語言、模式、表單內容、鏡頭串流等都存在這裡。
  // 每次換頁或切換語言時，render() 會依照 state 重新畫出畫面，所以使用者填的資料不會不見。
  // 用 const 宣告代表「state 這個名字永遠指向同一個物件」，但物件裡面的值（例如 state.lang）還是可以改。
  const state = {
    // 介面語言："zh" 或 "en"，一開始從瀏覽器的 localStorage 讀取上次的選擇
    // loadLang() 寫在下面幾行才定義。用 function 關鍵字宣告的函式會被「提升（hoisting）」到最前面，
    // 所以可以先呼叫、後定義。
    lang: loadLang(),
    // 練習模式："interview"（模擬面試）或 "present"（課堂報告）
    // 其他程式會用 state.mode === "present" 這類判斷，決定要畫面試還是報告的畫面。
    mode: "interview",
    // （行尾註解裡的「|」代表「或」，表示這個欄位可能是其中一種值。）
    panel: "none",        // 面試頁右側跳出的面板：alert（緊張提示）| music（音樂播放中）| none（沒有）
    phase: "talk",        // 報告模式的階段：talk（報告中）| qa（教授提問）
    // 範例報告中目前選到「第幾題」的逐題回饋（從 0 開始算，2 = 第 3 題）
    // 2 是陣列的索引（index），因為陣列從 0 開始算，所以 2 代表第 3 個。
    sel: 2,
    volume: 60,           // 閉環音樂的音量 0–100（隊友系統預設的總音量是 0.6，也就是 60）
    // session 一開始是 null；按下開始練習、拿到題目後，才會用 newSession() 建立成物件。
    session: null,        // 這次練習的資料，來自 /api/start：{ id, questions: [{ id, stage, text }], idx 目前第幾題, mock 是否為範例題 }；null 代表還沒有，畫面顯示範例題目
    // 設定頁的表單內容。放在 state 裡，重新畫面（切換模式／語言）時才不會把使用者打的字清掉。
    // 這些就是呼叫後端 /api/start 時要送出的資料。
    // form 各欄位的預設值：track 0 = 第一個領域（金融）、job 0 = 該領域第一個職缺、qcount 3 = 報告後問 3 題、relax true = 預設會提供放鬆音樂。
    form: { track: 0, job: 0, jd: "", resume: "", speakLang: "", qcount: 3, relax: true, course: "" },  // track 領域、job 職缺（都是第幾個）；speakLang 為 "" 代表提問語言跟著介面語言；回饋報告一律跟著介面語言；qcount 報告後提問數；relax 是否提供放鬆音樂；course 課程主題
    // files 和 slides 一開始都是 null（沒有上傳）。
    files: { jd: null, resume: null },  // 上傳的檔案資訊 { name 檔名, size 大小, text 文字 }，檔案文字已經放進對應的文字框
    slides: null,                       // 從上傳的簡報讀出的 { name 檔名, pages 頁數, text 文字 }（課堂報告模式用）
    // 鏡頭的影像串流（MediaStream 物件）；null 代表鏡頭沒開
    camStream: null,
    // 開鏡頭失敗時設為 true，畫面會顯示錯誤訊息
    camError: false
  };
  // t：目前語言的文字表，例如 t.brand 就是網站名稱。切換語言時會換成另一套。
  // 用中括號 [ ] 取出物件的屬性：state.lang 是 "zh" 時，I18N[state.lang] 就等於 I18N.zh。
  // 用 let 宣告，因為切換語言時要把 t 換成另一套文字。
  let t = I18N[state.lang];
  // timerId：作答計時器（每秒加 1）的編號；seconds：已經過的秒數
  // setInterval／setTimeout 會回傳一個「編號」，之後用 clearInterval(編號) 才能把那個計時器停掉，所以要存起來。
  let timerId = null, seconds = 0;
  // musicTick：音樂播放計時器的編號（0 代表沒有播放）；musicSec：音樂已播放的秒數
  let musicTick = 0, musicSec = 0;

  // 讀取上次選的介面語言（存在瀏覽器的 localStorage，關掉網頁再開也記得）。
  // 只有存的是 "en" 才用英文，其他情況（或讀取失敗，例如隱私模式）都用中文。
  // 【函式 loadLang】
  // 做什麼：讀出上次使用者選的介面語言。
  // 輸入：沒有參數。
  // 回傳："en" 或 "zh"（字串）。
  // 誰呼叫：建立 state 物件時（state.lang: loadLang()），也就是網頁一打開就執行一次。
  function loadLang() {
    // try { ... } catch (e) { ... }：先試著執行 try 裡面的程式，萬一出錯（例如瀏覽器禁止使用 localStorage），就改跑 catch 裡的程式，網頁不會壞掉。
    // localStorage.getItem("coach-lang")：讀出鍵名為 "coach-lang" 的值；沒存過的話會得到 null。
    // 「=== "en" ? "en" : "zh"」是三元運算子：等於 "en" 就回傳 "en"，否則回傳 "zh"。
    try { return localStorage.getItem("coach-lang") === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }
  // 把使用者選的介面語言存進 localStorage；存失敗就忽略（不影響網站使用）。
  // 【函式 saveLang】
  // 做什麼：把語言選擇存進 localStorage（鍵名 "coach-lang"），下次打開網頁時 loadLang() 就讀得到。
  // 輸入：v，要存的語言代號（"zh" 或 "en"）。
  // 回傳：沒有（只是改變瀏覽器裡存的資料）。
  // 誰呼叫：使用者按下頂端列的語言切換按鈕時（第 23 段的 click 事件處理）。
  function saveLang(v) { try { localStorage.setItem("coach-lang", v); } catch (e) { /* 忽略錯誤 */ } }
  // $：用 id 找到網頁上的元素的簡寫，例如 $("timer") 等於 document.getElementById("timer")
  // 這是「箭頭函式」：(id) => 結果，等於 function (id) { return 結果; }。
  // document 代表整個網頁；getElementById 會找出 id 屬性等於該名字的元素，找不到就回傳 null。
  const $ = (id) => document.getElementById(id);
  // esc：把文字中的 & < > " 換成 HTML 安全的寫法，避免使用者輸入的文字被當成 HTML 執行（防止 XSS 攻擊）
  // 【esc】輸入：任何值 s；回傳：可以安全放進 HTML 的字串。幾乎每個 view 函式在把文字放進 HTML 前都會先呼叫它。
  // String(s)：先把數字等其他型別轉成字串，才能用 .replace()。
  // 正規表示式 /[&<>"]/g 逐字解釋：
  //   兩條斜線 / ... / 之間是「搜尋的規則」；
  //   中括號 [ ] 表示「裡面任何一個字元都算」，所以 [&<>"] 會找到 & 或 < 或 > 或 " 其中之一；
  //   最後的 g（global）表示「全部都換」，不是只換第一個。
  // .replace 的第二個參數是一個函式：每找到一個字元 c，就到後面那個物件裡查出對應的安全寫法，例如 "<" 變成 "&lt;"。
  // 為什麼需要：如果使用者在履歷裡打了 <script>，不先轉換的話瀏覽器會把它當成程式執行，這就是 XSS 攻擊。
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // route：取得目前頁面名稱，也就是網址 # 後面、? 前面的那段；沒有的話就是首頁 "intro"
  // 【route】輸入：沒有；回傳：目前頁面名稱（字串）。很多地方都用它判斷「現在在哪一頁」。
  // location.hash 是網址中 # 開始的那段。例如網址是 .../#report?sample：
  //   1. .replace("#", "") 拿掉 # → "report?sample"
  //   2. .split("?") 用 ? 切開成陣列 → ["report", "sample"]
  //   3. [0] 取第一個 → "report"
  // 如果網址沒有 #，結果是空字串 ""；「|| "intro"」會在空字串時改用 "intro"（首頁）。
  const route = () => (location.hash.replace("#", "").split("?")[0] || "intro");
  // fmt：把秒數轉成「分:秒」格式，例如 75 → "1:15"
  // 【fmt】輸入：秒數 s（整數）；回傳：「分:秒」字串。計時器、圖表時間軸等很多地方都用它。
  // Math.floor(s / 60)：除以 60 後無條件捨去，得到分鐘數（75 / 60 = 1.25 → 1）。
  // s % 60：% 是「取餘數」，75 除以 60 餘 15，就是秒數。
  // padStart(2, "0")：字串不足 2 個字時，在前面補 "0"，所以 5 秒會顯示成 "05"，不會變成 "1:5"。
  const fmt = (s) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

  // ==================== 3. 共用元件 ====================
  // 鏡頭還沒開時顯示的「假人臉」線條圖（SVG 向量圖）。
  // small 為 true 時畫小一點的版本，而且不畫額頭那個代表心率偵測區域的長方形。
  // 【faceSvg】
  // 做什麼：產生假人臉線條圖的 SVG 文字（一段字串，還不是真的畫面）。
  // 輸入：small（true / false）——是否要小尺寸。
  // 回傳：SVG 的 HTML 字串。
  // 誰呼叫：camBlock()，在鏡頭沒開時顯示。
  // 說明：下面用 `...` 樣板字串組出 SVG，${small ? 110 : 220} 是三元運算子：小尺寸寬 110，否則寬 220。
  // viewBox="0 0 220 260" 固定了內部座標系統，所以不論實際寬高是多少，圖形都會等比例縮放。
  // ellipse（橢圓）是臉的輪廓、兩組 circle（圓形）是眼睛、path 那條弧線是嘴巴；
  // 最後一行在不是小尺寸時，多畫一個長方形 rect 標出額頭（心率偵測的區域）。
  const faceSvg = (small) => `
    <svg width="${small ? 110 : 220}" height="${small ? 130 : 260}" viewBox="0 0 220 260" fill="none" aria-hidden="true">
      <ellipse cx="110" cy="118" rx="70" ry="90" stroke="#6E6A9E" stroke-width="${small ? 3 : 2}" stroke-dasharray="4 6"/>
      <circle cx="84" cy="104" r="6" stroke="#C4B5FD" stroke-width="2"/><circle cx="136" cy="104" r="6" stroke="#C4B5FD" stroke-width="2"/>
      <circle cx="84" cy="104" r="2" fill="#C4B5FD"/><circle cx="136" cy="104" r="2" fill="#C4B5FD"/>
      <path d="M92 160c10 8 26 8 36 0" stroke="#6E6A9E" stroke-width="2" stroke-linecap="round"/>
      ${small ? "" : '<rect x="70" y="58" width="80" height="22" rx="4" stroke="#E0A458" stroke-width="2"/>'}
    </svg>`;

  // 產生「鏡頭畫面」區塊的 HTML 文字。
  // small：是否為小尺寸版本；noRec：為 true 時不顯示左上角「作答中 + 計時」。
  // 鏡頭有開（state.camStream 有值）就放 <video> 顯示影像，和 <canvas> 用來畫臉部框線；
  // 沒開就顯示上面的假人臉圖。底部有開／關鏡頭按鈕；開鏡頭失敗時多顯示一行錯誤訊息。
  // 輸入：small（true / false）、noRec（true / false）。
  // 回傳：一段 HTML 字串（還沒放進網頁；由呼叫者放進去）。
  // 誰呼叫：準備頁 viewPrep()、面試頁 viewInterview()、報告頁 viewPresent()。
  function camBlock(small, noRec) {
    // live：鏡頭是否正在開啟（!! 是把值轉成 true / false）
    const live = !!state.camStream;
    // 下面 return 的樣板字串就是整個鏡頭區塊，逐行說明：
    //   第 1 個 ${live ? ... : ""}：鏡頭開著才放 <video>。autoplay 自動播放、playsinline 在手機上不要全螢幕、muted 靜音。
    //   第 2 個：鏡頭開著放 <canvas>（畫臉部框線用的畫布），沒開就放假人臉 faceSvg(small)。
    //   .tags：左上角的小標籤；小尺寸時不顯示「心率偵測」標籤。
    //   .rec：「作答中 + 計時」，small 或 noRec 為 true 時不顯示；id="timer" 讓計時器之後可以只更新這幾個字。
    //   .cam-btn：開／關鏡頭按鈕，data-action="cam" 讓第 23 段的點擊事件知道要執行「切換鏡頭」。
    //   最後：state.camError 為 true 時，多一行錯誤訊息；role="alert" 讓螢幕報讀軟體馬上念出來。
    return `
      <div class="cam ${small ? "small" : ""}">
        ${live ? '<video id="camVideo" autoplay playsinline muted></video>' : ""}
        ${live ? '<canvas id="camOverlay" class="cam-overlay" aria-hidden="true"></canvas>' : `<div class="overlay">${faceSvg(small)}</div>`}
        <div class="tags"><span class="tag">${esc(t.local)}</span>${small ? "" : `<span class="tag hr">${esc(t.hrTag)}</span>`}</div>
        ${small || noRec ? "" : `<div class="rec"><span class="rec-dot"></span>${esc(t.recording)}　<span id="timer">${fmt(seconds)}</span></div>`}
        <div class="cam-btn"><button type="button" class="btn small" data-action="cam">${esc(live ? t.camOff : t.camOn)}</button></div>
      </div>
      ${state.camError ? `<p class="note" role="alert">${esc(t.camFail)}</p>` : ""}`;
  }

  // ==================== 4. AI 面試官頭像：預先產生的表情圖片疊在一起 ====================
  // interviewers/<id>/ 資料夾裡放著 neutral（中性）/ talk（說話）/ blink（眨眼）/ smile（微笑）/
  // read（低頭看履歷）/ glance（看筆電）幾張圖。這些圖是事先用 Agnes img2img（以圖生圖）做一次、
  // 再人工檢查過的；練習進行時不會即時產生任何圖片。interviewers/index.json 列出每位面試官有哪些圖。
  // neutral 一直放在最底層；上面一次只顯示另一種表情：
  //   說話中 → 嘴巴在 talk 和 neutral 之間切換；閒置時 → 每 3.5–7 秒眨一次眼；偶爾低頭看履歷
  //   （使用者回答時）或看筆電；回答得好之後會微笑。
  // 每個應徵領域各有一位面試官；課堂報告模式則由「教授」提問。每一位都有固定的聲音（音高與語速）。
  // 圖片資料夾的位置
  // 圖片網址會組成 interviewers/面試官代號/表情.png，例如 interviewers/finance/talk.png。
  const IV_DIR = "interviewers/";
  // 面試官代號，順序和 I18N 的 tracks（應徵領域）一一對應：金融、企管、軟體、人資、公共政策、國際商務
  // 陣列的第幾個對應 state.form.track（第幾個領域）：track 是 0 就用 "finance"。
  const IV_IDS = ["finance", "business", "software", "hr", "policy", "intl"];
  // 每位面試官的聲音設定 [音高 pitch, 語速 rate]，在下面的 speak() 文字轉語音時使用
  // pitch 音高 1.0 是正常，小於 1 聲音比較低沉；rate 語速 1.0 是正常，大於 1 比較快。
  // 每位面試官的數字稍微不同，聽起來才像不同的人。
  const IV_VOICE = { finance: [0.88, 1.0], business: [0.92, 1.06], software: [0.9, 1.0], hr: [0.95, 0.94], policy: [0.87, 0.94], intl: [0.93, 1.06], professor: [0.9, 0.96] };
  // 頭像動畫的狀態：list 圖片清單、face 目前顯示的表情、flap 嘴巴動畫的計時器、
  // nextBlink 下次眨眼時間、nextLook 下次看別處的時間、lookUntil 看別處到何時、smileUntil 微笑到何時（單位都是毫秒）
  // 這些時間都是用 performance.now()（網頁打開後經過的毫秒數）來比較的。
  // flap 存的是 setTimeout 回傳的編號，停止說話時要用 clearTimeout 把它取消。
  const IVS = { list: null, face: "neutral", flap: 0, nextBlink: 0, nextLook: 0, lookUntil: 0, smileUntil: 0 };
  // 面試官是否正在說話
  // let 宣告，因為會在 setTalking() 裡被改成 true / false。
  let ivTalking = false;
  // 網頁一載入就去讀 index.json（有哪些圖片）；讀不到就當作空的。讀到後如果正在面試／報告頁，就重畫一次讓圖片出現。
  // fetch(網址) 向伺服器要檔案，會回傳 Promise；.then(函式) 表示「拿到結果後執行這個函式」。
  //   第一個 .then：r.ok 代表伺服器回應成功（狀態碼 200–299），就用 r.json() 把內容解析成物件；否則給空物件 {}。
  //   .catch(() => ({}))：網路出錯時也給空物件。注意 {} 外面多了一層 ( )，否則 JavaScript 會把 { } 當成函式本體而不是物件。
  //   第二個 .then：把結果存進 IVS.list（j || {} 確保不是 null），如果在面試／報告頁就呼叫 render() 重畫。
  // index.json 的格式像 { "finance": ["neutral.png", "talk.png", ...], ... }。
  fetch(IV_DIR + "index.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
    .then((j) => { IVS.list = j || {}; if (route() === "interview" || route() === "present") render(); });
  // 目前該用哪一位面試官：報告頁用教授，面試頁依選的領域決定（找不到就用金融）
  // 【ivId】輸入：沒有；回傳：面試官代號字串，例如 "finance" 或 "professor"。
  // 三元運算子：在報告頁 → "professor"；否則 → IV_IDS[第幾個領域]。
  // 如果索引超出陣列範圍會得到 undefined，「|| "finance"」就改用金融面試官，不會出錯。
  const ivId = () => (route() === "present" ? "professor" : IV_IDS[state.form.track] || "finance");
  // 檢查目前的面試官有沒有某種表情的圖片，例如 ivHas("smile")
  // 【ivHas】輸入：e，表情名稱（例如 "smile"）；回傳：true / false。
  // 用 && 一層一層檢查：清單已載入、而且有這位面試官、而且他的圖片陣列 includes（包含）"smile.png"。
  // 任何一層是空的就直接得到 false，不會因為讀取 null 的屬性而報錯。最前面的 !! 把結果轉成真正的 true / false。
  const ivHas = (e) => !!(IVS.list && IVS.list[ivId()] && IVS.list[ivId()].includes(e + ".png"));
  // 產生 AI 面試官頭像區塊的 HTML：把所有表情圖疊在一起（neutral 加上 base 樣式當底圖），
  // 再加上名稱標籤與「說話中／聆聽中」狀態。如果沒有 neutral.png，就只顯示「AI」字樣的預留框。
  // 輸入：沒有參數（從 state 和 IVS 讀資料）。
  // 回傳：頭像區塊的 HTML 字串。
  // 誰呼叫：面試頁 viewInterview() 和報告頁 viewPresent()。
  function interviewerBlock() {
    // id：目前面試官代號；files：他有的圖片檔名陣列（還沒載入時用空陣列 []，避免後面出錯）。
    const id = ivId(), files = (IVS.list && IVS.list[id]) || [];
    // 有 neutral.png（底圖）才產生圖片，否則 imgs 是空字串，只顯示「AI」預留框。
    // files.map(...)：把每個檔名換成一個 <img> 標籤的字串；最後 .join("") 把這些字串接成一整段（中間不加任何東西）。
    //   neutral.png 那張額外加上 "base" 樣式，CSS 會讓它當作永遠顯示的底圖。
    //   data-e="talk" 這類屬性記住這張圖是哪種表情（f.replace(".png", "") 把副檔名拿掉），ivShow() 會用它來找圖。
    //   alt="" 表示這是裝飾用的圖，螢幕報讀軟體不用念。
    const imgs = files.includes("neutral.png")
      ? files.map((f) => `<img class="iv-media iv-face${f === "neutral.png" ? " base" : ""}" data-e="${f.replace(".png", "")}" src="${IV_DIR}${id}/${f}" alt="">`).join("") : "";
    // 回傳的 HTML：ivTalking 為 true 時外框多一個 "talking" 樣式；名稱標籤在報告頁顯示「AI 教授」，否則「AI 面試官」；
    // id="ivState" 的那段文字之後由 setTalking() 直接修改，不用重畫整個區塊。
    return `
      <div class="cam iv ${ivTalking ? "talking" : ""}" id="iv">
        <div class="iv-ph" aria-hidden="true">AI</div>
        ${imgs}
        <div class="tags"><span class="tag">${esc(route() === "present" ? t.profName : t.ivName)}</span></div>
        <div class="rec"><span class="iv-dot"></span><span id="ivState">${esc(ivTalking ? t.ivSpeak : t.ivListen)}</span></div>
      </div>`;
  }
  // 顯示某一種表情：把那張圖加上 "on" 樣式（CSS 會讓它顯示在最上層），其他圖拿掉 "on"。
  // 如果是 neutral，就全部拿掉，只剩底層的中性圖。
  // 輸入：e，表情名稱字串（"neutral"、"talk"、"blink"、"smile"、"read"、"glance"）。
  // 回傳：沒有；會改變網頁上圖片的 CSS 樣式，並把 IVS.face 記成目前的表情。
  // 誰呼叫：setTalking()、下面每 0.25 秒的動畫檢查、render() 重畫面試／報告頁之後（恢復原本的表情）。
  function ivShow(e) {
    IVS.face = e;
    // document.querySelectorAll("#iv .iv-face")：找出 id 為 iv 的區塊裡，所有 class 有 iv-face 的圖片（得到一個清單）。
    // .forEach(函式)：對清單裡的每一張圖都執行一次函式。
    // classList.toggle("on", 條件)：條件為 true 就加上 "on" 樣式，false 就拿掉。
    // 條件是「這張圖的 data-e 等於要顯示的表情，而且不是 neutral」。
    document.querySelectorAll("#iv .iv-face").forEach((img) => img.classList.toggle("on", img.dataset.e === e && e !== "neutral"));
  }
  // 「平常」該顯示的表情：還在微笑時間內（而且有微笑圖）就是 smile，否則是 neutral
  // 【ivBase】輸入：沒有；回傳："smile" 或 "neutral"。
  // performance.now() 是網頁打開後經過的毫秒數；IVS.smileUntil 是「微笑到什麼時候」，
  // 回答得好時其他程式會把它設成「現在 + 2500 毫秒」，所以面試官會微笑約 2.5 秒。
  const ivBase = () => (performance.now() < IVS.smileUntil && ivHas("smile") ? "smile" : "neutral");
  // 設定面試官是否正在說話（on = true / false）。
  // 開始說話：更新狀態文字，並開始「嘴巴一開一合」的動畫；停止說話：回到平常表情。
  // 輸入：on（true = 開始說話、false = 說完了）。
  // 回傳：沒有；會改變頭像的樣式與文字，並啟動或停止嘴巴動畫。
  // 誰呼叫：第 22 段的 speak()（文字轉語音）在開始唸題目和唸完時呼叫。
  function setTalking(on) {
    // 記下目前是否在說話，其他函式（例如眨眼動畫）會先檢查它。
    ivTalking = on;
    // 先停掉上一輪的嘴巴動畫計時器
    clearTimeout(IVS.flap);
    // box 可能是 null（不在面試／報告頁時找不到頭像），所以下面先用 if (box) 檢查再操作。
    const box = $("iv");
    // 同時更新外框的 "talking" 樣式，以及「說話中／聆聽中」文字（三元運算子依 on 選擇文字）。
    if (box) { box.classList.toggle("talking", on); $("ivState").textContent = on ? t.ivSpeak : t.ivListen; }
    // 停止說話：換回平常的表情，然後 return 提早結束函式，後面的嘴巴動畫不會啟動。
    if (!on) { ivShow(ivBase()); return; }
    // 說話時不要低頭看東西
    // lookUntil 設成 0 代表「沒有在看別處」。
    IVS.lookUntil = 0;
    // flap 是一個定義在函式裡的小函式。它每次執行完，會用 setTimeout 安排「過一下再執行自己一次」，
    // 就這樣一直重複，直到 ivTalking 變成 false 為止。
    const flap = () => {   // 嘴巴開／合，用類似說話、稍微不規則的節奏（每 110–230 毫秒切換一次，偶爾停一下）
      // 已經不在說話了，就停止，不再安排下一次。
      if (!ivTalking) return;
      // 如果現在是張嘴（talk），就換回閉嘴；如果是閉嘴，通常換成張嘴，
      // 但有 15% 的機率（Math.random() < 0.15）維持閉嘴，模仿說話時的短暫停頓。
      // Math.random() 會產生 0 到 1 之間的隨機小數。
      if (ivHas("talk")) ivShow(IVS.face === "talk" || Math.random() < 0.15 ? ivBase() : "talk");
      // 下一次切換的時間：110 + (0～120) 毫秒，也就是 110～230 毫秒之間隨機，看起來比較自然。
      // 存下編號，停止說話時才能用 clearTimeout 取消。
      IVS.flap = setTimeout(flap, 110 + Math.random() * 120);
    };
    // 立刻執行第一次，開始嘴巴動畫。
    flap();
  }
  // setInterval(函式, 250)：每 250 毫秒（0.25 秒）執行一次這個函式，網頁打開後就一直在跑。
  // 它負責面試官「沒在說話」時的小動作。不在面試頁（找不到 #iv）或正在說話時，第一行就直接 return 什麼都不做。
  setInterval(() => {   // 沒在說話時，每 0.25 秒檢查一次：要不要眨眼、要不要看別處
    // $("iv") 找不到（不在面試頁）或正在說話，就 return 不做任何事。
    if (!$("iv") || ivTalking) return;
    // now：現在的時間（毫秒），用來和 IVS 裡記的各種「下次什麼時候」比較。
    const now = performance.now();
    // 正在看別處：時間到了就回到平常表情
    // IVS.lookUntil 不是 0 代表正在看別處；時間到了（now >= lookUntil）就回到平常表情。最後的 return 表示這一輪不做別的事。
    if (IVS.lookUntil) { if (now >= IVS.lookUntil) { IVS.lookUntil = 0; ivShow(ivBase()); } return; }
    // 眨眼：下次眨眼排在 3.5–7 秒後；眨眼圖只顯示 0.18 秒
    if (now >= IVS.nextBlink) {
      // 3500 + Math.random() * 3500：3500～7000 毫秒，也就是 3.5～7 秒之間隨機。
      IVS.nextBlink = now + 3500 + Math.random() * 3500;
      // 過 180 毫秒後，如果還在眨眼而且沒在說話，就回到平常的表情。
      if (ivHas("blink")) { ivShow("blink"); setTimeout(() => { if (!ivTalking && IVS.face === "blink") ivShow(ivBase()); }, 180); }
      return;
    }
    // 看別處：每 9–18 秒一次；使用者作答中就低頭看履歷（read），否則看筆電（glance），持續 1.4–2.6 秒
    if (now >= IVS.nextLook) {
      // 9000 + 隨機 0～9000 毫秒 = 9～18 秒後再看一次。
      IVS.nextLook = now + 9000 + Math.random() * 9000;
      // ANS 是第 18 段「作答流程」的狀態物件；ANS.mode === "listening" 代表使用者正在作答。
      const e = ANS.mode === "listening" ? "read" : "glance";
      // 1400 + 隨機 0～1200 毫秒 = 看別處 1.4～2.6 秒。
      if (ivHas(e)) { ivShow(e); IVS.lookUntil = now + 1400 + Math.random() * 1200; }
      return;
    }
    // 其他情況（例如微笑時間結束）：回到平常表情
    // 目前不是眨眼、也不是應該有的平常表情，就換回平常表情。
    if (IVS.face !== "blink" && IVS.face !== ivBase()) ivShow(ivBase());
  }, 250);
  // 面試官圖片載入失敗時，幫那張圖加上 "missing" 樣式（CSS 會依這個樣式處理壞掉的圖）。
  // 圖片的 error 事件不會「冒泡」（往上層傳），所以要在「捕獲階段」監聽（最後一個參數 true）。
  // 參數 e 是事件物件，e.target 是發生錯誤的那個元素（這裡就是載入失敗的 <img>）。
  // 先檢查 e.target.classList 存在（有些目標不是一般元素），再看它是不是面試官的圖片（iv-media）。
  // document.addEventListener(事件名稱, 函式, true)：在整個網頁上監聽 error 事件。
  document.addEventListener("error", (e) => {
    // classList.add("missing")：幫元素加上 missing 樣式（已經有了就不會重複加）。
    if (e.target.classList && e.target.classList.contains("iv-media")) e.target.classList.add("missing");
  }, true);

  // ==================== 5. 後端題目與準備頁 ====================
  // 畫面上的題目，在有後端時（worker/ 裡的 Cloudflare Worker）來自 /api/start。
  // 沒有後端時（例如在自己電腦上預覽，或 Cloudflare 還沒設定好）就改用範例題目，
  // 這樣網頁無論如何都能用。
  //
  // 取得「現在要問的題目」，回傳 { tag 題號標籤, text 題目文字, stage 第幾題 }。
  // 依序判斷：暖身階段 → 問名字；還沒有題目 → 顯示範例追問；正在追問 → 追問文字；否則 → 目前這一題。
  // 【函式 currentQuestion】
  // 輸入：沒有參數（從 state.session 讀資料）。
  // 回傳：物件 { tag, text, stage }。
  // 誰呼叫：面試頁 viewInterview()、「再唸一次題目」按鈕、作答流程（第 18 段）要唸題目或送出答案時。
  function currentQuestion() {
    // ses：state.session 的簡寫，少打幾個字。
    const ses = state.session;
    // ses && ses.warm === "ask"：先確認 ses 不是 null，才去讀 ses.warm，否則會報錯。
    if (ses && ses.warm === "ask") return { tag: t.warmTag, text: t.warmAskI, stage: 0 };   // 暖身：「請問怎麼稱呼你？」
    // 目前題目（idx 超過題數時，停在最後一題，避免拿到 undefined）
    // Math.min(a, b) 取比較小的那個。idx 可能已經超過最後一題（例如全部答完），這樣就停在最後一題。
    const q = ses && ses.questions[Math.min(ses.idx, ses.questions.length - 1)];
    // !q 代表「沒有題目」（沒有 session），就顯示 I18N 裡寫好的範例追問。
    if (!q) return { tag: t.followTag, text: t.question, stage: 3 };
    // 題號：後端有給 stage 就用，沒有就用 idx + 1
    const stage = q.stage || ses.idx + 1;
    // 正在追問：題號標籤用「第 n 題・追問」格式，.replace("{n}", stage) 把佔位符換成題號。
    if (ses.follow) return { tag: t.followLabel.replace("{n}", stage), text: ses.follow, stage };
    // 一般情況：顯示「第 n 題」和題目本身的文字。
    return { tag: t.qLabel.replace("{n}", stage), text: q.text, stage };
  }
  // 練習時使用的語言（題目、語音辨識都用它）：設定頁有選就用選的，沒選就跟著介面語言
  // 【practiceLang】回傳 "zh" 或 "en"。speakLang 是空字串 "" 時算「沒有值」，|| 就改用介面語言 state.lang。
  const practiceLang = () => state.form.speakLang || state.lang;
  // 建立一次練習（session）的資料。每個欄位的意思：
  // idx = 目前第幾題主問題（從 0 開始）、follow = 正在回答的追問文字（null = 沒有追問）、used = 已用掉的追問次數、
  // answers = [{ question_id, question, transcript }] 每題的作答紀錄，報告時送給 AI；
  // done = 是否已結束、report = AI 產生的報告、warm = 暖身狀態（"ask" = 還沒問名字）、name = 使用者的稱呼。
  // 輸入：data，後端 /api/start 回傳的物件，例如 { session_id, questions: [...], mock }。
  // 回傳：一個新的 session 物件（還沒存進 state，由呼叫者存）。
  // 誰呼叫：fetchQuestions()、ensureSession()，以及報告模式教授出題時。
  function newSession(data) {
    // data.session_id || ""：後端沒給編號時用空字串；!!data.mock 把 undefined 之類的值轉成 true / false。
    return { id: data.session_id || "", questions: data.questions, idx: 0, mock: !!data.mock,
      // follow: null（沒有追問）、used: 0（還沒用掉追問次數）、answers: []（還沒有作答）、warm: "ask"（要先暖身問名字）。
      follow: null, used: 0, answers: [], done: false, report: null, warm: "ask", name: "" };
  }
  // 如果還沒有 session（沒有後端，或直接打開 #interview 網址），就用範例報告裡的題目建立一個，
  // 這樣作答流程照樣能跑。範例題目取自 I18N 的 qs，q[3] 是題目文字。
  // 輸入：沒有；回傳：沒有，但可能會設定 state.session。
  // 誰呼叫：fetchQuestions() 拿不到題目時，以及換頁到 #interview 時（onRouteChange）。
  function ensureSession() {
    // 已經有 session 就什麼都不做，直接 return 結束。
    if (state.session) return;
    // I18N[practiceLang()].qs：用練習語言的範例題陣列。
    // .map((q, i) => ...)：把每一題（q，陣列）換成 { id, stage, text } 物件；i 是第幾題（從 0 開始）。
    // `q${i + 1}` 是樣板字串，i = 0 時得到 "q1"；stage 是題號 1、2、3…；text 取 q[3]（題目文字）。
    state.session = newSession({ mock: true, questions: I18N[practiceLang()].qs.map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[3] })) });
  }

  // 按下「開始模擬面試」會先打開準備頁（#prep）：AI 出題的同時，鏡頭量約 30 秒的平靜心率，
  // 語音辨識模型也在下載。題目和心率都完成後才開始面試，面試開始時不會再量一次平靜心率。
  // PREP 記錄準備頁的進度：q 出題狀態（"idle" 還沒開始 / "loading" 出題中 / "done" 完成）、n 題數、
  // sample 是否改用範例題、restDone 平靜心率是否量完、handoff 是否已經交棒給面試頁。
  // 用 const 宣告的物件，內容（例如 PREP.q）還是可以改；其他函式會讀寫這些欄位來協調進度。
  const PREP = { q: "idle", n: 0, sample: false, restDone: false, handoff: false };
  // 開始一次新的練習：清掉舊的題目，切到準備頁（如果已經在準備頁，就直接重跑換頁處理）。
  // 輸入：沒有；回傳：沒有。
  // 誰呼叫：設定頁按下「開始模擬面試」按鈕時（第 23 段的點擊事件）。
  function startInterview() {
    // 把舊的 session 清掉，等一下 fetchQuestions() 會建立新的。
    state.session = null;
    // "idle"：把出題狀態設回「還沒開始」，fetchQuestions() 才會真的再去要一次題目。
    PREP.q = "idle";
    // 改變 location.hash（網址 # 後面那段）會觸發瀏覽器的 hashchange 事件，程式就會自動換到準備頁。
    // 但如果本來就在 #prep，網址沒變就不會觸發事件，所以要自己呼叫 onRouteChange()（第 12 段的換頁處理）。
    if (route() === "prep") onRouteChange(); else location.hash = "#prep";
  }
  // 向後端 /api/start 要題目（async 非同步函式：等待網路回應時不會卡住畫面）。
  // 送出的是設定頁的表單內容；最多等 60 秒。拿不到題目就改用範例題目。
  // 輸入：沒有；回傳：Promise（async 函式一定回傳 Promise），呼叫的人不用等它。
  // 做完後會改變：state.session（題目）、PREP 的 q / n / sample，並更新準備頁畫面。
  // 誰呼叫：換頁到 #prep 時（onRouteChange）。
  async function fetchQuestions() {
    // 已經在出題或出好了，就不要重複呼叫
    // !== "idle" 代表已經是 "loading" 或 "done"，再呼叫一次就直接 return，避免同時送出兩個請求。
    if (PREP.q !== "idle") return;
    // 先標成「出題中」，畫面上就會顯示轉圈動畫。
    PREP.q = "loading";
    // 清掉舊的題目，避免看到上一次練習的內容。
    state.session = null;
    // data 先設成 null（代表還沒拿到）；用 let 是因為下面拿到回應後要重新指定。
    let data = null;
    try {
      // 用 POST 送出表單資料；AbortSignal.timeout(60000) 表示 60 秒後自動放棄
      // await：等伺服器回應後才繼續往下。body 是要送出的資料（buildStartForm() 組出的表單）。
      // 60000 毫秒 = 60 秒；AI 出題可能要花一點時間，所以等久一點。
      // "api/start" 前面沒有 /，代表相對於目前網址的路徑。
      const res = await fetch("api/start", { method: "POST", body: buildStartForm(), signal: AbortSignal.timeout(60000) });
      // res.ok：HTTP 狀態碼在 200–299 之間（成功）。res.json() 也是非同步的，所以也要 await。
      if (res.ok) data = await res.json();
    // catch 會接住兩種錯誤：網路連不上（例如在自己電腦預覽時沒有後端），以及超過 60 秒被 AbortSignal 中止。
    } catch (e) { /* 這個網站主機上沒有後端：下面會改用範例題目 */ }
    // 有拿到題目才建立 session；否則 ensureSession() 會用範例題目補上
    // Array.isArray(...)：確認 questions 真的是陣列；.length 不是 0 才代表真的有題目。
    if (data && Array.isArray(data.questions) && data.questions.length) state.session = newSession(data);
    // 如果上一行已經建立了 session，ensureSession() 什麼都不會做；沒有的話才補上範例題目。
    ensureSession();
    // 是否為範例題：沒有資料、後端說是 mock，或 AI 出錯時
    // !data：根本沒拿到資料；!!data.mock：後端自己說是範例題；!!data.ai_error：後端呼叫 AI 時出錯。三個任一成立就是範例題。
    PREP.sample = !data || !!data.mock || !!data.ai_error;
    // 記下總共有幾題，準備頁會顯示「已出好 n 題」。
    PREP.n = state.session.questions.length;
    // 標成完成；prepMaybeGo() 會用這個狀態判斷可不可以開始面試。
    PREP.q = "done";
    // 更新準備頁畫面，並檢查是否可以開始面試了
    paintPrep();
    prepMaybeGo();
  }
  // 在準備頁先要求麥克風權限，這樣瀏覽器跳出的「允許使用麥克風？」視窗就不會打斷第一題的作答。
  // 拿到的音訊串流馬上關掉；之後作答時會自己再開一個。
  // 輸入：沒有；回傳：沒有。
  // 誰呼叫：換頁到 #prep 時（onRouteChange）。
  function askMic() {
    // 瀏覽器不支援取得麥克風就直接略過
    // navigator 是代表瀏覽器本身的物件；mediaDevices 是存取鏡頭／麥克風的介面。舊瀏覽器或非 https 網頁可能沒有。
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    // getUserMedia({ audio: true }) 會跳出權限視窗，回傳 Promise；使用者允許後得到一個「媒體串流（MediaStream）」s。
    // s.getTracks() 取出串流裡的所有音軌，對每一條呼叫 stop() 把麥克風關掉（瀏覽器上的錄音圖示也會消失）。
    // .catch：使用者按了拒絕或沒有麥克風時會進到這裡。
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then((s) => s.getTracks().forEach((tr) => tr.stop()))
      .catch(() => { /* 使用者拒絕：面試時會改用打字作答 */ });
  }
  // 檢查準備頁是否可以前往面試頁：要在準備頁、題目出好、平靜心率量完，而且還沒交棒過。
  // 輸入：沒有；回傳：沒有；條件都符合時會把網址改成 #interview（換到面試頁）。
  // 誰呼叫：fetchQuestions()（題目好了時）和 afterRest()（心率量完時）——兩件事哪件先完成都沒關係，後完成的那次才會真的換頁。
  function prepMaybeGo() {
    // !== 是「不等於」；|| 串起來表示「只要有任何一個條件不符合，就 return 結束」。
    if (route() !== "prep" || PREP.q !== "done" || !PREP.restDone || PREP.handoff) return;
    // 先把旗標設成 true，避免這個函式被呼叫兩次而重複換頁。
    PREP.handoff = true;   // 面試頁會直接接手這裡已開啟的鏡頭和量好的平靜心率
    // 改網址的 # → 觸發 hashchange 事件 → 換到面試頁。
    location.hash = "#interview";
  }
  // 更新準備頁上三個步驟（AI 出題、平靜心率、語音辨識模型）的文字和狀態，以及中間的圓環。
  // 不重畫整頁，只改需要變的文字，畫面才不會閃。
  // 輸入：沒有；回傳：沒有；會直接改網頁上的文字和 CSS 樣式（DOM 操作）。
  // 誰呼叫：fetchQuestions()、afterRest()、render() 畫好準備頁之後，以及下面每 0.5 秒的 setInterval。
  // HR（心率）和 STT（語音辨識）是後面第 15、17 段定義的狀態物件。
  function paintPrep() {
    // 一次宣告三個變數：分別是三個步驟的文字元素。
    const q = $("prepQ"), hr = $("prepHr"), st = $("prepStt");
    // 不在準備頁（找不到元素）就不用做
    // q 是 null 代表畫面上沒有 id="prepQ" 的元素，也就是不在準備頁。
    if (!q) return;
    // 小工具：設定某一步的文字；done = 完成（打勾）、off = 無法使用
    // set 是箭頭函式，參數：el 文字元素、text 文字、done 完成了沒、off 是否無法使用。
    const set = (el, text, done, off) => {
      el.textContent = text;
      // el.closest(".prep-step")：從這個元素往上層找，找到最近一個 class 是 prep-step 的元素（整個步驟那一列）。
      const step = el.closest(".prep-step");
      // !!done 把 undefined 之類的值轉成 false，classList.toggle 才會確實拿掉樣式。
      step.classList.toggle("done", !!done);
      // toggle("off", ...)：無法使用時加上 off 樣式。
      step.classList.toggle("off", !!off);   // 無法使用：停止轉圈動畫
    };
    // 步驟 1：AI 出題（出題中／已出好 n 題／改用 n 題範例題）
    // 文字的選法：還沒出好 → t.prepQWait；出好了 → 範例題用 t.prepQSample，否則 t.prepQDone，再把 {n} 換成題數。
    // (A ? B : C).replace(...)：先用三元運算子選出一段文字，再對選出來的那段做取代。
    // 最後一個參數 PREP.q === "done" 決定要不要打勾。
    set(q, PREP.q !== "done" ? t.prepQWait : (PREP.sample ? t.prepQSample : t.prepQDone).replace("{n}", PREP.n), PREP.q === "done");
    // 步驟 2：平靜心率（完成顯示 bpm／沒量到／量測中／開啟鏡頭中）
    // 這是「巢狀」三元運算子（一個裡面又有一個）：
    //   量完了（restDone）→ 有平靜心率就顯示「完成・xx bpm」（Math.round 四捨五入），沒有就顯示「沒有量到」；
    //   還沒量完 → 正在量（HR.status === "rest"）顯示「量測中」，否則顯示「開啟鏡頭中」。
    set(hr, PREP.restDone ? (HR.baseline ? t.prepHrDone.replace("{b}", Math.round(HR.baseline)) : t.prepHrNone)
      : HR.status === "rest" ? t.hrRest : t.prepCam, PREP.restDone);
    // 步驟 3：語音辨識模型（已就緒／無法使用／下載中 p%）
    // 同樣是巢狀三元：ready → 已就緒；fail → 無法使用；其他 → 「下載中 p%」。後面兩個參數決定打勾或標成無法使用。
    set(st, STT.status === "ready" ? t.prepSttDone : STT.status === "fail" ? t.prepSttFail : t.prepSttWait.replace("{p}", STT.pct), STT.status === "ready", STT.status === "fail");
    // 提示文字：心率量好但題目還沒好時，告訴使用者題目好了會自動開始
    // note：準備頁中間那行提示文字。
    const note = $("prepNote");
    // 三元運算子：心率量好了、但題目還沒好 → 顯示「題目還在準備」；其他情況 → 顯示一般提示。
    if (note) note.textContent = PREP.restDone && PREP.q !== "done" ? t.prepWaitQ : t.prepTip;
    // ring 是圓環（SVG 的 circle）；sec 是圓環中間的大字；left 是圓環下面的說明。
    const ring = $("restRing"), sec = $("restSec"), left = $("restLeft");
    // ring 存在（在準備頁），而且不是正在量測中時，才更新下面這些內容。
    if (ring && HR.status !== "rest") {   // 量測進行中時由 paintRest() 控制圓環，這裡只處理量測前／後
      // 圓環的 pathLength 設成 100，所以 strokeDashoffset 0 = 整圈畫滿，100 = 完全沒畫。
      ring.style.strokeDashoffset = PREP.restDone ? 0 : 100;
      // bpm：量完而且有平靜心率才有數字，否則是 null。
      const bpm = PREP.restDone && HR.baseline ? Math.round(HR.baseline) : null;
      // 用 innerHTML 而不是 textContent，因為要放 <small> 標籤；bpm 是程式算出的數字，不是使用者輸入，所以不用 esc()。
      // 「✓」表示量完但沒有數值，「…」表示還在等待。
      sec.innerHTML = bpm ? `${bpm}<small>bpm</small>` : PREP.restDone ? "✓" : "…";
      // 圓環下面的說明：量完 → 顯示結果；還沒開始量 → 顯示「開啟鏡頭中…」。
      left.textContent = PREP.restDone ? (bpm ? t.prepHrDone.replace("{b}", bpm) : t.prepHrNone) : t.prepCam;
    }
  }
  // 在準備頁時，每 0.5 秒更新一次進度和心率圓環
  // 每 500 毫秒（0.5 秒）檢查一次；只有在準備頁才更新。paintRest() 是第 15 段的函式，負責量測中的圓環倒數。
  setInterval(() => { if (route() === "prep") { paintPrep(); paintRest(); } }, 500);

  // 準備頁的畫面（HTML）。
  // 版面：鏡頭預覽放在最上面、標題正下方，倒數圓環在旁邊。因為網路攝影機通常在螢幕上方，
  // 眼睛往上看這裡時臉會比較正（低頭會讓額頭的心率訊號和表情辨識變差）。提示文字和進度清單放在下面。
  // 量測進行中（resting）才顯示「跳過心率量測」按鈕。
  // 輸入：沒有；回傳：整個準備頁的 HTML 字串。
  // 誰呼叫：render()（第 12 段）在網址是 #prep 時。
  function viewPrep() {
    // resting：是否正在量平靜心率（HR.status === "rest" 時為 true）。
    const resting = HR.status === "rest";
    // 下面的 HTML 重點：
    //   camBlock(false, true)：大尺寸鏡頭，但不顯示「作答中」計時。
    //   pt-ring：SVG 畫的圓環；r="29" 是半徑；id="restRing"、"restSec"、"restLeft" 讓 paintPrep()/paintRest() 之後直接改內容。
    //   role="status"：內容改變時，螢幕報讀軟體會念出來。
    //   三個 .prep-step：AI 出題、平靜心率、語音模型；裡面的 id="prepQ" 等文字由 paintPrep() 填入（一開始是空的）。
    //   .acts：量測中才多一顆「跳過」按鈕（data-action="skipRest"）；「返回設定」是 <a href="#setup"> 連結，點了就換頁。
    return `
    <div class="wrap prep" style="padding-top:16px">
      <div class="prep-head">
        <h1 class="page-title">${esc(t.prepTitle)}</h1>
        <p class="muted">${esc(t.prepSub)}</p>
      </div>
      <div class="prep-top">
        <div class="prep-cam">${camBlock(false, true)}</div>
        <div class="prep-hero" role="status">
          <div class="pt-ring big" aria-hidden="true"><svg viewBox="0 0 64 64"><circle class="pt-track" cx="32" cy="32" r="29"/><circle class="pt-fill" id="restRing" cx="32" cy="32" r="29" pathLength="100"/></svg><b id="restSec">…</b></div>
          <b class="prep-hero-title">${esc(t.prepHr)}</b>
          <span class="muted" id="restLeft"></span>
        </div>
      </div>
      <div class="prep-tipwrap"><p class="prep-tip" id="prepNote">${esc(t.prepTip)}</p></div>
      <div class="prep-row">
        <div class="card stack prep-card">
          <div class="prep-step"><span class="prep-ic" aria-hidden="true"></span><div><b>${esc(t.prepQ)}</b><span class="muted" id="prepQ"></span></div></div>
          <div class="prep-step"><span class="prep-ic" aria-hidden="true"></span><div><b>${esc(t.prepHr)}</b><span class="muted" id="prepHr"></span></div></div>
          <div class="prep-step"><span class="prep-ic" aria-hidden="true"></span><div><b>${esc(t.prepStt)}</b><span class="muted" id="prepStt"></span></div></div>
          <div class="acts">${resting ? `<button type="button" class="btn small" data-action="skipRest">${esc(t.prepSkip)}</button>` : ""}<a class="btn small" href="#setup">${esc(t.prepBack)}</a></div>
        </div>
      </div>
    </div>`;
  }

  // ==================== 6. 畫面（views）：首頁 ====================
  // 每個 viewXxx() 函式都會回傳一大段 HTML 文字，render() 再把它放進網頁。
  // render() 用 innerHTML 把這段 HTML 文字放進網頁，瀏覽器就會把它變成真正的元素。
  // 首頁：深色的主視覺區（hero，午夜藍加紫色光暈），上面漂浮著三張預覽卡片，
  // 內容取自範例報告。不論網站是淺色或深色模式，主視覺區都維持深色。
  // sparkIcon：四角星形的小圖示（SVG），用在標題和卡片標頭
  // SVG 的 path 用 d 屬性描述形狀：M 移動到起點、c 畫曲線、z 封閉。fill="currentColor" 讓圖示跟著文字顏色。
  // width / height = 1em：圖示大小跟著周圍文字的字體大小。
  const sparkIcon = `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="M12 2c.5 4.6 2.9 7.3 8 8-5.1.7-7.5 3.4-8 8-.5-4.6-2.9-7.3-8-8 5.1-.7 7.5-3.4 8-8z"/></svg>`;

  // 首頁右邊那張卡片上的「緊張程度」小折線圖（sparkline），資料和範例報告相同（SERIES.tension）。
  // 做法：把每個數值換算成 100×40 方格裡的座標，用 SVG 路徑連起來；
  // hc-area 是線下方填色的區域，hc-line 是線本身。
  // 輸入：沒有；回傳：小折線圖的 SVG 字串。
  // 誰呼叫：viewIntro()。
  // SERIES 是第 9 段範例報告資料裡的物件，SERIES.tension 是一個 0–100 數字的陣列。
  function heroCurve() {
    // d：資料陣列（0–100）；w、h：圖的寬和高
    // 用逗號一次宣告三個 const 變數。
    const d = SERIES.tension, w = 100, h = 40;
    // 組出 SVG 路徑：第一點用 M（移動到），之後用 L（畫線到）；數值越大 y 越小（越靠上）
    // d.map((v, i) => ...)：v 是數值，i 是第幾個點。每個點產生一段像 "L25.0 12.4" 的文字：
    //   (i ? "L" : "M")：i 是 0（第一個點）時用 M，其他用 L（0 被當成「假」）。
    //   x 座標 = i / (點數 - 1) × 寬度：把點平均分散在 0～100 之間。
    //   y 座標 = h - (v / 100) × h：SVG 的 y 軸是往下增加，所以用 h 減掉，數值越大點越靠上。
    //   toFixed(1)：只保留 1 位小數，讓字串短一點。
    // 最後 .join("") 把所有片段接成一條完整的路徑。
    const line = d.map((v, i) => (i ? "L" : "M") + ((i / (d.length - 1)) * w).toFixed(1) + " " + (h - (v / 100) * h).toFixed(1)).join("");
    // hc-area 的路徑在折線後面再加上「L 右下角 L 左下角 Z（封閉）」，圍出線下方的區域來填色。
    // preserveAspectRatio="none" 讓圖可以被拉伸填滿卡片。
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="hc-area" d="${line}L${w} ${h}L0 ${h}Z"/><path class="hc-line" d="${line}"/></svg>`;
  }

  // 首頁五張功能卡片各自的圖示名稱（順序對應 t.introFeat）
  // 這些名稱會傳給第 11 段的 icon() 函式，換成對應的 SVG 圖示。
  const FEAT_ICONS = ["people", "screen", "chart", "music", "globe"];
  // 產生第 i 張功能卡片的 HTML。side 是滑入的方向（from-left / from-right / from-bottom），
  // extra 是額外的樣式（例如 later 讓它晚一點出現、feat-wide 讓它比較寬）。
  // 【featCard】輸入：i 第幾張卡片、side 滑入方向、extra 額外樣式（extra = "" 是「預設值」：沒傳就是空字串）。
  // 回傳：卡片的 HTML 字串。誰呼叫：viewIntro()。
  const featCard = (i, side, extra = "") => {
    // f 是 [標題, 說明] 陣列，f[0] 是標題、f[1] 是說明。
    const f = t.introFeat[i];
    // "reveal" 樣式代表「等捲到畫面上才顯示」，由下面的 watchReveal() 處理；icon(名稱, 22) 產生 22 像素大的圖示。
    return `<div class="card reveal ${side} ${extra}"><span class="feat-ic">${icon(FEAT_ICONS[i], 22)}</span><b>${esc(f[0])}</b><p class="note">${esc(f[1])}</p></div>`;
  };

  // 功能卡片捲動到畫面裡時，滑進來一次（加上 "in" 樣式，動畫由 CSS 負責）。
  // 用瀏覽器內建的 IntersectionObserver（交集觀察器）來監看元素是否進入畫面，不用自己一直計算捲動位置。
  // revealObs：目前使用中的觀察器，一開始是 null（還沒有）。
  let revealObs = null;
  // 【函式 watchReveal】
  // 輸入：沒有；回傳：沒有；會讓卡片在進入畫面時加上 "in" 樣式。
  // 誰呼叫：render() 畫好首頁（#intro）之後。
  function watchReveal() {
    // 先停掉上一次的觀察器（每次重畫首頁都會重新呼叫）
    // disconnect()：停止觀察所有元素。舊的卡片已經被重畫掉了，不停掉的話會一直佔用記憶體。
    if (revealObs) revealObs.disconnect();
    // 找出還沒出現過的卡片
    // querySelectorAll 的選擇器 ".reveal:not(.in)"：有 reveal 樣式、但還沒有 in 樣式的元素。
    const els = document.querySelectorAll(".reveal:not(.in)");
    // 很舊的瀏覽器沒有 IntersectionObserver：直接全部顯示
    // "IntersectionObserver" in window：檢查瀏覽器有沒有這個功能。
    if (!("IntersectionObserver" in window)) { els.forEach((el) => el.classList.add("in")); return; }
    // 卡片有 15% 進入畫面（且離底部 8% 以上）時就顯示，然後不再觀察它
    // new IntersectionObserver(回呼函式, 設定)：建立觀察器。被觀察的元素進出畫面時，瀏覽器會呼叫回呼函式，
    // 並傳入 entries（有變化的元素清單）；en.isIntersecting 為 true 代表進入畫面了。
    revealObs = new IntersectionObserver((entries) => {
      // 加上 "in" 樣式後就呼叫 unobserve() 不再觀察這張卡片，所以每張卡片只會滑進來一次。
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); revealObs.unobserve(en.target); } });
    // threshold: 0.15 → 元素有 15% 出現在畫面時才算「進入」。
    // rootMargin 的四個值是上、右、下、左；底部 -8% 代表把判斷範圍的底邊往上縮 8%，卡片要再往上一點才會出現。
    }, { threshold: 0.15, rootMargin: "0px 0px -8% 0px" });
    // 最後對每一張卡片呼叫 observe()，開始觀察。
    els.forEach((el) => revealObs.observe(el));
  }

  // 首頁主視覺「跟著捲動移動」的效果。支援 CSS 捲動時間軸（scroll timeline）的瀏覽器，全部由 CSS（style.css）處理；
  // 這段 JavaScript 只是備用方案，只在不支援的瀏覽器執行。它直接設定每個元素自己的 translate（位移）/
  // rotate（旋轉）/ scale（縮放），而不是在父元素上設一個變數（那樣每一格動畫都會讓所有子元素重新計算樣式，比較慢）。
  // reduceMotion：使用者是否在系統設定裡要求「減少動態效果」
  // matchMedia 回傳一個物件，它的 .matches 是 true / false，而且使用者改設定時會自動更新。
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  // nativeScrollMotion：瀏覽器是否支援用 CSS 做捲動動畫
  // CSS.supports("...") 問瀏覽器支不支援某個 CSS 語法；外面的 !!( ... && ... ) 確保結果是 true / false，
  // 而且在很舊、沒有 CSS 物件的瀏覽器上不會出錯。
  const nativeScrollMotion = !!(window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()"));
  // heroTick：是否已經排好下一格要更新（避免同一格畫面重複計算）
  let heroTick = false;
  // 依目前捲動的距離，移動首頁的標題文字和三張卡片
  // 【函式 updateHero】
  // 輸入：沒有；回傳：沒有；會直接改首頁元素的 style（行內樣式）。
  // 誰呼叫：下面的 scroll（捲動）事件，透過 requestAnimationFrame；以及 render() 畫好首頁之後。
  function updateHero() {
    // 這一格畫面已經在算了，把旗標放下，下一次捲動才能再排新的一格。
    heroTick = false;
    // 瀏覽器支援 CSS 版本，或使用者要求減少動態，就不用 JavaScript 動畫。
    if (nativeScrollMotion || reduceMotion.matches) return;
    // document.querySelector(".hx")：找出第一個 class 是 hx 的元素（首頁的主視覺區）；不在首頁就找不到。
    const hx = document.querySelector(".hx");
    if (!hx) return;
    // p：捲動進度 0～1（捲到畫面高度的 60% 時為 1）
    // window.scrollY 是往下捲了多少像素；window.innerHeight 是視窗高度。
    // Math.max(0, x) 確保不小於 0，Math.min(1, ...) 確保不大於 1，這種寫法叫「夾在範圍內（clamp）」。
    const p = Math.min(1, Math.max(0, window.scrollY / (window.innerHeight * 0.6)));
    // 小工具：設定某個元素的位移、旋轉、縮放
    // set 的參數：sel CSS 選擇器、tr 位移、rot 旋轉、sc 縮放；沒傳的參數是 undefined，就不改那一項。
    const set = (sel, tr, rot, sc) => {
      const el = hx.querySelector(sel);
      if (!el) return;
      // el.style.translate：直接設定這個元素的 CSS translate 屬性（行內樣式），優先權比 style.css 裡的設定高。
      el.style.translate = tr;
      if (rot !== undefined) el.style.rotate = rot;
      if (sc !== undefined) el.style.scale = sc;
    };
    // 標題文字往上移並逐漸變透明；分數卡往上並稍微放大；左右兩張卡片往兩側散開並轉一點角度
    const inner = hx.querySelector(".hx-inner");
    // `0 ${-70 * p}px` 是樣板字串：p = 1 時得到 "0 -70px"，意思是水平不動、往上 70 像素。
    // opacity 透明度 1 - p：p 從 0 到 1 時，文字從完全不透明變成完全透明。
    if (inner) { inner.style.translate = `0 ${-70 * p}px`; inner.style.opacity = String(1 - p); }
    // 分數卡：往上移最多 70 像素，同時放大到 1.06 倍（1 + 0.06 × p）。
    // 長條卡：往左 60 像素、從往下 6 像素變成往上 34 像素，角度從 -2 度轉到 -5 度。
    // 曲線卡：和長條卡左右對稱（往右、往另一個方向轉）。
    set(".hc-score", `0 ${-70 * p}px`, undefined, String(1 + 0.06 * p));
    set(".hc-bars", `${-60 * p}px ${6 - 40 * p}px`, `${-2 - 3 * p}deg`);
    set(".hc-curve", `${60 * p}px ${6 - 40 * p}px`, `${2 + 3 * p}deg`);
  }
  // 監聽捲動：在首頁時，用 requestAnimationFrame 排在下一格畫面再更新（每一格最多算一次）。
  // passive: true 告訴瀏覽器這裡不會阻止捲動，捲動會比較順。
  // requestAnimationFrame(函式)：請瀏覽器在「畫下一格畫面之前」呼叫函式（大約每秒 60 次）。
  // 捲動事件可能一格畫面內觸發好幾次，用 heroTick 旗標確保一格只算一次。
  window.addEventListener("scroll", () => {
    if (!nativeScrollMotion && !heroTick && route() === "intro") { heroTick = true; requestAnimationFrame(updateHero); }
  }, { passive: true });

  // 首頁（#intro）的畫面：主視覺（標語、標題、介紹文字、兩個按鈕）、
  // 三張預覽卡片（表現分析長條、綜合分數儀表、緊張程度曲線），以及下方五張功能卡片和免責說明。
  // 輸入：沒有；回傳：首頁的 HTML 字串。
  // 誰呼叫：render() 在網址是 #intro（或沒有 #）時。
  function viewIntro() {
    // const 是區塊內的變數，只在這個函式裡有效。
    const score = 7.4;   // 首頁預覽卡片上的分數：和範例報告用同一組數字
    // 下面的 HTML 重點說明：
    //   t.heroKicker.map((k) => `<li>...`)：把三個標語各變成一個 <li>，再 .join("") 接起來。
    //   href="#setup"：點「開始練習」就換到設定頁；href="#report?sample"：看範例報告（? 後面的 sample 表示用範例資料）。
    //   role="img" aria-label="..."：告訴螢幕報讀軟體這一整塊是一張「圖」，並念出 introAlt 說明。
    //   t.hcBarItems.map(([k, v]) => ...)：參數用 [k, v] 直接把每項陣列拆成名稱 k 和數值 v（叫「解構」），
    //     v 直接當成長條寬度 width:v%。
    //   儀表：兩條相同的半圓弧，hg-off 是灰色底，hg-on 用 stroke-dasharray="74 100" 只畫出 100 份中的 74 份（7.4 × 10）。
    //   ${heroCurve()}：放入小折線圖；featCard(...)：放入五張功能卡片，左右兩欄各兩張，最後一張橫跨整排。
    return `
    <section class="hx">
      <div class="hx-inner">
        <ul class="hx-kick">${t.heroKicker.map((k) => `<li>→ ${esc(k)}</li>`).join("")}</ul>
        <h1 class="hx-title"><span>${esc(t.heroTitle[0])}</span><span><span class="hx-spark">${sparkIcon}</span>${esc(t.heroTitle[1])}</span></h1>
        <p class="hx-sub">${esc(t.introBody)}</p>
        <div class="hx-acts">
          <a class="btn primary" href="#setup">${esc(t.introStart)}</a>
          <a class="btn glass" href="#report?sample">${esc(t.introSample)}</a>
        </div>
      </div>
      <div class="hx-cards" role="img" aria-label="${esc(t.introAlt)}">
        <div class="hc hc-bars">
          <div class="hc-head"><span class="hc-ic">${sparkIcon}</span><b>${esc(t.hcBars)}</b><span class="hc-meta">${esc(t.hcBarsMeta)}</span></div>
          ${t.hcBarItems.map(([k, v]) => `<div class="hc-row"><span>${esc(k)}</span><i><i style="width:${v}%"></i></i><span>${v}</span></div>`).join("")}
        </div>
        <div class="hc hc-score">
          <b>${esc(t.hcScore)}</b>
          <div class="hc-gauge">
            <svg viewBox="0 0 120 66"><path class="hg-off" d="M10 60A50 50 0 0 1 110 60" pathLength="100"/><path class="hg-on" d="M10 60A50 50 0 0 1 110 60" pathLength="100" stroke-dasharray="${score * 10} 100"/></svg>
            <span class="hc-n">${score}</span>
          </div>
          <span class="hc-cap">${esc(t.hcSample)}</span>
        </div>
        <div class="hc hc-curve">
          <div class="hc-head"><span class="hc-ic">${sparkIcon}</span><b>${esc(t.hcCurve)}</b><span class="hc-meta">${esc(t.hcCurveMeta)}</span></div>
          ${heroCurve()}
        </div>
      </div>
    </section>
    <div class="wrap">
      <div class="intro-feats">
        <div class="feat-col">${featCard(0, "from-left")}${featCard(1, "from-left", "later")}</div>
        <div class="feat-col">${featCard(2, "from-right")}${featCard(3, "from-right", "later")}</div>
        ${featCard(4, "from-bottom", "feat-wide")}
      </div>
      <p class="demo-flag">${esc(t.demo)}</p>
    </div>`;
  }

  // ==================== 7. 檔案附件（職缺說明／履歷／簡報）====================
  // AI 只看得懂文字，所以檔案要先在瀏覽器裡轉成文字：PDF 用 pdf.js（第一次用到時才從 CDN 網路下載），
  // Word 的 .docx 和 PowerPoint 的 .pptx 其實是壓縮檔，解壓縮後讀裡面的 XML，純文字檔則直接讀。
  // 履歷和職缺說明的文字會放進文字框，讓使用者看到（也能修改）AI 實際讀到的內容。
  // 履歷／職缺說明可接受的副檔名
  // .some() 等陣列方法會用這個清單檢查檔名結尾；<input> 的 accept 屬性也用它（ACCEPT.join(",")）。
  const ACCEPT = [".pdf", ".docx", ".txt", ".md"];
  // pdf.js 函式庫在 CDN 上的網址（固定版本 4.10.38）
  // CDN 是放公開檔案的網路伺服器；固定版本號可以避免函式庫更新後格式改變、程式突然壞掉。
  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
  // 載入後的 pdf.js 模組；null 代表還沒載入
  // 用 let，因為第一次載入後要把模組存進來，之後就不用再下載。
  let pdfjs = null;
  // 讀出 PDF 每一頁的文字，回傳文字陣列（一頁一個字串），最多讀 60 頁。
  // 輸入：file，使用者選的檔案（File 物件）。
  // 回傳：Promise，完成後得到字串陣列，例如 ["第一頁的文字", "第二頁的文字"]。
  // 誰呼叫：fileToText()。
  async function pdfPages(file) {
    // 第一次使用才載入 pdf.js，並指定它在背景執行緒（worker）解析 PDF 用的程式
    // pdfjs 還是 null（第一次用）才載入；之後再讀 PDF 就直接用已經載好的。
    if (!pdfjs) {
      // import(網址)：在程式執行中才動態載入一個模組（不是網頁一打開就載），所以沒用到 PDF 的人不用下載它。
      pdfjs = await import(PDFJS + "build/pdf.min.mjs");
      // workerSrc：pdf.js 會把解析 PDF 這種重工作放到「背景執行緒」做，網頁才不會卡住；這裡告訴它那支程式在哪裡。
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "build/pdf.worker.min.mjs";
    }
    // 打開 PDF：cMap 是中日韓字型的對照表，讓中文能正確讀出；isEvalSupported: false 關掉 eval 比較安全
    // file.arrayBuffer()：把檔案讀成原始的位元組資料；new Uint8Array(...) 把它包成「一格一個位元組」的陣列交給 pdf.js。
    // cMapPacked: true 表示對照表是壓縮過的格式。最後的 .promise 是 pdf.js 的寫法，await 它就能拿到打開好的文件。
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: PDFJS + "cmaps/", cMapPacked: true, isEvalSupported: false }).promise;
    // pages：準備裝每一頁文字的空陣列。
    const pages = [];
    // 一頁一頁取出文字片段並接起來；hasEOL 表示這段文字後面要換行
    // PDF 的頁碼從 1 開始；Math.min(總頁數, 60) 確保最多只讀 60 頁，太大的檔案不會讀太久。
    for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
      // getPage(i) 取出第 i 頁（要 await），再 getTextContent() 取出那頁所有的文字片段（也要 await）。
      const c = await (await doc.getPage(i)).getTextContent();
      // c.items 是文字片段陣列；.map 把每個片段變成文字（it.str || "" 避免沒有文字時出現 undefined），
      // 需要換行的加上 "\n"（換行字元），再 .join("") 接成整頁文字，push 加到 pages 陣列的最後面。
      pages.push(c.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join(""));
    }
    // 釋放 PDF 佔用的記憶體
    doc.destroy();
    // 回傳所有頁的文字；因為是 async 函式，呼叫的人實際拿到的是 Promise，要 await 才會得到這個陣列。
    return pages;
  }
  // .docx / .pptx 檔案其實是 zip 壓縮檔。這個函式自己讀 zip 的格式（不用額外函式庫），
  // 回傳 [{ name 檔名, xml 內容 }]，只包含檔名通過 want(檔名) 檢查的那些檔案。
  // buf：整個檔案的二進位資料（ArrayBuffer）。
  // 輸入：buf，檔案的二進位資料（ArrayBuffer）；want，一個函式，收到檔名、回傳 true（要）或 false（不要）。
  // 回傳：Promise，完成後得到 [{ name, xml }] 陣列。
  // 誰呼叫：fileToText()，讀 .docx 和 .pptx 時。
  // zip 格式的重點：檔案最後面有一份「目錄」（central directory），列出壓縮檔裡每個檔案的名稱、大小和位置，
  // 所以我們先找到目錄，再依目錄去拿每個檔案的資料。下面的數字（16、10、46、28…）都是 zip 規格書規定的「第幾個位元組」。
  // dv.getUint32(位置, true)：從某位置讀 4 個位元組組成的數字；getUint16 讀 2 個。最後的 true 代表「小端序」（zip 規定的位元組順序）。
  async function zipEntries(buf, want) {
    // u8：一個位元組一個位元組地看；dv（DataView）：可以讀 2 或 4 個位元組組成的數字
    // out：要回傳的結果陣列，一開始是空的。
    const u8 = new Uint8Array(buf), dv = new DataView(buf), out = [];
    let eocd = -1;   // zip 結尾的「中央目錄結束記錄」（End Of Central Directory）的位置
    // 從檔案尾巴往前找 EOCD 的識別碼 0x06054b50（最多往前找約 64 KB，因為結尾可能附有註解）
    // 22 是 EOCD 記錄最短的長度（沒有註解時），所以從「檔案長度 - 22」開始往前找。
    // 65557 = 22 + 65535（註解最長 65535 個位元組），所以最多只要往前找這麼遠。
    // 0x06054b50 是 16 進位寫法，就是 EOCD 開頭固定的「識別碼」（其實就是 "PK\x05\x06" 這 4 個位元組）。
    // 找到就記下位置 eocd，並 break 跳出迴圈。
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    // 找不到：不是正常的 zip 檔，回傳空陣列
    if (eocd < 0) return out;
    // p：中央目錄（列出壓縮檔裡所有檔案的清單）開始的位置
    // EOCD 的第 16 個位元組開始，存著「目錄從檔案的第幾個位元組開始」。
    let p = dv.getUint32(eocd + 16, true);
    // 逐一讀中央目錄裡的每筆檔案記錄（k 是記錄數量）
    // EOCD 的第 10 個位元組存著「總共有幾個檔案」，用 k 倒數；p + 46 <= u8.length 確保不會讀超過檔案結尾
    // （46 是每筆目錄記錄固定部分的長度）。
    for (let k = dv.getUint16(eocd + 10, true); k > 0 && p + 46 <= u8.length; k--) {
      // 每筆記錄開頭應該是 0x02014b50，不是就停止
      // dv.getUint32(p, true) 讀出這筆記錄開頭的識別碼，不對就表示檔案壞了，break 跳出迴圈。
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      // method：壓縮方式（0 = 沒壓縮、8 = deflate 壓縮）；size：壓縮後的大小
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      // 檔名、額外欄位、註解各自的長度
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      // local：這個檔案的「本地檔頭」在 zip 裡的位置
      const local = dv.getUint32(p + 42, true);
      // TextDecoder().decode(...)：把位元組轉成文字（預設 UTF-8）；subarray(開始, 結束) 取出檔名那一段位元組。
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      // want(name) 為 true（呼叫者要這個檔案），而且壓縮方式是我們會處理的兩種，才讀它。
      if (want(name) && (method === 0 || method === 8)) {
        // 實際資料在本地檔頭（30 位元組 + 檔名 + 額外欄位）之後
        // 本地檔頭的第 26、28 個位元組分別存著檔名長度和額外欄位長度（可能和目錄裡記的不同，所以要重新讀）。
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        // subarray(開始, 結束)：從整個檔案中取出這個檔案的資料（不會複製，只是「看」那一段）。
        const data = u8.subarray(start, start + size);
        // 沒壓縮就直接轉成文字；有壓縮就用瀏覽器內建的 DecompressionStream 解壓縮（deflate-raw 格式）
        // 三元運算子跨兩行寫：method === 0 → 直接解碼；否則 → 解壓縮。
        // 解壓縮那行的步驟：把資料包成 Blob（一塊檔案資料）→ .stream() 變成資料流 → .pipeThrough(解壓縮器) →
        // 包成 Response 物件，只是為了用它的 .text() 一次讀完所有內容並轉成文字。
        const xml = method === 0 ? new TextDecoder().decode(data)
          : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
        // 把檔名和內容一起放進結果陣列。
        out.push({ name, xml });
      }
      // 跳到下一筆記錄
      // 目錄記錄的長度 = 固定 46 個位元組 + 檔名 + 額外欄位 + 註解，加上去就到下一筆的開頭。
      p += 46 + nlen + elen + clen;
    }
    return out;
  }
  // 把 Word / PowerPoint 的 XML 轉成純文字：
  // 段落結束（</w:p>、</a:p>）和換行標籤換成換行、tab 換成空格，拿掉所有其他標籤，
  // 最後把 &lt; &gt; 等 XML 跳脫字元還原成原本的符號。
  // 【xmlText】輸入：xml 字串；回傳：純文字字串。誰呼叫：fileToText()。
  // 這是一連串的 .replace(正規表示式, 換成什麼)，由上往下依序執行：
  //   /<\/(w|a):p>/g：「<」、「\/」（斜線前面加 \ 是因為 / 在正規表示式裡有特殊意義）、
  //     「(w|a)」代表 w 或 a、再接「:p>」→ 找到 </w:p>（Word 段落結尾）或 </a:p>（PowerPoint 段落結尾），換成換行 "\n"。
  //   /<(w|a):br\/>/g：找到 <w:br/> 或 <a:br/>（換行標籤），換成換行。
  //   /<w:tab\/>/g：找到 <w:tab/>（Tab 鍵），換成一個空格。
  //   /<[^>]+>/g：「<」開頭、中間 [^>]+ 是「一個以上不是 > 的字元」、「>」結尾 → 也就是任何標籤，全部刪掉。
  //   最後把 XML 的跳脫字元還原：&lt; → <、&gt; → >、&quot; → "、&apos; → '。
  //   &amp; → & 一定要放最後：否則原本的 "&amp;lt;"（代表文字 &lt;）會先變成 "&lt;"，再被錯誤地變成 "<"。
  const xmlText = (xml) => xml
    .replace(/<\/(w|a):p>/g, "\n").replace(/<(w|a):br\/>/g, "\n").replace(/<w:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  // 整理讀出來的文字。PDF 常把中文字存成長得很像的「康熙部首」字元（例如 ⾏ 而不是 行），
  // 這裡用 NFKC 正規化把它們換回一般的字；另外去掉行尾空白、把連續 3 個以上的換行縮成 2 個、去掉頭尾空白。
  // 【tidyDoc】輸入：字串 s；回傳：整理過的字串。誰呼叫：fileToText()。
  // 正規表示式說明：
  //   /[⺀-⿟]/g：\u 後面接 4 個 16 進位數字代表一個 Unicode 字元；[A-B] 表示從 A 到 B 範圍內的任何字元，
  //     這個範圍是「部首補充」和「康熙部首」。找到的字元 c 用 c.normalize("NFKC") 換成一般常用的字。
  //   /[ \t]+\n/g：一個以上的空格或 tab（\t），後面接換行 → 換成只有換行（去掉行尾空白）。
  //   /\n{3,}/g：{3,} 表示「連續 3 次以上」，也就是 3 個以上的換行 → 換成 2 個（最多只留一行空行）。
  //   .trim()：去掉整段文字開頭和結尾的空白與換行。
  const tidyDoc = (s) => s.replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize("NFKC")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // 把任何支援的檔案轉成文字，回傳 { text 全部文字, pages 有文字的頁數 }；
  // 什麼都讀不到時（掃描檔、只有圖片，或檔案壞掉）text 會是空字串 ""。
  // 【函式 fileToText】
  // 輸入：file，使用者選的檔案（File 物件，有 name、size 等屬性）。
  // 回傳：Promise，完成後得到 { text, pages }。
  // 誰呼叫：handleUpload()（履歷／職缺說明）和 handleSlides()（簡報）。
  async function fileToText(file) {
    // 轉成小寫，這樣 "CV.PDF" 和 "cv.pdf" 都能被認出來。
    const name = file.name.toLowerCase();
    // pages 先不給值（undefined），下面依檔案類型決定。
    let pages;
    // 依副檔名選擇讀法
    // .endsWith(".pdf")：字串是不是以 ".pdf" 結尾。
    if (name.endsWith(".pdf")) pages = await pdfPages(file);
    // Word：內文都在壓縮檔裡的 word/document.xml
    // zipEntries 的第二個參數 (n) => n === "word/document.xml"：只要這一個檔案。
    // 得到的陣列再 .map 把每個 { name, xml } 換成純文字。
    else if (name.endsWith(".docx")) pages = (await zipEntries(await file.arrayBuffer(), (n) => n === "word/document.xml")).map((e) => xmlText(e.xml));
    // else if：上面的條件不成立，才檢查這個條件。
    else if (name.endsWith(".pptx")) {
      // PowerPoint：每張投影片是 ppt/slides/slideN.xml，要依編號 N 排序（壓縮檔裡的順序不一定對）
      // num(n)：從檔名取出編號，例如 "ppt/slides/slide12.xml" → 12。
      // 正規表示式 /(\d+)\.xml$/：\d+ 是「一個以上的數字」，用 ( ) 包起來表示要「抓出來」；\. 是真正的點（不加 \ 的 . 代表任何字元）；
      //   $ 代表字串結尾。.exec(n) 找到時回傳陣列，[1] 就是抓出來的數字字串。
      // 找不到時 exec 回傳 null，「|| [0, 0]」改用假的陣列，[1] 就是 0，不會出錯。Number(...) 把字串轉成數字。
      const num = (n) => Number((/(\d+)\.xml$/.exec(n) || [0, 0])[1]);
      // /^ppt\/slides\/slide\d+\.xml$/：^ 代表字串開頭、$ 代表結尾，中間必須剛好是 ppt/slides/slide數字.xml。
      // .sort((a, b) => num(a.name) - num(b.name))：排序規則，相減結果小於 0 代表 a 排前面，所以是依編號由小到大。
      pages = (await zipEntries(await file.arrayBuffer(), (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)))
        .sort((a, b) => num(a.name) - num(b.name)).map((e) => xmlText(e.xml));
    // 其他（.txt、.md）：file.text() 直接讀成文字，放進只有一個元素的陣列，當成「一頁」。
    } else pages = [await file.text()];
    // 每一頁先整理過
    // .map(tidyDoc)：把每一頁都交給 tidyDoc 整理，得到新陣列。
    const kept = pages.map(tidyDoc);
    // 多頁時在每頁前面加上 [頁碼]，空白頁略過；只有一頁就直接用
    // 三元運算子：pages.length > 1（多頁）時：
    //   .map((x, i) => ...)：有文字就變成 "[頁碼] 文字"（i + 1 因為 i 從 0 開始），沒文字就變成空字串；
    //   .filter(Boolean)：只留下「有值」的元素，也就是把空字串濾掉；
    //   .join("\n\n")：用空一行把各頁接起來。
    // 只有一頁時直接用 kept[0]；如果連一頁都沒有（undefined），就用 ""。
    const text = pages.length > 1 ? kept.map((x, i) => (x ? `[${i + 1}] ${x}` : "")).filter(Boolean).join("\n\n") : kept[0] || "";
    // pages：用 filter(Boolean) 留下有文字的頁，再數 .length（有幾頁）。
    return { text: tidyDoc(text), pages: kept.filter(Boolean).length };
  }
  // 檔案大小上限：10 MB
  // 1 KB = 1024 位元組，1 MB = 1024 KB，所以 10 × 1024 × 1024 就是 10 MB 的位元組數。
  const MAX_FILE = 10 * 1024 * 1024;
  // 把位元組數轉成好讀的大小，例如 "350 KB"、"2.4 MB"
  // 【fmtSize】輸入：位元組數 b；回傳：字串。誰呼叫：uploadRow() 顯示檔案大小。
  // 三元運算子：小於 1 MB 用 KB 顯示（Math.round 四捨五入，Math.max(1, ...) 確保很小的檔案至少顯示 1 KB，不會是 0 KB）；
  // 否則用 MB 顯示，toFixed(1) 保留 1 位小數。
  const fmtSize = (b) => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + " KB" : (b / 1024 / 1024).toFixed(1) + " MB");

  // 在某個上傳區塊（key = "jd" 或 "resume"）下面顯示狀態訊息；bad 為 true 時加上錯誤樣式
  // 輸入：key 欄位代號、msg 訊息文字、bad 是否為錯誤。
  // 回傳：沒有；會改網頁上 id 為 "jdStatus" 或 "resumeStatus" 的文字。
  // 誰呼叫：handleUpload()。
  function setFileStatus(key, msg, bad) {
    // key + "Status"：字串相加，例如 "jd" + "Status" = "jdStatus"，就是 uploadRow() 裡那個狀態文字的 id。
    const st = $(key + "Status");
    // classList.toggle("err", !!bad)：bad 為 true 時加上紅色錯誤樣式，否則拿掉。
    if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); }

  }
  // 重畫某個上傳列（顯示檔名或上傳按鈕），並更新右側的準備清單
  // 輸入：key（"jd" 或 "resume"）；回傳：沒有。
  // 誰呼叫：handleUpload()、removeUpload()。
  function refreshUpload(key) {
    const row = $(key + "Upl");
    // outerHTML 是「包含元素自己」的 HTML；指定新的值，就會把整個上傳列換成 uploadRow(key) 產生的新版本。
    if (row) row.outerHTML = uploadRow(key);
    refreshReady();
  }
  // 處理履歷／職缺說明的檔案上傳 → 把檔案的文字加進文字框（檔案本身不會送出）。
  // 步驟：檢查副檔名與大小 → 讀出文字 → 接在文字框原有內容後面（不超過字數上限）→ 更新畫面。
  // 輸入：key（"jd" 或 "resume"）、file（使用者選的檔案；可能是 undefined）。
  // 回傳：Promise；會改變 state.form[key]、state.files[key] 和畫面。
  // 誰呼叫：第 23 段的 change 事件（用按鈕選檔案）和 drop 事件（拖曳檔案到文字框）。
  async function handleUpload(key, file) {
    // 沒有選檔案（例如打開選檔視窗後按取消）就直接結束。
    if (!file) return;
    // 檢查副檔名和大小，不符合就顯示錯誤並結束
    // ACCEPT.some(...)：只要陣列裡「有任何一個」副檔名符合檔名結尾，就得到 true；前面的 ! 把結果反過來。
    // 「return setFileStatus(...)」：顯示錯誤訊息後立刻結束這個函式（後面的程式不會執行）。
    if (!ACCEPT.some((ext) => file.name.toLowerCase().endsWith(ext))) return setFileStatus(key, t.errType, true);
    // file.size 是檔案大小（位元組），超過 MAX_FILE（10 MB）就顯示錯誤。
    if (file.size > MAX_FILE) return setFileStatus(key, t.errBig, true);
    // 先顯示「正在讀取檔案的文字…」，讓使用者知道程式在處理（大檔案可能要幾秒）。
    setFileStatus(key, t.fileReading, false);
    let text = "";
    // await fileToText(file) 得到 { text, pages }，用 .text 只取文字。讀取出錯時在主控台印出警告，text 維持空字串。
    try { text = (await fileToText(file)).text; } catch (e) { console.warn("file text:", e); }
    // 讀不到任何文字（例如掃描檔），顯示錯誤後結束。
    if (!text) return setFileStatus(key, t.errNoText, true);
    // .trim() 去掉頭尾空白；cur 是文字框原本的內容。
    // 接在原本的文字後面，中間空一行；超過字數上限（ATTACH[key].max）的部分截掉（-2 是那兩個換行）
    const cur = state.form[key].trim();
    // text.slice(0, 數量)：只取前面「數量」個字。數量 = 上限 - 原有字數 - 2；Math.max(0, ...) 避免變成負數。
    const add = text.slice(0, Math.max(0, ATTACH[key].max - cur.length - 2));
    // 三元運算子：原本有字就先加兩個換行（空一行）再接新文字；原本沒字就直接放新文字。
    state.form[key] = (cur ? cur + "\n\n" : "") + add;
    // 記住這次上傳的檔案和加進去的文字（移除檔案時要用到）
    // add 是實際加進文字框的那段文字，移除檔案時 removeUpload() 會用它找出要刪的部分。
    state.files[key] = { name: file.name, size: file.size, text: add };
    // 直接更新畫面上的文字框和字數，不用重畫整頁
    const box = $(key + "Text"), count = $(key + "Count");
    // box.value 是文字框裡的內容；直接指定它，畫面上的文字就會更新。
    if (box) box.value = state.form[key];
    // 樣板字串組出「目前字數 / 上限」，例如 "350 / 8000"。
    if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    // 重畫上傳列：按鈕會變成顯示檔名的小標籤。
    refreshUpload(key);
  }
  // 移除已上傳的檔案時，也把它的文字從文字框拿掉（前提是使用者沒有改過那一段文字，否則就保留不動）。
  // 輸入：key（"jd" 或 "resume"）；回傳：沒有；會改變 state.form、state.files 和畫面。
  // 誰呼叫：使用者按下檔名旁的 × 按鈕（data-action="unfile"，第 23 段的點擊事件）。
  function removeUpload(key) {
    const f = state.files[key];
    // 文字框裡還找得到完整的那段檔案文字，才把它刪掉
    // f && f.text：有上傳過而且有文字；.includes(f.text)：文字框裡還包含完整的那段文字（沒被使用者改過）。
    if (f && f.text && state.form[key].includes(f.text)) {
      // .replace(f.text, "")：第一個參數是一般字串（不是正規表示式）時，只會換掉第一次出現的地方，正好就是我們加進去的那段。
      state.form[key] = state.form[key].replace(f.text, "").trim();
      // 和 handleUpload() 一樣，直接更新文字框和字數。
      const box = $(key + "Text"), count = $(key + "Count");
      if (box) box.value = state.form[key];
      if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    }
    // 不論文字有沒有刪，都把檔案記錄清掉，上傳列會變回「上傳檔案」按鈕。
    state.files[key] = null;
    refreshUpload(key);
  }
  // 處理課堂報告的簡報上傳 → 讀出投影片文字存在 state.slides，之後教授出題時會參考投影片內容。
  // 只接受 .pptx 和 .pdf，最大 30 MB；文字最多保留 6000 字。
  // 輸入：file（使用者選的簡報檔，可能是 undefined）。
  // 回傳：Promise；會改變 state.slides 和簡報上傳區的文字。
  // 誰呼叫：render() 畫好畫面後，替簡報的 <input type="file">（id="slideFile"）登記的 change 事件。
  async function handleSlides(file) {
    // st：顯示簡報檔名或訊息的元素。
    const st = $("slideName");
    // 小工具：在簡報上傳區顯示訊息（bad = 錯誤樣式）
    // show 是箭頭函式，參數 msg 訊息、bad 是否錯誤；先 if (st) 確認元素存在才修改。
    const show = (msg, bad) => { if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); } };
    if (!file) return;
    // /\.(pptx|pdf)$/i 是正規表示式：檔名結尾是 .pptx 或 .pdf（i = 不分大小寫）
    if (!/\.(pptx|pdf)$/i.test(file.name)) return show(t.uploadHint, true);
    // 30 × 1024 × 1024 = 30 MB（簡報通常有圖片，所以上限比履歷的 10 MB 大）。
    if (file.size > 30 * 1024 * 1024) return show(t.errBig, true);
    // 先清掉舊的簡報，顯示「讀取中」
    // 設成 null，讀取中如果失敗，就不會留著上一份簡報的文字。
    state.slides = null;
    show(t.slidesReading, false);
    // r 先給預設值（沒有文字、0 頁），讀取失敗時就維持這個值。
    let r = { text: "", pages: 0 };
    try { r = await fileToText(file); } catch (e) { console.warn("slide text:", e); }
    // 讀不到文字：只顯示提示，AI 之後就只依口頭報告提問。
    if (!r.text) return show(t.slidesFail, true);
    // .slice(0, 6000)：只留前 6000 個字，避免送給 AI 的內容太長。
    state.slides = { name: file.name, pages: r.pages, text: r.text.slice(0, 6000) };
    // 成功：顯示「檔名：已讀出 n 頁的文字…」。
    show(slidesNote(), false);
  }
  // 簡報上傳區的說明文字：已讀到簡報就顯示「檔名：已讀出 n 頁」，否則顯示支援的格式
  // 【slidesNote】輸入：沒有；回傳：字串。誰呼叫：handleSlides() 和設定頁 viewSetup()。
  // 連續兩次 .replace：先把 {name} 換成檔名，再把 {n} 換成頁數。
  const slidesNote = () => (state.slides ? t.slidesRead.replace("{name}", state.slides.name).replace("{n}", state.slides.pages) : t.uploadHint);

  // 兩個小圖示：上傳（往上的箭頭）和檔案
  // 這兩個圖示用單引號 '...' 包起來的一般字串，因為裡面沒有要嵌入的變數。stroke="currentColor" 讓線條跟著文字顏色。
  const uploadIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v4h16v-4"/></svg>';
  const fileIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  // 產生文字框下方「上傳列」的 HTML：
  // 已上傳檔案 → 顯示檔名、大小、移除按鈕（×）和「已把文字放進文字框」的說明；
  // 還沒上傳 → 顯示「上傳檔案」按鈕和支援格式說明。另外放一個隱藏的 <input type="file"> 用來選檔案。
  // 輸入：key（"jd" 或 "resume"）。
  // 回傳：上傳列的 HTML 字串。
  // 誰呼叫：docBox()（第一次畫設定頁時）和 refreshUpload()（上傳或移除檔案後）。
  function uploadRow(key) {
    // f：這個欄位已上傳的檔案資訊；沒有就是 null。
    const f = state.files[key];
    // 下面的 HTML 重點說明：
    //   id="${key}Upl"：例如 "resumeUpl"，refreshUpload() 用它找到這一列再整個換掉。
    //   ${f ? `...` : `...`}：樣板字串裡又放了兩個樣板字串，依 f 有沒有值二選一。
    //   data-action="unfile"／"pick" 和 data-value="${key}"：第 23 段的點擊事件靠這兩個屬性知道要做什麼、對哪個欄位做。
    //   title="檔名"：滑鼠停在檔名上時會顯示完整檔名（檔名太長被截斷時很有用）。
    //   aria-label：× 按鈕沒有文字，所以用它告訴螢幕報讀軟體「移除檔案」。
    //   <input type="file" ... hidden>：真正的選檔元件，但隱藏起來；按「上傳檔案」時由程式幫忙點它。
    //     accept="${ACCEPT.join(",")}" 會變成 ".pdf,.docx,.txt,.md"，讓選檔視窗只顯示這些類型。
    return `
    <div class="upl" id="${key}Upl">
      ${f ? `
        <span class="file-chip">${fileIcon}<span class="fname" title="${esc(f.name)}">${esc(f.name)}</span><span class="muted">${fmtSize(f.size)}</span>
          <button type="button" class="chip-x" data-action="unfile" data-value="${key}" aria-label="${esc(t.removeFile)}">×</button></span>
        <span class="muted" id="${key}Status" role="status">${esc(t.fileSent)}</span>` : `
        <button type="button" class="btn small" data-action="pick" data-value="${key}">${uploadIcon}${esc(t.uploadFile)}</button>
        <span class="muted" id="${key}Status" role="status">${esc(t.fileTypes)}</span>`}
      <input type="file" id="${key}File" data-upload="${key}" accept="${ACCEPT.join(",")}" hidden>
    </div>`;
  }

  // 組出要送給後端 /api/start 的表單資料（FormData）（後端怎麼使用請看 worker/api/start.js）。
  // 輸入：沒有（從 state.form 讀）。
  // 回傳：FormData 物件。FormData 是瀏覽器內建的「表單資料」格式，用 append(名稱, 值) 一欄一欄加入，可以直接當 fetch 的 body 送出。
  // 誰呼叫：fetchQuestions()。
  function buildStartForm() {
    // f 是 state.form 的簡寫；fd 是新建立、空的 FormData 物件。
    const f = state.form, fd = new FormData();
    // 一律用英文版的職缺清單，讓後端收到的名稱不會因介面語言而不同
    // I18N.en.tracks[f.track] 是 [領域名稱, 職缺陣列]，[1] 取出職缺陣列。
    const jobs = I18N.en.tracks[f.track][1];
    // 下面每一行 fd.append("名稱", 值) 加入一個欄位；後端用同樣的名稱讀出值。
    fd.append("mode", state.mode);                      // 模式："interview"（面試）| "present"（報告）
    fd.append("track", I18N.en.tracks[f.track][0]);     // 領域的英文名稱，不論介面語言都一樣
    // 職缺英文名稱；選「其他」時（編號超出清單）送 "other"
    // 三元運算子：f.job 小於職缺數量 → 送該職缺的英文名稱；否則（選了最後面的「其他」）→ 送 "other"。
    fd.append("job", f.job < jobs.length ? jobs[f.job] : "other");
    // lang：練習語言（設定頁沒選就跟介面語言），和 practiceLang() 的規則一樣。
    const lang = f.speakLang || state.lang;
    // shown：用練習語言寫的同一個領域的職缺清單。
    const shown = I18N[lang].tracks[f.track][1];
    // 同樣的判斷：選「其他」時送空字串，讓 AI 依職缺說明出題。
    fd.append("job_label", f.job < shown.length ? shown[f.job] : "");   // 用練習語言寫的職缺名稱（讓 AI 提問時使用）
    fd.append("lang", lang);                            // "zh" | "en"：題目、追問所用的語言
    // jd_text 職缺說明、resume_text 履歷，都是文字框裡的內容。
    fd.append("jd_text", f.jd);           // 上傳的檔案已經轉成文字放在這些文字框裡，所以只送文字
    fd.append("resume_text", f.resume);
    // 回傳組好的表單資料，交給 fetch() 送出。
    return fd;
  }
  // window 是瀏覽器的全域物件；這樣在主控台輸入 buildStartForm() 就能呼叫（平常 IIFE 裡的函式外面是叫不到的）。
  window.buildStartForm = buildStartForm;  // 掛到 window 上，方便隊友在瀏覽器的開發者主控台（console）檢查送出的內容

  // 產生「應徵職缺」下拉選單的選項：目前領域的職缺，最後加上「其他」
  // 輸入：沒有；回傳：一串 <option> 標籤的 HTML 字串。
  // 誰呼叫：設定頁 viewSetup()，以及使用者換了「應徵領域」時（第 23 段的 change 事件會更新職缺下拉選單）。
  function jobOptions() {
    // f 是 state.form 的簡寫；t.tracks[f.track][1] 是目前語言、目前領域的職缺陣列。
    const f = state.form;
    // .concat(t.otherJob)：把「其他」接到職缺陣列最後面，得到新陣列（不會改到原本的陣列）。
    // .map((j, i) => ...)：每個職缺 j 變成一個 <option>，value 是它的編號 i；如果是目前選的（i === f.job），加上 selected 屬性。
    // .join("")：接成一整段 HTML。
    return t.tracks[f.track][1].concat(t.otherJob)
      .map((j, i) => `<option value="${i}"${i === f.job ? " selected" : ""}>${esc(j)}</option>`).join("");
  }

  // ==================== 8. 設定頁（#setup）====================
  // 四個分析項目的圖示名稱（順序對應 t.sensors：表情、臉部朝向、心率、語音）
  // 這些名稱同樣會交給 icon() 變成 SVG 圖示。
  const SENSOR_ICONS = ["smile", "eye", "heart", "mic"];
  // 幾個 SVG 小圖示：打勾、箭頭、鎖頭（隱私說明用）
  // 三個圖示都是單引號字串（不需要嵌入變數）；path 的 d 屬性用 M（移到）、L／l（畫直線）描述形狀，rect 是長方形。
  const checkIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const arrowIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const lockIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

  // ----- 履歷和職缺說明：兩個並排的文字框，各自有自己的上傳按鈕 -----
  // 每個文字框的設定：label 標題、ph 提示文字（用函式，切換語言時才會拿到新語言）、max 字數上限
  // ATTACH 的鍵就是欄位代號 "resume"、"jd"，和 state.form、state.files 用的一樣，所以可以寫 ATTACH[key]。
  // 為什麼 label 和 ph 寫成函式 () => t.resume？因為 t 會在切換語言時被換掉；
  // 如果直接寫 label: t.resume，存的會是「建立這個物件那一刻」的文字，之後就不會跟著換語言。
  // max 字數上限：履歷 8000 字、職缺說明 6000 字。
  const ATTACH = {
    // resume 和 jd 這兩個屬性的值又各是一個物件（物件裡放物件）。
    resume: { label: () => t.resume, ph: () => t.resumePh, max: 8000 },
    jd: { label: () => t.jd, ph: () => t.jdPh, max: 6000 },
  };
  // 產生一個文字框區塊的 HTML：標題、文字框（data-drop 表示可以把檔案拖曳進來）、上傳列、字數統計
  // 【docBox】
  // 輸入：key（"resume" 或 "jd"）。
  // 回傳：一個文字框區塊的 HTML 字串。
  // 誰呼叫：設定頁 viewSetup()。
  const docBox = (key) => {
    // c：這個欄位的設定（label、ph、max）。
    const c = ATTACH[key];
    // HTML 重點：
    //   <label for="resumeText">：for 對應 textarea 的 id，點標題文字時游標會跳進文字框。
    //   data-field="${key}"：第 23 段的 input 事件用它知道要把內容存到 state.form 的哪一欄。
    //   maxlength：瀏覽器本身就不讓使用者打超過上限的字。
    //   c.label()、c.ph()：要加 ( ) 呼叫函式，才會拿到目前語言的文字。
    //   ${esc(state.form[key])}：把 state 裡存的內容放回文字框，切換語言重畫時使用者打的字才不會不見。
    //   id="${key}Count"：字數統計，打字時只更新這幾個字。
    return `
      <div class="field doc">
        <label for="${key}Text">${esc(c.label())}</label>
        <div class="compose">
          <textarea id="${key}Text" data-field="${key}" data-drop maxlength="${c.max}" placeholder="${esc(c.ph())}">${esc(state.form[key])}</textarea>
          <div class="compose-bar">${uploadRow(key)}<span class="count" id="${key}Count">${state.form[key].length} / ${c.max}</span></div>
        </div>
      </div>`;
  };

  // 右側摘要卡片裡的「準備清單」：填好履歷／職缺說明後，該項目會打勾。
  // 履歷是必填（沒填顯示 todo），職缺說明是選填（opt），鏡頭麥克風和耳機只是提醒（info）。
  // 輸入：沒有；回傳：清單的 HTML 字串。
  // 誰呼叫：設定頁 viewSetup() 和 refreshReady()。
  function readyList() {
    // 產生清單中的一列：state_ 是狀態樣式（ok / todo / opt / info），label 名稱，note 右邊的小字
    // 參數取名 state_（後面多一條底線）是為了不和外面的 state 物件同名，避免混淆。
    const row = (state_, label, note) =>
      `<li class="ready-item ${state_}"><span class="ready-ic" aria-hidden="true">${state_ === "ok" ? checkIcon : ""}</span><span>${esc(label)}</span>${note ? `<span class="ready-note">${esc(note)}</span>` : ""}</li>`;
    // 某一欄有沒有內容：有上傳檔案，或文字框裡有字（去掉空白後）
    // state.files[k] 有值，或者 state.form[k].trim() 不是空字串，就算「有」；!! 轉成 true / false。
    const has = (k) => !!(state.files[k] || state.form[k].trim());
    // 四列：履歷（有→ok 打勾、沒有→todo 待辦）、職缺說明（有→ok、沒有→opt 選填）、鏡頭麥克風提醒、耳機提醒。
    // 每一列都呼叫上面的 row(...)，用三元運算子決定樣式和右邊的小字。
    return `<span class="ready-h">${esc(t.ready)}</span><ul>
      ${row(has("resume") ? "ok" : "todo", t.resume, has("resume") ? t.readyYes : t.readyNo)}
      ${row(has("jd") ? "ok" : "opt", t.jd, has("jd") ? t.readyYes : t.readyNo)}
      ${row("info", t.readyCam, "")}
      ${row("info", t.readyPhones, "")}
    </ul>`;
  }
  // 只重畫準備清單（使用者打字或上傳時呼叫），不用重畫整個設定頁
  // 輸入：沒有；回傳：沒有；會更新 id="readyList" 元素裡的 HTML。
  // 誰呼叫：refreshUpload()，以及使用者在履歷／職缺說明文字框打字時（第 23 段的 input 事件）。
  function refreshReady() {
    // el：準備清單外面那個 <div id="readyList"> 元素；不在設定頁時是 null。
    const el = $("readyList");
    // el 存在（目前在設定頁）才更新；innerHTML 會把元素裡面的內容整個換成新的 HTML。
    if (el) el.innerHTML = readyList();
  }

  // =====================================================================
  // 【本段內容總覽】（app.js 中段）
  // 1. viewSetup / viewInterview / viewPresent：設定頁、面試頁、課堂報告頁的畫面（產生 HTML 字串）。
  // 2. 練習紀錄：startRecording / recordTick / saveRun / stopRecording，每秒記一筆心率、表情等資料。
  // 3. 報告模型與圖表：sampleModel / realModel / chartDefs / mixWindows / drawChart / showAt …，把紀錄整理成圖表。
  // 4. viewReport 與 aiReport：回饋報告頁，並向後端 /api/report 取得 AI 逐題回饋。
  // 5. render / onRouteChange：依網址 # 畫出頁面、換頁時開關各種功能。
  // 6. 鏡頭與表情分析的載入：openCamera / stopCamera / loadExpression / startExpression / tickExpression。
  // （簡報 .pptx / .pdf 的讀取 handleSlides() 不在這一段，在前面「上傳檔案」的區段。）
  // =====================================================================
  // 【這一段在做什麼】這一大段是「畫面產生器」：設定頁、面試頁、報告頁各有一個 viewXxx() 函式，
  // 負責把目前的資料組成一大串 HTML 文字。真正把 HTML 放到網頁上的是後面的 render()。
  // 設定頁（#setup）的畫面。左邊：模式切換分頁 + 主要表單；右邊：分析項目、隱私說明、準備清單、開始按鈕。
  // 面試模式顯示「領域／職缺下拉選單 + 履歷、職缺說明文字框 + 放鬆音樂選項」；
  // 報告模式顯示「課程主題 + 上傳簡報 + 報告後提問數」。兩種模式都可以選練習語言。
  // 【函式小教室】「函式（function）」= 一段有名字、可以重複使用的程式。寫 viewSetup() 就會執行下面大括號 { } 裡的內容。
  // 輸入：沒有參數；直接讀全域的 state（整個網站目前的狀態）和 t（目前語言的文字表，例如 t.title 是標題）。
  // 回傳：一整串設定頁的 HTML 文字（字串）。它自己不會改畫面，只負責「產生」。
  // 誰呼叫：render() 發現網址是 #setup 時呼叫它，再把回傳的 HTML 放進 #app 容器裡。
  function viewSetup() {
    // 【變數小教室】「變數」= 有名字、用來裝資料的盒子。const 表示這個盒子裝好之後就不能再換成別的值（常數）。
    // state.mode 是目前選的模式："interview"（面試）或 "present"（報告）。
    // === 是「完全相等」的比較，結果只會是 true（是）或 false（不是）。
    // isI：是否為面試模式
    const isI = state.mode === "interview";
    // f 是 state.form 的簡寫，少打很多字。
    // 【物件小教室】「物件（object）」= 用 { 名稱: 值, ... } 把很多相關資料包在一起，
    // 例如 state.form.track（選的領域編號）、state.form.job（選的職缺編號）。用「.」取出裡面的某一項。
    const f = state.form;
    // lang：練習時要說的語言。|| 的意思是「左邊沒有值（空的或 undefined）就改用右邊」：
    // 使用者沒特別選練習語言時，就和網頁介面的語言 state.lang 一樣。
    const lang = f.speakLang || state.lang;
    // 這裡用的是「箭頭函式」：(參數們) => 結果，是寫小函式的簡短寫法，=> 後面的東西就是回傳值。
    // 參數：action = 按下按鈕時要做的動作名稱（放進 data-action 屬性）、items = 選項陣列、
    // current = 目前選中的值、labelId = 這排按鈕的標題元素 id（讓螢幕閱讀器知道這排按鈕叫什麼）。
    // 【陣列小教室】「陣列（array）」= 用 [ ] 裝的一串有順序的資料，例如 [[2, 2], [3, 3], [4, 4]]，第一項的編號是 0。
    // items.map(...)：陣列的 map 方法，會把「每一項」都轉換成新的東西（這裡是一顆 <button> 的 HTML），得到一個新陣列；
    // .join("") 再把新陣列裡的所有字串直接接成一整串（中間不加任何分隔）。
    // ([v, n]) => ... 叫做「解構」：把每一項 [值, 顯示文字] 直接拆成 v 和 n 兩個變數。
    // 用反引號（鍵盤左上角 Esc 下面那個鍵）包起來的字串叫「樣板字串」，裡面的 ${...} 會被換成算出來的值，很適合拿來組 HTML。
    // aria-checked="${v === current}"：選中的那顆會變成 "true"，其他是 "false"，螢幕閱讀器就知道哪一個被選了。
    // 誰會處理這些按鈕被按下？檔案最後面的 click「事件」處理程式，它讀 data-action 和 data-value 決定要做什麼。
    // 小工具：產生一排「分段選擇按鈕」（像單選題），items 是 [值, 顯示文字] 的清單，current 是目前選的值
    const seg = (action, items, current, labelId) =>
      `<div class="seg-pick" role="radiogroup" aria-labelledby="${labelId}">${items.map(([v, n]) =>
        `<button type="button" role="radio" aria-checked="${v === current}" data-action="${action}" data-value="${v}">${n}</button>`).join("")}</div>`;
    // 小工具：產生最上面的模式分頁按鈕（圖示、標題、說明，選中時有打勾）
    // 參數：value = 模式值（"interview" 或 "present"）、icon = 圖示的 SVG 文字、title = 標題、desc = 小字說明。
    // 回傳：一顆模式分頁 <button> 的 HTML 字串。誰呼叫：下面 viewSetup() 的 return 裡用了兩次（面試、報告各一顆）。
    const modeTab = (value, icon, title, desc) => {
      // on：這顆分頁是不是目前選中的模式（true / false）。
      const on = state.mode === value;
      // ${on ? " on" : ""} 是「三元運算子」，格式是「條件 ? 成立時的值 : 不成立時的值」，等於一個很短的 if/else。
      // 選中時 class 會多一個 on，CSS 就把它畫成「選中」的樣子。
      // esc() 會把 < > & " 這些特殊符號換成安全的寫法，避免文字被瀏覽器當成 HTML 程式碼執行（防止 XSS 攻擊）。
      // checkIcon 是打勾圖示的 SVG 文字（定義在檔案前段），平常用 CSS 藏起來，選中時才顯示。
      return `<button type="button" class="mode-tab${on ? " on" : ""}" role="radio" aria-checked="${on}" data-action="mode" data-value="${value}">
        <span class="mt-ic">${icon}</span>
        <span class="mt-txt"><b>${esc(title)}</b><small>${esc(desc)}</small></span>
        <span class="mt-check" aria-hidden="true">${checkIcon}</span>
      </button>`;
    };
    // 下面回傳整個設定頁的 HTML。從 return 後面的反引號開始，到最後一個反引號加分號為止，中間「全部」都是字串內容，
    // 所以不能在裡面寫註解，不然註解會變成畫面上的文字。這裡改在外面說明結構（由外到內）：
    // ・.wrap.setup：整頁外框。
    // ・.setup-head：大標題 t.title 和一段引言 t.lede。
    // ・.setup-grid：分成左右兩欄。
    //   左欄 .setup-left：
    //    - .mode-tabs：兩顆模式分頁（面試／報告），用上面的 modeTab() 產生；第二個參數是一段直接寫在這裡的 SVG 圖示。
    //    - section.setup-main：主要表單。用 ${isI ? 面試用的HTML : 報告用的HTML} 這個三元運算子，依模式放不同欄位：
    //      面試：「領域」下拉選單（t.tracks.map 為每個領域產生一個 <option>，i === f.track 的那個加上 selected 代表已選）、
    //            「職缺」下拉選單（選項由 jobOptions() 產生）、履歷與職缺說明兩個文件框 docBox("resume")、docBox("jd")、可上傳的檔案類型說明。
    //      報告：課程主題輸入框、上傳簡報的區塊、「報告後提問數」的分段按鈕（2／3／4 題，用 seg() 產生）。
    //            上傳區塊裡真正的選檔元件是 <input type="file" id="slideFile" accept=".pptx,.pdf" hidden>：
    //            accept 限制只能選 .pptx 或 .pdf；hidden 把它藏起來，改成按 <label for="slideFile"> 這顆好看的按鈕就會打開選檔視窗。
    //            選好檔案後的處理寫在 render() 裡（呼叫 handleSlides()）。#slideName 顯示檔名或提示（slidesNote()）。
    //    - .setup-opts：練習語言（中文／English）分段按鈕；面試模式多一個「放鬆音樂」勾選框（f.relax 為 true 時加上 checked）。
    //   右欄 aside.setup-side：
    //    - 「分析項目」小晶片：t.sensors.map 每一項 [名稱, 說明] 產生一個，配上 SENSOR_ICONS[i] 這個圖示；滑鼠移上去（title）看說明。
    //    - 隱私說明：短句，滑鼠移上去可看完整說明。
    //    - 面試模式才有：準備清單 #readyList（readyList() 產生，檢查履歷、職缺等是否準備好）。
    //    - 開始按鈕：面試是 <button data-action="start">（按下後由 click 事件處理）；報告是直接連到 #present 的 <a> 連結。
    // ・.demo-flag：最下面的「這是示範版」說明文字。
    // 有 data-field="..." 的欄位：使用者一修改，別的區段的「事件」處理程式就會把新值存回 state.form 裡同名的欄位。
    // 【事件小教室】「事件（event）」= 瀏覽器發生的事情，例如點擊（click）、輸入（input）、選檔（change）。程式可以「監聽」事件，事件發生時就執行指定的函式。
    return `
    <div class="wrap setup">
      <div class="setup-head"><div><h1 class="setup-title">${esc(t.title)}</h1><p class="setup-lede">${esc(t.lede)}</p></div></div>
      <div class="setup-grid">
        <div class="setup-left">
          <div class="mode-tabs" role="radiogroup" aria-label="${esc(t.modeLabel)}">
            ${modeTab("interview", '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 19c0-3 2.2-5 5-5s5 2 5 5"/><path d="M14 18.5c.3-2.3 1.6-3.8 3.5-3.8 1.9 0 3.2 1.5 3.5 3.8"/></svg>', t.interview, t.modeShortI)}
            ${modeTab("present", '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8M7 12l3-3 2 2 4-4"/></svg>', t.present, t.modeShortP)}
          </div>
          <section class="card setup-main">
            ${isI ? `
              <div class="grid2">
                <label class="field">${esc(t.track)}<select data-field="track">${t.tracks.map((tr, i) => `<option value="${i}"${i === f.track ? " selected" : ""}>${esc(tr[0])}</option>`).join("")}</select></label>
                <label class="field">${esc(t.job)}<select data-field="job" id="jobSel">${jobOptions()}</select></label>
              </div>
              <div class="docs">${docBox("resume")}${docBox("jd")}</div>
              <span class="note doc-note">${esc(t.fileTypes)}</span>
            ` : `
              <label class="field">${esc(t.course)}<input placeholder="${esc(t.coursePh)}" data-field="course" value="${esc(state.form.course || "")}"></label>
              <div class="drop">
                <label class="btn small" for="slideFile">${uploadIcon}${esc(t.upload)}</label>
                <input type="file" id="slideFile" accept=".pptx,.pdf" hidden>
                <span class="muted" id="slideName" role="status">${esc(slidesNote())}</span>
              </div>
              <div class="field"><span id="qcountLabel">${esc(t.qcount)}</span>${seg("qcount", [[2, 2], [3, 3], [4, 4]], f.qcount, "qcountLabel")}</div>
            `}
            <div class="setup-opts">
              <div class="field"><span id="speakLangLabel">${esc(t.speakLang)}</span>${seg("speakLang", [["zh", "中文"], ["en", "English"]], lang, "speakLangLabel")}</div>
              ${isI ? `<label class="check"><input type="checkbox" data-field="relax"${f.relax ? " checked" : ""}><span>${esc(t.relaxOpt)}</span></label>` : ""}
            </div>
          </section>
        </div>
        <aside class="card setup-side">
          <div class="field">
            <span>${esc(t.analysis)}</span>
            <div class="chips sensor-chips">${t.sensors.map((x, i) => `<span class="sensor-chip" title="${esc(x[1])}">${icon(SENSOR_ICONS[i], 15)}${esc(x[0])}</span>`).join("")}</div>
          </div>
          <p class="privacy privacy-short" title="${esc(t.privacy)}">${lockIcon}<span>${esc(t.local)}</span></p>
          ${isI ? `<div class="ready" id="readyList">${readyList()}</div>` : ""}
          ${isI ? `<button type="button" class="btn primary big start-btn" data-action="start"><span class="start-label">${esc(t.startI)}</span>${arrowIcon}</button>`
                : `<a class="btn primary big start-btn" href="#present"><span class="start-label">${esc(t.startP)}</span>${arrowIcon}</a>`}
        </aside>
      </div>
      <p class="demo-flag">${esc(t.demo)}</p>
    </div>`;
  }

  // ==================== 面試頁（#interview）====================
  // 等候室卡片：面試或報告開始前，量大約 30 秒的平靜心率。
  // 有進度條（restBar）、剩餘秒數（restLeft）和「跳過」按鈕；數值由 paintRest() 更新。
  // 這張卡片在面試頁和報告頁都會用到，所以抽出來寫成共用的小函式。
  // restCard 是一個「沒有參數、回傳 HTML 字串」的箭頭函式：() => 後面直接接樣板字串，就代表回傳這串文字。
  // 誰呼叫：viewInterview() 和 viewPresent() 在 HR.status === "rest"（正在等候室量平靜心率）時呼叫。
  // HTML 內容：標題、說明、進度條（#restBar，一開始寬度 0%）、剩餘秒數文字（#restLeft）、「跳過」按鈕（data-action="skipRest"）。
  // role="status" 告訴螢幕閱讀器「這一塊的內容會變動」，有變化時要唸給使用者聽（無障礙設計）。
  const restCard = () => `
    <div class="card stack rest" role="status">
      <b>${esc(t.restTitle)}</b><p class="note">${esc(t.restBody)}</p>
      <div class="meter"><div id="restBar" style="width:0%"></div></div>
      <span class="muted" id="restLeft" style="font-size:13px"></span>
      <div><button type="button" class="btn small" data-action="skipRest">${esc(t.restSkip)}</button></div>
    </div>`;

  // 面試頁（#interview）的畫面。
  // 上方：題目進度（五個步驟小標籤）。左邊：AI 面試官頭像 + 使用者鏡頭、目前題目、作答區塊。
  // 右邊：依狀態顯示「等候室」、「緊張提示」或「音樂播放中」卡片，下面是即時分析（四個小卡 + 綜合緊張程度條）。
  // 最下面是「結束並看報告」按鈕。
  // 輸入：沒有參數；讀 state、HR（心率狀態物件）、t（文字表）、musicSec（音樂已播放秒數）等全域資料。
  // 回傳：整個面試頁的 HTML 字串。誰呼叫：render() 在網址是 #interview 時呼叫。
  // 注意：這裡只產生「骨架」。即時數值（心率、表情…）之後是由 paintHr()、paintExprTile() 等函式直接修改 DOM 來更新，不用整頁重畫。
  // 「DOM」= 瀏覽器把 HTML 變成的一棵「元素樹」，程式可以用 id 找到某個元素，再改它的文字或樣式。
  function viewInterview() {
    // 目前要顯示的題目
    // currentQuestion() 回傳目前題目的物件，裡面有 stage（第幾關，從 1 開始）、tag（題目類別）、text（題目文字）。
    const cq = currentQuestion();
    // 右側上方的卡片：量平靜心率中 → 等候室；panel 是 alert → 緊張提示（有心率資料時顯示高出幾 %）；
    // panel 是 music → 閉環音樂播放卡片（模式、音源、音量滑桿、已播放時間、停止按鈕）；都不是 → 空白
    // 這是「連續的三元運算子」：A ? 甲 : B ? 乙 : C ? 丙 : 丁。由上往下檢查，第一個成立的條件決定結果，就像 if / else if / else。
    // ・HR.status === "rest" → 等候室卡片 restCard()。
    // ・state.panel === "alert" → 緊張提示卡：HR.alertPct 有值時，把文字裡的 {pct} 換成「心率比平靜時高出幾 %」，沒有值就用一般說明；
    //   兩顆按鈕：「聽音樂」（data-action="music"）和「繼續作答」（data-action="dismiss"）。
    // ・state.panel === "music" → 音樂卡片：.eq 是會跳動的等化器小動畫（四個 <i> 由 CSS 做動畫）；
    //   #musicMode、#musicSrc 一開始顯示「…」，之後由 paintMusic() 填入真正的模式和音源；
    //   音量滑桿 <input type="range"> 範圍 0～100，目前值是 state.volume；#musicTime 顯示已播放時間，fmt() 把秒數轉成「分:秒」。
    // ・都不是 → 空字串 ""，右上方就什麼都不顯示。
    const side =
      HR.status === "rest" ? restCard() :
      state.panel === "alert" ? `
        <div class="alert" role="status">
          <b>${esc(t.alertTitle)}</b><p>${esc(HR.alertPct ? t.alertBodyHr.replace("{pct}", HR.alertPct) : t.alertBody)}</p>
          <div class="acts"><button type="button" class="btn warn small" data-action="music">${esc(t.listen)}</button><button type="button" class="btn small" data-action="dismiss">${esc(t.keepGoing)}</button></div>
        </div>` :
      state.panel === "music" ? `
        <div class="music" role="status">
          <div class="music-head"><span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span><b>${esc(t.musicTitle)}</b></div>
          <p>${esc(t.musicBody)}</p>
          <div class="kv"><span class="muted">${esc(t.musicMode)}</span><b id="musicMode">…</b></div>
          <div class="kv"><span class="muted">${esc(t.musicSrc)}</span><span id="musicSrc">…</span></div>
          <div class="music-row">
            <label class="vol">${esc(t.volume)}<input type="range" min="0" max="100" value="${state.volume}" data-field="volume"></label>
            <span id="musicTime">${esc(t.musicElapsed)} ${fmt(musicSec)}</span>
          </div>
          <div><button type="button" class="btn small" data-action="dismiss">${esc(t.stopMusic)}</button></div>
        </div>` :
      "";
    // 進度標籤：已經過的題目標成 done、目前這題標成 now。
    // 即時分析的四個小卡分別有 id：mEye（臉部朝向）、mExpr（表情）、mHr（心率）、mPace（語速），之後由程式更新數值。
    // 組出整頁 HTML（同樣是一大段樣板字串，說明寫在這裡）：
    // ・.page-head 的 .pills：題目進度標籤。t.steps 是五個步驟名稱的陣列；map((s, i) => ...) 裡 s 是名稱、i 是索引（從 0 算）。
    //   i < cq.stage - 1 → 已經過的題目（done）；i === cq.stage - 1 → 目前這題（now）；其他不加。這是巢狀的三元運算子。
    //   畫面上顯示 i + 1（換回從 1 開始的編號）再加上步驟名稱。
    // ・左欄 .col-main：.call 區塊放 AI 面試官頭像（interviewerBlock()）和自己的鏡頭畫面（camBlock(false)）；
    //   下面的卡片是題目（「AI」頭像 + 題目類別 + 題目文字）和作答區（answerBlock()）。
    // ・右欄 .col-side：先放上面算好的 side 卡片，再放「即時分析」卡片。
    //   t.metrics 每一項是 [名稱, 預設值, 說明, 是否警告]。
    //   ["mEye", "mExpr", "mHr", "mPace"][i] 是「先寫一個陣列、再立刻取出第 i 項」的寫法，用來幫第 i 張小卡加上 id；
    //   取不到（i 超過 3）時是 undefined，三元運算子就回傳空字串，不加 id。m[3] 為真時數值加上 warn 樣式（橘色）。
    // ・綜合緊張程度：文字 #tenseLvl（先顯示「—」）和進度條 #tenseBar（預設寬度 4%，只露一小段，讓使用者知道這裡有一條量表）。
    // ・最下面：「結束並看報告」連結，點了網址會變成 #report。
    return `
    <div class="wrap" style="padding-top:24px">
      <div class="page-head">
        <div class="pills">${t.steps.map((s, i) => `<span class="pill ${i < cq.stage - 1 ? "done" : i === cq.stage - 1 ? "now" : ""}">${i + 1} ${esc(s)}</span>`).join("")}</div>
      </div>
      <div class="row">
        <section class="col-main">
          <div class="call">${interviewerBlock()}<div>${camBlock(false)}</div></div>
          <div class="card stack">
            <div class="ask"><span class="avatar">AI</span><div><span class="muted">${esc(cq.tag)}</span><p>${esc(cq.text)}</p></div></div>
            ${answerBlock()}
          </div>
        </section>
        <aside class="col-side">
          ${side}
          <div class="card stack">
            <h2 style="font-size:15px">${esc(t.liveTitle)}</h2>
            <div class="grid2" style="gap:10px">
              ${t.metrics.map((m, i) => `<div class="metric"${["mEye", "mExpr", "mHr", "mPace"][i] ? ` id="${["mEye", "mExpr", "mHr", "mPace"][i]}"` : ""}><span class="muted">${esc(m[0])}</span><span class="v ${m[3] ? "warn" : ""}">${esc(m[1])}</span><span class="muted sub" style="font-size:12px">${esc(m[2])}</span></div>`).join("")}
            </div>
            <div class="stack" style="gap:6px">
              <div style="display:flex;justify-content:space-between;font-size:13px"><span class="muted">${esc(t.tension)}</span><b id="tenseLvl" style="color:var(--ink-2)">—</b></div>
              <div class="meter"><div id="tenseBar" style="width:4%"></div></div>
              <span class="muted" style="font-size:12px">${esc(t.tensionNote)}</span>
            </div>
          </div>
        </aside>
      </div>
      <div class="end-row"><a class="btn primary" href="#report">${esc(t.end)}</a></div>
      <p class="demo-flag">${esc(t.demo)}</p>
    </div>`;
  }

  // ==================== 課堂報告頁（#present）====================
  // 課堂報告頁的畫面，分成兩個階段（talk = 報告中、qa = 教授提問）：
  // talk 階段：上方是「投影片」樣式的卡片（課程主題、提示、已報告時間）。
  //   如果還在暖身（PRES.warm === "ask"），下面先問「你們是第幾組？」並顯示作答區；
  //   暖身完就顯示「AI 正在聆聽」說明、報告逐字稿，以及「我講完了，開始提問」按鈕（教授出題中時按鈕會停用）。
  // qa 階段：教授頭像 + 問題清單（目前這題會標示 on）+「重新報告」按鈕，下面是作答區。
  // 右側：等候室卡片（量平靜心率時）、小鏡頭畫面、即時分析（眼神接觸、表情、語速、心率）。
  // （PRES.warm 是暖身狀態，ANS.mode 是作答狀態，這兩個物件定義在後面語音／作答的區段。）
  // 輸入：沒有參數（讀 state、PRES、ANS、HR、seconds 等全域變數）。
  // 回傳：整個報告頁的 HTML 字串。誰呼叫：render() 在網址是 #present 時呼叫。
  function viewPresent() {
    // talk：是否在報告階段
    // state.phase 是目前階段："talk"（報告中）或 "qa"（教授問答）；換到報告頁時，onRouteChange() 會先設成 "talk"。
    const talk = state.phase === "talk";
    // 組出報告頁 HTML。左欄最外層用 ${talk ? 報告階段的HTML : 問答階段的HTML} 決定內容：
    // ・上方 .pills：兩個階段標籤，talk 時第 1 個是 now；問答時第 1 個變 done、第 2 個變 now。
    // 報告階段：
    // ・.slide：模仿投影片的畫面，大字是課程主題（沒填就顯示「課堂報告」）；#timer 是已報告時間，
    //   每秒由 onRouteChange() 裡的 setInterval 計時器更新；fmt(seconds) 把秒數變成「分:秒」。
    // ・再一層三元運算子：PRES.warm === "ask"（暖身中，問「你們是第幾組？」）→ 顯示暖身題和作答區；
    //   否則 → 顯示「AI 正在聆聽」說明、逐字稿框 transcriptBox()、提示文字 #txNote，以及「我講完了，開始提問」按鈕（data-action="toQa"）。
    //   ANS.mode === "thinking"（AI 正在出題）時，按鈕加上 disabled（不能按），文字也改成「出題中」。
    // 問答階段：
    // ・.call：教授頭像 + 題目清單卡片。標題裡的 {n} 換成題數：有 state.session 就用實際題數，還沒有就先顯示 3。
    // ・題目清單：state.session 還不存在時改用空陣列 []，這樣 map 也不會出錯；目前這題（i === state.session.idx）加上 on 樣式。
    // ・「重新報告」按鈕（data-action="toTalk"），下方是作答區 answerBlock()。
    // 右欄：等候室卡片（只在量平靜心率時出現）、小鏡頭 camBlock(true)、即時分析四列（id 依序是 pEye、pExpr、pPace、pHr，之後由程式填數值）。
    return `
    <div class="wrap" style="padding-top:24px">
      <div class="page-head">
        <div class="pills"><span class="pill ${talk ? "now" : "done"}">1 ${esc(t.phase1)}</span><span class="pill ${talk ? "" : "now"}">2 ${esc(t.phase2)}</span></div>
      </div>
      <div class="row">
        <section class="col-main">
          ${talk ? `
            <div class="slide">
              <div class="slide-body"><small>${esc(t.presentSub)}</small><strong>${esc(state.form.course || t.present)}</strong><span>${esc(t.presHint)}</span></div>
              <div class="slide-foot"><span class="muted" style="font-size:14px">${esc(t.elapsed)} <span id="timer">${fmt(seconds)}</span></span></div>
            </div>
            ${PRES.warm === "ask" ? `<div class="card stack">
              <div class="ask"><span class="avatar">AI</span><div><span class="muted">${esc(t.warmTag)}</span><p>${esc(t.warmAskP)}</p></div></div>
              ${answerBlock()}
            </div>` : `<div class="card stack">
              <div><b style="font-size:16px">${esc(t.listenTitle)}</b><p class="note" style="font-size:14px;color:var(--ink-2)">${esc(t.listenBody)}</p></div>
              ${transcriptBox(t.presTx)}
              <p class="note tx-note" id="txNote" role="status"></p>
              <div class="acts"><button type="button" class="btn dark" data-action="toQa"${ANS.mode === "thinking" ? " disabled" : ""}>${esc(ANS.mode === "thinking" ? t.presMaking : t.presDone)}</button></div>
            </div>`}` : `
            <div class="call">${interviewerBlock()}<div class="card stack" style="gap:10px">
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px"><b style="font-size:16px">${esc(t.qaTitleN.replace("{n}", state.session ? state.session.questions.length : 3))}</b><button type="button" class="btn small" data-action="toTalk">${esc(t.redo)}</button></div>
              ${(state.session ? state.session.questions : []).map((q, i) => `<div class="q ${i === state.session.idx ? "on" : ""}"><span class="muted">${esc(t.qLabel.replace("{n}", i + 1))}</span><span>${esc(q.text)}</span></div>`).join("")}
            </div></div>
            <div class="card stack">${answerBlock()}</div>`}
        </section>
        <aside class="col-side">
          ${HR.status === "rest" ? restCard() : ""}
          ${camBlock(true)}
          <div class="card stack" style="gap:12px">
            <h2 style="font-size:15px">${esc(t.liveTitle)}</h2>
            ${t.pMetrics.map((m, i) => `<div class="kv"><span style="color:var(--ink-2)">${esc(m[0])}</span><b id="${["pEye", "pExpr", "pPace", "pHr"][i]}">${esc(m[1])}</b></div>`).join("")}
            <p class="note" style="font-size:12px">${esc(t.pNote)}</p>
          </div>
        </aside>
      </div>
      <div class="end-row"><a class="btn primary" href="#report">${esc(t.end)}</a></div>
      <p class="demo-flag">${esc(t.demo)}</p>
    </div>`;
  }

  // ==================== 9. 報告資料 ====================
  // 範例資料：從首頁「看範例報告」打開時顯示，或在還沒有任何練習紀錄時顯示。
  // 每 30 秒一個資料點。PHASE = 每個資料點當時是第幾題。
  // music = 背景播放放鬆音樂的資料點範圍 [開始, 結束]（音樂播放時面試照常進行）。
  // SERIES 是一個物件，裡面的 tension、hr 都是陣列，陣列的每一項代表一個 30 秒的時間點。
  // 13 個點 × 30 秒 = 6 分 30 秒的範例練習。這些數字是設計好的「示範假資料」，不是真的量測結果。
  const SERIES = {
    // 資料點的間隔（秒）
    stepSec: 30,
    // 第 5、6 點（索引 4、5，約第 2～3 分鐘）故意設計成高峰 72、88，示範「被問到難題時突然很緊張」。
    // 綜合緊張程度 0–100
    tension: [30, 34, 40, 46, 72, 88, 80, 62, 52, 48, 49, 52, 50],
    // 心率 bpm
    hr: [80, 82, 85, 88, 95, 98, 95, 91, 88, 86, 87, 88, 87],
    // music: [6, 10] 表示索引 6～10 的點（約 3:00～5:30）有播放音樂；剛好接在緊張高峰之後，示範「播了音樂慢慢放鬆」。
    music: [6, 10]
  };
  // PHASE：13 個點各屬於第幾題（1～5）。例如前兩個點（0～1 分鐘）屬於第 1 題。長度要和 SERIES 的陣列一樣，一個點對一個值。
  const PHASE = [1, 1, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];
  // SAMPLE_EXPR 也是 13 個點；索引 6～8 比較高（31、29、27），示範「表情看起來比較緊繃」的時段。
  const SAMPLE_EXPR = [12, 22, 13, 12, 14, 15, 31, 29, 27, 13, 12, 14, 12];   // 範例的負面表情比例（%）
  // t.stats 每一項對應的 [圖示, 狀態]；狀態 0 = 達標、1 = 留意
  // 四項依序是：眼神（eye）、語速（pace）、贅字（filler）、心率（heart）；後面的數字決定小卡顯示「達標」或「留意」。
  const STAT_META = [["eye", 0], ["pace", 1], ["filler", 1], ["heart", 1]];

  // ---------- 錄下一次練習（只存在這個瀏覽器分頁裡，不會上傳）----------
  // 面試或報告進行中（等候室之後），每秒記一筆資料：
  //   [心率（bpm）或 null, 負面表情比例（0～1）或 null, 音樂（0 關、1 放鬆、2 專注）, 段落, 臉是否正對鏡頭（1 / 0 / null）]
  // 段落 = 面試時是第幾題（從 0 算）；報告時 0 = 報告中、1 = 問答。
  // 存在 sessionStorage（分頁關掉就會清除）時用的名稱
  // sessionStorage 是瀏覽器提供的小型儲存空間，用「名稱 → 文字」的方式存資料；只在目前這個分頁有效，關掉分頁就清掉。
  // RUN_KEY 就是存資料時用的「名稱」，寫成常數可以避免各處打錯字。
  const RUN_KEY = "coach-last-run";
  // REC：run 是目前正在錄的這次練習，timer 是每秒記錄的計時器編號
  // timer: 0 代表「目前沒有計時器」（瀏覽器給的計時器編號都大於 0，所以 0 可以拿來表示沒有）。
  const REC = { run: null, timer: 0 };
  // 開始錄這次練習：記下模式、開始時間、領域與職缺、平靜心率與表情基準，然後每秒呼叫 recordTick()
  // 輸入：無。改變：建立一個新的 REC.run 物件，並啟動每秒一次的計時器。回傳：無。
  // 誰呼叫：afterRest()（等候室量完平靜心率、正式開始面試或報告的那一刻）。
  function startRecording() {
    // 先停掉上一次可能還在錄的紀錄，避免同時有兩個計時器在跑、資料重複。
    stopRecording();
    // REC.run 這個物件的各欄位：
    // kind = 目前頁面（"interview" 或 "present"，route() 從網址 # 後面取出來）；
    // start = 開始時間（Date.now() 是「從 1970 年 1 月 1 日起算的毫秒數」，電腦常用這種方式記時間）；
    // track / job = 選的領域與職缺編號；hrBase / exprBase = 平靜心率與表情基準（可能還是 null）；
    // samples = 每秒一筆資料的陣列（先放空陣列 []）；speechSec / speech = 說話秒數和作答文字（之後由作答的程式累加）。
    REC.run = {
      kind: route(), start: Date.now(), track: state.form.track, job: state.form.job,
      hrBase: HR.baseline, exprBase: expr.baseline, samples: [], speechSec: 0, speech: ""
    };
    // 【計時器小教室】setInterval(函式, 1000)：每隔 1000 毫秒（= 1 秒）就自動呼叫一次 recordTick。
    // 它會回傳一個計時器編號，存進 REC.timer，之後才能用 clearInterval(編號) 把它停掉。
    // 這裡把 recordTick「函式本身」（沒有加括號）當作參數交給瀏覽器，讓瀏覽器時間到時「回頭呼叫」它，這種用法叫做「回呼函式（callback）」。
    REC.timer = setInterval(recordTick, 1000);
  }
  // 每秒執行一次：收集當下的心率、表情、音樂、段落、臉部朝向，加進 samples；每 10 筆存一次
  // 輸入：無（讀 REC.run、expr 表情狀態、HR 心率狀態、MUS 音樂狀態、state）。
  // 改變：在 REC.run.samples 陣列尾端加一筆 [心率, 負面表情, 音樂, 段落, 臉部朝向]；每 10 筆順便存檔一次。
  // 誰呼叫：startRecording() 設定的 setInterval，每秒一次。
  function recordTick() {
    const r = REC.run;
    // 還沒開始錄（或已經停止）就什麼都不做；return 會立刻結束這個函式。
    if (!r) return;
    // null 在 JavaScript 裡代表「刻意設定成沒有值」。暖身剛開始時表情基準還是 null，算好之後再補進紀錄裡。
    if (r.exprBase === null && expr.baseline !== null) r.exprBase = expr.baseline;   // 表情暖身比較晚完成時，補上基準值
    // 負面表情比例：表情模型正在運作、有看到臉、有機率結果時才算，否則 null（沒有資料）
    // negativeShare() 把各表情機率中「負面」那幾類加起來，得到 0～1 之間的數字。
    // && 表示「而且」：從左到右檢查，全部成立才會用 ? 後面的值，否則用 : 後面的 null。
    const neg = expr.status === "live" && expr.face && expr.probs ? negativeShare(expr.probs) : null;
    // 音樂狀態：正在播放時依模式記 1（放鬆）或 2（專注），沒播放記 0
    // musicTick 是音樂播放計時器的編號（0 代表沒在播），MUS.mode 是目前的音樂模式（"relax" 放鬆或 "focus" 專注）。
    const music = musicTick && MUS.mode ? (MUS.mode === "relax" ? 1 : 2) : 0;
    // 段落：報告模式看階段，面試模式看第幾題
    // questionNo() 回傳目前是第幾題（從 0 算）；報告模式改看 state.phase。
    const seg = r.kind === "present" ? (state.phase === "talk" ? 0 : 1) : questionNo();
    // 臉部朝向：表情模型運作中才記；沒看到臉記 0，有看到臉時依 facing 記 1（正對）或 0
    // 這行是三層的三元運算子，拆開來看：
    // (1) 表情模型不是 live 也不是 warm（沒在運作）→ null（沒有資料）；
    // (2) 有在運作但沒看到臉 → 0（當作沒看鏡頭）；
    // (3) 看到臉：facing 還不知道（null）→ null；正對鏡頭 → 1；沒正對 → 0。
    const eye = expr.status === "live" || expr.status === "warm" ? (expr.face ? (expr.facing === null ? null : expr.facing ? 1 : 0) : 0) : null;
    // 心率取到小數 1 位、表情比例取到小數 3 位，減少存檔大小
    // push() 是陣列方法，把一筆新資料加到陣列的最後面。
    // Math.round(x * 10) / 10 是「四捨五入到小數 1 位」的常見寫法：先乘 10、四捨五入成整數、再除以 10。
    // Math.round(x * 1000) / 1000 同理，是到小數 3 位。
    r.samples.push([HR.hr === null ? null : Math.round(HR.hr * 10) / 10, neg === null ? null : Math.round(neg * 1000) / 1000, music, seg, eye]);
    // % 是「取餘數」：筆數除以 10 餘數是 0（也就是 10、20、30…筆）時存檔一次。這樣萬一分頁當掉，最多只會少 10 秒的資料。
    if (r.samples.length % 10 === 0) saveRun();
  }
  // 把目前的紀錄存進 sessionStorage（轉成 JSON 文字）
  // 輸入：無。改變：把 REC.run 轉成文字存進 sessionStorage。回傳：無。
  // 誰呼叫：recordTick()（每 10 秒）和 stopRecording()（停止時最後存一次）。
  function saveRun() {
    if (!REC.run) return;
    // JSON.stringify() 把物件轉成文字（sessionStorage 只能存文字）。
    // try { ... } catch (e) { ... }：先試著執行 try 裡的程式，如果出錯（例如無痕模式不准儲存、空間滿了），
    // 就改執行 catch 裡的程式，不會讓整個網頁當掉。這裡 catch 裡面故意什麼都不做。
    try { sessionStorage.setItem(RUN_KEY, JSON.stringify(REC.run)); } catch (e) { /* 瀏覽器不允許儲存：報告頁會改顯示範例資料 */ }
  }
  // 停止錄製：停掉計時器、最後存一次、清掉目前的紀錄
  // 輸入：無。改變：停計時器、存檔、把 REC.run 設回 null。
  // 誰呼叫：startRecording()（開始前先清乾淨）和 onRouteChange()（每次換頁都呼叫，報告頁才讀得到完整紀錄）。
  // 沒有在錄的時候呼叫也安全：clearInterval(0) 不會出錯，saveRun() 發現 REC.run 是 null 就直接結束。
  function stopRecording() {
    // clearInterval(編號)：停掉 setInterval 建立的計時器，recordTick 就不會再被呼叫。
    clearInterval(REC.timer);
    // 設回 0，表示目前沒有計時器。
    REC.timer = 0;
    // 最後存一次，把最後不滿 10 秒、還沒存到的資料也存進去。
    saveRun();
    // 清掉目前的紀錄；之後如果 recordTick 還被叫到，看到 null 就會直接結束。
    REC.run = null;
  }
  // 讀出最近一次存下的練習紀錄；沒有或讀取失敗回傳 null
  // JSON.parse() 把文字變回物件。如果從來沒存過，getItem() 回傳 null，JSON.parse(null) 也會得到 null。
  // 誰呼叫：viewReport()（打開報告頁時）。
  function lastRun() {
    try { return JSON.parse(sessionStorage.getItem(RUN_KEY)); } catch (e) { return null; }
  }

  // ---------- 報告模型：範例資料和實際紀錄都整理成同一種格式，報告頁才能用同一套程式畫 ----------
  //   c1 = 第一張圖的數值（範例：綜合緊張程度；實際紀錄：負面表情比例 %）、hr = 心率、
  //   expr = 負面表情 %（交叉比對用）、modes = 每個點的音樂狀態、segs = 每個點是第幾題／哪個階段
  // BIN_SEC：實際紀錄每 10 秒合成一個點；WIN_SEC：交叉比對每 30 秒一個區間
  // （實際紀錄是每秒一筆，直接畫會太密、太跳，所以先每 10 秒平均成一個點。）
  const BIN_SEC = 10, WIN_SEC = 30;
  // 平均值；空陣列回傳 null
  // 輸入：a = 數字陣列。回傳：平均值（數字），陣列是空的就回傳 null。
  // reduce() 是陣列方法：從頭到尾走一遍，把每一項「累積」起來；這裡 sum 從 0 開始，每次加上 v，最後得到總和。
  // a.length 是陣列的長度（有幾項）；長度 0 在條件裡會被當成 false，所以空陣列會走到 : 後面的 null。
  const avg = (a) => (a.length ? a.reduce((sum, v) => sum + v, 0) / a.length : null);
  // 只留下有值的項目（去掉 null 和 undefined）
  // 輸入：任何陣列。回傳：新陣列，只保留不是 null、也不是 undefined 的項目（原本的陣列不會被改）。
  // filter() 是陣列方法：每一項都檢查一次，條件成立（回傳 true）的才留下來。
  // undefined 代表「根本沒有設定過值」，和 null（刻意設成沒有值）意思接近，這裡兩種都當作沒有資料。
  const known = (a) => a.filter((v) => v !== null && v !== undefined);
  // 找出陣列中出現次數最多的值（眾數）
  // 輸入：a = 陣列。回傳：出現最多次的那個值（次數一樣多時，取比較早出現的那個）。
  // 誰呼叫：realModel()，用來決定每 10 秒裡「音樂狀態」和「段落」以哪個為準。
  function mostCommon(a) {
    // Map 是一種「對照表」物件：用 set(鍵, 值) 存、get(鍵) 取。這裡用來記「每個值出現了幾次」。
    const c = new Map();
    // forEach() 是陣列方法：對每一項執行一次後面的函式（也是回呼函式）。
    // c.get(v) || 0：第一次遇到 v 時還沒有紀錄（undefined），就從 0 開始算，再加 1。
    a.forEach((v) => c.set(v, (c.get(v) || 0) + 1));
    // [...c] 把 Map 攤開成陣列 [[值, 次數], ...]；sort() 依次數由大到小排序（q[1] - p[1] 是「大的排前面」的寫法）；
    // 最後 [0][0] 取出排第一名那一項的「值」。
    return [...c].sort((p, q) => q[1] - p[1])[0][0];
  }
  // 找出連續相同的值，回傳 [[值, 第一個位置, 最後一個位置], ...]
  // 例如 [0,0,1,1,1,0] → [[0,0,1],[1,2,4],[0,5,5]]（用來畫音樂播放的色帶）
  // 輸入：a = 陣列。回傳：連續相同值的「片段」清單。
  // 誰呼叫：drawChart()（畫音樂色帶、底部段落名稱、把折線分段）。
  function runsOf(a) {
    // out 是要回傳的結果陣列，一開始是空的。
    const out = [];
    // 走過每一項：last 是目前最後一個片段；如果這一項的值和它一樣，就把片段的結尾位置延長到 i；
    // 不一樣（或還沒有任何片段）就新開一個片段 [值, i, i]。out[out.length - 1] 是「取陣列最後一項」的寫法。
    a.forEach((v, i) => { const last = out[out.length - 1]; if (last && last[0] === v) last[2] = i; else out.push([v, i, i]); });
    // 回傳所有片段。
    return out;
  }

  // 範例報告用的模型（real: false），資料來自上面的 SERIES、PHASE、SAMPLE_EXPR
  // 輸入：無。回傳：一個「報告模型」物件，格式和 realModel() 回傳的一樣，報告頁就能用同一套程式畫圖。
  // 誰呼叫：viewReport()（網址是 #report?sample，或實際資料不夠時）。
  function sampleModel() {
    return {
      // n：點的數量；hrBase: 78 和 exprBase: 12 是範例的平靜心率與表情基準（也是假資料）。
      real: false, kind: "interview", stepSec: SERIES.stepSec, n: SERIES.hr.length,
      c1: SERIES.tension, c1Base: null, hr: SERIES.hr, hrBase: 78, expr: SAMPLE_EXPR, exprBase: 12,
      // modes：每個點的音樂狀態。map((_, i) => ...) 裡的底線 _ 表示「這個參數用不到」，只需要索引 i；
      // i 在 music 範圍 [6, 10] 之內就是 1（放鬆），否則 0（沒播）。
      modes: SERIES.hr.map((_, i) => (i >= SERIES.music[0] && i <= SERIES.music[1] ? 1 : 0)),
      // segs：PHASE 是從 1 開始的題號，減 1 變成從 0 開始，和實際紀錄的格式一致。
      segs: PHASE.map((q) => q - 1)
    };
  }
  // 把實際錄到的練習紀錄 → 每 10 秒一個點（一個點至少要有 3 筆有效讀數，否則是 null）。
  // 資料太少時（不到 30 秒，或心率和表情的有效讀數都不到 20 筆）回傳 null，報告頁就不畫圖。
  // 輸入：run = lastRun() 讀出的練習紀錄（可能是 null）。
  // 回傳：報告模型物件（real: true），或資料不夠時回傳 null。誰呼叫：viewReport()。
  function realModel(run) {
    // 三個檢查任一個成立就放棄：沒有紀錄、samples 不是陣列（Array.isArray 用來確認）、不到 30 筆（= 不到 30 秒）。
    // ! 是「不是」的意思，|| 是「或」。
    if (!run || !Array.isArray(run.samples) || run.samples.length < 30) return null;
    // S 是每秒資料的陣列；每一筆 x 是 [心率, 負面表情, 音樂, 段落, 臉部朝向]，所以 x[0] 是心率、x[1] 是表情。
    const S = run.samples;
    // 心率和表情的有效讀數「都」不到 20 筆，才回傳 null（有一種資料夠就還是可以畫圖）。
    if (known(S.map((x) => x[0])).length < 20 && known(S.map((x) => x[1])).length < 20) return null;
    // 每 10 筆（10 秒）切成一組
    // bins 是「陣列的陣列」：每一項又是一個最多 10 筆資料的小陣列。
    const bins = [];
    // for 迴圈：i 從 0 開始，每次加 10（BIN_SEC），直到超過總筆數。
    // slice(i, i + 10) 從陣列切出第 i 到第 i+9 筆（不包含 i+10），放進 bins。最後一組可能不滿 10 筆。
    for (let i = 0; i < S.length; i += BIN_SEC) bins.push(S.slice(i, i + BIN_SEC));
    // 一組裡第 k 個欄位的平均（乘上 scale 後取到小數 1 位）；有效讀數少於 3 筆就當作沒有資料
    // mean 的參數：b = 一組資料、k = 要取第幾個欄位、scale = 要乘上的倍數（表情乘 100 變成 %，心率乘 1 不變）。
    const mean = (b, k, scale) => {
      // b.map((x) => x[k]) 取出這組每筆的第 k 欄，再用 known() 去掉沒有資料的。
      const v = known(b.map((x) => x[k]));
      // 至少 3 筆有效讀數才算平均，避免只有一兩筆雜訊就畫出一個點。
      return v.length >= 3 ? Math.round(avg(v) * scale * 10) / 10 : null;
    };
    // 負面表情比例換成百分比（0～1 → 0～100）
    // bins.map：每一組算出一個平均，得到「每 10 秒一個點」的新陣列；第 1 欄（x[1]）是負面表情，乘 100 變成百分比。
    const exprPct = bins.map((b) => mean(b, 1, 100));
    // 表情基準也從 0～1 換成百分比：乘 1000、四捨五入、再除以 10 = 乘 100 並保留小數 1 位。
    const exprBase = run.exprBase === null || run.exprBase === undefined ? null : Math.round(run.exprBase * 1000) / 10;
    // 音樂狀態和段落用「這 10 秒裡最常出現的值」
    // 回傳的模型物件裡：run 是原始紀錄（統計小卡會用到），c1 和 expr 都是表情百分比（範例模式的 c1 是緊張程度，所以分成兩個名字）。
    return {
      real: true, kind: run.kind, run, stepSec: BIN_SEC, n: bins.length,
      c1: exprPct, c1Base: exprBase, hr: bins.map((b) => mean(b, 0, 1)),
      hrBase: run.hrBase === null || run.hrBase === undefined ? null : Math.round(run.hrBase * 10) / 10,
      expr: exprPct, exprBase,
      modes: bins.map((b) => mostCommon(b.map((x) => x[2]))),
      segs: bins.map((b) => mostCommon(b.map((x) => x[3])))
    };
  }
  // 段落名稱：報告模式是「報告中／AI 提問」，面試模式是 Q1、Q2…
  // 輸入：M = 報告模型、g = 段落編號。回傳：段落名稱文字。
  const segName = (M, g) => (M.kind === "present" ? (g === 0 ? t.phase1 : t.phase2) : "Q" + (g + 1));
  // 音樂模式名稱：1 = 放鬆、2 = 專注、0 = 空字串
  // 輸入：m = 音樂狀態數字。回傳：模式名稱。這裡是連續的三元運算子。
  const modeName = (m) => (m === 1 ? t.modeRelax : m === 2 ? t.modeFocus : "");
  // 第 i 個點的完整標籤，例如「Q3・放鬆」（有音樂才加上模式）
  // 輸入：M = 報告模型、i = 第幾個點。回傳：例如「Q3・放鬆」。t.sep 是分隔符號（中文是「・」）。
  // M.modes[i] 是 0 時被當成 false，就不加音樂模式。誰呼叫：資料表（viewReport）和十字準線的提示框（showAt）。
  const stageLabel = (M, i) => segName(M, M.segs[i]) + (M.modes[i] ? t.sep + modeName(M.modes[i]) : "");
  // 找出陣列中最大值的位置（略過 null）；全部都是 null 時回傳 -1
  // 輸入：vals = 數字陣列（可能有 null）。回傳：最大值的索引，全部都是 null 時回傳 -1。
  // 誰呼叫：drawChart()（標示最高點）、realStats()、realCurveNote()、aiReport()。
  function peakIndex(vals) {
    // pk 從 -1 開始，代表「還沒找到」。用 let 而不是 const，因為它的值之後會改變。
    let pk = -1;
    // 每一項：不是 null，而且（還沒找到任何值，或比目前最大值更大）→ 記下這個位置。
    vals.forEach((v, i) => { if (v !== null && (pk < 0 || v > vals[pk])) pk = i; });
    // 回傳最大值的位置（不是最大值本身）。
    return pk;
  }

  // 定義報告頁的兩張折線圖（標題、說明、數值、虛線基準、y 軸範圍與刻度）。
  // 故意分成兩張圖：不同單位（% 和 bpm）絕不放在同一個 y 軸上，避免誤讀。
  // 輸入：M = 報告模型。回傳：一個有兩個物件的陣列（第一張圖、心率圖），每個物件描述一張圖該怎麼畫。
  // 誰呼叫：viewReport()（存進 RCH）。
  function chartDefs(M) {
    // 預設的 y 軸範圍（範例資料用）：第一張 0–100，心率 70–100
    // let 宣告的變數之後可以重新指定。c1、hr 這裡各自是 { 最小值, 最大值, 刻度清單 } 的物件。
    let c1 = { min: 0, max: 100, ticks: [0, 50, 100] }, hr = { min: 70, max: 100, ticks: [70, 85, 100] };
    // 範例資料直接用上面的預設範圍；實際資料則依數值自動調整範圍，讓線的起伏看得清楚。
    if (M.real) {
      // 實際資料：表情圖的上限取「最大值 + 5」無條件進位到 10 的倍數，介於 20～100 之間
      // 這行由內往外讀：
      // ...known(M.c1) 的「...」是展開運算子，把陣列拆開成一個個參數交給 Math.max()；
      // 先找出最大值（含基準值，最少是 0），加 5 留點空間，除以 10 再用 Math.ceil 無條件進位、乘回 10 → 對齊到 10 的倍數；
      // 最後用 Math.max(20, ...) 保證至少 20、Math.min(100, ...) 保證不超過 100。
      const top = Math.min(100, Math.max(20, Math.ceil((Math.max(0, M.c1Base || 0, ...known(M.c1)) + 5) / 10) * 10));
      // 刻度放三個：0、一半、最大值。
      c1 = { min: 0, max: top, ticks: [0, top / 2, top] };
      // 心率圖：依實際最低／最高值（含平靜心率）上下各留 3 bpm，對齊到 5 的倍數，至少相差 10
      // concat() 把兩個陣列接起來：所有心率點再加上平靜心率，一起找最低、最高。
      const hv = known(M.hr.concat([M.hrBase]));
      // hv.length 不是 0 才計算（0 會被當成 false），沒有任何心率資料就保留預設範圍。
      if (hv.length) {
        // 最低值減 3，再用 Math.floor 無條件捨去到 5 的倍數，例如 82 - 3 = 79 → 75。
        const lo = Math.floor((Math.min(...hv) - 3) / 5) * 5;
        // 最高值加 3，再用 Math.ceil 無條件進位到 5 的倍數；而且至少要比最低值高 10，不然線的起伏會被放得太誇張。
        const hi = Math.max(lo + 10, Math.ceil((Math.max(...hv) + 3) / 5) * 5);
        // 中間刻度取最低和最高的平均，再四捨五入成整數。
        hr = { min: lo, max: hi, ticks: [lo, Math.round((lo + hi) / 2), hi] };
      }
    }
    // 回傳兩張圖的設定。Object.assign(目標, 來源) 會把「來源」物件的欄位（min、max、ticks）複製到「目標」物件裡，
    // 等於把上面算好的 y 軸範圍合併進去。
    // 第一張圖：實際資料畫「負面表情 %」，範例畫「綜合緊張程度」；所以標題、說明、單位、給螢幕閱讀器的替代文字（alt）都用三元運算子二選一。
    // 第二張圖：心率，單位 bpm（每分鐘心跳次數）；虛線基準在實際資料叫「平靜心率」，範例叫「暖身」。
    return [
      Object.assign({ key: "c1", vals: M.c1, base: M.c1Base, baseLabel: t.warmup, unit: M.real ? "%" : "",
        title: M.real ? t.chartExpr : t.chartTension, sub: M.real ? t.chartExprSub : t.chartTensionSub, alt: M.real ? t.exprAltReal : t.tensionAlt }, c1),
      Object.assign({ key: "hr", vals: M.hr, base: M.hrBase, baseLabel: M.real ? t.restTitle : t.warmup, unit: " bpm",
        title: t.chartHr, sub: M.real ? t.chartHrSubReal : t.chartHrSub, alt: M.real ? t.hrAltReal : t.hrAlt }, hr)
    ];
  }

  // ==================== 10. 表情 vs 心率：每 30 秒交叉比對一次 ====================
  // 內心緊張（inner）= 心率 ≥ 平靜心率 × 1.10（和閉環音樂切到「放鬆」的門檻相同）；
  // 看起來緊張（outer）= 負面表情比例 ≥ 暖身時 + 8 個百分點（和即時分析小卡「略緊繃」的級距相同）。
  // 回傳每個 30 秒區間的結果 [{ a 開始點, b 結束點, hrUp 心率升高比例, faceUp 負面表情增加量, seg 段落, kind 類型 }]；
  // 沒有基準值或有效區間少於 2 個時回傳 null。
  // 輸入：M = 報告模型。回傳：區間結果陣列或 null。誰呼叫：mixSection()。
  function mixWindows(M) {
    // 沒有平靜心率或沒有表情基準，就沒有東西可以比較。
    if (M.hrBase === null || M.exprBase === null) return null;
    // per：一個 30 秒區間包含幾個資料點（實際資料每點 10 秒 → 3 點）
    // WIN_SEC / M.stepSec：30 秒 ÷ 每點 10 秒 = 3 點（範例資料每點 30 秒 → 1 點）；Math.max(1, ...) 保證至少 1。
    // 這裡一個 const 同時宣告了兩個變數 per 和 out，用逗號隔開。
    const per = Math.max(1, Math.round(WIN_SEC / M.stepSec)), out = [];
    // for 迴圈每次往後跳 per 個點，a 是每個區間的第一個點。
    for (let a = 0; a < M.n; a += per) {
      // b：區間最後一點；need：這個區間至少要有幾個有效讀數（最多 2）
      // Math.min(M.n, a + per) - 1：最後一個區間可能不滿 per 個點，這樣寫可以避免超出資料範圍。
      const b = Math.min(M.n, a + per) - 1, need = Math.min(2, b - a + 1);
      // slice(a, b + 1) 取出這個區間（第 a 到第 b 點）的資料，再用 known() 去掉 null。
      const hv = known(M.hr.slice(a, b + 1)), ev = known(M.expr.slice(a, b + 1));
      // 心率或表情的資料不夠就跳過這個區間
      if (hv.length < need || ev.length < need) continue;
      // hrUp：心率比平靜時高出的比例（0.1 = 10%）；faceUp：負面表情比暖身時多幾個百分點
      // 例子：平均心率 88、平靜心率 80 → 88 / 80 - 1 = 0.1，也就是高出 10%。
      const hrUp = avg(hv) / M.hrBase - 1, faceUp = avg(ev) - M.exprBase;
      // 0.10 = 10%：心率高出平靜時 10% 以上算「內心緊張」；8 = 負面表情多 8 個百分點以上算「看起來緊張」。
      const inner = hrUp >= 0.10, outer = faceUp >= 8;
      // 分類：兩者都是 → both、只有心率 → inner、只有表情 → outer、都不是 → calm
      // { a, b, hrUp, ... } 是物件的簡寫：等於 { a: a, b: b, hrUp: hrUp, ... }。
      out.push({ a, b, hrUp, faceUp, seg: M.segs[a], kind: inner && outer ? "both" : inner ? "inner" : outer ? "outer" : "calm" });
    }
    // 至少要有 2 個區間才有比較的意義，否則回傳 null。
    return out.length >= 2 ? out : null;
  }

  // 產生報告頁「表情與心率交叉比對」區塊的 HTML：
  // 四種狀態各佔多少 % 的時間（四個小卡），再列出最多 6 個「內外不一致」（inner 或 outer）的時段。
  // 輸入：M = 報告模型。回傳：整個比對區塊的 HTML 字串。誰呼叫：viewReport()（有畫圖時）。
  function mixSection(M) {
    // W：比對結果；K：四種狀態的 [名稱, 說明] 文字表（t.mixKinds）。
    const W = mixWindows(M), K = t.mixKinds;
    // body：區塊中間的內容，先宣告、下面依情況再指定。
    let body;
    // 沒辦法比對：顯示說明文字
    if (!W) body = `<p class="note">${esc(t.mixNone)}</p>`;
    else {
      // 某種狀態佔所有區間的百分比
      // filter 留下某種狀態的區間、.length 算有幾個，再除以總數 × 100，得到百分比。
      const share = (k) => Math.round((100 * W.filter((w) => w.kind === k).length) / W.length);
      // 數字前面加上正負號，例如 +12%、-3 個百分點
      // (v >= 0 ? "+" : "")：正數或 0 前面加「+」；負數本來就有「-」，所以不用加。
      const signed = (v, unit) => (v >= 0 ? "+" : "") + Math.round(v) + unit;
      // 四個狀態小卡；下面的 moments 是值得注意的時段清單（時間範圍、段落、類型、心率與表情變化）
      // tiles：用 map 為四種狀態各產生一張小卡的 HTML，class 是 mix-both、mix-inner…（CSS 依此上不同顏色），{p} 換成百分比。
      const tiles = ["both", "inner", "outer", "calm"].map((k) => `
        <div class="mix-tile mix-${k}"><b>${esc(K[k][0])}</b><span class="mix-p">${esc(t.mixShare.replace("{p}", share(k)))}</span><p>${esc(K[k][1])}</p></div>`).join("");
      // moments：只挑「內外不一致」（inner 或 outer）的區間；slice(0, 6) 最多取前 6 個，避免清單太長。
      const moments = W.filter((w) => w.kind === "inner" || w.kind === "outer").slice(0, 6);
      // list：有值得注意的時段就產生 <ul> 清單，每一列是：時間範圍（第 a 點開始到第 b 點結束，換算成「分:秒」）、段落、
      // 狀態名稱、心率變化（hrUp × 100 變成 %）和表情變化（t.pp 是「個百分點」）；沒有就顯示「沒有特別的時段」說明。
      const list = moments.length ? `<ul class="mix-list">${moments.map((w) => `
        <li><span class="muted">${fmt(w.a * M.stepSec)}–${fmt((w.b + 1) * M.stepSec)}${esc(t.sep + segName(M, w.seg))}</span><b>${esc(K[w.kind][0])}</b><span>${esc(t.mixHr.replace("{v}", signed(w.hrUp * 100, "%")) + t.sep + t.mixFace.replace("{v}", signed(w.faceUp, t.pp)))}</span></li>`).join("")}</ul>`
        : `<p class="note">${esc(t.mixNoMoments)}</p>`;
      // 把小卡區、小標題和清單接成 body。
      body = `<div class="mix-grid">${tiles}</div><h3 style="font-size:15px;margin:0">${esc(t.mixMoments)}</h3>${list}`;
    }
    // 回傳整個區塊：標題、引言、中間的 body、最下面的判斷規則說明（t.mixRule）。
    return `
      <section class="card stack" style="gap:16px">
        <div class="stack" style="gap:4px"><h2 style="font-size:18px">${esc(t.mixTitle)}</h2><p class="note">${esc(t.mixIntro)}</p></div>
        ${body}
        <p class="note" style="font-size:12px">${esc(t.mixRule)}</p>
      </section>`;
  }

  // ==================== 11. 報告頁（#report）====================
  // 圖示庫：每個名稱對應一段 SVG 路徑（只有內容，外框 <svg> 由下面的 icon() 加上）
  // ICONS 是一個物件：名稱 → SVG 圖形的路徑文字。把圖示集中在這裡，其他地方只要寫名稱就能用。
  // SVG 是用文字描述的向量圖：<path d="..."> 的 d 是畫筆指令（M 移到起點、L 畫直線、h／v 畫水平／垂直線、c 畫曲線、a 畫圓弧、z 回到起點；
  // 小寫字母代表「相對於目前位置」的座標），<circle> 是圓、<rect> 是長方形。
  const ICONS = {
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    pace: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-5"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>',
    screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="M7 12l3-3 2 2 4-4"/>',
    chart: '<path d="M3 17l5-5 4 3 7-8"/><path d="M14 7h5v5"/>',
    music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    filler: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1.9 2 5.1 2 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    warn: '<path d="M12 6v8M12 18.5h.01"/>'
  };
  // 產生一個圖示：k 是 ICONS 裡的名稱，size 是像素大小（小於 16 時線條畫粗一點，才看得清楚）
  // 輸入：k = 圖示名稱、size = 像素大小。回傳：完整的 <svg> HTML 字串。
  // viewBox="0 0 24 24"：所有圖示都畫在 24×24 的座標格子上，再縮放成 size 大小。
  // stroke="currentColor"：線條顏色跟著文字顏色走，所以 CSS 改文字顏色，圖示顏色也一起變。
  // aria-hidden="true"：圖示只是裝飾，請螢幕閱讀器跳過。
  const icon = (k, size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${size < 16 ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

  // 總分的「刻度式圓形儀表」：一段 270° 的圓弧，由 45 條短線組成；
  // 分數範圍內的短線會亮起，顏色由淺到深都是同一個主題色（只用一種色相，不用彩虹色）。
  // score：0–10 分。
  // 輸入：score = 0～10 的分數。回傳：一個 <svg> HTML 字串。誰呼叫：viewReport()（總分區塊）。
  function gaugeSvg(score) {
    // N：刻度總數；on：要亮起的刻度數；c：圓心座標（畫布 220×220 的正中央）
    // 45 條刻度：分數 / 10 × 45 再四捨五入 = 要亮幾條，例如 7.4 分 → 33 條。
    const N = 45, on = Math.round((score / 10) * N), c = 110;
    // ticks 先是空字串，迴圈裡用 += 一條一條接上去。
    let ticks = "";
    // for 迴圈：k 從 0 到 44，每次畫一條刻度短線。
    for (let k = 0; k < N; k++) {
      // 第 k 條刻度的角度：從 135° 開始，平均分佈到 135° + 270°（換成弧度）
      // 角度換算：從 135°（左下方）開始，平均分佈 270°（到右下方結束，底部留一個缺口）；
      // k * 270 / (N - 1) 讓第 0 條在 135°、第 44 條在 405°；乘 Math.PI / 180 把「度」換成三角函數要用的「弧度」。
      const a = ((135 + (k * 270) / (N - 1)) * Math.PI) / 180;
      // 半徑 r 處的 x、y 座標（用三角函數 cos / sin 算）
      // p(r)、q(r) 用 cos、sin 算出在半徑 r 那一圈上的 x、y 座標；toFixed(1) 取到小數 1 位，讓 SVG 文字短一點。
      const p = (r) => `${(c + r * Math.cos(a)).toFixed(1)}`;
      const q = (r) => `${(c + r * Math.sin(a)).toFixed(1)}`;
      // 亮起的刻度：用 CSS color-mix 把主題色從 30% 調到 100% 濃度，做出漸層
      // k < on 的刻度才亮起：濃度從 30% 漸增到 100%（越後面越深）；Math.max(1, on - 1) 避免只亮 1 條時除以 0。
      // 沒亮的刻度不加 style，由 CSS 的 g-off 樣式畫成淡灰色。
      const mix = k < on ? ` style="stroke:color-mix(in oklab, var(--accent) ${Math.round(30 + (70 * k) / Math.max(1, on - 1))}%, var(--accent-ring))"` : "";
      // 每條刻度是一條 <line>：從半徑 86 畫到半徑 104，長 18 像素，指向圓心方向。
      ticks += `<line class="${k < on ? "g-on" : "g-off"}" x1="${p(86)}" y1="${q(86)}" x2="${p(104)}" y2="${q(104)}"${mix}/>`;
    }
    // 把所有刻度包進 220×220 的 <svg> 裡回傳。
    return `<svg viewBox="0 0 220 220" aria-hidden="true">${ticks}</svg>`;
  }

  // 產生一張統計小卡的 HTML。s = [名稱, 數值, 說明]；meta = [圖示名稱, 狀態]，狀態 1 顯示「留意」，0 顯示「達標」
  // 輸入：s = [名稱, 數值, 說明]、meta = [圖示名稱, 狀態]。回傳：一張小卡的 HTML 字串。
  // 誰呼叫：viewReport()（實際資料或範例資料都用它產生小卡）。
  function statTile(s, meta) {
    // warn 為 true 代表要顯示「留意」（狀態 1）。
    const warn = meta[1] === 1;
    // 回傳小卡 HTML：上排是大圖示 + 狀態標籤（留意用驚嘆號圖示、達標用打勾圖示），下面依序是數值、名稱、說明。
    return `
      <div class="stat">
        <div class="stat-top">
          <span class="stat-ic">${icon(meta[0], 20)}</span>
          <span class="status ${warn ? "warn" : "ok"}">${icon(warn ? "warn" : "ok", 12)}${esc(warn ? t.statWarn : t.statOk)}</span>
        </div>
        <span class="stat-v">${esc(s[1])}</span>
        <span class="stat-l">${esc(s[0])}</span>
        <span class="muted" style="font-size:12px">${esc(s[2])}</span>
      </div>`;
  }

  // 產生一張圖表卡片的外框 HTML（標題、說明、空的繪圖區 ch-plot 和提示框 ch-tip）。
  // 圖本身要等卡片放進網頁、知道實際寬度後，才由 drawChart() 畫進去。
  // 輸入：c = 一張圖的定義（chartDefs() 回傳的其中一項）。回傳：卡片外框的 HTML 字串。誰呼叫：viewReport()（RCH.map(chartCard)）。
  // data-chart="${c.key}" 是暗號：drawReportCharts() 之後會用它找到這個容器，再畫對應的圖。
  // .ch-tip 一開始加了 hidden（隱藏），滑鼠移到圖上才顯示。
  const chartCard = (c) => `
    <div class="ch-card">
      <div><b>${esc(c.title)}</b><span class="muted" style="display:block">${esc(c.sub)}</span></div>
      <div class="ch-box" data-chart="${c.key}"><div class="ch-plot"></div><div class="ch-tip" hidden></div></div>
    </div>`;

  // 圖表在 render() 之後才依容器的實際像素寬度來畫，這樣圖上的文字不會被縮小。
  // let 宣告的變數可以重新指定：每次打開報告頁，viewReport() 都會更新 RM 和 RCH。
  let RM = null, RCH = [];     // 目前畫面上的報告模型（RM）和圖表定義（RCH）
  // charts：每張已畫好的圖的資訊（給滑鼠／鍵盤互動用）；cur：目前標示的是第幾個點（-1 = 沒有）
  // 這行一次宣告兩個變數，用逗號分開。
  let charts = [], cur = -1;
  // 找出報告頁上所有 data-chart 的容器，一一畫出對應的圖
  // 輸入：無（讀全域的 RM、RCH）。改變：重畫每張圖，並把結果存進 charts 陣列。回傳：無。
  // 誰呼叫：render()（打開報告頁後）和視窗大小改變時的 resize 事件處理。
  // 為什麼要等 render() 之後？因為要先把卡片放進網頁，瀏覽器才知道容器實際有多寬，圖才能畫得剛剛好。
  function drawReportCharts() {
    // 先清空舊的圖表資訊（重畫時舊的 SVG 已經被換掉了）。
    charts = [];
    // document.querySelectorAll("[data-chart]")：在整個網頁裡找出「所有」有 data-chart 屬性的元素，得到一個清單，再用 forEach 一個一個處理。
    document.querySelectorAll("[data-chart]").forEach((box) => {
      // box.dataset.chart 讀出 data-chart 屬性的值（"c1" 或 "hr"）；RCH.find() 在圖表定義裡找出 key 相同的那一個（找不到是 undefined）。
      const c = RCH.find((k) => k.key === box.dataset.chart);
      // 有找到定義、也有報告模型，才畫圖；drawChart() 回傳的資訊加進 charts。
      if (c && RM) charts.push(drawChart(box, c, RM));
    });
  }

  // 用 SVG 畫一張折線圖。box：圖表容器；c：圖表定義（chartDefs 的一項）；M：報告模型。
  // 圖上依序畫：音樂色帶 → 水平格線與刻度 → 虛線基準 → 底部段落名稱 → 折線與填色 → 最高點標示。
  // 回傳這張圖的位置資訊，讓滑鼠或鍵盤可以查看每個點的數值。
  // 輸入：box = 圖表容器元素、c = 圖表定義、M = 報告模型。
  // 回傳：ch 物件 { svg, tip, x, y, c, w }，showAt() 用它來移動十字準線。誰呼叫：drawReportCharts()。
  function drawChart(box, c, M) {
    // querySelector() 和 querySelectorAll() 很像，但只找「第一個」符合的元素；這裡只在 box 裡面找。
    const plot = box.querySelector(".ch-plot"), tip = box.querySelector(".ch-tip");
    // w、h：圖的寬高；L、R、T、B：左、右、上、下留白（放刻度文字用）
    // clientWidth 是元素目前的實際寬度（像素）；Math.floor 去掉小數；Math.max(260, ...) 保證至少 260 像素寬，太窄的螢幕也畫得下。
    // h = 210 是固定高度；L = 34 左邊留給 y 軸刻度數字，B = 30 下面留給段落名稱，T = 28 上面留給最高點標籤和音樂色帶。
    const w = Math.max(260, Math.floor(plot.clientWidth)), h = 210, L = 34, R = 12, T = 28, B = 30;
    // n：點的數量；span：可畫線的寬度；step：相鄰兩點的水平距離
    // 只有 1 個點時 step 設成 0（不能除以 0）。
    const vals = c.vals, n = M.n, span = w - L - R, step = n > 1 ? span / (n - 1) : 0;
    // x(i)：第 i 點的 x 座標（只有 1 點時放中間）
    const x = (i) => (n > 1 ? L + i * step : L + span / 2);
    // y(v)：數值 v 的 y 座標（先限制在 min～max 之間；SVG 的 y 往下變大，所以要用 1 減）
    // 例子：min 0、max 100、v = 100 → (1 - 1) = 0 → 在最上面（y = T）；v = 0 → 在最下面（y = h - B）。
    const y = (v) => T + (1 - (Math.min(c.max, Math.max(c.min, v)) - c.min) / (c.max - c.min)) * (h - T - B);
    // pk：最高點的位置
    const pk = peakIndex(vals);
    // 沒有可靠讀數（null）的地方，線會斷開：找出連續有值的片段，各畫一段
    // vals.map((v) => v !== null) 先把每個點變成 true（有值）／false（沒值），runsOf() 找出連續片段，
    // filter((r) => r[0]) 只留下「有值」的片段。每個片段是 [true, 開始點, 結束點]。
    const pieces = runsOf(vals.map((v) => v !== null)).filter((r) => r[0]);
    // 第 a～b 點的座標字串清單，例如 ["34.0,120.5", ...]
    // toFixed(1) 把數字變成小數 1 位的文字。一個點的座標寫成 "x,y"，SVG 的折線就是由一串這樣的座標組成。
    const pts = (a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(`${x(i).toFixed(1)},${y(vals[i]).toFixed(1)}`); return out; };
    // 音樂色帶：放鬆和專注用不同顏色，左右各多出半個間距；夠寬（> 44 像素）時在色帶裡寫上模式名稱
    // band 的參數 [m, a, b] 是 runsOf() 產生的片段：m = 音樂狀態、a = 開始點、b = 結束點（用解構直接拆開）。
    // 回傳一個 <rect> 長方形（rx="6" 是圓角）；後面的 + 把「模式名稱文字」接上去（色帶太窄時不寫字，避免擠在一起）。
    // x0、x1 用 Math.max／Math.min 限制在繪圖區內，不會超出左右邊界。
    const band = ([m, a, b]) => {
      const x0 = Math.max(L, x(a) - step / 2), x1 = Math.min(w - R, x(b) + step / 2);
      return `<rect class="${m === 1 ? "ch-relax" : "ch-focus"}" x="${x0.toFixed(1)}" y="${T - 12}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${h - B - T + 12}" rx="6"/>`
        + (x1 - x0 > 44 ? `<text class="ch-tick ch-halo" x="${(x0 + 6).toFixed(1)}" y="${h - B - 8}">${esc(modeName(m))}</text>` : "");
    };
    // 有沒有基準值（暖身／等候室時的數值），有的話畫一條虛線
    // !== 是「不相等」。null 和 undefined 都代表沒有基準值。
    const hasBase = c.base !== null && c.base !== undefined;
    // 組出整張 SVG 圖放進繪圖區（只有一點的片段畫成圓點，多點的畫成折線加下方填色；
    // 完全沒有資料時在中間顯示「這段時間沒有可靠的讀數」）
    // plot.innerHTML = 一段 HTML 文字：把整張圖的 SVG 一次放進繪圖區（會換掉裡面原本的內容）。
    // SVG 裡的元素是「後畫的蓋在前面」，所以順序很重要，由下往上依序是：
    // 1. 音樂色帶：runsOf(M.modes) 找出播音樂的連續片段，filter 去掉 0（沒播），每段用 band() 畫一個色塊。
    // 2. 水平格線與 y 軸刻度：c.ticks 每個數值畫一條橫線 <line> 和左邊的數字 <text>（text-anchor="end" = 文字靠右對齊）。
    // 3. 虛線基準（有基準值時）：一條橫線加上「平靜心率 78」這樣的標籤。
    // 4. 底部段落名稱：每段（例如 Q1、Q2）的文字放在那一段的正中間（(x(a) + x(b)) / 2）。
    // 5. 折線與填色：每個有值的片段，只有 1 點（a === b）就畫小圓點；多點就畫 ch-area 填色區（從底線往上圍起來的多邊形，
    //    M 移到起點、L 畫直線、Z 封閉）和 ch-line 折線（polyline）。
    // 6. 最高點（pk >= 0 時）：大圓點加「最高 88」標籤；完全沒有資料時改在中間寫「沒有可靠的讀數」。
    // 7. 十字準線 .ch-cross：一條直線加一個圓點，先用 display:none 藏起來。
    // tabindex="0" 讓這張圖可以用 Tab 鍵選到；role="img" 加 aria-label 讓螢幕閱讀器把整張圖當成一張有說明的圖片。
    plot.innerHTML = `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" tabindex="0" role="img" aria-label="${esc(c.alt)}">
        ${runsOf(M.modes).filter((r) => r[0]).map(band).join("")}
        ${c.ticks.map((v) => `<line class="ch-gl" x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ch-tick" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
        ${hasBase ? `<line class="ch-base" x1="${L}" x2="${w - R}" y1="${y(c.base)}" y2="${y(c.base)}"/><text class="ch-tick ch-halo" x="${w - R}" y="${y(c.base) - 6}" text-anchor="end">${esc(c.baseLabel)} ${Math.round(c.base)}</text>` : ""}
        ${runsOf(M.segs).map(([g, a, b]) => `<text class="ch-tick" x="${(x(a) + x(b)) / 2}" y="${h - 8}" text-anchor="middle">${esc(segName(M, g))}</text>`).join("")}
        ${pieces.map(([, a, b]) => a === b
          ? `<circle class="ch-dot" cx="${x(a)}" cy="${y(vals[a])}" r="2.5"/>`
          : `<path class="ch-area" d="M${x(a)},${y(c.min)} L${pts(a, b).join(" L")} L${x(b)},${y(c.min)} Z"/><polyline class="ch-line" points="${pts(a, b).join(" ")}"/>`).join("")}
        ${pk >= 0
          ? `<circle class="ch-dot" cx="${x(pk)}" cy="${y(vals[pk])}" r="4.5"/><text class="ch-label ch-halo" x="${x(pk)}" y="${y(vals[pk]) - 12}" text-anchor="middle">${esc(t.peak)} ${Math.round(vals[pk])}</text>`
          : `<text class="ch-empty" x="${L + span / 2}" y="${h / 2}" text-anchor="middle">${esc(t.chartEmpty)}</text>`}
        <g class="ch-cross" style="display:none"><line y1="${T - 12}" y2="${h - B}"/><circle class="ch-dot" r="5"/></g>
      </svg>`;
    // 上面最後的 ch-cross 是「十字準線」（一條直線 + 圓點），平常隱藏，滑鼠移上去才顯示
    // 剛放進去的 <svg> 元素，之後要在它身上加事件監聽。
    const svg = plot.querySelector("svg");
    // 這張圖的資訊，給 showAt() 使用
    // { svg, tip, x, y, c, w } 是物件簡寫，x、y 是上面的座標換算函式，也一起存起來給 showAt() 用。
    const ch = { svg, tip, x, y, c, w };
    // 把位置限制在 0 ～ n-1 之間
    // Math.min(n - 1, i) 不超過最後一點，Math.max(0, ...) 不小於 0。這種「夾在範圍內」的寫法常叫做 clamp。
    const clampI = (i) => Math.max(0, Math.min(n - 1, i));
    // 用鍵盤操作時，從最高點開始
    const start = pk < 0 ? 0 : pk;
    // 滑鼠（或觸控筆）移動：把滑鼠的 x 位置換算成最接近的資料點
    // 【事件監聽】addEventListener("事件名稱", 函式)：當這個事件發生時，瀏覽器就呼叫後面的函式（回呼函式），並把事件資訊 e 傳進來。
    // pointermove = 滑鼠、觸控筆或手指在圖上移動時，會一直觸發。
    svg.addEventListener("pointermove", (e) => {
      // e.clientX 是滑鼠在視窗中的 x 位置；減掉 SVG 左邊界的位置（getBoundingClientRect().left），就得到「在圖裡面」的 x。
      const px = e.clientX - svg.getBoundingClientRect().left;
      // (px - L) / step 算出最接近第幾點，Math.round 四捨五入成整數，再用 clampI 限制範圍。
      showAt(clampI(n > 1 ? Math.round((px - L) / step) : 0), ch);
    });
    // 滑鼠離開或失去焦點：藏起十字準線
    // pointerleave = 滑鼠離開這張圖。這裡直接把 hideCross 函式交給它（不加括號，交給瀏覽器之後再呼叫）。
    svg.addEventListener("pointerleave", hideCross);
    // 用 Tab 鍵選到圖表時：顯示上次的位置（或最高點）
    // focus = 這個元素被選到（例如用 Tab 鍵移過來）；cur < 0 代表還沒選過任何點，就從 start（最高點）開始。
    svg.addEventListener("focus", () => showAt(cur < 0 ? start : clampI(cur), ch));
    // blur = 失去焦點（Tab 到別的地方去了）。
    svg.addEventListener("blur", hideCross);
    // 鍵盤左右鍵：往前／往後移一個點（無障礙設計：不用滑鼠也能看數值）
    // keydown = 按下鍵盤按鍵；e.key 是按鍵名稱，例如 "ArrowLeft"（左方向鍵）。
    svg.addEventListener("keydown", (e) => {
      // 不是左右方向鍵就不處理，交給瀏覽器照平常的方式處理（例如 Tab 換焦點）。
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      // preventDefault()：取消瀏覽器的預設行為（方向鍵本來會捲動網頁），改成我們自己的動作。
      e.preventDefault();
      // 右鍵 +1、左鍵 -1（三元運算子），從目前位置（還沒選過就從最高點）移動。
      showAt(clampI((cur < 0 ? start : cur) + (e.key === "ArrowRight" ? 1 : -1)), ch);
    });
    // 把這張圖的資訊交回給 drawReportCharts()，存進 charts 陣列。
    return ch;
  }

  // 第 i 點的數值文字（取到小數 1 位）；沒有資料顯示「—」
  // 輸入：c = 圖表定義、i = 第幾個點。回傳：要顯示的文字。誰呼叫：showAt() 的提示框、viewReport() 的資料表。
  // String(...) 把數字轉成文字。
  const cellText = (c, i) => (c.vals[i] === null ? "—" : String(Math.round(c.vals[i] * 10) / 10));

  // 在第 i 個點顯示十字準線：兩張圖的準線一起移動；只有滑鼠所在的那張圖（owner）顯示提示框，
  // 提示框裡同時列出兩張圖在這個時間點的數值。
  // 輸入：i = 第幾個點、owner = 滑鼠（或鍵盤焦點）所在那張圖的 ch 物件。
  // 改變：直接修改 DOM（準線位置、提示框內容與位置），並記下 cur = i。回傳：無。
  // 誰呼叫：drawChart() 裡加的 pointermove、focus、keydown 事件處理。
  function showAt(i, owner) {
    // 記下目前的位置，下次按方向鍵時從這裡開始移動。
    cur = i;
    // 每張圖：移動準線到第 i 點；該點沒有資料就藏起圓點
    charts.forEach((ch) => {
      // g：十字準線的群組；cx：第 i 點的 x 座標；v：這張圖第 i 點的數值。
      const g = ch.svg.querySelector(".ch-cross"), cx = ch.x(i), v = ch.c.vals[i];
      // display 設成空字串 = 拿掉 none，回到預設，也就是「顯示出來」。
      g.style.display = "";
      // setAttribute(名稱, 值) 修改元素的屬性：直線的 x1、x2 都設成 cx，就變成一條垂直線。
      const l = g.querySelector("line");
      l.setAttribute("x1", cx); l.setAttribute("x2", cx);
      // 圓點：有資料時移到 (cx, y(v))；沒資料時藏起來。
      const d = g.querySelector("circle");
      d.style.display = v === null ? "none" : "";
      // 有資料時把圓點移到這一點的位置（cx、cy 是圓心座標）。
      if (v !== null) { d.setAttribute("cx", cx); d.setAttribute("cy", ch.y(v)); }
      // 提示框只在 owner 那張圖顯示，其他圖的提示框藏起來（hidden = true）。
      ch.tip.hidden = ch !== owner;
    });
    // 小工具：建立一個 HTML 元素（用 textContent 放文字，比較安全）
    // document.createElement(tag) 在程式裡建立一個新的 HTML 元素（還沒放進網頁）。
    // 用 textContent 放文字，瀏覽器會把它當純文字，不會當成 HTML 執行，所以比 innerHTML 安全。
    // text != null 同時擋掉 null 和 undefined（!= 是比較寬鬆的不相等）。
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    // 小工具：提示框的一列（色塊、數值、圖名）
    // append() 把多個子元素依序放進 r 裡：<i>（色塊）、<b>（數值）、<span>（圖名）。
    const row = (val, name) => { const r = el("div", "ch-tip-r"); r.append(el("i"), el("b", null, val), el("span", null, name)); return r; };
    // 提示框內容：標題是「段落・時間」，下面每張圖一列
    const tip = owner.tip;
    // replaceChildren() 把提示框裡原本的內容全部換成新的元素。
    // 第一個元素是標題列（例如「Q3・放鬆 · 2:30」）；後面的 ...RCH.map(...) 為每張圖產生一列，用展開運算子「...」把陣列拆成多個參數。
    tip.replaceChildren(
      el("div", "ch-tip-h", `${stageLabel(RM, i)} · ${fmt(i * RM.stepSec)}`),
      ...RCH.map((c) => row(c.vals[i] === null ? "—" : cellText(c, i) + c.unit, c.title))
    );
    // 提示框放在準線右邊；超出圖的右邊界就改放左邊
    // let 因為下面可能會改。14 是提示框和準線之間留的間距（像素）。
    let left = owner.x(i) + 14;
    // offsetWidth 是提示框目前的寬度；如果放右邊會超出圖的寬度 w，就改放到準線左邊。
    if (left + tip.offsetWidth > owner.w) left = owner.x(i) - 14 - tip.offsetWidth;
    // 最少是 0（不超出左邊），加上 "px" 單位後設定成 CSS 的 left 位置。
    tip.style.left = Math.max(0, left) + "px";
  }
  // 藏起所有圖的十字準線和提示框
  // 輸入：無。改變：藏起所有圖的十字準線和提示框。誰呼叫：pointerleave（滑鼠離開圖）和 blur（失去焦點）事件。
  function hideCross() {
    // forEach 走過每張圖：把準線的 display 設成 "none"（藏起來），提示框設成 hidden。
    charts.forEach((ch) => { ch.svg.querySelector(".ch-cross").style.display = "none"; ch.tip.hidden = true; });
  }

  // 報告頁的副標題：報告模式是「課堂報告」；面試模式是「職缺名稱・模擬面試」
  // 輸入：run = 練習紀錄。回傳：副標題文字。誰呼叫：viewReport()（有實際資料時）。
  function runTitle(run) {
    // 報告模式：直接回傳「課堂報告」，return 之後的程式不會執行。
    if (run.kind === "present") return t.reportSubP;
    // t.tracks[領域編號] 是 [領域名稱, 職缺名稱陣列]，所以 tr[1][run.job] 是職缺名稱。
    const tr = t.tracks[run.track];
    // tr && ...：tr 不存在（例如編號超出範圍）時就停在 tr，不會因為讀 undefined 的屬性而出錯。
    const job = tr && tr[1][run.job];
    // 有職缺名稱就加上分隔符號再接「模擬面試」，沒有就只顯示「模擬面試」。
    return (job ? job + t.sep : "") + t.reportSubI;
  }

  // 用實際紀錄算出報告頁的統計小卡（四張生理數據 + speechStats 的三張說話數據），
  // 每一張的格式：[[名稱, 數值, 說明], [圖示, 0 達標 / 1 留意]]
  // 輸入：M = 實際資料的報告模型（real: true）。回傳：7 張小卡資料的陣列。誰呼叫：viewReport()。
  function realStats(M) {
    // 一次宣告好幾個變數：S = 每秒資料、base = 平靜心率、X = 小卡名稱文字表、eb = 表情基準（0～1）。
    const S = M.run.samples, base = M.hrBase, X = t.realStats, eb = M.run.exprBase;
    // 平均心率：用每秒的原始資料算
    const hrs = known(S.map((x) => x[0]));
    // 有心率資料才算平均，並四捨五入成整數；沒有就是 null（小卡顯示「—」）。
    const avgHr = hrs.length ? Math.round(avg(hrs)) : null;
    // 最高心率：用每 10 秒平均後的點（比較不受單一雜訊影響）
    const pk = peakIndex(M.hr);
    // 表情緊繃時間：負面表情比暖身時高出 8 個百分點以上的秒數比例
    // faces：有表情資料的那幾秒（x[1] 不是 null）。
    const faces = S.filter((x) => x[1] !== null);
    // x[1] - eb > 0.08：這一秒的負面表情比基準高出 0.08（= 8 個百分點）。
    // 算法：緊繃的秒數 ÷ 有表情資料的秒數 × 100 = 百分比。沒有基準或沒有資料就是 null。
    const tense = eb !== null && eb !== undefined && faces.length ? Math.round((100 * faces.filter((x) => x[1] - eb > 0.08).length) / faces.length) : null;
    // 放鬆、專注模式音樂各播了幾秒（每筆資料 = 1 秒）
    const relax = S.filter((x) => x[2] === 1).length, focus = S.filter((x) => x[2] === 2).length;
    // 心率比平靜時高 10% 以上就算偏高（標成「留意」）
    // 1.1 = 比平靜心率高 10%，和交叉比對、閉環音樂用的門檻一樣。
    const high = (v) => v !== null && base !== null && v > base * 1.1;
    // 回傳 7 張小卡：平均心率、最高心率、表情緊繃時間、音樂時間，加上 speechStats() 的 3 張。
    // ...speechStats(M.run) 用展開運算子把那 3 張「攤開」接在陣列後面，而不是變成一個陣列塞在裡面。
    // 每張小卡第二部分的 1 / 0 決定「留意」或「達標」；表情緊繃時間超過 30% 就標成留意；音樂時間一律是 0（只是資訊，不評好壞）。
    return [
      [[X.avgHr, avgHr === null ? "—" : String(avgHr), base !== null ? t.stBase.replace("{b}", Math.round(base)) : t.stNoBase], ["heart", high(avgHr) ? 1 : 0]],
      [[X.peakHr, pk < 0 ? "—" : String(Math.round(M.hr[pk])), pk < 0 ? t.stNone : t.stAt.replace("{at}", fmt(pk * M.stepSec) + t.sep + segName(M, M.segs[pk]))], ["chart", pk >= 0 && high(M.hr[pk]) ? 1 : 0]],
      [[X.tense, tense === null ? "—" : tense + "%", t.stTenseSub], ["smile", tense !== null && tense > 30 ? 1 : 0]],
      [[X.music, relax + focus ? fmt(relax + focus) : "—", relax + focus ? t.stMusicSub.replace("{r}", fmt(relax)).replace("{f}", fmt(focus)) : t.stNoMusic], ["music", 0]],
      ...speechStats(M.run)
    ];
  }
  // 說話相關的三張統計小卡：臉正對鏡頭的比例（低於 60% 標成留意）、平均語速（不是「適中」就留意）、
  // 贅字次數（8 次以上留意）。格式同 realStats。
  // 輸入：run = 練習紀錄。回傳：3 張小卡資料的陣列。誰呼叫：realStats()。
  function speechStats(run) {
    // 臉部朝向：至少要有 5 筆有效紀錄才計算
    // x[4] 是臉部朝向，只保留 0 或 1（去掉 null）。
    const eyes = run.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1);
    const eye = eyes.length >= 5 ? Math.round((100 * eyes.filter((x) => x === 1).length) / eyes.length) : null;
    // 語速：所有作答文字的字數 ÷ 說話秒數 × 60 = 每分鐘幾字（至少說 10 秒、10 個字才算）
    // || "" 和 || 0：沒有值時給預設值（空字串、0），下面計算才不會出錯。
    const text = run.speech || "", sec = run.speechSec || 0;
    // speechUnits() 計算字數：中文一個字算 1、英文一個單字算 1。
    const pace = sec >= 10 && speechUnits(text) >= 10 ? Math.round((speechUnits(text) / sec) * 60) : null;
    // fillerStats() 計算贅字（例如「然後」「那個」「嗯」「um」），回傳 { total 總次數, top 最常出現的贅字 }。
    const f = fillerStats(text);
    // paceLevel() 把每分鐘字數分成 0 太慢、1 適中、2 太快；t.paceNames 是對應的名稱。
    // 贅字小卡：有說話但沒有贅字時，說明是空字串；完全沒說話則顯示「沒有說話資料」。
    return [
      [[t.stEye, eye === null ? "—" : eye + "%", t.stEyeSub], ["eye", eye !== null && eye < 60 ? 1 : 0]],
      [[t.stPace, pace === null ? "—" : t.paceNames[paceLevel(pace)], pace === null ? t.stNoSpeech : `${pace} ${t.paceUnit}`], ["pace", pace !== null && paceLevel(pace) !== 1 ? 1 : 0]],
      [[t.stFill, text ? String(f.total) : "—", f.top ? t.stFillSub.replace("{w}", f.top) : text ? "" : t.stNoSpeech], ["filler", f.total >= 8 ? 1 : 0]]
    ];
  }

  // 圖表下方的說明文字：心率最高是多少、出現在什麼時候（和平靜心率比較），以及背景音樂共播放多久
  // 輸入：M = 實際資料的報告模型。回傳：一句說明文字。誰呼叫：viewReport()（圖表下方）。
  function realCurveNote(M) {
    // parts 是要接起來的句子陣列，下面有資料才把句子 push 進去。
    const pk = peakIndex(M.hr), parts = [];
    if (pk >= 0) {
      // 有平靜心率和沒有平靜心率用不同的句子；replace() 把句子裡的 {peak}、{at}、{base} 換成實際數字。
      // 這裡是「方法鏈」：每個 replace() 都回傳新字串，就可以接著再 .replace()。
      // （沒有平靜心率時那句沒有 {base}，所以最後一個 replace 不會換到任何東西，也不會出錯。）
      parts.push((M.hrBase !== null ? t.realCurve : t.realCurveNoBase)
        .replace("{peak}", Math.round(M.hr[pk]))
        .replace("{at}", fmt(pk * M.stepSec) + t.sep + segName(M, M.segs[pk]))
        .replace("{base}", Math.round(M.hrBase)));
    }
    // filter((x) => x[2])：音樂狀態不是 0 的秒數（0 被當成 false 而去掉），筆數就是播放秒數。
    const ms = M.run.samples.filter((x) => x[2]).length;
    // 有播過音樂（ms 不是 0）才加上這句，{m} 換成播放的分:秒。
    if (ms) parts.push(t.musicCurve.replace("{m}", fmt(ms)));
    // 用空白把各句接起來。
    return parts.join(" ");
  }

  // 向後端 /api/report 取得這次練習的 AI 回饋（只在打開報告頁時抓一次，結果存在 ses.report）。
  // 回傳 null（範例報告或沒有作答時）、{ status: "loading" }、{ status: "ok", data } 或 { status: "fail", reason }。
  // 輸入：M = 報告模型。回傳：上面說明的狀態物件。改變：第一次呼叫時會送出網路請求，結果回來後存進 ses.report 並重畫。
  // 誰呼叫：viewReport()（每次畫報告頁都會呼叫，但只有第一次真的送出請求）。
  function aiReport(M) {
    // ses 是這次練習的資料（題目、作答等），由出題的程式建立。
    const ses = state.session;
    // 範例報告、沒有練習、或沒有回答任何題目：不需要 AI 回饋
    // location.hash 是網址 # 後面的部分；includes("sample") 檢查裡面有沒有 sample 這幾個字。
    if (location.hash.includes("sample") || !ses || !ses.answers.length) return null;
    // !ses.report：還沒有任何結果，才需要送出請求（這樣就不會每次重畫都重送一次）。
    if (!ses.report) {
      // 先標成載入中，避免重畫畫面時重複送出請求
      ses.report = { status: "loading" };
      // 只有實際資料的模型才有 run（原始紀錄），範例模型沒有。
      const run = M && M.real ? M.run : null;
      // 整理要給 AI 參考的統計數字（只有數字，沒有影像）：平均／平靜／最高心率、表情緊繃比例、音樂播放秒數
      // metrics 先是空物件 {}，下面有資料的項目才一項一項加進去（沒資料的就不送）。
      const metrics = {};
      if (run) {
        // 平均心率用每秒的原始資料；avg_hr、rest_hr 這些名稱是和後端約定好的欄位名稱。
        const hrs = known(run.samples.map((x) => x[0]));
        if (hrs.length) metrics.avg_hr = avg(hrs);
        if (run.hrBase !== null && run.hrBase !== undefined) metrics.rest_hr = run.hrBase;
        // 最高心率用每 10 秒平均後的點（和報告頁顯示的一致）。
        const pk = peakIndex(M.hr);
        if (pk >= 0) metrics.peak_hr = M.hr[pk];
        const faces = run.samples.filter((x) => x[1] !== null);
        if (faces.length && run.exprBase !== null && run.exprBase !== undefined) {
          // 緊繃秒數佔有表情資料秒數的百分比（算法和 realStats() 一樣）。
          metrics.tense_pct = (100 * faces.filter((x) => x[1] - run.exprBase > 0.08).length) / faces.length;
        }
        metrics.music_sec = run.samples.filter((x) => x[2]).length;   // 每秒一筆資料，所以筆數 = 秒數
      }
      // shown 是目前介面語言的職缺名稱清單，下面用來取出職缺名稱。
      const f = state.form, shown = I18N[state.lang].tracks[f.track][1];   // 報告使用網頁介面的語言
      // 送出：練習編號、語言、領域、模式、課程主題、報告逐字稿（最多 3000 字）、職缺名稱、每題作答、統計數字
      // 【fetch 小教室】fetch(網址, 設定) 是瀏覽器內建的「向伺服器送出請求」的函式。
      // "api/report" 是相對網址，會送到同一個網站底下的 /api/report（由 Cloudflare Worker 後端處理，再去問 AI）。
      // 設定：method: "POST" 表示要「送資料過去」；headers 說明內容是 JSON 格式；body 是要送的內容，用 JSON.stringify 轉成文字。
      // track 一律送英文的領域名稱（I18N.en），後端比較好判斷；PRES.talk.slice(0, 3000) 只送逐字稿的前 3000 個字，避免太大。
      // job_label：f.job 在範圍內才取職缺名稱，否則送空字串。
      // 【Promise 小教室】fetch 不會馬上拿到結果（網路要時間），它回傳一個 Promise（「承諾之後會給你結果」的物件）。
      // 程式不會停下來等，會繼續往下執行；結果回來時，才依序執行後面 .then() 裡的函式。所以這個函式會先回傳 { status: "loading" }。
      fetch("api/report", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: ses.id, lang: state.lang, track: I18N.en.tracks[f.track][0],
          mode: ses.kind || (run ? run.kind : "interview"), course: f.course || "", talk: PRES.talk.slice(0, 3000),
          job_label: f.job < shown.length ? shown[f.job] : "", answers: ses.answers, metrics }),
      })
        // 第一個 .then：伺服器有回應時執行。async 讓這個函式裡可以用 await。
        .then(async (res) => {
          // 讀回應；成功且有逐題結果、而且不是 mock（範例）才算 ok，否則記下失敗原因
          // （mock 代表後端沒有設定 AI 金鑰 → "no_ai_key"）
          // await 會「等」這個 Promise 完成再往下：res.json() 把回應內容解析成物件。
          // 如果回應不是正確的 JSON，.catch(() => ({})) 改成回傳空物件，避免出錯（外面那層括號是為了讓 => 回傳物件，而不是被當成程式區塊）。
          const data = await res.json().catch(() => ({}));
          // res.ok 代表 HTTP 狀態碼是 200～299（成功）。
          ses.report = res.ok && Array.isArray(data.questions) && !data.mock ? { status: "ok", data }
            : { status: "fail", reason: data.mock ? "no_ai_key" : data.reason || "HTTP " + res.status };
        })
        // 網路錯誤（連不到後端）
        // .catch：fetch 本身失敗（例如沒網路、連不到後端）時執行，記成 "offline"。
        .catch(() => { ses.report = { status: "fail", reason: "offline" }; })
        // 最後一個 .then：不論成功或失敗都會執行（因為上面的 .catch 已經處理掉錯誤）。
        .then(() => {
          // AI 服務常常只是暫時太忙（HTTP 429）：第一次失敗時，先自動等 8 秒再試一次，還是失敗才請使用者按「重新產生」
          // （把 ses.report 設回 null 再重畫，aiReport() 就會重新送出）
          if (ses.report.status === "fail" && !ses.reportTries) {
            // reportTries 記下「已經自動重試過」，避免一直無限重試。
            ses.reportTries = 1;
            ses.report = { status: "loading" };
            // setTimeout(函式, 8000)：8000 毫秒 = 8 秒之後只執行一次（setInterval 是重複執行，setTimeout 只執行一次）。
            // 8 秒後把 ses.report 清成 null 再重畫，viewReport() 呼叫 aiReport() 時就會重新送出請求。
            // 使用者如果已經離開報告頁，或換了另一次練習，就不重畫。
            setTimeout(() => { ses.report = null; if (route() === "report" && state.session === ses) render(); }, 8000);
          }
          // 還在報告頁、而且是同一次練習，才重畫畫面顯示結果
          if (route() === "report" && state.session === ses) render();
        });
    }
    // 不論是不是剛送出請求，都回傳目前的狀態（第一次一定是 loading）。
    return ses.report;
  }

  // 把 AI 的結果轉成和範例逐題回饋（t.qs）相同的格式，這樣可以共用同一套畫面：
  // [題號標籤, 主題, 分數, 題目, 做得好的地方, 你說的原句, 可以改進, 改進版本, 標籤清單]
  // 輸入：data = 後端回傳的結果（data.questions 是逐題評分）。回傳：每題一個陣列的清單。誰呼叫：viewReport()（AI 回饋成功時）。
  function aiRows(data) {
    const ses = state.session;
    // 用 map 把每一題 q 轉成畫面需要的陣列格式。
    return data.questions.map((q) => {
      // 找出這一題的作答紀錄，取得原本的題目文字
      // find() 找出第一個符合條件的項目：question_id 相同的那筆作答（找不到是 undefined）。
      const main = ses.answers.find((a) => a.question_id === q.question_id);
      // 每一欄依序：題號標籤（有追問就在後面加上 t.fuOnce，中文是「・追問 1 次」）、主題、分數（toFixed(1) 保留 1 位小數，變成文字）、題目原文、
      // 做得好的地方、你說的原句、可以改進、改進版本、標籤。
      // || "" 和 || []：AI 沒給某一欄時，用空字串或空陣列代替，畫面才不會顯示 undefined。
      return [t.qLabel.replace("{n}", q.stage) + (q.followed_up ? t.fuOnce : ""), q.title || "", (q.score || 0).toFixed(1),
        main ? main.question : "", q.good || "", q.quote || "", q.improve || "", q.rewrite || "", q.tags || []];
    });
  }

  // 回饋報告頁（#report）的畫面。
  // 這個分頁有錄到練習紀錄就顯示實際資料；網址是 "#report?sample" 時一律顯示範例資料。
  // 輸入：無（讀網址、sessionStorage 裡的紀錄、state）。回傳：整個報告頁的 HTML 字串。
  // 誰呼叫：render() 在網址是 #report 時呼叫（AI 回饋回來後也會再呼叫 render() 重畫）。
  function viewReport() {
    // 網址裡有 "sample"（例如 #report?sample）就是範例模式。
    const isSample = location.hash.includes("sample");
    // real：實際資料的模型（資料太少時是 null）；M：實際模型，沒有就用範例模型
    // 範例模式就不讀實際紀錄；否則 lastRun() 讀出紀錄，再用 realModel() 整理成模型。
    const real = isSample ? null : realModel(lastRun());
    // || 的用法：real 是 null 時改用範例模型，這樣畫圖的程式一定有模型可以用。
    const M = real || sampleModel();
    // ai：AI 回饋的狀態；aiOk：AI 回饋已成功取得
    const ai = aiReport(M);
    const aiOk = ai && ai.status === "ok";
    // 範例內容只會出現在 "#report?sample"。沒有作答的練習不給分數和回饋；太短、量不到資料的練習不畫圖，
    // 而不是放上看起來像真的範例數字，以免誤導使用者。
    // empty：不是範例、也沒有 AI 回饋（代表沒有作答）；showCharts：要不要畫圖
    const empty = !isSample && !ai;
    // !!real 是把任何值轉成 true / false 的寫法（兩個「不是」= 原本的真假）。
    const showCharts = isSample || !!real;
    // 逐題回饋的資料：AI 成功 → AI 結果；範例 → 範例題目；否則沒有
    const qrows = aiOk ? aiRows(ai.data) : isSample ? t.qs : [];
    // 選到的題目超出範圍時，改選第一題
    // state.sel 是使用者在逐題回饋選的題目編號。
    if (state.sel >= qrows.length) state.sel = 0;
    // q 可能是 undefined（沒有任何題目時），下面的 HTML 會檢查 !q。
    const q = qrows[state.sel];
    // 總分：AI 給的分數，範例則是 7.4；載入中顯示「…」，沒有分數顯示「—」
    // 7.4 是範例報告的示範分數（假資料）。
    const score = aiOk ? ai.data.total : 7.4;
    // AI 回饋是不是還在產生中。
    const loading = ai && ai.status === "loading";
    // 連續三元運算子：載入中 → 「…」；AI 成功或範例 → 分數；其他 → 「—」。
    const scoreTxt = loading ? "…" : aiOk || isSample ? score : "—";
    // 逐題回饋上方的提示：沒有作答 / AI 回饋產生中 / 失敗（附「重新產生」按鈕）
    // aiNote 是連續的三元運算子：
    // 沒有 AI 回饋 → 沒作答才顯示「沒有作答」說明；載入中 → 「AI 正在產生回饋」；失敗 → 錯誤原因（{r} 換成 ai.reason）加上「重新產生」按鈕；成功 → 空字串。
    const aiNote = !ai ? (empty ? `<p class="note">${esc(t.noAnswers)}</p>` : "")
      : ai.status === "loading" ? `<p class="note" role="status">${esc(t.aiLoading)}</p>`
      : ai.status === "fail" ? `<p class="note" role="status">${esc(t.aiFail.replace("{r}", ai.reason))}</p><div><button type="button" class="btn primary small" data-action="aiRetry">${esc(t.aiRetry)}</button></div>` : "";
    // 記住目前的報告模型和圖表定義，render() 之後 drawReportCharts() 會用到
    // 一行寫了三個指定，用分號隔開。cur = -1 代表十字準線還沒有選任何點。
    RM = M; RCH = chartDefs(M); cur = -1;
    // 「查看資料表」裡的每一列：時間、階段、第一張圖的數值、心率（給不方便看圖的人使用）
    // Array.from({ length: M.n }, 函式) 建立一個有 M.n 項的陣列，每一項由函式產生（_ 是用不到的值、i 是索引）。
    // 每一列 <tr> 有四格 <td>：時間、階段名稱、第一張圖的數值、心率。最後 join("") 接成一整串。
    const rows = Array.from({ length: M.n }, (_, i) => `<tr><td>${fmt(i * M.stepSec)}</td><td>${esc(stageLabel(M, i))}</td><td>${cellText(RCH[0], i)}</td><td>${cellText(RCH[1], i)}</td></tr>`).join("");
    // 圖例：這次有出現的音樂模式（1 放鬆、2 專注）才列出來
    // includes() 檢查陣列裡有沒有某個值：這次有出現 1（放鬆）或 2（專注）才放進 used。
    const used = [1, 2].filter((m) => M.modes.includes(m));
    // 有用到的音樂模式才產生圖例；每個圖例是一個色塊 <i> 加上名稱。
    const legend = used.length ? `<div class="ch-legend">${used.map((m) => `<span><i class="${m === 1 ? "relax" : "focus"}"></i>${esc(m === 1 ? t.legendRelax : t.legendFocus)}</span>`).join("")}</div>` : "";
    // 統計小卡：實際資料用 realStats()，範例用 t.stats，其他情況不顯示
    // realStats(M) 回傳 [[s, meta], ...]，map 時用解構拆成 s 和 meta 再交給 statTile()；範例則用 t.stats 搭配 STAT_META 的第 i 項。
    const tiles = real ? realStats(M).map(([s, meta]) => statTile(s, meta)) : isSample ? t.stats.map((s, i) => statTile(s, STAT_META[i])) : [];
    // 總評文字：AI 的摘要 / 範例摘要 / 沒有作答的說明，加上資料來源的備註
    // summary 也是連續的三元運算子；最後一種情況用 + 把兩段 HTML 接起來（沒作答說明 + 實際資料備註）。
    const summary = aiOk ? `<p class="summary">${esc(ai.data.summary)}</p><p class="note">${esc(real ? t.realNoteAi : t.shortNoteAi)}</p>`
      : isSample ? `<p class="summary">${esc(t.summary)}</p>`
      : (empty ? `<p class="summary">${esc(t.noAnsHead)}</p>` : "") + (real ? `<p class="note">${esc(t.realNote)}</p>` : "");
    // 報告頁版面由上到下：標題列（含「再練一次」）→ 總分儀表 + 總評 + 統計小卡 →
    // 緊張程度與心率圖表（含圖例、說明、可展開的資料表）→ 表情與心率交叉比對 →
    // 逐題回饋（左邊是題目按鈕清單，右邊是選到那題的詳細回饋：做得好的地方、可以改進、改進版本、標籤）。
    // 改進版本裡有「〔請填入」或「[Fill in」時，多顯示一行提醒要換成自己的真實經驗。
    // 下面是報告頁 HTML 的大樣板字串（裡面不能寫註解）。重點說明：
    // ・標題列：範例模式時在標題旁多一個「範例」小標籤；副標題依情況是職缺名稱、範例說明或空白；右邊「再練一次」連到 #setup。
    // ・section.verdict：左邊是總分儀表（gaugeSvg()，沒有分數時傳 0，刻度全暗），中間疊一層文字「7.4 /10」；
    //   aria-label 給螢幕閱讀器唸總分。右邊是總評 summary 和統計小卡（有小卡才放 .grid4 格子）。
    // ・圖表區：!showCharts（不畫圖）時只放「資料不夠，沒有圖表」說明；否則放兩張圖的卡片（RCH.map(chartCard)）、圖例、說明文字、
    //   可展開的資料表 <details>（點 <summary> 才展開；表頭第一張圖在實際資料時加上「(%)」），以及 mixSection(M) 交叉比對區塊。
    // ・逐題回饋：標題、aiNote 提示；有選到題目（q 存在）時：
    //   左邊每題一顆按鈕（data-action="sel"，選中的加 on；.qbar 是分數長條，分數 × 10 = 寬度 %，例如 7 分 → 70%）；
    //   右邊是詳細回饋：q[0] 題號、q[3] 題目、q[4] 做得好的地方、q[5] 你說的原句（有才顯示，用「」括起來）、q[6] 可以改進、q[7] 改進版本、q[8] 標籤。
    // ・改進版本那裡有一個正規表達式（regex）/〔請填入|\[Fill in/：意思是「文字裡有『〔請填入』或『[Fill in』其中之一」
    //   （| 代表「或」，\[ 是指真正的左方括號，因為 [ 在 regex 裡有特殊意義要跳脫）。.test() 檢查有沒有符合，有的話多顯示一行提醒。
    return `
    <div class="wrap stack report" style="gap:24px">
      <div class="page-head">
        <div><h1 class="page-title">${esc(t.reportHead)}${isSample ? ` <span class="chip sample-badge">${esc(t.sampleBadge)}</span>` : ""}</h1><span class="muted" style="font-size:14px">${esc(real ? runTitle(M.run) : isSample ? t.reportSub : "")}</span></div>
        <a class="btn primary small" href="#setup">${esc(t.again)}</a>
      </div>
      <section class="card verdict">
        <div class="gauge" role="img" aria-label="${esc(isSample ? t.scoreAria : t.total + " " + scoreTxt + " / 10")}">
          ${gaugeSvg(aiOk || isSample ? score : 0)}
          <div class="gauge-c" aria-hidden="true">
            <div><span class="n">${scoreTxt}</span><span class="of">/10</span></div>
            <span class="muted">${esc(t.total)}</span>
          </div>
        </div>
        <div class="stack" style="flex:1 1 420px;min-width:0;gap:18px">
          ${summary}
          ${tiles.length ? `<div class="grid4">${tiles.join("")}</div>` : ""}
        </div>
      </section>

      ${!showCharts ? `<section class="card stack" style="gap:8px"><h2 style="font-size:18px">${esc(t.curveTitle)}</h2><p class="note">${esc(t.noChart)}</p></section>` : `
      <section class="card stack" style="gap:18px">
        <div class="stack" style="gap:4px"><h2 style="font-size:18px">${esc(t.curveTitle)}</h2><p class="note">${esc(t.chartHint)}</p></div>
        <div class="ch-pair">${RCH.map(chartCard).join("")}</div>
        ${legend}
        <p class="note" style="font-size:14px;color:var(--ink-2)">${esc(real ? realCurveNote(M) : t.curveNote)}</p>
        <details class="tbl">
          <summary>${esc(t.tableShow)}</summary>
          <div class="tbl-scroll"><table>
            <thead><tr><th>${esc(t.tblTime)}</th><th>${esc(t.tblPhase)}</th><th>${esc(RCH[0].title)}${real ? " (%)" : ""}</th><th>${esc(t.chartHr)} (bpm)</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </details>
      </section>

      ${mixSection(M)}`}

      <section class="stack" style="gap:12px">
        <h2 style="font-size:18px">${esc(t.perQ)}</h2>
        ${aiNote}
        ${!q ? "" : `<div class="row" style="gap:20px">
          <div class="stack" style="flex:1 1 300px;min-width:0;gap:8px">
            ${qrows.map((x, i) => `<button type="button" class="qbtn ${i === state.sel ? "on" : ""}" data-action="sel" data-value="${i}" aria-pressed="${i === state.sel}"><span class="qbtn-l"><span class="muted" style="display:block">${esc(x[0])}</span><span style="font-weight:600">${esc(x[1])}</span><span class="qbar" aria-hidden="true"><i style="width:${Number(x[2]) * 10}%"></i></span></span><b>${esc(x[2])}</b></button>`).join("")}
          </div>
          <div class="card stack" style="flex:999 1 520px;min-width:0;padding:24px;gap:18px">
            <div><span class="muted">${esc(q[0])}</span><h3 style="font-size:18px;line-height:1.5">${esc(q[3])}</h3></div>
            <div class="stack" style="gap:6px"><h4 class="h-ok" style="margin:0">${esc(t.good)}</h4><p style="margin:0">${esc(q[4])}</p></div>
            <div class="stack" style="gap:6px"><h4 class="h-warn" style="margin:0">${esc(t.fix)}</h4>
              <div class="box stack" style="gap:6px">${q[5] ? `<span class="muted" style="font-size:14px">${esc(t.youSaid)}</span><span style="font-weight:500">「${esc(q[5])}」</span>` : ""}<span>${esc(q[6])}</span></div>
            </div>
            <div class="stack" style="gap:6px"><h4 class="h-blue" style="margin:0">${esc(t.better)}</h4><p class="box blue" style="margin:0;line-height:1.8">${esc(q[7])}</p>${/〔請填入|\[Fill in/.test(q[7]) ? `<span class="muted" style="font-size:12px">${esc(t.fillNote)}</span>` : ""}</div>
            <div class="chips">${q[8].map((c) => `<span class="chip">${esc(c)}</span>`).join("")}</div>
          </div>
        </div>`}
      </section>
    </div>`;
  }

  // ==================== 12. 頂端列、render() 與換頁 ====================
  // ---------- 頂端列：網站標誌、明確的「首頁」按鈕（在首頁時隱藏）、語言切換 ----------
  // 頂端列寫在 index.html 裡，這裡只負責更新它的文字和狀態。
  // 輸入：無。改變：直接修改頂端列的文字、「首頁」按鈕是否隱藏、語言按鈕的狀態，以及 <body> 的 class。回傳：無。
  // 誰呼叫：render()（每次重畫畫面都會先更新頂端列）。
  function renderTopbar() {
    // 有 data-i18n 屬性的元素，把文字換成目前語言（例如 data-i18n="brand" → t.brand）
    // el.dataset.i18n 讀出 data-i18n 屬性的值；t[...] 用方括號取物件欄位，因為欄位名稱放在變數裡（不能寫成 t.el.dataset.i18n）。
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t[el.dataset.i18n]; });
    // $("homeBtn") 是 document.getElementById("homeBtn") 的簡寫（$ 定義在檔案前段）。
    // hidden = true 會把元素藏起來：在首頁（intro）時不需要「回首頁」按鈕。
    $("homeBtn").hidden = route() === "intro";
    // 在 <body> 上標記目前是首頁或準備頁，讓 CSS 可以套用不同的版面
    // classList.toggle(名稱, 條件)：條件為 true 就加上這個 class，false 就拿掉。
    document.body.classList.toggle("on-intro", route() === "intro");
    document.body.classList.toggle("on-prep", route() === "prep");
    // 語言切換按鈕：目前語言的那顆標成 on（aria-pressed 讓螢幕閱讀器知道是按下狀態）
    document.querySelectorAll("[data-lang]").forEach((b) => {
      b.classList.toggle("on", b.dataset.lang === state.lang);
      // setAttribute 會把 true / false 轉成文字 "true" / "false"。
      b.setAttribute("aria-pressed", b.dataset.lang === state.lang);
    });
  }

  // ---------- render：畫出目前的頁面 ----------
  // 依網址決定要用哪個 viewXxx()，把它回傳的 HTML 放進 #app 容器，
  // 再做「放進網頁之後」才能做的事：接上鏡頭影像、綁定簡報上傳、畫圖表、更新即時數值等。
  // 輸入：無（讀網址和全域狀態）。改變：整個 #app 容器的內容會被換掉，並重新接上各種東西。回傳：無。
  // 誰呼叫：onRouteChange()（換頁時）、click 事件處理（按了會改變畫面的按鈕之後）、AI 回饋回來之後等等，全檔很多地方都會呼叫。
  function render() {
    // route() 從網址 # 後面取出頁面名稱，例如 "#report?sample" → "report"；沒有 # 時是 "intro"（首頁）。
    const r = route();
    // 頁面名稱 → 產生畫面的函式；找不到就顯示首頁
    // views 是一個物件：頁面名稱 → 函式（注意這裡放的是函式本身，沒有加括號，還沒執行）。
    const views = { intro: viewIntro, setup: viewSetup, prep: viewPrep, interview: viewInterview, present: viewPresent, report: viewReport };
    // views[r]：用方括號以變數 r 當欄位名稱取值；不存在（網址亂打）時是 undefined，|| 就改用首頁。
    const view = views[r] || viewIntro;
    // 設定網頁語言（zh-Hant = 繁體中文），讓瀏覽器和螢幕閱讀器用正確的語言處理
    // document.documentElement 是 <html> 元素，設定它的 lang 屬性。
    document.documentElement.lang = state.lang === "en" ? "en" : "zh-Hant";
    // 先更新頂端列（語言、首頁按鈕）。
    renderTopbar();
    // 這行才真正「執行」view()，拿到 HTML 字串，用 innerHTML 放進 id="app" 的元素裡，畫面就換成新頁面了。
    // 注意：innerHTML 會把裡面舊的元素全部丟掉、建立新的，所以下面要把需要的東西重新接上。
    $("app").innerHTML = view();
    // 重畫後 <video> 是新的元素，要重新接上鏡頭串流
    // srcObject 是 <video> 的影像來源；把鏡頭串流（camStream）交給它，畫面上就看得到鏡頭影像。
    const v = $("camVideo");
    // 這一頁有 <video> 元素、而且鏡頭開著，才接上影像。
    if (v && state.camStream) v.srcObject = state.camStream;
    // 簡報上傳：選好檔案後先清空 input（下次選同一個檔案也會觸發），再處理檔案
    // f 是報告模式設定頁上的隱藏選檔元件（其他頁面沒有它，就是 null，下面的 if 不會執行）。
    const f = $("slideFile");
    // "change" 事件 = 使用者選好檔案。f.files[0] 是選到的第一個檔案。
    // 先清空 value 的原因：如果使用者下次又選「同一個檔案」，value 沒變就不會觸發 change；清空後就一定會觸發。
    // handleSlides() 負責讀取 .pptx / .pdf 簡報內容（寫在前面上傳檔案的區段）。
    if (f) f.addEventListener("change", () => { const file = f.files[0]; f.value = ""; handleSlides(file); });
    // 各頁面的後續處理
    // 報告頁：畫圖表（要等 HTML 放進網頁、知道寬度後才能畫）。
    if (r === "report") drawReportCharts();
    // 面試頁與報告頁：把即時數值（表情、心率、等候室進度、音樂）立刻填上，不用等下一次更新才出現。
    if (r === "interview" || r === "present") { paintExprTile(); paintHr(); paintRest(); paintMusic(); }
    // paintTx() 更新逐字稿，paintSpeech() 更新語速等說話資訊，ivShow(IVS.face) 顯示面試官頭像目前的表情圖片。
    if (r === "interview" || r === "present") { paintTx(); paintSpeech(); ivShow(IVS.face); }
    // 準備頁：更新出題進度和等候室進度。
    if (r === "prep") { paintPrep(); paintRest(); }
    // 首頁：watchReveal() 讓功能卡片捲進畫面時滑進來；updateHero() 依捲動距離移動首頁的標題和卡片。
    if (r === "intro") { watchReveal(); updateHero(); }
  }

  // 視窗大小改變時，在報告頁重畫圖表（等停止調整 0.15 秒後才畫，避免一直重畫）
  // resizeId：「等待中」的計時器編號，用來取消上一次還沒執行的重畫。
  let resizeId = null;
  // window 的 "resize" 事件：使用者拖拉視窗大小（或手機轉向）時會一直連續觸發很多次。
  window.addEventListener("resize", () => {
    // 這個技巧叫「防抖動（debounce）」：每次觸發都先取消上一個計時器，再重新等 150 毫秒；
    // 只有停下來超過 0.15 秒，才會真的重畫一次，避免拖拉時重畫幾百次造成卡頓。
    clearTimeout(resizeId);
    resizeId = setTimeout(() => { if (route() === "report") drawReportCharts(); }, 150);
  });

  // 換頁時（網址的 # 改變）要做的事：先把上一頁的東西收乾淨（停止說話、聆聽、音樂、錄製），
  // 再依新頁面開始需要的東西（計時器、語音辨識、等候室、出題…），最後畫出新頁面。
  // 輸入：無。改變：停止上一頁的各種活動、重設計時器、依新頁面啟動需要的功能，最後呼叫 render()。回傳：無。
  // 誰呼叫：網址的 # 改變時（檔案最後面的 hashchange 事件監聽），以及網頁剛打開時呼叫一次。
  function onRouteChange() {
    const r = route();
    // 停掉上一頁可能還在進行的語音、錄音、音樂
    // stopSpeaking()：停止面試官正在唸的語音（瀏覽器的語音合成）。
    stopSpeaking();
    // stopListening()：停止麥克風收音和語音辨識。
    stopListening();
    // stopMusic()：停止放鬆／專注音樂。
    stopMusic();
    // live 是 true / false：r 是這三頁之一時為 true。
    const live = r === "interview" || r === "present" || r === "prep";   // 這幾頁要保持鏡頭開著
    // 不是練習相關頁面（例如回到首頁或報告頁）才關鏡頭；練習頁之間切換時鏡頭保持開著，不用重新要權限。
    if (!live) stopCamera();
    stopRecording();   // 先存好紀錄，報告頁才讀得到
    // 重設作答計時器
    // clearInterval 停掉上一頁的作答計時器（timerId 是之前 setInterval 回傳的編號）。
    clearInterval(timerId);
    // 已經過的秒數歸零。
    seconds = 0;
    // 離開練習相關頁面時，結束心率量測
    if (!live) endHeart();
    // 面試頁或報告頁才需要計時器。
    if (r === "interview" || r === "present") {
      // 面試頁：右側先不顯示提示卡或音樂卡（"none"）。報告頁：從「報告中」階段開始。
      if (r === "interview") state.panel = "none";
      if (r === "present") state.phase = "talk";
      // 每秒加 1 並更新畫面上的計時
      // seconds++ 是「seconds 加 1」的簡寫。$("timer") 找畫面上的計時文字，找得到才更新（if (el) 避免找不到時出錯）。
      timerId = setInterval(() => { seconds++; const el = $("timer"); if (el) el.textContent = fmt(seconds); }, 1000);
    }
    // 先畫出新頁面；下面有些功能需要畫面上的元素已經存在，所以放在 render() 後面。
    render();
    // 回到頁面最上方
    // scrollTo(0, 0) 捲到最左上角，新頁面從頂端開始看。
    window.scrollTo(0, 0);
    // 面試和報告都從等候室開始：開鏡頭、量大約 30 秒的平靜心率，然後面試官唸出第一題（或開始報告計時）。
    // 沒有鏡頭時會直接跳過。
    // 瀏覽器只允許在使用者點過網頁上的東西之後才發出語音；
    // 如果是直接打開網址，語音會默默失敗，但「再唸一次題目」按鈕仍然可以用。
    // 面試頁：確保有題目、重設作答狀態、載入語音辨識
    // ensureSession() 確保有這次面試的題目；ANS.mode = "idle" 表示作答區回到「閒置」狀態；
    // loadStt() 開始載入「語音轉文字」：它會建立一個 Web Worker 在背景跑辨識模型（寫在後面語音辨識的區段）。
    // 【Web Worker 小教室】Web Worker = 瀏覽器裡的「背景小幫手」，在另一條執行緒跑很花時間的工作（例如語音辨識），
    // 主畫面就不會因為計算太重而卡住；兩邊用傳訊息（postMessage）的方式溝通。
    if (r === "interview") { ensureSession(); ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    // 報告頁：清掉上一次的報告內容、逐字稿和暖身狀態，重新開始
    // （state.session = null 會讓之後重新出題；STT.finals／STT.partial 是已確定和辨識中的逐字稿，一起清空。）
    if (r === "present") { state.session = null; PRES.talk = ""; PRES.warm = ""; PRES.group = null; STT.finals = []; STT.partial = ""; ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    // 準備頁：同時開始出題、進入等候室量心率、要求麥克風權限、下載語音辨識模型
    // fetchQuestions() 向後端 /api/start 要題目；enterWaitingRoom() 開鏡頭並開始量平靜心率；askMic() 先請使用者允許麥克風。
    // 這三件事同時進行，使用者在準備頁等待時就把能做的都先做好。
    if (r === "prep") { PREP.restDone = false; PREP.handoff = false; ANS.mode = "idle"; loadStt(); fetchQuestions(); enterWaitingRoom(); askMic(); }
    // PREP.handoff 為 true 代表「是從準備頁量完心率、自動跳過來的」。afterRest() 會開始錄製並唸出第一題。
    else if (r === "interview" && PREP.handoff) { PREP.handoff = false; afterRest(); }   // 從準備頁過來：平靜心率已經量好，直接開始
    // 直接進入面試頁或報告頁（沒有經過準備頁）：先進等候室量平靜心率。
    else if (r === "interview" || r === "present") enterWaitingRoom();
  }

  // ==================== 13. 鏡頭 ====================
  // 「開啟／關閉鏡頭」按鈕：開著就關掉，關著就打開並開始表情分析
  // async 函式：裡面可以用 await「等」一個需要時間的工作（例如開鏡頭）完成，再往下執行；它本身也會回傳一個 Promise。
  // 輸入：無。改變：開或關鏡頭，然後重畫畫面。誰呼叫：click 事件處理，按下 data-action="cam" 的按鈕時。
  async function toggleCamera() {
    // 已經開著：關掉、重畫、return 結束函式（後面不執行）。
    if (state.camStream) { stopCamera(); render(); return; }
    // await openCamera()：等鏡頭真的打開（或失敗）之後才繼續；使用者看到權限詢問視窗時，程式就停在這裡等。
    await openCamera();
    render();
    // 有成功拿到鏡頭才開始表情分析。
    if (state.camStream) startExpression();
  }
  // 打開鏡頭。鏡頭由隊友的 rPPG（從影像量心率）引擎開啟（1280×720、鎖定曝光，心率訊號才穩定），
  // 表情 CNN 則從畫面上的 <video> 讀同一個影像串流。如果 rPPG 模組載入失敗，就改用一般方式開鏡頭，照樣能用。
  // 輸入：無。改變：state.camStream（鏡頭影像串流）、state.camError（是否失敗）、HR.off、HR.status。回傳：Promise（沒有值）。
  // 誰呼叫：toggleCamera() 和 enterWaitingRoom()。
  async function openCamera() {
    // try { ... } catch (e) { ... }：try 裡任何一行出錯（包含 await 的工作失敗），就跳到 catch，e 是錯誤資訊。
    try {
      // 載入 rppg/coach.js，由它開鏡頭
      // loadCoach() 用 import() 動態載入隊友的 rppg/coach.js 模組（第一次才下載，之後重用同一個），回傳 Promise，所以要 await。
      const m = await loadCoach();
      // m.startCamera() 向瀏覽器要求鏡頭權限並打開鏡頭，成功後得到影像串流（MediaStream）。
      state.camStream = await m.startCamera();
      // 成功了，清掉之前可能留下的錯誤標記。
      state.camError = false;
      // 訂閱心率估計結果：每次有新的心率就呼叫 onHeart()（先取消舊的訂閱，避免重複）
      if (HR.off) HR.off();
      // onEstimate(onHeart) 把 onHeart 這個回呼函式交給 rPPG 引擎：引擎每算出一次心率就呼叫它。
      // 它回傳一個「取消訂閱」的函式，存在 HR.off，之後呼叫 HR.off() 就不會再收到。
      HR.off = m.onEstimate(onHeart);
      // 原本是關閉狀態才改成 live；如果正在等候室（"rest"），就保持原狀，不要打斷量測。
      if (HR.status === "off") HR.status = "live";
    } catch (e) {
      // console.warn 在瀏覽器的開發者主控台印出黃色警告，方便除錯（使用者在畫面上看不到）。
      console.warn("rPPG camera:", e);
      // 使用者拒絕權限，或電腦沒有鏡頭：換方法也沒用，直接顯示錯誤
      // NotAllowedError = 使用者按了「封鎖」；NotFoundError = 找不到鏡頭。
      if (e && (e.name === "NotAllowedError" || e.name === "NotFoundError")) { state.camError = true; return; }
      // 其他錯誤（例如 rPPG 模組載入失敗）：改用瀏覽器一般的方式開鏡頭（這時沒有心率）
      try {
        // navigator.mediaDevices.getUserMedia() 是瀏覽器內建的開鏡頭方法；video: true 要影像、audio: false 不要聲音。
        state.camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        state.camError = false;
      // e2 是第二次嘗試的錯誤；兩種方法都失敗，就標記成鏡頭錯誤，畫面會顯示提示。
      } catch (e2) { state.camError = true; }
    }
  }
  // 關閉鏡頭：停止表情分析、取消心率訂閱、關掉影像串流（鏡頭燈會熄滅）
  // 輸入：無。改變：停止表情分析與心率訂閱、關掉鏡頭、清掉 state.camStream 和 HR.hr。回傳：無。
  // 誰呼叫：toggleCamera()（使用者按關閉）、onRouteChange()（離開練習頁）、enterWaitingRoom()（開鏡頭期間使用者已經換頁）。
  function stopCamera() {
    stopExpression();
    // 有訂閱過心率才取消，取消後設成 null，避免重複取消。
    if (HR.off) { HR.off(); HR.off = null; }
    // 記下關鏡頭時是否正在等候室量心率
    const wasResting = HR.status === "rest";
    // 由 rPPG 引擎開的鏡頭交給它關；一般方式開的就逐一停止每個影像軌道
    if (coach && state.camStream) coach.stopCamera();
    // getTracks() 取得串流裡所有的軌道（這裡只有影像軌道），forEach 逐一呼叫 stop()，鏡頭才會真的關掉、指示燈熄滅。
    else if (state.camStream) state.camStream.getTracks().forEach((tr) => tr.stop());
    // 清掉串流，畫面和其他函式就知道「鏡頭已關」。
    state.camStream = null;
    // 心率設回 null（沒有資料），畫面就不會顯示舊的心率。
    HR.hr = null;
    // 在等候室時關掉鏡頭：沒有平靜心率基準，直接進入題目
    // finishRest(true)：讀數不夠就沒有平靜心率基準，true 代表結束後接著進入下一步（唸題目）。
    if (wasResting) finishRest(true);
    // 正在即時量測時，改成關閉狀態。
    else if (HR.status === "live") HR.status = "off";
  }

  // ==================== 14. 表情分析：我們自己訓練的 CNN，在瀏覽器裡執行 ====================
  // 流程：鏡頭畫面 → MediaPipe 臉部偵測器（找出臉在哪裡）→ 以臉為中心裁成正方形、轉灰階、縮成 48×48
  //   → 表情 CNN（卷積神經網路，models/expression_cnn.onnx，用 cnn/train_expression_cnn.ipynb 訓練）→ 每種表情的機率
  //   （7 種表情；如果用的是 FERPlus 版本的模型，會多一種「輕蔑」，共 8 種）。
  // 全部在這台裝置上執行，不會上傳任何畫面。這些函式庫只在鏡頭打開時才下載。
  // 緊繃程度 = 負面表情（生氣 + 厭惡 + 害怕 + 難過 + 輕蔑）的機率加總，再和使用者自己暖身時的數值比較。
  // 單一負面類別的辨識不太準（FERPlus 測試：害怕 35%、厭惡 17%、輕蔑約 0%），所以從不單獨使用某一類。
  // onnxruntime-web（在瀏覽器執行 ONNX 格式模型的函式庫）的 CDN 網址
  // CDN = 內容傳遞網路，很多公開的函式庫放在上面，網頁可以直接從網址下載。網址裡的 @1.20.1 是固定的版本號，避免新版改壞功能。
  const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
  // MediaPipe 視覺工具（Google 的臉部偵測等）的 CDN 網址
  const MP_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  // MediaPipe 臉部偵測模型檔（BlazeFace 短距離版，適合鏡頭前的臉）
  const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
  // "contempt"（輕蔑）只有 FERPlus 版本的模型才有；一般 7 類的模型沒有這個標籤，加總時自然不會算到。
  const NEGATIVE = ["angry", "disgust", "fear", "sad", "contempt"];   // 算作負面的表情；"contempt"（輕蔑）只有 FERPlus 模型才有
  // 每秒 4 次就夠看出表情變化，又不會讓電腦太忙（每次分析都要跑一次 CNN）。
  const EXPR_FPS = 4;            // 每秒分析幾次
  // 30000 毫秒 = 30 秒。
  const WARMUP_MS = 30000;       // 看到臉之後的前 30 秒（和準備頁量平靜心率的時間一樣） = 使用者自己的表情基準
  // 表情分析的所有狀態：
  // ready 載入中的 Promise、session ONNX 模型、detector 臉部偵測器、meta 標籤與輸入設定、crop 裁切用的畫布、
  // running 是否在執行、timer 下次分析的計時器、status 狀態、probs 平滑後的各表情機率、face 臉的位置、
  // baseline 暖身時的負面表情比例、warm 暖身期間收集的數值、warmStart 暖身開始時間、facing 臉是否正對鏡頭
  // expr 是一個物件，把表情分析的所有狀態集中放在一起，其他函式都讀寫這個物件。
  // （物件用 const 宣告，代表 expr 永遠指向同一個物件，但物件「裡面」的欄位還是可以改。）
  const expr = {
    ready: null, session: null, detector: null, meta: null, crop: null,
    running: false, timer: 0, status: "off",   // 狀態：off 關閉 | loading 載入中 | fail 失敗 | warm 暖身中 | live 正常分析
    probs: null, face: null, baseline: null, warm: [], warmStart: 0, facing: null,
  };
  // window 是瀏覽器的全域物件；掛上去之後，在主控台輸入 coachExpression 就能看到目前的表情狀態。
  window.coachExpression = expr;   // 掛到 window 上，方便在瀏覽器主控台檢查

  // 動態載入一個外部 JavaScript 檔（加一個 <script> 標籤），載入完成或失敗時通知（回傳 Promise）
  // 輸入：src = 腳本的網址。回傳：Promise，載入成功時完成（resolve），失敗時被拒絕（reject）。
  // 誰呼叫：loadExpression()（載入 onnxruntime-web）。
  function loadScript(src) {
    // new Promise((res, rej) => { ... })：自己建立一個 Promise。res 是「成功時要呼叫的函式」、rej 是「失敗時要呼叫的函式」。
    return new Promise((res, rej) => {
      // 建立一個新的 <script> 元素。
      const el = document.createElement("script");
      // 設定網址；onload（下載並執行完）時呼叫 res 表示成功；onerror（下載失敗）時呼叫 rej 並附上錯誤訊息。
      el.src = src; el.onload = res; el.onerror = () => rej(new Error("Could not load " + src));
      // appendChild 把 <script> 放進 <head>，瀏覽器這時才開始下載並執行它。
      document.head.appendChild(el);
    });
  }

  // 載入表情分析需要的所有東西（只載入一次，之後直接回傳同一個 Promise）：
  // onnxruntime-web、表情標籤檔、表情 CNN 模型、MediaPipe 臉部偵測器。
  // 輸入：無。回傳：Promise（全部載入完成時完成）。改變：載入成功後把 meta、session、detector 存進 expr。
  // 誰呼叫：startExpression()。
  function loadExpression() {
    // 已經在載入或載好了，就直接回傳同一個 Promise，不會重複下載。
    if (expr.ready) return expr.ready;
    // (async () => { ... })() 是「立刻執行的 async 箭頭函式」：定義完馬上呼叫，得到的 Promise 存進 expr.ready。
    expr.ready = (async () => {
      // 1. 載入 onnxruntime-web，設定它的 WebAssembly（瀏覽器裡跑得很快的程式格式）檔案位置
      // window.ort 是 onnxruntime-web 載入後掛在 window 上的物件；還沒有才下載。
      if (!window.ort) await loadScript(ORT_URL + "ort.wasm.min.js");
      // wasmPaths 告訴它去哪裡下載 .wasm 檔案（和 JS 放在同一個 CDN 資料夾）。
      ort.env.wasm.wasmPaths = ORT_URL;
      ort.env.wasm.numThreads = 1;   // 只用單執行緒：這樣網站不需要設定跨來源隔離（cross-origin isolation）標頭也能執行
      // 2. 同時下載：標籤設定檔、CNN 模型、MediaPipe 視覺函式庫
      // Promise.all([...])：同時開始好幾個需要時間的工作，等「全部」都完成才繼續，結果依序放進陣列；
      // [meta, session, vision] 用解構把三個結果分別取出來。任何一個失敗，整個就算失敗（跳到外面的 catch）。
      // 同時下載比一個接一個下載快。
      const [meta, session, vision] = await Promise.all([
        // 第 1 個：fetch 下載標籤設定檔；r.ok 不是 true（例如 404 找不到檔案）就 throw 丟出錯誤；成功就用 r.json() 解析成物件。
        fetch("models/expression_labels.json").then((r) => { if (!r.ok) throw new Error("labels " + r.status); return r.json(); }),
        // 第 2 個：用 onnxruntime 讀入我們訓練好的 CNN 模型檔，executionProviders: ["wasm"] 表示用 WebAssembly 在 CPU 上執行。
        ort.InferenceSession.create("models/expression_cnn.onnx", { executionProviders: ["wasm"] }),
        // 第 3 個：import() 動態載入 MediaPipe 的模組檔（.mjs）。
        import(MP_URL + "/vision_bundle.mjs"),
      ]);
      // 3. 建立臉部偵測器：用 CPU 執行、VIDEO 模式（連續影格）、信心度至少 0.5 才算找到臉
      // FilesetResolver 告訴 MediaPipe 去哪裡下載它自己需要的 wasm 檔案。
      const fileset = await vision.FilesetResolver.forVisionTasks(MP_URL + "/wasm");
      // 建立臉部偵測器：modelAssetPath 是偵測模型檔網址；0.5 = 50%，偵測器有五成以上把握才算找到臉。
      const detector = await vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: "CPU" },
        runningMode: "VIDEO", minDetectionConfidence: 0.5,
      });
      // Object.assign 把三個結果一次存進 expr 物件（{ meta, session, detector } 是物件簡寫）。
      Object.assign(expr, { meta, session, detector });
    })();
    // .catch() 處理 Promise 失敗的情況：把 expr.ready 清成 null，下次呼叫 loadExpression() 才會重新嘗試。
    expr.ready.catch(() => { expr.ready = null; });   // 載入失敗時清掉，下次開鏡頭可以再試一次
    // 回傳這個 Promise，呼叫的人可以 await 它。
    return expr.ready;
  }

  // 開始表情分析：重設狀態 → 載入模型 → 進入暖身並開始每秒 4 次的分析迴圈
  // 輸入：無。改變：expr 的狀態，並啟動分析迴圈。回傳：Promise。
  // 誰呼叫：toggleCamera()（開鏡頭後）和 enterWaitingRoom()（等候室開始時）。
  async function startExpression() {
    // 已經在跑了就不重複開始。
    if (expr.running) return;
    // 一次把好幾個欄位重設：狀態改成 loading（載入中），清掉舊的結果和暖身資料。
    Object.assign(expr, { running: true, status: "loading", probs: null, face: null, baseline: null, warm: [], warmStart: 0 });
    // 先更新畫面上的表情小卡，顯示「載入中」。
    paintExprTile();
    try {
      // 等模型和偵測器全部載好；第一次可能要好幾秒（要下載模型）。
      await loadExpression();
    } catch (e) {
      // 印出載入失敗的原因（例如網路斷線、模型檔找不到），方便開發時除錯。
      console.warn("Expression model:", e);
      // 載入失敗：標記 fail，小卡會顯示「無法使用」，然後 return 結束。
      Object.assign(expr, { running: false, status: "fail" });
      paintExprTile();
      return;
    }
    if (!expr.running) return;   // 載入期間鏡頭已經被關掉：不用開始
    // 進入暖身：前 30 秒收集使用者自己的表情基準。
    expr.status = "warm";
    // 開始第一次分析，之後它會自己排定下一次。
    tickExpression();
  }

  // 停止表情分析並清掉結果
  // 輸入：無。改變：停掉下一次的分析計時器，清掉表情結果。誰呼叫：stopCamera()。
  function stopExpression() {
    // clearTimeout 取消還沒執行的 setTimeout（expr.timer 是它的編號），迴圈就不會再繼續。
    clearTimeout(expr.timer);
    // running: false 讓 tickExpression() 下一次檢查時就停止；status 改回 off，結果清成 null。
    Object.assign(expr, { running: false, status: "off", probs: null, face: null });
  }

  // 分析迴圈的一次：分析一張畫面 → 更新表情小卡 → 畫臉部框線 → 排定下一次。
  // 下一次的等待時間會扣掉這次分析花的時間，讓頻率大約維持每秒 4 次。
  // 輸入：無。改變：expr 的分析結果與畫面。回傳：Promise。
  // 誰呼叫：startExpression() 呼叫第一次，之後每一次結束時用 setTimeout 呼叫自己（這種「自己排定自己」的寫法形成一個迴圈）。
  async function tickExpression() {
    // running 已經被設成 false（鏡頭關了）就停止迴圈。
    if (!expr.running) return;
    // performance.now() 是很精確的「目前時間」（毫秒），用來量這次分析花了多久。
    const started = performance.now();
    // analyzeFrame() 分析一張畫面（臉部偵測 + CNN）；某一張出錯只印警告，不讓整個迴圈停掉。
    try { await analyzeFrame(); } catch (e) { console.warn("Expression frame:", e); }
    // 更新表情小卡和臉部框線。
    paintExprTile();
    // drawFaceBox() 在鏡頭畫面上畫出臉的框線（寫在後面的區段）。
    drawFaceBox();
    // 1000 / EXPR_FPS = 250 毫秒（每秒 4 次）；減掉這次分析已經花的時間，就是還要等多久。
    // Math.max(0, ...) 避免分析太慢時算出負數。
    expr.timer = setTimeout(tickExpression, Math.max(0, 1000 / EXPR_FPS - (performance.now() - started)));
  }

  // 【這一段程式（app.js 的後半部）在做什麼？】
  // 依序包含：表情分析（鏡頭 → 找臉 → CNN → 表情機率）、心率（rPPG）與放鬆音樂、說話數據（語速、贅字）、
  // 語音轉文字、作答流程、報告模式、暖身對話、逐字稿區塊、文字轉語音，最後是「事件處理」和啟動程式。
  // 閱讀小提醒：
  // - $("某個id") 是前面定義的小工具，等於 document.getElementById("某個id")，用來找到網頁上的某個元素。
  // - t 是「目前語言的文字包」（中文或英文），例如 t.expr.warm 就是「暖身中」這句話在目前語言的寫法。
  // - state 是整個 App 共用的狀態物件（目前語言、表單內容、這次練習的資料…），很多函式都會讀它、改它。
  // - route() 會回傳目前在哪一頁（網址 # 後面的字，例如 "interview"）。
  // 負面表情比例：把 p（各表情機率）中屬於 NEGATIVE 的那幾類加起來（0～1）
  // 【函式 negativeShare(p)】
  // 什麼是「函式」？就是一段取了名字、可以重複使用的程式：給它輸入（參數），它算完把結果交回來（回傳值）。
  // 這裡用的是「箭頭函式」寫法：(p) => 算式，意思等於 function (p) { return 算式; }。
  // 輸入：p ＝ 一個「陣列」（陣列 = 一排有順序的資料，用 p[0]、p[1]… 依位置取出），裝著每一種表情的機率。
  //       p 的順序和 expr.meta.labels（表情名稱清單）一一對應：labels[i] 這個表情的機率就是 p[i]。
  // 回傳：負面表情（列在 NEGATIVE 陣列裡的那幾種）的機率加總，是 0～1 之間的小數，例如 0.15 代表 15%。
  // 誰呼叫：analyzeFrame()（暖身時收集基準）、exprLevel() 與 tensePct()（判斷緊不緊張）、錄製紀錄的程式。
  // reduce 是陣列的方法：從第一個走到最後一個元素，把結果一路累積到 sum；最後面的 0 是 sum 的起始值。
  // (sum, label, i) => ... 這個交給 reduce、由 reduce 每走一格就呼叫一次的函式，叫做「回呼函式（callback）」。
  // NEGATIVE.includes(label) 問「這個表情名稱有沒有在負面清單裡」，得到 true 或 false。
  // 「條件 ? A : B」叫「三元運算子」：條件成立就取 A，否則取 B（是 if/else 的簡短寫法）。
  // 所以整行的意思：是負面表情就把它的機率 p[i] 加進總和，不是就加 0。
  const negativeShare = (p) => expr.meta.labels.reduce((sum, label, i) => sum + (NEGATIVE.includes(label) ? p[i] : 0), 0);

  // 分析目前鏡頭的一張畫面：找臉 → 判斷臉是否正對鏡頭 → 裁出臉 → 丟進 CNN → 得到各表情機率 → 暖身時累積基準。
  // 【函式 analyzeFrame()】── 整個表情分析最核心的函式
  // 做什麼：拿鏡頭「現在這一格畫面」，完成上面說的 6 個步驟，把結果存進 expr 物件
  //         （expr.face 臉的位置、expr.facing 是否正對鏡頭、expr.probs 平滑後的表情機率、expr.baseline 個人基準）。
  // 輸入：沒有參數，直接從網頁上的 <video id="camVideo"> 讀畫面。
  // 回傳：不回傳有用的值；它的工作是「改變」expr 裡的資料，之後再由 paintExprTile()、drawFaceBox() 畫到畫面上。
  // 誰呼叫：前面的表情分析迴圈，大約每秒 4 次（EXPR_FPS = 4）。
  // 為什麼前面有 async？因為第 5 步執行 CNN 要花一點時間，結果是一個「Promise」。
  //   Promise 可以想成「一張取貨單」：工作還在背景做，做完才拿得到結果。
  //   在 async 函式裡寫 await，意思是「在這裡等取貨單兌現，拿到結果再往下執行」，等待期間網頁不會卡住。
  async function analyzeFrame() {
    // const 宣告一個「變數」：變數就像貼了名字的盒子，用來存放資料。
    // const 代表這個名字之後不會再指向別的東西；let 宣告的變數則可以重新指定值。
    const video = $("camVideo");
    const r = route();
    // 只在面試頁和報告頁分析；影片還沒準備好（readyState < 2 代表還沒有畫面）也先不做
    // || 是「或」、&& 是「且」、! 是「不是」；這行任一條件成立就 return（直接結束這個函式，不往下做）。
    // "present" 是報告模式的練習頁（不是最後的回饋報告頁）。videoWidth 是 0 代表還沒拿到畫面尺寸。
    if ((r !== "interview" && r !== "present") || !video || video.readyState < 2 || !video.videoWidth) return;
    // 步驟 1：用 MediaPipe 找出畫面中所有的臉
    // performance.now() 是「網頁打開到現在經過幾毫秒」，偵測器需要知道這是哪個時間點的畫面。
    // .detections 是偵測結果的陣列，一張臉一個元素；每個元素裡有 boundingBox（臉框）和 keypoints（臉部關鍵點）。
    const dets = expr.detector.detectForVideo(video, performance.now()).detections;
    // 陣列長度是 0（!dets.length 為 true）代表畫面裡沒有臉：清掉臉的位置、標記沒正對鏡頭，然後結束。
    if (!dets.length) { expr.face = null; expr.facing = false; return; }
    // 有好幾張臉時，取面積最大的那張（通常是離鏡頭最近的使用者）
    // area(d)：一個小函式，輸入一個偵測結果 d，回傳臉框面積 = 寬 × 高。
    const area = (d) => d.boundingBox.width * d.boundingBox.height;
    // 用 reduce 兩兩比較：a 是目前最大的那張臉，b 是下一張；b 比較大就換成 b。走完一輪剩下的就是最大的臉。
    const det = dets.reduce((a, b) => (area(b) > area(a) ? b : a));
    // box 有 originX、originY（臉框左上角座標）以及 width、height（寬、高），單位是影片的像素。
    const box = det.boundingBox;
    // 步驟 2：估計「眼神接觸」：臉正對鏡頭時，鼻尖會在兩眼中間（關鍵點順序：右眼、左眼、鼻尖…）。
    // 鼻尖偏離兩眼中點的距離小於眼距的 30% 就算正對。注意：這量的是頭的方向，不是眼睛實際看哪裡。
    // （更正說明：這一步其實是「臉部朝向／頭的方向」檢查，不是真正的眼神追蹤；畫面上叫「眼神接觸」只是方便理解。）
    // keypoints 可能不存在，|| [] 的意思是：沒有的話就當作空陣列，避免後面讀取時出錯。
    const kp = det.keypoints || [];
    if (kp.length >= 3) {
      // kp[0] 是右眼、kp[1] 是左眼，x 是水平位置；Math.abs 取絕對值（只要距離、不要正負號）。
      // 最後的 || 1：如果眼距剛好算出 0，就改用 1，避免下一行「除以 0」。
      const eyeDist = Math.abs(kp[1].x - kp[0].x) || 1;
      // (兩眼 x 相加) / 2 = 兩眼中點；鼻尖 kp[2].x 減掉中點 = 鼻子往左或右偏了多少；
      // 再除以眼距，變成「偏了幾個眼距」，這樣不管人離鏡頭遠或近都能用同一個門檻 0.3 比較。
      // 比較的結果（true 或 false）直接存進 expr.facing。
      expr.facing = Math.abs(kp[2].x - (kp[0].x + kp[1].x) / 2) / eyeDist < 0.3;
    // 關鍵點不到 3 個時無法判斷，存 null（null 代表「沒有資料」，和 false「確定沒正對」不一樣）。
    } else expr.facing = null;

    // 步驟 3：以臉為中心裁出正方形，邊長是臉框的 1.15 倍（留一點邊），接近 FER2013 訓練資料裡臉的取景方式；
    // 裁切範圍不能超出畫面
    // 一行宣告兩個變數：vw、vh 是影片原始畫面的寬和高。
    const vw = video.videoWidth, vh = video.videoHeight;
    // side：正方形邊長。先取臉框寬高中較大的 × 1.15，再用 Math.min 確保不會比畫面還大。
    // 1.15 是「魔術數字」（直接寫在程式裡的數字），這裡的意義是：在臉的四周多留 15% 的邊。
    const side = Math.min(Math.max(box.width, box.height) * 1.15, vw, vh);
    // sx、sy：正方形左上角。「臉框中心 − 半個邊長」讓臉在正中間；
    // Math.max(0, …) 不讓它小於 0（超出左／上邊），Math.min(…, vw - side) 不讓它超出右／下邊。
    const sx = Math.min(Math.max(0, box.originX + box.width / 2 - side / 2), vw - side);
    const sy = Math.min(Math.max(0, box.originY + box.height / 2 - side / 2), vh - side);
    // 記下臉的位置（drawFaceBox() 畫框線時用）
    // { ... } 這種寫法建立一個「物件」：物件就是把好幾個「名稱: 值」包在一起的資料，用 expr.face.x 這樣取出。
    // 只寫 vw 等於 vw: vw 的簡寫。
    expr.face = { x: sx, y: sy, size: side, vw, vh };

    // 步驟 4：準備 CNN 的輸入。S 是輸入大小（48），mean / std 是訓練時用的正規化數值，inputName 是模型輸入的名稱
    // 這行叫「解構賦值」：一次從 expr.meta.input 物件裡拿出 size、mean、std、name 四個值，
    // 並把 size 改名成 S、name 改名成 inputName。
    // 什麼是「正規化」？把數字換算到模型訓練時習慣的範圍：(數值 − 平均 mean) ÷ 標準差 std。
    // 訓練時怎麼處理圖片，使用時就必須用一模一樣的方式處理，模型才會準。
    const { size: S, mean, std, name: inputName } = expr.meta.input;
    // 第一次才建立一個 S×S 的隱藏畫布，之後重複使用；把臉縮小畫上去再讀出像素
    // Object.assign 把 { width: S, height: S } 的設定複製到新畫布上；這個畫布沒有放進網頁，所以使用者看不到。
    if (!expr.crop) expr.crop = Object.assign(document.createElement("canvas"), { width: S, height: S });
    // willReadFrequently: true 告訴瀏覽器「我們會常常讀像素」，讓它用比較快的方式存放畫布資料。
    const ctx = expr.crop.getContext("2d", { willReadFrequently: true });
    // drawImage 的 9 個參數：來源（影片）、來源裁切的 x, y, 寬, 高，然後是畫到畫布上的 x, y, 寬, 高。
    // 等於「從影片剪下臉的正方形，縮小成 S×S（48×48）貼到小畫布上」。
    ctx.drawImage(video, sx, sy, side, side, 0, 0, S, S);
    // getImageData(...).data 是一長串數字：每個像素依序有 R、G、B、A（紅、綠、藍、透明度）4 個值，每個 0～255。
    const px = ctx.getImageData(0, 0, S, S).data;
    // 每個像素（RGBA 四個值）轉成灰階亮度 0～1（人眼對綠色最敏感，所以綠色權重最大），再做正規化
    // Float32Array 是「裝小數的陣列」，長度 S×S = 48×48 = 2304 格，一格放一個像素的灰階值，這正是 CNN 要的格式。
    const input = new Float32Array(S * S);
    // for 迴圈：i 從 0 開始，每次加 1，一直做到 S*S − 1，也就是每個像素都處理一次。
    for (let i = 0; i < S * S; i++) {
      // 第 i 個像素的 R、G、B 分別在 px[i*4]、px[i*4+1]、px[i*4+2]（因為每個像素佔 4 格）。
      // 0.299、0.587、0.114 是國際標準的灰階換算比例；最後除以 255 把 0～255 變成 0～1。
      const gray = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
      // 正規化：減掉平均、除以標準差，存進輸入陣列的第 i 格。
      input[i] = (gray - mean) / std;
    }
    // 步驟 5：執行 CNN。輸入形狀 [1, 1, S, S] = 1 張圖、1 個顏色通道（灰階）、S×S 像素
    // ort 是 ONNX Runtime（在瀏覽器裡執行 AI 模型的函式庫）；Tensor 是模型吃的「多維陣列」資料格式。
    // { [inputName]: ... } 的中括號表示：用 inputName 變數「裡面的值」當作物件的欄位名稱。
    // session.run 回傳 Promise，所以用 await 等模型算完。
    const out = await expr.session.run({ [inputName]: new ort.Tensor("float32", input, [1, 1, S, S]) });
    // 模型輸出的是 logits（還沒轉成機率的分數），用 softmax 換成加總為 1 的機率；
    // 先減掉最大值再取 exp，是為了避免數字太大溢位
    // Array.from 把模型輸出（特殊的數字陣列）轉成一般陣列，方便使用 map、reduce 等方法。
    // 什麼是 softmax？把一組任意大小的分數，轉成「每個都在 0～1、全部加起來剛好是 1」的機率：
    //   第 i 類的機率 = e^(分數i) ÷ (所有 e^(分數) 的總和)。分數越高，機率越大。
    const logits = Array.from(out[expr.meta.output.name].data);
    // ...logits 是「展開運算子」：把陣列拆成一個一個的數字交給 Math.max，找出最大的分數。
    const top = Math.max(...logits);
    // map 是陣列方法：對每個元素做同樣的計算，產生一個「新陣列」。這裡每個分數都先減掉最大值再取 e 的次方。
    // 減掉同一個數不會改變最後的機率比例，但可以讓數字不會大到超出電腦能表示的範圍。
    const exps = logits.map((v) => Math.exp(v - top));
    // 把所有 e 次方的值加起來，當作分母。
    const total = exps.reduce((a, b) => a + b, 0);
    // 每個值除以總和 → 得到機率，全部加起來等於 1。
    const p = exps.map((v) => v / total);
    // 平滑處理：新結果只佔 30%，舊結果佔 70%（大約平均最近一秒），表情標籤才不會一直跳動
    // 什麼是「平滑」？不要只看這一格畫面，而是把新結果和舊結果混在一起，讓數字變化比較穩定、不會亂跳。
    // 這種算法叫 EMA（指數移動平均）：新的平滑值 = 舊值 × 0.7 + 新值 × 0.3。
    // 越舊的畫面影響越小（每過一格就再乘一次 0.7）；每秒約 4 格，所以大約反映最近一秒的狀況。
    // 三元運算子：expr.probs 已經有舊值 → 做平滑；第一次還沒有舊值 → 直接用這次的結果 p。
    expr.probs = expr.probs ? expr.probs.map((v, i) => v * 0.7 + p[i] * 0.3) : p;

    // 步驟 6：暖身期間收集負面表情比例，滿 30 秒後取平均當作這位使用者的基準，進入正常分析
    // expr.status 是 "warm" 代表還在暖身（前 30 秒），這段時間在建立「這個人平常的表情基準」。
    if (expr.status === "warm") {
      // 第一次進來時記下暖身開始的時間（0 被當成「還沒開始」）。
      if (!expr.warmStart) expr.warmStart = performance.now();
      // push 把一個新值加到陣列最後面：把這一格的負面表情比例存起來，暖身結束時要算平均。
      expr.warm.push(negativeShare(expr.probs));
      // 現在時間 − 開始時間 ≥ 30000 毫秒（WARMUP_MS = 30 秒）→ 暖身結束。
      if (performance.now() - expr.warmStart >= WARMUP_MS) {
        // 平均值 = 全部加總 ÷ 筆數。這就是這位使用者「平常狀態」的負面表情比例，之後都拿它當比較基準。
        expr.baseline = expr.warm.reduce((a, b) => a + b, 0) / expr.warm.length;
        // 狀態改成 "live"：開始正式分析、顯示緊繃等級。
        expr.status = "live";
      }
    }
  }

  // 表情緊繃等級：0 放鬆、1 略緊繃、2 緊繃。看的是「比這位使用者自己暖身時負面多少」：
  // 多 8 個百分點以上是略緊繃，多 20 個百分點以上是緊繃
  // 【函式 exprLevel()】
  // 輸入：無（直接讀 expr.probs 和 expr.baseline）。
  // 回傳：0、1、2 三種等級之一。
  // 誰呼叫：paintExprTile()（顯示在表情小卡上）。
  // 為什麼要跟「自己的基準」比？因為每個人天生的表情不同，有人平常看起來就比較嚴肅；
  // 跟自己的平常狀態比，才不會把天生臉比較臭的人誤判成緊張。
  function exprLevel() {
    // d = 現在的負面比例 − 暖身時的負面比例，例如 0.30 − 0.12 = 0.18（多了 18 個百分點）。
    const d = negativeShare(expr.probs) - expr.baseline;
    // 連續的三元運算子，從左往右看：d > 0.2 → 2；否則 d > 0.08 → 1；都不是 → 0。
    return d > 0.2 ? 2 : d > 0.08 ? 1 : 0;
  }

  // 目前機率最高的表情：回傳 { name 表情名稱（目前語言）, pct 機率百分比 }
  // 【函式 topExpression()】
  // 輸入：無（讀 expr.probs）。
  // 回傳：一個物件 { name, pct }，例如 { name: "中性", pct: 82 }。
  // 誰呼叫：paintExprTile()（暖身時顯示目前表情）、drawFaceBox()（臉框上方的標籤）。
  function topExpression() {
    // 先找出最大的機率，再用 indexOf 找它在陣列裡的位置 i，i 就是「最可能的表情」的編號。
    const i = expr.probs.indexOf(Math.max(...expr.probs));
    // t.expr.names 是翻譯表，把英文標籤（例如 "happy"）換成目前語言的名稱；找不到翻譯就直接顯示英文標籤。
    // Math.round(機率 × 100) 把 0.823 變成 82（百分比，四捨五入到整數）。
    return { name: t.expr.names[expr.meta.labels[i]] || expr.meta.labels[i], pct: Math.round(expr.probs[i] * 100) };
  }

  // 把即時表情結果寫進「表情」小卡；鏡頭關著時，保留原本的預設值不動。
  // 【函式 paintExprTile()】
  // 做什麼：把表情分析的結果顯示在畫面上。報告模式是右側的一行文字（pExpr），面試模式是一張小卡（mExpr）。
  // 輸入：無（讀 expr 的狀態）。回傳：無；它直接修改網頁上元素的文字和樣式。
  // 誰呼叫：表情分析迴圈每分析完一次就會呼叫，讓畫面跟著更新；render() 重畫頁面後也會呼叫一次。
  function paintExprTile() {
    const pe = $("pExpr");   // 報告模式：右側卡片裡的一行文字
    // 找得到 pExpr 這個元素（代表現在是報告模式的畫面），而且表情分析有在運作，才更新它。
    if (pe && expr.status !== "off") {
      // 一串三元運算子，依序判斷：載入中 → 「…」；沒看到臉或還沒有結果 → 「—」；
      // 正常分析中 → 顯示緊繃等級文字；其他（暖身中）→ 顯示「暖身中」。
      pe.textContent = expr.status === "loading" ? "…"
        : !expr.face || !expr.probs ? "—"
        : expr.status === "live" ? t.expr.levels[exprLevel()] : t.expr.warm;
    }
    // 面試模式：即時分析面板裡的表情小卡（大字數值 + 小字說明）
    const tile = $("mExpr");
    // 沒有這張小卡（不在面試頁）或表情分析關閉：不用畫，直接結束。
    if (!tile || expr.status === "off") return;
    // 取個短名字 E，後面少打一些字。
    const E = t.expr;
    // let 宣告三個可以再改的變數：value 大字、note 小字、warn 是否用警示顏色，先給預設值。
    let value = "—", note = "", warn = false;
    // 依狀態決定顯示內容：載入中 / 失敗 / 找不到臉 / 暖身中（顯示目前表情和剩餘秒數）/ 正常（緊繃等級和最主要的表情）
    if (expr.status === "loading") { value = "…"; note = E.loading; }
    else if (expr.status === "fail") note = E.fail;
    else if (!expr.face || !expr.probs) note = E.noFace;
    else if (expr.status === "warm") {
      const top = topExpression();
      // left：暖身還剩幾秒。30 秒 −（現在 − 開始時間），除以 1000 換成秒，Math.ceil 無條件進位成整數，
      // Math.max(0, …) 確保不會出現負數；還沒開始暖身（warmStart 是 0）就直接顯示 30 秒。
      const left = expr.warmStart ? Math.max(0, Math.ceil((WARMUP_MS - (performance.now() - expr.warmStart)) / 1000)) : WARMUP_MS / 1000;
      // `${...}` 是「樣板字串」：用反引號 ` 包起來，${ } 裡面可以放變數，會被替換成它的值，例如「暖身中 12s」。
      value = top.name; note = `${E.warm} ${left}s`;
    } else {
      const top = topExpression(), lv = exprLevel();
      // lv > 0（略緊繃或緊繃）時 warn 為 true，數字會變成警示顏色；小字顯示最主要的表情和百分比。
      value = E.levels[lv]; warn = lv > 0; note = `${top.name} ${top.pct}%`;
    }
    // querySelector(".v") 找小卡裡 class 是 v 的元素（大字），".sub" 是小字。
    const v = tile.querySelector(".v"), sub = tile.querySelector(".sub");
    // classList.toggle("warn", warn)：warn 為 true 就加上 warn 這個 CSS class（變色），false 就拿掉。
    v.textContent = value; v.classList.toggle("warn", warn); sub.textContent = note;
  }

  // 在鏡頭畫面上（畫面是左右鏡像、用 object-fit: cover 填滿）畫出臉部框線和目前的表情標籤
  // 【函式 drawFaceBox()】
  // 做什麼：在鏡頭畫面上方那層透明畫布（camOverlay）畫出臉框和表情標籤。
  // 輸入：無（讀 expr.face 和 expr.probs）。回傳：無；直接畫在畫布上。
  // 誰呼叫：表情分析迴圈，每次分析完重畫一次。
  // 難點：模型看到的是「原始影片座標」，但畫面上的影片有被放大、裁切、左右翻轉，所以要換算座標。
  function drawFaceBox() {
    const cv = $("camOverlay");
    if (!cv) return;
    // dpr：裝置像素比（高解析度螢幕是 2 或 3），畫布要乘上它才不會模糊
    const dpr = window.devicePixelRatio || 1;
    // 畫布的實際像素 = 它在網頁上顯示的大小 × dpr，四捨五入成整數。
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    // 尺寸變了才調整畫布大小（調整會清空畫布）
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    // 取得 2D 繪圖工具 ctx，之後畫線、寫字都靠它。
    const ctx = cv.getContext("2d");
    // 先清掉上一次畫的
    ctx.clearRect(0, 0, w, h);
    const f = expr.face;
    // 沒有臉、沒有結果，或已經不在練習頁：只清空畫布、不畫框。
    if (!f || !expr.probs || (route() !== "interview" && route() !== "present")) return;
    // 把「原始影像座標」換算成「畫面上的座標」：cover 會放大到填滿，多出來的部分被裁掉（ox、oy 是偏移量）
    // scale：放大倍率。cover 會取「寬要放大幾倍」和「高要放大幾倍」中比較大的那個，才能填滿不留黑邊。
    const scale = Math.max(w / f.vw, h / f.vh);
    // 放大後超出畫布的部分會被平均裁掉兩邊，所以偏移量 = (畫布大小 − 放大後的影片大小) ÷ 2（通常是負數）。
    const ox = (w - f.vw * scale) / 2, oy = (h - f.vh * scale) / 2;
    // 臉框在畫面上的邊長。
    const size = f.size * scale;
    // 影片是鏡像顯示（像照鏡子），所以 x 要左右翻轉：用畫布寬度 w 減掉原本的右邊界位置。
    const x = w - (ox + f.x * scale) - size;   // 左右鏡像，和畫面上的影片一致
    const y = oy + f.y * scale;
    // 畫淡紫色的圓角方框
    // 線寬 2 個像素（乘 dpr，讓高解析度螢幕上看起來一樣粗）。
    ctx.lineWidth = 2 * dpr;
    // rgba(紅, 綠, 藍, 透明度)：淡紫色、透明度 .95（幾乎不透明）。
    ctx.strokeStyle = "rgba(196, 181, 253, .95)";
    // roundRect 畫圓角矩形（圓角半徑 12），stroke 是「只描邊、不填滿」。
    ctx.beginPath(); ctx.roundRect(x, y, size, size, 12 * dpr); ctx.stroke();
    // 標籤文字，例如「中性 82%」
    const top = topExpression();
    // 樣板字串組出標籤文字，例如「中性 82%」。
    const label = `${top.name} ${top.pct}%`;
    // 字型設定：粗細 600、大小 13 像素（乘 dpr），後面是字型名稱的備用清單（前一個沒有就用下一個）。
    ctx.font = `600 ${13 * dpr}px Inter, "Noto Sans TC", sans-serif`;
    // 標籤底色的寬高；放在框的上方，上方空間不夠就放在框內上緣
    const tw = ctx.measureText(label).width + 16 * dpr, th = 24 * dpr;
    // 三元運算子：框的上方還有空間（算出來的 y 大於 0）就放上方，否則放到框內上緣。
    const ly = y - th - 6 * dpr > 0 ? y - th - 6 * dpr : y + 6 * dpr;
    // 先畫紫色的圓角底色（fill 是填滿），再在上面寫白色文字。
    ctx.fillStyle = "rgba(124, 58, 237, .9)";
    ctx.beginPath(); ctx.roundRect(x, ly, tw, th, 8 * dpr); ctx.fill();
    ctx.fillStyle = "#fff";
    // textBaseline = "middle"：讓文字的垂直中心對齊我們給的 y，文字才會在底色正中間。
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + 8 * dpr, ly + th / 2);
  }

  // ==================== 15. 心率（rPPG）與閉環音樂：隊友的系統 ====================
  // rPPG（遠端光體積描記法）：從鏡頭拍到的臉部皮膚顏色的細微變化，推算出心跳，不需要穿戴裝置。
  // rppg/coach.js 把隊友的幾個模組包在一起（POS 演算法算心率、閉環控制、雙耳節拍 + 音樂）。
  // 流程：等候室（約 30 秒平靜心率 = 基準）→ 面試。心率連續 10 秒高於「基準 × 1.10」（隊友設定的放鬆門檻）時，
  // 就跳出「你好像有點緊張」提示；使用者同意後才會開始播放閉環音樂（閉環 = 依心率自動調整音樂，再量心率，持續循環）。
  // 按「不用了」的話，到下一題之前都不會再提示。
  // coach：載入後的 rppg/coach.js 模組；null 代表還沒載入
  // let 宣告：之後載入完成時要把模組存進來，所以不能用 const。
  let coach = null;
  // 需要時才載入 coach.js（動態 import），只載入一次
  // 【函式 loadCoach()】
  // 做什麼：第一次需要時才下載 rppg/coach.js；之後再呼叫就直接用已經載好的。
  // 回傳：一個 Promise，兌現時拿到 coach 模組。
  // 誰呼叫：startMusic()（coach 還沒載好時）以及前面開鏡頭的程式。
  // 三元運算子：coach 已經有了 → Promise.resolve(coach)（一張「馬上就能取貨」的 Promise）；
  // 還沒有 → import(...) 下載檔案，.then(...) 是「下載完成後要做的事」：把模組存到 coach。
  const loadCoach = () => (coach ? Promise.resolve(coach) : import("./rppg/coach.js").then((m) => (coach = m)));
  // 等候室設定：至少量 30 秒、最多 60 秒、至少要有 10 筆心率讀數
  // REST 是一個設定物件，把相關的數字放在一起，比到處寫數字更容易修改。
  const REST = { minSec: 30, maxSec: 60, minReadings: 10 };
  // 心率連續偏高幾秒才提示
  const HIGH_SEC = 10;
  // 心率相關的狀態：
  // hr 目前心率、baseline 平靜心率、readings 等候室收集的讀數、restStart 等候室開始時間、restTimer 等候室計時器、
  // faceSeen 是否看到過臉、high 連續偏高的秒數、alertPct 提示時心率高出幾 %、quietQ 使用者在第幾題按了「不用了」、
  // off 取消心率訂閱的函式
  // HR 物件集中存放所有和心率有關的資料，各個函式都讀寫這同一個物件。
  const HR = {
    status: "off",     // 狀態：off 沒在量 | rest 等候室量平靜心率中 | live 練習中即時量測
    hr: null, baseline: null, readings: [], restStart: 0, restTimer: 0, faceSeen: false,
    high: 0, alertPct: 0, quietQ: -1, off: null,
  };
  // window 是瀏覽器的全域物件；掛上去後，在開發者工具（F12）的主控台輸入 coachHeart 就能看到目前的心率狀態。
  window.coachHeart = HR;   // 掛到 window 上，方便在瀏覽器主控台檢查
  // 目前是第幾題（從 0 算）
  // 【函式 questionNo()】回傳目前題號（從 0 算）；還沒有練習資料（state.session 是 null）時回傳 0。
  // 誰呼叫：checkNervous()、checkTense() 和按「不用了」時，用來記住「這一題不要再提示」。
  const questionNo = () => (state.session ? state.session.idx : 0);

  // 進入等候室：開鏡頭 → 開始量平靜心率（同時開始表情暖身）→ 每 0.5 秒檢查是否量夠了。
  // 沒有鏡頭時直接跳過等候室。
  // 【函式 enterWaitingRoom()】
  // 輸入：無。回傳：Promise（因為是 async 函式），但呼叫的人通常不等它。
  // 會改變：HR 的各種狀態、開啟鏡頭、啟動計時器。
  // 誰呼叫：換頁到面試頁、報告頁或準備頁時（onRouteChange 等程式）。
  async function enterWaitingRoom() {
    // 記下是在哪一頁進入的（開鏡頭要等一下，使用者可能已經換頁）
    const where = route();
    // 把上一次練習留下的心率資料清掉：-1 代表「沒有任何一題按過不用了」。
    HR.baseline = null; HR.alertPct = 0; HR.quietQ = -1; HR.high = 0;
    // await：等鏡頭真的打開（使用者按允許、或拒絕）才往下走。
    await openCamera();
    // 開鏡頭期間使用者已經離開這頁：關掉鏡頭
    if (route() !== where) { stopCamera(); return; }
    // 沒有鏡頭：沒辦法量心率，直接進入下一步
    // 沒有鏡頭時：重畫畫面，然後直接呼叫 afterRest() 進入下一步。
    if (!state.camStream) { HR.status = "off"; render(); afterRest(); return; }
    // 開始等候室：清空讀數、記下開始時間。
    HR.status = "rest"; HR.readings = []; HR.restStart = performance.now(); HR.faceSeen = false;
    render();
    // 同時開始表情分析，表情的 30 秒暖身剛好和量平靜心率一起進行。
    startExpression();
    // 面試模式且有勾選放鬆音樂：先在背景準備音樂（報告模式不會提示播放音樂）
    if (state.form.relax && coach && (where === "interview" || where === "prep")) coach.prepareMusic();   // 報告進行中不提示音樂
    // 量滿 60 秒，或滿 30 秒且有 10 筆以上讀數，就結束等候室；否則更新進度
    // setInterval(函式, 500)：每 500 毫秒（0.5 秒）重複執行一次裡面的函式，回傳一個計時器編號，
    // 存在 HR.restTimer，之後用 clearInterval 停止。
    HR.restTimer = setInterval(() => {
      // 已經量了幾秒 =（現在 − 開始）÷ 1000。
      const sec = (performance.now() - HR.restStart) / 1000;
      if (sec >= REST.maxSec || (sec >= REST.minSec && HR.readings.length >= REST.minReadings)) finishRest(true);
      else paintRest();
    }, 500);
  }
  // 結束等候室：讀數有 5 筆以上才取平均當作平靜心率，否則沒有基準（null）。
  // thenSpeak 為 true 時，接著重畫畫面並進入下一步（afterRest）。
  // 【函式 finishRest(thenSpeak)】
  // 輸入：thenSpeak（true / false），決定量完之後要不要馬上進入下一步。
  // 會改變：HR.baseline（平靜心率）、HR.status。回傳：無。
  // 誰呼叫：enterWaitingRoom() 的計時器（量夠了），或使用者按「跳過」（data-action="skipRest"）。
  function finishRest(thenSpeak) {
    // 先停掉每 0.5 秒檢查的計時器。
    clearInterval(HR.restTimer);
    // 已經不在等候室狀態（例如重複呼叫）就不用再處理一次。
    if (HR.status !== "rest") return;
    // 至少要 5 筆讀數，算出的平均才可信。
    const ok = HR.readings.length >= 5;
    // 三元運算子：讀數夠 → 平均值（reduce 加總 ÷ 筆數）；不夠 → null（沒有基準）。
    HR.baseline = ok ? HR.readings.reduce((a, b) => a + b, 0) / HR.readings.length : null;
    // 有鏡頭就繼續即時量（live），沒有就關閉（off）。
    HR.status = state.camStream ? "live" : "off";
    if (thenSpeak) { render(); afterRest(); }
  }
  // 等候室結束後：開始錄這次練習；面試模式由面試官唸出第一題，報告模式則重設計時並先問「你們是第幾組？」。
  // 在準備頁時則只標記「平靜心率完成」，等題目好了再前往面試頁。
  // 【函式 afterRest()】
  // 輸入：無。回傳：無。
  // 誰呼叫：finishRest(true)，或沒有鏡頭時由 enterWaitingRoom() 直接呼叫。
  function afterRest() {
    const r = route();
    // 準備頁：記錄「平靜心率完成」、更新準備頁畫面，然後檢查是不是都準備好了可以出發（prepMaybeGo）。
    if (r === "prep") { PREP.restDone = true; paintPrep(); prepMaybeGo(); return; }
    if (r !== "interview" && r !== "present") return;
    // 開始記錄每秒的心率、表情等資料（之後回饋報告頁要畫圖用）。
    startRecording();
    if (r === "interview") speakFirst();
    // 報告模式：計時器歸零、畫面上的時間顯示 0:00，進入「問組別」的暖身，教授先開口問。
    else { seconds = 0; const el = $("timer"); if (el) el.textContent = fmt(0); PRES.warm = "ask"; sayThenListen(t.warmAskP); }
  }
  // 0.3 秒後唸出目前題目（暖身時就是問名字），唸完開始聆聽；這段時間內換頁就不唸
  // 【函式 speakFirst()】
  // 做什麼：等 0.3 秒（300 毫秒）後，讓面試官唸出目前題目，唸完開始聆聽。
  // 誰呼叫：afterRest()（面試模式）。
  // setTimeout(函式, 300)：300 毫秒後「只執行一次」；和 setInterval（重複執行）不同。
  function speakFirst() { setTimeout(() => { if (route() === "interview") sayThenListen(currentQuestion().text); }, 300); }
  // 結束心率量測（離開練習頁時）
  // 【函式 endHeart()】停掉等候室計時器、把心率狀態設成 off。
  // 誰呼叫：離開練習相關頁面時的換頁程式（onRouteChange）。
  function endHeart() {
    clearInterval(HR.restTimer);
    HR.status = "off";
  }

  // rPPG 引擎每次算出新心率時呼叫。e.hr 是心率（不可靠時不是有限數字），e.face 表示有沒有看到臉。
  // 【函式 onHeart(e)】── 這是一個「回呼函式」：我們把它交給 rPPG 引擎，引擎每算出一次心率就呼叫它。
  // 輸入：e 物件，e.hr 心率（每分鐘幾下）、e.face 有沒有看到臉。
  // 會改變：HR.hr、HR.faceSeen、HR.readings，並可能觸發緊張提示。回傳：無。
  function onHeart(e) {
    // Number.isFinite 檢查是不是正常的數字（不是 NaN、不是無限大）；不正常就存 null。
    HR.hr = Number.isFinite(e.hr) ? e.hr : null;
    if (e.face) HR.faceSeen = true;
    // 等候室期間：收集讀數；練習期間：檢查是否緊張
    if (HR.status === "rest" && HR.hr !== null) HR.readings.push(HR.hr);
    if (HR.status === "live") checkNervous();
    // 更新畫面上的心率數字。
    paintHr();
  }

  // 緊張提示的判斷：心率連續 HIGH_SEC（10）秒高於放鬆門檻，就跳出提示。
  // 不提示的情況：沒勾選放鬆音樂、沒有平靜心率、已經有面板開著、不在面試頁，或這一題已經按過「不用了」。
  // 【函式 checkNervous()】
  // 輸入：無（讀 HR 和 state）。回傳：無；條件成立時把 state.panel 設成 "alert" 並重畫，畫面就會跳出提示框。
  // 誰呼叫：onHeart()，大約每秒一次（每次有新的心率讀數）。
  function checkNervous() {
    // state.panel !== "none" 表示畫面上已經有提示框或音樂面板，不要再跳一個。不提示時也把計數歸零。
    if (!state.form.relax || HR.baseline === null || state.panel !== "none" || route() !== "interview") { HR.high = 0; return; }
    // 這一題已經按過「不用了」：尊重使用者，不提示。
    if (HR.quietQ === questionNo()) return;
    if (HR.hr === null) return;   // 沒有可靠讀數的那一秒：既不算偏高，也不歸零（和閉環音樂的做法相同）
    // 門檻：平靜心率 × 隊友設定的倍率（coach 沒載入時用 1.1）
    const up = HR.baseline * (coach ? coach.SETTINGS.upRatio : 1.1);
    // 偏高就累加秒數，一旦不偏高就歸零（必須「連續」偏高）
    HR.high = HR.hr > up ? HR.high + 1 : 0;
    // 連續偏高達 10 次（約 10 秒）：歸零計數，算出比平靜時高幾 %，然後跳出提示。
    if (HR.high >= HIGH_SEC) {
      HR.high = 0;
      // 百分比的算法：(現在 ÷ 平靜 − 1) × 100。例如 88 ÷ 80 = 1.1，減 1 = 0.1，× 100 = 高出 10%。
      HR.alertPct = Math.round((HR.hr / HR.baseline - 1) * 100);
      state.panel = "alert";
      render();
    }
  }

  // 更新畫面上的心率數值：報告模式右側的一行（pHr），以及面試模式的心率小卡（mHr）。
  // 心率高於平靜心率 × 1.1 時數字加上警示樣式；小字說明依狀態顯示量測中／訊號不足／平靜時多少。
  // 【函式 paintHr()】
  // 輸入：無（讀 HR）。回傳：無；修改畫面上的文字和樣式。
  // 誰呼叫：onHeart()（每次有新心率），以及 render() 重畫頁面後。
  function paintHr() {
    if (HR.status === "off") return;
    const ph = $("pHr");   // 報告模式
    // 等候室中顯示「量測中」；有心率就顯示「72 bpm」（bpm = 每分鐘心跳數）；沒有就顯示「—」。
    if (ph) ph.textContent = HR.status === "rest" ? t.hrRest : HR.hr !== null ? Math.round(HR.hr) + " bpm" : "—";
    const tile = $("mHr");
    if (!tile) return;
    const v = tile.querySelector(".v"), sub = tile.querySelector(".sub");
    // 大字：心率四捨五入成整數；沒有讀數就顯示「—」。
    v.textContent = HR.hr !== null ? Math.round(HR.hr) : "—";
    // 警示門檻 = 平靜心率 × 1.1（高出 10%）。沒有平靜心率時用 Infinity（無限大），這樣永遠不會觸發警示。
    const up = HR.baseline !== null ? HR.baseline * 1.1 : Infinity;
    v.classList.toggle("warn", HR.hr !== null && HR.hr > up);
    // 小字依序判斷：等候室中 → 量測中；沒有讀數 → 訊號不足；有平靜心率 → 「平靜時 {b}」（replace 把 {b} 換成數字）；
    // 都不是 → 沒有基準的說明。
    sub.textContent = HR.status === "rest" ? t.hrRest
      : HR.hr === null ? t.hrWeak
      : HR.baseline !== null ? t.hrCalm.replace("{b}", Math.round(HR.baseline)) : t.hrNoBase;
  }

  // 更新等候室的進度：面試／報告頁的進度條（restBar），或準備頁的倒數圓環（restRing），以及提示文字。
  // 【函式 paintRest()】
  // 輸入：無（讀 HR.restStart 和 HR.faceSeen）。回傳：無。
  // 誰呼叫：enterWaitingRoom() 裡的計時器，每 0.5 秒一次；render() 重畫頁面後也會呼叫一次。
  function paintRest() {
    const bar = $("restBar"), ring = $("restRing"), left = $("restLeft");
    // 這一頁既沒有進度條也沒有圓環，或已經不在等候室：不用畫。
    if ((!bar && !ring) || HR.status !== "rest") return;
    // 已經量了幾秒，換算成 30 秒的百分比
    const sec = (performance.now() - HR.restStart) / 1000;
    // 百分比 = 已量秒數 ÷ 30 × 100；Math.min(100, …) 讓它最多到 100%，不會超出。
    const pct = Math.min(100, (sec / REST.minSec) * 100);
    if (bar) bar.style.width = pct + "%";
    if (ring) {   // 準備頁的倒數圓環：30 秒內逐漸填滿，中間顯示剩餘秒數
      // 圓環是 SVG 畫的：外框長度設成 100，strokeDashoffset 是「還沒畫出來的長度」，所以 100 − pct 就是剩下的部分。
      ring.style.strokeDashoffset = 100 - pct;
      // 還沒到 30 秒：顯示剩幾秒（無條件進位）；超過了：顯示「…」表示還在等足夠的讀數。
      $("restSec").textContent = sec < REST.minSec ? Math.ceil(REST.minSec - sec) : "…";
    }
    // 提示文字：5 秒後還沒看到臉 → 請面向鏡頭；30 秒內 → 還剩幾秒；超過 30 秒 → 訊號不夠，再量一下
    // 三元運算子的鏈，依序判斷三種情況；replace("{n}", 秒數) 把翻譯文字裡的 {n} 換成真正的數字。
    left.textContent = !HR.faceSeen && sec > 5 ? t.restFace
      : sec < REST.minSec ? t.restLeft.replace("{n}", Math.ceil(REST.minSec - sec)) : t.restMore;
  }

  // 音樂的狀態：info 音源資訊、mode 目前模式（"relax" 放鬆 / "focus" 專注）、
  // df 雙耳節拍的頻率差（Hz；左右耳聽到的頻率差）、error 是否播放失敗
  const MUS = { info: null, mode: null, df: null, error: false };
  // 更新音樂卡片上的「模式（雙耳節拍幾 Hz）」和「音源」文字
  // 【函式 paintMusic()】
  // 輸入：無（讀 MUS）。回傳：無；修改音樂卡片上的兩行文字。
  // 誰呼叫：startMusic() 裡 coach.js 回報音源（onInfo）或每次調整（onLoop）時，以及 render() 重畫頁面後。
  function paintMusic() {
    const m = $("musicMode"), src = $("musicSrc");
    // 找不到音樂卡片（面板沒開）就不用畫。
    if (!m) return;
    // 外層三元運算子：已經知道模式 → 組出「放鬆模式（雙耳節拍 6 Hz）」這樣的文字；還不知道 → 顯示「…」。
    // 內層三元運算子：mode 是 "relax" 用「放鬆」的翻譯文字，否則用「專注」。
    m.textContent = MUS.mode ? `${MUS.mode === "relax" ? t.modeRelax : t.modeFocus}（${t.beat} ${MUS.df} Hz）` : "…";
    // 播放失敗 → 顯示失敗訊息；有音源資訊 → 用翻譯表 t.musicSrcs 換成好讀的名稱（沒有翻譯就顯示原始代號）；都沒有 → 「…」。
    src.textContent = MUS.error ? t.musicFail : MUS.info ? (t.musicSrcs[MUS.info.source] || MUS.info.source) : "…";
  }

  // 開始播放閉環音樂（使用者在緊張提示按「播放放鬆音樂」後呼叫）。
  // 把平靜心率、目前心率、音量交給 coach.js；它會回報音源資訊（onInfo）和每次調整的結果（onLoop）。
  // 【函式 startMusic()】
  // 輸入：無（讀 HR.baseline、HR.hr、state.volume）。回傳：Promise（async 函式）。
  // 會改變：MUS 的內容、musicSec（已播放秒數）、musicTick（每秒計時器）。
  // 誰呼叫：點擊事件處理裡的 data-action="music"（使用者在提示框按「播放放鬆音樂」）。
  async function startMusic() {
    // 先停掉可能還在播的上一段音樂，避免兩段同時播放。
    stopMusic();
    musicSec = 0;
    // Object.assign 一次把 MUS 的四個欄位都重設回初始值。
    Object.assign(MUS, { info: null, mode: null, df: null, error: false });
    // 每秒更新「已播放」時間
    musicTick = setInterval(() => {
      musicSec++;
      const tm = $("musicTime");
      // fmt(秒數) 會把秒數變成「分:秒」格式，例如 75 → "1:15"。
      if (tm) tm.textContent = t.musicElapsed + " " + fmt(musicSec);
    }, 1000);
    // try { … } catch (e) { … }：先試著執行 try 裡的程式，中間任何地方出錯，就跳到 catch 處理，網頁不會整個壞掉。
    try {
      // coach 已經載入就直接用；還沒有就 await loadCoach() 等它下載完。
      const m = coach || await loadCoach();
      // 把設定交給 coach.js。volume 要 0～1，所以把滑桿的 0～100 除以 100。
      // onInfo、onLoop 是兩個回呼函式：由 coach.js 在「知道音源時」和「每次依心率調整音樂後」呼叫，我們在裡面更新畫面。
      await m.startMusic({
        baseline: HR.baseline, hr: HR.hr, volume: state.volume / 100,
        onInfo: (info) => { MUS.info = info; paintMusic(); },
        onLoop: (r) => { MUS.mode = r.mode; MUS.df = r.df; paintMusic(); },
      });
    } catch (e) {
      // console.warn 把錯誤印在開發者工具的主控台（使用者看不到），方便開發時除錯；畫面上則顯示「播放失敗」。
      console.warn("Music:", e);
      MUS.error = true;
      paintMusic();
    }
  }
  // 停止音樂：停掉計時器，並請 coach.js 停止播放
  // 【函式 stopMusic()】
  // 輸入：無。回傳：無。會改變：musicTick 歸零（代表沒有在播），並停止音樂。
  // 誰呼叫：startMusic()（開始前先停）、按「停止音樂／不用了」、換頁時（onRouteChange）。
  function stopMusic() {
    clearInterval(musicTick);
    musicTick = 0;
    // coach 還沒載入就代表從來沒播過，不用停。
    if (coach) coach.stopMusic();
  }

  // ==================== 16. 說話數據：從逐字稿算語速和贅字 ====================
  // 中文：每分鐘幾個中文字（大約 180–260 聽起來舒服）；英文：每分鐘幾個單字（大約 120–170）。
  // 各語言要計算的贅字（正規表示式，g = 找出全部、i = 不分大小寫、\b = 單字邊界）
  // 「正規表示式（regular expression）」是描述「要找什麼樣文字」的規則，寫在兩條斜線 / / 中間。
  // 中文那條：| 是「或」，所以會找出「然後」或「就是」或「那個」…任何一個。
  // 英文那條：um+ 代表 u 後面接一個以上的 m（um、umm、ummm 都算）。
  const FILLERS = { zh: /然後|就是|那個|其實|嗯|呃|欸/g, en: /\b(um+|uh+|like|you know|actually|basically|so yeah)\b/gi };
  // 計算「說話單位」：中文字的個數 + 英文單字的個數
  // 【函式 speechUnits(text)】
  // 輸入：一段文字。回傳：「說話單位」的數量（整數）。誰呼叫：presentDone()、currentPace() 等需要算字數的地方。
  // [㐀-鿿] 是「所有中文字」的範圍；text.match(…/g) 會回傳所有找到的字組成的陣列，找不到時回傳 null，
  // 所以要寫 || []（找不到就當作空陣列），再取 .length（陣列長度）就是個數。
  const speechUnits = (text) => (text.match(/[㐀-鿿]/g) || []).length + (text.match(/[A-Za-z]+/g) || []).length;
  // 語速等級：0 偏慢、1 適中、2 偏快（英文 110–175 字/分、中文 170–270 字/分算適中）
  // 【函式 paceLevel(perMin)】
  // 輸入：perMin 每分鐘幾個字（或英文單字）。回傳：0（偏慢）、1（適中）、2（偏快）。
  // 誰呼叫：paintSpeech()（語速小卡）。
  function paceLevel(perMin) {
    // [lo, hi] = ... 是陣列的解構賦值：一次拿出下限 lo 和上限 hi。依練習語言選不同的標準。
    const [lo, hi] = practiceLang() === "en" ? [110, 175] : [170, 270];
    // 連續三元運算子：低於下限 → 0；高於上限 → 2；在中間 → 1。
    return perMin < lo ? 0 : perMin > hi ? 2 : 1;
  }
  // 統計贅字：回傳 { total 總次數, top 出現最多次的贅字 }
  // 【函式 fillerStats(text)】
  // 輸入：一段逐字稿。回傳：物件 { total, top }，例如 { total: 7, top: "然後" }。
  // 誰呼叫：產生回饋報告時（統計整次練習講了多少贅字）。
  function fillerStats(text) {
    // counts 是一個空物件，當作「計數表」用：欄位名稱是贅字、值是出現次數，例如 { 然後: 3, 那個: 2 }。
    const counts = {};
    // 找出所有贅字（找不到就用空陣列），forEach 對每一個執行一次：轉小寫後在計數表裡加 1。
    // (counts[k] || 0) 的意思是：第一次出現時 counts[k] 還不存在，就當作 0。
    (text.match(FILLERS[practiceLang() === "en" ? "en" : "zh"]) || []).forEach((w) => { const k = w.toLowerCase(); counts[k] = (counts[k] || 0) + 1; });
    // Object.entries 把計數表變成 [[贅字, 次數], …] 的陣列；sort 依次數由大到小排序；[0] 取第一名。
    // sort 的比較函式回傳 b[1] - a[1]：結果是正數就把 b 排前面，所以次數多的會在前面。
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    // Object.values 取出所有次數，用 reduce 加總就是贅字總次數；沒有任何贅字時 top 是空字串。
    return { total: Object.values(counts).reduce((a, b) => a + b, 0), top: top ? top[0] : "" };
  }
  // 目前這次作答的即時語速：用目前聽到的文字，和麥克風已經開了多久來算（每分鐘幾字）。
  // 至少 8 秒、10 個字才計算，否則回傳 null。
  // 【函式 currentPace()】
  // 輸入：無。回傳：每分鐘幾字（整數），或 null（資料太少、不可靠）。
  // 誰呼叫：paintSpeech()，每秒一次。
  function currentPace() {
    // 沒有在聽，或還不知道開始時間：沒辦法算。
    if (!STT.on || !STT.since) return null;
    // STT.since 是開始聆聽的時間；現在減掉它再除以 1000 = 已經聽了幾秒。
    const sec = (performance.now() - STT.since) / 1000;
    const n = speechUnits(heardText());
    // 每分鐘字數 = 字數 ÷ 秒數 × 60。8 秒和 10 個字是門檻：剛開始講幾個字就算語速，數字會很不準。
    return sec >= 8 && n >= 10 ? Math.round((n / sec) * 60) : null;
  }
  // 到目前為止臉正對鏡頭的時間比例（%），用錄製中的每秒資料計算；少於 5 筆回傳 null
  // 【函式 eyeShare()】
  // 做什麼：算出「臉正對鏡頭」的時間佔多少百分比（介面上叫「眼神接觸」，但其實量的是頭的方向）。
  // 輸入：無（讀 REC.run.samples，也就是每秒錄下的資料）。回傳：0～100 的整數，或 null（資料不到 5 筆）。
  // 誰呼叫：paintSpeech()，每秒一次。
  function eyeShare() {
    const r = REC.run;
    // 每一筆 sample 也是一個陣列，第 4 格（x[4]）存的是「那一秒臉有沒有正對鏡頭」：1 有、0 沒有、null 不知道。
    // map 取出每秒的第 4 格，filter 只留下 0 和 1（把不知道的 null 去掉）。還沒有錄製資料時用空陣列。
    const v = r ? r.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1) : [];
    // 正對的秒數 ÷ 全部有效秒數 × 100 = 百分比，再四捨五入。filter(x === 1).length 就是「有正對」的筆數。
    return v.length >= 5 ? Math.round((100 * v.filter((x) => x === 1).length) / v.length) : null;
  }
  // 更新即時小卡：臉部朝向（眼神接觸）、語速，以及綜合緊張程度條（心率 + 表情，和平靜／暖身時比較）
  // 【函式 paintSpeech()】
  // 輸入：無。回傳：無；更新畫面上的「臉部朝向」「語速」小卡和緊張程度條。
  // 誰呼叫：下面的 setInterval，在面試頁或報告頁時每秒一次。
  function paintSpeech() {
    const eye = eyeShare(), pace = currentPace();
    // 小工具：更新一個小卡。面試模式的小卡有 .v（數值）和 .sub（說明）；報告模式只是一行文字
    // 【小工具函式 setTile(id, value, sub, warn)】
    // 輸入：id 元素編號、value 大字、sub 小字（可省略）、warn 要不要警示色（可省略）。回傳：無。
    const setTile = (id, value, sub, warn) => {
      const el = $(id);
      if (!el) return;
      const v = el.querySelector(".v");
      // !!warn 把任何值轉成 true / false（沒傳 warn 時是 undefined，會變成 false）。
      if (v) { v.textContent = value; v.classList.toggle("warn", !!warn); const sb = el.querySelector(".sub"); if (sb && sub) sb.textContent = sub; }
      // 報告模式沒有 .v，就直接把整個元素的文字換掉。
      else el.textContent = value;
    };
    // 臉部朝向：低於 60% 加上警示樣式
    if (eye !== null) { setTile("mEye", eye + "%", t.eyeSub, eye < 60); setTile("pEye", eye + "%"); }
    // 語速：不是「適中」就加上警示樣式
    if (pace !== null) {
      // 組出例如「適中・220 字/分」的文字（報告模式用的一行版本）。
      const lv = paceLevel(pace), label = `${t.paceNames[lv]}・${pace} ${t.paceUnit}`;
      setTile("mPace", t.paceNames[lv], `${pace} ${t.paceUnit}`, lv !== 1); setTile("pPace", label);
    }
    // 綜合緊張程度條：0–33 低、34–66 中、67 以上偏高（偏高時文字變警示色）；條最少顯示 4% 寬
    // tensePct() 回傳 0～100 的綜合緊張程度，或 null（沒有任何資料）。
    const pct = tensePct();
    const bar = $("tenseBar"), lvl = $("tenseLvl");
    if (bar && pct !== null) {
      // 寬度用百分比設定；Math.max(4, pct) 讓它至少有 4%，就算很放鬆也看得到一小段條。
      bar.style.width = Math.max(4, pct) + "%";
      // k：0 低、1 中、2 高，用連續三元運算子分成三段。
      const k = pct < 34 ? 0 : pct < 67 ? 1 : 2;
      lvl.textContent = t.levelNames[k];
      // var(--warn) 是 CSS 變數（在 style.css 定義的顏色），偏高用警示色，其他用一般文字色。
      lvl.style.color = k === 2 ? "var(--warn)" : "var(--ink-2)";
    }
  }
  // 綜合緊張程度 0～100：心率和表情各自「比這位使用者自己平靜時高出多少」的平均。
  // 心率高出 25% 算滿分 1；負面表情比例多 25 個百分點算滿分 1；只有其中一項有資料就只用那一項。
  // 【函式 tensePct()】
  // 輸入：無（讀 HR 和 expr）。回傳：0～100 的整數，或 null（心率和表情都沒有資料）。
  // 誰呼叫：paintSpeech()（畫緊張條）和 checkTense()（判斷要不要跳提示）。
  function tensePct() {
    // parts 陣列收集「可以用的分數」，每個分數都是 0～1。
    const parts = [];
    // 心率分數 =（現在 ÷ 平靜 − 1）÷ 0.25。例如高出 10% → 0.1 ÷ 0.25 = 0.4。
    // Math.max(0, …) 讓它不小於 0（比平靜還低就算 0），Math.min(1, …) 讓它不超過 1（高出 25% 以上都算滿分）。
    if (HR.hr !== null && HR.baseline) parts.push(Math.min(1, Math.max(0, (HR.hr / HR.baseline - 1) / 0.25)));
    // 表情分數 =（現在的負面比例 − 暖身基準）÷ 0.25，同樣限制在 0～1；只有正式分析中（live）而且看到臉才算。
    if (expr.status === "live" && expr.face && expr.probs && expr.baseline !== null) parts.push(Math.min(1, Math.max(0, (negativeShare(expr.probs) - expr.baseline) / 0.25)));
    // 有資料就取平均（加總 ÷ 個數）再 × 100 變成 0～100；一個都沒有就回傳 null。
    return parts.length ? Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length) : null;
  }
  // 當綜合緊張程度連續 HIGH_SEC（10）秒維持「偏高」時，也會跳出緊張提示
  // （例如：表情看起來很緊繃，但心率讀不到的時候）。每秒檢查一次。
  // 【函式 checkTense()】
  // 輸入：無。回傳：無；條件成立時把 state.panel 設成 "alert" 並重畫，跳出提示框。
  // 誰呼叫：下面的 setInterval，每秒一次。和 checkNervous()（只看心率）互補。
  function checkTense() {
    // 和 checkNervous() 一樣的「不提示」條件，不提示時把計數歸零。
    if (!state.form.relax || state.panel !== "none" || route() !== "interview" || HR.quietQ === questionNo()) { HR.tenseHigh = 0; return; }
    const pct = tensePct();
    // 沒有任何資料：這一秒跳過，不加也不歸零。
    if (pct === null) return;
    // 67 以上（偏高）就累加秒數，否則歸零
    HR.tenseHigh = pct >= 67 ? (HR.tenseHigh || 0) + 1 : 0;
    if (HR.tenseHigh >= HIGH_SEC) {
      HR.tenseHigh = 0;
      // 心率確實比平靜時高，才在提示裡顯示高出幾 %（否則 0，提示改用一般文字）
      HR.alertPct = HR.hr !== null && HR.baseline && HR.hr > HR.baseline ? Math.round((HR.hr / HR.baseline - 1) * 100) : 0;
      state.panel = "alert";
      render();
    }
  }
  // 在面試頁或報告頁時，每秒更新說話小卡並檢查綜合緊張程度
  // 這不是函式定義，而是「一開始就直接執行」的程式：網頁載入時就啟動這個每秒一次的計時器，之後一直存在。
  // 計時器每秒檢查目前頁面；不在練習頁時什麼都不做，所以不會浪費太多效能。
  setInterval(() => { if (route() === "interview" || route() === "present") { paintSpeech(); checkTense(); } }, 1000);

  // ==================== 17. 語音轉文字：sherpa-onnx 串流 Zipformer 模型（中文 + 英文），在瀏覽器裡執行 ====================
  // 流程：麥克風 → 轉成 16 kHz 取樣率 → 語音辨識器 → 即時文字；再用 OpenCC 把簡體字轉成台灣繁體（含台灣用詞）。
  // 不會上傳任何聲音：只有辨識完成的文字會送給面試官（/api/answer）。
  // stt/ 資料夾放的是 WebAssembly 執行環境（13 MB）；199 MB 的模型資料從 Hugging Face 下載（對 Cloudflare 來說太大放不下）。
  // 辨識器在 Web Worker（背景執行緒，stt/stt-worker.js）裡執行：因為它的載入程式和 MediaPipe 都會用到全域變數 "Module"，
  // 放在同一個頁面會互相衝突。
  // 一打開面試就開始下載（在等候室期間進行）；下載過一次後瀏覽器會快取起來，下次不用再下載。
  // 模型資料在 Hugging Face 上的網址
  const STT_DATA = "https://huggingface.co/Will-Liu/ai-coach-models/resolve/main/";
  // OpenCC（簡繁轉換函式庫）的網址
  const OPENCC_URL = "https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js";
  // 辨識模型需要的取樣率：每秒 16000 個聲音樣本
  const STT_RATE = 16000;
  // 語音辨識的狀態：status（off / loading / ready / fail）、pct 下載進度 %、ready 載入的 Promise、worker 背景執行緒、
  // gen 第幾次作答（用來丟掉舊作答遲到的結果）、ctx / src / proc / mic 錄音用的音訊物件、
  // on 是否正在聆聽、finals 已確定的句子、partial 還在辨識中的句子、conv 簡轉繁的函式（還沒載入前原樣輸出）
  // STT 物件集中存放語音辨識的所有狀態。conv 先放一個「原樣輸出」的函式 (x) => x，OpenCC 載入後會被換掉。
  const STT = { status: "off", pct: 0, ready: null, worker: null, gen: 0, ctx: null, src: null, proc: null, mic: null,
    on: false, finals: [], partial: "", conv: (x) => x };
  window.coachStt = STT;   // 掛到 window 上，方便在瀏覽器主控台檢查

  // 載入語音辨識（只載入一次）：同時載入 OpenCC、建立背景 Worker 並請它下載模型。
  // 下載進度、完成、辨識結果、錯誤都由 Worker 用訊息（message）傳回來。
  // 【函式 loadStt()】
  // 輸入：無。回傳：Promise（STT.ready），模型準備好時兌現、失敗時「拒絕（reject）」。
  // 會改變：STT.status、STT.worker、STT.conv、STT.pct。
  // 誰呼叫：進入準備頁時（onRouteChange 裡），以及需要語音辨識的地方。
  // Web Worker 是什麼？是瀏覽器提供的「背景執行緒」：在另一條執行緒做很花時間的計算，主畫面才不會卡住。
  // 主畫面和 Worker 不能直接共用變數，只能互相傳「訊息」：postMessage 送出、onmessage 接收。
  function loadStt() {
    // 已經開始載入過（STT.ready 有值）：直接回傳同一個 Promise，不重複下載。
    if (STT.ready) return STT.ready;
    STT.status = "loading";
    // new Promise((resolve, reject) => { … })：自己做一張「取貨單」。
    // 事情成功時呼叫 resolve()（兌現），失敗時呼叫 reject(錯誤)（拒絕）；等著它的程式就會收到結果。
    STT.ready = new Promise((resolve, reject) => {
      // OpenCC 載入失敗也沒關係，只是文字會維持簡體
      // loadScript 也回傳 Promise：.then(成功時做的事)、.catch(失敗時做的事)。這裡失敗什麼都不做（空函式）。
      // "cn" → "twp"：從簡體中文轉成台灣正體，並使用台灣慣用詞（例如「软件」→「軟體」）。
      loadScript(OPENCC_URL)
        .then(() => { try { STT.conv = OpenCC.Converter({ from: "cn", to: "twp" }); } catch (e) { /* 維持簡體 */ } })
        .catch(() => {});
      let w;
      // 建立 Worker：瀏覽器會在背景執行 stt/stt-worker.js 這個檔案。建立失敗（例如瀏覽器不支援）就 reject。
      try { w = new Worker("stt/stt-worker.js"); } catch (e) { reject(e); return; }
      STT.worker = w;
      // 下載進度 60 秒都沒有前進：放棄，讓使用者改用打字（每 5 秒檢查一次）
      // last 記錄「最後一次收到下載進度的時間」。
      let last = performance.now();
      // 每 5000 毫秒（5 秒）檢查一次：已經不在載入中 → 停止檢查；超過 60000 毫秒（60 秒）沒進度 → 判定失敗。
      const stall = setInterval(() => {
        if (STT.status !== "loading") clearInterval(stall);
        else if (performance.now() - last > 60000) { clearInterval(stall); reject(new Error("speech model download stalled")); }
      }, 5000);
      // 處理 Worker 傳回來的訊息
      // onmessage 是「事件處理函式」：Worker 每傳一則訊息過來，瀏覽器就呼叫一次它。
      // 「事件」就是網頁上發生的事情（收到訊息、使用者點擊、打字…），我們事先寫好「發生時要做什麼」。
      w.onmessage = (e) => {
        // e.data 是 Worker 傳過來的內容；萬一是空的，就用空物件 {} 代替，避免後面讀 m.type 時出錯。
        const m = e.data || {};
        // progress：下載進度（更新百分比）
        if (m.type === "progress") {
          last = performance.now();
          // 下載進度百分比 = 已下載 ÷ 總大小 × 100，Math.floor 無條件捨去成整數；然後更新提示文字。
          if (m.total) { STT.pct = Math.floor((m.loaded / m.total) * 100); paintTx(); }
        } else if (m.type === "ready") {
          // ready：模型準備好了。如果使用者正在作答、還沒打字，就馬上改用麥克風聆聽
          STT.status = "ready";
          resolve();
          paintTx();
          // trim() 去掉前後空白；!ANS.typed.trim() 代表使用者沒有打任何字。
          if (ANS.mode === "listening" && !STT.on && !ANS.typed.trim()) { ANS.mode = "idle"; startListening(); }
        // result：辨識結果；error：錯誤
        } else if (m.type === "result") onSttResult(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      // onerror：Worker 本身出錯（例如檔案載入失敗）時呼叫。
      w.onerror = (e) => reject(new Error("speech worker: " + (e.message || "failed")));
      // 請 Worker 開始初始化（下載模型）
      w.postMessage({ type: "init", dataUrl: STT_DATA });
    });
    // 任何失敗：關掉 Worker、標成 fail，畫面改成打字作答
    // .catch 註冊「Promise 失敗時要做的事」。不管哪種失敗都會走到這裡。
    STT.ready.catch((e) => {
      console.warn("Speech recognition:", e);
      // terminate() 強制結束背景執行緒，釋放記憶體。
      if (STT.worker) STT.worker.terminate();
      STT.worker = null; STT.status = "fail"; stopListening(); paintTx(); render();
    });
    return STT.ready;
  }

  // 整理辨識出來的文字：中英雙語模型輸出的英文都是大寫，先轉成小寫；中文輸出是簡體，再轉成繁體
  // 【函式 tidyText(x)】
  // 輸入：辨識出來的一段原始文字。回傳：整理好的文字（英文小寫、中文繁體、去掉前後空白）。
  // 誰呼叫：heardText() 和 paintTx()。
  // replace(/[A-Z']+/g, 回呼) 會找出每一段大寫英文，交給回呼函式轉成小寫後換回去。
  const tidyText = (x) => STT.conv(x.replace(/[A-Z']+/g, (w) => w.toLowerCase()).trim());
  // 目前為止聽到的全部文字：已確定的句子 + 辨識中的句子，用「，」（英文用 ". "）接起來
  // 【函式 heardText()】
  // 輸入：無（讀 STT.finals 和 STT.partial）。回傳：一個字串，是目前聽到的全部內容。
  // 誰呼叫：submitAnswer()、presentDone()（取得作答內容）、currentPace()（算語速）。
  function heardText() {
    // concat 把兩個陣列接起來：已確定的句子 + （有的話）辨識中的那一句；
    // map(tidyText) 把每句都整理一遍；filter(Boolean) 去掉空字串。
    const parts = STT.finals.concat(STT.partial ? [STT.partial] : []).map(tidyText).filter(Boolean);
    // join 用指定的符號把陣列裡的句子接成一個字串。
    return parts.join(practiceLang() === "en" ? ". " : "，");
  }

  // 降低取樣率：把麥克風的聲音（例如每秒 48000 個樣本）轉成模型要的 16000。
  // 做法是把每幾個相鄰的樣本取平均，合併成一個。
  // 【函式 downsample(buf, fromRate)】
  // 輸入：buf 一段聲音樣本（Float32Array）、fromRate 原本的取樣率。回傳：一個新的、16000 取樣率的 Float32Array。
  // 誰呼叫：onMicAudio()。
  // 例：48000 → 16000，ratio = 3，就是每 3 個樣本平均成 1 個。
  function downsample(buf, fromRate) {
    // 取樣率本來就是 16000：不用轉，原樣回傳。
    if (fromRate === STT_RATE) return buf;
    // 新陣列的長度 = 原長度 ÷ 倍率（四捨五入）。
    const ratio = fromRate / STT_RATE, out = new Float32Array(Math.round(buf.length / ratio));
    // j 是「讀到原始資料的第幾個」，在整個迴圈中持續往前走，不會重來。
    let j = 0;
    for (let i = 0; i < out.length; i++) {
      // next：輸出第 i 個樣本時，要讀到原始資料的哪個位置為止。
      const next = Math.round((i + 1) * ratio);
      let sum = 0, n = 0;
      // 把 j 到 next 之間的樣本加起來並計數。
      for (; j < next && j < buf.length; j++) { sum += buf[j]; n++; }
      // 平均值 = 總和 ÷ 個數；萬一一個都沒有（n 是 0）就放 0，避免除以 0。
      out[i] = n ? sum / n : 0;
    }
    return out;
  }

  // 每收到一小段麥克風聲音就呼叫：更新音量條，降取樣後送給 Worker；辨識結果之後會在 onSttResult() 傳回來
  // 【函式 onMicAudio(e)】── 回呼函式，由瀏覽器的音訊處理器每收集一段聲音（4096 個樣本）就呼叫一次
  // 輸入：e 音訊事件，e.inputBuffer 裡是這一段麥克風聲音。
  // 回傳：無；會更新 STT.level、畫面上的音量條，並把聲音送給 Worker。
  function onMicAudio(e) {
    // 沒在聆聽或 Worker 不存在：不用處理。
    if (!STT.on || !STT.worker) return;
    // 取第 0 個聲道（單聲道）的聲音資料
    const raw = e.inputBuffer.getChannelData(0);
    // 每 4 個樣本取 1 個算均方根（RMS），估計音量
    let sum = 0;
    // i += 4 是每次跳 4 格，只看四分之一的樣本，省一點計算量（估音量不需要每個都看）。
    for (let i = 0; i < raw.length; i += 4) sum += raw[i] * raw[i];
    // 均方根 = 平方的平均再開根號，代表聲音大小；× 8 是放大倍率，讓一般說話音量的條夠長；Math.min(1, …) 讓它最多 1。
    STT.level = Math.min(1, Math.sqrt(sum / (raw.length / 4)) * 8);   // 粗略的音量 0～1，給音量條使用
    const lvl = $("micLvl");
    // scaleX(倍數) 是 CSS 的水平縮放：音量越大條越長；最少 0.03，讓條永遠看得到一點點。
    if (lvl) lvl.style.transform = `scaleX(${Math.max(0.03, STT.level)})`;
    // 複製一份再降取樣，然後「轉移」（不是複製）給 Worker，比較省時間；附上 gen 標記是第幾次作答
    // STT.ctx.sampleRate 是麥克風實際的取樣率。new Float32Array(raw) 複製一份，因為瀏覽器會重複使用 raw 這塊記憶體。
    const samples = downsample(new Float32Array(raw), STT.ctx.sampleRate);
    // postMessage 的第二個參數 [samples.buffer] 表示「轉移」：記憶體直接交給 Worker，主畫面這邊就不能再用它了。
    STT.worker.postMessage({ type: "audio", samples, rate: STT_RATE, gen: STT.gen }, [samples.buffer]);
  }
  // 收到 Worker 的辨識結果：text 是目前這句的文字，endpoint 表示這句話說完了（偵測到停頓）
  // 【函式 onSttResult(m)】
  // 輸入：m 是 Worker 傳回來的訊息物件 { text, endpoint, gen }。
  // 回傳：無；會更新 STT.partial / STT.finals，然後重畫逐字稿。
  // 誰呼叫：loadStt() 裡的 w.onmessage（收到 type 為 "result" 的訊息時）。
  function onSttResult(m) {
    if (!STT.on || m.gen !== STT.gen) return;   // 已經結束的作答遲到的結果：丟掉
    // 有新文字就更新辨識中的句子，並清掉「沒有聽到回答」之類的提示
    if (m.text) { STT.partial = m.text; if (ANS.note === t.ansEmpty || ANS.note === t.presNoTalk) ANS.note = ""; }
    // 這句說完了：移到已確定的句子清單
    if (m.endpoint) {
      if (STT.partial) STT.finals.push(STT.partial);
      STT.partial = "";
    }
    paintTx();
  }

  // ==================== 18. 作答流程：聆聽 →「完成作答」→ /api/answer → 面試官說話 → 再聆聽 ====================
  // ANS：作答狀態。note 是作答區下方的提示文字，typed 是使用者打字的內容
  const ANS = { mode: "idle", note: "", typed: "" };   // mode：idle 閒置 | listening 聆聽中 | thinking 面試官思考中 | speaking 面試官說話中 | done 結束

  // 開始聆聽作答：打開麥克風，把聲音接到 onMicAudio()。
  // 語音辨識還沒好（下載中或失敗）時，只把狀態設成 listening，讓使用者先打字。
  // 【函式 startListening()】
  // 輸入：無。回傳：Promise（async 函式）；呼叫的人有時會用 .then 在它完成後再做事。
  // 會改變：STT.mic / ctx / src / proc（音訊相關物件）、STT.on、STT.gen、ANS.mode，最後重畫畫面。
  // 誰呼叫：sayThenListen()（面試官說完話後）、按「開始作答」（data-action="ansStart"）、
  //         Worker 回報模型準備好時（loadStt 裡），以及報告模式重新開始報告時。
  async function startListening() {
    // 不在面試／報告頁、已經在聽、面試官思考中或已結束：不做
    if ((route() !== "interview" && route() !== "present") || STT.on || ANS.mode === "thinking" || ANS.mode === "done") return;
    // 清空上一題的文字
    STT.finals = []; STT.partial = ""; ANS.note = ""; ANS.typed = "";
    if (STT.status !== "ready") { ANS.mode = "listening"; render(); return; }   // 打字作答（辨識失敗）或模型還在下載
    // 開麥克風：單聲道，並開啟回音消除、降噪、自動音量
    try {
      // navigator.mediaDevices.getUserMedia 向瀏覽器要求使用麥克風，第一次會跳出「允許／封鎖」的詢問。
      // 它回傳 Promise，所以要 await；使用者按封鎖時 Promise 會失敗，跳到下面的 catch。
      STT.mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      // 無法使用麥克風：改成打字作答
      ANS.note = t.micFail; STT.status = "fail"; ANS.mode = "listening"; render(); return;
    }
    // 等麥克風的期間使用者已經離開：關掉麥克風
    if (route() !== "interview" && route() !== "present") { STT.mic.getTracks().forEach((tr) => tr.stop()); STT.mic = null; return; }
    // 建立音訊處理環境，盡量直接用 16 kHz（有些瀏覽器不支援，就用預設的取樣率，之後再降取樣）
    // AudioContext 是瀏覽器的「音訊處理環境」，所有聲音處理都在它裡面進行。
    try { STT.ctx = new AudioContext({ sampleRate: STT_RATE }); } catch (e) { STT.ctx = new AudioContext(); }
    // 有些瀏覽器不允許麥克風和音訊環境的取樣率不同，失敗時改用預設取樣率重建一次
    try { STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    catch (e) { await STT.ctx.close(); STT.ctx = new AudioContext(); STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    // 有些瀏覽器建立的音訊環境一開始是暫停的（suspended），要 resume() 叫它開始；失敗也不理會（空的 catch）。
    if (STT.ctx.state === "suspended") STT.ctx.resume().catch(() => {});
    // ScriptProcessor：每收集 4096 個樣本就呼叫一次 onMicAudio()
    // 參數：4096 是每次收集的樣本數、1 個輸入聲道、1 個輸出聲道。4096 ÷ 16000 ≈ 每 0.26 秒呼叫一次。
    STT.proc = STT.ctx.createScriptProcessor(4096, 1, 1);
    // 把 onMicAudio 設成回呼函式：每收集一段聲音，瀏覽器就呼叫它。
    STT.proc.onaudioprocess = onMicAudio;
    // connect 把音訊節點「接線」起來：麥克風 → 處理器 → 輸出。
    STT.src.connect(STT.proc);
    STT.proc.connect(STT.ctx.destination);   // 一定要接到輸出，onaudioprocess 才會執行；輸出其實是無聲的
    // 新的一次作答：gen 加 1，記下開始時間（算語速用）
    // gen 每次加 1：Worker 送回來的結果會附上 gen，如果和現在的不一樣，就知道是上一題遲到的結果，可以丟掉。
    STT.gen++;
    STT.on = true;
    STT.since = performance.now();
    ANS.mode = "listening";
    render();
  }

  // 停止聆聽：把這次說話的秒數加進紀錄（算平均語速用），關掉麥克風和音訊環境，
  // 把還在辨識中的句子也收進已確定的清單，並請 Worker 重設辨識器，準備下一題。
  // 【函式 stopListening()】
  // 輸入：無。回傳：無。會改變：關閉麥克風與音訊物件、STT.on 變成 false、把 partial 收進 finals。
  // 誰呼叫：很多地方——說話前（sayThenListen）、送出作答前（submitAnswer、presentDone）、換頁時、辨識失敗時。
  // 就算現在沒有在聽，呼叫它也不會出錯（每一步都先檢查物件存不存在）。
  function stopListening() {
    // 這次說了幾秒 =（現在 − 開始聆聽時間）÷ 1000，累加到這次練習的紀錄裡。
    if (STT.on && STT.since && REC.run) REC.run.speechSec += (performance.now() - STT.since) / 1000;
    STT.on = false;
    STT.since = 0;
    if (STT.proc) { STT.proc.disconnect(); STT.proc.onaudioprocess = null; }
    if (STT.src) STT.src.disconnect();
    // getTracks() 取得麥克風的所有音軌，每一條都 stop()，瀏覽器分頁上的「麥克風使用中」圖示才會消失。
    if (STT.mic) STT.mic.getTracks().forEach((tr) => tr.stop());
    // close() 回傳 Promise；.catch(() => {}) 表示萬一關閉失敗也不要報錯。
    if (STT.ctx) STT.ctx.close().catch(() => {});
    // 連續的 = 可以一次把四個變數都設成 null。
    STT.proc = STT.src = STT.mic = STT.ctx = null;
    if (STT.partial) { STT.finals.push(STT.partial); STT.partial = ""; }
    // 請 Worker 重設辨識器，清掉上一題殘留的辨識狀態。
    if (STT.worker && STT.status === "ready") STT.worker.postMessage({ type: "reset" });
  }

  // ==================== 19. 報告模式流程：報告（即時逐字稿）→ 教授依內容提問 → 作答 ====================
  // 這裡沒有追問：教授每題只問一次，就像課堂報告後的問答時間。
  //
  // 按下「我講完了，開始提問」：收集報告內容 → 送到 /api/start 請 AI 依內容出題 → 進入問答階段，唸出第一題。
  // 【函式 presentDone()】
  // 輸入：無（讀打字框或語音辨識的內容）。回傳：Promise（async 函式）。
  // 會改變：PRES.talk、REC.run.speech、state.session（建立問答用的練習資料）、state.phase（切到 "qa" 問答階段）。
  // 誰呼叫：點擊事件處理裡的 data-action="toQa"（按「我講完了，開始提問」）。
  async function presentDone() {
    // 已經在出題中，就不要重複送出
    if (ANS.mode === "thinking") return;
    // 先讀取打字框的內容（如果有）
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    // 報告內容：有打字就用打字的，否則用語音辨識的文字
    // (A || B)：打字框有內容就用打字的 A，空字串時改用 B（語音辨識的文字）；trim() 去掉前後空白。
    const talk = (ANS.typed || heardText()).trim();
    if (speechUnits(talk) < 20) {   // 太短（少於 20 字）：繼續聆聽（或保留打的字），並請使用者再多講一些
      ANS.note = t.presNoTalk;
      // 語音辨識可用：重新開始聆聽，.then(...) 等 startListening() 完成後再把提示放回去
      // （因為 startListening 一開始會清空 ANS.note）。不可用：維持打字模式，重畫畫面。
      if (STT.status === "ready") { ANS.mode = "idle"; startListening().then(() => { ANS.note = t.presNoTalk; paintTx(); }); }
      else { ANS.mode = "listening"; render(); }
      return;
    }
    // 記下報告內容（算語速、贅字，以及之後報告頁送給 AI）
    // 每段話後面加 "\n"（換行），把這段報告內容接到這次練習的完整逐字稿後面。
    if (REC.run) REC.run.speech += talk + "\n";
    PRES.talk = talk;
    // 顯示「教授正在看你的報告內容出題…」
    ANS.mode = "thinking"; ANS.note = t.presMaking;
    render();
    // 組出要送給 /api/start 的資料：報告模式、練習語言、課程、題數、逐字稿、組別（有的話）、投影片文字（有的話）
    // FormData 是一種「表單資料」物件，可以像填表格一樣一欄一欄 append（加入）資料，再整包送到伺服器。
    const fd = new FormData();
    fd.append("mode", "present");
    fd.append("lang", practiceLang());
    fd.append("course", state.form.course || "");
    // String(...) 把數字轉成文字，因為表單欄位只能放文字；沒有設定時預設 3 題。
    fd.append("qcount", String(state.form.qcount || 3));
    fd.append("transcript", talk);
    if (PRES.group) fd.append("group", String(PRES.group));
    if (state.slides) fd.append("slides", state.slides.text);
    // data 先設成 null，代表「還沒拿到 AI 的回覆」；下面成功時才會換成真正的資料。
    let data = null;
    // 最多等 60 秒
    // 什麼是 fetch？瀏覽器內建的函式，用來「向伺服器送出請求、拿回結果」，回傳 Promise。
    // 這裡送 POST 請求到 Cloudflare Worker 後端的 api/start，body 是上面的表單資料。
    // AbortSignal.timeout(60000)：60000 毫秒（60 秒）還沒回應就自動取消，避免使用者一直等。
    // res.ok 代表伺服器回應成功（狀態碼 200～299）；res.json() 把回應內容解析成 JS 物件，也要 await。
    // 整行包在 try/catch 裡：網路斷線或逾時都只是 data 維持 null，不會讓程式壞掉。
    try { const res = await fetch("api/start", { method: "POST", body: fd, signal: AbortSignal.timeout(60000) }); if (res.ok) data = await res.json(); } catch (e) { /* 失敗：下面改用範例題目 */ }
    // 等待期間已經離開報告頁：不用繼續
    if (route() !== "present") return;
    // 題目：AI 有出題就用 AI 的，否則用範例問題（取前 qcount 題）
    // Array.isArray 檢查 questions 是不是陣列，並且長度大於 0。
    // 否則改用範例題庫：slice(0, n) 取前 n 題；map 把每題 q（[編號, 題目文字]）轉成 { id, stage, text } 物件。
    // `q${i + 1}` 是樣板字串，會變成 "q1"、"q2"…。
    const qs = data && Array.isArray(data.questions) && data.questions.length ? data.questions
      : I18N[practiceLang()].qa.slice(0, state.form.qcount || 3).map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[1] }));
    // 建立這次問答的 session（報告模式不需要暖身，所以 warm 設成 done），切到問答階段並唸出第一題
    // newSession 是前面定義的函式，用 AI 回傳的資料建立一份「練習資料」物件。
    // mock：AI 沒回應（!data）或後端自己說是範例（data.mock）時為 true；!! 把值轉成 true / false。
    state.session = newSession({ session_id: data && data.session_id, mock: !data || !!data.mock, questions: qs });
    state.session.kind = "present";
    state.session.warm = "done";
    state.phase = "qa";
    // 清空報告階段的逐字稿和提示，準備聽問答的回答。
    STT.finals = []; STT.partial = ""; ANS.note = "";
    // qs[0] 是第一題，.text 是題目文字。
    sayThenListen(qs[0].text);
  }
  // 報告問答：記下這題的回答，然後問下一題；全部問完就說結束語。
  // 【函式 presentNext(ses, q, text)】
  // 輸入：ses 這次的練習資料、q 目前的題目物件、text 使用者的回答文字。
  // 回傳：無；會把回答存進 ses.answers，並讓教授唸下一題或結束語。
  // 誰呼叫：submitAnswer()（報告模式的問答階段）。
  function presentNext(ses, q, text) {
    // push 把一個物件（題目編號、題目、回答）加到回答清單最後面，之後產生回饋報告時會送給 AI。
    ses.answers.push({ question_id: q.id, question: q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    STT.finals = []; STT.partial = "";
    // ses.idx 是目前題號（從 0 算），+1 之後如果已經等於總題數，代表這是最後一題：標記完成並說結束語。
    if (ses.idx + 1 >= ses.questions.length) { ses.done = true; sayThenListen(t.presEnd); return; }
    // 題號加 1（++ 就是「加 1」），然後唸出下一題。
    ses.idx++;
    sayThenListen(ses.questions[ses.idx].text);
  }
  // 報告模式的狀態：talk 報告逐字稿、warm 暖身狀態、group 組別號碼
  const PRES = { talk: "", warm: "", group: null };   // warm：教授在等使用者回答組別時是 "ask"

  // 面試官（或教授）先說一段話，說完後打開麥克風讓使用者作答。
  // 【函式 sayThenListen(text)】
  // 輸入：text 面試官要說的話。回傳：Promise（async 函式）。
  // 會改變：ANS.mode（speaking → idle → listening 或 done）。
  // 誰呼叫：幾乎所有「輪到面試官說話」的地方：speakFirst()、submitAnswer()、presentNext()、暖身函式、按「再唸一次」等。
  // 這是整個「一問一答」迴圈的中心：說話 → 聆聽 → 使用者按完成作答 → submitAnswer → 再回到這裡說話。
  async function sayThenListen(text) {
    // 面試官說話時先停止聆聽（避免把面試官的聲音錄進去）
    stopListening();
    ANS.mode = "speaking";
    render();
    // 用練習語言唸出文字，等唸完
    // speak() 回傳 Promise，唸完才兌現；用 await 等待，所以「唸完」之前不會往下執行。
    await speak(text, practiceLang());
    // 唸的期間使用者換頁，或狀態被改掉（例如按了停止）：不要開麥克風
    if ((route() !== "interview" && route() !== "present") || ANS.mode !== "speaking") return;
    ANS.mode = "idle";
    // 練習已結束（說的是結束語）：顯示「看回饋報告」
    if (state.session && state.session.done) { ANS.mode = "done"; render(); return; }
    startListening();
  }

  // 按下「完成作答」：取得回答文字 → 依情況交給暖身處理、報告問答處理，
  // 或送到 /api/answer 讓 AI 決定要「追問」、「下一題」還是「結束」→ 面試官說出回應。
  // 【函式 submitAnswer()】
  // 輸入：無（讀打字框或語音辨識內容）。回傳：Promise（async 函式）。
  // 會改變：ses.answers（加入這題回答）、ses.idx / ses.follow / ses.used / ses.done（題目進度），以及 IVS.smileUntil（微笑）。
  // 誰呼叫：點擊事件處理裡的 data-action="ansDone"（按「完成作答」）。
  async function submitAnswer() {
    const ses = state.session;
    // warmP：報告模式且正在等使用者回答組別
    const warmP = route() === "present" && PRES.warm === "ask";
    // 不是暖身，而且（沒有練習資料、或正在等 AI、或已經結束）：什麼都不做，避免重複送出。
    if (!warmP && (!ses || ANS.mode === "thinking" || ses.done)) return;
    // 步驟 1：取得回答文字。語音辨識可用且沒打字 → 用聽到的；否則優先用打字的
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    // 三元運算子：語音辨識可用而且沒打字 → 用聽到的文字；否則 → 打字的內容優先，沒打字才用聽到的。
    const text = (STT.status === "ready" && !ANS.typed.trim() ? heardText() : ANS.typed || heardText()).trim();
    if (!text) {   // 什麼都沒聽到：提示使用者，並馬上重新聆聽
      ANS.mode = "idle";
      startListening().then(() => { ANS.note = t.ansEmpty; paintTx(); });
      return;
    }
    // 步驟 2：暖身回答（組別或名字）交給暖身函式處理，不計分
    // return 函式(...)：把工作交給暖身函式，並直接結束 submitAnswer。
    if (warmP) return warmUpPresent(text);
    if (ses.warm === "ask") return warmUpInterview(ses, text);
    // 步驟 3：目前的題目；追問的題目編號在後面加上 -f1（例如 q3-f1）
    const q = ses.questions[ses.idx];
    // ses.follow 有值代表「現在回答的是追問」，題目編號就變成例如 q3-f1；否則就是原本的編號。
    const qid = ses.follow ? `${q.id}-f${ses.used}` : q.id;
    // 報告模式的問答沒有追問，直接下一題
    if (route() === "present") return presentNext(ses, q, text);
    // 步驟 4：記下這題的回答（之後給報告用），顯示「面試官思考中…」
    // question 欄位：如果是追問就記追問的文字，否則記原題目。
    ses.answers.push({ question_id: qid, question: ses.follow || q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    ANS.mode = "thinking"; ANS.note = "";
    render();
    // 步驟 5：送給 /api/answer。內容有：語言、領域、練習編號、題目編號與文字、正在回答的追問、已用的追問次數、
    // 總題數、回答逐字稿、使用者的稱呼
    // r 用來存 AI 的回覆；先設成 null（還沒有）。
    let r = null;
    try {
      // fetch 送出 POST 請求到 api/answer。這次送的是 JSON 格式：
      // headers 告訴伺服器「內容是 JSON」，JSON.stringify 把 JS 物件轉成 JSON 文字。
      // track 用英文版的領域名稱（I18N.en.tracks[...][0]），讓後端不管介面語言都收到同樣的值。
      // || "" 的意思是：沒有值的時候送空字串，而不是送 undefined。
      const res = await fetch("api/answer", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),   // AI 太慢（超過 25 秒）：放棄，直接往下走
        body: JSON.stringify({
          lang: practiceLang(), track: I18N.en.tracks[state.form.track][0], session_id: ses.id,
          question_id: qid, question: q.text, follow_up: ses.follow || "", follow_ups_used: ses.used,
          total: ses.questions.length, transcript: text, name: ses.name || "",
        }),
      });
      // 伺服器回應成功才解析 JSON；r 會是像 { decision: "next", reply: "好的，謝謝", expression: "smile" } 的物件。
      if (res.ok) r = await res.json();
    } catch (e) { /* 連不上網路：下面照樣往下走 */ }
    // 等待期間換了練習或離開面試頁：不用處理
    // 等 AI 的這段時間（最多 25 秒）使用者可能已經離開：state.session 被換掉就代表是不同的練習了。
    if (state.session !== ses || route() !== "interview") return;
    // 步驟 6：決定下一步。last：這是不是最後一題；AI 沒回應時，最後一題就結束，否則下一題
    const last = ses.idx + 1 >= ses.questions.length;
    // 保底：AI 沒回應或格式不對時，自己決定 —— 最後一題就 "end"（結束），不然就 "next"（下一題）。
    if (!r || !r.decision) r = { decision: last ? "end" : "next", reply: "" };
    // AI 覺得回答得好時，面試官微笑 2.5 秒
    // performance.now() + 2500：記下「微笑到什麼時間為止」（現在之後 2500 毫秒），頭像程式會檢查這個時間。
    if (r.expression === "smile") IVS.smileUntil = performance.now() + 2500;
    // reply：面試官對這次回答的簡短回應（例如「好的，謝謝」）
    // String(...) 確保是文字（就算 r.reply 是 undefined 也會先用 "" 代替），trim() 去掉前後空白。
    const reply = String(r.reply || "").trim();
    // say：面試官等一下要說的話，由下面的 if / else 決定。
    let say;
    // 追問：每題最多 1 次（ses.used < 1）
    // AI 想追問，而且有追問題目、這題還沒追問過，才採用追問；否則就算 AI 想追問也直接進下一題。
    if (r.decision === "follow_up" && r.question && r.question.text && ses.used < 1) {
      ses.used = 1;
      ses.follow = r.question.text;
      say = ses.follow;
    // 結束：說回應 + 結束語
    } else if (r.decision === "end" || last) {
      ses.done = true; ses.follow = null;
      // (reply ? reply + " " : "")：有回應就在後面加一個空白再接結束語，沒有回應就只說結束語。
      say = (reply ? reply + " " : "") + t.ivEnd;
    // 下一題：題號加 1、重設追問次數，說回應 + 下一題題目
    } else {
      ses.idx++; ses.used = 0; ses.follow = null;
      say = (reply ? reply + " " : "") + currentQuestion().text;
    }
    // 清空逐字稿，面試官說話，說完再聆聽
    STT.finals = []; STT.partial = "";
    sayThenListen(say);
  }

  // 重畫畫面時（例如跳出心率提示、音樂面板）保留使用者已打的字：每次輸入都存到 ANS.typed
  // document.addEventListener("input", 回呼)：在整個網頁上監聽「輸入」事件，任何輸入框有打字都會呼叫回呼。
  // e.target 是「實際被打字的那個元素」，只處理 id 是 typedAnswer 的作答框。
  // 為什麼要這樣做？render() 重畫時會用新的 HTML 取代舊的作答框，先把文字存起來，重畫後才能放回去。
  document.addEventListener("input", (e) => { if (e.target.id === "typedAnswer") ANS.typed = e.target.value; });
  // ==================== 20. 暖身：量完平靜心率後一段不計分的對話，就像真的面試或課堂一樣 ====================
  // 不在量心率的時候進行：說話會讓心率上升、頭也會動（隊友的量測流程也是全程安靜）。
  //
  // 面試暖身：從回答中猜出名字，面試官打招呼（有名字就叫名字），接著唸出第一題
  // 【函式 warmUpInterview(ses, text)】
  // 輸入：ses 練習資料、text 使用者對「請自我介紹／你叫什麼名字」的回答。
  // 回傳：無；會設定 ses.name、ses.warm = "done"，並讓面試官打招呼後唸第一題。
  // 誰呼叫：submitAnswer()（當 ses.warm 是 "ask"，代表正在暖身）。
  function warmUpInterview(ses, text) {
    ses.name = guessName(text);
    ses.warm = "done";
    STT.finals = []; STT.partial = "";
    // 有猜到名字 → 把翻譯文字裡的 {name} 換成名字；沒猜到 → 用不叫名字的版本。
    const hi = ses.name ? t.warmReplyI.replace("{name}", ses.name) : t.warmReplyNoName;
    sayThenListen(hi + " " + currentQuestion().text);
  }
  // 報告暖身：從回答中猜出組別號碼，計時歸零，教授說「好，第 n 組，請開始報告」
  // 【函式 warmUpPresent(text)】
  // 輸入：text 使用者對「你們是第幾組？」的回答。
  // 回傳：無；會設定 PRES.group、PRES.warm = "done"，讓計時歸零並請使用者開始報告。
  // 誰呼叫：submitAnswer()（報告模式、PRES.warm 是 "ask" 時）。
  function warmUpPresent(text) {
    PRES.group = guessGroup(text);
    PRES.warm = "done";
    STT.finals = []; STT.partial = "";
    // 報告計時從現在開始算，暖身對話的時間不算進去。
    seconds = 0;
    const el = $("timer");
    if (el) el.textContent = fmt(0);
    sayThenListen(PRES.group ? t.warmReplyP.replace("{n}", PRES.group) : t.warmReplyPNo);
  }
  // 從暖身的回答中猜出名字："我叫王小明" / "叫我小明就好" / "王小明" / "My name is Alex" → 名字；
  // 不確定時回傳 ""（之後就不叫名字，避免叫錯）
  // 【函式 guessName(text)】
  // 輸入：一段回答文字。回傳：名字字串，或 ""（猜不到）。
  // 誰呼叫：warmUpInterview()。
  // 這裡大量使用正規表示式：[一-鿿] 代表「一個中文字」、{1,8} 代表「1 到 8 個」、
  // \s* 代表「任意個空白」、(?: … ) 只是把選項包起來、( … ) 會把找到的內容「抓出來」放到 m[1]。
  function guessName(text) {
    // 先把標點換成空白
    const s = String(text).replace(/[，。！？、,.!?]/g, " ").trim();
    // 方法 1：找「我叫／我是／叫我／名字是…」後面的 1–8 個中文字
    // exec 會回傳找到的結果陣列（m[0] 整段、m[1] 第一個括號抓到的內容），找不到回傳 null。
    let m = /(?:我叫做|我叫|我是|叫我|名字是|名字叫|我姓)\s*([\u4e00-\u9fff]{1,8})/.exec(s);
    // 有找到就取 m[1]（名字部分），否則先設成空字串。
    let name = m ? m[1] : "";
    // 方法 2：英文的 "my name is / I'm / call me…" 後面的單字
    // 最後的 i 代表不分大小寫；[a-z][a-z-]{0,19} 是「英文字母開頭，後面最多再 19 個字母或連字號」。
    if (!name) { m = /(?:my name is|i am|i'm|call me|this is)\s+([a-z][a-z-]{0,19})/i.exec(s); if (m) name = m[1]; }
    // 方法 3：整句只有 2–4 個中文字（例如只說「王小明」），或只有一兩個英文單字（取第一個）
    if (!name) {
      // \s+ 是「一個以上的空白」，全部換成一個空白，讓多餘的空白不會影響判斷。
      const bare = s.replace(/\s+/g, " ").trim();
      // ^ 和 $ 分別代表「開頭」和「結尾」，所以這條規則要求「整句」剛好是 2～4 個中文字。
      // .test() 只回答 true / false（有沒有符合）。
      if (/^[\u4e00-\u9fff]{2,4}$/.test(bare)) name = bare;
      // 一兩個英文單字、總長不超過 20：split(" ") 用空白切開成陣列，[0] 取第一個單字。
      else if (/^[a-z]+( [a-z]+)?$/i.test(bare) && bare.length <= 20) name = bare.split(" ")[0];
    }
    if (!name) return "";
    // 清理：去掉名字後面多抓到的字（就好、喔、同學、今年…等）
    // 名字結尾符合這些字（| 是「或」，.* 是「後面任何字」）就刪掉，例如「小明就好」→「小明」。
    name = name.replace(/(就好了?|就可以了?|就行|喔|哦|啦|呀|吧|同學|今年.*|來自.*|目前.*)$/, "");
    // 「資管系的王小明」→ 取「的」後面那段
    // split("的") 用「的」切開成陣列，pop() 取最後一段。
    if (name.includes("的")) name = name.split("的").pop();
    // 中文名字太長（超過 4 個字）只取前 3 個字
    // slice(0, 3) 取第 0～2 個字（不含第 3 個）。
    if (/^[\u4e00-\u9fff]+$/.test(name) && name.length > 4) name = name.slice(0, 3);
    // 英文名字改成首字大寫，例如 alex → Alex
    // name[0] 是第一個字母，toUpperCase() 轉大寫；slice(1) 是其餘字母，toLowerCase() 轉小寫。
    if (/^[a-z]/i.test(name)) name = name[0].toUpperCase() + name.slice(1).toLowerCase();
    // 最後檢查長度 1～20；不合理就回傳 ""，寧可不叫名字也不要叫錯。
    return name.length >= 1 && name.length <= 20 ? name : "";
  }
  // 中文數字對照表
  // 物件當作「對照表」：ZH_DIGIT["三"] 會得到 3。
  const ZH_DIGIT = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  // 英文數字 one～twelve（位置 + 1 就是數值）
  const EN_NUM = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  // 【函式 zhNumber(x)】
  // 輸入：x 一小段文字（阿拉伯數字或中文數字）。回傳：1～99 的數字，或 null。
  // 誰呼叫：guessGroup()。
  function zhNumber(x) {   // 把 "3" / "三" / "十二" / "二十" 轉成數字（1–99）；看不懂回傳 null
    // 阿拉伯數字直接轉
    // \d+ 代表一個以上的阿拉伯數字；Number("12") 把文字 "12" 轉成數字 12。
    if (/^\d+$/.test(x)) return Number(x);
    // 有「十」的：十位數（沒寫就是 1）× 10 + 個位數（沒寫就是 0）
    const m = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(x);
    // m[1] 是「十」前面的字、m[2] 是後面的字，例：「二十三」→ 2 × 10 + 3 = 23；「十二」→ 1 × 10 + 2 = 12。
    if (m) return (m[1] ? ZH_DIGIT[m[1]] : 1) * 10 + (m[2] ? ZH_DIGIT[m[2]] : 0);
    // 單一個中文數字
    // x in ZH_DIGIT 檢查這個字有沒有在對照表裡。
    return x.length === 1 && x in ZH_DIGIT ? ZH_DIGIT[x] : null;
  }
  // 從暖身的回答中猜出組別號碼："我們是第三組" / "第 3 組" / "三組" / "group 5" / "5" → 組號；不確定時回傳 null
  // 【函式 guessGroup(text)】
  // 輸入：一段回答文字。回傳：1～99 的組號，或 null（猜不到）。
  // 誰呼叫：warmUpPresent()。
  function guessGroup(text) {
    const s = String(text);
    // n 用 let 宣告，因為後面三種方法會依序嘗試、可能改變它的值；null 代表「還沒猜到」。
    let n = null;
    // 方法 1：「第 X 組」或「X 組」
    // 第? 代表「第」可有可無；[0-9]{1,2} 是 1～2 位數字；[一二…十]{1,3} 是 1～3 個中文數字。
    const m = /第?\s*([0-9]{1,2}|[一二兩三四五六七八九十]{1,3})\s*組/.exec(s);
    if (m) n = zhNumber(m[1]);
    // 方法 2：英文 "group 5" / "group number five"
    if (n === null) {
      // new RegExp(文字, "i") 用文字組出正規表示式；EN_NUM.join("|") 把英文數字接成 one|two|three…，
      // 所以 one～twelve 也能被找到。樣板字串裡的 \\d 寫兩個反斜線，是因為在字串裡反斜線要「跳脫」。
      const e = new RegExp(`group\\s*(?:number\\s*)?(\\d{1,2}|${EN_NUM.join("|")})`, "i").exec(s);
      // 抓到的是數字就直接轉；是英文單字就用 indexOf 找它在清單的位置，+1 就是數值（one 在第 0 個 → 1）。
      if (e) n = /\d/.test(e[1]) ? Number(e[1]) : EN_NUM.indexOf(e[1].toLowerCase()) + 1;
    }
    if (n === null) {
      // 方法 3：很短的回答（12 個字以內）裡只有一個數字："3" / "三" / "我們三"
      // \D 代表「不是數字的字」；整句只能有一組數字才算。後面那條是同樣的規則，換成中文數字的版本。
      const d = /^\D*?(\d{1,2})\D*$/.exec(s) || /^[^一二兩三四五六七八九十]*([一二兩三四五六七八九十]{1,3})[^一二兩三四五六七八九十]*$/.exec(s);
      if (d && s.length <= 12) n = zhNumber(d[1]);
    }
    // 只接受 1–99
    // n && …：n 是 null 或 0 時直接得到「假」，就回傳 null。
    return n && n > 0 && n < 100 ? n : null;
  }

  // ==================== 21. 逐字稿與作答區塊 ====================
  // 產生逐字稿區塊的 HTML。語音辨識還不能用（下載中或失敗）且在等待作答時，顯示可以打字的文字框；
  // 否則顯示即時逐字稿（聆聽中時標題旁有麥克風音量條）。文字內容由 paintTx() 填入。
  // 【函式 transcriptBox(title)】
  // 輸入：title 逐字稿區塊的標題文字。
  // 回傳：一段 HTML 字串（還不是真正的元素，之後由 render() 放進網頁）。
  // 誰呼叫：answerBlock()，以及報告模式頁面的 HTML 樣板。
  // 用「樣板字串」組 HTML：反引號 ` 包住的文字可以換行，${…} 裡放變數；
  // esc() 會把 < > & " 這些特殊符號轉成安全的寫法，避免使用者輸入的文字被瀏覽器當成 HTML 執行。
  // 外層三元運算子：沒辦法語音辨識、而且正在等作答 → 回傳 <textarea> 打字框；否則 → 回傳逐字稿顯示區。
  // 逐字稿區裡還有一個內層三元運算子：正在聽（STT.on）才加上麥克風音量條（<i id="micLvl">），不然放空字串。
  function transcriptBox(title) {
    return STT.status !== "ready" && (ANS.mode === "listening" || ANS.mode === "idle")
      ? `<textarea id="typedAnswer" class="tx-type" rows="4" placeholder="${esc(t.typePh)}">${esc(ANS.typed)}</textarea>`
      : `<div class="tx" id="liveTx" aria-live="polite"><span class="tx-head"><span class="muted">${esc(title)}</span>${STT.on ? `<span class="mic-level" title="${esc(t.micLevel)}" aria-hidden="true"><i id="micLvl"></i></span>` : ""}</span><span id="txText"></span></div>`;
  }
  // 題目下方的作答卡片：即時逐字稿（或打字框），以及依目前步驟顯示的按鈕。
  // 【函式 answerBlock()】
  // 輸入：無（讀 state.session 和 ANS.mode）。回傳：一段 HTML 字串。
  // 誰呼叫：面試頁和報告頁的 HTML 樣板（render() 重畫畫面時）。
  // 按鈕上的 data-action="…" 屬性很重要：點擊時，下面「事件處理」那一段會依這個名稱決定要做什麼。
  function answerBlock() {
    const ses = state.session;
    // 練習已結束（而且結束語已說完）：顯示結束訊息和「看回饋報告」按鈕
    // 下面 return 的樣板字串有兩行：第一行是結束訊息，第二行是一個連到 #report（回饋報告頁）的按鈕。
    // 三元運算子：報告模式顯示報告的結束語，面試模式顯示面試的結束語。
    if (ses && ses.done && ANS.mode !== "speaking") {
      return `<div class="tx"><b>${esc(route() === "present" ? t.presEnd : t.ended)}</b></div>
        <div class="acts"><a class="btn primary" href="#report">${esc(t.toReport)}</a></div>`;
    }
    // listening：是否正在聆聽作答（true / false），下面決定按鈕時會用到。
    const listening = ANS.mode === "listening";
    const tx = transcriptBox(t.liveTx);
    // 主要按鈕依狀態變化：思考中（停用）/ 說話中（停用）/ 聆聽中 →「完成作答」/ 其他 →「開始作答」
    // 每一種狀態用一個樣板字串組出 <button>；disabled 代表按鈕不能按。
    const btn = ANS.mode === "thinking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansThinking)}</button>`
      : ANS.mode === "speaking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansSpeaking)}</button>`
      : listening ? `<button type="button" class="btn dark" data-action="ansDone"><span class="rec-dot"></span>${esc(t.ansDone)}</button>`
      : `<button type="button" class="btn dark" data-action="ansStart"><span class="rec-dot"></span>${esc(t.ansStart)}</button>`;
    // 逐字稿 + 狀態提示列 + 按鈕列（另外有「再唸一次題目」按鈕，思考中時停用）
    // 下面 return 的樣板字串由三部分組成：${tx} 逐字稿、id="txNote" 的提示列（文字由 paintTx() 填）、按鈕列。
    // 「再唸一次」按鈕：用三元運算子在思考中時加上 " disabled"，其他時候加空字串。
    return `${tx}
      <p class="note tx-note" id="txNote" role="status"></p>
      <div class="acts">${btn}<button type="button" class="btn" data-action="speak"${ANS.mode === "thinking" ? " disabled" : ""}>${esc(t.repeat)}</button></div>`;
  }

  // 更新即時逐字稿和狀態提示列。一秒會更新很多次，所以只改這兩個元素的內容，不重畫整頁。
  // 【函式 paintTx()】
  // 輸入：無（讀 STT 和 ANS）。回傳：無；只改 txText 和 txNote 兩個元素。
  // 誰呼叫：onSttResult()（每次有辨識結果）、loadStt()（下載進度）、startListening().then(...)、render() 之後。
  function paintTx() {
    const el = $("txText"), note = $("txNote");
    // 狀態提示：優先顯示 ANS.note；否則依語音辨識狀態顯示下載進度 / 無法使用 / 聆聽中的說明
    // A || (B ? … : …)：ANS.note 有文字就顯示它；沒有才看語音辨識狀態，用連續三元運算子決定要顯示哪句。
    // replace("{p}", STT.pct) 把文字裡的 {p} 換成下載百分比。
    if (note) {
      note.textContent = ANS.note
        || (STT.status === "loading" ? t.sttLoading.replace("{p}", STT.pct)
        : STT.status === "fail" ? t.sttFail
        : ANS.mode === "listening" ? t.ansListening : "");
    }
    if (!el) return;
    // 已確定的句子和辨識中的句子（都先整理成小寫英文、繁體中文）
    // map(tidyText) 把每一句整理過，filter(Boolean) 去掉整理完變成空字串的句子。
    const finals = STT.finals.map(tidyText).filter(Boolean);
    const partial = STT.partial ? tidyText(STT.partial) : "";
    // 還沒有任何文字：聆聽中顯示「…」，否則顯示說明
    // className = "muted" 套用淡色樣式；寫完提示文字就 return 結束。
    if (!finals.length && !partial) { el.className = "muted"; el.textContent = ANS.mode === "listening" ? "…" : t.txIdle; return; }
    // 先放已確定的句子，辨識中的句子另外包在 tx-partial 的 <span> 裡（CSS 讓它看起來比較淡）
    // 清掉 muted 樣式。
    el.className = "";
    // 先把已確定的句子用分隔符號接起來；如果「有已確定句子」而且「有辨識中的句子」，最後再補一個分隔符號。
    el.textContent = finals.join(practiceLang() === "en" ? ". " : "，") + (finals.length && partial ? (practiceLang() === "en" ? ". " : "，") : "");
    // document.createElement("span") 建立一個新的 <span> 元素，appendChild 把它加到 el 的最後面。
    // 用 textContent 放文字（不是 innerHTML），辨識出的文字就不會被當成 HTML，比較安全。
    if (partial) { const sp = document.createElement("span"); sp.className = "tx-partial"; sp.textContent = partial; el.appendChild(sp); }
  }

  // ==================== 22. 文字轉語音（瀏覽器內建，免費，不需要 API 金鑰）====================
  // 面試官說話時，頭像會播放「說話」的嘴巴動畫。
  // 會挑選瀏覽器裡最自然的聲音。Edge 瀏覽器內建免費的神經網路語音
  // （zh-TW 有 "Microsoft HsiaoChen Online (Natural)"），所以用 Edge 聽起來最好。
  // tts：瀏覽器的語音合成功能（不支援的瀏覽器是 null）
  // window.speechSynthesis 是瀏覽器內建的語音合成工具；|| null 表示不支援時存 null，之後用 if (!tts) 判斷。
  const tts = window.speechSynthesis || null;
  // 瀏覽器可用的聲音清單
  let voices = [];
  // 讀取（或重新讀取）瀏覽器的聲音清單
  // 【函式 loadVoices()】
  // 輸入：無。回傳：無；把瀏覽器目前的聲音清單存到 voices 變數（不支援語音時存空陣列）。
  // 誰呼叫：下面這行一開始呼叫一次，以及瀏覽器發出 "voiceschanged" 事件時。
  const loadVoices = () => { voices = tts ? tts.getVoices() : []; };
  // 聲音清單變動時（例如載入完成）重新讀取
  // addEventListener("voiceschanged", loadVoices)：註冊事件監聽，聲音清單有變化時瀏覽器會自動呼叫 loadVoices。
  if (tts) { loadVoices(); tts.addEventListener("voiceschanged", loadVoices); }
  // Chrome 是非同步載入聲音清單的；第一次使用時最多等 1 秒讓清單載入。
  // 【函式 voicesReady()】
  // 輸入：無。回傳：Promise，聲音清單準備好（或等了 1 秒）時兌現。
  // 誰呼叫：speak()，每次朗讀前先 await 它。
  // 三元運算子：清單已經有東西 → 回傳立刻兌現的 Promise；還是空的 → 建立一個新 Promise：
  //   1000 毫秒後一定兌現（setTimeout），或在 voiceschanged 事件發生時提早兌現（並取消計時器）。
  //   { once: true } 代表這個監聽只執行一次就自動移除。
  const voicesReady = () => voices.length ? Promise.resolve() : new Promise((res) => {
    const to = setTimeout(res, 1000);
    tts.addEventListener("voiceschanged", () => { clearTimeout(to); loadVoices(); res(); }, { once: true });
  });

  // 依語言幫每個可用的聲音打分數，挑出分數最高的聲音；都不合適時回傳 null（交給瀏覽器預設）。
  // 【函式 pickVoice(lang)】
  // 輸入：lang 練習語言（"en" 或中文）。回傳：一個聲音物件，或 null。
  // 誰呼叫：speak()。
  function pickVoice(lang) {
    // 一律優先台灣華語：地區比音質重要。
    // 刻意排除 zh-HK（那些聲音說的是粵語）；zh-CN 是帶大陸口音的普通話，當作最後選擇。
    // want：想要的語言順序（陣列），排越前面越優先。
    const want = lang === "en" ? ["en-US", "en-GB", "en"] : ["zh-TW", "zh-CN", "zh"];
    // 把語言代碼統一成小寫、用「-」連接（有些系統寫成 zh_TW）
    // 【小函式 norm(v)】輸入聲音物件 v，回傳整理過的語言代碼，例如 "zh_TW" → "zh-tw"。
    const norm = (v) => v.lang.replace("_", "-").toLowerCase();
    // 幫一個聲音打分數（越高越好，-1 = 不能用）
    // 【小函式 score(v)】輸入聲音物件 v，回傳分數（數字）。
    const score = (v) => {
      // 這個聲音的語言排在 want 的第幾個；不在清單裡，或是粵語，就給 -1（不考慮）
      // findIndex 是陣列方法：找出第一個讓回呼函式回傳 true 的元素位置，找不到回傳 -1。
      const i = want.findIndex((w) => norm(v).startsWith(w.toLowerCase()));
      if (i < 0 || (lang !== "en" && /^zh-(hk|yue)/.test(norm(v)))) return -1;
      // (want.length - i) × 1000：排第一個的語言分數最高。例如 want 有 3 個，第 0 個得 3000 分、第 1 個得 2000 分。
      // 音質加分最多只有 100 多分，所以「地區」永遠比「音質」重要。
      let s = (want.length - i) * 1000;                    // 地區最重要（每差一個順位差 1000 分）
      if (/natural|online|neural/i.test(v.name)) s += 100; // 神經網路語音（Edge、部分 Windows / Android）
      else if (/google/i.test(v.name)) s += 50;           // Chrome 的線上語音
      else if (/premium|enhanced/i.test(v.name)) s += 40; // Apple 的高品質語音
      // 面試官是女性：優先選女聲
      // （Edge 曉臻／曉雨 = HsiaoChen / HsiaoYu、Windows 的 Hanhan / Yating、Apple 的 Mei-Jia；英文的 Jenny / Aria / Samantha）
      if (/曉臻|曉雨|hsiaochen|hsiaoyu|hanhan|yating|mei-?jia|jenny|aria|samantha/i.test(v.name)) s += 5;
      return s;
    };
    // 找出分數最高的聲音
    let best = null, bestScore = -1;
    // forEach 走過每個聲音，算分數；比目前最高分還高就換成它。最後 best 就是最高分的聲音。
    voices.forEach((v) => { const s = score(v); if (s > bestScore) { best = v; bestScore = s; } });
    return best;
  }

  // 把文字切成一句一句（每段最多 max 個字），長文字才不會被截斷（Chrome 單次朗讀超過約 15 秒就會停掉）。
  // 60 個字大約是 12 秒的中文語音。
  // 【函式 chunks(text, max = 60)】
  // 輸入：text 要唸的文字、max 每段最多幾個字（沒傳時預設 60）。
  // 回傳：字串陣列，每個元素是一段要唸的文字。
  // 誰呼叫：speak()。
  function chunks(text, max = 60) {
    // 先依句號、問號、驚嘆號、分號或換行切成句子
    // 這條正規表示式的意思：[^。！？…]+ 是「一串不是標點的字」，後面可以接幾個句尾標點；| \n+ 是「或一串換行」。
    // match 加上 g 會回傳所有找到的句子；完全找不到時，就把整段文字當成一句（[text]）。
    const parts = text.match(/[^。！？!?；;\n]+[。！？!?；;]*|\n+/g) || [text];
    // out：切好的段落都放在這個陣列裡。
    const out = [];
    parts.forEach((p) => {
      p = p.trim();
      if (!p) return;
      // 短句盡量和前一段合併（不超過 max 字），減少停頓；單句太長就硬切成每 max 字一段
      const last = out[out.length - 1];
      if (last && last.length + p.length <= max) out[out.length - 1] = last + " " + p;
      // 硬切：i 每次加 max，slice(i, i + max) 取出 max 個字為一段。
      else for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max));
    });
    return out;
  }

  // speak(text, lang)：把文字唸出來；面試的一問一答流程（sayThenListen）每次都會用它唸出新題目或回應。
  // 回傳一個 Promise，唸完（或被停止）時完成，所以可以用 await 等它唸完。
  // speakRun：第幾次朗讀的編號，用來判斷某次朗讀是否已經被新的朗讀取代
  let speakRun = 0;
  // 【函式 speak(text, lang)】
  // 輸入：text 要唸的文字（沒傳時預設唸目前題目）、lang 語言（沒傳時用介面語言）。
  // 回傳：Promise，全部唸完、被取消或逾時時兌現。
  // 會改變：speakRun（朗讀編號），並透過 setTalking() 控制面試官頭像的嘴巴動畫。
  // 誰呼叫：sayThenListen()；在主控台也可以用 coachSpeak("你好") 測試。
  async function speak(text = currentQuestion().text, lang = state.lang) {
    // 瀏覽器不支援語音合成：直接結束
    if (!tts) return;
    // ++speakRun 先把編號加 1 再取值；run 記住「我是第幾次」，之後只要 run !== speakRun 就代表已經有更新的朗讀了。
    const run = ++speakRun;          // 新的呼叫會取代這一次
    // 停掉正在唸的內容
    tts.cancel();
    await voicesReady();
    // 等待聲音清單期間又有新的朗讀：這次就不唸了
    if (run !== speakRun) return;
    // 挑聲音，並把文字切成好幾段。
    const voice = pickVoice(lang);
    const parts = chunks(text);
    // 自己建立一個 Promise，在 done() 或 resolve() 被呼叫時兌現，speak() 的呼叫者就會停止等待。
    return new Promise((resolve) => {
      // 有些瀏覽器永遠不會發出「唸完」事件（沒有安裝語音、分頁在背景）：等一段寬鬆的時間後就放棄，
      // 讓麥克風仍然能打開。每個字約 0.35 秒，連很慢的中文語速也夠用。
      // 保險計時器：等待時間 = 5000 毫秒 + 每個字 350 毫秒。時間到還沒唸完，也呼叫 done() 當作唸完。
      // （這裡先使用了下一行才宣告的 done；因為計時器是「之後」才執行，那時 done 已經存在，所以沒問題。）
      const guard = setTimeout(() => done(), 5000 + text.length * 350);
      // 唸完：取消保險計時器、停止嘴巴動畫（如果還是最新的一次）、完成 Promise
      const done = () => { clearTimeout(guard); if (run === speakRun) setTalking(false); resolve(); };
      // 每一段建立一個「朗讀內容」（utterance），依序排進瀏覽器的朗讀佇列
      // forEach 的回呼有兩個參數：p 是這一段文字、i 是第幾段（從 0 開始）。
      parts.forEach((p, i) => {
        // SpeechSynthesisUtterance 是「一段要唸的話」的物件，可以設定語言、聲音、音高、語速和事件。
        const u = new SpeechSynthesisUtterance(p);
        // 沒找到合適的聲音時，至少告訴瀏覽器用哪種語言
        u.lang = voice ? voice.lang : (lang === "en" ? "en-US" : "zh-TW");
        if (voice) u.voice = voice;
        const vc = IV_VOICE[ivId()] || [1, 1];   // 每位面試官固定使用同樣的音高和語速
        // pitch 音高、rate 語速，1 是正常；從 IV_VOICE 表格查出這位面試官的設定。
        u.pitch = vc[0]; u.rate = vc[1];
        // 第一段開始唸時，面試官開始動嘴巴
        if (i === 0) u.onstart = () => { if (run === speakRun) setTalking(true); };
        // cancel() 會比較晚才對舊的朗讀內容發出 "end" / "error" 事件，所以舊一輪的事件要忽略（done 裡有檢查 run）
        // 最後一段唸完才算全部唸完
        if (i === parts.length - 1) u.onend = done;
        // 出錯：如果是被中斷或取消（例如換題），只完成 Promise；其他錯誤就當作唸完
        // e.error 是錯誤種類。被我們自己 cancel() 中斷的不算真的錯誤，只要 resolve()，不去碰嘴巴動畫。
        u.onerror = (e) => { if (e.error !== "interrupted" && e.error !== "canceled") done(); else resolve(); };
        // tts.speak(u) 把這段話排進瀏覽器的朗讀佇列，瀏覽器會照順序一段一段唸。
        tts.speak(u);
      });
    });
  }
  // 立刻停止說話：讓編號前進（舊的朗讀失效）、取消朗讀、停止嘴巴動畫
  // 【函式 stopSpeaking()】
  // 輸入：無。回傳：無。
  // 誰呼叫：換頁時（onRouteChange）、報告模式按「重新報告」時。
  function stopSpeaking() {
    speakRun++;
    if (tts) tts.cancel();
    setTalking(false);
  }
  window.coachSpeak = speak;   // 方便在瀏覽器主控台測試：coachSpeak("你好")

  // ==================== 23. 事件處理 ====================
  // 整個網頁只綁一個 click 監聽器（事件委派）：按鈕用 data-action 屬性標明要做什麼，
  // 這樣 render() 重畫畫面後，新的按鈕也不需要重新綁定。
  // 什麼是「事件委派（event delegation）」？
  // 不在每個按鈕上分別綁監聽，而是在最外層的 document 綁一個；不管點到網頁哪裡，事件都會一路「冒泡」到 document，
  // 再由這個回呼函式檢查「被點的是什麼」。好處是按鈕被 render() 換掉、重新產生，也不用重新綁定。
  // 輸入：e 是點擊事件物件，e.target 是實際被點到的元素（可能是按鈕裡面的小圖示或文字）。
  // 回傳：無；依按鈕的 data-action 呼叫對應的函式。
  document.addEventListener("click", (e) => {
    // 語言切換按鈕：換語言、存起來、重畫
    // closest(選擇器) 從被點的元素開始往上層找，回傳第一個符合的元素；[data-lang] 代表「有 data-lang 屬性的元素」。
    // 所以就算點到按鈕裡的文字，也能找到按鈕本身。
    const langBtn = e.target.closest("[data-lang]");
    if (langBtn) {
      // dataset.lang 讀取 HTML 屬性 data-lang 的值（例如 "zh" 或 "en"）；HTML 寫 data-xxx，JS 用 dataset.xxx 讀。
      state.lang = langBtn.dataset.lang;
      // 換成另一種語言的文字包，之後畫面上的文字都會用新語言。
      t = I18N[state.lang];
      // saveLang 會用 localStorage 存起來。localStorage 是瀏覽器提供的小型儲存空間，資料關掉網頁也不會消失，
      // 下次打開網頁時就能讀回使用者上次選的語言。
      saveLang(state.lang);
      render();
      return;
    }
    // 找到被點的元素（或它的上層）中有 data-action 的那一個
    const el = e.target.closest("[data-action]");
    if (!el) return;
    // a 是動作名稱，例如 "ansDone"；下面用一連串 if / else if 比對，只會執行符合的那一個。
    const a = el.dataset.action;
    // 依動作名稱分別處理：
    // mode 切換練習模式、cam 開關鏡頭、music 播放放鬆音樂
    if (a === "mode") { if (state.mode !== el.dataset.value) { state.mode = el.dataset.value; render(); } }
    else if (a === "cam") toggleCamera();
    // 播放音樂：先把面板切成音樂面板、重畫，再開始播放。
    else if (a === "music") { state.panel = "music"; render(); startMusic(); }
    else if (a === "dismiss") {
      // 在提示框按「不用了」：到下一題之前都不再提示。按「停止音樂」則只是停止音樂。
      if (state.panel === "alert") HR.quietQ = questionNo();
      stopMusic(); state.panel = "none"; HR.alertPct = 0; render();
    }
    // skipRest 跳過等候室、toQa 報告講完開始提問
    else if (a === "skipRest") finishRest(true);
    else if (a === "toQa") presentDone();
    else if (a === "toTalk") {   // 重新報告：清掉報告內容和問題，回到報告階段並開始聆聽
      stopSpeaking(); stopListening();
      state.phase = "talk"; state.session = null; STT.finals = []; STT.partial = ""; ANS.mode = "idle"; ANS.note = "";
      seconds = 0; render(); startListening();
    }
    // sel 報告頁選擇要看哪一題的回饋；speak「再唸一次題目」（報告暖身時重問組別）；
    // ansStart / ansDone 開始／完成作答；start 開始模擬面試
    else if (a === "sel") { state.sel = Number(el.dataset.value); render(); }
    // 三元運算子：報告模式且正在問組別 → 再問一次組別；其他情況 → 再唸一次目前題目。
    else if (a === "speak") sayThenListen(route() === "present" && PRES.warm === "ask" ? t.warmAskP : currentQuestion().text);
    else if (a === "ansStart") startListening();
    else if (a === "ansDone") submitAnswer();
    else if (a === "start") startInterview(el);
    // 設定頁的分段選擇（練習語言、報告後提問數）：存值，並只更新同一組按鈕的選取狀態（不重畫整頁）
    else if (a === "speakLang" || a === "qcount") {
      // qcount（題數）要存成數字，speakLang（語言）存文字。
      state.form[a] = a === "qcount" ? Number(el.dataset.value) : el.dataset.value;
      // 同一組按鈕在同一個父元素裡：找出所有 role=radio 的按鈕，只有被點的那個設成 aria-checked="true"，其他是 "false"。
      el.parentElement.querySelectorAll("[role=radio]").forEach((b) => b.setAttribute("aria-checked", b === el));
    }
    // pick 點「上傳檔案」→ 觸發隱藏的檔案選擇框；unfile 移除檔案；aiRetry 重新產生 AI 回饋（清掉舊結果後重畫）
    // $(el.dataset.value + "File") 例如 $("jdFile")；inp.click() 用程式「幫使用者點一下」隱藏的檔案選擇框，跳出選檔視窗。
    else if (a === "pick") { const inp = $(el.dataset.value + "File"); if (inp) inp.click(); }
    else if (a === "unfile") removeUpload(el.dataset.value);
    // 把舊的 AI 回饋清空（null）、重試次數歸零，重畫時報告頁就會重新向後端要一次回饋。
    else if (a === "aiRetry") { if (state.session) { state.session.report = null; state.session.reportTries = 0; } render(); }
  });

  // 用「上傳檔案」按鈕選好檔案時（隱藏的 input 有 data-upload 屬性，值是 "jd" 或 "resume"）
  // 「change」事件：選好檔案、勾選框改變等「值確定改變」時觸發。這裡也是用事件委派，在 document 上統一處理。
  // 輸入：e 事件物件。會改變：呼叫 handleUpload() 讀取檔案內容。
  document.addEventListener("change", (e) => {
    // e.target.dataset && …：先確認元素有 dataset，再讀 data-upload 屬性；沒有就得到 undefined。
    const key = e.target.dataset && e.target.dataset.upload;
    if (!key) return;
    // files 是使用者選的檔案清單，[0] 取第一個檔案。
    const file = e.target.files[0];
    e.target.value = "";  // 清空，讓使用者可以再選同一個檔案
    handleUpload(key, file);
  });

  // 把檔案拖曳到職缺說明／履歷文字框上（拖曳一般文字進去仍照常運作）
  // dropTarget：找出拖曳位置所在的可放置區域（有 data-drop 的文字框，或 data-drop-card 卡片）
  // 【函式 dropTarget(e)】
  // 輸入：e 拖曳事件。回傳：可放置的元素，或 null。
  // 誰呼叫：下面 dragover、dragleave、drop 三個事件監聽。
  // 三元運算子：e.target 有 closest 方法（是一般元素）才往上找；有些目標（例如文字節點）沒有，就回傳 null。
  const dropTarget = (e) => (e.target.closest ? e.target.closest("textarea[data-drop], [data-drop-card]") : null);
  // 拖曳經過：允許放下（preventDefault），並加上 dragging 樣式提示使用者；離開時拿掉樣式
  // 「dragover」事件：拖著東西經過元素上方時會不停觸發。
  // 瀏覽器預設「不允許放下」，呼叫 e.preventDefault() 取消預設行為，才可以放下。
  document.addEventListener("dragover", (e) => {
    const ta = dropTarget(e);
    if (ta) { e.preventDefault(); ta.classList.add("dragging"); }
  });
  // 「dragleave」事件：拖著東西離開元素時觸發，拿掉提示樣式。
  document.addEventListener("dragleave", (e) => { const ta = dropTarget(e); if (ta) ta.classList.remove("dragging"); });
  // 放下：如果拖進來的是檔案，就阻止瀏覽器直接打開檔案，改成讀取文字放進文字框
  // 「drop」事件：真的放下時觸發。
  document.addEventListener("drop", (e) => {
    const ta = dropTarget(e);
    if (!ta) return;
    ta.classList.remove("dragging");
    // 拖進來的不是檔案（例如一段文字）：交給瀏覽器照常處理
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    // data-field 或 data-key 屬性記錄這是哪個欄位（職缺說明或履歷），交給 handleUpload 讀檔並填入。
    handleUpload(ta.dataset.field || ta.dataset.key, e.dataTransfer.files[0]);
  });


  // 設定頁表單：使用者輸入時把值記到 state；換「應徵領域」時，直接替換職缺下拉選單的選項（不重畫整頁）。
  // 有 data-field 屬性的欄位才處理，屬性值就是欄位名稱。
  // 這是另一個「input」事件監聽（和上面作答框那個分開，各管各的）：
  // 輸入：e 事件物件；e.target.dataset.field 是欄位名稱。會改變：state.form 裡對應的值。
  document.addEventListener("input", (e) => {
    const k = e.target.dataset && e.target.dataset.field;
    if (!k) return;
    // 換領域：職缺重設為第一個，並更新職缺選單
    if (k === "track") {
      // 下拉選單的值是文字，Number(...) 轉成數字（第幾個領域）。
      state.form.track = Number(e.target.value);
      state.form.job = 0;
      const js = $("jobSel");
      // innerHTML 直接換掉下拉選單裡面的 HTML（<option> 清單）；jobOptions() 會依新領域產生職缺選項。
      if (js) js.innerHTML = jobOptions();
    } else if (k === "job") state.form.job = Number(e.target.value);
    // 音樂音量滑桿：即時調整音量（0–100 換成 0–1）
    else if (k === "volume") {
      state.volume = Number(e.target.value);
      // 音樂正在播（coach 已載入）就馬上套用新音量。
      if (coach) coach.setVolume(state.volume / 100);
    }
    // 放鬆音樂勾選框
    // 勾選框要讀 checked（true / false），不是 value。
    else if (k === "relax") state.form.relax = e.target.checked;
    // 其他文字欄位（履歷、職缺說明、課程主題）：存值；履歷／職缺說明要更新準備清單；有字數統計就更新字數
    else {
      // state.form[k]：用變數 k 當欄位名稱，例如 k 是 "course" 時就等於 state.form.course。
      state.form[k] = e.target.value;
      // ATTACH 是前面定義的物件，列出「履歷、職缺說明」這類附件欄位；是附件欄位才需要更新準備清單。
      if (ATTACH[k]) refreshReady();
      const c = $(k + "Count");
      // 樣板字串組出「目前字數 / 最多字數」，例如「120 / 4000」。
      if (c) c.textContent = `${e.target.value.length} / ${e.target.maxLength}`;
    }
  });

  // 網址的 # 改變（點連結、上一頁／下一頁）時換頁
  // 什麼是「hash 路由器」？這個 App 只有一個 HTML 頁面，靠網址 # 後面的字決定要顯示哪一頁：
  // #intro 介紹、#setup 設定、#prep 準備、#interview 面試、#present 報告、#report 回饋報告。
  // 網址的 # 改變時瀏覽器不會重新載入網頁，只會發出 "hashchange" 事件；
  // 我們監聽這個事件，呼叫 onRouteChange()：它用 route() 讀出目前頁名、停掉上一頁的東西，再 render() 畫出新的一頁。
  // 好處：上一頁／下一頁按鈕、書籤、直接分享網址都能正常運作。
  window.addEventListener("hashchange", onRouteChange);
  // 啟動：網頁一打開就依目前網址畫出對應的頁面
  // 直接呼叫一次：網頁剛打開時還沒有任何 hashchange 事件，所以要手動依目前網址畫出第一個畫面。
  onRouteChange();
// 這是整個 app.js 最外層「立即執行函式（IIFE）」的結尾：(function () { … })(); 會把裡面的程式包起來並立刻執行，
// 裡面宣告的變數不會跑到全域、和其他程式互相干擾。
})();
