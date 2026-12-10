// POST /api/start（Cloudflare Worker 的一條路由，路由表請看 worker/index.js）
//
// 【這個檔案在做什麼】
// 使用者在「設定頁」按下開始後，前端（app.js 裡的 buildStartForm()）會把設定表單
// 打包成 multipart/form-data（一種可以同時傳文字和檔案的表單格式）送到這裡。
// 這支程式負責「出題」，有兩種模式：
//   1. 模擬面試模式：依照應徵領域、職缺、職缺說明（JD）、履歷，出 5 題面試題目。
//   2. 課堂報告模式（mode = "present"）：依照報告逐字稿、課程主題、投影片文字、組別，
//      由「教授」角色出 1～5 題（預設 3 題）報告後的提問。
//
// 【回傳格式】（JSON）
//   { session_id, lang, questions: [{ id: "q1", stage: 1, text }, ...], mock?, ai_error?, notes? }
//   - session_id：這次練習的隨機編號（UUID，一串不會重複的亂碼）。
//   - lang：練習語言，"zh"（中文）或 "en"（英文）。
//   - questions：題目清單，id 是 q1、q2…，stage 是第幾階段（對應面試頁上方的步驟小標籤）。
//   - mock：true 代表回傳的是內建範例題，不是 AI 寫的。
//   - ai_error / ai_reason：AI 呼叫失敗時會標記，並附上簡短原因（方便除錯）。
//   - notes：讀取上傳檔案時的提醒（例如 PDF 目前讀不出文字）。
//
// 【主要流程】
//   有設定 Cloudflare 的秘密變數 AI_API_KEY 時，交給 Agnes 模型（agnes-3.0-flash）依資料寫題目；
//   沒有金鑰、或 Agnes 失敗時，就改回傳內建範例題（mock fallback，「備案」的意思），
//   確保面試一定能開始，不會卡住。
//   API 金鑰只存在這裡的 env（伺服器端環境變數），絕對不會送到前端瀏覽器。

// 從共用工具檔 agnes.js 匯入：
//   chat：呼叫 Agnes 模型（送出 system 指令 + user 內容，拿回文字）
//   parseJson：把模型回的文字解析成 JSON 物件（容忍前後多出的字或程式碼框）
//   persona：依應徵領域挑面試官角色（職稱 role、說話風格 style）
//   fileText：把上傳的檔案（.txt / .md / .docx）轉成純文字
//   errorReason：把錯誤轉成簡短代碼，例如 "bad_json"
//   json：產生 JSON 格式的 HTTP 回應
import { chat, parseJson, persona, fileText, errorReason, json } from "./agnes.js";

// 內建範例題（mock）：沒有 AI 金鑰或 AI 失敗時使用。
// 中文、英文各一組，每組是一個函式：傳入職位名稱 job，回傳 5 題（stage 1～5）。
// 用函式的原因是題目裡要把職位名稱嵌進去，例如「為什麼想應徵『行銷企劃』」。
// 5 題依序對應：自我介紹、適任證明、時間壓力下的行為題、上任後的規劃、履歷深入。
const MOCK = {
  zh: (job) => [
    { stage: 1, text: `請先用一分鐘介紹自己，並說明你為什麼想應徵「${job}」。` },
    { stage: 2, text: `在你的經驗中，哪一段最能證明你適合「${job}」？` },
    { stage: 3, text: "分享一次你在很緊的期限下完成任務的經驗，你怎麼安排優先順序？" },
    { stage: 4, text: `如果你明天就開始擔任「${job}」，第一個月你會先做哪三件事？` },
    { stage: 5, text: "你履歷上最有成就感的一項經歷是什麼？你具體負責哪個部分？" },
  ],
  en: (job) => [
    { stage: 1, text: `Please introduce yourself in about a minute, and tell me why you are applying for ${job}.` },
    { stage: 2, text: `Which of your experiences best shows that you are a good fit for ${job}?` },
    { stage: 3, text: "Tell me about a time you finished a task under a very tight deadline. How did you set priorities?" },
    { stage: 4, text: `If you started as ${job} tomorrow, what three things would you do in your first month?` },
    { stage: 5, text: "What is the achievement on your resume you are most proud of, and what exactly was your part?" },
  ],
};

// 出題規則（給 AI 的提示詞 prompt，會接在 system 指令後面）。
// 這五個階段剛好對應面試頁上方的五個步驟小標籤（step pills）。
// 規則重點（中英文兩版內容相同，只有字數限制不同）：
//   - 題目順序：1 自我介紹、2 應徵動機、3 行為題（問過去真實經驗）、4 專業知識、5 履歷深入。
//   - 口語化、像面試官當面說話；每題 1～2 句，中文不超過 60 字、英文不超過 35 個字，一次只問一件事。
//   - 有職缺說明（JD）時，第 2～4 題要對準這個職缺最重視的能力。
//   - 有履歷時，第 5 題要點名履歷上的某段具體經歷；沒有履歷就問最有成就感的經歷。
//   - 不准編造履歷上沒有的經歷、公司或數字（避免 AI「幻覺」亂講）。
//   - JSON 字串裡不要用半形雙引號 "（會讓 JSON 格式壞掉），中文改用「」、英文改用單引號。
//   - 最後要求只輸出一個 JSON 物件，並給出範例格式，方便程式用 parseJson 解析。
// 注意：這些提示詞是程式的一部分，內容不要隨意修改，否則 AI 的出題品質和格式可能會改變。
const RULES = {
  zh: `請依下面的資料出 5 題面試題目，依序是：1 自我介紹、2 應徵動機、3 行為題、4 專業知識、5 履歷深入。
規則：
- 繁體中文口語，像面試官當面說話。每題 1 到 2 句、不超過 60 個字，一次只問一件事。
- 有職缺說明時，第 2 到第 4 題要對準這個職缺最重視的能力。
- 有履歷時，第 5 題要點名履歷上的一段具體經歷來問；沒有履歷就問對方最有成就感的經歷。
- 只能根據提供的資料提問，不要編造履歷上沒有的經歷、公司或數字。
- JSON 字串裡不要用半形雙引號 "，需要引號時用「」。
只輸出一個 JSON 物件，不要任何其他文字：
{"questions": [{"stage": 1, "text": "..."}, {"stage": 2, "text": "..."}, {"stage": 3, "text": "..."}, {"stage": 4, "text": "..."}, {"stage": 5, "text": "..."}]}`,
  en: `Write 5 interview questions from the information below, in this order: 1 self-introduction, 2 motivation, 3 behavioral, 4 technical knowledge, 5 resume deep dive.
Rules:
- Spoken English, as if you were talking to the candidate. Each question 1 to 2 sentences, at most 35 words, asking one thing at a time.
- If a job description is given, questions 2 to 4 target the skills this job values most.
- If a resume is given, question 5 names one specific experience from it; otherwise ask about the achievement they are most proud of.
- Only use the information provided. Never invent experiences, companies, or numbers that are not in the resume.
- Inside JSON strings use single quotes, never double quotes.
Output only one JSON object and nothing else:
{"questions": [{"stage": 1, "text": "..."}, {"stage": 2, "text": "..."}, {"stage": 3, "text": "..."}, {"stage": 4, "text": "..."}, {"stage": 5, "text": "..."}]}`,
};

// 上傳檔案大小上限：10 MB（10 × 1024 × 1024 位元組）。超過就拒絕，避免伺服器處理太大的檔案。
const MAX_FILE = 10 * 1024 * 1024;
// 職缺說明、履歷各自最多保留 6000 個字元，避免送給 AI 的內容太長（太長會變慢、變貴，也可能超過模型上限）。
const MAX_TEXT = 6000;

// 處理 POST /api/start 請求的主函式。
// 輸入：Cloudflare 傳進來的物件，裡面有 request（瀏覽器送來的請求）和 env（環境變數，含 AI_API_KEY）。
// 輸出：一個 HTTP 回應（JSON），內容是題目清單。
// 流程：讀表單 → 檢查檔案大小 → 若是報告模式就交給 presentQuestions → 沒金鑰就回範例題
//       → 整理 JD 和履歷 → 組出給 AI 的指令 → 呼叫 AI → 檢查結果 → 回傳；任何一步出錯就回範例題。
export async function onRequestPost({ request, env }) {
  // 先把請求內容解析成表單；如果格式不是 multipart/form-data，就回 400（請求格式錯誤）。
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data" }, 400);
  }

  // 練習語言：只有明確是 "en" 才用英文，其他情況一律當中文。
  const lang = form.get("lang") === "en" ? "en" : "zh";
  // 應徵領域（英文名稱，例如 "Finance"），用來挑面試官角色
  const track = String(form.get("track") || "").trim();          // 應徵領域的英文名稱
  // 職位（英文名稱），若使用者選「其他」則會是 "other"
  const job = String(form.get("job") || "").trim();              // 職位英文名稱，或 "other"（其他）
  // 同一個職位，但用練習語言顯示的名稱（例如中文練習時是「資料分析師」）
  const jobLabel = String(form.get("job_label") || "").trim();   // 同一個職位在練習語言中的名稱
  // 檢查兩個可能上傳的檔案（職缺說明檔、履歷檔），任一個超過 10 MB 就回 413（內容太大）。
  // typeof f === "object" 是用來分辨「真的檔案」和「普通文字欄位」。
  for (const key of ["jd_file", "resume_file"]) {
    const f = form.get(key);
    if (f && typeof f === "object" && f.size > MAX_FILE) return json({ error: `${key} is larger than 10 MB` }, 413);
  }
  // 決定題目裡要用的職位名稱，優先順序：練習語言的名稱 → 英文職位名稱（不是 "other" 時）
  // → 都沒有就用通稱「這個職位」/ "this position"。
  const jobName = jobLabel || (job && job !== "other" ? job : (lang === "en" ? "this position" : "這個職位"));
  // sample：產生「範例題」回應的小工具函式。
  // extra 是額外要附上的欄位（例如 ai_error、notes），用 ...extra 展開合併進回應。
  // 每題會補上 id（q1、q2…），i 從 0 開始所以要 +1。
  const sample = (extra) => json({
    mock: true, session_id: crypto.randomUUID(), lang, ...extra,
    questions: MOCK[lang](jobName).map((q, i) => ({ id: `q${i + 1}`, ...q })),
  });

  // 課堂報告模式：改由下面的 presentQuestions() 出題，面試模式的流程就不往下走了。
  if (form.get("mode") === "present") return presentQuestions(form, env, lang);
  // 沒有設定 AI 金鑰：直接回傳範例題（mock: true）。
  if (!env.AI_API_KEY) return sample({});

  // 職缺說明與履歷：把「文字框裡打的內容」加上「附加檔案讀出的文字」合在一起。
  // notes 收集讀檔時的提醒（例如 PDF 讀不出來），最後會一起回傳給前端顯示。
  const notes = [];
  // gather：讀取一組「文字欄位 + 檔案欄位」，回傳合併後的文字。
  //   textKey：文字框欄位名稱；fileKey：檔案欄位名稱。
  //   兩段文字中間空一行（"\n\n"），filter(Boolean) 會丟掉空字串，最後截到 MAX_TEXT 字以內。
  const gather = async (textKey, fileKey) => {
    const typed = String(form.get(textKey) || "").trim();
    const f = await fileText(form.get(fileKey));
    if (f.note) notes.push(f.note);
    return [typed, f.text].filter(Boolean).join("\n\n").slice(0, MAX_TEXT);
  };
  // 職缺說明（JD = Job Description）
  const jd = await gather("jd_text", "jd_file");
  // 履歷
  const resume = await gather("resume_text", "resume_file");

  // 依應徵領域挑面試官角色：p.role 是職稱（例如「投資銀行的副總裁」），p.style 是說話風格。
  const p = persona(track, lang);
  // 沒填的欄位要用「（沒有提供）」標示，讓 AI 知道這項資料不存在，而不是空白看不懂。
  const none = lang === "en" ? "(not provided)" : "（沒有提供）";
  // system 指令（告訴 AI「你是誰、要怎麼做」）：
  //   先說明 AI 扮演的面試官身分、面試的職位和說話風格，再接上 RULES 出題規則。
  //   中文版大意：「你是一位〇〇，正在面試應徵『某職位』的大學生。說話風格：……」
  const system = (lang === "en"
    ? `You are a ${p.role} interviewing a university student for the position "${jobName}". Your style: ${p.style}\n`
    : `你是一位${p.role}，正在面試應徵「${jobName}」的大學生。說話風格：${p.style}\n`) + RULES[lang];
  // user 內容（給 AI 的實際資料）：依序列出應徵領域、職缺、職缺說明、履歷，
  // 沒有的項目用 none（「（沒有提供）」）代替。
  const user = lang === "en"
    ? `Field: ${track || none}\nPosition: ${jobName}\nJob description:\n${jd || none}\n\nResume:\n${resume || none}`
    : `應徵領域：${track || none}\n職缺：${jobName}\n職缺說明：\n${jd || none}\n\n履歷：\n${resume || none}`;

  try {
    // 呼叫 AI：
    //   maxTokens: 900 → 回答長度上限（token 是模型計算文字量的單位，約略等於字或字的一部分）
    //   timeoutMs: 25000 → 每次最多等 25 秒
    //   tries: 2 → 失敗時最多試 2 次
    // 拿到文字後用 parseJson 轉成 JSON 物件。
    const out = parseJson(await chat(env, system, user, { maxTokens: 900, timeoutMs: 25000, tries: 2 }));
    // 整理 AI 回傳的題目：
    //   1. 確認 out.questions 真的是陣列，不是就當作空陣列
    //   2. 每題只取 text 文字並去掉前後空白（格式不對的題目會變成空字串）
    //   3. 丟掉太短（3 個字以內）的題目
    //   4. 最多只取前 5 題
    const list = (Array.isArray(out.questions) ? out.questions : [])
      .map((q) => String((q && q.text) || "").trim())
      .filter((text) => text.length > 3)
      .slice(0, 5);
    // 不足 5 題就當作失敗，丟出錯誤，跳到下面的 catch 改用範例題。
    if (list.length < 5) throw new Error("Agnes returned too few questions");
    // 成功：回傳 AI 寫的題目。stage 直接用題號（第 1 題就是第 1 階段）。
    return json({
      session_id: crypto.randomUUID(), lang, notes,
      questions: list.map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })),
    });
  } catch (e) {
    // AI 失敗（逾時、格式錯、題目不夠……）：記錄錯誤到伺服器日誌，然後回傳範例題，
    // 並標記 ai_error 和簡短原因，讓前端知道這次用的是備案題目。
    console.error("start:", e.message);
    return sample({ ai_error: true, ai_reason: errorReason(e), notes });
  }
}

// ---------- 課堂報告模式：教授針對報告內容提問（預設 3 題，可設定 1～5 題；逐字稿由瀏覽器語音辨識產生） ----------
// 報告模式的出題規則（提示詞）。重點：
//   - 告訴 AI：下面是語音轉文字的逐字稿，沒有標點、可能有少量辨識錯字（讓 AI 不要被錯字誤導）。
//   - {n} 是佔位符號，程式會用 replace() 換成實際題數。
//   - 每題都要針對報告裡真的講到的內容：概念定義、研究方法、資料來源、推論是否成立、限制或下一步。
//   - 口語化，每題 1～2 句（中文 60 字內、英文 35 字內），一次只問一件事。
//   - 不要問報告完全沒提到的主題，也不要編造數字。
//   - JSON 字串裡避免半形雙引號，並只輸出一個 JSON 物件。
// 注意：提示詞內容不要隨意修改。
const PRESENT_RULES = {
  zh: `你剛聽完一位大學生的課堂報告（下面是語音轉出來的逐字稿，沒有標點，可能有少量辨識錯字）。
請根據報告內容提出 {n} 個問題，像報告結束後的提問時間。
規則：
- 每題都要針對報告裡實際講到的內容：概念定義、研究方法、資料來源、推論是否成立、限制或下一步。
- 繁體中文口語，每題 1 到 2 句、不超過 60 個字，一次只問一件事。
- 不要問報告裡完全沒提到的主題，也不要編造報告裡沒有的數字。
- JSON 字串裡不要用半形雙引號 "，需要引號時用「」。
只輸出一個 JSON 物件，不要任何其他文字：
{"questions": [{"text": "..."}]}`,
  en: `You just listened to a university student's class presentation (below is a speech-to-text transcript without punctuation; it may contain a few recognition errors).
Ask {n} questions about it, like the Q&A after a presentation.
Rules:
- Each question targets something the student actually said: definitions, method, data sources, whether the reasoning holds, limitations, or next steps.
- Spoken English, 1 to 2 sentences, at most 35 words, one thing at a time.
- Do not ask about topics the talk never mentioned, and never invent numbers.
- Inside JSON strings use single quotes, never double quotes.
Output only one JSON object and nothing else:
{"questions": [{"text": "..."}]}`,
};
// 報告模式的內建範例題（沒有 AI 金鑰、沒有逐字稿、或 AI 失敗時使用）。
// 中英文各 3 題，分別問：核心概念、資料來源與可信度、研究方法如何改進。
const PRESENT_MOCK = {
  zh: ["你報告裡最核心的概念是什麼？可以用一句話重新定義嗎？", "你的資料或例子是從哪裡來的？可信度怎麼確認？", "如果要再做一次，你會怎麼改進研究方法？"],
  en: ["What is the core concept of your presentation? Can you define it in one sentence?", "Where did your data or examples come from, and how did you check they are reliable?", "If you did this again, how would you improve your method?"],
};

// presentQuestions：課堂報告模式的出題函式。
// 輸入：form（已解析的表單）、env（環境變數）、lang（語言）。
// 輸出：JSON 回應，格式和面試模式相同（session_id、lang、questions…）。
async function presentQuestions(form, env, lang) {
  // 題數：讀表單的 qcount，預設 3；用 Math.max / Math.min 夾在 1～5 之間。
  // 如果 qcount 不是數字（Number 得到 NaN），後面的 || 3 會讓它變回 3。
  const n = Math.max(1, Math.min(5, Number(form.get("qcount") || 3) || 3));
  // 報告逐字稿（瀏覽器語音辨識的結果），最多保留 8000 字元
  const talk = String(form.get("transcript") || "").trim().slice(0, 8000);
  // 課程名稱或報告主題，最多 120 字元
  const course = String(form.get("course") || "").trim().slice(0, 120);
  // 投影片文字（在瀏覽器端從投影片檔讀出來的），最多 6000 字元
  const slides = String(form.get("slides") || "").trim().slice(0, 6000);   // 瀏覽器從投影片讀出的文字
  // 組別號碼：來自暖身對話（「你們是第幾組？」），Math.floor 取整數
  const group = Math.floor(Number(form.get("group")));   // 暖身時回答的組別號碼（「你們是第幾組？」）
  // 組別提示句：只有組別是 1～99 的合理數字才加，告訴 AI 提問時偶爾可以用「第 N 組」稱呼他們；
  // 否則是空字串（不加任何提示）。
  const groupLine = group > 0 && group < 100
    ? (lang === "en" ? `The students are group ${group}; you may start a question with "Group ${group}," now and then.\n`
                     : `報告的是第 ${group} 組，提問時偶爾可以用「第 ${group} 組」稱呼他們。\n`) : "";
  // sample：產生報告模式範例題的回應。
  // 範例題只有 3 題，但題數最多可以是 5，所以先用 concat 把清單接成兩份（共 6 題），
  // 再用 slice(0, n) 取前 n 題，這樣題數超過 3 時也不會不夠。
  const sample = (extra) => json({ mock: true, session_id: crypto.randomUUID(), lang, ...extra,
    questions: PRESENT_MOCK[lang].concat(PRESENT_MOCK[lang]).slice(0, n).map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })) });
  // 沒有 AI 金鑰，或沒有逐字稿（沒內容可問）時，直接回範例題。
  if (!env.AI_API_KEY || !talk) return sample({});
  // 報告模式固定使用「大學教授」角色。
  const p = persona("professor", lang);
  // system 指令 = 教授身分與說話風格 + 組別提示句（可能是空的）+ 報告出題規則。
  // replace("{n}", n) 把規則裡的 {n} 換成實際題數。
  const system = (lang === "en" ? `You are a ${p.role}. Your style: ${p.style}\n` : `你是一位${p.role}。說話風格：${p.style}\n`)
    + groupLine + PRESENT_RULES[lang].replace("{n}", n);
  // 投影片文字區塊：有投影片才加。前端讀出的文字會用 [n] 標示第幾頁，這裡也向 AI 說明這個標記的意思。
  const slideBlock = !slides ? "" : lang === "en" ? `Slide text ([n] = slide number):\n${slides}\n\n` : `投影片文字（[n] 是第幾頁）：\n${slides}\n\n`;
  // user 內容：課程主題 → 投影片文字（若有）→ 逐字稿。
  const user = (lang === "en" ? `Course / topic: ${course || "(not given)"}\n\n${slideBlock}Transcript:\n` : `課程與報告主題：${course || "（沒有提供）"}\n\n${slideBlock}逐字稿：\n`) + talk;
  try {
    // 呼叫 AI：回答長度上限 600 tokens、每次最多等 25 秒、最多試 2 次。
    const out = parseJson(await chat(env, system, user, { maxTokens: 600, timeoutMs: 25000, tries: 2 }));
    // 整理題目：每一項可能是 { text: "..." } 物件，也可能直接是字串（q 本身），兩種都接受；
    // 丟掉太短的題目，最多取 n 題。
    const list = (Array.isArray(out.questions) ? out.questions : []).map((q) => String((q && q.text) || q || "").trim()).filter((x) => x.length > 3).slice(0, n);
    // 和面試模式不同：這裡只要有至少 1 題就算成功（題數少於 n 也接受）；完全沒有才算失敗。
    if (!list.length) throw new Error("Agnes returned no questions");
    // 成功：回傳 AI 寫的題目。
    return json({ session_id: crypto.randomUUID(), lang, questions: list.map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })) });
  } catch (e) {
    // AI 失敗：記錄錯誤，回傳範例題並標記 ai_error 與原因。
    console.error("present:", e.message);
    return sample({ ai_error: true, ai_reason: errorReason(e) });
  }
}
