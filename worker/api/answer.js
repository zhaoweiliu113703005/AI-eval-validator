// POST /api/answer（Cloudflare Worker 的一條路由，路由表請看 worker/index.js）
//
// 【這個檔案在做什麼】
// 求職者每回答完一題，前端就把「回答內容」送到這裡，由這支程式決定面試官下一步要做什麼：
//   - follow_up：追問一次（針對回答不夠具體的地方）
//   - next：簡短回應後進入下一題
//   - end：已經是最後一題，面試結束
// 同時產生面試官這次要說的話（reply）、語氣（tone）、虛擬面試官的表情（expression）。
// 語音轉文字（speech-to-text）是在使用者的瀏覽器裡完成的，所以這裡收到的是文字，不會上傳任何錄音。
//
// 【請求內容】multipart/form-data 或 JSON 都可以，欄位如下：
//   transcript       求職者說的話（必填）
//   question_id      目前題目的編號："q3" 代表第 3 題主題目；"q3-f1" 代表正在回答第 3 題的第 1 次追問
//   question         主題目的文字（例如 q3 的題目）
//   follow_up        追問的文字（question_id 是 "q3-f1" 這種追問編號時才會有）
//   follow_ups_used  這一題已經追問過幾次（0 或 1）
//   total            主題目總數（預設 5）
//   lang             "zh"（中文）或 "en"（英文）
//   track            應徵領域的英文名稱（用來挑面試官的角色和說話風格）
//   name             求職者在暖身時說的稱呼（「我該怎麼稱呼你？」），面試官回覆時偶爾會用
//
// 【回應內容】
//   { transcript, decision: "follow_up" | "next" | "end", reply, tone, expression,
//     question: { id, text, stage } | null, follow_ups_used }
//   reply = 面試官現在要說的話（追問時就是追問本身；進下一題時是一句簡短回應）
//   decision 是 "next" 時，question 的 text 是 null：因為瀏覽器在 /api/start 時就已經拿到所有主題目了，
//   這裡只需要告訴前端下一題的 id 和階段。
//
// 【重要限制】每一題最多只追問「一次」。這個上限是由程式碼強制執行的，絕不交給 AI 模型自己判斷
// （AI 有時不聽話，所以就算 AI 說要追問，超過上限程式也會改成 next）。
// 模擬模式（還沒設定 AI 金鑰）：每題固定追問一次，然後進下一題；最後一題答完就結束。

// 從共用工具檔 agnes.js 匯入：
//   chat：呼叫 Agnes 模型；parseJson：把模型回的文字轉成 JSON；
//   persona：挑面試官角色；errorReason：把錯誤轉成簡短代碼；json：產生 JSON 格式的 HTTP 回應。
import { chat, parseJson, persona, errorReason, json } from "./agnes.js";

// 每一題最多追問次數（固定 1 次）。
const MAX_FOLLOW_UPS = 1;
// 模擬模式用的固定追問句（中文 / 英文）：請對方用具體數字或例子說明結果。
const FOLLOW_UP = {
  zh: "你剛剛提到的結果，可以用一個具體的數字或例子說明嗎？",
  en: "Could you give one concrete number or example for the result you mentioned?",
};
// ACK（acknowledgement，「表示收到」）：進入下一題前的預設簡短回應。
// 用在模擬模式、AI 失敗、或 AI 沒有給回應文字的時候。
const ACK = { zh: "好，了解。", en: "Okay, thank you." };

// 判斷要不要追問的規則（給 AI 的提示詞），和團隊測試過的原型一樣（agnes-test/index.html 第 2 步）。
// 規則重點（中英文兩版意思相同）：
//   - 只有回答有明顯問題才追問：太籠統、沒有具體例子或行動、沒說結果、離題、太短或迴避。
//     回答已經具體、有例子、有結果，就直接進下一題，不要為了追問而追問。
//   - 只輸出一個 JSON 物件，欄位：decision（follow_up 或 next）、reason（一句判斷理由）、
//     text（要說的話）、tone（語氣）、expression（表情）。
//   - text：追問時是 1～2 句、針對回答缺少的部分；進下一題時是 1～2 句回應，
//     先具體提到回答裡的一個重點，讓求職者知道面試官有在聽；不誇大、不批評、不打分數；
//     也不要自己說「下一題」或自己出題，下一題由程式接上。
//   - tone：回答好或需要鼓勵 → warm（溫暖）；一般 → neutral（中性）；
//     太籠統要逼出細節 → probing（追問、探究）；準備換題 → brisk（俐落）或 warm。
//   - expression：warm 通常配 smile（微笑），其他用 neutral（平常表情）。
//   - 訊息裡如果寫「追問已達上限」，decision 一定要是 next。
//   - JSON 字串裡不要用半形雙引號 "，避免 JSON 格式壞掉。
// 注意：提示詞內容不要隨意修改。
const RULES = {
  zh: `請判斷求職者這次的回答需不需要追問。
只有在回答有明顯問題時才追問：太籠統、沒有具體例子或行動、沒有說明結果、離題、太短或迴避問題。
回答已經具體、有例子、有結果，就不要追問，直接進下一題。不要為了追問而追問。
只輸出一個 JSON 物件，不要任何其他文字：
{"decision": "follow_up|next", "reason": "一句話說明判斷理由", "text": "要說的話", "tone": "warm|neutral|probing|brisk", "expression": "smile|neutral"}
text 規則：繁體中文口語，標點清楚。follow_up 時是一個追問，1 到 2 句、每句不超過 25 個字，針對回答缺少的部分；
next 時寫 1 到 2 句回應：先具體提到回答裡的一個重點，讓求職者知道你有在聽（例如「用投票決定優先順序，這個做法很實際。」）；
回答好可以簡短肯定，回答普通或偏弱就保持中性、禮貌（例如「好，我大概了解你當時的情況了。」），不要誇大、不要批評、不要打分數。
next 的 text 不要寫「下一題」「接下來」之類的轉場，也不要自己出下一題，程式會接上。
tone 規則：回答好或需要鼓勵 → warm；一般 → neutral；回答籠統、需要逼出細節 → probing；準備換題 → brisk 或 warm。
expression 規則：warm 通常配 smile；其他用 neutral。
如果訊息裡寫「追問已達上限」，decision 必須是 next。
JSON 字串裡不要用半形雙引號 "，需要引號時用「」。`,
  en: `Decide whether the candidate's answer needs a follow-up question.
Only follow up when the answer has a clear problem: too vague, no concrete example or action, no result, off topic, too short, or evasive.
If the answer is specific, with an example and a result, do not follow up; move on. Never follow up just for the sake of it.
Output only one JSON object and nothing else:
{"decision": "follow_up|next", "reason": "one sentence explaining why", "text": "what you say", "tone": "warm|neutral|probing|brisk", "expression": "smile|neutral"}
text rules: spoken English. For follow_up, one follow-up question of 1 to 2 short sentences, aimed at what the answer is missing.
For next, 1 to 2 sentences that mention one specific point from the answer so the candidate knows you listened.
A good answer can get brief praise; an average or weak one gets a neutral, polite reply. Do not exaggerate, criticize, or give scores.
For next, do not say "next question" or ask the next question yourself; the program adds it.
tone: good answer or needs encouragement -> warm; ordinary -> neutral; vague, needs details -> probing; wrapping up -> brisk or warm.
expression: warm usually goes with smile; otherwise neutral.
If the message says "follow-up limit reached", decision must be next.
Inside JSON strings use single quotes, never double quotes.`,
};
// 允許的語氣清單。AI 回傳的 tone 不在這四個裡面時，程式會改用 "neutral"，避免前端收到看不懂的值。
const TONES = ["warm", "neutral", "probing", "brisk"];

// readBody：讀取請求內容，並回傳一個「取值函式」get(k)，用欄位名稱 k 拿到對應的值。
// 這樣不管前端送的是 JSON 還是表單（multipart/form-data），後面的程式都能用同樣的 get("欄位") 取值。
//   - JSON：從物件取值；沒有這個欄位（undefined 或 null）時統一回傳 null，和表單的行為一致。
//   - 表單：直接用 form.get(k)（沒有這個欄位時本來就回傳 null）。
async function readBody(request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const j = await request.json();
    return (k) => (j[k] === undefined || j[k] === null ? null : j[k]);
  }
  const form = await request.formData();
  return (k) => form.get(k);
}

// 處理 POST /api/answer 請求的主函式。
// 輸入：request（瀏覽器送來的請求）、env（環境變數，含 AI_API_KEY）。
// 輸出：JSON 回應，告訴前端面試官下一步（追問 / 下一題 / 結束）和要說的話。
// 流程：讀取欄位 → 沒金鑰就走模擬模式 → 組出給 AI 的指令 → 呼叫 AI 判斷
//       → 用程式強制檢查追問上限 → 回傳結果；AI 失敗就直接進下一題。
export async function onRequestPost({ request, env }) {
  // 讀取請求內容；格式不對（既不是表單也不是合法 JSON）就回 400（請求格式錯誤）。
  let get;
  try {
    get = await readBody(request);
  } catch {
    return json({ error: "Expected multipart/form-data or JSON" }, 400);
  }

  // 練習語言：只有明確是 "en" 才用英文，其他一律中文。
  const lang = get("lang") === "en" ? "en" : "zh";
  // 目前題目編號，沒給就當作 "q1"。
  const qid = String(get("question_id") || "q1");
  // 用正規表達式（regex，一種比對文字樣式的寫法）從編號抓出題號數字：
  // /^q(\d+)/ 代表「開頭是 q，後面接一串數字」，例如 "q3-f1" 會抓到 3；抓不到就當作 1。
  const n = Number((qid.match(/^q(\d+)/) || [])[1] || 1);
  // 判斷這次是不是在回答追問：編號結尾是「-f數字」（例如 "-f1"）就是追問。
  const isFollowUp = /-f\d+$/.test(qid);
  // 這一題已追問次數，夾在 0～MAX_FOLLOW_UPS（0～1）之間；不是數字時當作 0。
  // 這樣就算前端送來奇怪的數字，也不會讓追問次數失控。
  const used = Math.max(0, Math.min(MAX_FOLLOW_UPS, Number(get("follow_ups_used") || 0) || 0));
  // 主題目總數，預設 5，夾在 1～10 之間。
  const total = Math.max(1, Math.min(10, Number(get("total") || 5) || 5));
  // 求職者的回答文字，去掉前後空白，最多保留 4000 字元。
  const transcript = String(get("transcript") || "").trim().slice(0, 4000);

  // answer：面試官做出決定之後，依決定組出回應的小工具函式。
  //   decision：AI（或程式）的決定，"follow_up" 或 "next"
  //   reply：面試官要說的話
  //   extra：額外附上的欄位（例如 tone、expression、mock、ai_error）
  const answer = (decision, reply, extra = {}) => {
    // 追問：追問次數 +1，並產生追問的題目編號（例如 "q3-f1"），
    // stage 維持目前這一題，追問的文字就是 reply 本身。
    if (decision === "follow_up") {
      return json({ transcript, decision, reply, follow_ups_used: used + 1,
        question: { id: `q${n}-f${used + 1}`, stage: n, text: reply }, ...extra });
    }
    // 不追問，而且目前已經是最後一題（題號 >= 總題數）：回傳 "end"，面試結束，沒有下一題（question: null）。
    if (n >= total) return json({ transcript, decision: "end", reply, follow_ups_used: 0, question: null, ...extra });
    // 進下一題：追問次數歸零，給出下一題的編號和階段；題目文字是 null，因為前端已經有了。
    return json({ transcript, decision: "next", reply, follow_ups_used: 0, question: { id: `q${n + 1}`, stage: n + 1, text: null }, ...extra });
  };

  // 模擬模式（沒有 AI 金鑰）：這一題還沒追問過就用固定追問句追問一次（語氣 probing），
  // 已經追問過就回「好，了解。」並進下一題（或結束）。回應中標記 mock: true。
  if (!env.AI_API_KEY) {
    return used < MAX_FOLLOW_UPS
      ? answer("follow_up", FOLLOW_UP[lang], { mock: true, tone: "probing", expression: "neutral" })
      : answer("next", ACK[lang], { mock: true, tone: "neutral", expression: "neutral" });
  }
  // 有 AI 時必須要有回答文字，沒有就回 400 錯誤。
  if (!transcript) return json({ error: "transcript is required" }, 400);

  // capped：這一題的追問次數是否已經用完（達到上限）。
  const capped = used >= MAX_FOLLOW_UPS;
  // 主題目文字、追問文字，各最多保留 500 字元。
  const question = String(get("question") || "").trim().slice(0, 500);
  const followUp = String(get("follow_up") || "").trim().slice(0, 500);
  // 依應徵領域挑面試官角色（職稱 p.role、說話風格 p.style）。
  const p = persona(String(get("track") || ""), lang);
  // 求職者在暖身時給的稱呼（「我該怎麼稱呼你？」）；只保留字母／文字、空白、撇號和連字號，最多 20 個字元。
  // 正規表達式 /[^\p{L}\s'-]/gu：\p{L} 代表任何語言的「字母」（含中文字），
  // [^ ... ] 代表「不是這些的字元」，g 代表全部替換，u 代表支援 Unicode。
  // 也就是把數字、符號等其他字元全部刪掉，避免有人在名字裡塞奇怪的內容干擾 AI 指令。
  const name = String(get("name") || "").replace(/[^\p{L}\s'-]/gu, "").trim().slice(0, 20);
  // system 指令：面試官身分（專業、友善的模擬面試）+ 說話風格
  // + 稱呼提示（有名字才加；告訴 AI 偶爾用這個稱呼，不必每次都用）+ 追問判斷規則 RULES。
  const system = (lang === "en"
    ? `You are a ${p.role} running a mock interview, professional and friendly. Your style: ${p.style}\n`
      + (name ? `The candidate asked to be called ${name}; you may use the name now and then in your reply, not every time.\n` : "")
    : `你是一位${p.role}，正在進行模擬面試，態度專業、友善。說話風格：${p.style}\n`
      + (name ? `求職者請你稱呼他「${name}」，回覆時偶爾可以用這個稱呼，不必每次都用。\n` : "")) + RULES[lang];
  // user 內容（給 AI 判斷用的資料）：
  //   目前題目 →（如果是在回答追問）面試官剛剛的追問 → 求職者的回答 → 已追問次數 / 上限。
  //   追問已用完時，還會加上一句「追問已達上限，decision 必須是 next」，對應 RULES 最後那條規則。
  const user = lang === "en"
    ? `Current question: ${question || "(unknown)"}\n` + (isFollowUp && followUp ? `Your follow-up just now: ${followUp}\n` : "")
      + `Candidate's answer: ${transcript}\nFollow-ups used: ${used} / ${MAX_FOLLOW_UPS}` + (capped ? " (follow-up limit reached; decision must be next)" : "")
    : `目前題目：${question || "（未提供）"}\n` + (isFollowUp && followUp ? `面試官剛剛的追問：${followUp}\n` : "")
      + `求職者回答：${transcript}\n已追問次數：${used} / ${MAX_FOLLOW_UPS}` + (capped ? "（追問已達上限，decision 必須是 next）" : "");

  // d 用來存放整理過、確認格式正確的 AI 決定。
  let d;
  try {
    // 求職者正在等面試官回應，不能讓他等太久：所以每次最多只等 12 秒、最多試 2 次，
    // 回答長度上限 300 tokens（回應本來就很短）。比出題（/api/start 等 25 秒）更快放棄。
    const j = parseJson(await chat(env, system, user, { maxTokens: 300, timeoutMs: 12000, tries: 2 }));
    // 把 AI 的回覆逐欄檢查、整理成安全的值（AI 回奇怪的值時給預設值）：
    //   decision：只有明確是 "follow_up" 才追問，其他都當 "next"
    //   text：要說的話；reason：判斷理由（方便除錯）
    //   tone：必須在 TONES 清單裡，否則用 "neutral"
    //   expression：只有 "smile" 或 "neutral" 兩種
    d = {
      decision: j.decision === "follow_up" ? "follow_up" : "next",
      text: String(j.text || "").trim(),
      reason: String(j.reason || "").trim(),
      tone: TONES.includes(j.tone) ? j.tone : "neutral",
      expression: j.expression === "smile" ? "smile" : "neutral",
    };
  } catch (e) {
    // AI 沒有給出可用的回覆（逾時、連不上、JSON 格式錯誤……）：
    // 不冒險產生一個壞掉的追問，直接說「好，了解。」進下一題，並標記 ai_error 和簡短原因。
    console.error("answer:", e.message);
    return answer("next", ACK[lang], { ai_error: true, ai_reason: errorReason(e), tone: "neutral", expression: "neutral" });
  }
  // overridden：記錄程式有沒有「推翻」AI 的決定（回傳給前端，方便除錯）。
  let overridden = false;
  // 強制上限檢查：AI 說要追問，但追問次數已用完（capped），或 AI 根本沒給追問內容（!d.text），
  // 就改成進下一題。這是硬性規定，永遠不信任模型自己遵守上限。
  if (d.decision === "follow_up" && (capped || !d.text)) {   // 硬性上限：這件事絕不交給模型決定
    d.decision = "next";
    overridden = true;
    // 已達上限時，AI 寫的 text 是一句「追問」，不適合當作進下一題前的回應，所以清空，
    // 下面就會改用預設的 ACK（「好，了解。」）。
    if (capped) d.text = "";
  }
  // 回傳最終結果；d.text 是空的時候就用 ACK 代替。
  return answer(d.decision, d.text || ACK[lang], { tone: d.tone, expression: d.expression, reason: d.reason, overridden });
}
