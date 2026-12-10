/* AI 臨場教練 — front end: camera analysis (heart rate, expression, face direction) and speech-to-text run in the browser;
   questions, follow-ups and feedback come from the AI via the Cloudflare Worker in worker/ */
(function () {
  "use strict";

  // ---------- text ----------
  const I18N = {
    zh: {
      brand: "AI 臨場教練", home: "首頁",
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
      title: "設定這次練習",
      lede: "選擇模式、貼上職缺與履歷，就可以開始。",
      step1: "1　選擇練習模式", interview: "模擬面試", interviewDesc: "AI 面試官依你的履歷出題，回答不夠具體會追問。",
      present: "課堂報告", presentDesc: "完整講完你的報告，AI 全程不打斷，結束後再提問。",
      step2: "2　練習內容", track: "應徵領域", job: "應徵職缺", otherJob: "其他（依職缺說明出題）",
      // Each track: [name, jobs]. Keep the same order and length in zh and en so the selection survives a language switch.
      tracks: [
        ["金融", ["投資銀行部暑期實習", "商業銀行儲備幹部實習", "投信研究部實習", "金融科技新創 BD 實習", "會計師事務所財務顧問實習"]],
        ["企管／顧問／行銷", ["管理顧問實習", "行銷企劃實習", "儲備幹部（MA）", "產品經理實習"]],
        ["軟體／資料", ["軟體工程實習", "資料分析實習", "機器學習工程實習", "前端工程實習"]],
        ["人資／使用者研究", ["人力資源實習", "使用者研究實習", "市場調查研究員", "社會企業專案助理"]],
        ["公共政策／國際組織", ["政策分析實習", "智庫研究助理", "國際組織實習", "公共事務實習"]],
        ["國際商務", ["跨國企業業務實習", "國際行銷實習", "供應鏈管理實習", "海外市場拓展實習"]]
      ],
      jd: "職缺說明（選填）", jdPh: "貼上職缺的工作內容、條件要求與加分條件。",
      jdHint: "貼了之後，AI 會挑出這個職缺最重視的能力來出題與評分；沒貼就依領域和職缺名稱出題。",
      modeLabel: "練習模式", modeShortI: "依履歷出題，回答不具體會追問", modeShortP: "完整講完報告，AI 再依內容提問",
      analysis: "分析項目", ready: "準備清單", readyCam: "鏡頭與麥克風：開始後會請你允許", readyPhones: "請戴耳機：放鬆音樂和面試官的聲音才不會被麥克風收進去", readyYes: "已提供", readyNo: "尚未提供",
      uploadFile: "上傳檔案", fileTypes: "PDF、Word（.docx）、TXT、MD・最大 10MB・也可以拖曳到上方；檔案的文字會放進文字框",
      fileSent: "已把檔案的文字放進上面的文字框，AI 讀的就是這段，可以再修改。", fileReading: "正在讀取檔案的文字…", errNoText: "讀不到這個檔案的文字（可能是掃描檔或圖片），請直接把文字貼上。", removeFile: "移除檔案",
      errType: "只支援 PDF、Word（.docx）、TXT、Markdown（.md）。舊版 .doc 請先另存成 .docx；圖片請改貼文字。", errBig: "檔案超過 10 MB。",
      resume: "你的履歷", resumePh: "貼上學歷、實習、社團、競賽經歷，面試官會從這裡挑題目深入追問。",
      course: "課程與報告主題", coursePh: "例：深度學習概論／期中專題報告", upload: "上傳簡報", uploadHint: "支援 .pptx、.pdf，AI 會參考投影片的文字提問", slidesReading: "正在讀取投影片的文字…", slidesRead: "{name}：已讀出 {n} 頁的文字，AI 提問時會參考", slidesFail: "讀不到這份簡報的文字（可能是圖片或掃描檔），AI 會只依你的口頭報告提問。",
      qcount: "報告後提問數", speakLang: "練習語言",
      step3: "3　分析項目", relaxOpt: "偵測到我很緊張時，提示我可以一邊回答、一邊播放依心率調整的音樂（需戴耳機）",
      privacy: "鏡頭畫面和聲音只在你的瀏覽器裡分析，不會上傳。送給 AI 的只有文字和數字：履歷、職缺說明、作答逐字稿，以及心率與表情的統計數字（用來出題、評分與調整音樂）。",
      startI: "開始模擬面試", startP: "開始報告練習", starting: "正在準備題目…", qLabel: "第 {n} 題",
      sensors: [["表情辨識", "自訓練 CNN"], ["臉部朝向", "MediaPipe 臉部偵測"], ["心率偵測", "rPPG，只用鏡頭"], ["語音辨識", "即時逐字稿、語速、贅字"]],
      on: "已開啟",
      end: "結束並看報告",
      steps: ["自我介紹", "應徵動機", "行為題", "專業知識", "履歷深入"],
      ivName: "AI 面試官", ivListen: "聆聽中", ivSpeak: "說話中",
      local: "影像只在本機分析", hrTag: "臉部區域：心率偵測", recording: "作答中", camOn: "開啟鏡頭", camOff: "關閉鏡頭", camFail: "無法開啟鏡頭，請檢查瀏覽器權限。",
      followTag: "第 3 題・追問", question: "你提到期限很趕，最後的結果是什麼？你怎麼知道這個做法有效？",
      liveTx: "即時逐字稿",
      stop: "停止作答", repeat: "再唸一次題目",
      alertTitle: "你好像有點緊張", alertBody: "你的表情和心率看起來比在等候室時緊繃。要不要一邊回答，一邊在背景播放依心率調整的音樂？",
      listen: "播放放鬆音樂", keepGoing: "不用了",
      alertBodyHr: "心率比在等候室時高出約 {pct}%。要不要一邊回答，一邊在背景播放音樂？音樂會依你的心率自動調整。",
      musicTitle: "閉環音樂播放中", musicBody: "音樂和雙耳節拍在背景播放，面試照常進行。每 5 秒依心率調整：心率偏高時放鬆，平穩後轉為專注。",
      musicMode: "模式", modeRelax: "放鬆", modeFocus: "專注", beat: "雙耳節拍", musicSrc: "音樂",
      musicSrcs: { connecting: "連線 AI 即時音樂中…", ai: "AI 即時生成（Lyria）", test: "測試音源", stems: "預先生成的 AI 音樂", library: "AI 音樂庫", offline: "程式合成音樂" },
      musicFail: "音樂無法播放，請再試一次。",
      restTitle: "等候室", restBody: "面試官馬上就來。請自然坐好、看著鏡頭、頭部不要動，正在量你平靜時的心率。",
      restLeft: "還剩 {n} 秒", restMore: "訊號還不夠，再量一下（最多 60 秒）", restFace: "找不到臉，請面向鏡頭", restSkip: "跳過，直接開始",
      warmTag: "暖身", warmAskI: "你好，我是今天的面試官。開始之前，先請問怎麼稱呼你？", warmReplyI: "好的，{name}你好，很高興認識你。我們開始吧。",
      warmReplyNoName: "好的，很高興認識你。我們開始吧。", warmAskP: "好，請問你們是第幾組？", warmReplyP: "好，第 {n} 組，請開始報告。", warmReplyPNo: "好，請開始報告。",
      prepTitle: "題目準備中", prepSub: "AI 正在依你的職缺和履歷出題；同時量 30 秒平靜心率，作為之後判斷緊張的基準。兩件都完成就會自動開始面試。",
      prepQ: "AI 出題", prepQWait: "出題中…", prepQDone: "已出好 {n} 題", prepQSample: "AI 暫時無法出題，先用 {n} 題範例題目",
      prepHr: "平靜心率（約 30 秒）", prepCam: "開啟鏡頭中…", prepHrDone: "完成・{b} bpm", prepHrNone: "沒有量到，面試中仍會即時顯示心率",
      prepStt: "語音辨識模型", prepSttWait: "下載中 {p}%（第一次約 200 MB）", prepSttDone: "已就緒", prepSttFail: "無法使用，面試時改用打字作答",
      prepTip: "請自然坐好、臉在畫面中、頭部不要動，慢慢呼吸。", prepSkip: "跳過心率量測", prepBack: "返回設定", prepWaitQ: "心率量好了，題目還在準備，好了會自動開始。",
      hrRest: "量測中", hrCalm: "bpm・平靜時 {b}", hrWeak: "訊號不足，請靠近鏡頭、光線充足", hrNoBase: "bpm・沒有量到平靜心率",
      musicElapsed: "已播放", volume: "音量", stopMusic: "停止音樂",
      liveTitle: "即時分析", tension: "綜合緊張程度", high: "偏高", tensionNote: "綜合表情與心率，和你在等候室時的狀態比較",
      metrics: [["臉部朝向", "—", "臉正對鏡頭的時間", 0], ["表情", "—", "表情辨識 CNN", 0], ["心率", "—", "bpm", 0], ["語速", "—", "開始說話後計算", 0]],
      expr: { loading: "載入表情模型中…", fail: "表情模型載入失敗", noFace: "找不到臉，請面向鏡頭", warm: "暖身中，建立基準", levels: ["放鬆", "略緊繃", "緊繃"],
        names: { angry: "生氣", disgust: "厭惡", fear: "害怕", happy: "開心", neutral: "中性", sad: "難過", surprise: "驚訝", contempt: "輕蔑" } },
      presentSub: "課堂報告模式",
      phase1: "報告中", phase2: "AI 提問",
      slideNo: "投影片 4 / 12", slideTitle: "系統架構：哪些是我們自己訓練的模型", slideBody: "表情辨識與語音情緒兩個 CNN 自行訓練，Gemini、Whisper、MediaPipe 則串接現成模型。",
      prev: "上一張", next: "下一張", elapsed: "已報告", suggest: "建議 8 分鐘",
      listenTitle: "AI 正在聆聽，不會打斷你", listenBody: "請把報告完整講完。AI 會記下你講的內容（有上傳投影片也會參考），結束後再提問。",
      done: "我講完了，開始提問", qaTitle: "AI 根據你的報告提出 3 個問題", redo: "重新報告", answerBtn: "開始回答",
      qa: [["問題 1", "你們這份報告最核心的結論是什麼？支持它的證據是什麼？"], ["問題 2", "你們的資料或案例是怎麼挑選的？可能有什麼偏誤？"], ["問題 3", "如果再多一個月，你們會怎麼改進這份研究？"], ["問題 4", "這個結果可以推廣到其他情境嗎？有什麼限制？"]],
      pMetrics: [["眼神接觸", "—"], ["表情", "—"], ["語速", "—"], ["心率", "—"]],
      pNote: "眼神接觸以臉是否正對鏡頭估計；語速來自即時逐字稿。",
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
      perQ: "逐題回饋", good: "做得好的地方", fix: "可以改進", youSaid: "你說的原句", better: "改進版本參考",
      fillNote: "〔請填入〕的部分請換成你自己的真實經驗，系統不會替你編造數字。",
      qs: [
        ["第 1 題・自我介紹", "自我介紹", "7.8", "請簡單自我介紹。", "開場先講學校科系與想應徵的方向，條理清楚，時間控制得宜。", "我平常也滿喜歡投資的", "「喜歡投資」太籠統，可以換成一段具體經驗，讓面試官記得你。", "我在大二開始〔請填入：具體的投資或研究經驗〕，這讓我對〔請填入：產業或主題〕特別感興趣。", ["結構清楚", "可再具體"]],
        ["第 2 題・應徵動機", "為什麼選投資銀行", "7.2", "為什麼想走投資銀行？為什麼是我們？", "有提到喜歡高強度的團隊工作，也連結到過去的社團經驗。", "因為貴公司很有名", "沒有說明你對這間公司做過什麼研究，理由太容易套用到任何公司。", "我注意到貴公司近年在〔請填入：具體交易或業務〕的表現，這和我在〔請填入：經歷〕培養的能力相符。", ["缺少公司研究"]],
        ["第 3 題・行為題（追問 1 次）", "期限壓力下完成任務", "6.6", "分享一次你在很緊的期限下完成任務的經驗。", "情境交代清楚，也說明了你如何把工作拆成三個部分分工，行動描述具體。", "最後大家都覺得做得還不錯", "結果太模糊。面試官想知道具體成果：有沒有準時交件？品質如何被肯定？被追問後仍沒有補上數字。", "我們最後提前〔請填入：提前幾小時〕完成，報告拿到〔請填入：成績或評價〕。這次之後，我養成在期限前先排出檢查時間的習慣。", ["STAR：缺少結果（R）", "語速偏快", "心率高峰"]],
        ["第 4 題・財金專業", "三表連動", "7.5", "折舊增加 10 元，三張財務報表會怎麼變？", "正確說出淨利下降與現金流量表加回折舊，觀念正確。", "現金應該也會減少吧", "忽略了稅盾效果：折舊增加會讓所得稅減少，現金其實是增加的。", "淨利減少〔稅後金額〕，但折舊是非現金費用要加回，加上稅盾，現金反而增加〔折舊 × 稅率〕。", ["觀念大致正確", "漏掉稅盾"]],
        ["第 5 題・履歷深入", "個案競賽的貢獻", "7.9", "你在個案競賽中的具體貢獻是什麼？", "清楚說出自己負責財務模型，以及團隊最後的名次。", "我主要是幫忙做一些分析", "「幫忙」會讓貢獻聽起來很小，可以直接說明你負責的部分與成果。", "我負責建立〔請填入：模型或分析名稱〕，找出〔請填入：關鍵發現〕，成為我們提案的核心論點。", ["有成果", "用詞可更主動"]]
      ],
      levelNames: ["低", "中", "偏高"], paceUnit: "字/分", paceNames: ["偏慢", "適中", "偏快"], eyeSub: "臉正對鏡頭的時間", paceSub: "這一題的語速",
      stEye: "臉正對鏡頭", stEyeSub: "臉正對鏡頭的時間（估計）", stPace: "平均語速", stFill: "贅字", stFillSub: "最多：{w}", stNoSpeech: "沒有作答紀錄",
      presHint: "請在另一個視窗播放簡報，這裡會即時把你講的話轉成文字；講完後教授會依內容提問。", presTx: "報告逐字稿",
      presDone: "我講完了，開始提問", presMaking: "教授正在看你的報告內容出題…", qaTitleN: "教授根據你的報告提出 {n} 個問題", presNoTalk: "還沒有聽到報告內容，請先講一段再結束。",
      presEnd: "問題就到這裡，謝謝你的報告。", profName: "AI 教授",
      ansStart: "開始作答", ansDone: "完成作答", ansThinking: "面試官思考中…", ansSpeaking: "面試官說話中…",
      ansListening: "聆聽中：說完請按「完成作答」", ansEmpty: "沒有聽到回答，請再說一次。", txIdle: "面試官唸完題目後會開始聆聽，你說的話會即時出現在這裡。",
      sttLoading: "語音辨識模型下載中 {p}%（第一次約 200 MB，之後瀏覽器會記住）。下載完成前可以先打字作答。", sttFail: "語音辨識無法使用，請直接打字作答。", micLevel: "麥克風音量", typePh: "在這裡輸入你的回答",
      micFail: "無法使用麥克風，請檢查瀏覽器權限；也可以直接打字作答。", followLabel: "第 {n} 題・追問",
      ivEnd: "今天的面試就到這裡，謝謝你。", ended: "面試結束，辛苦了！", toReport: "看回饋報告",
      aiLoading: "AI 正在依你的回答評分、寫逐題回饋，大約 10 到 30 秒…", aiFail: "AI 回饋暫時無法產生（{r}），可能是 AI 服務太忙。請等幾秒再按「重新產生」。", aiRetry: "重新產生",
      realNoteAi: "心率、表情與音樂是這次練習的實際量測；總分與逐題回饋由 AI 依你的回答產生。", shortNoteAi: "這次練習不到 30 秒，心率與表情的資料不夠畫圖；總分與逐題回饋由 AI 依你的回答產生。", fuOnce: "・追問 1 次", noAnswers: "這次沒有作答紀錄，所以沒有逐題回饋。", noAnsHead: "這次沒有回答任何題目，所以沒有總分。至少回答一題，AI 才會依你的回答評分並給建議。", noChart: "這次練習不到 30 秒，心率與表情的資料不夠畫成圖。",
      reportSubI: "模擬面試", reportSubP: "課堂報告", sep: "・",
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
      demo: "影像與聲音只在這台裝置分析；題目、追問與回饋由 AI 產生，僅供練習參考。"
    },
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

  // ---------- state ----------
  const state = {
    lang: loadLang(),
    mode: "interview",
    panel: "none",        // alert | music | none
    phase: "talk",        // talk | qa
    sel: 2,
    volume: 60,           // closed-loop music volume 0–100 (the teammate's default master volume is 0.6)
    session: null,        // { id, questions: [{ id, stage, text }], idx, mock } from /api/start; null = sample question
    // Setup form values, kept here so re-rendering (mode / language switch) doesn't wipe what the user typed.
    // These are what the backend /api/start call will need.
    form: { track: 0, job: 0, jd: "", resume: "", speakLang: "", qcount: 3, relax: true, course: "" },  // speakLang "" = follow UI language (questions); the report follows the UI language
    files: { jd: null, resume: null },  // { name, size, text } of an uploaded file whose text was added to the box
    slides: null,                       // { name, pages, text } read from the uploaded slides (presentation mode)
    camStream: null,
    camError: false
  };
  let t = I18N[state.lang];
  let timerId = null, seconds = 0;
  let musicTick = 0, musicSec = 0;

  function loadLang() {
    try { return localStorage.getItem("coach-lang") === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }
  function saveLang(v) { try { localStorage.setItem("coach-lang", v); } catch (e) { /* ignore */ } }
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const route = () => (location.hash.replace("#", "").split("?")[0] || "intro");
  const fmt = (s) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

  // ---------- shared pieces ----------
  const faceSvg = (small) => `
    <svg width="${small ? 110 : 220}" height="${small ? 130 : 260}" viewBox="0 0 220 260" fill="none" aria-hidden="true">
      <ellipse cx="110" cy="118" rx="70" ry="90" stroke="#6E6A9E" stroke-width="${small ? 3 : 2}" stroke-dasharray="4 6"/>
      <circle cx="84" cy="104" r="6" stroke="#C4B5FD" stroke-width="2"/><circle cx="136" cy="104" r="6" stroke="#C4B5FD" stroke-width="2"/>
      <circle cx="84" cy="104" r="2" fill="#C4B5FD"/><circle cx="136" cy="104" r="2" fill="#C4B5FD"/>
      <path d="M92 160c10 8 26 8 36 0" stroke="#6E6A9E" stroke-width="2" stroke-linecap="round"/>
      ${small ? "" : '<rect x="70" y="58" width="80" height="22" rx="4" stroke="#E0A458" stroke-width="2"/>'}
    </svg>`;

  function camBlock(small, noRec) {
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

  // ---------- AI interviewer: pre-generated expression images stacked on top of each other ----------
  // interviewers/<id>/ holds neutral / talk / blink / smile / read / glance (made once with Agnes img2img and
  // checked by hand; nothing is generated while practising). interviewers/index.json lists what exists.
  // neutral stays at the bottom; one other expression at a time is shown on top of it:
  //   speaking -> mouth flaps between talk and neutral; idle -> blinks every 3.5-7 s; now and then a look down at
  //   the resume (while the user answers) or at the laptop; smile after a good answer.
  // One interviewer per field; the professor asks the questions in presentation mode. Each has a fixed voice.
  const IV_DIR = "interviewers/";
  const IV_IDS = ["finance", "business", "software", "hr", "policy", "intl"];
  const IV_VOICE = { finance: [0.88, 1.0], business: [0.92, 1.06], software: [0.9, 1.0], hr: [0.95, 0.94], policy: [0.87, 0.94], intl: [0.93, 1.06], professor: [0.9, 0.96] };
  const IVS = { list: null, face: "neutral", flap: 0, nextBlink: 0, nextLook: 0, lookUntil: 0, smileUntil: 0 };
  let ivTalking = false;
  fetch(IV_DIR + "index.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
    .then((j) => { IVS.list = j || {}; if (route() === "interview" || route() === "present") render(); });
  const ivId = () => (route() === "present" ? "professor" : IV_IDS[state.form.track] || "finance");
  const ivHas = (e) => !!(IVS.list && IVS.list[ivId()] && IVS.list[ivId()].includes(e + ".png"));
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
  function ivShow(e) {
    IVS.face = e;
    document.querySelectorAll("#iv .iv-face").forEach((img) => img.classList.toggle("on", img.dataset.e === e && e !== "neutral"));
  }
  const ivBase = () => (performance.now() < IVS.smileUntil && ivHas("smile") ? "smile" : "neutral");
  function setTalking(on) {
    ivTalking = on;
    clearTimeout(IVS.flap);
    const box = $("iv");
    if (box) { box.classList.toggle("talking", on); $("ivState").textContent = on ? t.ivSpeak : t.ivListen; }
    if (!on) { ivShow(ivBase()); return; }
    IVS.lookUntil = 0;
    const flap = () => {   // mouth open / closed at a speech-like, slightly irregular rhythm
      if (!ivTalking) return;
      if (ivHas("talk")) ivShow(IVS.face === "talk" || Math.random() < 0.15 ? ivBase() : "talk");
      IVS.flap = setTimeout(flap, 110 + Math.random() * 120);
    };
    flap();
  }
  setInterval(() => {   // blinks and looks while not speaking
    if (!$("iv") || ivTalking) return;
    const now = performance.now();
    if (IVS.lookUntil) { if (now >= IVS.lookUntil) { IVS.lookUntil = 0; ivShow(ivBase()); } return; }
    if (now >= IVS.nextBlink) {
      IVS.nextBlink = now + 3500 + Math.random() * 3500;
      if (ivHas("blink")) { ivShow("blink"); setTimeout(() => { if (!ivTalking && IVS.face === "blink") ivShow(ivBase()); }, 180); }
      return;
    }
    if (now >= IVS.nextLook) {
      IVS.nextLook = now + 9000 + Math.random() * 9000;
      const e = ANS.mode === "listening" ? "read" : "glance";
      if (ivHas(e)) { ivShow(e); IVS.lookUntil = now + 1400 + Math.random() * 1200; }
      return;
    }
    if (IVS.face !== "blink" && IVS.face !== ivBase()) ivShow(ivBase());
  }, 250);
  // error events don't bubble, so listen in the capture phase
  document.addEventListener("error", (e) => {
    if (e.target.classList && e.target.classList.contains("iv-media")) e.target.classList.add("missing");
  }, true);

  // ---------- interview questions from the backend ----------
  // The question on screen comes from /api/start when a backend is available (the Cloudflare Worker
  // in worker/). Without one (local preview, or before Cloudflare is set up) the sample question is used,
  // so the page always works.
  function currentQuestion() {
    const ses = state.session;
    if (ses && ses.warm === "ask") return { tag: t.warmTag, text: t.warmAskI, stage: 0 };   // "what should I call you?"
    const q = ses && ses.questions[Math.min(ses.idx, ses.questions.length - 1)];
    if (!q) return { tag: t.followTag, text: t.question, stage: 3 };
    const stage = q.stage || ses.idx + 1;
    if (ses.follow) return { tag: t.followLabel.replace("{n}", stage), text: ses.follow, stage };
    return { tag: t.qLabel.replace("{n}", stage), text: q.text, stage };
  }
  // Language the interview is held in (questions, speech recognition, report)
  const practiceLang = () => state.form.speakLang || state.lang;
  // Interview state per session: idx = main question, follow = follow-up text being answered, used = follow-ups used,
  // answers = [{ question_id, question, transcript }] for the report.
  function newSession(data) {
    return { id: data.session_id || "", questions: data.questions, idx: 0, mock: !!data.mock,
      follow: null, used: 0, answers: [], done: false, report: null, warm: "ask", name: "" };
  }
  // Without the backend (or opening #interview directly) the sample questions are used, so answering still works.
  function ensureSession() {
    if (state.session) return;
    state.session = newSession({ mock: true, questions: I18N[practiceLang()].qs.map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[3] })) });
  }

  // "Start mock interview" opens the preparation page (#prep): the AI writes the questions while the camera measures
  // about 30 s of resting heart rate and the speech model downloads. The interview starts when questions and
  // heart rate are both done, and does not measure the resting heart rate again.
  const PREP = { q: "idle", n: 0, sample: false, restDone: false, handoff: false };
  function startInterview() {
    state.session = null;
    PREP.q = "idle";
    if (route() === "prep") onRouteChange(); else location.hash = "#prep";
  }
  async function fetchQuestions() {
    if (PREP.q !== "idle") return;
    PREP.q = "loading";
    state.session = null;
    let data = null;
    try {
      const res = await fetch("api/start", { method: "POST", body: buildStartForm(), signal: AbortSignal.timeout(60000) });
      if (res.ok) data = await res.json();
    } catch (e) { /* no backend on this host: sample questions below */ }
    if (data && Array.isArray(data.questions) && data.questions.length) state.session = newSession(data);
    ensureSession();
    PREP.sample = !data || !!data.mock || !!data.ai_error;
    PREP.n = state.session.questions.length;
    PREP.q = "done";
    paintPrep();
    prepMaybeGo();
  }
  // Ask for the microphone here, so the browser's permission prompt does not interrupt the first answer.
  // The stream is closed right away; the answer opens its own.
  function askMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then((s) => s.getTracks().forEach((tr) => tr.stop()))
      .catch(() => { /* refused: the interview falls back to typing */ });
  }
  function prepMaybeGo() {
    if (route() !== "prep" || PREP.q !== "done" || !PREP.restDone || PREP.handoff) return;
    PREP.handoff = true;   // the interview page takes the camera and the resting heart rate from here
    location.hash = "#interview";
  }
  function paintPrep() {
    const q = $("prepQ"), hr = $("prepHr"), st = $("prepStt");
    if (!q) return;
    const set = (el, text, done, off) => {
      el.textContent = text;
      const step = el.closest(".prep-step");
      step.classList.toggle("done", !!done);
      step.classList.toggle("off", !!off);   // unavailable: stop the spinner
    };
    set(q, PREP.q !== "done" ? t.prepQWait : (PREP.sample ? t.prepQSample : t.prepQDone).replace("{n}", PREP.n), PREP.q === "done");
    set(hr, PREP.restDone ? (HR.baseline ? t.prepHrDone.replace("{b}", Math.round(HR.baseline)) : t.prepHrNone)
      : HR.status === "rest" ? t.hrRest : t.prepCam, PREP.restDone);
    set(st, STT.status === "ready" ? t.prepSttDone : STT.status === "fail" ? t.prepSttFail : t.prepSttWait.replace("{p}", STT.pct), STT.status === "ready", STT.status === "fail");
    const note = $("prepNote");
    if (note) note.textContent = PREP.restDone && PREP.q !== "done" ? t.prepWaitQ : t.prepTip;
    const ring = $("restRing"), sec = $("restSec"), left = $("restLeft");
    if (ring && HR.status !== "rest") {   // during the measurement paintRest() drives the ring
      ring.style.strokeDashoffset = PREP.restDone ? 0 : 100;
      const bpm = PREP.restDone && HR.baseline ? Math.round(HR.baseline) : null;
      sec.innerHTML = bpm ? `${bpm}<small>bpm</small>` : PREP.restDone ? "✓" : "…";
      left.textContent = PREP.restDone ? (bpm ? t.prepHrDone.replace("{b}", bpm) : t.prepHrNone) : t.prepCam;
    }
  }
  setInterval(() => { if (route() === "prep") { paintPrep(); paintRest(); } }, 500);

  // Layout: the camera preview sits at the top, right under the title, with the countdown beside it. The webcam is at
  // the top of the screen, so looking up here keeps the face level (looking down hurts the forehead heart-rate signal
  // and the expression reading). The tip and the checklist come below.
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

  // ---------- views ----------
  // Landing page: dark hero (midnight + purple glow) with three floating preview cards
  // taken from the sample report. The hero always stays dark, in light and dark mode.
  const sparkIcon = `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="M12 2c.5 4.6 2.9 7.3 8 8-5.1.7-7.5 3.4-8 8-.5-4.6-2.9-7.3-8-8 5.1-.7 7.5-3.4 8-8z"/></svg>`;

  // Nervousness sparkline for the right card (same sample data as the report)
  function heroCurve() {
    const d = SERIES.tension, w = 100, h = 40;
    const line = d.map((v, i) => (i ? "L" : "M") + ((i / (d.length - 1)) * w).toFixed(1) + " " + (h - (v / 100) * h).toFixed(1)).join("");
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="hc-area" d="${line}L${w} ${h}L0 ${h}Z"/><path class="hc-line" d="${line}"/></svg>`;
  }

  const FEAT_ICONS = ["people", "screen", "chart", "music", "globe"];
  const featCard = (i, side, extra = "") => {
    const f = t.introFeat[i];
    return `<div class="card reveal ${side} ${extra}"><span class="feat-ic">${icon(FEAT_ICONS[i], 22)}</span><b>${esc(f[0])}</b><p class="note">${esc(f[1])}</p></div>`;
  };

  // Slide the feature cards in once when they scroll into view; the browser does the watching.
  let revealObs = null;
  function watchReveal() {
    if (revealObs) revealObs.disconnect();
    const els = document.querySelectorAll(".reveal:not(.in)");
    if (!("IntersectionObserver" in window)) { els.forEach((el) => el.classList.add("in")); return; }
    revealObs = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); revealObs.unobserve(en.target); } });
    }, { threshold: 0.15, rootMargin: "0px 0px -8% 0px" });
    els.forEach((el) => revealObs.observe(el));
  }

  // Scroll-linked hero motion. Browsers with CSS scroll timelines do it all in CSS (style.css);
  // this fallback only runs without them, and sets each element's own translate/rotate/scale
  // (not a variable on the parent, which would restyle every child each frame).
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const nativeScrollMotion = !!(window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()"));
  let heroTick = false;
  function updateHero() {
    heroTick = false;
    if (nativeScrollMotion || reduceMotion.matches) return;
    const hx = document.querySelector(".hx");
    if (!hx) return;
    const p = Math.min(1, Math.max(0, window.scrollY / (window.innerHeight * 0.6)));
    const set = (sel, tr, rot, sc) => {
      const el = hx.querySelector(sel);
      if (!el) return;
      el.style.translate = tr;
      if (rot !== undefined) el.style.rotate = rot;
      if (sc !== undefined) el.style.scale = sc;
    };
    const inner = hx.querySelector(".hx-inner");
    if (inner) { inner.style.translate = `0 ${-70 * p}px`; inner.style.opacity = String(1 - p); }
    set(".hc-score", `0 ${-70 * p}px`, undefined, String(1 + 0.06 * p));
    set(".hc-bars", `${-60 * p}px ${6 - 40 * p}px`, `${-2 - 3 * p}deg`);
    set(".hc-curve", `${60 * p}px ${6 - 40 * p}px`, `${2 + 3 * p}deg`);
  }
  window.addEventListener("scroll", () => {
    if (!nativeScrollMotion && !heroTick && route() === "intro") { heroTick = true; requestAnimationFrame(updateHero); }
  }, { passive: true });

  function viewIntro() {
    const score = 7.4;   // the landing-page preview card: the same numbers as the sample report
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

  // ---------- file attachments (job description / resume / slides) ----------
  // The AI only reads text, so files are turned into text here in the browser: PDF with pdf.js (loaded from a CDN
  // on first use), Word .docx and PowerPoint .pptx by unzipping their XML, and plain text as is. For the resume and
  // job description the text is put into the text box, so the user sees (and can edit) exactly what the AI reads.
  const ACCEPT = [".pdf", ".docx", ".txt", ".md"];
  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
  let pdfjs = null;
  async function pdfPages(file) {
    if (!pdfjs) {
      pdfjs = await import(PDFJS + "build/pdf.min.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "build/pdf.worker.min.mjs";
    }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: PDFJS + "cmaps/", cMapPacked: true, isEvalSupported: false }).promise;
    const pages = [];
    for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      pages.push(c.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join(""));
    }
    doc.destroy();
    return pages;
  }
  // A .docx / .pptx file is a zip archive: returns [{ name, xml }] for the entries whose name passes `want`.
  async function zipEntries(buf, want) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf), out = [];
    let eocd = -1;   // end of central directory record
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return out;
    let p = dv.getUint32(eocd + 16, true);
    for (let k = dv.getUint16(eocd + 10, true); k > 0 && p + 46 <= u8.length; k--) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      if (want(name) && (method === 0 || method === 8)) {
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = u8.subarray(start, start + size);
        const xml = method === 0 ? new TextDecoder().decode(data)
          : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
        out.push({ name, xml });
      }
      p += 46 + nlen + elen + clen;
    }
    return out;
  }
  const xmlText = (xml) => xml
    .replace(/<\/(w|a):p>/g, "\n").replace(/<(w|a):br\/>/g, "\n").replace(/<w:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  // PDFs often store CJK characters as "Kangxi radical" look-alikes (⾏ instead of 行): map them back
  const tidyDoc = (s) => s.replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize("NFKC")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // -> { text, pages }; text is "" when nothing could be read (a scan, images only, or a broken file)
  async function fileToText(file) {
    const name = file.name.toLowerCase();
    let pages;
    if (name.endsWith(".pdf")) pages = await pdfPages(file);
    else if (name.endsWith(".docx")) pages = (await zipEntries(await file.arrayBuffer(), (n) => n === "word/document.xml")).map((e) => xmlText(e.xml));
    else if (name.endsWith(".pptx")) {
      const num = (n) => Number((/(\d+)\.xml$/.exec(n) || [0, 0])[1]);
      pages = (await zipEntries(await file.arrayBuffer(), (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)))
        .sort((a, b) => num(a.name) - num(b.name)).map((e) => xmlText(e.xml));
    } else pages = [await file.text()];
    const kept = pages.map(tidyDoc);
    const text = pages.length > 1 ? kept.map((x, i) => (x ? `[${i + 1}] ${x}` : "")).filter(Boolean).join("\n\n") : kept[0] || "";
    return { text: tidyDoc(text), pages: kept.filter(Boolean).length };
  }
  const MAX_FILE = 10 * 1024 * 1024;
  const fmtSize = (b) => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + " KB" : (b / 1024 / 1024).toFixed(1) + " MB");

  function setFileStatus(key, msg, bad) {
    const st = $(key + "Status");
    if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); }

  }
  function refreshUpload(key) {
    const row = $(key + "Upl");
    if (row) row.outerHTML = uploadRow(key);
    refreshReady();
  }
  // Resume / job description file -> its text is added to the text box (the file itself is not sent).
  async function handleUpload(key, file) {
    if (!file) return;
    if (!ACCEPT.some((ext) => file.name.toLowerCase().endsWith(ext))) return setFileStatus(key, t.errType, true);
    if (file.size > MAX_FILE) return setFileStatus(key, t.errBig, true);
    setFileStatus(key, t.fileReading, false);
    let text = "";
    try { text = (await fileToText(file)).text; } catch (e) { console.warn("file text:", e); }
    if (!text) return setFileStatus(key, t.errNoText, true);
    const cur = state.form[key].trim();
    const add = text.slice(0, Math.max(0, ATTACH[key].max - cur.length - 2));
    state.form[key] = (cur ? cur + "\n\n" : "") + add;
    state.files[key] = { name: file.name, size: file.size, text: add };
    const box = $(key + "Text"), count = $(key + "Count");
    if (box) box.value = state.form[key];
    if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    refreshUpload(key);
  }
  // Removing the file also takes its text out of the box (if the user has not edited that part).
  function removeUpload(key) {
    const f = state.files[key];
    if (f && f.text && state.form[key].includes(f.text)) {
      state.form[key] = state.form[key].replace(f.text, "").trim();
      const box = $(key + "Text"), count = $(key + "Count");
      if (box) box.value = state.form[key];
      if (count) count.textContent = `${state.form[key].length} / ${ATTACH[key].max}`;
    }
    state.files[key] = null;
    refreshUpload(key);
  }
  // Presentation slides -> text kept for /api/start (the professor's questions can refer to the slides).
  async function handleSlides(file) {
    const st = $("slideName");
    const show = (msg, bad) => { if (st) { st.textContent = msg; st.classList.toggle("err", !!bad); } };
    if (!file) return;
    if (!/\.(pptx|pdf)$/i.test(file.name)) return show(t.uploadHint, true);
    if (file.size > 30 * 1024 * 1024) return show(t.errBig, true);
    state.slides = null;
    show(t.slidesReading, false);
    let r = { text: "", pages: 0 };
    try { r = await fileToText(file); } catch (e) { console.warn("slide text:", e); }
    if (!r.text) return show(t.slidesFail, true);
    state.slides = { name: file.name, pages: r.pages, text: r.text.slice(0, 6000) };
    show(slidesNote(), false);
  }
  const slidesNote = () => (state.slides ? t.slidesRead.replace("{name}", state.slides.name).replace("{n}", state.slides.pages) : t.uploadHint);

  const uploadIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v4h16v-4"/></svg>';
  const fileIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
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

  // What the backend /api/start call receives (see worker/api/start.js).
  function buildStartForm() {
    const f = state.form, fd = new FormData();
    const jobs = I18N.en.tracks[f.track][1];
    fd.append("mode", state.mode);                      // "interview" | "present"
    fd.append("track", I18N.en.tracks[f.track][0]);     // English name, stable across UI languages
    fd.append("job", f.job < jobs.length ? jobs[f.job] : "other");
    const lang = f.speakLang || state.lang;
    const shown = I18N[lang].tracks[f.track][1];
    fd.append("job_label", f.job < shown.length ? shown[f.job] : "");   // position name in the practice language
    fd.append("lang", lang);                            // "zh" | "en": questions, follow-ups, and report language
    fd.append("jd_text", f.jd);           // uploaded files are already turned into text in these boxes
    fd.append("resume_text", f.resume);
    return fd;
  }
  window.buildStartForm = buildStartForm;  // exposed for teammates to inspect in the browser console

  function jobOptions() {
    const f = state.form;
    return t.tracks[f.track][1].concat(t.otherJob)
      .map((j, i) => `<option value="${i}"${i === f.job ? " selected" : ""}>${esc(j)}</option>`).join("");
  }

  const SENSOR_ICONS = ["smile", "eye", "heart", "mic"];
  const checkIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const arrowIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const lockIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

  // ----- resume and job description: two text boxes side by side, each with its own upload -----
  const ATTACH = {
    resume: { label: () => t.resume, ph: () => t.resumePh, max: 8000 },
    jd: { label: () => t.jd, ph: () => t.jdPh, max: 6000 },
  };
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

  // Checklist in the summary card: ticks as the resume / job description are filled in
  function readyList() {
    const row = (state_, label, note) =>
      `<li class="ready-item ${state_}"><span class="ready-ic" aria-hidden="true">${state_ === "ok" ? checkIcon : ""}</span><span>${esc(label)}</span>${note ? `<span class="ready-note">${esc(note)}</span>` : ""}</li>`;
    const has = (k) => !!(state.files[k] || state.form[k].trim());
    return `<span class="ready-h">${esc(t.ready)}</span><ul>
      ${row(has("resume") ? "ok" : "todo", t.resume, has("resume") ? t.readyYes : t.readyNo)}
      ${row(has("jd") ? "ok" : "opt", t.jd, has("jd") ? t.readyYes : t.readyNo)}
      ${row("info", t.readyCam, "")}
      ${row("info", t.readyPhones, "")}
    </ul>`;
  }
  function refreshReady() {
    const el = $("readyList");
    if (el) el.innerHTML = readyList();
  }

  function viewSetup() {
    const isI = state.mode === "interview";
    const f = state.form;
    const lang = f.speakLang || state.lang;
    const seg = (action, items, current, labelId) =>
      `<div class="seg-pick" role="radiogroup" aria-labelledby="${labelId}">${items.map(([v, n]) =>
        `<button type="button" role="radio" aria-checked="${v === current}" data-action="${action}" data-value="${v}">${n}</button>`).join("")}</div>`;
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

  // Waiting room: about 30 s of resting heart rate before the interview or presentation starts
  const restCard = () => `
    <div class="card stack rest" role="status">
      <b>${esc(t.restTitle)}</b><p class="note">${esc(t.restBody)}</p>
      <div class="meter"><div id="restBar" style="width:0%"></div></div>
      <span class="muted" id="restLeft" style="font-size:13px"></span>
      <div><button type="button" class="btn small" data-action="skipRest">${esc(t.restSkip)}</button></div>
    </div>`;

  function viewInterview() {
    const cq = currentQuestion();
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

  function viewPresent() {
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

  // ---------- report data ----------
  // Sample data: shown on the "sample report" link and until a practice run has been recorded.
  // One sample every 30 s. PHASE = question number at each sample.
  // music = sample range where relaxing music played in the background (the interview kept going).
  const SERIES = {
    stepSec: 30,
    tension: [30, 34, 40, 46, 72, 88, 80, 62, 52, 48, 49, 52, 50],
    hr: [80, 82, 85, 88, 95, 98, 95, 91, 88, 86, 87, 88, 87],
    music: [6, 10]
  };
  const PHASE = [1, 1, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];
  const SAMPLE_EXPR = [12, 22, 13, 12, 14, 15, 31, 29, 27, 13, 12, 14, 12];   // sample share of negative expressions (%)
  // [icon, status] for each entry in t.stats; status 0 = on target, 1 = watch
  const STAT_META = [["eye", 0], ["pace", 1], ["filler", 1], ["heart", 1]];

  // ---------- recording a practice run (kept in this browser tab only; nothing is uploaded) ----------
  // Once per second during the interview or presentation (after the waiting room):
  //   [heart rate (bpm) or null, share of negative expressions (0..1) or null, music (0 off, 1 relax, 2 focus), segment]
  // segment = question index in an interview; 0 presenting / 1 Q&A in a presentation.
  const RUN_KEY = "coach-last-run";
  const REC = { run: null, timer: 0 };
  function startRecording() {
    stopRecording();
    REC.run = {
      kind: route(), start: Date.now(), track: state.form.track, job: state.form.job,
      hrBase: HR.baseline, exprBase: expr.baseline, samples: [], speechSec: 0, speech: ""
    };
    REC.timer = setInterval(recordTick, 1000);
  }
  function recordTick() {
    const r = REC.run;
    if (!r) return;
    if (r.exprBase === null && expr.baseline !== null) r.exprBase = expr.baseline;   // expression warm-up finished later
    const neg = expr.status === "live" && expr.face && expr.probs ? negativeShare(expr.probs) : null;
    const music = musicTick && MUS.mode ? (MUS.mode === "relax" ? 1 : 2) : 0;
    const seg = r.kind === "present" ? (state.phase === "talk" ? 0 : 1) : questionNo();
    const eye = expr.status === "live" || expr.status === "warm" ? (expr.face ? (expr.facing === null ? null : expr.facing ? 1 : 0) : 0) : null;
    r.samples.push([HR.hr === null ? null : Math.round(HR.hr * 10) / 10, neg === null ? null : Math.round(neg * 1000) / 1000, music, seg, eye]);
    if (r.samples.length % 10 === 0) saveRun();
  }
  function saveRun() {
    if (!REC.run) return;
    try { sessionStorage.setItem(RUN_KEY, JSON.stringify(REC.run)); } catch (e) { /* storage blocked: the report shows the sample */ }
  }
  function stopRecording() {
    clearInterval(REC.timer);
    REC.timer = 0;
    saveRun();
    REC.run = null;
  }
  function lastRun() {
    try { return JSON.parse(sessionStorage.getItem(RUN_KEY)); } catch (e) { return null; }
  }

  // ---------- report model: the same shape for sample and recorded data ----------
  //   c1 = first chart (sample: overall nervousness; recorded: share of negative expressions, %), hr = heart rate,
  //   expr = negative expressions % (for the cross-check), modes = music at each point, segs = question / phase at each point
  const BIN_SEC = 10, WIN_SEC = 30;
  const avg = (a) => (a.length ? a.reduce((sum, v) => sum + v, 0) / a.length : null);
  const known = (a) => a.filter((v) => v !== null && v !== undefined);
  function mostCommon(a) {
    const c = new Map();
    a.forEach((v) => c.set(v, (c.get(v) || 0) + 1));
    return [...c].sort((p, q) => q[1] - p[1])[0][0];
  }
  // consecutive runs of equal values: [[value, first index, last index], ...]
  function runsOf(a) {
    const out = [];
    a.forEach((v, i) => { const last = out[out.length - 1]; if (last && last[0] === v) last[2] = i; else out.push([v, i, i]); });
    return out;
  }

  function sampleModel() {
    return {
      real: false, kind: "interview", stepSec: SERIES.stepSec, n: SERIES.hr.length,
      c1: SERIES.tension, c1Base: null, hr: SERIES.hr, hrBase: 78, expr: SAMPLE_EXPR, exprBase: 12,
      modes: SERIES.hr.map((_, i) => (i >= SERIES.music[0] && i <= SERIES.music[1] ? 1 : 0)),
      segs: PHASE.map((q) => q - 1)
    };
  }
  // Recorded run -> one point per 10 s (a point needs at least 3 good readings). null when there is too little data.
  function realModel(run) {
    if (!run || !Array.isArray(run.samples) || run.samples.length < 30) return null;
    const S = run.samples;
    if (known(S.map((x) => x[0])).length < 20 && known(S.map((x) => x[1])).length < 20) return null;
    const bins = [];
    for (let i = 0; i < S.length; i += BIN_SEC) bins.push(S.slice(i, i + BIN_SEC));
    const mean = (b, k, scale) => {
      const v = known(b.map((x) => x[k]));
      return v.length >= 3 ? Math.round(avg(v) * scale * 10) / 10 : null;
    };
    const exprPct = bins.map((b) => mean(b, 1, 100));
    const exprBase = run.exprBase === null || run.exprBase === undefined ? null : Math.round(run.exprBase * 1000) / 10;
    return {
      real: true, kind: run.kind, run, stepSec: BIN_SEC, n: bins.length,
      c1: exprPct, c1Base: exprBase, hr: bins.map((b) => mean(b, 0, 1)),
      hrBase: run.hrBase === null || run.hrBase === undefined ? null : Math.round(run.hrBase * 10) / 10,
      expr: exprPct, exprBase,
      modes: bins.map((b) => mostCommon(b.map((x) => x[2]))),
      segs: bins.map((b) => mostCommon(b.map((x) => x[3])))
    };
  }
  const segName = (M, g) => (M.kind === "present" ? (g === 0 ? t.phase1 : t.phase2) : "Q" + (g + 1));
  const modeName = (m) => (m === 1 ? t.modeRelax : m === 2 ? t.modeFocus : "");
  const stageLabel = (M, i) => segName(M, M.segs[i]) + (M.modes[i] ? t.sep + modeName(M.modes[i]) : "");
  function peakIndex(vals) {
    let pk = -1;
    vals.forEach((v, i) => { if (v !== null && (pk < 0 || v > vals[pk])) pk = i; });
    return pk;
  }

  // Two separate charts on purpose: never put two different units on one y-axis.
  function chartDefs(M) {
    let c1 = { min: 0, max: 100, ticks: [0, 50, 100] }, hr = { min: 70, max: 100, ticks: [70, 85, 100] };
    if (M.real) {
      const top = Math.min(100, Math.max(20, Math.ceil((Math.max(0, M.c1Base || 0, ...known(M.c1)) + 5) / 10) * 10));
      c1 = { min: 0, max: top, ticks: [0, top / 2, top] };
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

  // ---------- expression vs. heart rate, every 30 s ----------
  // inside = heart rate >= resting x 1.10 (the closed loop's relax threshold); outside = negative expressions
  // >= warm-up + 8 percentage points (the same step as "a bit tense" on the live tile).
  function mixWindows(M) {
    if (M.hrBase === null || M.exprBase === null) return null;
    const per = Math.max(1, Math.round(WIN_SEC / M.stepSec)), out = [];
    for (let a = 0; a < M.n; a += per) {
      const b = Math.min(M.n, a + per) - 1, need = Math.min(2, b - a + 1);
      const hv = known(M.hr.slice(a, b + 1)), ev = known(M.expr.slice(a, b + 1));
      if (hv.length < need || ev.length < need) continue;
      const hrUp = avg(hv) / M.hrBase - 1, faceUp = avg(ev) - M.exprBase;
      const inner = hrUp >= 0.10, outer = faceUp >= 8;
      out.push({ a, b, hrUp, faceUp, seg: M.segs[a], kind: inner && outer ? "both" : inner ? "inner" : outer ? "outer" : "calm" });
    }
    return out.length >= 2 ? out : null;
  }

  function mixSection(M) {
    const W = mixWindows(M), K = t.mixKinds;
    let body;
    if (!W) body = `<p class="note">${esc(t.mixNone)}</p>`;
    else {
      const share = (k) => Math.round((100 * W.filter((w) => w.kind === k).length) / W.length);
      const signed = (v, unit) => (v >= 0 ? "+" : "") + Math.round(v) + unit;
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
  const icon = (k, size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${size < 16 ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

  // Ticked radial gauge: 270° arc, filled ticks go light -> dark in the accent hue (one hue, no rainbow).
  function gaugeSvg(score) {
    const N = 45, on = Math.round((score / 10) * N), c = 110;
    let ticks = "";
    for (let k = 0; k < N; k++) {
      const a = ((135 + (k * 270) / (N - 1)) * Math.PI) / 180;
      const p = (r) => `${(c + r * Math.cos(a)).toFixed(1)}`;
      const q = (r) => `${(c + r * Math.sin(a)).toFixed(1)}`;
      const mix = k < on ? ` style="stroke:color-mix(in oklab, var(--accent) ${Math.round(30 + (70 * k) / Math.max(1, on - 1))}%, var(--accent-ring))"` : "";
      ticks += `<line class="${k < on ? "g-on" : "g-off"}" x1="${p(86)}" y1="${q(86)}" x2="${p(104)}" y2="${q(104)}"${mix}/>`;
    }
    return `<svg viewBox="0 0 220 220" aria-hidden="true">${ticks}</svg>`;
  }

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

  const chartCard = (c) => `
    <div class="ch-card">
      <div><b>${esc(c.title)}</b><span class="muted" style="display:block">${esc(c.sub)}</span></div>
      <div class="ch-box" data-chart="${c.key}"><div class="ch-plot"></div><div class="ch-tip" hidden></div></div>
    </div>`;

  // Charts are drawn after render at the container's real pixel width, so text never scales down.
  let RM = null, RCH = [];     // report model and chart definitions on screen
  let charts = [], cur = -1;
  function drawReportCharts() {
    charts = [];
    document.querySelectorAll("[data-chart]").forEach((box) => {
      const c = RCH.find((k) => k.key === box.dataset.chart);
      if (c && RM) charts.push(drawChart(box, c, RM));
    });
  }

  function drawChart(box, c, M) {
    const plot = box.querySelector(".ch-plot"), tip = box.querySelector(".ch-tip");
    const w = Math.max(260, Math.floor(plot.clientWidth)), h = 210, L = 34, R = 12, T = 28, B = 30;
    const vals = c.vals, n = M.n, span = w - L - R, step = n > 1 ? span / (n - 1) : 0;
    const x = (i) => (n > 1 ? L + i * step : L + span / 2);
    const y = (v) => T + (1 - (Math.min(c.max, Math.max(c.min, v)) - c.min) / (c.max - c.min)) * (h - T - B);
    const pk = peakIndex(vals);
    // the line breaks where there was no reliable reading
    const pieces = runsOf(vals.map((v) => v !== null)).filter((r) => r[0]);
    const pts = (a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(`${x(i).toFixed(1)},${y(vals[i]).toFixed(1)}`); return out; };
    // music bands: relax and focus in different colors, half a step wider on each side
    const band = ([m, a, b]) => {
      const x0 = Math.max(L, x(a) - step / 2), x1 = Math.min(w - R, x(b) + step / 2);
      return `<rect class="${m === 1 ? "ch-relax" : "ch-focus"}" x="${x0.toFixed(1)}" y="${T - 12}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${h - B - T + 12}" rx="6"/>`
        + (x1 - x0 > 44 ? `<text class="ch-tick ch-halo" x="${(x0 + 6).toFixed(1)}" y="${h - B - 8}">${esc(modeName(m))}</text>` : "");
    };
    const hasBase = c.base !== null && c.base !== undefined;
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
    const svg = plot.querySelector("svg");
    const ch = { svg, tip, x, y, c, w };
    const clampI = (i) => Math.max(0, Math.min(n - 1, i));
    const start = pk < 0 ? 0 : pk;
    svg.addEventListener("pointermove", (e) => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      showAt(clampI(n > 1 ? Math.round((px - L) / step) : 0), ch);
    });
    svg.addEventListener("pointerleave", hideCross);
    svg.addEventListener("focus", () => showAt(cur < 0 ? start : clampI(cur), ch));
    svg.addEventListener("blur", hideCross);
    svg.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      showAt(clampI((cur < 0 ? start : cur) + (e.key === "ArrowRight" ? 1 : -1)), ch);
    });
    return ch;
  }

  const cellText = (c, i) => (c.vals[i] === null ? "—" : String(Math.round(c.vals[i] * 10) / 10));

  // Crosshair moves in both charts together; one tooltip (in the hovered chart) lists both values.
  function showAt(i, owner) {
    cur = i;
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
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const row = (val, name) => { const r = el("div", "ch-tip-r"); r.append(el("i"), el("b", null, val), el("span", null, name)); return r; };
    const tip = owner.tip;
    tip.replaceChildren(
      el("div", "ch-tip-h", `${stageLabel(RM, i)} · ${fmt(i * RM.stepSec)}`),
      ...RCH.map((c) => row(c.vals[i] === null ? "—" : cellText(c, i) + c.unit, c.title))
    );
    let left = owner.x(i) + 14;
    if (left + tip.offsetWidth > owner.w) left = owner.x(i) - 14 - tip.offsetWidth;
    tip.style.left = Math.max(0, left) + "px";
  }
  function hideCross() {
    charts.forEach((ch) => { ch.svg.querySelector(".ch-cross").style.display = "none"; ch.tip.hidden = true; });
  }

  function runTitle(run) {
    if (run.kind === "present") return t.reportSubP;
    const tr = t.tracks[run.track];
    const job = tr && tr[1][run.job];
    return (job ? job + t.sep : "") + t.reportSubI;
  }

  // The four tiles from a recorded run: [[label, value, note], [icon, 0 ok / 1 watch]]
  function realStats(M) {
    const S = M.run.samples, base = M.hrBase, X = t.realStats, eb = M.run.exprBase;
    const hrs = known(S.map((x) => x[0]));
    const avgHr = hrs.length ? Math.round(avg(hrs)) : null;
    const pk = peakIndex(M.hr);
    const faces = S.filter((x) => x[1] !== null);
    const tense = eb !== null && eb !== undefined && faces.length ? Math.round((100 * faces.filter((x) => x[1] - eb > 0.08).length) / faces.length) : null;
    const relax = S.filter((x) => x[2] === 1).length, focus = S.filter((x) => x[2] === 2).length;
    const high = (v) => v !== null && base !== null && v > base * 1.1;
    return [
      [[X.avgHr, avgHr === null ? "—" : String(avgHr), base !== null ? t.stBase.replace("{b}", Math.round(base)) : t.stNoBase], ["heart", high(avgHr) ? 1 : 0]],
      [[X.peakHr, pk < 0 ? "—" : String(Math.round(M.hr[pk])), pk < 0 ? t.stNone : t.stAt.replace("{at}", fmt(pk * M.stepSec) + t.sep + segName(M, M.segs[pk]))], ["chart", pk >= 0 && high(M.hr[pk]) ? 1 : 0]],
      [[X.tense, tense === null ? "—" : tense + "%", t.stTenseSub], ["smile", tense !== null && tense > 30 ? 1 : 0]],
      [[X.music, relax + focus ? fmt(relax + focus) : "—", relax + focus ? t.stMusicSub.replace("{r}", fmt(relax)).replace("{f}", fmt(focus)) : t.stNoMusic], ["music", 0]],
      ...speechStats(M.run)
    ];
  }
  function speechStats(run) {
    const eyes = run.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1);
    const eye = eyes.length >= 5 ? Math.round((100 * eyes.filter((x) => x === 1).length) / eyes.length) : null;
    const text = run.speech || "", sec = run.speechSec || 0;
    const pace = sec >= 10 && speechUnits(text) >= 10 ? Math.round((speechUnits(text) / sec) * 60) : null;
    const f = fillerStats(text);
    return [
      [[t.stEye, eye === null ? "—" : eye + "%", t.stEyeSub], ["eye", eye !== null && eye < 60 ? 1 : 0]],
      [[t.stPace, pace === null ? "—" : t.paceNames[paceLevel(pace)], pace === null ? t.stNoSpeech : `${pace} ${t.paceUnit}`], ["pace", pace !== null && paceLevel(pace) !== 1 ? 1 : 0]],
      [[t.stFill, text ? String(f.total) : "—", f.top ? t.stFillSub.replace("{w}", f.top) : text ? "" : t.stNoSpeech], ["filler", f.total >= 8 ? 1 : 0]]
    ];
  }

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

  // AI feedback for the answers of this session (/api/report). Fetched once, when the report opens.
  function aiReport(M) {
    const ses = state.session;
    if (location.hash.includes("sample") || !ses || !ses.answers.length) return null;
    if (!ses.report) {
      ses.report = { status: "loading" };
      const run = M && M.real ? M.run : null;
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
        metrics.music_sec = run.samples.filter((x) => x[2]).length;   // one sample per second
      }
      const f = state.form, shown = I18N[state.lang].tracks[f.track][1];   // report in the website language
      fetch("api/report", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: ses.id, lang: state.lang, track: I18N.en.tracks[f.track][0],
          mode: ses.kind || (run ? run.kind : "interview"), course: f.course || "", talk: PRES.talk.slice(0, 3000),
          job_label: f.job < shown.length ? shown[f.job] : "", answers: ses.answers, metrics }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          ses.report = res.ok && Array.isArray(data.questions) && !data.mock ? { status: "ok", data }
            : { status: "fail", reason: data.mock ? "no_ai_key" : data.reason || "HTTP " + res.status };
        })
        .catch(() => { ses.report = { status: "fail", reason: "offline" }; })
        .then(() => {
          // the AI service is often just busy (429): try once more by itself before asking the user
          if (ses.report.status === "fail" && !ses.reportTries) {
            ses.reportTries = 1;
            ses.report = { status: "loading" };
            setTimeout(() => { ses.report = null; if (route() === "report" && state.session === ses) render(); }, 8000);
          }
          if (route() === "report" && state.session === ses) render();
        });
    }
    return ses.report;
  }

  // AI result -> the same rows the per-question view uses: [label, title, score, question, good, quote, improve, better, chips]
  function aiRows(data) {
    const ses = state.session;
    return data.questions.map((q) => {
      const main = ses.answers.find((a) => a.question_id === q.question_id);
      return [t.qLabel.replace("{n}", q.stage) + (q.followed_up ? t.fuOnce : ""), q.title || "", (q.score || 0).toFixed(1),
        main ? main.question : "", q.good || "", q.quote || "", q.improve || "", q.rewrite || "", q.tags || []];
    });
  }

  // A recorded run (this tab) is shown when there is one; "#report?sample" always shows the sample.
  function viewReport() {
    const isSample = location.hash.includes("sample");
    const real = isSample ? null : realModel(lastRun());
    const M = real || sampleModel();
    const ai = aiReport(M);
    const aiOk = ai && ai.status === "ok";
    // Sample content appears only on "#report?sample". A practice run without answers gets no score or
    // feedback, and a run too short to measure gets no charts, instead of sample numbers that look real.
    const empty = !isSample && !ai;
    const showCharts = isSample || !!real;
    const qrows = aiOk ? aiRows(ai.data) : isSample ? t.qs : [];
    if (state.sel >= qrows.length) state.sel = 0;
    const q = qrows[state.sel];
    const score = aiOk ? ai.data.total : 7.4;
    const loading = ai && ai.status === "loading";
    const scoreTxt = loading ? "…" : aiOk || isSample ? score : "—";
    const aiNote = !ai ? (empty ? `<p class="note">${esc(t.noAnswers)}</p>` : "")
      : ai.status === "loading" ? `<p class="note" role="status">${esc(t.aiLoading)}</p>`
      : ai.status === "fail" ? `<p class="note" role="status">${esc(t.aiFail.replace("{r}", ai.reason))}</p><div><button type="button" class="btn primary small" data-action="aiRetry">${esc(t.aiRetry)}</button></div>` : "";
    RM = M; RCH = chartDefs(M); cur = -1;
    const rows = Array.from({ length: M.n }, (_, i) => `<tr><td>${fmt(i * M.stepSec)}</td><td>${esc(stageLabel(M, i))}</td><td>${cellText(RCH[0], i)}</td><td>${cellText(RCH[1], i)}</td></tr>`).join("");
    const used = [1, 2].filter((m) => M.modes.includes(m));
    const legend = used.length ? `<div class="ch-legend">${used.map((m) => `<span><i class="${m === 1 ? "relax" : "focus"}"></i>${esc(m === 1 ? t.legendRelax : t.legendFocus)}</span>`).join("")}</div>` : "";
    const tiles = real ? realStats(M).map(([s, meta]) => statTile(s, meta)) : isSample ? t.stats.map((s, i) => statTile(s, STAT_META[i])) : [];
    const summary = aiOk ? `<p class="summary">${esc(ai.data.summary)}</p><p class="note">${esc(real ? t.realNoteAi : t.shortNoteAi)}</p>`
      : isSample ? `<p class="summary">${esc(t.summary)}</p>`
      : (empty ? `<p class="summary">${esc(t.noAnsHead)}</p>` : "") + (real ? `<p class="note">${esc(t.realNote)}</p>` : "");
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

  // ---------- top bar: logo, an explicit Home button (hidden on the home page), language switch ----------
  function renderTopbar() {
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t[el.dataset.i18n]; });
    $("homeBtn").hidden = route() === "intro";
    document.body.classList.toggle("on-intro", route() === "intro");
    document.body.classList.toggle("on-prep", route() === "prep");
    document.querySelectorAll("[data-lang]").forEach((b) => {
      b.classList.toggle("on", b.dataset.lang === state.lang);
      b.setAttribute("aria-pressed", b.dataset.lang === state.lang);
    });
  }

  // ---------- render ----------
  function render() {
    const r = route();
    const views = { intro: viewIntro, setup: viewSetup, prep: viewPrep, interview: viewInterview, present: viewPresent, report: viewReport };
    const view = views[r] || viewIntro;
    document.documentElement.lang = state.lang === "en" ? "en" : "zh-Hant";
    renderTopbar();
    $("app").innerHTML = view();
    const v = $("camVideo");
    if (v && state.camStream) v.srcObject = state.camStream;
    const f = $("slideFile");
    if (f) f.addEventListener("change", () => { const file = f.files[0]; f.value = ""; handleSlides(file); });
    if (r === "report") drawReportCharts();
    if (r === "interview" || r === "present") { paintExprTile(); paintHr(); paintRest(); paintMusic(); }
    if (r === "interview" || r === "present") { paintTx(); paintSpeech(); ivShow(IVS.face); }
    if (r === "prep") { paintPrep(); paintRest(); }
    if (r === "intro") { watchReveal(); updateHero(); }
  }

  let resizeId = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeId);
    resizeId = setTimeout(() => { if (route() === "report") drawReportCharts(); }, 150);
  });

  function onRouteChange() {
    const r = route();
    stopSpeaking();
    stopListening();
    stopMusic();
    const live = r === "interview" || r === "present" || r === "prep";   // pages that keep the camera on
    if (!live) stopCamera();
    stopRecording();   // saved before the report reads it
    clearInterval(timerId);
    seconds = 0;
    if (!live) endHeart();
    if (r === "interview" || r === "present") {
      if (r === "interview") state.panel = "none";
      if (r === "present") state.phase = "talk";
      timerId = setInterval(() => { seconds++; const el = $("timer"); if (el) el.textContent = fmt(seconds); }, 1000);
    }
    render();
    window.scrollTo(0, 0);
    // The interview and the presentation open in the waiting room: camera on, about 30 s of resting heart rate,
    // then the interviewer reads the first question (or the presentation timer starts). Without a camera it skips ahead.
    // Browsers only allow speech after the user has clicked something on the page;
    // on a direct page load it fails quietly and "Read again" still works.
    if (r === "interview") { ensureSession(); ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    if (r === "present") { state.session = null; PRES.talk = ""; PRES.warm = ""; PRES.group = null; STT.finals = []; STT.partial = ""; ANS.mode = "idle"; ANS.note = ""; loadStt(); }
    if (r === "prep") { PREP.restDone = false; PREP.handoff = false; ANS.mode = "idle"; loadStt(); fetchQuestions(); enterWaitingRoom(); askMic(); }
    else if (r === "interview" && PREP.handoff) { PREP.handoff = false; afterRest(); }   // resting heart rate already measured
    else if (r === "interview" || r === "present") enterWaitingRoom();
  }

  // ---------- camera ----------
  async function toggleCamera() {
    if (state.camStream) { stopCamera(); render(); return; }
    await openCamera();
    render();
    if (state.camStream) startExpression();
  }
  // The camera is opened by the teammate's rPPG engine (1280x720, exposure locked), and the expression CNN
  // reads the same stream from the visible video. If the rPPG module cannot load, a plain camera still works.
  async function openCamera() {
    try {
      const m = await loadCoach();
      state.camStream = await m.startCamera();
      state.camError = false;
      if (HR.off) HR.off();
      HR.off = m.onEstimate(onHeart);
      if (HR.status === "off") HR.status = "live";
    } catch (e) {
      console.warn("rPPG camera:", e);
      if (e && (e.name === "NotAllowedError" || e.name === "NotFoundError")) { state.camError = true; return; }
      try {
        state.camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        state.camError = false;
      } catch (e2) { state.camError = true; }
    }
  }
  function stopCamera() {
    stopExpression();
    if (HR.off) { HR.off(); HR.off = null; }
    const wasResting = HR.status === "rest";
    if (coach && state.camStream) coach.stopCamera();
    else if (state.camStream) state.camStream.getTracks().forEach((tr) => tr.stop());
    state.camStream = null;
    HR.hr = null;
    // camera turned off in the waiting room: go on to the question without a baseline
    if (wasResting) finishRest(true);
    else if (HR.status === "live") HR.status = "off";
  }

  // ---------- expression analysis: our own CNN, run in the browser ----------
  // camera frame -> MediaPipe face detector -> square face crop, grayscale, 48x48
  //   -> expression CNN (models/expression_cnn.onnx, trained with cnn/train_expression_cnn.ipynb) -> 7 probabilities
  // Everything runs on this device; no frame is uploaded. The libraries load only when the camera turns on.
  // Tension = share of negative expressions (angry + disgust + fear + sad + contempt) compared with the user's own warm-up.
  // Single negative classes are weak (FERPlus test: fear 35%, disgust 17%, contempt ~0%), so they are never used on their own.
  const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
  const MP_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
  const NEGATIVE = ["angry", "disgust", "fear", "sad", "contempt"];   // "contempt" exists only in the FERPlus model
  const EXPR_FPS = 4;            // analyses per second
  const WARMUP_MS = 15000;       // first 15 s with a face = the user's baseline
  const expr = {
    ready: null, session: null, detector: null, meta: null, crop: null,
    running: false, timer: 0, status: "off",   // off | loading | fail | warm | live
    probs: null, face: null, baseline: null, warm: [], warmStart: 0, facing: null,
  };
  window.coachExpression = expr;   // for checking in the browser console

  function loadScript(src) {
    return new Promise((res, rej) => {
      const el = document.createElement("script");
      el.src = src; el.onload = res; el.onerror = () => rej(new Error("Could not load " + src));
      document.head.appendChild(el);
    });
  }

  function loadExpression() {
    if (expr.ready) return expr.ready;
    expr.ready = (async () => {
      if (!window.ort) await loadScript(ORT_URL + "ort.wasm.min.js");
      ort.env.wasm.wasmPaths = ORT_URL;
      ort.env.wasm.numThreads = 1;   // single thread: works without cross-origin isolation headers
      const [meta, session, vision] = await Promise.all([
        fetch("models/expression_labels.json").then((r) => { if (!r.ok) throw new Error("labels " + r.status); return r.json(); }),
        ort.InferenceSession.create("models/expression_cnn.onnx", { executionProviders: ["wasm"] }),
        import(MP_URL + "/vision_bundle.mjs"),
      ]);
      const fileset = await vision.FilesetResolver.forVisionTasks(MP_URL + "/wasm");
      const detector = await vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: "CPU" },
        runningMode: "VIDEO", minDetectionConfidence: 0.5,
      });
      Object.assign(expr, { meta, session, detector });
    })();
    expr.ready.catch(() => { expr.ready = null; });   // allow a retry next time the camera turns on
    return expr.ready;
  }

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
    if (!expr.running) return;   // camera was turned off while loading
    expr.status = "warm";
    tickExpression();
  }

  function stopExpression() {
    clearTimeout(expr.timer);
    Object.assign(expr, { running: false, status: "off", probs: null, face: null });
  }

  async function tickExpression() {
    if (!expr.running) return;
    const started = performance.now();
    try { await analyzeFrame(); } catch (e) { console.warn("Expression frame:", e); }
    paintExprTile();
    drawFaceBox();
    expr.timer = setTimeout(tickExpression, Math.max(0, 1000 / EXPR_FPS - (performance.now() - started)));
  }

  const negativeShare = (p) => expr.meta.labels.reduce((sum, label, i) => sum + (NEGATIVE.includes(label) ? p[i] : 0), 0);

  async function analyzeFrame() {
    const video = $("camVideo");
    const r = route();
    if ((r !== "interview" && r !== "present") || !video || video.readyState < 2 || !video.videoWidth) return;
    const dets = expr.detector.detectForVideo(video, performance.now()).detections;
    if (!dets.length) { expr.face = null; expr.facing = false; return; }
    const area = (d) => d.boundingBox.width * d.boundingBox.height;
    const det = dets.reduce((a, b) => (area(b) > area(a) ? b : a));
    const box = det.boundingBox;
    // Eye contact estimate: the nose sits between the eyes when the face points at the camera (key points: right eye,
    // left eye, nose tip, ...). This measures head direction, not where the eyes look.
    const kp = det.keypoints || [];
    if (kp.length >= 3) {
      const eyeDist = Math.abs(kp[1].x - kp[0].x) || 1;
      expr.facing = Math.abs(kp[2].x - (kp[0].x + kp[1].x) / 2) / eyeDist < 0.3;
    } else expr.facing = null;

    // square crop around the face with a small margin, close to how FER2013 faces are framed
    const vw = video.videoWidth, vh = video.videoHeight;
    const side = Math.min(Math.max(box.width, box.height) * 1.15, vw, vh);
    const sx = Math.min(Math.max(0, box.originX + box.width / 2 - side / 2), vw - side);
    const sy = Math.min(Math.max(0, box.originY + box.height / 2 - side / 2), vh - side);
    expr.face = { x: sx, y: sy, size: side, vw, vh };

    const { size: S, mean, std, name: inputName } = expr.meta.input;
    if (!expr.crop) expr.crop = Object.assign(document.createElement("canvas"), { width: S, height: S });
    const ctx = expr.crop.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, sx, sy, side, side, 0, 0, S, S);
    const px = ctx.getImageData(0, 0, S, S).data;
    const input = new Float32Array(S * S);
    for (let i = 0; i < S * S; i++) {
      const gray = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
      input[i] = (gray - mean) / std;
    }
    const out = await expr.session.run({ [inputName]: new ort.Tensor("float32", input, [1, 1, S, S]) });
    const logits = Array.from(out[expr.meta.output.name].data);
    const top = Math.max(...logits);
    const exps = logits.map((v) => Math.exp(v - top));
    const total = exps.reduce((a, b) => a + b, 0);
    const p = exps.map((v) => v / total);
    // smooth over roughly one second so the label does not flicker
    expr.probs = expr.probs ? expr.probs.map((v, i) => v * 0.7 + p[i] * 0.3) : p;

    if (expr.status === "warm") {
      if (!expr.warmStart) expr.warmStart = performance.now();
      expr.warm.push(negativeShare(expr.probs));
      if (performance.now() - expr.warmStart >= WARMUP_MS) {
        expr.baseline = expr.warm.reduce((a, b) => a + b, 0) / expr.warm.length;
        expr.status = "live";
      }
    }
  }

  // 0 relaxed, 1 a bit tense, 2 tense: how much more negative than this user's own warm-up
  function exprLevel() {
    const d = negativeShare(expr.probs) - expr.baseline;
    return d > 0.2 ? 2 : d > 0.08 ? 1 : 0;
  }

  function topExpression() {
    const i = expr.probs.indexOf(Math.max(...expr.probs));
    return { name: t.expr.names[expr.meta.labels[i]] || expr.meta.labels[i], pct: Math.round(expr.probs[i] * 100) };
  }

  // Writes the live result into the "Expression" tile; with the camera off, the sample value stays.
  function paintExprTile() {
    const pe = $("pExpr");   // presentation mode: one line in the side card
    if (pe && expr.status !== "off") {
      pe.textContent = expr.status === "loading" ? "…"
        : !expr.face || !expr.probs ? "—"
        : expr.status === "live" ? t.expr.levels[exprLevel()] : t.expr.warm;
    }
    const tile = $("mExpr");
    if (!tile || expr.status === "off") return;
    const E = t.expr;
    let value = "—", note = "", warn = false;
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

  // Face box and current expression drawn over the (mirrored, object-fit: cover) camera video
  function drawFaceBox() {
    const cv = $("camOverlay");
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    const f = expr.face;
    if (!f || !expr.probs || (route() !== "interview" && route() !== "present")) return;
    const scale = Math.max(w / f.vw, h / f.vh);
    const ox = (w - f.vw * scale) / 2, oy = (h - f.vh * scale) / 2;
    const size = f.size * scale;
    const x = w - (ox + f.x * scale) - size;   // mirror, like the video
    const y = oy + f.y * scale;
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = "rgba(196, 181, 253, .95)";
    ctx.beginPath(); ctx.roundRect(x, y, size, size, 12 * dpr); ctx.stroke();
    const top = topExpression();
    const label = `${top.name} ${top.pct}%`;
    ctx.font = `600 ${13 * dpr}px Inter, "Noto Sans TC", sans-serif`;
    const tw = ctx.measureText(label).width + 16 * dpr, th = 24 * dpr;
    const ly = y - th - 6 * dpr > 0 ? y - th - 6 * dpr : y + 6 * dpr;
    ctx.fillStyle = "rgba(124, 58, 237, .9)";
    ctx.beginPath(); ctx.roundRect(x, ly, tw, th, 8 * dpr); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + 8 * dpr, ly + th / 2);
  }

  // ---------- heart rate (rPPG) and closed-loop music: the teammate's system ----------
  // rppg/coach.js wraps the teammate's modules (POS heart rate, closed loop, binaural tones + music).
  // Flow: waiting room (~30 s resting heart rate = baseline) -> interview. When the heart rate stays above
  // baseline x 1.10 (the teammate's relax threshold) for 10 s, the "you seem nervous" prompt appears; only if the
  // user accepts does the closed-loop music start. "No thanks" silences the prompt until the next question.
  let coach = null;
  const loadCoach = () => (coach ? Promise.resolve(coach) : import("./rppg/coach.js").then((m) => (coach = m)));
  const REST = { minSec: 30, maxSec: 60, minReadings: 10 };
  const HIGH_SEC = 10;
  const HR = {
    status: "off",     // off | rest | live
    hr: null, baseline: null, readings: [], restStart: 0, restTimer: 0, faceSeen: false,
    high: 0, alertPct: 0, quietQ: -1, off: null,
  };
  window.coachHeart = HR;   // for checking in the browser console
  const questionNo = () => (state.session ? state.session.idx : 0);

  async function enterWaitingRoom() {
    const where = route();
    HR.baseline = null; HR.alertPct = 0; HR.quietQ = -1; HR.high = 0;
    await openCamera();
    if (route() !== where) { stopCamera(); return; }
    if (!state.camStream) { HR.status = "off"; render(); afterRest(); return; }
    HR.status = "rest"; HR.readings = []; HR.restStart = performance.now(); HR.faceSeen = false;
    render();
    startExpression();
    if (state.form.relax && coach && (where === "interview" || where === "prep")) coach.prepareMusic();   // no music prompt while presenting
    HR.restTimer = setInterval(() => {
      const sec = (performance.now() - HR.restStart) / 1000;
      if (sec >= REST.maxSec || (sec >= REST.minSec && HR.readings.length >= REST.minReadings)) finishRest(true);
      else paintRest();
    }, 500);
  }
  function finishRest(thenSpeak) {
    clearInterval(HR.restTimer);
    if (HR.status !== "rest") return;
    const ok = HR.readings.length >= 5;
    HR.baseline = ok ? HR.readings.reduce((a, b) => a + b, 0) / HR.readings.length : null;
    HR.status = state.camStream ? "live" : "off";
    if (thenSpeak) { render(); afterRest(); }
  }
  // After the waiting room: start recording; the interviewer reads the first question, or the presentation timer starts.
  function afterRest() {
    const r = route();
    if (r === "prep") { PREP.restDone = true; paintPrep(); prepMaybeGo(); return; }
    if (r !== "interview" && r !== "present") return;
    startRecording();
    if (r === "interview") speakFirst();
    else { seconds = 0; const el = $("timer"); if (el) el.textContent = fmt(0); PRES.warm = "ask"; sayThenListen(t.warmAskP); }
  }
  function speakFirst() { setTimeout(() => { if (route() === "interview") sayThenListen(currentQuestion().text); }, 300); }
  function endHeart() {
    clearInterval(HR.restTimer);
    HR.status = "off";
  }

  function onHeart(e) {
    HR.hr = Number.isFinite(e.hr) ? e.hr : null;
    if (e.face) HR.faceSeen = true;
    if (HR.status === "rest" && HR.hr !== null) HR.readings.push(HR.hr);
    if (HR.status === "live") checkNervous();
    paintHr();
  }

  // The prompt: heart rate above the relax threshold for HIGH_SEC seconds in a row.
  function checkNervous() {
    if (!state.form.relax || HR.baseline === null || state.panel !== "none" || route() !== "interview") { HR.high = 0; return; }
    if (HR.quietQ === questionNo()) return;
    if (HR.hr === null) return;   // a second without a reliable reading neither counts nor resets (like the closed loop)
    const up = HR.baseline * (coach ? coach.SETTINGS.upRatio : 1.1);
    HR.high = HR.hr > up ? HR.high + 1 : 0;
    if (HR.high >= HIGH_SEC) {
      HR.high = 0;
      HR.alertPct = Math.round((HR.hr / HR.baseline - 1) * 100);
      state.panel = "alert";
      render();
    }
  }

  function paintHr() {
    if (HR.status === "off") return;
    const ph = $("pHr");   // presentation mode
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

  function paintRest() {
    const bar = $("restBar"), ring = $("restRing"), left = $("restLeft");
    if ((!bar && !ring) || HR.status !== "rest") return;
    const sec = (performance.now() - HR.restStart) / 1000;
    const pct = Math.min(100, (sec / REST.minSec) * 100);
    if (bar) bar.style.width = pct + "%";
    if (ring) {   // countdown ring on the preparation page: fills up over 30 s, seconds left in the middle
      ring.style.strokeDashoffset = 100 - pct;
      $("restSec").textContent = sec < REST.minSec ? Math.ceil(REST.minSec - sec) : "…";
    }
    left.textContent = !HR.faceSeen && sec > 5 ? t.restFace
      : sec < REST.minSec ? t.restLeft.replace("{n}", Math.ceil(REST.minSec - sec)) : t.restMore;
  }

  const MUS = { info: null, mode: null, df: null, error: false };
  function paintMusic() {
    const m = $("musicMode"), src = $("musicSrc");
    if (!m) return;
    m.textContent = MUS.mode ? `${MUS.mode === "relax" ? t.modeRelax : t.modeFocus}（${t.beat} ${MUS.df} Hz）` : "…";
    src.textContent = MUS.error ? t.musicFail : MUS.info ? (t.musicSrcs[MUS.info.source] || MUS.info.source) : "…";
  }

  async function startMusic() {
    stopMusic();
    musicSec = 0;
    Object.assign(MUS, { info: null, mode: null, df: null, error: false });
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
  function stopMusic() {
    clearInterval(musicTick);
    musicTick = 0;
    if (coach) coach.stopMusic();
  }

  // ---------- speech numbers: pace and filler words from the transcript ----------
  // zh: Chinese characters per minute (about 180-260 is comfortable); en: words per minute (about 120-170).
  const FILLERS = { zh: /然後|就是|那個|其實|嗯|呃|欸/g, en: /\b(um+|uh+|like|you know|actually|basically|so yeah)\b/gi };
  const speechUnits = (text) => (text.match(/[㐀-鿿]/g) || []).length + (text.match(/[A-Za-z]+/g) || []).length;
  function paceLevel(perMin) {
    const [lo, hi] = practiceLang() === "en" ? [110, 175] : [170, 270];
    return perMin < lo ? 0 : perMin > hi ? 2 : 1;
  }
  function fillerStats(text) {
    const counts = {};
    (text.match(FILLERS[practiceLang() === "en" ? "en" : "zh"]) || []).forEach((w) => { const k = w.toLowerCase(); counts[k] = (counts[k] || 0) + 1; });
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return { total: Object.values(counts).reduce((a, b) => a + b, 0), top: top ? top[0] : "" };
  }
  // the live text of the current answer and how long the microphone has been on
  function currentPace() {
    if (!STT.on || !STT.since) return null;
    const sec = (performance.now() - STT.since) / 1000;
    const n = speechUnits(heardText());
    return sec >= 8 && n >= 10 ? Math.round((n / sec) * 60) : null;
  }
  function eyeShare() {
    const r = REC.run;
    const v = r ? r.samples.map((x) => x[4]).filter((x) => x === 0 || x === 1) : [];
    return v.length >= 5 ? Math.round((100 * v.filter((x) => x === 1).length) / v.length) : null;
  }
  // Live tiles: eye contact, pace, and the combined nervousness meter (heart rate + expression vs. resting / warm-up)
  function paintSpeech() {
    const eye = eyeShare(), pace = currentPace();
    const setTile = (id, value, sub, warn) => {
      const el = $(id);
      if (!el) return;
      const v = el.querySelector(".v");
      if (v) { v.textContent = value; v.classList.toggle("warn", !!warn); const sb = el.querySelector(".sub"); if (sb && sub) sb.textContent = sub; }
      else el.textContent = value;
    };
    if (eye !== null) { setTile("mEye", eye + "%", t.eyeSub, eye < 60); setTile("pEye", eye + "%"); }
    if (pace !== null) {
      const lv = paceLevel(pace), label = `${t.paceNames[lv]}・${pace} ${t.paceUnit}`;
      setTile("mPace", t.paceNames[lv], `${pace} ${t.paceUnit}`, lv !== 1); setTile("pPace", label);
    }
    const pct = tensePct();
    const bar = $("tenseBar"), lvl = $("tenseLvl");
    if (bar && pct !== null) {
      bar.style.width = Math.max(4, pct) + "%";
      const k = pct < 34 ? 0 : pct < 67 ? 1 : 2;
      lvl.textContent = t.levelNames[k];
      lvl.style.color = k === 2 ? "var(--warn)" : "var(--ink-2)";
    }
  }
  // nervousness 0..100: average of how far heart rate and expression are above this user's own calm level
  function tensePct() {
    const parts = [];
    if (HR.hr !== null && HR.baseline) parts.push(Math.min(1, Math.max(0, (HR.hr / HR.baseline - 1) / 0.25)));
    if (expr.status === "live" && expr.face && expr.probs && expr.baseline !== null) parts.push(Math.min(1, Math.max(0, (negativeShare(expr.probs) - expr.baseline) / 0.25)));
    return parts.length ? Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length) : null;
  }
  // The nervousness prompt also appears when the combined level stays "high" for HIGH_SEC seconds
  // (e.g. the face looks tense while the heart rate is not readable). Checked once a second.
  function checkTense() {
    if (!state.form.relax || state.panel !== "none" || route() !== "interview" || HR.quietQ === questionNo()) { HR.tenseHigh = 0; return; }
    const pct = tensePct();
    if (pct === null) return;
    HR.tenseHigh = pct >= 67 ? (HR.tenseHigh || 0) + 1 : 0;
    if (HR.tenseHigh >= HIGH_SEC) {
      HR.tenseHigh = 0;
      HR.alertPct = HR.hr !== null && HR.baseline && HR.hr > HR.baseline ? Math.round((HR.hr / HR.baseline - 1) * 100) : 0;
      state.panel = "alert";
      render();
    }
  }
  setInterval(() => { if (route() === "interview" || route() === "present") { paintSpeech(); checkTense(); } }, 1000);

  // ---------- speech to text: sherpa-onnx streaming Zipformer (zh + en), run in the browser ----------
  // Microphone -> 16 kHz -> recognizer -> live text; OpenCC turns Simplified into Taiwan Traditional.
  // No audio is uploaded: only the finished text goes to the interviewer (/api/answer).
  // stt/ holds the WebAssembly runtime (13 MB); the 199 MB model data comes from Hugging Face (too big for Cloudflare).
  // The recognizer runs in a Web Worker (stt/stt-worker.js): its loader and MediaPipe both use the global "Module".
  // It starts downloading when the interview opens, during the waiting room; the browser caches it afterwards.
  const STT_DATA = "https://huggingface.co/Will-Liu/ai-coach-models/resolve/main/";
  const OPENCC_URL = "https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js";
  const STT_RATE = 16000;
  const STT = { status: "off", pct: 0, ready: null, worker: null, gen: 0, ctx: null, src: null, proc: null, mic: null,
    on: false, finals: [], partial: "", conv: (x) => x };
  window.coachStt = STT;   // for checking in the browser console

  function loadStt() {
    if (STT.ready) return STT.ready;
    STT.status = "loading";
    STT.ready = new Promise((resolve, reject) => {
      loadScript(OPENCC_URL)
        .then(() => { try { STT.conv = OpenCC.Converter({ from: "cn", to: "twp" }); } catch (e) { /* keep Simplified */ } })
        .catch(() => {});
      let w;
      try { w = new Worker("stt/stt-worker.js"); } catch (e) { reject(e); return; }
      STT.worker = w;
      // no download progress for 60 s: give up and let the user type
      let last = performance.now();
      const stall = setInterval(() => {
        if (STT.status !== "loading") clearInterval(stall);
        else if (performance.now() - last > 60000) { clearInterval(stall); reject(new Error("speech model download stalled")); }
      }, 5000);
      w.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === "progress") {
          last = performance.now();
          if (m.total) { STT.pct = Math.floor((m.loaded / m.total) * 100); paintTx(); }
        } else if (m.type === "ready") {
          STT.status = "ready";
          resolve();
          paintTx();
          if (ANS.mode === "listening" && !STT.on && !ANS.typed.trim()) { ANS.mode = "idle"; startListening(); }
        } else if (m.type === "result") onSttResult(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      w.onerror = (e) => reject(new Error("speech worker: " + (e.message || "failed")));
      w.postMessage({ type: "init", dataUrl: STT_DATA });
    });
    STT.ready.catch((e) => {
      console.warn("Speech recognition:", e);
      if (STT.worker) STT.worker.terminate();
      STT.worker = null; STT.status = "fail"; stopListening(); paintTx(); render();
    });
    return STT.ready;
  }

  // the bilingual model writes English in capitals; Chinese comes out Simplified
  const tidyText = (x) => STT.conv(x.replace(/[A-Z']+/g, (w) => w.toLowerCase()).trim());
  function heardText() {
    const parts = STT.finals.concat(STT.partial ? [STT.partial] : []).map(tidyText).filter(Boolean);
    return parts.join(practiceLang() === "en" ? ". " : "，");
  }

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

  // Microphone audio -> the worker; its results come back in onSttResult
  function onMicAudio(e) {
    if (!STT.on || !STT.worker) return;
    const raw = e.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < raw.length; i += 4) sum += raw[i] * raw[i];
    STT.level = Math.min(1, Math.sqrt(sum / (raw.length / 4)) * 8);   // rough loudness 0..1 for the level bar
    const lvl = $("micLvl");
    if (lvl) lvl.style.transform = `scaleX(${Math.max(0.03, STT.level)})`;
    const samples = downsample(new Float32Array(raw), STT.ctx.sampleRate);
    STT.worker.postMessage({ type: "audio", samples, rate: STT_RATE, gen: STT.gen }, [samples.buffer]);
  }
  function onSttResult(m) {
    if (!STT.on || m.gen !== STT.gen) return;   // a late result for an answer that is already finished
    if (m.text) { STT.partial = m.text; if (ANS.note === t.ansEmpty || ANS.note === t.presNoTalk) ANS.note = ""; }
    if (m.endpoint) {
      if (STT.partial) STT.finals.push(STT.partial);
      STT.partial = "";
    }
    paintTx();
  }

  // ---------- answering: listen -> "Done answering" -> /api/answer -> the interviewer speaks -> listen again ----------
  const ANS = { mode: "idle", note: "", typed: "" };   // mode: idle | listening | thinking | speaking | done

  async function startListening() {
    if ((route() !== "interview" && route() !== "present") || STT.on || ANS.mode === "thinking" || ANS.mode === "done") return;
    STT.finals = []; STT.partial = ""; ANS.note = ""; ANS.typed = "";
    if (STT.status !== "ready") { ANS.mode = "listening"; render(); return; }   // typing (failed) or still downloading
    try {
      STT.mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      ANS.note = t.micFail; STT.status = "fail"; ANS.mode = "listening"; render(); return;
    }
    if (route() !== "interview" && route() !== "present") { STT.mic.getTracks().forEach((tr) => tr.stop()); STT.mic = null; return; }
    try { STT.ctx = new AudioContext({ sampleRate: STT_RATE }); } catch (e) { STT.ctx = new AudioContext(); }
    try { STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    catch (e) { await STT.ctx.close(); STT.ctx = new AudioContext(); STT.src = STT.ctx.createMediaStreamSource(STT.mic); }
    if (STT.ctx.state === "suspended") STT.ctx.resume().catch(() => {});
    STT.proc = STT.ctx.createScriptProcessor(4096, 1, 1);
    STT.proc.onaudioprocess = onMicAudio;
    STT.src.connect(STT.proc);
    STT.proc.connect(STT.ctx.destination);   // needed for onaudioprocess to run; the output is silent
    STT.gen++;
    STT.on = true;
    STT.since = performance.now();
    ANS.mode = "listening";
    render();
  }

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

  // ---------- presentation mode: talk (live transcript) -> the professor asks questions about it -> answers ----------
  // No follow-ups here: the professor asks each question once, like the Q&A after a class presentation.
  async function presentDone() {
    if (ANS.mode === "thinking") return;
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    const talk = (ANS.typed || heardText()).trim();
    if (speechUnits(talk) < 20) {   // too short: keep listening (or keep the typed text) and ask for more
      ANS.note = t.presNoTalk;
      if (STT.status === "ready") { ANS.mode = "idle"; startListening().then(() => { ANS.note = t.presNoTalk; paintTx(); }); }
      else { ANS.mode = "listening"; render(); }
      return;
    }
    if (REC.run) REC.run.speech += talk + "\n";
    PRES.talk = talk;
    ANS.mode = "thinking"; ANS.note = t.presMaking;
    render();
    const fd = new FormData();
    fd.append("mode", "present");
    fd.append("lang", practiceLang());
    fd.append("course", state.form.course || "");
    fd.append("qcount", String(state.form.qcount || 3));
    fd.append("transcript", talk);
    if (PRES.group) fd.append("group", String(PRES.group));
    if (state.slides) fd.append("slides", state.slides.text);
    let data = null;
    try { const res = await fetch("api/start", { method: "POST", body: fd, signal: AbortSignal.timeout(60000) }); if (res.ok) data = await res.json(); } catch (e) { /* sample below */ }
    if (route() !== "present") return;
    const qs = data && Array.isArray(data.questions) && data.questions.length ? data.questions
      : I18N[practiceLang()].qa.slice(0, state.form.qcount || 3).map((q, i) => ({ id: `q${i + 1}`, stage: i + 1, text: q[1] }));
    state.session = newSession({ session_id: data && data.session_id, mock: !data || !!data.mock, questions: qs });
    state.session.kind = "present";
    state.session.warm = "done";
    state.phase = "qa";
    STT.finals = []; STT.partial = ""; ANS.note = "";
    sayThenListen(qs[0].text);
  }
  function presentNext(ses, q, text) {
    ses.answers.push({ question_id: q.id, question: q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    STT.finals = []; STT.partial = "";
    if (ses.idx + 1 >= ses.questions.length) { ses.done = true; sayThenListen(t.presEnd); return; }
    ses.idx++;
    sayThenListen(ses.questions[ses.idx].text);
  }
  const PRES = { talk: "", warm: "", group: null };   // warm: "ask" while the professor waits for the group number

  // The interviewer says something, then the microphone opens for the answer.
  async function sayThenListen(text) {
    stopListening();
    ANS.mode = "speaking";
    render();
    await speak(text, practiceLang());
    if ((route() !== "interview" && route() !== "present") || ANS.mode !== "speaking") return;
    ANS.mode = "idle";
    if (state.session && state.session.done) { ANS.mode = "done"; render(); return; }
    startListening();
  }

  async function submitAnswer() {
    const ses = state.session;
    const warmP = route() === "present" && PRES.warm === "ask";
    if (!warmP && (!ses || ANS.mode === "thinking" || ses.done)) return;
    const box = $("typedAnswer");
    if (box) ANS.typed = box.value;
    stopListening();
    const text = (STT.status === "ready" && !ANS.typed.trim() ? heardText() : ANS.typed || heardText()).trim();
    if (!text) {   // nothing heard: say so and listen again right away
      ANS.mode = "idle";
      startListening().then(() => { ANS.note = t.ansEmpty; paintTx(); });
      return;
    }
    if (warmP) return warmUpPresent(text);
    if (ses.warm === "ask") return warmUpInterview(ses, text);
    const q = ses.questions[ses.idx];
    const qid = ses.follow ? `${q.id}-f${ses.used}` : q.id;
    if (route() === "present") return presentNext(ses, q, text);
    ses.answers.push({ question_id: qid, question: ses.follow || q.text, transcript: text });
    if (REC.run) REC.run.speech += text + "\n";
    ANS.mode = "thinking"; ANS.note = "";
    render();
    let r = null;
    try {
      const res = await fetch("api/answer", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),   // AI too slow: move on
        body: JSON.stringify({
          lang: practiceLang(), track: I18N.en.tracks[state.form.track][0], session_id: ses.id,
          question_id: qid, question: q.text, follow_up: ses.follow || "", follow_ups_used: ses.used,
          total: ses.questions.length, transcript: text, name: ses.name || "",
        }),
      });
      if (res.ok) r = await res.json();
    } catch (e) { /* offline: move on below */ }
    if (state.session !== ses || route() !== "interview") return;
    const last = ses.idx + 1 >= ses.questions.length;
    if (!r || !r.decision) r = { decision: last ? "end" : "next", reply: "" };
    if (r.expression === "smile") IVS.smileUntil = performance.now() + 2500;
    const reply = String(r.reply || "").trim();
    let say;
    if (r.decision === "follow_up" && r.question && r.question.text && ses.used < 1) {
      ses.used = 1;
      ses.follow = r.question.text;
      say = ses.follow;
    } else if (r.decision === "end" || last) {
      ses.done = true; ses.follow = null;
      say = (reply ? reply + " " : "") + t.ivEnd;
    } else {
      ses.idx++; ses.used = 0; ses.follow = null;
      say = (reply ? reply + " " : "") + currentQuestion().text;
    }
    STT.finals = []; STT.partial = "";
    sayThenListen(say);
  }

  // keep typed text when the page re-renders (heart-rate alert, music panel)
  document.addEventListener("input", (e) => { if (e.target.id === "typedAnswer") ANS.typed = e.target.value; });
  // ---------- warm-up: one ungraded exchange after the resting heart rate, like a real interview or class ----------
  // Not during the measurement: talking raises the heart rate and moves the head (the teammate's protocol is silent too).
  function warmUpInterview(ses, text) {
    ses.name = guessName(text);
    ses.warm = "done";
    STT.finals = []; STT.partial = "";
    const hi = ses.name ? t.warmReplyI.replace("{name}", ses.name) : t.warmReplyNoName;
    sayThenListen(hi + " " + currentQuestion().text);
  }
  function warmUpPresent(text) {
    PRES.group = guessGroup(text);
    PRES.warm = "done";
    STT.finals = []; STT.partial = "";
    seconds = 0;
    const el = $("timer");
    if (el) el.textContent = fmt(0);
    sayThenListen(PRES.group ? t.warmReplyP.replace("{n}", PRES.group) : t.warmReplyPNo);
  }
  // "我叫王小明" / "叫我小明就好" / "王小明" / "My name is Alex" -> the name; "" when unsure (then no name is used)
  function guessName(text) {
    const s = String(text).replace(/[，。！？、,.!?]/g, " ").trim();
    let m = /(?:我叫做|我叫|我是|叫我|名字是|名字叫|我姓)\s*([\u4e00-\u9fff]{1,8})/.exec(s);
    let name = m ? m[1] : "";
    if (!name) { m = /(?:my name is|i am|i'm|call me|this is)\s+([a-z][a-z-]{0,19})/i.exec(s); if (m) name = m[1]; }
    if (!name) {
      const bare = s.replace(/\s+/g, " ").trim();
      if (/^[\u4e00-\u9fff]{2,4}$/.test(bare)) name = bare;
      else if (/^[a-z]+( [a-z]+)?$/i.test(bare) && bare.length <= 20) name = bare.split(" ")[0];
    }
    if (!name) return "";
    name = name.replace(/(就好了?|就可以了?|就行|喔|哦|啦|呀|吧|同學|今年.*|來自.*|目前.*)$/, "");
    if (name.includes("的")) name = name.split("的").pop();
    if (/^[\u4e00-\u9fff]+$/.test(name) && name.length > 4) name = name.slice(0, 3);
    if (/^[a-z]/i.test(name)) name = name[0].toUpperCase() + name.slice(1).toLowerCase();
    return name.length >= 1 && name.length <= 20 ? name : "";
  }
  const ZH_DIGIT = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const EN_NUM = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  function zhNumber(x) {   // "3" / "三" / "十二" / "二十" -> number (1-99)
    if (/^\d+$/.test(x)) return Number(x);
    const m = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(x);
    if (m) return (m[1] ? ZH_DIGIT[m[1]] : 1) * 10 + (m[2] ? ZH_DIGIT[m[2]] : 0);
    return x.length === 1 && x in ZH_DIGIT ? ZH_DIGIT[x] : null;
  }
  // "我們是第三組" / "第 3 組" / "三組" / "group 5" / "5" -> group number; null when unsure
  function guessGroup(text) {
    const s = String(text);
    let n = null;
    const m = /第?\s*([0-9]{1,2}|[一二兩三四五六七八九十]{1,3})\s*組/.exec(s);
    if (m) n = zhNumber(m[1]);
    if (n === null) {
      const e = new RegExp(`group\\s*(?:number\\s*)?(\\d{1,2}|${EN_NUM.join("|")})`, "i").exec(s);
      if (e) n = /\d/.test(e[1]) ? Number(e[1]) : EN_NUM.indexOf(e[1].toLowerCase()) + 1;
    }
    if (n === null) {
      // a short answer that is just a number: "3" / "三" / "我們三"
      const d = /^\D*?(\d{1,2})\D*$/.exec(s) || /^[^一二兩三四五六七八九十]*([一二兩三四五六七八九十]{1,3})[^一二兩三四五六七八九十]*$/.exec(s);
      if (d && s.length <= 12) n = zhNumber(d[1]);
    }
    return n && n > 0 && n < 100 ? n : null;
  }

  function transcriptBox(title) {
    return STT.status !== "ready" && (ANS.mode === "listening" || ANS.mode === "idle")
      ? `<textarea id="typedAnswer" class="tx-type" rows="4" placeholder="${esc(t.typePh)}">${esc(ANS.typed)}</textarea>`
      : `<div class="tx" id="liveTx" aria-live="polite"><span class="tx-head"><span class="muted">${esc(title)}</span>${STT.on ? `<span class="mic-level" title="${esc(t.micLevel)}" aria-hidden="true"><i id="micLvl"></i></span>` : ""}</span><span id="txText"></span></div>`;
  }
  // The answer card under the question: live transcript (or a text box) and the buttons for the current step
  function answerBlock() {
    const ses = state.session;
    if (ses && ses.done && ANS.mode !== "speaking") {
      return `<div class="tx"><b>${esc(route() === "present" ? t.presEnd : t.ended)}</b></div>
        <div class="acts"><a class="btn primary" href="#report">${esc(t.toReport)}</a></div>`;
    }
    const listening = ANS.mode === "listening";
    const tx = transcriptBox(t.liveTx);
    const btn = ANS.mode === "thinking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansThinking)}</button>`
      : ANS.mode === "speaking" ? `<button type="button" class="btn dark" disabled>${esc(t.ansSpeaking)}</button>`
      : listening ? `<button type="button" class="btn dark" data-action="ansDone"><span class="rec-dot"></span>${esc(t.ansDone)}</button>`
      : `<button type="button" class="btn dark" data-action="ansStart"><span class="rec-dot"></span>${esc(t.ansStart)}</button>`;
    return `${tx}
      <p class="note tx-note" id="txNote" role="status"></p>
      <div class="acts">${btn}<button type="button" class="btn" data-action="speak"${ANS.mode === "thinking" ? " disabled" : ""}>${esc(t.repeat)}</button></div>`;
  }

  // Live text and status line, updated in place many times a second (no full re-render)
  function paintTx() {
    const el = $("txText"), note = $("txNote");
    if (note) {
      note.textContent = ANS.note
        || (STT.status === "loading" ? t.sttLoading.replace("{p}", STT.pct)
        : STT.status === "fail" ? t.sttFail
        : ANS.mode === "listening" ? t.ansListening : "");
    }
    if (!el) return;
    const finals = STT.finals.map(tidyText).filter(Boolean);
    const partial = STT.partial ? tidyText(STT.partial) : "";
    if (!finals.length && !partial) { el.className = "muted"; el.textContent = ANS.mode === "listening" ? "…" : t.txIdle; return; }
    el.className = "";
    el.textContent = finals.join(practiceLang() === "en" ? ". " : "，") + (finals.length && partial ? (practiceLang() === "en" ? ". " : "，") : "");
    if (partial) { const sp = document.createElement("span"); sp.className = "tx-partial"; sp.textContent = partial; el.appendChild(sp); }
  }

  // ---------- text to speech (browser built-in, free, no API key) ----------
  // The interviewer plays the "talk" loop while speaking.
  // Picks the most natural voice the browser has. Edge ships free neural voices
  // ("Microsoft HsiaoChen Online (Natural)" for zh-TW), so Edge sounds best.
  const tts = window.speechSynthesis || null;
  let voices = [];
  const loadVoices = () => { voices = tts ? tts.getVoices() : []; };
  if (tts) { loadVoices(); tts.addEventListener("voiceschanged", loadVoices); }
  // Chrome loads the voice list asynchronously; wait up to 1 s for it on the first call.
  const voicesReady = () => voices.length ? Promise.resolve() : new Promise((res) => {
    const to = setTimeout(res, 1000);
    tts.addEventListener("voiceschanged", () => { clearTimeout(to); loadVoices(); res(); }, { once: true });
  });

  function pickVoice(lang) {
    // Taiwan Mandarin first, always: region outweighs voice quality.
    // zh-HK is left out on purpose (those voices speak Cantonese); zh-CN is Mandarin with a mainland accent, last resort.
    const want = lang === "en" ? ["en-US", "en-GB", "en"] : ["zh-TW", "zh-CN", "zh"];
    const norm = (v) => v.lang.replace("_", "-").toLowerCase();
    const score = (v) => {
      const i = want.findIndex((w) => norm(v).startsWith(w.toLowerCase()));
      if (i < 0 || (lang !== "en" && /^zh-(hk|yue)/.test(norm(v)))) return -1;
      let s = (want.length - i) * 1000;                    // region first
      if (/natural|online|neural/i.test(v.name)) s += 100; // neural voices (Edge, some Windows/Android)
      else if (/google/i.test(v.name)) s += 50;           // Chrome's network voices
      else if (/premium|enhanced/i.test(v.name)) s += 40; // Apple's better voices
      // the interviewer is a woman: prefer female voices
      // (Edge 曉臻/曉雨 = HsiaoChen/HsiaoYu, Windows Hanhan/Yating, Apple Mei-Jia; English Jenny/Aria/Samantha)
      if (/曉臻|曉雨|hsiaochen|hsiaoyu|hanhan|yating|mei-?jia|jenny|aria|samantha/i.test(v.name)) s += 5;
      return s;
    };
    let best = null, bestScore = -1;
    voices.forEach((v) => { const s = score(v); if (s > bestScore) { best = v; bestScore = s; } });
    return best;
  }

  // Split into sentences so long text isn't cut off (Chrome stops a single utterance after ~15 s).
  // 60 characters is about 12 s of spoken Chinese.
  function chunks(text, max = 60) {
    const parts = text.match(/[^。！？!?；;\n]+[。！？!?；;]*|\n+/g) || [text];
    const out = [];
    parts.forEach((p) => {
      p = p.trim();
      if (!p) return;
      const last = out[out.length - 1];
      if (last && last.length + p.length <= max) out[out.length - 1] = last + " " + p;
      else for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max));
    });
    return out;
  }

  // speak(text, lang): reads text aloud; later the interview turn loop will call this with each new question.
  // Returns a promise that resolves when speaking ends (or is stopped).
  let speakRun = 0;
  async function speak(text = currentQuestion().text, lang = state.lang) {
    if (!tts) return;
    const run = ++speakRun;          // a newer call cancels this one
    tts.cancel();
    await voicesReady();
    if (run !== speakRun) return;
    const voice = pickVoice(lang);
    const parts = chunks(text);
    return new Promise((resolve) => {
      // Some browsers never fire "end" (no voice installed, tab in the background): give up after a generous time
      // so the microphone still opens. About 0.35 s per character covers slow Chinese speech.
      const guard = setTimeout(() => done(), 5000 + text.length * 350);
      const done = () => { clearTimeout(guard); if (run === speakRun) setTalking(false); resolve(); };
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p);
        u.lang = voice ? voice.lang : (lang === "en" ? "en-US" : "zh-TW");
        if (voice) u.voice = voice;
        const vc = IV_VOICE[ivId()] || [1, 1];   // each interviewer keeps the same pitch and speed
        u.pitch = vc[0]; u.rate = vc[1];
        if (i === 0) u.onstart = () => { if (run === speakRun) setTalking(true); };
        // cancel() fires "end"/"error" on old utterances late, so events from old runs are ignored
        if (i === parts.length - 1) u.onend = done;
        u.onerror = (e) => { if (e.error !== "interrupted" && e.error !== "canceled") done(); else resolve(); };
        tts.speak(u);
      });
    });
  }
  function stopSpeaking() {
    speakRun++;
    if (tts) tts.cancel();
    setTalking(false);
  }
  window.coachSpeak = speak;   // handy for testing in the console: coachSpeak("你好")

  // ---------- events ----------
  document.addEventListener("click", (e) => {
    const langBtn = e.target.closest("[data-lang]");
    if (langBtn) {
      state.lang = langBtn.dataset.lang;
      t = I18N[state.lang];
      saveLang(state.lang);
      render();
      return;
    }
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    if (a === "mode") { if (state.mode !== el.dataset.value) { state.mode = el.dataset.value; render(); } }
    else if (a === "cam") toggleCamera();
    else if (a === "music") { state.panel = "music"; render(); startMusic(); }
    else if (a === "dismiss") {
      // "No thanks" on the prompt: stay quiet until the next question. "Stop music" just stops.
      if (state.panel === "alert") HR.quietQ = questionNo();
      stopMusic(); state.panel = "none"; HR.alertPct = 0; render();
    }
    else if (a === "skipRest") finishRest(true);
    else if (a === "toQa") presentDone();
    else if (a === "toTalk") {   // present again: clear the talk and the questions
      stopSpeaking(); stopListening();
      state.phase = "talk"; state.session = null; STT.finals = []; STT.partial = ""; ANS.mode = "idle"; ANS.note = "";
      seconds = 0; render(); startListening();
    }
    else if (a === "sel") { state.sel = Number(el.dataset.value); render(); }
    else if (a === "speak") sayThenListen(route() === "present" && PRES.warm === "ask" ? t.warmAskP : currentQuestion().text);
    else if (a === "ansStart") startListening();
    else if (a === "ansDone") submitAnswer();
    else if (a === "start") startInterview(el);
    else if (a === "speakLang" || a === "qcount") {
      state.form[a] = a === "qcount" ? Number(el.dataset.value) : el.dataset.value;
      el.parentElement.querySelectorAll("[role=radio]").forEach((b) => b.setAttribute("aria-checked", b === el));
    }
    else if (a === "pick") { const inp = $(el.dataset.value + "File"); if (inp) inp.click(); }
    else if (a === "unfile") removeUpload(el.dataset.value);
    else if (a === "aiRetry") { if (state.session) { state.session.report = null; state.session.reportTries = 0; } render(); }
  });

  // File chosen with the upload button
  document.addEventListener("change", (e) => {
    const key = e.target.dataset && e.target.dataset.upload;
    if (!key) return;
    const file = e.target.files[0];
    e.target.value = "";  // allow choosing the same file again
    handleUpload(key, file);
  });

  // Drag a file onto the job description / resume text box (plain text drops still work normally)
  const dropTarget = (e) => (e.target.closest ? e.target.closest("textarea[data-drop], [data-drop-card]") : null);
  document.addEventListener("dragover", (e) => {
    const ta = dropTarget(e);
    if (ta) { e.preventDefault(); ta.classList.add("dragging"); }
  });
  document.addEventListener("dragleave", (e) => { const ta = dropTarget(e); if (ta) ta.classList.remove("dragging"); });
  document.addEventListener("drop", (e) => {
    const ta = dropTarget(e);
    if (!ta) return;
    ta.classList.remove("dragging");
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    handleUpload(ta.dataset.field || ta.dataset.key, e.dataTransfer.files[0]);
  });


  // Setup form: remember values; changing the field swaps the position list in place (no re-render).
  document.addEventListener("input", (e) => {
    const k = e.target.dataset && e.target.dataset.field;
    if (!k) return;
    if (k === "track") {
      state.form.track = Number(e.target.value);
      state.form.job = 0;
      const js = $("jobSel");
      if (js) js.innerHTML = jobOptions();
    } else if (k === "job") state.form.job = Number(e.target.value);
    else if (k === "volume") {
      state.volume = Number(e.target.value);
      if (coach) coach.setVolume(state.volume / 100);
    }
    else if (k === "relax") state.form.relax = e.target.checked;
    else {
      state.form[k] = e.target.value;
      if (ATTACH[k]) refreshReady();
      const c = $(k + "Count");
      if (c) c.textContent = `${e.target.value.length} / ${e.target.maxLength}`;
    }
  });

  window.addEventListener("hashchange", onRouteChange);
  onRouteChange();
})();
