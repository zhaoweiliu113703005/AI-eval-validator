// ============================================================
// [AI Coach 複製版] ME-rPPG 深度學習引擎的「佔位替身」（stub）
//
// 背景：
//   原專案除了用 POS（一種用數學公式從臉部顏色變化算心跳的方法）之外，
//   還會同時跑 ME-rPPG（一個用深度學習模型算心跳的方法）來互相比較。
//   AI 臨場教練網站只用 POS（這也是原專案的預設），
//   所以這裡放一個「什麼都不做」的假類別，讓 rppg.js 不用改任何程式碼，
//   同時省下約 30 MB 的模型檔和 onnxruntime（在瀏覽器跑 AI 模型的函式庫）的下載。
//
// 效果：
//   這個類別永遠回報狀態 "off"（關閉），rppg.js 看到之後就會全部改用 POS 來算心率。
// ============================================================

// MeRppg：假的 ME-rPPG 引擎。欄位和方法的名字跟真的版本一樣，
// 這樣 rppg.js 呼叫它們時不會出錯，但每個方法都只是空的或回傳「沒有結果」。
export class MeRppg {
  // 建構子：設定 rppg.js 會讀到的欄位，全部都是「沒在運作」的值。
  constructor() {
    // status = 'off'：告訴 rppg.js 這個引擎沒有啟用
    // error / info：錯誤訊息與模型資訊（都沒有，所以是 null）
    // warmLeft：真版本中「模型暖機還剩幾格畫面」，這裡是 0
    // stats：統計資料（空物件）；onBvp：收到脈搏波形時要呼叫的函式（沒有）
    this.status = 'off';
    this.error = null;
    this.info = null;
    this.warmLeft = 0;
    this.stats = {};
    this.onBvp = null;
  }
  // 以下方法在真版本中分別負責：
  //   load()      載入模型          reset()      清空內部資料
  //   cropBox()   算出臉部裁切框    pushVideo()  / pushRgba() 餵入一格影像
  //   analyze()   算出心率          timing()     回報運算花了多久
  // 在替身裡全部不做事：cropBox / timing 回傳 null，
  // analyze 回傳 { ready: false, progress: 0 }，表示「還沒準備好、進度 0」。
  load() {}
  reset() {}
  cropBox() { return null; }
  pushVideo() {}
  pushRgba() {}
  analyze() { return { ready: false, progress: 0 }; }
  timing() { return null; }
}
