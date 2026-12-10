// worker/api/agnes.js：後端三個 API（start.js、answer.js、report.js）共用的工具函式。
//
// 主要內容：
//   1. chat()：呼叫 Agnes 文字模型（AI 大型語言模型）。它的 API 格式和 OpenAI 的聊天 API 相容
//      （送一段「系統指示」和一段「使用者訊息」，拿回模型寫的文字）。內建「重試」和「逾時」處理。
//   2. errorReason()：把錯誤轉成簡短的原因代碼，給前端顯示和伺服器紀錄用。
//   3. parseJson()：把模型回覆的文字轉成 JSON 物件（容忍模型多寫的字）。
//   4. PERSONAS / persona()：每個應徵領域對應的面試官角色（職稱 + 說話風格），以及報告模式的教授。
//   5. fileText() / docxText()：把使用者上傳的 .txt / .md / .docx 檔案轉成純文字。
//   6. json()：把資料包成 JSON 格式的 HTTP 回應。
//
// 關於 API 金鑰：金鑰存放在 Cloudflare 的秘密設定 AI_API_KEY 裡（在 Cloudflare 後台設定）。
// 它只留在 Worker（伺服器端）裡使用，絕不會傳給瀏覽器，也絕不會寫進紀錄（log）或錯誤訊息中。

// Agnes 聊天 API 的網址（把對話送到這裡，模型會回覆）
const CHAT_URL = "https://apihub.agnes-ai.com/v1/chat/completions";
// 使用的模型名稱（flash 版本速度較快）；有 export 匯出，其他檔案需要時也能讀到，目前只在下面的 chat() 裡使用
export const MODEL = "agnes-3.0-flash";

/** One chat call. Retries (up to `tries` attempts in all) when Agnes is busy (429 / 5xx) or slow. Returns the reply text. */
// 上面那行英文說明的中文版：
// 呼叫一次 Agnes 聊天模型，回傳模型回覆的文字。
// 如果 Agnes 太忙（HTTP 429「請求太多」或 5xx「伺服器錯誤」）或回應太慢（逾時），會自動重試，
// 「總共」最多嘗試 tries 次（包含第一次）。
//   輸入：
//     env：Worker 的環境設定，從裡面拿 AI_API_KEY
//     system：系統指示（告訴模型扮演誰、要怎麼回答、輸出什麼格式）
//     user：使用者訊息（這次實際要處理的內容，例如題目和應徵者的回答）
//     maxTokens：回覆長度上限（token 是模型計算文字的單位，大約一個中文字或半個英文單字）
//     timeoutMs：每次嘗試最多等幾毫秒（45000 毫秒 = 45 秒），超過就放棄這次
//     tries：總共最多嘗試幾次
//   輸出：模型回覆的文字（字串）；全部失敗時丟出（throw）最後一次的錯誤。
export async function chat(env, system, user, { maxTokens = 600, timeoutMs = 45000, tries = 3 } = {}) {
  // last：記住最近一次的錯誤，全部失敗時丟出；wait：下次重試前要等幾毫秒
  let last = null, wait = 0;
  for (let attempt = 0; attempt < tries; attempt++) {
    // 第一次（attempt = 0）不用等；之後每次重試前先暫停 wait 毫秒，給 Agnes 喘口氣
    if (attempt) await new Promise((r) => setTimeout(r, wait));
    let res;
    try {
      // 送出 POST 請求：
      //   Authorization 標頭帶上金鑰（Bearer 是一種常見的金鑰傳遞格式）
      //   body 是 JSON：模型名稱、長度上限、不用串流（stream: false，一次拿到完整回覆）、
      //   以及兩則訊息（system 系統指示 + user 使用者訊息）
      //   signal：設定逾時，超過 timeoutMs 會自動中斷這次請求
      res = await fetch(CHAT_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.AI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL, max_tokens: maxTokens, stream: false,
          messages: [{ role: "system", content: system }, { role: "user", content: user }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // 連線失敗或逾時（逾時的錯誤名稱是 "TimeoutError"）：只記下錯誤的「名稱」，
      // 不記完整內容，避免不小心把請求細節寫進紀錄；然後 continue 進入下一次重試
      last = new Error("Agnes request failed: " + (e && e.name));
      continue;
    }
    // res.ok 代表 HTTP 狀態碼是 200～299（成功）
    if (res.ok) {
      // 把回應解析成 JSON；解析失敗就當作 null
      const j = await res.json().catch(() => null);
      // 一層一層安全地取出回覆文字：j.choices[0].message.content
      // （每一層都先確認存在，避免某層不存在時程式直接當掉）
      const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      // 有拿到非空白的文字就回傳，結束函式
      if (typeof text === "string" && text.trim()) return text;
      // 成功卻沒有內容：重試大概也沒用，直接丟出錯誤
      throw new Error("Agnes returned an empty reply");
    }
    // 走到這裡代表 HTTP 失敗。
    // 只保留 Agnes 回傳的簡短錯誤代碼（例如 rate_limit_exceeded「超過速率限制」），
    // 絕不保留請求內容或金鑰。
    let code = "";
    // 嘗試把錯誤回應解析成 JSON，取出 error.code 或 error.type；如果回應不是 JSON 就忽略
    try { const e = JSON.parse(await res.text()).error; code = String((e && (e.code || e.type)) || ""); } catch { /* 回應不是 JSON，忽略 */ }
    // 組成錯誤訊息，例如 "Agnes HTTP 429 rate_limit_exceeded"。
    // 錯誤代碼只保留英文字母、數字、底線、點和減號，最多 40 個字元，避免奇怪內容混進紀錄
    last = new Error(`Agnes HTTP ${res.status}${code ? " " + code.replace(/[^\w.-]/g, "").slice(0, 40) : ""}`);
    // 不是 429 也不是 5xx（例如 401 金鑰錯誤、400 請求格式錯誤）：再試幾次也不會變好，直接跳出迴圈
    if (res.status !== 429 && res.status < 500) break;   // 金鑰錯誤或請求有問題，重試也不會好轉
    // Agnes 可能會在 retry-after 標頭告訴我們「幾秒後再來」
    const after = Number(res.headers.get("retry-after"));   // Agnes 要求我們等待的秒數
    // 決定下次重試前要等多久：
    //   有合理的 retry-after 就照它的秒數等（但最多 20 秒），換算成毫秒；
    //   沒有的話就越等越久：第 1 次失敗後等 2 秒、第 2 次後等 4 秒……
    wait = Number.isFinite(after) && after > 0 ? Math.min(after, 20) * 1000 : 2000 * (attempt + 1);
  }
  // 所有嘗試都失敗了（或遇到不值得重試的錯誤）：丟出最後一次的錯誤，讓呼叫的人處理
  throw last;
}

/** Short reason for the browser and the logs, e.g. "agnes_http_429_rate_limit_exceeded" / "bad_json". */
// 上面那行英文說明的中文版：
// 把錯誤物件轉成一個簡短的原因代碼，給瀏覽器（前端）和伺服器紀錄使用。
//   輸入 e：chat() 或 parseJson() 丟出的錯誤
//   輸出：例如
//     "bad_json"：模型有回覆，但內容不是正確的 JSON（JSON.parse 會丟出 SyntaxError）
//     "agnes_http_429_rate_limit_exceeded"：Agnes 回了 HTTP 429，錯誤代碼是 rate_limit_exceeded
//     "agnes_unreachable"：其他情況，例如連不上、逾時、回覆是空的
export function errorReason(e) {
  if (e instanceof SyntaxError) return "bad_json";
  // 用正規表示式從錯誤訊息 "Agnes HTTP 429 rate_limit_exceeded" 抓出狀態碼（m[1]）和錯誤代碼（m[2]，可能沒有）
  const m = /^Agnes HTTP (\d+)(?: (\S+))?/.exec((e && e.message) || "");
  return m ? `agnes_http_${m[1]}${m[2] ? "_" + m[2] : ""}` : "agnes_unreachable";
}

/** The model is asked for JSON; tolerate code fences or a few words around it. Throws when there is none. */
// 上面那行英文說明的中文版：
// 我們要求模型用 JSON 格式回答，但模型有時會在前後多加東西，例如 ```json 程式碼框，
// 或是「好的，以下是結果：」之類的話。這個函式會容忍這些多餘的文字。
//   輸入 raw：模型回覆的原始文字
//   輸出：解析好的 JavaScript 物件
//   如果裡面根本沒有合法的 JSON，JSON.parse 會丟出 SyntaxError（errorReason 會把它轉成 "bad_json"）
export function parseJson(raw) {
  const s = String(raw);
  // 找出從第一個 "{" 到最後一個 "}" 的那一段（[\s\S]* 代表任何字元，包含換行）
  const m = s.match(/\{[\s\S]*\}/);
  // 找得到就只解析那一段；找不到就整段拿去解析（通常會失敗並丟出錯誤）
  return JSON.parse(m ? m[0] : s);
}

// ---------- 面試官角色（persona）：和設定頁一樣的六個應徵領域（另外加上課堂報告模式用的教授） ----------
// 用設定表單送來的「英文領域名稱」來對應（所以下面的 key 必須和表單送出的值完全一樣）。
// 每個角色都有中文版（zh）和英文版（en），各是一個陣列：[職稱 role, 說話風格 style]。
// style 會放進給模型的指示裡，告訴模型這位面試官說話的方式和關心的重點。
const PERSONAS = {
  // 金融：投資銀行副總裁，重視數字與邏輯（也是找不到領域時的預設角色）
  "Finance": {
    zh: ["投資銀行的副總裁", "說話正式、精準，重視數字和邏輯，追問時會要求具體金額或比例。"],
    en: ["vice president at an investment bank", "Formal and precise; cares about numbers and logic; follow-ups ask for concrete amounts or percentages."],
  },
  // 商管 / 顧問 / 行銷：管理顧問公司經理，重視架構與結論
  "Business / Consulting / Marketing": {
    zh: ["管理顧問公司的經理", "節奏快、有條理，重視架構和結論，喜歡問「所以重點是什麼」。"],
    en: ["manager at a management consulting firm", "Fast-paced and structured; cares about frameworks and conclusions; likes to ask \"so what is the key point?\""],
  },
  // 軟體 / 資料：技術主管，重視技術細節與實際貢獻
  "Software / Data": {
    zh: ["軟體公司的技術主管", "口氣輕鬆直接，重視技術細節和你實際做了什麼，會追問技術選擇的理由。"],
    en: ["engineering lead at a software company", "Relaxed and direct; cares about technical details and what you actually did; asks why you made technical choices."],
  },
  // 人資 / 使用者研究：人資經理，語氣溫和，重視動機與人際
  "HR / User Research": {
    zh: ["企業的人資經理", "語氣溫和、會鼓勵，重視動機、人際互動和自我覺察。"],
    en: ["HR manager at a company", "Warm and encouraging; cares about motivation, teamwork, and self-awareness."],
  },
  // 公共政策 / 國際組織：智庫資深研究員，重視證據與分析方法
  "Public Policy / International Organizations": {
    zh: ["智庫的資深研究員", "沉穩、講究證據，重視分析方法和對議題的理解，會問「你的依據是什麼」。"],
    en: ["senior researcher at a think tank", "Calm and evidence-minded; cares about analytical method and understanding of issues; asks \"what is your evidence?\""],
  },
  // 國際企業：跨國企業業務經理，重視溝通與跨文化經驗
  "International Business": {
    zh: ["跨國企業的業務經理", "自信、外向，重視溝通和跨文化經驗，偶爾會夾一兩個英文詞。"],
    en: ["sales manager at a multinational company", "Confident and outgoing; cares about communication and cross-cultural experience."],
  },
  // 課堂報告模式專用：扮演聽學生報告的大學教授
  professor: {
    zh: ["大學教授", "像在課堂上聽學生報告，問題清楚、有耐心，會追問概念定義、研究方法和資料來源，也會指出推論的漏洞。"],
    en: ["university professor", "Listens like a teacher in class; clear and patient; asks about definitions, methods, and data sources, and points out gaps in reasoning."],
  },
};
// 依照應徵領域和語言，取出面試官的職稱和說話風格。
//   輸入：
//     track：英文領域名稱（例如 "Finance"），報告模式傳入 "professor"
//     lang：語言，"en" 用英文版，其他任何值都用中文版
//   輸出：{ role: 職稱, style: 說話風格 }
// 如果 track 不在表裡（例如表單送來空值），就預設使用 Finance（金融）的面試官。
export function persona(track, lang) {
  const p = PERSONAS[track] || PERSONAS.Finance;
  // 陣列解構：把 [職稱, 風格] 兩個元素分別放進 role 和 style 兩個變數
  const [role, style] = p[lang === "en" ? "en" : "zh"];
  return { role, style };
}

// ---------- 上傳的檔案 → 純文字 ----------
// .txt / .md 檔直接讀出文字；.docx（Word 檔）在這裡自己解壓縮，讀出裡面的 word/document.xml。
// PDF 和圖片目前還讀不了，會回傳一段說明（note），這時就改用使用者在文字框貼上的內容。

// 每個檔案最多只取前 6000 個字元，避免內容太長、送給模型時超過限制或花太多錢
const MAX_TEXT = 6000;
// 把一個上傳的檔案轉成純文字。
//   輸入 file：從表單取出的檔案物件（File）；使用者沒上傳時可能是 null 或空字串
//   輸出：{ text: 讀到的文字（讀不到就是空字串）, note: 給使用者的提示（沒問題就是 null） }
export async function fileText(file) {
  // 沒有檔案、不是檔案物件、或檔案大小是 0：當作沒上傳，回傳空文字、沒有提示
  if (!file || typeof file !== "object" || !file.size) return { text: "", note: null };
  // 檔名轉成小寫，方便比對副檔名（例如 .DOCX 也能認得）
  const name = String(file.name || "").toLowerCase();
  try {
    // 純文字檔：副檔名是 .txt / .md，或檔案類型以 "text/" 開頭 → 直接讀成文字，再截斷到 MAX_TEXT
    if (/\.(txt|md)$/.test(name) || (file.type || "").startsWith("text/")) return { text: (await file.text()).slice(0, MAX_TEXT), note: null };
    // Word 檔：先讀成原始位元組（arrayBuffer），交給 docxText() 解析，再截斷到 MAX_TEXT
    if (name.endsWith(".docx")) return { text: (await docxText(await file.arrayBuffer())).slice(0, MAX_TEXT), note: null };
  } catch (e) {
    // 讀取或解析途中出錯（例如檔案損壞）：回傳「無法讀取」的提示
    return { text: "", note: `${name}: could not be read` };
  }
  // 其他格式（PDF、圖片等）：目前不支援，提示使用者改成直接貼上文字
  return { text: "", note: `${name}: PDF and images cannot be read yet; paste the text instead` };
}

// .docx 檔其實是一個 zip 壓縮檔；Word 文件的內文放在壓縮檔裡的 word/document.xml（通常用 deflate 方式壓縮）。
// 這個函式不靠任何外部套件，自己照 zip 格式的規則找出這個檔案、解壓縮，再把 XML 標籤去掉，只留下文字。
//   輸入 buf：整個 .docx 檔的原始位元組（ArrayBuffer）
//   輸出：文件的純文字（字串）；格式不對或找不到內文時回傳空字串 ""
// zip 檔的結構（簡化說明）：
//   [每個檔案的「本地標頭」+ 壓縮後的資料] ... [中央目錄：每個檔案一筆紀錄] [中央目錄結尾紀錄 EOCD]
//   要找某個檔案，先從檔案最後面找到 EOCD，再由 EOCD 得知中央目錄在哪裡，逐筆看檔名。
// 下面的數字（例如 +10、+16、+42）都是 zip 格式規定的「欄位位置」（從紀錄開頭算起第幾個位元組）。
async function docxText(buf) {
  // u8：用「一個一個位元組」的方式看資料；dv（DataView）：可以一次讀 2 或 4 個位元組組成的數字
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let eocd = -1;   // 中央目錄結尾紀錄（End Of Central Directory）的位置，-1 表示還沒找到
  // 從檔案尾端往前找 EOCD 的「簽名」0x06054b50（zip 規定的固定標記）。
  // EOCD 至少 22 個位元組；後面最多可能接 65535 個位元組的註解，所以最多往前找 22 + 65535 = 65557 個位元組。
  // getUint32(i, true) 的 true 表示用「小端序」（little-endian，低位元組在前）讀數字，這是 zip 規定的格式。
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  // 找不到 EOCD：不是正常的 zip 檔
  if (eocd < 0) return "";
  // EOCD 第 10 個位元組：壓縮檔裡總共有幾個檔案
  const count = dv.getUint16(eocd + 10, true);
  // EOCD 第 16 個位元組：中央目錄從整個檔案的第幾個位元組開始；p 是目前讀到的位置
  let p = dv.getUint32(eocd + 16, true);
  // 逐筆讀中央目錄的紀錄（每筆固定部分 46 個位元組，後面接檔名等可變長度資料）
  for (let k = 0; k < count && p + 46 <= u8.length; k++) {
    // 每筆中央目錄紀錄都以簽名 0x02014b50 開頭；對不上就表示資料壞了，停止
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    // method：壓縮方式（0 = 沒壓縮、8 = deflate）；size：壓縮後的資料大小
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    // nlen：檔名長度；elen：額外欄位長度；clen：註解長度（用來算出下一筆紀錄在哪）
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    // local：這個檔案的「本地標頭」在整個 zip 裡的位置
    const local = dv.getUint32(p + 42, true);
    // 檔名就接在 46 個位元組的固定部分後面，把它從位元組解碼成文字
    const fname = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    // 找到 Word 內文所在的檔案了
    if (fname === "word/document.xml") {
      // 實際資料的起點 = 本地標頭位置 + 固定 30 個位元組 + 檔名長度（第 26 位元組）+ 額外欄位長度（第 28 位元組）
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      // 取出這段壓縮資料
      const data = u8.subarray(start, start + size);
      let xml;
      // 沒壓縮：直接解碼成文字
      if (method === 0) xml = new TextDecoder().decode(data);
      // deflate 壓縮：用瀏覽器 / Worker 內建的 DecompressionStream 解壓縮（"deflate-raw" 是 zip 使用的格式），
      // 再把解壓後的資料流讀成文字
      else if (method === 8) xml = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      // 其他少見的壓縮方式：不支援
      else return "";
      // 把 XML 整理成純文字，依序：
      //   1. </w:p>（段落結束）換成換行；<w:tab/>（定位字元）換成空格；<w:br/>（手動換行）換成換行
      //   2. 刪掉其餘所有 <...> 標籤
      //   3. 把 XML 的特殊字元代碼還原：&lt; → <、&gt; → >、&quot; → "、&apos; → '、&amp; → &
      //      （&amp; 一定要最後處理，否則像 "&amp;lt;" 會被錯誤地還原兩次）
      //   4. 連續 3 個以上的換行縮成 2 個（最多留一行空白），最後去掉頭尾空白
      return xml
        .replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, " ").replace(/<w:br\/>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
        .replace(/\n{3,}/g, "\n\n").trim();
    }
    // 不是我們要的檔案：跳到下一筆中央目錄紀錄（固定 46 位元組 + 檔名 + 額外欄位 + 註解）
    p += 46 + nlen + elen + clen;
  }
  // 整個壓縮檔都找不到 word/document.xml：不是正常的 Word 檔
  return "";
}

// 把資料包成 JSON 格式的 HTTP 回應，三個 API 回傳結果給瀏覽器時都用它。
//   輸入：data（要回傳的物件）、status（HTTP 狀態碼，預設 200 = 成功）
//   輸出：Response 物件
// 標頭說明：
//   content-type：告訴瀏覽器內容是 JSON、用 UTF-8 編碼（中文才不會亂碼）
//   cache-control: no-store：不要快取（暫存）這個回應，因為每次 AI 的結果都不一樣
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
