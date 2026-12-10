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
(function () {
  "use strict";

  // ==================== 1. 文字（I18N）====================
  // I18N 是「國際化（internationalization）」的縮寫。
  // 這裡存放所有畫面上的文字：zh 是繁體中文、en 是英文，兩邊的屬性名稱要一模一樣，
  // 程式用 t.xxx 取出目前語言的文字（t 在下面的 state 段落設定）。
  // 文字中的 {n}、{name} 等是「佔位符」，程式會用 .replace() 換成實際的數字或名字。
  const I18N = {
    // ----- 繁體中文 -----
    zh: {
      // 頂端列：網站名稱與「首頁」按鈕
      brand: "AI 臨場教練", home: "首頁",
      // 首頁（#intro）：大標題、介紹文字、範例報告預覽卡片、五個功能說明卡片
      heroKicker: ["模擬面試", "課堂報告", "即時回饋"],
      heroTitle: ["上場之前，", "先在這裡練一次。"],
      introBody: "AI 扮演面試官或台下聽眾，依你的履歷或報告內容提問；同時在瀏覽器裡分析表情、臉部朝向、心率與語速，結束後給你逐題回饋。",
      introStart: "開始練習", introSample: "看範例報告",
      introAlt: "範例報告預覽：綜合分數 7.4，各項表現，以及作答過程的緊張程度曲線",
      hcBars: "表現分析", hcBarsMeta: "5 項",
      hcBarItems: [["回答內容", 74], ["臉正對鏡頭", 71], ["語速穩定", 58], ["表情放鬆", 66], ["心率平穩", 62]], hcSample: "範例",
      hcScore: "綜合分數", hcCurve: "緊張程度", hcCurveMeta: "5 題",
      introFeat: [
        ["模擬面試", "AI 面試官依你的履歷出題，回答有問題才追問，每題最多 1 次。"],
        ["課堂報告", "完整講完你的報告，AI 全程不打斷，結束後依內容提出 2–4 個問題。"],
        ["即時分析", "心率與表情和你在等候室時比較，再加上臉部朝向與語速，找出哪一題最緊張。"],
        ["放鬆一下", "偵測到你很緊張時，可以選擇一邊回答、一邊播放依心率自動調整的音樂與雙耳節拍。"],
        ["中英文都能練", "提問和追問用你選的練習語言，回饋報告跟著網頁的語言，中文、英文都可以。"]
      ],
      // 設定頁（#setup）：標題、步驟 1 選模式、步驟 2 填練習內容
      title: "設定這次練習",
      lede: "選擇模式、貼上職缺與履歷，就可以開始。",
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
      modeLabel: "練習模式", modeShortI: "依履歷出題，回答不具體會追問", modeShortP: "完整講完報告，AI 再依內容提問",
      analysis: "分析項目", ready: "準備清單", readyCam: "鏡頭與麥克風：開始後會請你允許", readyPhones: "請戴耳機：放鬆音樂和面試官的聲音才不會被麥克風收進去", readyYes: "已提供", readyNo: "尚未提供",
      // 上傳檔案（職缺說明／履歷）的按鈕、說明與錯誤訊息
      uploadFile: "上傳檔案", fileTypes: "PDF、Word（.docx）、TXT、MD・最大 10MB・也可以拖曳到上方；檔案的文字會放進文字框",
      fileSent: "已把檔案的文字放進上面的文字框，AI 讀的就是這段，可以再修改。", fileReading: "正在讀取檔案的文字…", errNoText: "讀不到這個檔案的文字（可能是掃描檔或圖片），請直接把文字貼上。", removeFile: "移除檔案",
      errType: "只支援 PDF、Word（.docx）、TXT、Markdown（.md）。舊版 .doc 請先另存成 .docx；圖片請改貼文字。", errBig: "檔案超過 10 MB。",
      // 履歷欄位
      resume: "你的履歷", resumePh: "貼上學歷、實習、社團、競賽經歷，面試官會從這裡挑題目深入追問。",
      // 課堂報告模式的設定：課程主題、上傳簡報、報告後提問數、練習語言
      course: "課程與報告主題", coursePh: "例：深度學習概論／期中專題報告", upload: "上傳簡報", uploadHint: "支援 .pptx、.pdf，AI 會參考投影片的文字提問", slidesReading: "正在讀取投影片的文字…", slidesRead: "{name}：已讀出 {n} 頁的文字，AI 提問時會參考", slidesFail: "讀不到這份簡報的文字（可能是圖片或掃描檔），AI 會只依你的口頭報告提問。",
      qcount: "報告後提問數", speakLang: "練習語言",
      // 設定頁步驟 3：分析項目、放鬆音樂選項、隱私說明
      step3: "3　分析項目", relaxOpt: "偵測到我很緊張時，提示我可以一邊回答、一邊播放依心率調整的音樂（需戴耳機）",
      privacy: "鏡頭畫面和聲音只在你的瀏覽器裡分析，不會上傳。送給 AI 的只有文字和數字：履歷、職缺說明、作答逐字稿，以及心率與表情的統計數字（用來出題、評分與調整音樂）。",
      // 開始按鈕文字與題號格式
      startI: "開始模擬面試", startP: "開始報告練習", starting: "正在準備題目…", qLabel: "第 {n} 題",
      // 四種感測（分析）項目：[名稱, 使用的技術]
      sensors: [["表情辨識", "自訓練 CNN"], ["臉部朝向", "MediaPipe 臉部偵測"], ["心率偵測", "rPPG，只用鏡頭"], ["語音辨識", "即時逐字稿、語速、贅字"]],
      on: "已開啟",
      // 面試頁（#interview）：結束按鈕、題目進度、面試官名稱與狀態、鏡頭相關文字
      end: "結束並看報告",
      steps: ["自我介紹", "應徵動機", "行為題", "專業知識", "履歷深入"],
      ivName: "AI 面試官", ivListen: "聆聽中", ivSpeak: "說話中",
      local: "影像只在本機分析", hrTag: "臉部區域：心率偵測", recording: "作答中", camOn: "開啟鏡頭", camOff: "關閉鏡頭", camFail: "無法開啟鏡頭，請檢查瀏覽器權限。",
      // 面試頁預設顯示用的範例追問題目，以及逐字稿、停止作答等按鈕
      followTag: "第 3 題・追問", question: "你提到期限很趕，最後的結果是什麼？你怎麼知道這個做法有效？",
      liveTx: "即時逐字稿",
      stop: "停止作答", repeat: "再唸一次題目",
      // 偵測到緊張時跳出的提示框，和閉環音樂播放卡片的文字
      alertTitle: "你好像有點緊張", alertBody: "你的表情和心率看起來比在等候室時緊繃。要不要一邊回答，一邊在背景播放依心率調整的音樂？",
      listen: "播放放鬆音樂", keepGoing: "不用了",
      alertBodyHr: "心率比在等候室時高出約 {pct}%。要不要一邊回答，一邊在背景播放音樂？音樂會依你的心率自動調整。",
      musicTitle: "閉環音樂播放中", musicBody: "音樂和雙耳節拍在背景播放，面試照常進行。每 5 秒依心率調整：心率偏高時放鬆，平穩後轉為專注。",
      musicMode: "模式", modeRelax: "放鬆", modeFocus: "專注", beat: "雙耳節拍", musicSrc: "音樂",
      musicSrcs: { connecting: "連線 AI 即時音樂中…", ai: "AI 即時生成（Lyria）", test: "測試音源", stems: "預先生成的 AI 音樂", library: "AI 音樂庫", offline: "程式合成音樂" },
      musicFail: "音樂無法播放，請再試一次。",
      // 等候室：開始前量平靜心率時的文字
      restTitle: "等候室", restBody: "面試官馬上就來。請自然坐好、看著鏡頭、頭部不要動，正在量你平靜時的心率。",
      restLeft: "還剩 {n} 秒", restMore: "訊號還不夠，再量一下（最多 60 秒）", restFace: "找不到臉，請面向鏡頭", restSkip: "跳過，直接開始",
      // 暖身對話：面試模式問名字（I），報告模式問組別（P）；不計分
      warmTag: "暖身", warmAskI: "你好，我是今天的面試官。開始之前，先請問怎麼稱呼你？", warmReplyI: "好的，{name}你好，很高興認識你。我們開始吧。",
      warmReplyNoName: "好的，很高興認識你。我們開始吧。", warmAskP: "好，請問你們是第幾組？", warmReplyP: "好，第 {n} 組，請開始報告。", warmReplyPNo: "好，請開始報告。",
      // 準備頁（#prep）：AI 出題、平靜心率、語音辨識模型下載三項進度
      prepTitle: "題目準備中", prepSub: "AI 正在依你的職缺和履歷出題；同時量 30 秒平靜心率，作為之後判斷緊張的基準。兩件都完成就會自動開始面試。",
      prepQ: "AI 出題", prepQWait: "出題中…", prepQDone: "已出好 {n} 題", prepQSample: "AI 暫時無法出題，先用 {n} 題範例題目",
      prepHr: "平靜心率（約 30 秒）", prepCam: "開啟鏡頭中…", prepHrDone: "完成・{b} bpm", prepHrNone: "沒有量到，面試中仍會即時顯示心率",
      prepStt: "語音辨識模型", prepSttWait: "下載中 {p}%（第一次約 200 MB）", prepSttDone: "已就緒", prepSttFail: "無法使用，面試時改用打字作答",
      prepTip: "請自然坐好、臉在畫面中、頭部不要動，慢慢呼吸。", prepSkip: "跳過心率量測", prepBack: "返回設定", prepWaitQ: "心率量好了，題目還在準備，好了會自動開始。",
      // 心率小卡的說明文字（bpm = 每分鐘心跳次數），以及音樂播放卡片的音量、停止按鈕
      hrRest: "量測中", hrCalm: "bpm・平靜時 {b}", hrWeak: "訊號不足，請靠近鏡頭、光線充足", hrNoBase: "bpm・沒有量到平靜心率",
      musicElapsed: "已播放", volume: "音量", stopMusic: "停止音樂",
      // 面試頁右側「即時分析」面板：四個小卡 [名稱, 數值, 說明, 進度條百分比]，以及表情模型的狀態文字
      liveTitle: "即時分析", tension: "綜合緊張程度", high: "偏高", tensionNote: "綜合表情與心率，和你在等候室時的狀態比較",
      metrics: [["臉部朝向", "—", "臉正對鏡頭的時間", 0], ["表情", "—", "表情辨識 CNN", 0], ["心率", "—", "bpm", 0], ["語速", "—", "開始說話後計算", 0]],
      expr: { loading: "載入表情模型中…", fail: "表情模型載入失敗", noFace: "找不到臉，請面向鏡頭", warm: "暖身中，建立基準", levels: ["放鬆", "略緊繃", "緊繃"],
        names: { angry: "生氣", disgust: "厭惡", fear: "害怕", happy: "開心", neutral: "中性", sad: "難過", surprise: "驚訝", contempt: "輕蔑" } },
      // 課堂報告頁（#present）：兩個階段名稱、範例投影片、聆聽提示、範例問題、即時指標
      presentSub: "課堂報告模式",
      phase1: "報告中", phase2: "AI 提問",
      slideNo: "投影片 4 / 12", slideTitle: "系統架構：哪些是我們自己訓練的模型", slideBody: "表情辨識與語音情緒兩個 CNN 自行訓練，Gemini、Whisper、MediaPipe 則串接現成模型。",
      prev: "上一張", next: "下一張", elapsed: "已報告", suggest: "建議 8 分鐘",
      listenTitle: "AI 正在聆聽，不會打斷你", listenBody: "請把報告完整講完。AI 會記下你講的內容（有上傳投影片也會參考），結束後再提問。",
      done: "我講完了，開始提問", qaTitle: "AI 根據你的報告提出 3 個問題", redo: "重新報告", answerBtn: "開始回答",
      qa: [["問題 1", "你們這份報告最核心的結論是什麼？支持它的證據是什麼？"], ["問題 2", "你們的資料或案例是怎麼挑選的？可能有什麼偏誤？"], ["問題 3", "如果再多一個月，你們會怎麼改進這份研究？"], ["問題 4", "這個結果可以推廣到其他情境嗎？有什麼限制？"]],
      pMetrics: [["眼神接觸", "—"], ["表情", "—"], ["語速", "—"], ["心率", "—"]],
      pNote: "眼神接觸以臉是否正對鏡頭估計；語速來自即時逐字稿。",
      // 回饋報告頁（#report）：標題、總分，以及「範例報告」用的假資料（摘要、統計、圖表說明）
      reportHead: "回饋報告", reportSub: "投資銀行部暑期實習・模擬面試", again: "再練一次",
      total: "總分", sampleBadge: "範例報告",
      summary: "內容有具體經驗，結構清楚；主要可以加強的是講出結果與數字，以及第 3 題開始的緊張感。",
      stats: [["臉正對鏡頭", "71%", "低於 60% 會提醒"], ["平均語速", "偏快", "每分鐘 248 字"], ["贅字", "14 次", "「然後」最多"], ["平均心率", "89", "bpm・暖身 78"]],
      scoreAria: "範例總分 7.4 分（滿分 10 分）", statOk: "達標", statWarn: "留意",
      curveTitle: "緊張程度與心率變化",
      chartHint: "滑過圖表，或點一下圖表後用鍵盤左右鍵，可以看每個時間點的數值。",
      chartTension: "綜合緊張程度", chartTensionSub: "0–100・綜合表情與心率，和等候室時比較",
      chartHr: "心率", chartHrSub: "bpm・虛線是暖身時的心率",
      peak: "最高", warmup: "暖身",
      musicOn: "音樂播放中",
      tensionAlt: "緊張程度折線圖：第 3 題升到最高 88，開始播放放鬆音樂後，第 4 題降到 48",
      hrAlt: "心率折線圖：第 3 題升到最高 98 bpm，開始播放放鬆音樂後，第 4 題降到 86 bpm",
      tableShow: "查看資料表", tblTime: "時間", tblPhase: "階段",
      curveNote: "第 3 題（行為題）被追問時緊張程度最高，心率升到 98 bpm；開始在背景播放放鬆音樂後，心率在第 4 題降到 86 bpm，之後維持穩定。",
      // 逐題回饋區塊的標題文字
      perQ: "逐題回饋", good: "做得好的地方", fix: "可以改進", youSaid: "你說的原句", better: "改進版本參考",
      fillNote: "〔請填入〕的部分請換成你自己的真實經驗，系統不會替你編造數字。",
      // 範例報告的五題逐題回饋，每一題的格式：
      // [標題, 主題, 分數, 題目, 做得好的地方, 你說的原句, 可以改進, 改進版本參考, 標籤清單]
      qs: [
        ["第 1 題・自我介紹", "自我介紹", "7.8", "請簡單自我介紹。", "開場先講學校科系與想應徵的方向，條理清楚，時間控制得宜。", "我平常也滿喜歡投資的", "「喜歡投資」太籠統，可以換成一段具體經驗，讓面試官記得你。", "我在大二開始〔請填入：具體的投資或研究經驗〕，這讓我對〔請填入：產業或主題〕特別感興趣。", ["結構清楚", "可再具體"]],
        ["第 2 題・應徵動機", "為什麼選投資銀行", "7.2", "為什麼想走投資銀行？為什麼是我們？", "有提到喜歡高強度的團隊工作，也連結到過去的社團經驗。", "因為貴公司很有名", "沒有說明你對這間公司做過什麼研究，理由太容易套用到任何公司。", "我注意到貴公司近年在〔請填入：具體交易或業務〕的表現，這和我在〔請填入：經歷〕培養的能力相符。", ["缺少公司研究"]],
        ["第 3 題・行為題（追問 1 次）", "期限壓力下完成任務", "6.6", "分享一次你在很緊的期限下完成任務的經驗。", "情境交代清楚，也說明了你如何把工作拆成三個部分分工，行動描述具體。", "最後大家都覺得做得還不錯", "結果太模糊。面試官想知道具體成果：有沒有準時交件？品質如何被肯定？被追問後仍沒有補上數字。", "我們最後提前〔請填入：提前幾小時〕完成，報告拿到〔請填入：成績或評價〕。這次之後，我養成在期限前先排出檢查時間的習慣。", ["STAR：缺少結果（R）", "語速偏快", "心率高峰"]],
        ["第 4 題・財金專業", "三表連動", "7.5", "折舊增加 10 元，三張財務報表會怎麼變？", "正確說出淨利下降與現金流量表加回折舊，觀念正確。", "現金應該也會減少吧", "忽略了稅盾效果：折舊增加會讓所得稅減少，現金其實是增加的。", "淨利減少〔稅後金額〕，但折舊是非現金費用要加回，加上稅盾，現金反而增加〔折舊 × 稅率〕。", ["觀念大致正確", "漏掉稅盾"]],
        ["第 5 題・履歷深入", "個案競賽的貢獻", "7.9", "你在個案競賽中的具體貢獻是什麼？", "清楚說出自己負責財務模型，以及團隊最後的名次。", "我主要是幫忙做一些分析", "「幫忙」會讓貢獻聽起來很小，可以直接說明你負責的部分與成果。", "我負責建立〔請填入：模型或分析名稱〕，找出〔請填入：關鍵發現〕，成為我們提案的核心論點。", ["有成果", "用詞可更主動"]]
      ],
      // 等級名稱、語速單位與名稱、各統計卡的說明（面試頁和報告頁共用）
      levelNames: ["低", "中", "偏高"], paceUnit: "字/分", paceNames: ["偏慢", "適中", "偏快"], eyeSub: "臉正對鏡頭的時間", paceSub: "這一題的語速",
      stEye: "臉正對鏡頭", stEyeSub: "臉正對鏡頭的時間（估計）", stPace: "平均語速", stFill: "贅字", stFillSub: "最多：{w}", stNoSpeech: "沒有作答紀錄",
      // 課堂報告的實際流程文字：逐字稿、教授出題、結束語
      presHint: "請在另一個視窗播放簡報，這裡會即時把你講的話轉成文字；講完後教授會依內容提問。", presTx: "報告逐字稿",
      presDone: "我講完了，開始提問", presMaking: "教授正在看你的報告內容出題…", qaTitleN: "教授根據你的報告提出 {n} 個問題", presNoTalk: "還沒有聽到報告內容，請先講一段再結束。",
      presEnd: "問題就到這裡，謝謝你的報告。", profName: "AI 教授",
      // 作答流程：按鈕、狀態提示、語音辨識與麥克風的訊息、面試結束
      ansStart: "開始作答", ansDone: "完成作答", ansThinking: "面試官思考中…", ansSpeaking: "面試官說話中…",
      ansListening: "聆聽中：說完請按「完成作答」", ansEmpty: "沒有聽到回答，請再說一次。", txIdle: "面試官唸完題目後會開始聆聽，你說的話會即時出現在這裡。",
      sttLoading: "語音辨識模型下載中 {p}%（第一次約 200 MB，之後瀏覽器會記住）。下載完成前可以先打字作答。", sttFail: "語音辨識無法使用，請直接打字作答。", micLevel: "麥克風音量", typePh: "在這裡輸入你的回答",
      micFail: "無法使用麥克風，請檢查瀏覽器權限；也可以直接打字作答。", followLabel: "第 {n} 題・追問",
      ivEnd: "今天的面試就到這裡，謝謝你。", ended: "面試結束，辛苦了！", toReport: "看回饋報告",
      // 真實報告：AI 回饋載入中／失敗／重試，以及沒有作答時的說明
      aiLoading: "AI 正在依你的回答評分、寫逐題回饋，大約 10 到 30 秒…", aiFail: "AI 回饋暫時無法產生（{r}），可能是 AI 服務太忙。請等幾秒再按「重新產生」。", aiRetry: "重新產生",
      realNoteAi: "心率、表情與音樂是這次練習的實際量測；總分與逐題回饋由 AI 依你的回答產生。", shortNoteAi: "這次練習不到 30 秒，心率與表情的資料不夠畫圖；總分與逐題回饋由 AI 依你的回答產生。", fuOnce: "・追問 1 次", noAnswers: "這次沒有作答紀錄，所以沒有逐題回饋。", noAnsHead: "這次沒有回答任何題目，所以沒有總分。至少回答一題，AI 才會依你的回答評分並給建議。", noChart: "這次練習不到 30 秒，心率與表情的資料不夠畫成圖。",
      reportSubI: "模擬面試", reportSubP: "課堂報告", sep: "・",
      // 真實報告的圖表、圖例、統計卡與心率說明文字
      chartExpr: "表情緊繃程度", chartExprSub: "負面表情比例 %・虛線是暖身時（表情辨識 CNN）",
      chartHrSubReal: "bpm・虛線是等候室的平靜心率", chartEmpty: "這段時間沒有可靠的讀數",
      exprAltReal: "表情緊繃程度折線圖（這次練習的實測資料）", hrAltReal: "心率折線圖（這次練習的實測資料）",
      legendRelax: "音樂・放鬆模式", legendFocus: "音樂・專注模式",
      realNote: "心率、表情與音樂紀錄是這次練習的實際量測，存在這個瀏覽器分頁裡；影像不會上傳，送給 AI 的只有統計數字。",
      realStats: { avgHr: "平均心率", peakHr: "最高心率", tense: "表情緊繃時間", music: "背景音樂" },
      stBase: "bpm・等候室 {b}", stNoBase: "bpm・沒有量到平靜心率", stAt: "bpm・{at}", stTenseSub: "和暖身時的表情比較（CNN）",
      stMusicSub: "放鬆 {r}・專注 {f}", stNoMusic: "這次沒有播放", stNone: "—",
      realCurve: "心率最高 {peak} bpm，出現在 {at}；等候室的平靜心率是 {base} bpm。", realCurveNoBase: "心率最高 {peak} bpm，出現在 {at}。",
      musicCurve: "背景音樂共播放 {m}，色帶標出放鬆與專注模式的時段。",
      // 「表情與心率交叉比對」區塊：說明、判斷標準、四種狀態 [名稱, 建議]
      mixTitle: "表情與心率交叉比對",
      mixIntro: "心率（rPPG）量的是身體內部的緊張，也是音樂閉環的依據；表情（自訓練 CNN）是面試官或聽眾看得到的樣子。每 30 秒比對一次，兩者不一致的時段最值得注意。",
      mixRule: "判斷標準：心率比平靜時高 10% 以上算「內心緊張」（和音樂閉環的門檻相同）；負面表情比例比暖身時高 8 個百分點以上算「看起來緊張」。",
      mixKinds: {
        both: ["內外都緊張", "心率升高，表情也看得出來。回答前先停一拍、慢慢吸氣，先講結論再補細節。"],
        inner: ["內心緊張，表情穩住了", "身體很緊張，但從表情看不出來，這是很好的控制。專心把內容講清楚就好。"],
        outer: ["其實不緊張，但看起來緊繃", "心率平穩，表情卻偏負面（例如皺眉、嘴角下垂）。對方只看得到表情：練習放鬆眉頭，在段落結尾帶點微笑。"],
        calm: ["穩定", "心率和表情都接近平常的狀態。"]
      },
      mixShare: "{p}% 的時間", mixMoments: "值得注意的時段", mixHr: "心率 {v}", mixFace: "負面表情 {v}", pp: " 個百分點",
      mixNone: "這次沒有同時量到足夠的心率與表情（需要開著鏡頭、完成等候室，並持續至少 1 分鐘），所以無法比對。",
      mixNoMoments: "沒有表情和心率明顯不一致的時段。",
      // 頁尾的免責說明
      demo: "影像與聲音只在這台裝置分析；題目、追問與回饋由 AI 產生，僅供練習參考。"
    },
    // ----- English：英文版，屬性與上面的 zh 一一對應（分組說明同上）-----
    en: {
      brand: "AI Practice Coach", home: "Home",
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
      title: "Set up your practice",
      lede: "Pick a mode, add the job and your resume, and you are ready to start.",
      step1: "1　Choose a mode", interview: "Mock interview", interviewDesc: "An AI interviewer asks questions based on your resume and follows up on vague answers.",
      present: "Class presentation", presentDesc: "Give your full presentation without interruption. The AI asks questions afterward.",
      step2: "2　Practice details", track: "Field", job: "Position", otherJob: "Other (questions based on the job description)",
      tracks: [
        ["Finance", ["Investment Banking Summer Intern", "Commercial Bank Management Associate", "Asset Management Research Intern", "Fintech Startup BD Intern", "Financial Advisory (Big Four) Intern"]],
        ["Business / Consulting / Marketing", ["Management Consulting Intern", "Marketing Planning Intern", "Management Associate (MA)", "Product Manager Intern"]],
        ["Software / Data", ["Software Engineering Intern", "Data Analyst Intern", "Machine Learning Engineering Intern", "Front-end Engineering Intern"]],
        ["HR / User Research", ["Human Resources Intern", "User Research Intern", "Market Research Analyst", "Social Enterprise Project Assistant"]],
        ["Public Policy / International Organizations", ["Policy Analyst Intern", "Think Tank Research Assistant", "International Organization Intern", "Public Affairs Intern"]],
        ["International Business", ["International Sales Intern", "Global Marketing Intern", "Supply Chain Management Intern", "Overseas Market Development Intern"]]
      ],
      jd: "Job description (optional)", jdPh: "Paste the responsibilities, requirements, and nice-to-haves from the job posting.",
      jdHint: "If you paste it, the AI focuses its questions and scoring on what this job values most. Otherwise it uses the field and position name.",
      modeLabel: "Practice mode", modeShortI: "Questions from your resume, with follow-ups", modeShortP: "Give your full talk, then answer questions",
      analysis: "Analysis", ready: "Checklist", readyCam: "Camera and mic: you will be asked when it starts", readyPhones: "Please wear headphones, so the music and the interviewer’s voice are not picked up by your mic", readyYes: "Added", readyNo: "Not yet",
      uploadFile: "Upload file", fileTypes: "PDF, Word (.docx), TXT, MD · up to 10 MB · or drag it onto the box; the file’s text goes into the box",
      fileSent: "The file’s text is now in the box above. That text is what the AI reads, and you can edit it.", fileReading: "Reading the file’s text…", errNoText: "No text could be read from this file (it may be a scan or an image). Paste the text instead.", removeFile: "Remove file",
      errType: "Only PDF, Word (.docx), TXT, and Markdown (.md) are supported. Save old .doc files as .docx first; for images, paste the text instead.", errBig: "The file is larger than 10 MB.",
      resume: "Your resume", resumePh: "Paste your education, internships, clubs, and competitions. The interviewer will pick from these.",
      course: "Course and topic", coursePh: "e.g. Intro to Deep Learning / Midterm project", upload: "Upload slides", uploadHint: ".pptx or .pdf; the AI uses the slide text for its questions", slidesReading: "Reading the slide text…", slidesRead: "{name}: text read from {n} pages; the AI will use it for its questions", slidesFail: "No text could be read from these slides (they may be images or a scan). The AI will ask about your talk only.",
      qcount: "Questions after presentation", speakLang: "Practice language",
      step3: "3　Analysis", relaxOpt: "When I seem very nervous, offer music that adjusts to my heart rate while I keep answering (headphones needed)",
      privacy: "Camera video and audio are analyzed only in your browser and never uploaded. Only text and numbers go to the AI: your resume, the job description, your answer transcript, and heart-rate and expression statistics (for questions, scoring, and the music).",
      startI: "Start mock interview", startP: "Start presentation practice", starting: "Preparing questions…", qLabel: "Question {n}",
      sensors: [["Facial expression", "Self-trained CNN"], ["Face direction", "MediaPipe face detection"], ["Heart rate", "rPPG, camera only"], ["Speech", "Live transcript, pace, fillers"]],
      on: "On",
      end: "End and see report",
      steps: ["Intro", "Motivation", "Behavioral", "Technical", "Resume"],
      ivName: "AI interviewer", ivListen: "Listening", ivSpeak: "Speaking",
      local: "Video analyzed on this device only", hrTag: "Face: heart rate", recording: "Answering", camOn: "Turn on camera", camOff: "Turn off camera", camFail: "Couldn’t open the camera. Check your browser permissions.",
      followTag: "Question 3 · Follow-up", question: "You mentioned a tight deadline. What was the final outcome, and how do you know it worked?",
      liveTx: "Live transcript",
      stop: "Stop answering", repeat: "Repeat question",
      alertTitle: "You seem a bit nervous", alertBody: "Your expression and heart rate look more tense than in the waiting room. Want background music that adapts to your heart rate while you keep answering?",
      listen: "Play relaxing music", keepGoing: "No thanks",
      alertBodyHr: "Your heart rate is about {pct}% above your waiting-room level. Want some background music while you keep answering? It adjusts to your heart rate.",
      musicTitle: "Closed-loop music on", musicBody: "Music and binaural beats play in the background while the interview continues. Every 5 s they follow your heart rate: relax when it is high, focus once it settles.",
      musicMode: "Mode", modeRelax: "Relax", modeFocus: "Focus", beat: "binaural beat", musicSrc: "Music",
      musicSrcs: { connecting: "Connecting to live AI music…", ai: "Live AI music (Lyria)", test: "Test tone", stems: "Pre-generated AI music", library: "AI music library", offline: "Synthesized music" },
      musicFail: "The music couldn’t start. Please try again.",
      restTitle: "Waiting room", restBody: "Your interviewer will be right with you. Sit naturally, look at the camera, and keep your head still while we measure your resting heart rate.",
      restLeft: "{n} s left", restMore: "Signal still weak, measuring a bit longer (up to 60 s)", restFace: "No face found. Face the camera.", restSkip: "Skip and start",
      warmTag: "Warm-up", warmAskI: "Hello, I'm your interviewer today. Before we start, what should I call you?", warmReplyI: "Nice to meet you, {name}. Let's begin.",
      warmReplyNoName: "Nice to meet you. Let's begin.", warmAskP: "All right, which group are you?", warmReplyP: "All right, group {n}, please begin.", warmReplyPNo: "All right, please begin.",
      prepTitle: "Preparing your questions", prepSub: "The AI is writing questions from your job and resume. Meanwhile we measure about 30 s of resting heart rate as your calm baseline. The interview starts by itself when both are done.",
      prepQ: "AI questions", prepQWait: "Writing…", prepQDone: "{n} questions ready", prepQSample: "The AI is unavailable right now; using {n} sample questions",
      prepHr: "Resting heart rate (about 30 s)", prepCam: "Turning on the camera…", prepHrDone: "Done · {b} bpm", prepHrNone: "Not measured; heart rate still shows live during the interview",
      prepStt: "Speech recognition model", prepSttWait: "Downloading {p}% (about 200 MB the first time)", prepSttDone: "Ready", prepSttFail: "Unavailable; you can type your answers",
      prepTip: "Sit naturally, keep your face in view and your head still, and breathe slowly.", prepSkip: "Skip the heart-rate check", prepBack: "Back to setup", prepWaitQ: "Heart rate done. The questions are still coming; the interview starts as soon as they are ready.",
      hrRest: "Measuring", hrCalm: "bpm · resting {b}", hrWeak: "Weak signal: move closer, add light", hrNoBase: "bpm · no resting rate",
      musicElapsed: "Playing for", volume: "Volume", stopMusic: "Stop music",
      liveTitle: "Live analysis", tension: "Overall nervousness", high: "High", tensionNote: "Combines expression and heart rate, compared with the waiting room",
      metrics: [["Face direction", "—", "Time facing the camera", 0], ["Expression", "—", "Expression CNN", 0], ["Heart rate", "—", "bpm", 0], ["Pace", "—", "Measured once you speak", 0]],
      expr: { loading: "Loading expression model…", fail: "Couldn’t load the expression model", noFace: "No face found. Face the camera.", warm: "Warming up", levels: ["Relaxed", "A bit tense", "Tense"],
        names: { angry: "Angry", disgust: "Disgust", fear: "Fear", happy: "Happy", neutral: "Neutral", sad: "Sad", surprise: "Surprise", contempt: "Contempt" } },
      presentSub: "Presentation mode",
      phase1: "Presenting", phase2: "AI questions",
      slideNo: "Slide 4 / 12", slideTitle: "System architecture: which models we trained ourselves", slideBody: "We trained two CNNs for facial expression and speech emotion, and integrated Gemini, Whisper, and MediaPipe.",
      prev: "Previous slide", next: "Next slide", elapsed: "Elapsed", suggest: "8 min suggested",
      listenTitle: "The AI is listening and won’t interrupt", listenBody: "Give your full presentation. The AI notes what you say (and your slides, if you uploaded them), then asks questions at the end.",
      done: "I’m done, start Q&A", qaTitle: "The AI has 3 questions about your presentation", redo: "Present again", answerBtn: "Start answering",
      qa: [["Question 1", "What is the main conclusion of your presentation, and what evidence supports it?"], ["Question 2", "How did you choose your data or cases, and what bias could that introduce?"], ["Question 3", "With one more month, how would you improve this study?"], ["Question 4", "Would this result hold in other settings? What are its limits?"]],
      pMetrics: [["Eye contact", "—"], ["Expression", "—"], ["Pace", "—"], ["Heart rate", "—"]],
      pNote: "Eye contact is estimated from whether your face points at the camera; pace comes from the live transcript.",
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
      perQ: "Question by question", good: "What went well", fix: "What to improve", youSaid: "What you said", better: "Suggested version",
      fillNote: "Replace the [Fill in] parts with your own real experience. The system never invents numbers for you.",
      qs: [
        ["Q1 · Self-introduction", "Self-introduction", "7.8", "Please briefly introduce yourself.", "You opened with your school, major, and target role. Clear and well timed.", "I also kind of like investing", "“Like investing” is too general. Replace it with one concrete experience the interviewer will remember.", "In my second year I started [Fill in: a specific investing or research experience], which got me interested in [Fill in: industry or topic].", ["Clear structure", "Be more specific"]],
        ["Q2 · Motivation", "Why investment banking", "7.2", "Why investment banking, and why us?", "You mentioned enjoying intense teamwork and linked it to your club experience.", "because your company is famous", "No sign of research on this firm. The reason could apply to any company.", "I noticed your firm’s recent work on [Fill in: a specific deal or business], which matches the skills I built in [Fill in: experience].", ["No company research"]],
        ["Q3 · Behavioral (1 follow-up)", "Finishing under a tight deadline", "6.6", "Tell me about a time you finished a task under a very tight deadline.", "You set up the situation clearly and explained how you split the work into three parts. Your actions were specific.", "in the end everyone thought it went pretty well", "The result is vague. The interviewer wants concrete outcomes: did you deliver on time, and how was the quality recognized? You still didn’t add numbers after the follow-up.", "We finished [Fill in: how many hours] early, and the report received [Fill in: grade or feedback]. Since then, I always schedule review time before a deadline.", ["STAR: missing result (R)", "Fast pace", "Heart rate peak"]],
        ["Q4 · Finance", "Linking the three statements", "7.5", "If depreciation rises by 10, how do the three statements change?", "You correctly said net income falls and depreciation is added back in the cash flow statement.", "cash should go down too, right", "You missed the tax shield: higher depreciation lowers taxes, so cash actually increases.", "Net income falls by [after-tax amount], but depreciation is non-cash and added back; with the tax shield, cash rises by [depreciation × tax rate].", ["Mostly correct", "Missed tax shield"]],
        ["Q5 · Resume", "Your role in a case competition", "7.9", "What exactly did you contribute in the case competition?", "You clearly said you built the financial model and shared the team’s final ranking.", "I mainly helped with some analysis", "“Helped” makes your role sound small. State what you owned and what it achieved.", "I built [Fill in: model or analysis], which revealed [Fill in: key finding] and became the core of our pitch.", ["Has results", "Use stronger verbs"]]
      ],
      levelNames: ["Low", "Medium", "High"], paceUnit: "wpm", paceNames: ["Slow", "Good", "Fast"], eyeSub: "Time facing the camera", paceSub: "Pace of this answer",
      stEye: "Facing camera", stEyeSub: "Time facing the camera (estimate)", stPace: "Avg. pace", stFill: "Fillers", stFillSub: "Most: {w}", stNoSpeech: "No answers recorded",
      presHint: "Play your slides in another window. What you say is transcribed here live; when you finish, the professor asks questions about it.", presTx: "Presentation transcript",
      presDone: "I’m done, start Q&A", presMaking: "The professor is reading your talk and preparing questions…", qaTitleN: "The professor has {n} questions about your presentation", presNoTalk: "I haven’t heard your presentation yet. Please speak for a while first.",
      presEnd: "That’s all my questions. Thank you for your presentation.", profName: "AI professor",
      ansStart: "Start answering", ansDone: "Done answering", ansThinking: "The interviewer is thinking…", ansSpeaking: "The interviewer is speaking…",
      ansListening: "Listening: press “Done answering” when you finish", ansEmpty: "I didn’t catch an answer. Please try again.", txIdle: "After the interviewer reads the question, it starts listening and your words appear here live.",
      sttLoading: "Downloading the speech model {p}% (about 200 MB the first time; the browser keeps it). You can type your answer until it is ready.", sttFail: "Speech recognition isn’t available. Please type your answer.", micLevel: "Microphone level", typePh: "Type your answer here",
      micFail: "Couldn’t use the microphone. Check browser permissions, or type your answer.", followLabel: "Question {n} · Follow-up",
      ivEnd: "That’s all for today’s interview. Thank you.", ended: "Interview finished. Well done!", toReport: "See feedback report",
      aiLoading: "The AI is scoring your answers and writing feedback, about 10 to 30 seconds…", aiFail: "AI feedback isn’t available right now ({r}); the AI service may be busy. Wait a few seconds, then press “Try again”.", aiRetry: "Try again",
      realNoteAi: "Heart rate, expression, and music are measured from this session; the score and per-question feedback are written by the AI from your answers.", shortNoteAi: "This session was under 30 seconds, so there is not enough heart-rate and expression data for charts; the score and per-question feedback are written by the AI from your answers.", fuOnce: " · 1 follow-up", noAnswers: "No answers were recorded this time, so there is no per-question feedback.", noAnsHead: "You did not answer any question this time, so there is no score. Answer at least one question and the AI will score it and give suggestions.", noChart: "This session was under 30 seconds, so there is not enough heart-rate and expression data to draw charts.",
      reportSubI: "Mock interview", reportSubP: "Class presentation", sep: " · ",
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
      demo: "Video and audio are analyzed on this device only. Questions, follow-ups, and feedback are written by AI, for practice only."
    }
  };

  // ==================== 2. 狀態（state）====================
  // state 是整個網站共用的「狀態」物件：目前語言、模式、表單內容、鏡頭串流等都存在這裡。
  // 每次換頁或切換語言時，render() 會依照 state 重新畫出畫面，所以使用者填的資料不會不見。
  const state = {
    // 介面語言："zh" 或 "en"，一開始從瀏覽器的 localStorage 讀取上次的選擇
    lang: loadLang(),
    // 練習模式："interview"（模擬面試）或 "present"（課堂報告）
    mode: "interview",
    panel: "none",        // 面試頁右側跳出的面板：alert（緊張提示）| music（音樂播放中）| none（沒有）
    phase: "talk",        // 報告模式的階段：talk（報告中）| qa（教授提問）
    // 範例報告中目前選到「第幾題」的逐題回饋（從 0 開始算，2 = 第 3 題）
    sel: 2,
    volume: 60,           // 閉環音樂的音量 0–100（隊友系統預設的總音量是 0.6，也就是 60）
    session: null,        // 這次練習的資料，來自 /api/start：{ id, questions: [{ id, stage, text }], idx 目前第幾題, mock 是否為範例題 }；null 代表還沒有，畫面顯示範例題目
    // 設定頁的表單內容。放在 state 裡，重新畫面（切換模式／語言）時才不會把使用者打的字清掉。
    // 這些就是呼叫後端 /api/start 時要送出的資料。
    form: { track: 0, job: 0, jd: "", resume: "", speakLang: "", qcount: 3, relax: true, course: "" },  // track 領域、job 職缺（都是第幾個）；speakLang 為 "" 代表提問語言跟著介面語言；回饋報告一律跟著介面語言；qcount 報告後提問數；relax 是否提供放鬆音樂；course 課程主題
    files: { jd: null, resume: null },  // 上傳的檔案資訊 { name 檔名, size 大小, text 文字 }，檔案文字已經放進對應的文字框
    slides: null,                       // 從上傳的簡報讀出的 { name 檔名, pages 頁數, text 文字 }（課堂報告模式用）
    // 鏡頭的影像串流（MediaStream 物件）；null 代表鏡頭沒開
    camStream: null,
    // 開鏡頭失敗時設為 true，畫面會顯示錯誤訊息
    camError: false
  };
  // t：目前語言的文字表，例如 t.brand 就是網站名稱。切換語言時會換成另一套。
  let t = I18N[state.lang];
  // timerId：作答計時器（每秒加 1）的編號；seconds：已經過的秒數
  let timerId = null, seconds = 0;
  // musicTick：音樂播放計時器的編號（0 代表沒有播放）；musicSec：音樂已播放的秒數
  let musicTick = 0, musicSec = 0;

  // 讀取上次選的介面語言（存在瀏覽器的 localStorage，關掉網頁再開也記得）。
  // 只有存的是 "en" 才用英文，其他情況（或讀取失敗，例如隱私模式）都用中文。
  function loadLang() {
    try { return localStorage.getItem("coach-lang") === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }
  // 把使用者選的介面語言存進 localStorage；存失敗就忽略（不影響網站使用）。
  function saveLang(v) { try { localStorage.setItem("coach-lang", v); } catch (e) { /* 忽略錯誤 */ } }
  // $：用 id 找到網頁上的元素的簡寫，例如 $("timer") 等於 document.getElementById("timer")
  const $ = (id) => document.getElementById(id);
  // esc：把文字中的 & < > " 換成 HTML 安全的寫法，避免使用者輸入的文字被當成 HTML 執行（防止 XSS 攻擊）
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // route：取得目前頁面名稱，也就是網址 # 後面、? 前面的那段；沒有的話就是首頁 "intro"
  const route = () => (location.hash.replace("#", "").split("?")[0] || "intro");
  // fmt：把秒數轉成「分:秒」格式，例如 75 → "1:15"
  const fmt = (s) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

  // ==================== 3. 共用元件 ====================
  // 鏡頭還沒開時顯示的「假人臉」線條圖（SVG 向量圖）。
  // small 為 true 時畫小一點的版本，而且不畫額頭那個代表心率偵測區域的長方形。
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
  function camBlock(small, noRec) {
    // live：鏡頭是否正在開啟（!! 是把值轉成 true / false）
    const live = !!state.camStream;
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
  const IV_DIR = "interviewers/";
  // 面試官代號，順序和 I18N 的 tracks（應徵領域）一一對應：金融、企管、軟體、人資、公共政策、國際商務
  const IV_IDS = ["finance", "business", "software", "hr", "policy", "intl"];
  // 每位面試官的聲音設定 [音高 pitch, 語速 rate]，在下面的 speak() 文字轉語音時使用
  const IV_VOICE = { finance: [0.88, 1.0], business: [0.92, 1.06], software: [0.9, 1.0], hr: [0.95, 0.94], policy: [0.87, 0.94], intl: [0.93, 1.06], professor: [0.9, 0.96] };
  // 頭像動畫的狀態：list 圖片清單、face 目前顯示的表情、flap 嘴巴動畫的計時器、
  // nextBlink 下次眨眼時間、nextLook 下次看別處的時間、lookUntil 看別處到何時、smileUntil 微笑到何時（單位都是毫秒）
  const IVS = { list: null, face: "neutral", flap: 0, nextBlink: 0, nextLook: 0, lookUntil: 0, smileUntil: 0 };
  // 面試官是否正在說話
  let ivTalking = false;
  // 網頁一載入就去讀 index.json（有哪些圖片）；讀不到就當作空的。讀到後如果正在面試／報告頁，就重畫一次讓圖片出現。
  fetch(IV_DIR + "index.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
    .then((j) => { IVS.list = j || {}; if (route() === "interview" || route() === "present") render(); });
  // 目前該用哪一位面試官：報告頁用教授，面試頁依選的領域決定（找不到就用金融）
  const ivId = () => (route() === "present" ? "professor" : IV_IDS[state.form.track] || "finance");
  // 檢查目前的面試官有沒有某種表情的圖片，例如 ivHas("smile")
  const ivHas = (e) => !!(IVS.list && IVS.list[ivId()] && IVS.list[ivId()].includes(e + ".png"));
  // 產生 AI 面試官頭像區塊的 HTML：把所有表情圖疊在一起（neutral 加上 base 樣式當底圖），
  // 再加上名稱標籤與「說話中／聆聽中」狀態。如果沒有 neutral.png，就只顯示「AI」字樣的預留框。
  function interviewerBlock() {
    const id = ivId(), files = (IVS.list && IVS.list[id]) || [];
    const imgs = files.includes("neutral.png")
      ? files.map((f) => `<img class="iv-media iv-face${f === "neutral.png" ? " base" : ""}" data-e="${f.replace(".png", "")}" src="${IV_DIR}${id}/${f}" alt="">`).join("") : "";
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
  function ivShow(e) {
    IVS.face = e;
    document.querySelectorAll("#iv .iv-face").forEach((img) => img.classList.toggle("on", img.dataset.e === e && e !== "neutral"));
  }
  // 「平常」該顯示的表情：還在微笑時間內（而且有微笑圖）就是 smile，否則是 neutral
  const ivBase = () => (performance.now() < IVS.smileUntil && ivHas("smile") ? "smile" : "neutral");
  // 設定面試官是否正在說話（on = true / false）。
  // 開始說話：更新狀態文字，並開始「嘴巴一開一合」的動畫；停止說話：回到平常表情。
  function setTalking(on) {
    ivTalking = on;
    // 先停掉上一輪的嘴巴動畫計時器
    clearTimeout(IVS.flap);
    const box = $("iv");
    if (box) { box.classList.toggle("talking", on); $("ivState").textContent = on ? t.ivSpeak : t.ivListen; }
    if (!on) { ivShow(ivBase()); return; }
    // 說話時不要低頭看東西
    IVS.lookUntil = 0;
    const flap = () => {   // 嘴巴開／合，用類似說話、稍微不規則的節奏（每 110–230 毫秒切換一次，偶爾停一下）
      if (!ivTalking) return;
      if (ivHas("talk")) ivShow(IVS.face === "talk" || Math.random() < 0.15 ? ivBase() : "talk");
      IVS.flap = setTimeout(flap, 110 + Math.random() * 120);
    };
    flap();
  }
  setInterval(() => {   // 沒在說話時，每 0.25 秒檢查一次：要不要眨眼、要不要看別處
    if (!$("iv") || ivTalking) return;
    const now = performance.now();
    // 正在看別處：時間到了就回到平常表情
    if (IVS.lookUntil) { if (now >= IVS.lookUntil) { IVS.lookUntil = 0; ivShow(ivBase()); } return; }
    // 眨眼：下次眨眼排在 3.5–7 秒後；眨眼圖只顯示 0.18 秒
    if (now >= IVS.nextBlink) {
      IVS.nextBlink = now + 3500 + Math.random() * 3500;
      if (ivHas("blink")) { ivShow("blink"); setTimeout(() => { if (!ivTalking && IVS.face === "blink") ivShow(ivBase()); }, 180); }
      return;
    }
    // 看別處：每 9–18 秒一次；使用者作答中就低頭看履歷（read），否則看筆電（glance），持續 1.4–2.6 秒
    if (now >= IVS.nextLook) {
      IVS.nextLook = now + 9000 + Math.random() * 9000;
      const e = ANS.mode === "listening" ? "read" : "glance";
      if (ivHas(e)) { ivShow(e); IVS.lookUntil = now + 1400 + Math.random() * 1200; }
      return;
    }
    // 其他情況（例如微笑時間結束）：回到平常表情
    if (IVS.face !== "blink" && IVS.face !== ivBase()) ivShow(ivBase());
  }, 250);
  // 面試官圖片載入失敗時，幫那張圖加上 "missing" 樣式（CSS 會依這個樣式處理壞掉的圖）。
  // 圖片的 error 事件不會「冒泡」（往上層傳），所以要在「捕獲階段」監聽（最後一個參數 true）。
  document.addEventListener("error", (e) => {
    if (e.target.classList && e.target.classList.contains("iv-media")) e.target.classList.add("missing");
  }, true);

  // ==================== 5. 後端題目與準備頁 ====================
  // 畫面上的題目，在有後端時（worker/ 裡的 Cloudflare Worker）來自 /api/start。
  // 沒有後端時（例如在自己電腦上預覽，或 Cloudflare 還沒設定好）就改用範例題目，
  // 這樣網頁無論如何都能用。
  //
  // 取得「現在要問的題目」，回傳 { tag 題號標籤, text 題目文字, stage 第幾題 }。
  // 依序判斷：暖身階段 → 問名字；還沒有題目 → 顯示範例追問；正在追問 → 追問文字；否則 → 目前這一題。
  function currentQuestion() {
    const ses = state.session;
    if (ses && ses.warm === "ask") return { tag: t.warmTag, text: t.warmAskI, stage: 0 };   // 暖身：「請問怎麼稱呼你？」
    // 目前題目（idx 超過題數時，停在最後一題，避免拿到 undefined）
    const q = ses && ses.questions[Math.min(ses.idx, ses.questions.length - 1)];
    if (!q) return { tag: t.followTag, text: t.question, stage: 3 };
    // 題號：後端有給 stage 就用，沒有就用 idx + 1
    const stage = q.stage || ses.idx + 1;
    if (ses.follow) return { tag: t.followLabel.replace("{n}", stage), text: ses.follow, stage };
    return { tag: t.qLabel.replace("{n}", stage), text: q.text, stage };
  }
  // 練習時使用的語言（題目、語音辨識都用它）：設定頁有選就用選的，沒選就跟著介面語言
  const practiceLang = () => state.form.speakLang || state.lang;
  // 建立一次練習（session）的資料。每個欄位的意思：
  // idx = 目前第幾題主問題（從 0 開始）、follow = 正在回答的追問文字（null = 沒有追問）、used = 已用掉的追問次數、
  // answers = [{ question_id, question, transcript }] 每題的作答紀錄，報告時送給 AI；
  // done = 是否已結束、report = AI 產生的報告、warm = 暖身狀態（"ask" = 還沒問名字）、name = 使用者的稱呼。
  function newSession(data) {
    return { id: data.session_id || "", questions: data.questions, idx: 0, mock: !!data.mock,
      follow: null, used: 0, answers: [], done: false, report: null, warm: "ask", name: "" };
  }
  // 如果還沒有 session（沒有後端，或直接打開 #interview 網址），就用範例報告裡的題目建立一個，
  // 這樣作答流程照樣能跑。範例題目取自 I18N 的 qs，q[3] 是題目文字。
  function ensureSession() {
    if (state.session) return;
    state.session = newSession({ mock: true, questions: I18N[practiceLang()].qs.map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[3] })) });
  }

  // 按下「開始模擬面試」會先打開準備頁（#prep）：AI 出題的同時，鏡頭量約 30 秒的平靜心率，
  // 語音辨識模型也在下載。題目和心率都完成後才開始面試，面試開始時不會再量一次平靜心率。
  // PREP 記錄準備頁的進度：q 出題狀態（"idle" 還沒開始 / "loading" 出題中 / "done" 完成）、n 題數、
  // sample 是否改用範例題、restDone 平靜心率是否量完、handoff 是否已經交棒給面試頁。
  const PREP = { q: "idle", n: 0, sample: false, restDone: false, handoff: false };
  // 開始一次新的練習：清掉舊的題目，切到準備頁（如果已經在準備頁，就直接重跑換頁處理）。
  function startInterview() {
    state.session = null;
    PREP.q = "idle";
    if (route() === "prep") onRouteChange(); else location.hash = "#prep";
  }
  // 向後端 /api/start 要題目（async 非同步函式：等待網路回應時不會卡住畫面）。
  // 送出的是設定頁的表單內容；最多等 60 秒。拿不到題目就改用範例題目。
  async function fetchQuestions() {
    // 已經在出題或出好了，就不要重複呼叫
    if (PREP.q !== "idle") return;
    PREP.q = "loading";
    state.session = null;
    let data = null;
    try {
      // 用 POST 送出表單資料；AbortSignal.timeout(60000) 表示 60 秒後自動放棄
      const res = await fetch("api/start", { method: "POST", body: buildStartForm(), signal: AbortSignal.timeout(60000) });
      if (res.ok) data = await res.json();
    } catch (e) { /* 這個網站主機上沒有後端：下面會改用範例題目 */ }
    // 有拿到題目才建立 session；否則 ensureSession() 會用範例題目補上
    if (data && Array.isArray(data.questions) && data.questions.length) state.session = newSession(data);
    ensureSession();
    // 是否為範例題：沒有資料、後端說是 mock，或 AI 出錯時
    PREP.sample = !data || !!data.mock || !!data.ai_error;
    PREP.n = state.session.questions.length;
    PREP.q = "done";
    // 更新準備頁畫面，並檢查是否可以開始面試了
    paintPrep();
    prepMaybeGo();
  }
  // 在準備頁先要求麥克風權限，這樣瀏覽器跳出的「允許使用麥克風？」視窗就不會打斷第一題的作答。
  // 拿到的音訊串流馬上關掉；之後作答時會自己再開一個。
  function askMic() {
    // 瀏覽器不支援取得麥克風就直接略過
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then((s) => s.getTracks().forEach((tr) => tr.stop()))
      .catch(() => { /* 使用者拒絕：面試時會改用打字作答 */ });
  }
  // 檢查準備頁是否可以前往面試頁：要在準備頁、題目出好、平靜心率量完，而且還沒交棒過。
  function prepMaybeGo() {
    if (route() !== "prep" || PREP.q !== "done" || !PREP.restDone || PREP.handoff) return;
    PREP.handoff = true;   // 面試頁會直接接手這裡已開啟的鏡頭和量好的平靜心率
    location.hash = "#interview";
  }
  // 更新準備頁上三個步驟（AI 出題、平靜心率、語音辨識模型）的文字和狀態，以及中間的圓環。
  // 不重畫整頁，只改需要變的文字，畫面才不會閃。
  function paintPrep() {
    const q = $("prepQ"), hr = $("prepHr"), st = $("prepStt");
    // 不在準備頁（找不到元素）就不用做
    if (!q) return;
    // 小工具：設定某一步的文字；done = 完成（打勾）、off = 無法使用
    const set = (el, text, done, off) => {
      el.textContent = text;
      const step = el.closest(".prep-step");
      step.classList.toggle("done", !!done);
      step.classList.toggle("off", !!off);   // 無法使用：停止轉圈動畫
    };
    // 步驟 1：AI 出題（出題中／已出好 n 題／改用 n 題範例題）
    set(q, PREP.q !== "done" ? t.prepQWait : (PREP.sample ? t.prepQSample : t.prepQDone).replace("{n}", PREP.n), PREP.q === "done");
    // 步驟 2：平靜心率（完成顯示 bpm／沒量到／量測中／開啟鏡頭中）
    set(hr, PREP.restDone ? (HR.baseline ? t.prepHrDone.replace("{b}", Math.round(HR.baseline)) : t.prepHrNone)
      : HR.status === "rest" ? t.hrRest : t.prepCam, PREP.restDone);
    // 步驟 3：語音辨識模型（已就緒／無法使用／下載中 p%）
    set(st, STT.status === "ready" ? t.prepSttDone : STT.status === "fail" ? t.prepSttFail : t.prepSttWait.replace("{p}", STT.pct), STT.status === "ready", STT.status === "fail");
    // 提示文字：心率量好但題目還沒好時，告訴使用者題目好了會自動開始
    const note = $("prepNote");
    if (note) note.textContent = PREP.restDone && PREP.q !== "done" ? t.prepWaitQ : t.prepTip;
    const ring = $("restRing"), sec = $("restSec"), left = $("restLeft");
    if (ring && HR.status !== "rest") {   // 量測進行中時由 paintRest() 控制圓環，這裡只處理量測前／後
      ring.style.strokeDashoffset = PREP.restDone ? 0 : 100;
      const bpm = PREP.restDone && HR.baseline ? Math.round(HR.baseline) : null;
      sec.innerHTML = bpm ? `${bpm}<small>bpm</small>` : PREP.restDone ? "✓" : "…";
      left.textContent = PREP.restDone ? (bpm ? t.prepHrDone.replace("{b}", bpm) : t.prepHrNone) : t.prepCam;
    }
  }
  // 在準備頁時，每 0.5 秒更新一次進度和心率圓環
  setInterval(() => { if (route() === "prep") { paintPrep(); paintRest(); } }, 500);

  // 準備頁的畫面（HTML）。
  // 版面：鏡頭預覽放在最上面、標題正下方，倒數圓環在旁邊。因為網路攝影機通常在螢幕上方，
  // 眼睛往上看這裡時臉會比較正（低頭會讓額頭的心率訊號和表情辨識變差）。提示文字和進度清單放在下面。
  // 量測進行中（resting）才顯示「跳過心率量測」按鈕。
  function viewPrep() {
    const resting = HR.status === "rest";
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
  // 首頁：深色的主視覺區（hero，午夜藍加紫色光暈），上面漂浮著三張預覽卡片，
  // 內容取自範例報告。不論網站是淺色或深色模式，主視覺區都維持深色。
  // sparkIcon：四角星形的小圖示（SVG），用在標題和卡片標頭
  const sparkIcon = `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="M12 2c.5 4.6 2.9 7.3 8 8-5.1.7-7.5 3.4-8 8-.5-4.6-2.9-7.3-8-8 5.1-.7 7.5-3.4 8-8z"/></svg>`;

  // 首頁右邊那張卡片上的「緊張程度」小折線圖（sparkline），資料和範例報告相同（SERIES.tension）。
  // 做法：把每個數值換算成 100×40 方格裡的座標，用 SVG 路徑連起來；
  // hc-area 是線下方填色的區域，hc-line 是線本身。
  function heroCurve() {
    // d：資料陣列（0–100）；w、h：圖的寬和高
    const d = SERIES.tension, w = 100, h = 40;
    // 組出 SVG 路徑：第一點用 M（移動到），之後用 L（畫線到）；數值越大 y 越小（越靠上）
    const line = d.map((v, i) => (i ? "L" : "M") + ((i / (d.length - 1)) * w).toFixed(1) + " " + (h - (v / 100) * h).toFixed(1)).join("");
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="hc-area" d="${line}L${w} ${h}L0 ${h}Z"/><path class="hc-line" d="${line}"/></svg>`;
  }

  // 首頁五張功能卡片各自的圖示名稱（順序對應 t.introFeat）
  const FEAT_ICONS = ["people", "screen", "chart", "music", "globe"];
  // 產生第 i 張功能卡片的 HTML。side 是滑入的方向（from-left / from-right / from-bottom），
  // extra 是額外的樣式（例如 later 讓它晚一點出現、feat-wide 讓它比較寬）。
  const featCard = (i, side, extra = "") => {
    const f = t.introFeat[i];
    return `<div class="card reveal ${side} ${extra}"><span class="feat-ic">${icon(FEAT_ICONS[i], 22)}</span><b>${esc(f[0])}</b><p class="note">${esc(f[1])}</p></div>`;
  };

  // 功能卡片捲動到畫面裡時，滑進來一次（加上 "in" 樣式，動畫由 CSS 負責）。
  // 用瀏覽器內建的 IntersectionObserver（交集觀察器）來監看元素是否進入畫面，不用自己一直計算捲動位置。
  let revealObs = null;
  function watchReveal() {
    // 先停掉上一次的觀察器（每次重畫首頁都會重新呼叫）
    if (revealObs) revealObs.disconnect();
    // 找出還沒出現過的卡片
    const els = document.querySelectorAll(".reveal:not(.in)");
    // 很舊的瀏覽器沒有 IntersectionObserver：直接全部顯示
    if (!("IntersectionObserver" in window)) { els.forEach((el) => el.classList.add("in")); return; }
    // 卡片有 15% 進入畫面（且離底部 8% 以上）時就顯示，然後不再觀察它
    revealObs = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); revealObs.unobserve(en.target); } });
    }, { threshold: 0.15, rootMargin: "0px 0px -8% 0px" });
    els.forEach((el) => revealObs.observe(el));
  }

  // 首頁主視覺「跟著捲動移動」的效果。支援 CSS 捲動時間軸（scroll timeline）的瀏覽器，全部由 CSS（style.css）處理；
  // 這段 JavaScript 只是備用方案，只在不支援的瀏覽器執行。它直接設定每個元素自己的 translate（位移）/
  // rotate（旋轉）/ scale（縮放），而不是在父元素上設一個變數（那樣每一格動畫都會讓所有子元素重新計算樣式，比較慢）。
  // reduceMotion：使用者是否在系統設定裡要求「減少動態效果」
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  // nativeScrollMotion：瀏覽器是否支援用 CSS 做捲動動畫
  const nativeScrollMotion = !!(window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()"));
  // heroTick：是否已經排好下一格要更新（避免同一格畫面重複計算）
  let heroTick = false;
  // 依目前捲動的距離，移動首頁的標題文字和三張卡片
  function updateHero() {
    heroTick = false;
    if (nativeScrollMotion || reduceMotion.matches) return;
    const hx = document.querySelector(".hx");
    if (!hx) return;
    // p：捲動進度 0～1（捲到畫面高度的 60% 時為 1）
    const p = Math.min(1, Math.max(0, window.scrollY / (window.innerHeight * 0.6)));
    // 小工具：設定某個元素的位移、旋轉、縮放
    const set = (sel, tr, rot, sc) => {
      const el = hx.querySelector(sel);
      if (!el) return;
      el.style.translate = tr;
      if (rot !== undefined) el.style.rotate = rot;
      if (sc !== undefined) el.style.scale = sc;
    };
    // 標題文字往上移並逐漸變透明；分數卡往上並稍微放大；左右兩張卡片往兩側散開並轉一點角度
    const inner = hx.querySelector(".hx-inner");
    if (inner) { inner.style.translate = `0 ${-70 * p}px`; inner.style.opacity = String(1 - p); }
    set(".hc-score", `0 ${-70 * p}px`, undefined, String(1 + 0.06 * p));
    set(".hc-bars", `${-60 * p}px ${6 - 40 * p}px`, `${-2 - 3 * p}deg`);
    set(".hc-curve", `${60 * p}px ${6 - 40 * p}px`, `${2 + 3 * p}deg`);
  }
  // 監聽捲動：在首頁時，用 requestAnimationFrame 排在下一格畫面再更新（每一格最多算一次）。
  // passive: true 告訴瀏覽器這裡不會阻止捲動，捲動會比較順。
  window.addEventListener("scroll", () => {
    if (!nativeScrollMotion && !heroTick && route() === "intro") { heroTick = true; requestAnimationFrame(updateHero); }
  }, { passive: true });

  // 首頁（#intro）的畫面：主視覺（標語、標題、介紹文字、兩個按鈕）、
  // 三張預覽卡片（表現分析長條、綜合分數儀表、緊張程度曲線），以及下方五張功能卡片和免責說明。
  function viewIntro() {
    const score = 7.4;   // 首頁預覽卡片上的分數：和範例報告用同一組數字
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
  const ACCEPT = [".pdf", ".docx", ".txt", ".md"];
  // pdf.js 函式庫在 CDN 上的網址（固定版本 4.10.38）
  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
  // 載入後的 pdf.js 模組；null 代表還沒載入
  let pdfjs = null;
  // 讀出 PDF 每一頁的文字，回傳文字陣列（一頁一個字串），最多讀 60 頁。
  async function pdfPages(file) {
    // 第一次使用才載入 pdf.js，並指定它在背景執行緒（worker）解析 PDF 用的程式
    if (!pdfjs) {
      pdfjs = await import(PDFJS + "build/pdf.min.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "build/pdf.worker.min.mjs";
    }
    // 打開 PDF：cMap 是中日韓字型的對照表，讓中文能正確讀出；isEvalSupported: false 關掉 eval 比較安全
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: PDFJS + "cmaps/", cMapPacked: true, isEvalSupported: false }).promise;
    const pages = [];
    // 一頁一頁取出文字片段並接起來；hasEOL 表示這段文字後面要換行
    for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      pages.push(c.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join(""));
    }
    // 釋放 PDF 佔用的記憶體
    doc.destroy();
    return pages;
  }
  // .docx / .pptx 檔案其實是 zip 壓縮檔。這個函式自己讀 zip 的格式（不用額外函式庫），
  // 回傳 [{ name 檔名, xml 內容 }]，只包含檔名通過 want(檔名) 檢查的那些檔案。
  // buf：整個檔案的二進位資料（ArrayBuffer）。
  async function zipEntries(buf, want) {
    // u8：一個位元組一個位元組地看；dv（DataView）：可以讀 2 或 4 個位元組組成的數字
    const u8 = new Uint8Array(buf), dv = new DataView(buf), out = [];
    let eocd = -1;   // zip 結尾的「中央目錄結束記錄」（End Of Central Directory）的位置
    // 從檔案尾巴往前找 EOCD 的識別碼 0x06054b50（最多往前找約 64 KB，因為結尾可能附有註解）
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    // 找不到：不是正常的 zip 檔，回傳空陣列
    if (eocd < 0) return out;
    // p：中央目錄（列出壓縮檔裡所有檔案的清單）開始的位置
    let p = dv.getUint32(eocd + 16, true);
    // 逐一讀中央目錄裡的每筆檔案記錄（k 是記錄數量）
    for (let k = dv.getUint16(eocd + 10, true); k > 0 && p + 46 <= u8.length; k--) {
      // 每筆記錄開頭應該是 0x02014b50，不是就停止
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      // method：壓縮方式（0 = 沒壓縮、8 = deflate 壓縮）；size：壓縮後的大小
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      // 檔名、額外欄位、註解各自的長度
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      // local：這個檔案的「本地檔頭」在 zip 裡的位置
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      if (want(name) && (method === 0 || method === 8)) {
        // 實際資料在本地檔頭（30 位元組 + 檔名 + 額外欄位）之後
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = u8.subarray(start, start + size);
        // 沒壓縮就直接轉成文字；有壓縮就用瀏覽器內建的 DecompressionStream 解壓縮（deflate-raw 格式）
        const xml = method === 0 ? new TextDecoder().decode(data)
          : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
        out.push({ name, xml });
      }
      // 跳到下一筆記錄
      p += 46 + nlen + elen + clen;
    }
    return out;
  }
  // 把 Word / PowerPoint 的 XML 轉成純文字：
  // 段落結束（</w:p>、</a:p>）和換行標籤換成換行、tab 換成空格，拿掉所有其他標籤，
  // 最後把 &lt; &gt; 等 XML 跳脫字元還原成原本的符號。
  const xmlText = (xml) => xml
    .replace(/<\/(w|a):p>/g, "\n").replace(/<(w|a):br\/>/g, "\n").replace(/<w:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  // 整理讀出來的文字。PDF 常把中文字存成長得很像的「康熙部首」字元（例如 ⾏ 而不是 行），
  // 這裡用 NFKC 正規化把它們換回一般的字；另外去掉行尾空白、把連續 3 個以上的換行縮成 2 個、去掉頭尾空白。
  const tidyDoc = (s) => s.replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize("NFKC")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // 把任何支援的檔案轉成文字，回傳 { text 全部文字, pages 有文字的頁數 }；
  // 什麼都讀不到時（掃描檔、只有圖片，或檔案壞掉）text 會是空字串 ""。
  async function fileToText(file) {
    const name = file.name.toLowerCase();
    let pages;
    // 依副檔名選擇讀法
    if (name.endsWith(".pdf")) pages = await pdfPages(file);
    // Word：內文都在壓縮檔裡的 word/document.xml
    else if (name.endsWith(".docx")) pages = (await zipEntries(await file.arrayBuffer(), (n) => n === "word/document.xml")).map((e) => xmlText(e.xml));
    else if (name.endsWith(".pptx")) {
      // PowerPoint：每張投影片是 ppt/slides/slideN.xml，要依編號 N 排序（壓縮檔裡的順序不一定對）
      const num = (n) => Number((/(\d+)\.xml$/.exec(n) || [0, 0])[1]);
      pages = (await zipEntries(await file.arrayBuffer(), (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)))
        .sort((a, b) => num(a.name) - num(b.name)).map((e) => xmlText(e.xml));
    } else pages = [await file.text()];
    // 每一頁先整理過
    const kept = pages.map(tidyDoc);
    // 多頁時在每頁前面加上 [頁碼]，空白頁略過；只有一頁就直接用
    const text = pages.length > 1 ? kept.map((x, i) => (x ? `[${i + 1}] ${x}` : "")).filter(Boolean).join("\n\n") : kept[0] || "";
    return { text: tidyDoc(text), pages: kept.filter(Boolean).length };
  }
  // 檔案大小上限：10 MB
  const MAX_FILE = 10 * 1024 * 1024;
  // 把位元組數轉成好讀的大小，例如 "350 KB"、"2.4 MB"
  const fmtSize = (b) => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + " KB" : (b / 1024 / 1024).toFixed(1) + " MB");

  // 在某個上傳區塊（key = "jd" 或 "resume"）下面顯示狀態訊息；bad 為 true 時加上錯誤樣式
  function setFileStatus(key, msg, bad) {
    const st = $(key + "Status");
    if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); }

  }
  // 重畫某個上傳列（顯示檔名或上傳按鈕），並更新右側的準備清單
  function refreshUpload(key) {
    const row = $(key + "Upl");
    if (row) row.outerHTML = uploadRow(key);
    refreshReady();
  }
  // 處理履歷／職缺說明的檔案上傳 → 把檔案的文字加進文字框（檔案本身不會送出）。
  // 步驟：檢查副檔名與大小 → 讀出文字 → 接在文字框原有內容後面（不超過字數上限）→ 更新畫面。
  async function handleUpload(key, file) {
    if (!file) return;
    // 檢查副檔名和大小，不符合就顯示錯誤並結束
    if (!ACCEPT.some((ext) => file.name.toLowerCase().endsWith(ext))) return setFileStatus(key, t.errType, true);
    if (file.size > MAX_FILE) return setFileStatus(key, t.errBig, true);
    setFileStatus(key, t.fileReading, false);
    let text = "";
    try { text = (await fileToText(file)).text; } catch (e) { console.warn("file text:", e); }
    if (!text) return setFileStatus(key, t.errNoText, true);
    // 接在原本的文字後面，中間空一行；超過字數上限（ATTACH[key].max）的部分截掉（-2 是那兩個換行）
    const cur = state.form[key].trim();
    const add = text.slice(0, Math.max(0, ATTACH[key].max - cur.length - 2));
    state.form[key] = (cur ? cur + "\n\n" : "") + add;
    // 記住這次上傳的檔案和加進去的文字（移除檔案時要用到）
    state.files[key] = { name: file.name, size: file.size, text: add };
    // 直接更新畫面上的文字框和字數，不用重畫整頁
    const box = $(key + "Text"), count = $(key + "Count");
    if (box) box.value = state.form[key];
    if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    refreshUpload(key);
  }
  // 移除已上傳的檔案時，也把它的文字從文字框拿掉（前提是使用者沒有改過那一段文字，否則就保留不動）。
  function removeUpload(key) {
    const f = state.files[key];
    // 文字框裡還找得到完整的那段檔案文字，才把它刪掉
    if (f && f.text && state.form[key].includes(f.text)) {
      state.form[key] = state.form[key].replace(f.text, "").trim();
      const box = $(key + "Text"), count = $(key + "Count");
      if (box) box.value = state.form[key];
      if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    }
    state.files[key] = null;
    refreshUpload(key);
  }
  // 處理課堂報告的簡報上傳 → 讀出投影片文字存在 state.slides，之後教授出題時會參考投影片內容。
  // 只接受 .pptx 和 .pdf，最大 30 MB；文字最多保留 6000 字。
  async function handleSlides(file) {
    const st = $("slideName");
    // 小工具：在簡報上傳區顯示訊息（bad = 錯誤樣式）
    const show = (msg, bad) => { if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); } };
    if (!file) return;
    // /\.(pptx|pdf)$/i 是正規表示式：檔名結尾是 .pptx 或 .pdf（i = 不分大小寫）
    if (!/\.(pptx|pdf)$/i.test(file.name)) return show(t.uploadHint, true);
    if (file.size > 30 * 1024 * 1024) return show(t.errBig, true);
    // 先清掉舊的簡報，顯示「讀取中」
    state.slides = null;
    show(t.slidesReading, false);
    let r = { text: "", pages: 0 };
    try { r = await fileToText(file); } catch (e) { console.warn("slide text:", e); }
    if (!r.text) return show(t.slidesFail, true);
    state.slides = { name: file.name, pages: r.pages, text: r.text.slice(0, 6000) };
    show(slidesNote(), false);
  }
  // 簡報上傳區的說明文字：已讀到簡報就顯示「檔名：已讀出 n 頁」，否則顯示支援的格式
  const slidesNote = () => (state.slides ? t.slidesRead.replace("{name}", state.slides.name).replace("{n}", state.slides.pages) : t.uploadHint);

  // 兩個小圖示：上傳（往上的箭頭）和檔案
  const uploadIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v4h16v-4"/></svg>';
  const fileIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  // 產生文字框下方「上傳列」的 HTML：
  // 已上傳檔案 → 顯示檔名、大小、移除按鈕（×）和「已把文字放進文字框」的說明；
  // 還沒上傳 → 顯示「上傳檔案」按鈕和支援格式說明。另外放一個隱藏的 <input type="file"> 用來選檔案。
  function uploadRow(key) {
    const f = state.files[key];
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
  function buildStartForm() {
    const f = state.form, fd = new FormData();
    // 一律用英文版的職缺清單，讓後端收到的名稱不會因介面語言而不同
    const jobs = I18N.en.tracks[f.track][1];
    fd.append("mode", state.mode);                      // 模式："interview"（面試）| "present"（報告）
    fd.append("track", I18N.en.tracks[f.track][0]);     // 領域的英文名稱，不論介面語言都一樣
    // 職缺英文名稱；選「其他」時（編號超出清單）送 "other"
    fd.append("job", f.job < jobs.length ? jobs[f.job] : "other");
    const lang = f.speakLang || state.lang;
    const shown = I18N[lang].tracks[f.track][1];
    fd.append("job_label", f.job < shown.length ? shown[f.job] : "");   // 用練習語言寫的職缺名稱（讓 AI 提問時使用）
    fd.append("lang", lang);                            // "zh" | "en"：題目、追問所用的語言
    fd.append("jd_text", f.jd);           // 上傳的檔案已經轉成文字放在這些文字框裡，所以只送文字
    fd.append("resume_text", f.resume);
    return fd;
  }
  window.buildStartForm = buildStartForm;  // 掛到 window 上，方便隊友在瀏覽器的開發者主控台（console）檢查送出的內容

  // 產生「應徵職缺」下拉選單的選項：目前領域的職缺，最後加上「其他」
  function jobOptions() {
    const f = state.form;
    return t.tracks[f.track][1].concat(t.otherJob)
      .map((j, i) => `<option value="${i}"${i === f.job ? " selected" : ""}>${esc(j)}</option>`).join("");
  }

  // ==================== 8. 設定頁（#setup）====================
  // 四個分析項目的圖示名稱（順序對應 t.sensors：表情、臉部朝向、心率、語音）
  const SENSOR_ICONS = ["smile", "eye", "heart", "mic"];
  // 幾個 SVG 小圖示：打勾、箭頭、鎖頭（隱私說明用）
  const checkIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const arrowIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const lockIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

  // ----- 履歷和職缺說明：兩個並排的文字框，各自有自己的上傳按鈕 -----
  // 每個文字框的設定：label 標題、ph 提示文字（用函式，切換語言時才會拿到新語言）、max 字數上限
  const ATTACH = {
    resume: { label: () => t.resume, ph: () => t.resumePh, max: 8000 },
    jd: { label: () => t.jd, ph: () => t.jdPh, max: 6000 },
  };
  // 產生一個文字框區塊的 HTML：標題、文字框（data-drop 表示可以把檔案拖曳進來）、上傳列、字數統計
  const docBox = (key) => {
    const c = ATTACH[key];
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
  function readyList() {
    // 產生清單中的一列：state_ 是狀態樣式（ok / todo / opt / info），label 名稱，note 右邊的小字
    const row = (state_, label, note) =>
      `<li class="ready-item ${state_}"><span class="ready-ic" aria-hidden="true">${state_ === "ok" ? checkIcon : ""}</span><span>${esc(label)}</span>${note ? `<span class="ready-note">${esc(note)}</span>` : ""}</li>`;
    // 某一欄有沒有內容：有上傳檔案，或文字框裡有字（去掉空白後）
    const has = (k) => !!(state.files[k] || state.form[k].trim());
    return `<span class="ready-h">${esc(t.ready)}</span><ul>
      ${row(has("resume") ? "ok" : "todo", t.resume, has("resume") ? t.readyYes : t.readyNo)}
      ${row(has("jd") ? "ok" : "opt", t.jd, has("jd") ? t.readyYes : t.readyNo)}
      ${row("info", t.readyCam, "")}
      ${row("info", t.readyPhones, "")}
    </ul>`;
  }
  // 只重畫準備清單（使用者打字或上傳時呼叫），不用重畫整個設定頁
  function refreshReady() {
    const el = $("readyList");
    if (el) el.innerHTML = readyList();
  }

  // 設定頁（#setup）的畫面。左邊：模式切換分頁 + 主要表單；右邊：分析項目、隱私說明、準備清單、開始按鈕。
  // 面試模式顯示「領域／職缺下拉選單 + 履歷、職缺說明文字框 + 放鬆音樂選項」；
  // 報告模式顯示「課程主題 + 上傳簡報 + 報告後提問數」。兩種模式都可以選練習語言。
  function viewSetup() {
    // isI：是否為面試模式
    const isI = state.mode === "interview";
    const f = state.form;
    const lang = f.speakLang || state.lang;
    // 小工具：產生一排「分段選擇按鈕」（像單選題），items 是 [值, 顯示文字] 的清單，current 是目前選的值
    const seg = (action, items, current, labelId) =>
      `<div class="seg-pick" role="radiogroup" aria-labelledby="${labelId}">${items.map(([v, n]) =>
        `<button type="button" role="radio" aria-checked="${v === current}" data-action="${action}" data-value="${v}">${n}</button>`).join("")}</div>`;
    // 小工具：產生最上面的模式分頁按鈕（圖示、標題、說明，選中時有打勾）
    const modeTab = (value, icon, title, desc) => {
      const on = state.mode === value;
      return `<button type="button" class="mode-tab${on ? " on" : ""}" role="radio" aria-checked="${on}" data-action="mode" data-value="${value}">
        <span class="mt-ic">${icon}</span>
        <span class="mt-txt"><b>${esc(title)}</b><small>${esc(desc)}</small></span>
        <span class="mt-check" aria-hidden="true">${checkIcon}</span>
      </button>`;
    };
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
  function viewInterview() {
    // 目前要顯示的題目
    const cq = currentQuestion();
    // 右側上方的卡片：量平靜心率中 → 等候室；panel 是 alert → 緊張提示（有心率資料時顯示高出幾 %）；
    // panel 是 music → 閉環音樂播放卡片（模式、音源、音量滑桿、已播放時間、停止按鈕）；都不是 → 空白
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
  function viewPresent() {
    // talk：是否在報告階段
    const talk = state.phase === "talk";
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
  const SERIES = {
    // 資料點的間隔（秒）
    stepSec: 30,
    // 綜合緊張程度 0–100
    tension: [30, 34, 40, 46, 72, 88, 80, 62, 52, 48, 49, 52, 50],
    // 心率 bpm
    hr: [80, 82, 85, 88, 95, 98, 95, 91, 88, 86, 87, 88, 87],
    music: [6, 10]
  };
  const PHASE = [1, 1, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];
  const SAMPLE_EXPR = [12, 22, 13, 12, 14, 15, 31, 29, 27, 13, 12, 14, 12];   // 範例的負面表情比例（%）
  // t.stats 每一項對應的 [圖示, 狀態]；狀態 0 = 達標、1 = 留意
  const STAT_META = [["eye", 0], ["pace", 1], ["filler", 1], ["heart", 1]];

  // ---------- 錄下一次練習（只存在這個瀏覽器分頁裡，不會上傳）----------
  // 面試或報告進行中（等候室之後），每秒記一筆資料：
  //   [心率（bpm）或 null, 負面表情比例（0～1）或 null, 音樂（0 關、1 放鬆、2 專注）, 段落, 臉是否正對鏡頭（1 / 0 / null）]
  // 段落 = 面試時是第幾題（從 0 算）；報告時 0 = 報告中、1 = 問答。
  // 存在 sessionStorage（分頁關掉就會清除）時用的名稱
  const RUN_KEY = "coach-last-run";
  // REC：run 是目前正在錄的這次練習，timer 是每秒記錄的計時器編號
  const REC = { run: null, timer: 0 };
  // 開始錄這次練習：記下模式、開始時間、領域與職缺、平靜心率與表情基準，然後每秒呼叫 recordTick()
  function startRecording() {
    stopRecording();
    REC.run = {
      kind: route(), start: Date.now(), track: state.form.track, job: state.form.job,
      hrBase: HR.baseline, exprBase: expr.baseline, samples: [], speechSec: 0, speech: ""
    };
    REC.timer = setInterval(recordTick, 1000);
  }
  // 每秒執行一次：收集當下的心率、表情、音樂、段落、臉部朝向，加進 samples；每 10 筆存一次
  function recordTick() {
    const r = REC.run;
    if (!r) return;
    if (r.exprBase === null && expr.baseline !== null) r.exprBase = expr.baseline;   // 表情暖身比較晚完成時，補上基準值
    // 負面表情比例：表情模型正在運作、有看到臉、有機率結果時才算，否則 null（沒有資料）
    const neg = expr.status === "live" && expr.face && expr.probs ? negativeShare(expr.probs) : null;
    // 音樂狀態：正在播放時依模式記 1（放鬆）或 2（專注），沒播放記 0
    const music = musicTick && MUS.mode ? (MUS.mode === "relax" ? 1 : 2) : 0;
    // 段落：報告模式看階段，面試模式看第幾題
    const seg = r.kind === "present" ? (state.phase === "talk" ? 0 : 1) : questionNo();
    // 臉部朝向：表情模型運作中才記；沒看到臉記 0，有看到臉時依 facing 記 1（正對）或 0
    const eye = expr.status === "live" || expr.status === "warm" ? (expr.face ? (expr.facing === null ? null : expr.facing ? 1 : 0) : 0) : null;
    // 心率取到小數 1 位、表情比例取到小數 3 位，減少存檔大小
    r.samples.push([HR.hr === null ? null : Math.round(HR.hr * 10) / 10, neg === null ? null : Math.round(neg * 1000) / 1000, music, seg, eye]);
    if (r.samples.length % 10 === 0) saveRun();
  }
  // 把目前的紀錄存進 sessionStorage（轉成 JSON 文字）
  function saveRun() {
    if (!REC.run) return;
    try { sessionStorage.setItem(RUN_KEY, JSON.stringify(REC.run)); } catch (e) { /* 瀏覽器不允許儲存：報告頁會改顯示範例資料 */ }
  }
  // 停止錄製：停掉計時器、最後存一次、清掉目前的紀錄
  function stopRecording() {
    clearInterval(REC.timer);
    REC.timer = 0;
    saveRun();
    REC.run = null;
  }
  // 讀出最近一次存下的練習紀錄；沒有或讀取失敗回傳 null
  function lastRun() {
    try { return JSON.parse(sessionStorage.getItem(RUN_KEY)); } catch (e) { return null; }
  }

  // ---------- 報告模型：範例資料和實際紀錄都整理成同一種格式，報告頁才能用同一套程式畫 ----------
  //   c1 = 第一張圖的數值（範例：綜合緊張程度；實際紀錄：負面表情比例 %）、hr = 心率、
  //   expr = 負面表情 %（交叉比對用）、modes = 每個點的音樂狀態、segs = 每個點是第幾題／哪個階段
  // BIN_SEC：實際紀錄每 10 秒合成一個點；WIN_SEC：交叉比對每 30 秒一個區間
  const BIN_SEC = 10, WIN_SEC = 30;
  // 平均值；空陣列回傳 null
  const avg = (a) => (a.length ? a.reduce((sum, v) => sum + v, 0) / a.length : null);
  // 只留下有值的項目（去掉 null 和 undefined）
  const known = (a) => a.filter((v) => v !== null && v !== undefined);
  // 找出陣列中出現次數最多的值（眾數）
  function mostCommon(a) {
    const c = new Map();
    a.forEach((v) => c.set(v, (c.get(v) || 0) + 1));
    return [...c].sort((p, q) => q[1] - p[1])[0][0];
  }
  // 找出連續相同的值，回傳 [[值, 第一個位置, 最後一個位置], ...]
  // 例如 [0,0,1,1,1,0] → [[0,0,1],[1,2,4],[0,5,5]]（用來畫音樂播放的色帶）
  function runsOf(a) {
    const out = [];
    a.forEach((v, i) => { const last = out[out.length - 1]; if (last && last[0] === v) last[2] = i; else out.push([v, i, i]); });
    return out;
  }

  // 範例報告用的模型（real: false），資料來自上面的 SERIES、PHASE、SAMPLE_EXPR
  function sampleModel() {
    return {
      real: false, kind: "interview", stepSec: SERIES.stepSec, n: SERIES.hr.length,
      c1: SERIES.tension, c1Base: null, hr: SERIES.hr, hrBase: 78, expr: SAMPLE_EXPR, exprBase: 12,
      modes: SERIES.hr.map((_, i) => (i >= SERIES.music[0] && i <= SERIES.music[1] ? 1 : 0)),
      segs: PHASE.map((q) => q - 1)
    };
  }
  // 把實際錄到的練習紀錄 → 每 10 秒一個點（一個點至少要有 3 筆有效讀數，否則是 null）。
  // 資料太少時（不到 30 秒，或心率和表情的有效讀數都不到 20 筆）回傳 null，報告頁就不畫圖。
  function realModel(run) {
    if (!run || !Array.isArray(run.samples) || run.samples.length < 30) return null;
    const S = run.samples;
    if (known(S.map((x) => x[0])).length < 20 && known(S.map((x) => x[1])).length < 20) return null;
    // 每 10 筆（10 秒）切成一組
    const bins = [];
    for (let i = 0; i < S.length; i += BIN_SEC) bins.push(S.slice(i, i + BIN_SEC));
    // 一組裡第 k 個欄位的平均（乘上 scale 後取到小數 1 位）；有效讀數少於 3 筆就當作沒有資料
    const mean = (b, k, scale) => {
      const v = known(b.map((x) => x[k]));
      return v.length >= 3 ? Math.round(avg(v) * scale * 10) / 10 : null;
    };
    // 負面表情比例換成百分比（0～1 → 0～100）
    const exprPct = bins.map((b) => mean(b, 1, 100));
    const exprBase = run.exprBase === null || run.exprBase === undefined ? null : Math.round(run.exprBase * 1000) / 10;
    // 音樂狀態和段落用「這 10 秒裡最常出現的值」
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
  const segName = (M, g) => (M.kind === "present" ? (g === 0 ? t.phase1 : t.phase2) : "Q" + (g + 1));
  // 音樂模式名稱：1 = 放鬆、2 = 專注、0 = 空字串
  const modeName = (m) => (m === 1 ? t.modeRelax : m === 2 ? t.modeFocus : "");
  // 第 i 個點的完整標籤，例如「Q3・放鬆」（有音樂才加上模式）
  const stageLabel = (M, i) => segName(M, M.segs[i]) + (M.modes[i] ? t.sep + modeName(M.modes[i]) : "");
  // 找出陣列中最大值的位置（略過 null）；全部都是 null 時回傳 -1
  function peakIndex(vals) {
    let pk = -1;
    vals.forEach((v, i) => { if (v !== null && (pk < 0 || v > vals[pk])) pk = i; });
    return pk;
  }

  // 定義報告頁的兩張折線圖（標題、說明、數值、虛線基準、y 軸範圍與刻度）。
  // 故意分成兩張圖：不同單位（% 和 bpm）絕不放在同一個 y 軸上，避免誤讀。
  function chartDefs(M) {
    // 預設的 y 軸範圍（範例資料用）：第一張 0–100，心率 70–100
    let c1 = { min: 0, max: 100, ticks: [0, 50, 100] }, hr = { min: 70, max: 100, ticks: [70, 85, 100] };
    if (M.real) {
      // 實際資料：表情圖的上限取「最大值 + 5」無條件進位到 10 的倍數，介於 20～100 之間
      const top = Math.min(100, Math.max(20, Math.ceil((Math.max(0, M.c1Base || 0, ...known(M.c1)) + 5) / 10) * 10));
      c1 = { min: 0, max: top, ticks: [0, top / 2, top] };
      // 心率圖：依實際最低／最高值（含平靜心率）上下各留 3 bpm，對齊到 5 的倍數，至少相差 10
      const hv = known(M.hr.concat([M.hrBase]));
      if (hv.length) {
        const lo = Math.floor((Math.min(...hv) - 3) / 5) * 5;
        const hi = Math.max(lo + 10, Math.ceil((Math.max(...hv) + 3) / 5) * 5);
        hr = { min: lo, max: hi, ticks: [lo, Math.round((lo + hi) / 2), hi] };
      }
    }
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
  function mixWindows(M) {
    if (M.hrBase === null || M.exprBase === null) return null;
    // per：一個 30 秒區間包含幾個資料點（實際資料每點 10 秒 → 3 點）
    const per = Math.max(1, Math.round(WIN_SEC / M.stepSec)), out = [];
    for (let a = 0; a < M.n; a += per) {
      // b：區間最後一點；need：這個區間至少要有幾個有效讀數（最多 2）
      const b = Math.min(M.n, a + per) - 1, need = Math.min(2, b - a + 1);
      const hv = known(M.hr.slice(a, b + 1)), ev = known(M.expr.slice(a, b + 1));
      // 心率或表情的資料不夠就跳過這個區間
      if (hv.length < need || ev.length < need) continue;
      // hrUp：心率比平靜時高出的比例（0.1 = 10%）；faceUp：負面表情比暖身時多幾個百分點
      const hrUp = avg(hv) / M.hrBase - 1, faceUp = avg(ev) - M.exprBase;
      const inner = hrUp >= 0.10, outer = faceUp >= 8;
      // 分類：兩者都是 → both、只有心率 → inner、只有表情 → outer、都不是 → calm
      out.push({ a, b, hrUp, faceUp, seg: M.segs[a], kind: inner && outer ? "both" : inner ? "inner" : outer ? "outer" : "calm" });
    }
    return out.length >= 2 ? out : null;
  }

  // 產生報告頁「表情與心率交叉比對」區塊的 HTML：
  // 四種狀態各佔多少 % 的時間（四個小卡），再列出最多 6 個「內外不一致」（inner 或 outer）的時段。
  function mixSection(M) {
    const W = mixWindows(M), K = t.mixKinds;
    let body;
    // 沒辦法比對：顯示說明文字
    if (!W) body = `<p class="note">${esc(t.mixNone)}</p>`;
    else {
      // 某種狀態佔所有區間的百分比
      const share = (k) => Math.round((100 * W.filter((w) => w.kind === k).length) / W.length);
      // 數字前面加上正負號，例如 +12%、-3 個百分點
      const signed = (v, unit) => (v >= 0 ? "+" : "") + Math.round(v) + unit;
      // 四個狀態小卡；下面的 moments 是值得注意的時段清單（時間範圍、段落、類型、心率與表情變化）
      const tiles = ["both", "inner", "outer", "calm"].map((k) => `
        <div class="mix-tile mix-${k}"><b>${esc(K[k][0])}</b><span class="mix-p">${esc(t.mixShare.replace("{p}", share(k)))}</span><p>${esc(K[k][1])}</p></div>`).join("");
      const moments = W.filter((w) => w.kind === "inner" || w.kind === "outer").slice(0, 6);
      const list = moments.length ? `<ul class="mix-list">${moments.map((w) => `
        <li><span class="muted">${fmt(w.a * M.stepSec)}–${fmt((w.b + 1) * M.stepSec)}${esc(t.sep + segName(M, w.seg))}</span><b>${esc(K[w.kind][0])}</b><span>${esc(t.mixHr.replace("{v}", signed(w.hrUp * 100, "%")) + t.sep + t.mixFace.replace("{v}", signed(w.faceUp, t.pp)))}</span></li>`).join("")}</ul>`
        : `<p class="note">${esc(t.mixNoMoments)}</p>`;
      body = `<div class="mix-grid">${tiles}</div><h3 style="font-size:15px;margin:0">${esc(t.mixMoments)}</h3>${list}`;
    }
    return `
      <section class="card stack" style="gap:16px">
        <div class="stack" style="gap:4px"><h2 style="font-size:18px">${esc(t.mixTitle)}</h2><p class="note">${esc(t.mixIntro)}</p></div>
        ${body}
        <p class="note" style="font-size:12px">${esc(t.mixRule)}</p>
      </section>`;
  }

  // ==================== 11. 報告頁（#report）====================
  // 圖示庫：每個名稱對應一段 SVG 路徑（只有內容，外框 <svg> 由下面的 icon() 加上）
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
  const icon = (k, size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${size < 16 ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

  // 總分的「刻度式圓形儀表」：一段 270° 的圓弧，由 45 條短線組成；
  // 分數範圍內的短線會亮起，顏色由淺到深都是同一個主題色（只用一種色相，不用彩虹色）。
  // score：0–10 分。
  function gaugeSvg(score) {
    // N：刻度總數；on：要亮起的刻度數；c：圓心座標（畫布 220×220 的正中央）
    const N = 45, on = Math.round((score / 10) * N), c = 110;
    let ticks = "";
    for (let k = 0; k < N; k++) {
      // 第 k 條刻度的角度：從 135° 開始，平均分佈到 135° + 270°（換成弧度）
      const a = ((135 + (k * 270) / (N - 1)) * Math.PI) / 180;
      // 半徑 r 處的 x、y 座標（用三角函數 cos / sin 算）
      const p = (r) => `${(c + r * Math.cos(a)).toFixed(1)}`;
      const q = (r) => `${(c + r * Math.sin(a)).toFixed(1)}`;
      // 亮起的刻度：用 CSS color-mix 把主題色從 30% 調到 100% 濃度，做出漸層
      const mix = k < on ? ` style="stroke:color-mix(in oklab, var(--accent) ${Math.round(30 + (70 * k) / Math.max(1, on - 1))}%, var(--accent-ring))"` : "";
      ticks += `<line class="${k < on ? "g-on" : "g-off"}" x1="${p(86)}" y1="${q(86)}" x2="${p(104)}" y2="${q(104)}"${mix}/>`;
    }
    return `<svg viewBox="0 0 220 220" aria-hidden="true">${ticks}</svg>`;
  }

  // 產生一張統計小卡的 HTML。s = [名稱, 數值, 說明]；meta = [圖示名稱, 狀態]，狀態 1 顯示「留意」，0 顯示「達標」
  function statTile(s, meta) {
    const warn = meta[1] === 1;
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
  const chartCard = (c) => `
    <div class="ch-card">
      <div><b>${esc(c.title)}</b><span class="muted" style="display:block">${esc(c.sub)}</span></div>
      <div class="ch-box" data-chart="${c.key}"><div class="ch-plot"></div><div class="ch-tip" hidden></div></div>
    </div>`;

  // 圖表在 render() 之後才依容器的實際像素寬度來畫，這樣圖上的文字不會被縮小。
  let RM = null, RCH = [];     // 目前畫面上的報告模型（RM）和圖表定義（RCH）
  // charts：每張已畫好的圖的資訊（給滑鼠／鍵盤互動用）；cur：目前標示的是第幾個點（-1 = 沒有）
  let charts = [], cur = -1;
  // 找出報告頁上所有 data-chart 的容器，一一畫出對應的圖
  function drawReportCharts() {
    charts = [];
    document.querySelectorAll("[data-chart]").forEach((box) => {
      const c = RCH.find((k) => k.key === box.dataset.chart);
      if (c && RM) charts.push(drawChart(box, c, RM));
    });
  }

  // 用 SVG 畫一張折線圖。box：圖表容器；c：圖表定義（chartDefs 的一項）；M：報告模型。
  // 圖上依序畫：音樂色帶 → 水平格線與刻度 → 虛線基準 → 底部段落名稱 → 折線與填色 → 最高點標示。
  // 回傳這張圖的位置資訊，讓滑鼠或鍵盤可以查看每個點的數值。
  function drawChart(box, c, M) {
    const plot = box.querySelector(".ch-plot"), tip = box.querySelector(".ch-tip");
    // w、h：圖的寬高；L、R、T、B：左、右、上、下留白（放刻度文字用）
    const w = Math.max(260, Math.floor(plot.clientWidth)), h = 210, L = 34, R = 12, T = 28, B = 30;
    // n：點的數量；span：可畫線的寬度；step：相鄰兩點的水平距離
    const vals = c.vals, n = M.n, span = w - L - R, step = n > 1 ? span / (n - 1) : 0;
    // x(i)：第 i 點的 x 座標（只有 1 點時放中間）
    const x = (i) => (n > 1 ? L + i * step : L + span / 2);
    // y(v)：數值 v 的 y 座標（先限制在 min～max 之間；SVG 的 y 往下變大，所以要用 1 減）
    const y = (v) => T + (1 - (Math.min(c.max, Math.max(c.min, v)) - c.min) / (c.max - c.min)) * (h - T - B);
    // pk：最高點的位置
    const pk = peakIndex(vals);
    // 沒有可靠讀數（null）的地方，線會斷開：找出連續有值的片段，各畫一段
    const pieces = runsOf(vals.map((v) => v !== null)).filter((r) => r[0]);
    // 第 a～b 點的座標字串清單，例如 ["34.0,120.5", ...]
    const pts = (a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(`${x(i).toFixed(1)},${y(vals[i]).toFixed(1)}`); return out; };
    // 音樂色帶：放鬆和專注用不同顏色，左右各多出半個間距；夠寬（> 44 像素）時在色帶裡寫上模式名稱
    const band = ([m, a, b]) => {
      const x0 = Math.max(L, x(a) - step / 2), x1 = Math.min(w - R, x(b) + step / 2);
      return `<rect class="${m === 1 ? "ch-relax" : "ch-focus"}" x="${x0.toFixed(1)}" y="${T - 12}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${h - B - T + 12}" rx="6"/>`
        + (x1 - x0 > 44 ? `<text class="ch-tick ch-halo" x="${(x0 + 6).toFixed(1)}" y="${h - B - 8}">${esc(modeName(m))}</text>` : "");
    };
    // 有沒有基準值（暖身／等候室時的數值），有的話畫一條虛線
    const hasBase = c.base !== null && c.base !== undefined;
    // 組出整張 SVG 圖放進繪圖區（只有一點的片段畫成圓點，多點的畫成折線加下方填色；
    // 完全沒有資料時在中間顯示「這段時間沒有可靠的讀數」）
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
    const svg = plot.querySelector("svg");
    // 這張圖的資訊，給 showAt() 使用
    const ch = { svg, tip, x, y, c, w };
    // 把位置限制在 0 ～ n-1 之間
    const clampI = (i) => Math.max(0, Math.min(n - 1, i));
    // 用鍵盤操作時，從最高點開始
    const start = pk < 0 ? 0 : pk;
    // 滑鼠（或觸控筆）移動：把滑鼠的 x 位置換算成最接近的資料點
    svg.addEventListener("pointermove", (e) => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      showAt(clampI(n > 1 ? Math.round((px - L) / step) : 0), ch);
    });
    // 滑鼠離開或失去焦點：藏起十字準線
    svg.addEventListener("pointerleave", hideCross);
    // 用 Tab 鍵選到圖表時：顯示上次的位置（或最高點）
    svg.addEventListener("focus", () => showAt(cur < 0 ? start : clampI(cur), ch));
    svg.addEventListener("blur", hideCross);
    // 鍵盤左右鍵：往前／往後移一個點（無障礙設計：不用滑鼠也能看數值）
    svg.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      showAt(clampI((cur < 0 ? start : cur) + (e.key === "ArrowRight" ? 1 : -1)), ch);
    });
    return ch;
  }

  // 第 i 點的數值文字（取到小數 1 位）；沒有資料顯示「—」
  const cellText = (c, i) => (c.vals[i] === null ? "—" : String(Math.round(c.vals[i] * 10) / 10));

  // 在第 i 個點顯示十字準線：兩張圖的準線一起移動；只有滑鼠所在的那張圖（owner）顯示提示框，
  // 提示框裡同時列出兩張圖在這個時間點的數值。
  function showAt(i, owner) {
    cur = i;
    // 每張圖：移動準線到第 i 點；該點沒有資料就藏起圓點
    charts.forEach((ch) => {
      const g = ch.svg.querySelector(".ch-cross"), cx = ch.x(i), v = ch.c.vals[i];
      g.style.display = "";
      const l = g.querySelector("line");
      l.setAttribute("x1", cx); l.setAttribute("x2", cx);
      const d = g.querySelector("circle");
      d.style.display = v === null ? "none" : "";
      if (v !== null) { d.setAttribute("cx", cx); d.setAttribute("cy", ch.y(v)); }
      ch.tip.hidden = ch !== owner;
    });
    // 小工具：建立一個 HTML 元素（用 textContent 放文字，比較安全）
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    // 小工具：提示框的一列（色塊、數值、圖名）
    const row = (val, name) => { const r = el("div", "ch-tip-r"); r.append(el("i"), el("b", null, val), el("span", null, name)); return r; };
    // 提示框內容：標題是「段落・時間」，下面每張圖一列
    const tip = owner.tip;
    tip.replaceChildren(
      el("div", "ch-tip-h", `${stageLabel(RM, i)} · ${fmt(i * RM.stepSec)}`),
      ...RCH.map((c) => row(c.vals[i] === null ? "—" : cellText(c, i) + c.unit, c.title))
    );
    // 提示框放在準線右邊；超出圖的右邊界就改放左邊
    let left = owner.x(i) + 14;
    if (left + tip.offsetWidth > owner.w) left = owner.x(i) - 14 - tip.offsetWidth;
    tip.style.left = Math.max(0, left) + "px";
  }
  // 藏起所有圖的十字準線和提示框
  function hideCross() {
    charts.forEach((ch) => { ch.svg.querySelector(".ch-cross").style.display = "none"; ch.tip.hidden = true; });
  }

  // 報告頁的副標題：報告模式是「課堂報告」；面試模式是「職缺名稱・模擬面試」
  function runTitle(run) {
    if (run.kind === "present") return t.reportSubP;
    const tr = t.tracks[run.track];
    const job = tr && tr[1][run.job];
    return (job ? job + t.sep : "") + t.reportSubI;
  }

  // 用實際紀錄算出報告頁的統計小卡（四張生理數據 + speechStats 的三張說話數據），
  // 每一張的格式：[[名稱, 數值, 說明], [圖示, 0 達標 / 1 留意]]
  function realStats(M) {
    const S = M.run.samples, base = M.hrBase, X = t.realStats, eb = M.run.exprBase;
    // 平均心率：用每秒的原始資料算
    const hrs = known(S.map((x) => x[0]));
    const avgHr = hrs.length ? Math.round(avg(hrs)) : null;
    // 最高心率：用每 10 秒平均後的點（比較不受單一雜訊影響）
    const pk = peakIndex(M.hr);
    // 表情緊繃時間：負面表情比暖身時高出 8 個百分點以上的秒數比例
    const faces = S.filter((x) => x[1] !== null);
    const tense = eb !== null && eb !== undefined && faces.length ? Math.round((100 * faces.filter((x) => x[1] - eb > 0.08).length) / faces.length) : null;
    // 放鬆、專注模式音樂各播了幾秒（每筆資料 = 1 秒）
    const relax = S.filter((x) => x[2] === 1).length, focus = S.filter((x) => x[2] === 2).length;
    // 心率比平靜時高 10% 以上就算偏高（標成「留意」）
    const high = (v) => v !== null && base !== null && v > base * 1.1;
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
  function speechStats(run) {
    // 臉部朝向：至少要有 5 筆有效紀錄才計算
    const eyes = run.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1);
    const eye = eyes.length >= 5 ? Math.round((100 * eyes.filter((x) => x === 1).length) / eyes.length) : null;
    // 語速：所有作答文字的字數 ÷ 說話秒數 × 60 = 每分鐘幾字（至少說 10 秒、10 個字才算）
    const text = run.speech || "", sec = run.speechSec || 0;
    const pace = sec >= 10 && speechUnits(text) >= 10 ? Math.round((speechUnits(text) / sec) * 60) : null;
    const f = fillerStats(text);
    return [
      [[t.stEye, eye === null ? "—" : eye + "%", t.stEyeSub], ["eye", eye !== null && eye < 60 ? 1 : 0]],
      [[t.stPace, pace === null ? "—" : t.paceNames[paceLevel(pace)], pace === null ? t.stNoSpeech : `${pace} ${t.paceUnit}`], ["pace", pace !== null && paceLevel(pace) !== 1 ? 1 : 0]],
      [[t.stFill, text ? String(f.total) : "—", f.top ? t.stFillSub.replace("{w}", f.top) : text ? "" : t.stNoSpeech], ["filler", f.total >= 8 ? 1 : 0]]
    ];
  }

  // 圖表下方的說明文字：心率最高是多少、出現在什麼時候（和平靜心率比較），以及背景音樂共播放多久
  function realCurveNote(M) {
    const pk = peakIndex(M.hr), parts = [];
    if (pk >= 0) {
      parts.push((M.hrBase !== null ? t.realCurve : t.realCurveNoBase)
        .replace("{peak}", Math.round(M.hr[pk]))
        .replace("{at}", fmt(pk * M.stepSec) + t.sep + segName(M, M.segs[pk]))
        .replace("{base}", Math.round(M.hrBase)));
    }
    const ms = M.run.samples.filter((x) => x[2]).length;
    if (ms) parts.push(t.musicCurve.replace("{m}", fmt(ms)));
    return parts.join(" ");
  }

  // 向後端 /api/report 取得這次練習的 AI 回饋（只在打開報告頁時抓一次，結果存在 ses.report）。
  // 回傳 null（範例報告或沒有作答時）、{ status: "loading" }、{ status: "ok", data } 或 { status: "fail", reason }。
  function aiReport(M) {
    const ses = state.session;
    // 範例報告、沒有練習、或沒有回答任何題目：不需要 AI 回饋
    if (location.hash.includes("sample") || !ses || !ses.answers.length) return null;
    if (!ses.report) {
      // 先標成載入中，避免重畫畫面時重複送出請求
      ses.report = { status: "loading" };
      const run = M && M.real ? M.run : null;
      // 整理要給 AI 參考的統計數字（只有數字，沒有影像）：平均／平靜／最高心率、表情緊繃比例、音樂播放秒數
      const metrics = {};
      if (run) {
        const hrs = known(run.samples.map((x) => x[0]));
        if (hrs.length) metrics.avg_hr = avg(hrs);
        if (run.hrBase !== null && run.hrBase !== undefined) metrics.rest_hr = run.hrBase;
        const pk = peakIndex(M.hr);
        if (pk >= 0) metrics.peak_hr = M.hr[pk];
        const faces = run.samples.filter((x) => x[1] !== null);
        if (faces.length && run.exprBase !== null && run.exprBase !== undefined) {
          metrics.tense_pct = (100 * faces.filter((x) => x[1] - run.exprBase > 0.08).length) / faces.length;
        }
        metrics.music_sec = run.samples.filter((x) => x[2]).length;   // 每秒一筆資料，所以筆數 = 秒數
      }
      const f = state.form, shown = I18N[state.lang].tracks[f.track][1];   // 報告使用網頁介面的語言
      // 送出：練習編號、語言、領域、模式、課程主題、報告逐字稿（最多 3000 字）、職缺名稱、每題作答、統計數字
      fetch("api/report", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: ses.id, lang: state.lang, track: I18N.en.tracks[f.track][0],
          mode: ses.kind || (run ? run.kind : "interview"), course: f.course || "", talk: PRES.talk.slice(0, 3000),
          job_label: f.job < shown.length ? shown[f.job] : "", answers: ses.answers, metrics }),
      })
        .then(async (res) => {
          // 讀回應；成功且有逐題結果、而且不是 mock（範例）才算 ok，否則記下失敗原因
          // （mock 代表後端沒有設定 AI 金鑰 → "no_ai_key"）
          const data = await res.json().catch(() => ({}));
          ses.report = res.ok && Array.isArray(data.questions) && !data.mock ? { status: "ok", data }
            : { status: "fail", reason: data.mock ? "no_ai_key" : data.reason || "HTTP " + res.status };
        })
        // 網路錯誤（連不到後端）
        .catch(() => { ses.report = { status: "fail", reason: "offline" }; })
        .then(() => {
          // AI 服務常常只是暫時太忙（HTTP 429）：第一次失敗時，先自動等 8 秒再試一次，還是失敗才請使用者按「重新產生」
          // （把 ses.report 設回 null 再重畫，aiReport() 就會重新送出）
          if (ses.report.status === "fail" && !ses.reportTries) {
            ses.reportTries = 1;
            ses.report = { status: "loading" };
            setTimeout(() => { ses.report = null; if (route() === "report" && state.session === ses) render(); }, 8000);
          }
          // 還在報告頁、而且是同一次練習，才重畫畫面顯示結果
          if (route() === "report" && state.session === ses) render();
        });
    }
    return ses.report;
  }

  // 把 AI 的結果轉成和範例逐題回饋（t.qs）相同的格式，這樣可以共用同一套畫面：
  // [題號標籤, 主題, 分數, 題目, 做得好的地方, 你說的原句, 可以改進, 改進版本, 標籤清單]
  function aiRows(data) {
    const ses = state.session;
    return data.questions.map((q) => {
      // 找出這一題的作答紀錄，取得原本的題目文字
      const main = ses.answers.find((a) => a.question_id === q.question_id);
      return [t.qLabel.replace("{n}", q.stage) + (q.followed_up ? t.fuOnce : ""), q.title || "", (q.score || 0).toFixed(1),
        main ? main.question : "", q.good || "", q.quote || "", q.improve || "", q.rewrite || "", q.tags || []];
    });
  }

  // 回饋報告頁（#report）的畫面。
  // 這個分頁有錄到練習紀錄就顯示實際資料；網址是 "#report?sample" 時一律顯示範例資料。
  function viewReport() {
    const isSample = location.hash.includes("sample");
    // real：實際資料的模型（資料太少時是 null）；M：實際模型，沒有就用範例模型
    const real = isSample ? null : realModel(lastRun());
    const M = real || sampleModel();
    // ai：AI 回饋的狀態；aiOk：AI 回饋已成功取得
    const ai = aiReport(M);
    const aiOk = ai && ai.status === "ok";
    // 範例內容只會出現在 "#report?sample"。沒有作答的練習不給分數和回饋；太短、量不到資料的練習不畫圖，
    // 而不是放上看起來像真的範例數字，以免誤導使用者。
    // empty：不是範例、也沒有 AI 回饋（代表沒有作答）；showCharts：要不要畫圖
    const empty = !isSample && !ai;
    const showCharts = isSample || !!real;
    // 逐題回饋的資料：AI 成功 → AI 結果；範例 → 範例題目；否則沒有
    const qrows = aiOk ? aiRows(ai.data) : isSample ? t.qs : [];
    // 選到的題目超出範圍時，改選第一題
    if (state.sel >= qrows.length) state.sel = 0;
    const q = qrows[state.sel];
    // 總分：AI 給的分數，範例則是 7.4；載入中顯示「…」，沒有分數顯示「—」
    const score = aiOk ? ai.data.total : 7.4;
    const loading = ai && ai.status === "loading";
    const scoreTxt = loading ? "…" : aiOk || isSample ? score : "—";
    // 逐題回饋上方的提示：沒有作答 / AI 回饋產生中 / 失敗（附「重新產生」按鈕）
    const aiNote = !ai ? (empty ? `<p class="note">${esc(t.noAnswers)}</p>` : "")
      : ai.status === "loading" ? `<p class="note" role="status">${esc(t.aiLoading)}</p>`
      : ai.status === "fail" ? `<p class="note" role="status">${esc(t.aiFail.replace("{r}", ai.reason))}</p><div><button type="button" class="btn primary small" data-action="aiRetry">${esc(t.aiRetry)}</button></div>` : "";
    // 記住目前的報告模型和圖表定義，render() 之後 drawReportCharts() 會用到
    RM = M; RCH = chartDefs(M); cur = -1;
    // 「查看資料表」裡的每一列：時間、階段、第一張圖的數值、心率（給不方便看圖的人使用）
    const rows = Array.from({ length: M.n }, (_, i) => `<tr><td>${fmt(i * M.stepSec)}</td><td>${esc(stageLabel(M, i))}</td><td>${cellText(RCH[0], i)}</td><td>${cellText(RCH[1], i)}</td></tr>`).join("");
    // 圖例：這次有出現的音樂模式（1 放鬆、2 專注）才列出來
    const used = [1, 2].filter((m) => M.modes.includes(m));
    const legend = used.length ? `<div class="ch-legend">${used.map((m) => `<span><i class="${m === 1 ? "relax" : "focus"}"></i>${esc(m === 1 ? t.legendRelax : t.legendFocus)}</span>`).join("")}</div>` : "";
    // 統計小卡：實際資料用 realStats()，範例用 t.stats，其他情況不顯示
    const tiles = real ? realStats(M).map(([s, meta]) => statTile(s, meta)) : isSample ? t.stats.map((s, i) => statTile(s, STAT_META[i])) : [];
    // 總評文字：AI 的摘要 / 範例摘要 / 沒有作答的說明，加上資料來源的備註
    const summary = aiOk ? `<p class="summary">${esc(ai.data.summary)}</p><p class="note">${esc(real ? t.realNoteAi : t.shortNoteAi)}</p>`
      : isSample ? `<p class="summary">${esc(t.summary)}</p>`
      : (empty ? `<p class="summary">${esc(t.noAnsHead)}</p>` : "") + (real ? `<p class="note">${esc(t.realNote)}</p>` : "");
    // 報告頁版面由上到下：標題列（含「再練一次」）→ 總分儀表 + 總評 + 統計小卡 →
    // 緊張程度與心率圖表（含圖例、說明、可展開的資料表）→ 表情與心率交叉比對 →
    // 逐題回饋（左邊是題目按鈕清單，右邊是選到那題的詳細回饋：做得好的地方、可以改進、改進版本、標籤）。
    // 改進版本裡有「〔請填入」或「[Fill in」時，多顯示一行提醒要換成自己的真實經驗。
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
  function renderTopbar() {
    // 有 data-i18n 屬性的元素，把文字換成目前語言（例如 data-i18n="brand" → t.brand）
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t[el.dataset.i18n]; });
    $("homeBtn").hidden = route() === "intro";
    // 在 <body> 上標記目前是首頁或準備頁，讓 CSS 可以套用不同的版面
    document.body.classList.toggle("on-intro", route() === "intro");
    document.body.classList.toggle("on-prep", route() === "prep");
    // 語言切換按鈕：目前語言的那顆標成 on（aria-pressed 讓螢幕閱讀器知道是按下狀態）
    document.querySelectorAll("[data-lang]").forEach((b) => {
      b.classList.toggle("on", b.dataset.lang === state.lang);
      b.setAttribute("aria-pressed", b.dataset.lang === state.lang);
    });
  }

  // ---------- render：畫出目前的頁面 ----------
  // 依網址決定要用哪個 viewXxx()，把它回傳的 HTML 放進 #app 容器，
  // 再做「放進網頁之後」才能做的事：接上鏡頭影像、綁定簡報上傳、畫圖表、更新即時數值等。
  function render() {
    const r = route();
    // 頁面名稱 → 產生畫面的函式；找不到就顯示首頁
    const views = { intro: viewIntro, setup: viewSetup, prep: viewPrep, interview: viewInterview, present: viewPresent, report: viewReport };
    const view = views[r] || viewIntro;
    // 設定網頁語言（zh-Hant = 繁體中文），讓瀏覽器和螢幕閱讀器用正確的語言處理
    document.documentElement.lang = state.lang === "en" ? "en" : "zh-Hant";
    renderTopbar();
    $("app").innerHTML = view();
    // 重畫後 <video> 是新的元素，要重新接上鏡頭串流
    const v = $("camVideo");
    if (v && state.camStream) v.srcObject = state.camStream;
    // 簡報上傳：選好檔案後先清空 input（下次選同一個檔案也會觸發），再處理檔案
    const f = $("slideFile");
    if (f) f.addEventListener("change", () => { const file = f.files[0]; f.value = ""; handleSlides(file); });
    // 各頁面的後續處理
    if (r === "report") drawReportCharts();
    if (r === "interview" || r === "present") { paintExprTile(); paintHr(); paintRest(); paintMusic(); }
    if (r === "interview" || r === "present") { paintTx(); paintSpeech(); ivShow(IVS.face); }
    if (r === "prep") { paintPrep(); paintRest(); }
    if (r === "intro") { watchReveal(); updateHero(); }
  }

  // 視窗大小改變時，在報告頁重畫圖表（等停止調整 0.15 秒後才畫，避免一直重畫）
  let resizeId = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeId);
    resizeId = setTimeout(() => { if (route() === "report") drawReportCharts(); }, 150);
  });

  // 換頁時（網址的 # 改變）要做的事：先把上一頁的東西收乾淨（停止說話、聆聽、音樂、錄製），
  // 再依新頁面開始需要的東西（計時器、語音辨識、等候室、出題…），最後畫出新頁面。
  function onRouteChange() {
    const r = route();
    // 停掉上一頁可能還在進行的語音、錄音、音樂
    stopSpeaking();
    stopListening();
    stopMusic();
    const live = r === "interview" || r === "present" || r === "prep";   // 這幾頁要保持鏡頭開著
    if (!live) stopCamera();
    stopRecording();   // 先存好紀錄，報告頁才讀得到
    // 重設作答計時器
    clearInterval(timerId);
    seconds = 0;
    // 離開練習相關頁面時，結束心率量測
    if (!live) endHeart();
    if (r === "interview" || r === "present") {
      if (r === "interview") state.panel = "none";
      if (r === "present") state.phase = "talk";
      // 每秒加 1 並更新畫面上的計時
      timerId = setInterval(() => { seconds++; const el = $("timer"); if (el) el.textContent = fmt(seconds); }, 1000);
    }
    render();
    // 回到頁面最上方
    window.scrollTo(0, 0);
    // 面試和報告都從等候室開始：開鏡頭、量大約 30 秒的平靜心率，然後面試官唸出第一題（或開始報告計時）。
    // 沒有鏡頭時會直接跳過。
    // 瀏覽器只允許在使用者點過網頁上的東西之後才發出語音；
    // 如果是直接打開網址，語音會默默失敗，但「再唸一次題目」按鈕仍然可以用。
    // 面試頁：確保有題目、重設作答狀態、載入語音辨識
    if (r === "interview") { ensureSession(); ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    // 報告頁：清掉上一次的報告內容、逐字稿和暖身狀態，重新開始
    if (r === "present") { state.session = null; PRES.talk = ""; PRES.warm = ""; PRES.group = null; STT.finals = []; STT.partial = ""; ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    // 準備頁：同時開始出題、進入等候室量心率、要求麥克風權限、下載語音辨識模型
    if (r === "prep") { PREP.restDone = false; PREP.handoff = false; ANS.mode = "idle"; loadStt(); fetchQuestions(); enterWaitingRoom(); askMic(); }
    else if (r === "interview" && PREP.handoff) { PREP.handoff = false; afterRest(); }   // 從準備頁過來：平靜心率已經量好，直接開始
    else if (r === "interview" || r === "present") enterWaitingRoom();
  }

  // ==================== 13. 鏡頭 ====================
  // 「開啟／關閉鏡頭」按鈕：開著就關掉，關著就打開並開始表情分析
  async function toggleCamera() {
    if (state.camStream) { stopCamera(); render(); return; }
    await openCamera();
    render();
    if (state.camStream) startExpression();
  }
  // 打開鏡頭。鏡頭由隊友的 rPPG（從影像量心率）引擎開啟（1280×720、鎖定曝光，心率訊號才穩定），
  // 表情 CNN 則從畫面上的 <video> 讀同一個影像串流。如果 rPPG 模組載入失敗，就改用一般方式開鏡頭，照樣能用。
  async function openCamera() {
    try {
      // 載入 rppg/coach.js，由它開鏡頭
      const m = await loadCoach();
      state.camStream = await m.startCamera();
      state.camError = false;
      // 訂閱心率估計結果：每次有新的心率就呼叫 onHeart()（先取消舊的訂閱，避免重複）
      if (HR.off) HR.off();
      HR.off = m.onEstimate(onHeart);
      if (HR.status === "off") HR.status = "live";
    } catch (e) {
      console.warn("rPPG camera:", e);
      // 使用者拒絕權限，或電腦沒有鏡頭：換方法也沒用，直接顯示錯誤
      if (e && (e.name === "NotAllowedError" || e.name === "NotFoundError")) { state.camError = true; return; }
      // 其他錯誤（例如 rPPG 模組載入失敗）：改用瀏覽器一般的方式開鏡頭（這時沒有心率）
      try {
        state.camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        state.camError = false;
      } catch (e2) { state.camError = true; }
    }
  }
  // 關閉鏡頭：停止表情分析、取消心率訂閱、關掉影像串流（鏡頭燈會熄滅）
  function stopCamera() {
    stopExpression();
    if (HR.off) { HR.off(); HR.off = null; }
    // 記下關鏡頭時是否正在等候室量心率
    const wasResting = HR.status === "rest";
    // 由 rPPG 引擎開的鏡頭交給它關；一般方式開的就逐一停止每個影像軌道
    if (coach && state.camStream) coach.stopCamera();
    else if (state.camStream) state.camStream.getTracks().forEach((tr) => tr.stop());
    state.camStream = null;
    HR.hr = null;
    // 在等候室時關掉鏡頭：沒有平靜心率基準，直接進入題目
    if (wasResting) finishRest(true);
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
  const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
  // MediaPipe 視覺工具（Google 的臉部偵測等）的 CDN 網址
  const MP_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  // MediaPipe 臉部偵測模型檔（BlazeFace 短距離版，適合鏡頭前的臉）
  const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
  const NEGATIVE = ["angry", "disgust", "fear", "sad", "contempt"];   // 算作負面的表情；"contempt"（輕蔑）只有 FERPlus 模型才有
  const EXPR_FPS = 4;            // 每秒分析幾次
  const WARMUP_MS = 30000;       // 看到臉之後的前 30 秒（和準備頁量平靜心率的時間一樣） = 使用者自己的表情基準
  // 表情分析的所有狀態：
  // ready 載入中的 Promise、session ONNX 模型、detector 臉部偵測器、meta 標籤與輸入設定、crop 裁切用的畫布、
  // running 是否在執行、timer 下次分析的計時器、status 狀態、probs 平滑後的各表情機率、face 臉的位置、
  // baseline 暖身時的負面表情比例、warm 暖身期間收集的數值、warmStart 暖身開始時間、facing 臉是否正對鏡頭
  const expr = {
    ready: null, session: null, detector: null, meta: null, crop: null,
    running: false, timer: 0, status: "off",   // 狀態：off 關閉 | loading 載入中 | fail 失敗 | warm 暖身中 | live 正常分析
    probs: null, face: null, baseline: null, warm: [], warmStart: 0, facing: null,
  };
  window.coachExpression = expr;   // 掛到 window 上，方便在瀏覽器主控台檢查

  // 動態載入一個外部 JavaScript 檔（加一個 <script> 標籤），載入完成或失敗時通知（回傳 Promise）
  function loadScript(src) {
    return new Promise((res, rej) => {
      const el = document.createElement("script");
      el.src = src; el.onload = res; el.onerror = () => rej(new Error("Could not load " + src));
      document.head.appendChild(el);
    });
  }

  // 載入表情分析需要的所有東西（只載入一次，之後直接回傳同一個 Promise）：
  // onnxruntime-web、表情標籤檔、表情 CNN 模型、MediaPipe 臉部偵測器。
  function loadExpression() {
    if (expr.ready) return expr.ready;
    expr.ready = (async () => {
      // 1. 載入 onnxruntime-web，設定它的 WebAssembly（瀏覽器裡跑得很快的程式格式）檔案位置
      if (!window.ort) await loadScript(ORT_URL + "ort.wasm.min.js");
      ort.env.wasm.wasmPaths = ORT_URL;
      ort.env.wasm.numThreads = 1;   // 只用單執行緒：這樣網站不需要設定跨來源隔離（cross-origin isolation）標頭也能執行
      // 2. 同時下載：標籤設定檔、CNN 模型、MediaPipe 視覺函式庫
      const [meta, session, vision] = await Promise.all([
        fetch("models/expression_labels.json").then((r) => { if (!r.ok) throw new Error("labels " + r.status); return r.json(); }),
        ort.InferenceSession.create("models/expression_cnn.onnx", { executionProviders: ["wasm"] }),
        import(MP_URL + "/vision_bundle.mjs"),
      ]);
      // 3. 建立臉部偵測器：用 CPU 執行、VIDEO 模式（連續影格）、信心度至少 0.5 才算找到臉
      const fileset = await vision.FilesetResolver.forVisionTasks(MP_URL + "/wasm");
      const detector = await vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: "CPU" },
        runningMode: "VIDEO", minDetectionConfidence: 0.5,
      });
      Object.assign(expr, { meta, session, detector });
    })();
    expr.ready.catch(() => { expr.ready = null; });   // 載入失敗時清掉，下次開鏡頭可以再試一次
    return expr.ready;
  }

  // 開始表情分析：重設狀態 → 載入模型 → 進入暖身並開始每秒 4 次的分析迴圈
  async function startExpression() {
    if (expr.running) return;
    Object.assign(expr, { running: true, status: "loading", probs: null, face: null, baseline: null, warm: [], warmStart: 0 });
    paintExprTile();
    try {
      await loadExpression();
    } catch (e) {
      console.warn("Expression model:", e);
      Object.assign(expr, { running: false, status: "fail" });
      paintExprTile();
      return;
    }
    if (!expr.running) return;   // 載入期間鏡頭已經被關掉：不用開始
    expr.status = "warm";
    tickExpression();
  }

  // 停止表情分析並清掉結果
  function stopExpression() {
    clearTimeout(expr.timer);
    Object.assign(expr, { running: false, status: "off", probs: null, face: null });
  }

  // 分析迴圈的一次：分析一張畫面 → 更新表情小卡 → 畫臉部框線 → 排定下一次。
  // 下一次的等待時間會扣掉這次分析花的時間，讓頻率大約維持每秒 4 次。
  async function tickExpression() {
    if (!expr.running) return;
    const started = performance.now();
    try { await analyzeFrame(); } catch (e) { console.warn("Expression frame:", e); }
    paintExprTile();
    drawFaceBox();
    expr.timer = setTimeout(tickExpression, Math.max(0, 1000 / EXPR_FPS - (performance.now() - started)));
  }

  // 負面表情比例：把 p（各表情機率）中屬於 NEGATIVE 的那幾類加起來（0～1）
  const negativeShare = (p) => expr.meta.labels.reduce((sum, label, i) => sum + (NEGATIVE.includes(label) ? p[i] : 0), 0);

  // 分析目前鏡頭的一張畫面：找臉 → 判斷臉是否正對鏡頭 → 裁出臉 → 丟進 CNN → 得到各表情機率 → 暖身時累積基準。
  async function analyzeFrame() {
    const video = $("camVideo");
    const r = route();
    // 只在面試頁和報告頁分析；影片還沒準備好（readyState < 2 代表還沒有畫面）也先不做
    if ((r !== "interview" && r !== "present") || !video || video.readyState < 2 || !video.videoWidth) return;
    // 步驟 1：用 MediaPipe 找出畫面中所有的臉
    const dets = expr.detector.detectForVideo(video, performance.now()).detections;
    if (!dets.length) { expr.face = null; expr.facing = false; return; }
    // 有好幾張臉時，取面積最大的那張（通常是離鏡頭最近的使用者）
    const area = (d) => d.boundingBox.width * d.boundingBox.height;
    const det = dets.reduce((a, b) => (area(b) > area(a) ? b : a));
    const box = det.boundingBox;
    // 步驟 2：估計「眼神接觸」：臉正對鏡頭時，鼻尖會在兩眼中間（關鍵點順序：右眼、左眼、鼻尖…）。
    // 鼻尖偏離兩眼中點的距離小於眼距的 30% 就算正對。注意：這量的是頭的方向，不是眼睛實際看哪裡。
    const kp = det.keypoints || [];
    if (kp.length >= 3) {
      const eyeDist = Math.abs(kp[1].x - kp[0].x) || 1;
      expr.facing = Math.abs(kp[2].x - (kp[0].x + kp[1].x) / 2) / eyeDist < 0.3;
    } else expr.facing = null;

    // 步驟 3：以臉為中心裁出正方形，邊長是臉框的 1.15 倍（留一點邊），接近 FER2013 訓練資料裡臉的取景方式；
    // 裁切範圍不能超出畫面
    const vw = video.videoWidth, vh = video.videoHeight;
    const side = Math.min(Math.max(box.width, box.height) * 1.15, vw, vh);
    const sx = Math.min(Math.max(0, box.originX + box.width / 2 - side / 2), vw - side);
    const sy = Math.min(Math.max(0, box.originY + box.height / 2 - side / 2), vh - side);
    // 記下臉的位置（drawFaceBox() 畫框線時用）
    expr.face = { x: sx, y: sy, size: side, vw, vh };

    // 步驟 4：準備 CNN 的輸入。S 是輸入大小（48），mean / std 是訓練時用的正規化數值，inputName 是模型輸入的名稱
    const { size: S, mean, std, name: inputName } = expr.meta.input;
    // 第一次才建立一個 S×S 的隱藏畫布，之後重複使用；把臉縮小畫上去再讀出像素
    if (!expr.crop) expr.crop = Object.assign(document.createElement("canvas"), { width: S, height: S });
    const ctx = expr.crop.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, sx, sy, side, side, 0, 0, S, S);
    const px = ctx.getImageData(0, 0, S, S).data;
    // 每個像素（RGBA 四個值）轉成灰階亮度 0～1（人眼對綠色最敏感，所以綠色權重最大），再做正規化
    const input = new Float32Array(S * S);
    for (let i = 0; i < S * S; i++) {
      const gray = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
      input[i] = (gray - mean) / std;
    }
    // 步驟 5：執行 CNN。輸入形狀 [1, 1, S, S] = 1 張圖、1 個顏色通道（灰階）、S×S 像素
    const out = await expr.session.run({ [inputName]: new ort.Tensor("float32", input, [1, 1, S, S]) });
    // 模型輸出的是 logits（還沒轉成機率的分數），用 softmax 換成加總為 1 的機率；
    // 先減掉最大值再取 exp，是為了避免數字太大溢位
    const logits = Array.from(out[expr.meta.output.name].data);
    const top = Math.max(...logits);
    const exps = logits.map((v) => Math.exp(v - top));
    const total = exps.reduce((a, b) => a + b, 0);
    const p = exps.map((v) => v / total);
    // 平滑處理：新結果只佔 30%，舊結果佔 70%（大約平均最近一秒），表情標籤才不會一直跳動
    expr.probs = expr.probs ? expr.probs.map((v, i) => v * 0.7 + p[i] * 0.3) : p;

    // 步驟 6：暖身期間收集負面表情比例，滿 30 秒後取平均當作這位使用者的基準，進入正常分析
    if (expr.status === "warm") {
      if (!expr.warmStart) expr.warmStart = performance.now();
      expr.warm.push(negativeShare(expr.probs));
      if (performance.now() - expr.warmStart >= WARMUP_MS) {
        expr.baseline = expr.warm.reduce((a, b) => a + b, 0) / expr.warm.length;
        expr.status = "live";
      }
    }
  }

  // 表情緊繃等級：0 放鬆、1 略緊繃、2 緊繃。看的是「比這位使用者自己暖身時負面多少」：
  // 多 8 個百分點以上是略緊繃，多 20 個百分點以上是緊繃
  function exprLevel() {
    const d = negativeShare(expr.probs) - expr.baseline;
    return d > 0.2 ? 2 : d > 0.08 ? 1 : 0;
  }

  // 目前機率最高的表情：回傳 { name 表情名稱（目前語言）, pct 機率百分比 }
  function topExpression() {
    const i = expr.probs.indexOf(Math.max(...expr.probs));
    return { name: t.expr.names[expr.meta.labels[i]] || expr.meta.labels[i], pct: Math.round(expr.probs[i] * 100) };
  }

  // 把即時表情結果寫進「表情」小卡；鏡頭關著時，保留原本的預設值不動。
  function paintExprTile() {
    const pe = $("pExpr");   // 報告模式：右側卡片裡的一行文字
    if (pe && expr.status !== "off") {
      pe.textContent = expr.status === "loading" ? "…"
        : !expr.face || !expr.probs ? "—"
        : expr.status === "live" ? t.expr.levels[exprLevel()] : t.expr.warm;
    }
    // 面試模式：即時分析面板裡的表情小卡（大字數值 + 小字說明）
    const tile = $("mExpr");
    if (!tile || expr.status === "off") return;
    const E = t.expr;
    let value = "—", note = "", warn = false;
    // 依狀態決定顯示內容：載入中 / 失敗 / 找不到臉 / 暖身中（顯示目前表情和剩餘秒數）/ 正常（緊繃等級和最主要的表情）
    if (expr.status === "loading") { value = "…"; note = E.loading; }
    else if (expr.status === "fail") note = E.fail;
    else if (!expr.face || !expr.probs) note = E.noFace;
    else if (expr.status === "warm") {
      const top = topExpression();
      const left = expr.warmStart ? Math.max(0, Math.ceil((WARMUP_MS - (performance.now() - expr.warmStart)) / 1000)) : WARMUP_MS / 1000;
      value = top.name; note = `${E.warm} ${left}s`;
    } else {
      const top = topExpression(), lv = exprLevel();
      value = E.levels[lv]; warn = lv > 0; note = `${top.name} ${top.pct}%`;
    }
    const v = tile.querySelector(".v"), sub = tile.querySelector(".sub");
    v.textContent = value; v.classList.toggle("warn", warn); sub.textContent = note;
  }

  // 在鏡頭畫面上（畫面是左右鏡像、用 object-fit: cover 填滿）畫出臉部框線和目前的表情標籤
  function drawFaceBox() {
    const cv = $("camOverlay");
    if (!cv) return;
    // dpr：裝置像素比（高解析度螢幕是 2 或 3），畫布要乘上它才不會模糊
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    // 尺寸變了才調整畫布大小（調整會清空畫布）
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const ctx = cv.getContext("2d");
    // 先清掉上一次畫的
    ctx.clearRect(0, 0, w, h);
    const f = expr.face;
    if (!f || !expr.probs || (route() !== "interview" && route() !== "present")) return;
    // 把「原始影像座標」換算成「畫面上的座標」：cover 會放大到填滿，多出來的部分被裁掉（ox、oy 是偏移量）
    const scale = Math.max(w / f.vw, h / f.vh);
    const ox = (w - f.vw * scale) / 2, oy = (h - f.vh * scale) / 2;
    const size = f.size * scale;
    const x = w - (ox + f.x * scale) - size;   // 左右鏡像，和畫面上的影片一致
    const y = oy + f.y * scale;
    // 畫淡紫色的圓角方框
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = "rgba(196, 181, 253, .95)";
    ctx.beginPath(); ctx.roundRect(x, y, size, size, 12 * dpr); ctx.stroke();
    // 標籤文字，例如「中性 82%」
    const top = topExpression();
    const label = `${top.name} ${top.pct}%`;
    ctx.font = `600 ${13 * dpr}px Inter, "Noto Sans TC", sans-serif`;
    // 標籤底色的寬高；放在框的上方，上方空間不夠就放在框內上緣
    const tw = ctx.measureText(label).width + 16 * dpr, th = 24 * dpr;
    const ly = y - th - 6 * dpr > 0 ? y - th - 6 * dpr : y + 6 * dpr;
    ctx.fillStyle = "rgba(124, 58, 237, .9)";
    ctx.beginPath(); ctx.roundRect(x, ly, tw, th, 8 * dpr); ctx.fill();
    ctx.fillStyle = "#fff";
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
  let coach = null;
  // 需要時才載入 coach.js（動態 import），只載入一次
  const loadCoach = () => (coach ? Promise.resolve(coach) : import("./rppg/coach.js").then((m) => (coach = m)));
  // 等候室設定：至少量 30 秒、最多 60 秒、至少要有 10 筆心率讀數
  const REST = { minSec: 30, maxSec: 60, minReadings: 10 };
  // 心率連續偏高幾秒才提示
  const HIGH_SEC = 10;
  // 心率相關的狀態：
  // hr 目前心率、baseline 平靜心率、readings 等候室收集的讀數、restStart 等候室開始時間、restTimer 等候室計時器、
  // faceSeen 是否看到過臉、high 連續偏高的秒數、alertPct 提示時心率高出幾 %、quietQ 使用者在第幾題按了「不用了」、
  // off 取消心率訂閱的函式
  const HR = {
    status: "off",     // 狀態：off 沒在量 | rest 等候室量平靜心率中 | live 練習中即時量測
    hr: null, baseline: null, readings: [], restStart: 0, restTimer: 0, faceSeen: false,
    high: 0, alertPct: 0, quietQ: -1, off: null,
  };
  window.coachHeart = HR;   // 掛到 window 上，方便在瀏覽器主控台檢查
  // 目前是第幾題（從 0 算）
  const questionNo = () => (state.session ? state.session.idx : 0);

  // 進入等候室：開鏡頭 → 開始量平靜心率（同時開始表情暖身）→ 每 0.5 秒檢查是否量夠了。
  // 沒有鏡頭時直接跳過等候室。
  async function enterWaitingRoom() {
    // 記下是在哪一頁進入的（開鏡頭要等一下，使用者可能已經換頁）
    const where = route();
    HR.baseline = null; HR.alertPct = 0; HR.quietQ = -1; HR.high = 0;
    await openCamera();
    // 開鏡頭期間使用者已經離開這頁：關掉鏡頭
    if (route() !== where) { stopCamera(); return; }
    // 沒有鏡頭：沒辦法量心率，直接進入下一步
    if (!state.camStream) { HR.status = "off"; render(); afterRest(); return; }
    HR.status = "rest"; HR.readings = []; HR.restStart = performance.now(); HR.faceSeen = false;
    render();
    startExpression();
    // 面試模式且有勾選放鬆音樂：先在背景準備音樂（報告模式不會提示播放音樂）
    if (state.form.relax && coach && (where === "interview" || where === "prep")) coach.prepareMusic();   // 報告進行中不提示音樂
    // 量滿 60 秒，或滿 30 秒且有 10 筆以上讀數，就結束等候室；否則更新進度
    HR.restTimer = setInterval(() => {
      const sec = (performance.now() - HR.restStart) / 1000;
      if (sec >= REST.maxSec || (sec >= REST.minSec && HR.readings.length >= REST.minReadings)) finishRest(true);
      else paintRest();
    }, 500);
  }
  // 結束等候室：讀數有 5 筆以上才取平均當作平靜心率，否則沒有基準（null）。
  // thenSpeak 為 true 時，接著重畫畫面並進入下一步（afterRest）。
  function finishRest(thenSpeak) {
    clearInterval(HR.restTimer);
    if (HR.status !== "rest") return;
    const ok = HR.readings.length >= 5;
    HR.baseline = ok ? HR.readings.reduce((a, b) => a + b, 0) / HR.readings.length : null;
    HR.status = state.camStream ? "live" : "off";
    if (thenSpeak) { render(); afterRest(); }
  }
  // 等候室結束後：開始錄這次練習；面試模式由面試官唸出第一題，報告模式則重設計時並先問「你們是第幾組？」。
  // 在準備頁時則只標記「平靜心率完成」，等題目好了再前往面試頁。
  function afterRest() {
    const r = route();
    if (r === "prep") { PREP.restDone = true; paintPrep(); prepMaybeGo(); return; }
    if (r !== "interview" && r !== "present") return;
    startRecording();
    if (r === "interview") speakFirst();
    else { seconds = 0; const el = $("timer"); if (el) el.textContent = fmt(0); PRES.warm = "ask"; sayThenListen(t.warmAskP); }
  }
  // 0.3 秒後唸出目前題目（暖身時就是問名字），唸完開始聆聽；這段時間內換頁就不唸
  function speakFirst() { setTimeout(() => { if (route() === "interview") sayThenListen(currentQuestion().text); }, 300); }
  // 結束心率量測（離開練習頁時）
  function endHeart() {
    clearInterval(HR.restTimer);
    HR.status = "off";
  }

  // rPPG 引擎每次算出新心率時呼叫。e.hr 是心率（不可靠時不是有限數字），e.face 表示有沒有看到臉。
  function onHeart(e) {
    HR.hr = Number.isFinite(e.hr) ? e.hr : null;
    if (e.face) HR.faceSeen = true;
    // 等候室期間：收集讀數；練習期間：檢查是否緊張
    if (HR.status === "rest" && HR.hr !== null) HR.readings.push(HR.hr);
    if (HR.status === "live") checkNervous();
    paintHr();
  }

  // 緊張提示的判斷：心率連續 HIGH_SEC（10）秒高於放鬆門檻，就跳出提示。
  // 不提示的情況：沒勾選放鬆音樂、沒有平靜心率、已經有面板開著、不在面試頁，或這一題已經按過「不用了」。
  function checkNervous() {
    if (!state.form.relax || HR.baseline === null || state.panel !== "none" || route() !== "interview") { HR.high = 0; return; }
    if (HR.quietQ === questionNo()) return;
    if (HR.hr === null) return;   // 沒有可靠讀數的那一秒：既不算偏高，也不歸零（和閉環音樂的做法相同）
    // 門檻：平靜心率 × 隊友設定的倍率（coach 沒載入時用 1.1）
    const up = HR.baseline * (coach ? coach.SETTINGS.upRatio : 1.1);
    // 偏高就累加秒數，一旦不偏高就歸零（必須「連續」偏高）
    HR.high = HR.hr > up ? HR.high + 1 : 0;
    if (HR.high >= HIGH_SEC) {
      HR.high = 0;
      HR.alertPct = Math.round((HR.hr / HR.baseline - 1) * 100);
      state.panel = "alert";
      render();
    }
  }

  // 更新畫面上的心率數值：報告模式右側的一行（pHr），以及面試模式的心率小卡（mHr）。
  // 心率高於平靜心率 × 1.1 時數字加上警示樣式；小字說明依狀態顯示量測中／訊號不足／平靜時多少。
  function paintHr() {
    if (HR.status === "off") return;
    const ph = $("pHr");   // 報告模式
    if (ph) ph.textContent = HR.status === "rest" ? t.hrRest : HR.hr !== null ? Math.round(HR.hr) + " bpm" : "—";
    const tile = $("mHr");
    if (!tile) return;
    const v = tile.querySelector(".v"), sub = tile.querySelector(".sub");
    v.textContent = HR.hr !== null ? Math.round(HR.hr) : "—";
    const up = HR.baseline !== null ? HR.baseline * 1.1 : Infinity;
    v.classList.toggle("warn", HR.hr !== null && HR.hr > up);
    sub.textContent = HR.status === "rest" ? t.hrRest
      : HR.hr === null ? t.hrWeak
      : HR.baseline !== null ? t.hrCalm.replace("{b}", Math.round(HR.baseline)) : t.hrNoBase;
  }

  // 更新等候室的進度：面試／報告頁的進度條（restBar），或準備頁的倒數圓環（restRing），以及提示文字。
  function paintRest() {
    const bar = $("restBar"), ring = $("restRing"), left = $("restLeft");
    if ((!bar && !ring) || HR.status !== "rest") return;
    // 已經量了幾秒，換算成 30 秒的百分比
    const sec = (performance.now() - HR.restStart) / 1000;
    const pct = Math.min(100, (sec / REST.minSec) * 100);
    if (bar) bar.style.width = pct + "%";
    if (ring) {   // 準備頁的倒數圓環：30 秒內逐漸填滿，中間顯示剩餘秒數
      ring.style.strokeDashoffset = 100 - pct;
      $("restSec").textContent = sec < REST.minSec ? Math.ceil(REST.minSec - sec) : "…";
    }
    // 提示文字：5 秒後還沒看到臉 → 請面向鏡頭；30 秒內 → 還剩幾秒；超過 30 秒 → 訊號不夠，再量一下
    left.textContent = !HR.faceSeen && sec > 5 ? t.restFace
      : sec < REST.minSec ? t.restLeft.replace("{n}", Math.ceil(REST.minSec - sec)) : t.restMore;
  }

  // 音樂的狀態：info 音源資訊、mode 目前模式（"relax" 放鬆 / "focus" 專注）、
  // df 雙耳節拍的頻率差（Hz；左右耳聽到的頻率差）、error 是否播放失敗
  const MUS = { info: null, mode: null, df: null, error: false };
  // 更新音樂卡片上的「模式（雙耳節拍幾 Hz）」和「音源」文字
  function paintMusic() {
    const m = $("musicMode"), src = $("musicSrc");
    if (!m) return;
    m.textContent = MUS.mode ? `${MUS.mode === "relax" ? t.modeRelax : t.modeFocus}（${t.beat} ${MUS.df} Hz）` : "…";
    src.textContent = MUS.error ? t.musicFail : MUS.info ? (t.musicSrcs[MUS.info.source] || MUS.info.source) : "…";
  }

  // 開始播放閉環音樂（使用者在緊張提示按「播放放鬆音樂」後呼叫）。
  // 把平靜心率、目前心率、音量交給 coach.js；它會回報音源資訊（onInfo）和每次調整的結果（onLoop）。
  async function startMusic() {
    stopMusic();
    musicSec = 0;
    Object.assign(MUS, { info: null, mode: null, df: null, error: false });
    // 每秒更新「已播放」時間
    musicTick = setInterval(() => {
      musicSec++;
      const tm = $("musicTime");
      if (tm) tm.textContent = t.musicElapsed + " " + fmt(musicSec);
    }, 1000);
    try {
      const m = coach || await loadCoach();
      await m.startMusic({
        baseline: HR.baseline, hr: HR.hr, volume: state.volume / 100,
        onInfo: (info) => { MUS.info = info; paintMusic(); },
        onLoop: (r) => { MUS.mode = r.mode; MUS.df = r.df; paintMusic(); },
      });
    } catch (e) {
      console.warn("Music:", e);
      MUS.error = true;
      paintMusic();
    }
  }
  // 停止音樂：停掉計時器，並請 coach.js 停止播放
  function stopMusic() {
    clearInterval(musicTick);
    musicTick = 0;
    if (coach) coach.stopMusic();
  }

  // ==================== 16. 說話數據：從逐字稿算語速和贅字 ====================
  // 中文：每分鐘幾個中文字（大約 180–260 聽起來舒服）；英文：每分鐘幾個單字（大約 120–170）。
  // 各語言要計算的贅字（正規表示式，g = 找出全部、i = 不分大小寫、\b = 單字邊界）
  const FILLERS = { zh: /然後|就是|那個|其實|嗯|呃|欸/g, en: /\b(um+|uh+|like|you know|actually|basically|so yeah)\b/gi };
  // 計算「說話單位」：中文字的個數 + 英文單字的個數
  const speechUnits = (text) => (text.match(/[㐀-鿿]/g) || []).length + (text.match(/[A-Za-z]+/g) || []).length;
  // 語速等級：0 偏慢、1 適中、2 偏快（英文 110–175 字/分、中文 170–270 字/分算適中）
  function paceLevel(perMin) {
    const [lo, hi] = practiceLang() === "en" ? [110, 175] : [170, 270];
    return perMin < lo ? 0 : perMin > hi ? 2 : 1;
  }
  // 統計贅字：回傳 { total 總次數, top 出現最多次的贅字 }
  function fillerStats(text) {
    const counts = {};
    (text.match(FILLERS[practiceLang() === "en" ? "en" : "zh"]) || []).forEach((w) => { const k = w.toLowerCase(); counts[k] = (counts[k] || 0) + 1; });
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return { total: Object.values(counts).reduce((a, b) => a + b, 0), top: top ? top[0] : "" };
  }
  // 目前這次作答的即時語速：用目前聽到的文字，和麥克風已經開了多久來算（每分鐘幾字）。
  // 至少 8 秒、10 個字才計算，否則回傳 null。
  function currentPace() {
    if (!STT.on || !STT.since) return null;
    const sec = (performance.now() - STT.since) / 1000;
    const n = speechUnits(heardText());
    return sec >= 8 && n >= 10 ? Math.round((n / sec) * 60) : null;
  }
  // 到目前為止臉正對鏡頭的時間比例（%），用錄製中的每秒資料計算；少於 5 筆回傳 null
  function eyeShare() {
    const r = REC.run;
    const v = r ? r.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1) : [];
    return v.length >= 5 ? Math.round((100 * v.filter((x) => x === 1).length) / v.length) : null;
  }
  // 更新即時小卡：臉部朝向（眼神接觸）、語速，以及綜合緊張程度條（心率 + 表情，和平靜／暖身時比較）
  function paintSpeech() {
    const eye = eyeShare(), pace = currentPace();
    // 小工具：更新一個小卡。面試模式的小卡有 .v（數值）和 .sub（說明）；報告模式只是一行文字
    const setTile = (id, value, sub, warn) => {
      const el = $(id);
      if (!el) return;
      const v = el.querySelector(".v");
      if (v) { v.textContent = value; v.classList.toggle("warn", !!warn); const sb = el.querySelector(".sub"); if (sb && sub) sb.textContent = sub; }
      else el.textContent = value;
    };
    // 臉部朝向：低於 60% 加上警示樣式
    if (eye !== null) { setTile("mEye", eye + "%", t.eyeSub, eye < 60); setTile("pEye", eye + "%"); }
    // 語速：不是「適中」就加上警示樣式
    if (pace !== null) {
      const lv = paceLevel(pace), label = `${t.paceNames[lv]}・${pace} ${t.paceUnit}`;
      setTile("mPace", t.paceNames[lv], `${pace} ${t.paceUnit}`, lv !== 1); setTile("pPace", label);
    }
    // 綜合緊張程度條：0–33 低、34–66 中、67 以上偏高（偏高時文字變警示色）；條最少顯示 4% 寬
    const pct = tensePct();
    const bar = $("tenseBar"), lvl = $("tenseLvl");
    if (bar && pct !== null) {
      bar.style.width = Math.max(4, pct) + "%";
      const k = pct < 34 ? 0 : pct < 67 ? 1 : 2;
      lvl.textContent = t.levelNames[k];
      lvl.style.color = k === 2 ? "var(--warn)" : "var(--ink-2)";
    }
  }
  // 綜合緊張程度 0～100：心率和表情各自「比這位使用者自己平靜時高出多少」的平均。
  // 心率高出 25% 算滿分 1；負面表情比例多 25 個百分點算滿分 1；只有其中一項有資料就只用那一項。
  function tensePct() {
    const parts = [];
    if (HR.hr !== null && HR.baseline) parts.push(Math.min(1, Math.max(0, (HR.hr / HR.baseline - 1) / 0.25)));
    if (expr.status === "live" && expr.face && expr.probs && expr.baseline !== null) parts.push(Math.min(1, Math.max(0, (negativeShare(expr.probs) - expr.baseline) / 0.25)));
    return parts.length ? Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length) : null;
  }
  // 當綜合緊張程度連續 HIGH_SEC（10）秒維持「偏高」時，也會跳出緊張提示
  // （例如：表情看起來很緊繃，但心率讀不到的時候）。每秒檢查一次。
  function checkTense() {
    if (!state.form.relax || state.panel !== "none" || route() !== "interview" || HR.quietQ === questionNo()) { HR.tenseHigh = 0; return; }
    const pct = tensePct();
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
  const STT = { status: "off", pct: 0, ready: null, worker: null, gen: 0, ctx: null, src: null, proc: null, mic: null,
    on: false, finals: [], partial: "", conv: (x) => x };
  window.coachStt = STT;   // 掛到 window 上，方便在瀏覽器主控台檢查

  // 載入語音辨識（只載入一次）：同時載入 OpenCC、建立背景 Worker 並請它下載模型。
  // 下載進度、完成、辨識結果、錯誤都由 Worker 用訊息（message）傳回來。
  function loadStt() {
    if (STT.ready) return STT.ready;
    STT.status = "loading";
    STT.ready = new Promise((resolve, reject) => {
      // OpenCC 載入失敗也沒關係，只是文字會維持簡體
      loadScript(OPENCC_URL)
        .then(() => { try { STT.conv = OpenCC.Converter({ from: "cn", to: "twp" }); } catch (e) { /* 維持簡體 */ } })
        .catch(() => {});
      let w;
      try { w = new Worker("stt/stt-worker.js"); } catch (e) { reject(e); return; }
      STT.worker = w;
      // 下載進度 60 秒都沒有前進：放棄，讓使用者改用打字（每 5 秒檢查一次）
      let last = performance.now();
      const stall = setInterval(() => {
        if (STT.status !== "loading") clearInterval(stall);
        else if (performance.now() - last > 60000) { clearInterval(stall); reject(new Error("speech model download stalled")); }
      }, 5000);
      // 處理 Worker 傳回來的訊息
      w.onmessage = (e) => {
        const m = e.data || {};
        // progress：下載進度（更新百分比）
        if (m.type === "progress") {
          last = performance.now();
          if (m.total) { STT.pct = Math.floor((m.loaded / m.total) * 100); paintTx(); }
        } else if (m.type === "ready") {
          // ready：模型準備好了。如果使用者正在作答、還沒打字，就馬上改用麥克風聆聽
          STT.status = "ready";
          resolve();
          paintTx();
          if (ANS.mode === "listening" && !STT.on && !ANS.typed.trim()) { ANS.mode = "idle"; startListening(); }
        // result：辨識結果；error：錯誤
        } else if (m.type === "result") onSttResult(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      w.onerror = (e) => reject(new Error("speech worker: " + (e.message || "failed")));
      // 請 Worker 開始初始化（下載模型）
      w.postMessage({ type: "init", dataUrl: STT_DATA });
    });
    // 任何失敗：關掉 Worker、標成 fail，畫面改成打字作答
    STT.ready.catch((e) => {
      console.warn("Speech recognition:", e);
      if (STT.worker) STT.worker.terminate();
      STT.worker = null; STT.status = "fail"; stopListening(); paintTx(); render();
    });
    return STT.ready;
  }

  // 整理辨識出來的文字：中英雙語模型輸出的英文都是大寫，先轉成小寫；中文輸出是簡體，再轉成繁體
  const tidyText = (x) => STT.conv(x.replace(/[A-Z']+/g, (w) => w.toLowerCase()).trim());
  // 目前為止聽到的全部文字：已確定的句子 + 辨識中的句子，用「，」（英文用 ". "）接起來
  function heardText() {
    const parts = STT.finals.concat(STT.partial ? [STT.partial] : []).map(tidyText).filter(Boolean);
    return parts.join(practiceLang() === "en" ? ". " : "，");
  }

  // 降低取樣率：把麥克風的聲音（例如每秒 48000 個樣本）轉成模型要的 16000。
  // 做法是把每幾個相鄰的樣本取平均，合併成一個。
  function downsample(buf, fromRate) {
    if (fromRate === STT_RATE) return buf;
    const ratio = fromRate / STT_RATE, out = new Float32Array(Math.round(buf.length / ratio));
    let j = 0;
    for (let i = 0; i < out.length; i++) {
      const next = Math.round((i + 1) * ratio);
      let sum = 0, n = 0;
      for (; j < next && j < buf.length; j++) { sum += buf[j]; n++; }
      out[i] = n ? sum / n : 0;
    }
    return out;
  }

  // 每收到一小段麥克風聲音就呼叫：更新音量條，降取樣後送給 Worker；辨識結果之後會在 onSttResult() 傳回來
  function onMicAudio(e) {
    if (!STT.on || !STT.worker) return;
    // 取第 0 個聲道（單聲道）的聲音資料
    const raw = e.inputBuffer.getChannelData(0);
    // 每 4 個樣本取 1 個算均方根（RMS），估計音量
    let sum = 0;
    for (let i = 0; i < raw.length; i += 4) sum += raw[i] * raw[i];
    STT.level = Math.min(1, Math.sqrt(sum / (raw.length / 4)) * 8);   // 粗略的音量 0～1，給音量條使用
    const lvl = $("micLvl");
    if (lvl) lvl.style.transform = `scaleX(${Math.max(0.03, STT.level)})`;
    // 複製一份再降取樣，然後「轉移」（不是複製）給 Worker，比較省時間；附上 gen 標記是第幾次作答
    const samples = downsample(new Float32Array(raw), STT.ctx.sampleRate);
    STT.worker.postMessage({ type: "audio", samples, rate: STT_RATE, gen: STT.gen }, [samples.buffer]);
  }
  // 收到 Worker 的辨識結果：text 是目前這句的文字，endpoint 表示這句話說完了（偵測到停頓）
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
  async function startListening() {
    // 不在面試／報告頁、已經在聽、面試官思考中或已結束：不做
    if ((route() !== "interview" && route() !== "present") || STT.on || ANS.mode === "thinking" || ANS.mode === "done") return;
    // 清空上一題的文字
    STT.finals = []; STT.partial = ""; ANS.note = ""; ANS.typed = "";
    if (STT.status !== "ready") { ANS.mode = "listening"; render(); return; }   // 打字作答（辨識失敗）或模型還在下載
    // 開麥克風：單聲道，並開啟回音消除、降噪、自動音量
    try {
      STT.mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      // 無法使用麥克風：改成打字作答
      ANS.note = t.micFail; STT.status = "fail"; ANS.mode = "listening"; render(); return;
    }
    // 等麥克風的期間使用者已經離開：關掉麥克風
    if (route() !== "interview" && route() !== "present") { STT.mic.getTracks().forEach((tr) => tr.stop()); STT.mic = null; return; }
    // 建立音訊處理環境，盡量直接用 16 kHz（有些瀏覽器不支援，就用預設的取樣率，之後再降取樣）
    try { STT.ctx = new AudioContext({ sampleRate: STT_RATE }); } catch (e) { STT.ctx = new AudioContext(); }
    // 有些瀏覽器不允許麥克風和音訊環境的取樣率不同，失敗時改用預設取樣率重建一次
    try { STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    catch (e) { await STT.ctx.close(); STT.ctx = new AudioContext(); STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    if (STT.ctx.state === "suspended") STT.ctx.resume().catch(() => {});
    // ScriptProcessor：每收集 4096 個樣本就呼叫一次 onMicAudio()
    STT.proc = STT.ctx.createScriptProcessor(4096, 1, 1);
    STT.proc.onaudioprocess = onMicAudio;
    STT.src.connect(STT.proc);
    STT.proc.connect(STT.ctx.destination);   // 一定要接到輸出，onaudioprocess 才會執行；輸出其實是無聲的
    // 新的一次作答：gen 加 1，記下開始時間（算語速用）
    STT.gen++;
    STT.on = true;
    STT.since = performance.now();
    ANS.mode = "listening";
    render();
  }

  // 停止聆聽：把這次說話的秒數加進紀錄（算平均語速用），關掉麥克風和音訊環境，
  // 把還在辨識中的句子也收進已確定的清單，並請 Worker 重設辨識器，準備下一題。
  function stopListening() {
    if (STT.on && STT.since && REC.run) REC.run.speechSec += (performance.now() - STT.since) / 1000;
    STT.on = false;
    STT.since = 0;
    if (STT.proc) { STT.proc.disconnect(); STT.proc.onaudioprocess = null; }
    if (STT.src) STT.src.disconnect();
    if (STT.mic) STT.mic.getTracks().forEach((tr) => tr.stop());
    if (STT.ctx) STT.ctx.close().catch(() => {});
    STT.proc = STT.src = STT.mic = STT.ctx = null;
    if (STT.partial) { STT.finals.push(STT.partial); STT.partial = ""; }
    if (STT.worker && STT.status === "ready") STT.worker.postMessage({ type: "reset" });
  }

  // ==================== 19. 報告模式流程：報告（即時逐字稿）→ 教授依內容提問 → 作答 ====================
  // 這裡沒有追問：教授每題只問一次，就像課堂報告後的問答時間。
  //
  // 按下「我講完了，開始提問」：收集報告內容 → 送到 /api/start 請 AI 依內容出題 → 進入問答階段，唸出第一題。
  async function presentDone() {
    // 已經在出題中，就不要重複送出
    if (ANS.mode === "thinking") return;
    // 先讀取打字框的內容（如果有）
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    // 報告內容：有打字就用打字的，否則用語音辨識的文字
    const talk = (ANS.typed || heardText()).trim();
    if (speechUnits(talk) < 20) {   // 太短（少於 20 字）：繼續聆聽（或保留打的字），並請使用者再多講一些
      ANS.note = t.presNoTalk;
      if (STT.status === "ready") { ANS.mode = "idle"; startListening().then(() => { ANS.note = t.presNoTalk; paintTx(); }); }
      else { ANS.mode = "listening"; render(); }
      return;
    }
    // 記下報告內容（算語速、贅字，以及之後報告頁送給 AI）
    if (REC.run) REC.run.speech += talk + "\n";
    PRES.talk = talk;
    // 顯示「教授正在看你的報告內容出題…」
    ANS.mode = "thinking"; ANS.note = t.presMaking;
    render();
    // 組出要送給 /api/start 的資料：報告模式、練習語言、課程、題數、逐字稿、組別（有的話）、投影片文字（有的話）
    const fd = new FormData();
    fd.append("mode", "present");
    fd.append("lang", practiceLang());
    fd.append("course", state.form.course || "");
    fd.append("qcount", String(state.form.qcount || 3));
    fd.append("transcript", talk);
    if (PRES.group) fd.append("group", String(PRES.group));
    if (state.slides) fd.append("slides", state.slides.text);
    let data = null;
    // 最多等 60 秒
    try { const res = await fetch("api/start", { method: "POST", body: fd, signal: AbortSignal.timeout(60000) }); if (res.ok) data = await res.json(); } catch (e) { /* 失敗：下面改用範例題目 */ }
    // 等待期間已經離開報告頁：不用繼續
    if (route() !== "present") return;
    // 題目：AI 有出題就用 AI 的，否則用範例問題（取前 qcount 題）
    const qs = data && Array.isArray(data.questions) && data.questions.length ? data.questions
      : I18N[practiceLang()].qa.slice(0, state.form.qcount || 3).map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[1] }));
    // 建立這次問答的 session（報告模式不需要暖身，所以 warm 設成 done），切到問答階段並唸出第一題
    state.session = newSession({ session_id: data && data.session_id, mock: !data || !!data.mock, questions: qs });
    state.session.kind = "present";
    state.session.warm = "done";
    state.phase = "qa";
    STT.finals = []; STT.partial = ""; ANS.note = "";
    sayThenListen(qs[0].text);
  }
  // 報告問答：記下這題的回答，然後問下一題；全部問完就說結束語。
  function presentNext(ses, q, text) {
    ses.answers.push({ question_id: q.id, question: q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    STT.finals = []; STT.partial = "";
    if (ses.idx + 1 >= ses.questions.length) { ses.done = true; sayThenListen(t.presEnd); return; }
    ses.idx++;
    sayThenListen(ses.questions[ses.idx].text);
  }
  // 報告模式的狀態：talk 報告逐字稿、warm 暖身狀態、group 組別號碼
  const PRES = { talk: "", warm: "", group: null };   // warm：教授在等使用者回答組別時是 "ask"

  // 面試官（或教授）先說一段話，說完後打開麥克風讓使用者作答。
  async function sayThenListen(text) {
    // 面試官說話時先停止聆聽（避免把面試官的聲音錄進去）
    stopListening();
    ANS.mode = "speaking";
    render();
    // 用練習語言唸出文字，等唸完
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
  async function submitAnswer() {
    const ses = state.session;
    // warmP：報告模式且正在等使用者回答組別
    const warmP = route() === "present" && PRES.warm === "ask";
    if (!warmP && (!ses || ANS.mode === "thinking" || ses.done)) return;
    // 步驟 1：取得回答文字。語音辨識可用且沒打字 → 用聽到的；否則優先用打字的
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    const text = (STT.status === "ready" && !ANS.typed.trim() ? heardText() : ANS.typed || heardText()).trim();
    if (!text) {   // 什麼都沒聽到：提示使用者，並馬上重新聆聽
      ANS.mode = "idle";
      startListening().then(() => { ANS.note = t.ansEmpty; paintTx(); });
      return;
    }
    // 步驟 2：暖身回答（組別或名字）交給暖身函式處理，不計分
    if (warmP) return warmUpPresent(text);
    if (ses.warm === "ask") return warmUpInterview(ses, text);
    // 步驟 3：目前的題目；追問的題目編號在後面加上 -f1（例如 q3-f1）
    const q = ses.questions[ses.idx];
    const qid = ses.follow ? `${q.id}-f${ses.used}` : q.id;
    // 報告模式的問答沒有追問，直接下一題
    if (route() === "present") return presentNext(ses, q, text);
    // 步驟 4：記下這題的回答（之後給報告用），顯示「面試官思考中…」
    ses.answers.push({ question_id: qid, question: ses.follow || q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    ANS.mode = "thinking"; ANS.note = "";
    render();
    // 步驟 5：送給 /api/answer。內容有：語言、領域、練習編號、題目編號與文字、正在回答的追問、已用的追問次數、
    // 總題數、回答逐字稿、使用者的稱呼
    let r = null;
    try {
      const res = await fetch("api/answer", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),   // AI 太慢（超過 25 秒）：放棄，直接往下走
        body: JSON.stringify({
          lang: practiceLang(), track: I18N.en.tracks[state.form.track][0], session_id: ses.id,
          question_id: qid, question: q.text, follow_up: ses.follow || "", follow_ups_used: ses.used,
          total: ses.questions.length, transcript: text, name: ses.name || "",
        }),
      });
      if (res.ok) r = await res.json();
    } catch (e) { /* 連不上網路：下面照樣往下走 */ }
    // 等待期間換了練習或離開面試頁：不用處理
    if (state.session !== ses || route() !== "interview") return;
    // 步驟 6：決定下一步。last：這是不是最後一題；AI 沒回應時，最後一題就結束，否則下一題
    const last = ses.idx + 1 >= ses.questions.length;
    if (!r || !r.decision) r = { decision: last ? "end" : "next", reply: "" };
    // AI 覺得回答得好時，面試官微笑 2.5 秒
    if (r.expression === "smile") IVS.smileUntil = performance.now() + 2500;
    // reply：面試官對這次回答的簡短回應（例如「好的，謝謝」）
    const reply = String(r.reply || "").trim();
    let say;
    // 追問：每題最多 1 次（ses.used < 1）
    if (r.decision === "follow_up" && r.question && r.question.text && ses.used < 1) {
      ses.used = 1;
      ses.follow = r.question.text;
      say = ses.follow;
    // 結束：說回應 + 結束語
    } else if (r.decision === "end" || last) {
      ses.done = true; ses.follow = null;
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
  document.addEventListener("input", (e) => { if (e.target.id === "typedAnswer") ANS.typed = e.target.value; });
  // ==================== 20. 暖身：量完平靜心率後一段不計分的對話，就像真的面試或課堂一樣 ====================
  // 不在量心率的時候進行：說話會讓心率上升、頭也會動（隊友的量測流程也是全程安靜）。
  //
  // 面試暖身：從回答中猜出名字，面試官打招呼（有名字就叫名字），接著唸出第一題
  function warmUpInterview(ses, text) {
    ses.name = guessName(text);
    ses.warm = "done";
    STT.finals = []; STT.partial = "";
    const hi = ses.name ? t.warmReplyI.replace("{name}", ses.name) : t.warmReplyNoName;
    sayThenListen(hi + " " + currentQuestion().text);
  }
  // 報告暖身：從回答中猜出組別號碼，計時歸零，教授說「好，第 n 組，請開始報告」
  function warmUpPresent(text) {
    PRES.group = guessGroup(text);
    PRES.warm = "done";
    STT.finals = []; STT.partial = "";
    seconds = 0;
    const el = $("timer");
    if (el) el.textContent = fmt(0);
    sayThenListen(PRES.group ? t.warmReplyP.replace("{n}", PRES.group) : t.warmReplyPNo);
  }
  // 從暖身的回答中猜出名字："我叫王小明" / "叫我小明就好" / "王小明" / "My name is Alex" → 名字；
  // 不確定時回傳 ""（之後就不叫名字，避免叫錯）
  function guessName(text) {
    // 先把標點換成空白
    const s = String(text).replace(/[，。！？、,.!?]/g, " ").trim();
    // 方法 1：找「我叫／我是／叫我／名字是…」後面的 1–8 個中文字
    let m = /(?:我叫做|我叫|我是|叫我|名字是|名字叫|我姓)\s*([\u4e00-\u9fff]{1,8})/.exec(s);
    let name = m ? m[1] : "";
    // 方法 2：英文的 "my name is / I'm / call me…" 後面的單字
    if (!name) { m = /(?:my name is|i am|i'm|call me|this is)\s+([a-z][a-z-]{0,19})/i.exec(s); if (m) name = m[1]; }
    // 方法 3：整句只有 2–4 個中文字（例如只說「王小明」），或只有一兩個英文單字（取第一個）
    if (!name) {
      const bare = s.replace(/\s+/g, " ").trim();
      if (/^[\u4e00-\u9fff]{2,4}$/.test(bare)) name = bare;
      else if (/^[a-z]+( [a-z]+)?$/i.test(bare) && bare.length <= 20) name = bare.split(" ")[0];
    }
    if (!name) return "";
    // 清理：去掉名字後面多抓到的字（就好、喔、同學、今年…等）
    name = name.replace(/(就好了?|就可以了?|就行|喔|哦|啦|呀|吧|同學|今年.*|來自.*|目前.*)$/, "");
    // 「資管系的王小明」→ 取「的」後面那段
    if (name.includes("的")) name = name.split("的").pop();
    // 中文名字太長（超過 4 個字）只取前 3 個字
    if (/^[\u4e00-\u9fff]+$/.test(name) && name.length > 4) name = name.slice(0, 3);
    // 英文名字改成首字大寫，例如 alex → Alex
    if (/^[a-z]/i.test(name)) name = name[0].toUpperCase() + name.slice(1).toLowerCase();
    return name.length >= 1 && name.length <= 20 ? name : "";
  }
  // 中文數字對照表
  const ZH_DIGIT = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  // 英文數字 one～twelve（位置 + 1 就是數值）
  const EN_NUM = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  function zhNumber(x) {   // 把 "3" / "三" / "十二" / "二十" 轉成數字（1–99）；看不懂回傳 null
    // 阿拉伯數字直接轉
    if (/^\d+$/.test(x)) return Number(x);
    // 有「十」的：十位數（沒寫就是 1）× 10 + 個位數（沒寫就是 0）
    const m = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(x);
    if (m) return (m[1] ? ZH_DIGIT[m[1]] : 1) * 10 + (m[2] ? ZH_DIGIT[m[2]] : 0);
    // 單一個中文數字
    return x.length === 1 && x in ZH_DIGIT ? ZH_DIGIT[x] : null;
  }
  // 從暖身的回答中猜出組別號碼："我們是第三組" / "第 3 組" / "三組" / "group 5" / "5" → 組號；不確定時回傳 null
  function guessGroup(text) {
    const s = String(text);
    let n = null;
    // 方法 1：「第 X 組」或「X 組」
    const m = /第?\s*([0-9]{1,2}|[一二兩三四五六七八九十]{1,3})\s*組/.exec(s);
    if (m) n = zhNumber(m[1]);
    // 方法 2：英文 "group 5" / "group number five"
    if (n === null) {
      const e = new RegExp(`group\\s*(?:number\\s*)?(\\d{1,2}|${EN_NUM.join("|")})`, "i").exec(s);
      if (e) n = /\d/.test(e[1]) ? Number(e[1]) : EN_NUM.indexOf(e[1].toLowerCase()) + 1;
    }
    if (n === null) {
      // 方法 3：很短的回答（12 個字以內）裡只有一個數字："3" / "三" / "我們三"
      const d = /^\D*?(\d{1,2})\D*$/.exec(s) || /^[^一二兩三四五六七八九十]*([一二兩三四五六七八九十]{1,3})[^一二兩三四五六七八九十]*$/.exec(s);
      if (d && s.length <= 12) n = zhNumber(d[1]);
    }
    // 只接受 1–99
    return n && n > 0 && n < 100 ? n : null;
  }

  // ==================== 21. 逐字稿與作答區塊 ====================
  // 產生逐字稿區塊的 HTML。語音辨識還不能用（下載中或失敗）且在等待作答時，顯示可以打字的文字框；
  // 否則顯示即時逐字稿（聆聽中時標題旁有麥克風音量條）。文字內容由 paintTx() 填入。
  function transcriptBox(title) {
    return STT.status !== "ready" && (ANS.mode === "listening" || ANS.mode === "idle")
      ? `<textarea id="typedAnswer" class="tx-type" rows="4" placeholder="${esc(t.typePh)}">${esc(ANS.typed)}</textarea>`
      : `<div class="tx" id="liveTx" aria-live="polite"><span class="tx-head"><span class="muted">${esc(title)}</span>${STT.on ? `<span class="mic-level" title="${esc(t.micLevel)}" aria-hidden="true"><i id="micLvl"></i></span>` : ""}</span><span id="txText"></span></div>`;
  }
  // 題目下方的作答卡片：即時逐字稿（或打字框），以及依目前步驟顯示的按鈕。
  function answerBlock() {
    const ses = state.session;
    // 練習已結束（而且結束語已說完）：顯示結束訊息和「看回饋報告」按鈕
    if (ses && ses.done && ANS.mode !== "speaking") {
      return `<div class="tx"><b>${esc(route() === "present" ? t.presEnd : t.ended)}</b></div>
        <div class="acts"><a class="btn primary" href="#report">${esc(t.toReport)}</a></div>`;
    }
    const listening = ANS.mode === "listening";
    const tx = transcriptBox(t.liveTx);
    // 主要按鈕依狀態變化：思考中（停用）/ 說話中（停用）/ 聆聽中 →「完成作答」/ 其他 →「開始作答」
    const btn = ANS.mode === "thinking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansThinking)}</button>`
      : ANS.mode === "speaking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansSpeaking)}</button>`
      : listening ? `<button type="button" class="btn dark" data-action="ansDone"><span class="rec-dot"></span>${esc(t.ansDone)}</button>`
      : `<button type="button" class="btn dark" data-action="ansStart"><span class="rec-dot"></span>${esc(t.ansStart)}</button>`;
    // 逐字稿 + 狀態提示列 + 按鈕列（另外有「再唸一次題目」按鈕，思考中時停用）
    return `${tx}
      <p class="note tx-note" id="txNote" role="status"></p>
      <div class="acts">${btn}<button type="button" class="btn" data-action="speak"${ANS.mode === "thinking" ? " disabled" : ""}>${esc(t.repeat)}</button></div>`;
  }

  // 更新即時逐字稿和狀態提示列。一秒會更新很多次，所以只改這兩個元素的內容，不重畫整頁。
  function paintTx() {
    const el = $("txText"), note = $("txNote");
    // 狀態提示：優先顯示 ANS.note；否則依語音辨識狀態顯示下載進度 / 無法使用 / 聆聽中的說明
    if (note) {
      note.textContent = ANS.note
        || (STT.status === "loading" ? t.sttLoading.replace("{p}", STT.pct)
        : STT.status === "fail" ? t.sttFail
        : ANS.mode === "listening" ? t.ansListening : "");
    }
    if (!el) return;
    // 已確定的句子和辨識中的句子（都先整理成小寫英文、繁體中文）
    const finals = STT.finals.map(tidyText).filter(Boolean);
    const partial = STT.partial ? tidyText(STT.partial) : "";
    // 還沒有任何文字：聆聽中顯示「…」，否則顯示說明
    if (!finals.length && !partial) { el.className = "muted"; el.textContent = ANS.mode === "listening" ? "…" : t.txIdle; return; }
    // 先放已確定的句子，辨識中的句子另外包在 tx-partial 的 <span> 裡（CSS 讓它看起來比較淡）
    el.className = "";
    el.textContent = finals.join(practiceLang() === "en" ? ". " : "，") + (finals.length && partial ? (practiceLang() === "en" ? ". " : "，") : "");
    if (partial) { const sp = document.createElement("span"); sp.className = "tx-partial"; sp.textContent = partial; el.appendChild(sp); }
  }

  // ==================== 22. 文字轉語音（瀏覽器內建，免費，不需要 API 金鑰）====================
  // 面試官說話時，頭像會播放「說話」的嘴巴動畫。
  // 會挑選瀏覽器裡最自然的聲音。Edge 瀏覽器內建免費的神經網路語音
  // （zh-TW 有 "Microsoft HsiaoChen Online (Natural)"），所以用 Edge 聽起來最好。
  // tts：瀏覽器的語音合成功能（不支援的瀏覽器是 null）
  const tts = window.speechSynthesis || null;
  // 瀏覽器可用的聲音清單
  let voices = [];
  // 讀取（或重新讀取）瀏覽器的聲音清單
  const loadVoices = () => { voices = tts ? tts.getVoices() : []; };
  // 聲音清單變動時（例如載入完成）重新讀取
  if (tts) { loadVoices(); tts.addEventListener("voiceschanged", loadVoices); }
  // Chrome 是非同步載入聲音清單的；第一次使用時最多等 1 秒讓清單載入。
  const voicesReady = () => voices.length ? Promise.resolve() : new Promise((res) => {
    const to = setTimeout(res, 1000);
    tts.addEventListener("voiceschanged", () => { clearTimeout(to); loadVoices(); res(); }, { once: true });
  });

  // 依語言幫每個可用的聲音打分數，挑出分數最高的聲音；都不合適時回傳 null（交給瀏覽器預設）。
  function pickVoice(lang) {
    // 一律優先台灣華語：地區比音質重要。
    // 刻意排除 zh-HK（那些聲音說的是粵語）；zh-CN 是帶大陸口音的普通話，當作最後選擇。
    const want = lang === "en" ? ["en-US", "en-GB", "en"] : ["zh-TW", "zh-CN", "zh"];
    // 把語言代碼統一成小寫、用「-」連接（有些系統寫成 zh_TW）
    const norm = (v) => v.lang.replace("_", "-").toLowerCase();
    // 幫一個聲音打分數（越高越好，-1 = 不能用）
    const score = (v) => {
      // 這個聲音的語言排在 want 的第幾個；不在清單裡，或是粵語，就給 -1（不考慮）
      const i = want.findIndex((w) => norm(v).startsWith(w.toLowerCase()));
      if (i < 0 || (lang !== "en" && /^zh-(hk|yue)/.test(norm(v)))) return -1;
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
    voices.forEach((v) => { const s = score(v); if (s > bestScore) { best = v; bestScore = s; } });
    return best;
  }

  // 把文字切成一句一句（每段最多 max 個字），長文字才不會被截斷（Chrome 單次朗讀超過約 15 秒就會停掉）。
  // 60 個字大約是 12 秒的中文語音。
  function chunks(text, max = 60) {
    // 先依句號、問號、驚嘆號、分號或換行切成句子
    const parts = text.match(/[^。！？!?；;\n]+[。！？!?；;]*|\n+/g) || [text];
    const out = [];
    parts.forEach((p) => {
      p = p.trim();
      if (!p) return;
      // 短句盡量和前一段合併（不超過 max 字），減少停頓；單句太長就硬切成每 max 字一段
      const last = out[out.length - 1];
      if (last && last.length + p.length <= max) out[out.length - 1] = last + " " + p;
      else for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max));
    });
    return out;
  }

  // speak(text, lang)：把文字唸出來；面試的一問一答流程（sayThenListen）每次都會用它唸出新題目或回應。
  // 回傳一個 Promise，唸完（或被停止）時完成，所以可以用 await 等它唸完。
  // speakRun：第幾次朗讀的編號，用來判斷某次朗讀是否已經被新的朗讀取代
  let speakRun = 0;
  async function speak(text = currentQuestion().text, lang = state.lang) {
    // 瀏覽器不支援語音合成：直接結束
    if (!tts) return;
    const run = ++speakRun;          // 新的呼叫會取代這一次
    // 停掉正在唸的內容
    tts.cancel();
    await voicesReady();
    // 等待聲音清單期間又有新的朗讀：這次就不唸了
    if (run !== speakRun) return;
    const voice = pickVoice(lang);
    const parts = chunks(text);
    return new Promise((resolve) => {
      // 有些瀏覽器永遠不會發出「唸完」事件（沒有安裝語音、分頁在背景）：等一段寬鬆的時間後就放棄，
      // 讓麥克風仍然能打開。每個字約 0.35 秒，連很慢的中文語速也夠用。
      const guard = setTimeout(() => done(), 5000 + text.length * 350);
      // 唸完：取消保險計時器、停止嘴巴動畫（如果還是最新的一次）、完成 Promise
      const done = () => { clearTimeout(guard); if (run === speakRun) setTalking(false); resolve(); };
      // 每一段建立一個「朗讀內容」（utterance），依序排進瀏覽器的朗讀佇列
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p);
        // 沒找到合適的聲音時，至少告訴瀏覽器用哪種語言
        u.lang = voice ? voice.lang : (lang === "en" ? "en-US" : "zh-TW");
        if (voice) u.voice = voice;
        const vc = IV_VOICE[ivId()] || [1, 1];   // 每位面試官固定使用同樣的音高和語速
        u.pitch = vc[0]; u.rate = vc[1];
        // 第一段開始唸時，面試官開始動嘴巴
        if (i === 0) u.onstart = () => { if (run === speakRun) setTalking(true); };
        // cancel() 會比較晚才對舊的朗讀內容發出 "end" / "error" 事件，所以舊一輪的事件要忽略（done 裡有檢查 run）
        // 最後一段唸完才算全部唸完
        if (i === parts.length - 1) u.onend = done;
        // 出錯：如果是被中斷或取消（例如換題），只完成 Promise；其他錯誤就當作唸完
        u.onerror = (e) => { if (e.error !== "interrupted" && e.error !== "canceled") done(); else resolve(); };
        tts.speak(u);
      });
    });
  }
  // 立刻停止說話：讓編號前進（舊的朗讀失效）、取消朗讀、停止嘴巴動畫
  function stopSpeaking() {
    speakRun++;
    if (tts) tts.cancel();
    setTalking(false);
  }
  window.coachSpeak = speak;   // 方便在瀏覽器主控台測試：coachSpeak("你好")

  // ==================== 23. 事件處理 ====================
  // 整個網頁只綁一個 click 監聽器（事件委派）：按鈕用 data-action 屬性標明要做什麼，
  // 這樣 render() 重畫畫面後，新的按鈕也不需要重新綁定。
  document.addEventListener("click", (e) => {
    // 語言切換按鈕：換語言、存起來、重畫
    const langBtn = e.target.closest("[data-lang]");
    if (langBtn) {
      state.lang = langBtn.dataset.lang;
      t = I18N[state.lang];
      saveLang(state.lang);
      render();
      return;
    }
    // 找到被點的元素（或它的上層）中有 data-action 的那一個
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    // 依動作名稱分別處理：
    // mode 切換練習模式、cam 開關鏡頭、music 播放放鬆音樂
    if (a === "mode") { if (state.mode !== el.dataset.value) { state.mode = el.dataset.value; render(); } }
    else if (a === "cam") toggleCamera();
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
    else if (a === "speak") sayThenListen(route() === "present" && PRES.warm === "ask" ? t.warmAskP : currentQuestion().text);
    else if (a === "ansStart") startListening();
    else if (a === "ansDone") submitAnswer();
    else if (a === "start") startInterview(el);
    // 設定頁的分段選擇（練習語言、報告後提問數）：存值，並只更新同一組按鈕的選取狀態（不重畫整頁）
    else if (a === "speakLang" || a === "qcount") {
      state.form[a] = a === "qcount" ? Number(el.dataset.value) : el.dataset.value;
      el.parentElement.querySelectorAll("[role=radio]").forEach((b) => b.setAttribute("aria-checked", b === el));
    }
    // pick 點「上傳檔案」→ 觸發隱藏的檔案選擇框；unfile 移除檔案；aiRetry 重新產生 AI 回饋（清掉舊結果後重畫）
    else if (a === "pick") { const inp = $(el.dataset.value + "File"); if (inp) inp.click(); }
    else if (a === "unfile") removeUpload(el.dataset.value);
    else if (a === "aiRetry") { if (state.session) { state.session.report = null; state.session.reportTries = 0; } render(); }
  });

  // 用「上傳檔案」按鈕選好檔案時（隱藏的 input 有 data-upload 屬性，值是 "jd" 或 "resume"）
  document.addEventListener("change", (e) => {
    const key = e.target.dataset && e.target.dataset.upload;
    if (!key) return;
    const file = e.target.files[0];
    e.target.value = "";  // 清空，讓使用者可以再選同一個檔案
    handleUpload(key, file);
  });

  // 把檔案拖曳到職缺說明／履歷文字框上（拖曳一般文字進去仍照常運作）
  // dropTarget：找出拖曳位置所在的可放置區域（有 data-drop 的文字框，或 data-drop-card 卡片）
  const dropTarget = (e) => (e.target.closest ? e.target.closest("textarea[data-drop], [data-drop-card]") : null);
  // 拖曳經過：允許放下（preventDefault），並加上 dragging 樣式提示使用者；離開時拿掉樣式
  document.addEventListener("dragover", (e) => {
    const ta = dropTarget(e);
    if (ta) { e.preventDefault(); ta.classList.add("dragging"); }
  });
  document.addEventListener("dragleave", (e) => { const ta = dropTarget(e); if (ta) ta.classList.remove("dragging"); });
  // 放下：如果拖進來的是檔案，就阻止瀏覽器直接打開檔案，改成讀取文字放進文字框
  document.addEventListener("drop", (e) => {
    const ta = dropTarget(e);
    if (!ta) return;
    ta.classList.remove("dragging");
    // 拖進來的不是檔案（例如一段文字）：交給瀏覽器照常處理
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    handleUpload(ta.dataset.field || ta.dataset.key, e.dataTransfer.files[0]);
  });


  // 設定頁表單：使用者輸入時把值記到 state；換「應徵領域」時，直接替換職缺下拉選單的選項（不重畫整頁）。
  // 有 data-field 屬性的欄位才處理，屬性值就是欄位名稱。
  document.addEventListener("input", (e) => {
    const k = e.target.dataset && e.target.dataset.field;
    if (!k) return;
    // 換領域：職缺重設為第一個，並更新職缺選單
    if (k === "track") {
      state.form.track = Number(e.target.value);
      state.form.job = 0;
      const js = $("jobSel");
      if (js) js.innerHTML = jobOptions();
    } else if (k === "job") state.form.job = Number(e.target.value);
    // 音樂音量滑桿：即時調整音量（0–100 換成 0–1）
    else if (k === "volume") {
      state.volume = Number(e.target.value);
      if (coach) coach.setVolume(state.volume / 100);
    }
    // 放鬆音樂勾選框
    else if (k === "relax") state.form.relax = e.target.checked;
    // 其他文字欄位（履歷、職缺說明、課程主題）：存值；履歷／職缺說明要更新準備清單；有字數統計就更新字數
    else {
      state.form[k] = e.target.value;
      if (ATTACH[k]) refreshReady();
      const c = $(k + "Count");
      if (c) c.textContent = `${e.target.value.length} / ${e.target.maxLength}`;
    }
  });

  // 網址的 # 改變（點連結、上一頁／下一頁）時換頁
  window.addEventListener("hashchange", onRouteChange);
  // 啟動：網頁一打開就依目前網址畫出對應的頁面
  onRouteChange();
})();
