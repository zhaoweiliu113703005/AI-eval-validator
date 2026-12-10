// POST /api/answer  (Cloudflare Worker route, see worker/index.js)
// Receives one answer and returns what the interviewer does next.
// Speech-to-text runs in the browser, so the answer arrives as text (no audio is uploaded).
//
// Request: multipart/form-data or JSON
//   transcript       what the candidate said (required)
//   question_id      current question id: "q3", or "q3-f1" when answering the follow-up
//   question         the main question text (q3)
//   follow_up        the follow-up text, when question_id is "q3-f1"
//   follow_ups_used  follow-ups already asked for this question (0 or 1)
//   total            number of main questions (default 5)
//   lang             "zh" or "en";  track  English field name (picks the interviewer's style)
//
// Response:
//   { transcript, decision: "follow_up" | "next" | "end", reply, tone, expression,
//     question: { id, text, stage } | null, follow_ups_used }
//   reply = what the interviewer says now (the follow-up itself, or a short acknowledgement before the next question)
//   For "next" the question text is null: the browser already has every main question from /api/start.
//
// At most ONE follow-up per question. The limit is enforced here in code, never left to the model.
// Mock mode (no AI key yet): one follow-up per question, then moves on; ends after the last question.

import { chat, parseJson, persona, errorReason, json } from "./agnes.js";

const MAX_FOLLOW_UPS = 1;
const FOLLOW_UP = {
  zh: "你剛剛提到的結果，可以用一個具體的數字或例子說明嗎？",
  en: "Could you give one concrete number or example for the result you mentioned?",
};
const ACK = { zh: "好，了解。", en: "Okay, thank you." };

// Same rules as the tested prototype (agnes-test/index.html, step 2).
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
const TONES = ["warm", "neutral", "probing", "brisk"];

async function readBody(request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const j = await request.json();
    return (k) => (j[k] === undefined || j[k] === null ? null : j[k]);
  }
  const form = await request.formData();
  return (k) => form.get(k);
}

export async function onRequestPost({ request, env }) {
  let get;
  try {
    get = await readBody(request);
  } catch {
    return json({ error: "Expected multipart/form-data or JSON" }, 400);
  }

  const lang = get("lang") === "en" ? "en" : "zh";
  const qid = String(get("question_id") || "q1");
  const n = Number((qid.match(/^q(\d+)/) || [])[1] || 1);
  const isFollowUp = /-f\d+$/.test(qid);
  const used = Math.max(0, Math.min(MAX_FOLLOW_UPS, Number(get("follow_ups_used") || 0) || 0));
  const total = Math.max(1, Math.min(10, Number(get("total") || 5) || 5));
  const transcript = String(get("transcript") || "").trim().slice(0, 4000);

  // what happens after the interviewer decides
  const answer = (decision, reply, extra = {}) => {
    if (decision === "follow_up") {
      return json({ transcript, decision, reply, follow_ups_used: used + 1,
        question: { id: `q${n}-f${used + 1}`, stage: n, text: reply }, ...extra });
    }
    if (n >= total) return json({ transcript, decision: "end", reply, follow_ups_used: 0, question: null, ...extra });
    return json({ transcript, decision: "next", reply, follow_ups_used: 0, question: { id: `q${n + 1}`, stage: n + 1, text: null }, ...extra });
  };

  if (!env.AI_API_KEY) {
    return used < MAX_FOLLOW_UPS
      ? answer("follow_up", FOLLOW_UP[lang], { mock: true, tone: "probing", expression: "neutral" })
      : answer("next", ACK[lang], { mock: true, tone: "neutral", expression: "neutral" });
  }
  if (!transcript) return json({ error: "transcript is required" }, 400);

  const capped = used >= MAX_FOLLOW_UPS;
  const question = String(get("question") || "").trim().slice(0, 500);
  const followUp = String(get("follow_up") || "").trim().slice(0, 500);
  const p = persona(String(get("track") || ""), lang);
  // the name the candidate gave in the warm-up ("what should I call you?"); letters only, short
  const name = String(get("name") || "").replace(/[^\p{L}\s'-]/gu, "").trim().slice(0, 20);
  const system = (lang === "en"
    ? `You are a ${p.role} running a mock interview, professional and friendly. Your style: ${p.style}\n`
      + (name ? `The candidate asked to be called ${name}; you may use the name now and then in your reply, not every time.\n` : "")
    : `你是一位${p.role}，正在進行模擬面試，態度專業、友善。說話風格：${p.style}\n`
      + (name ? `求職者請你稱呼他「${name}」，回覆時偶爾可以用這個稱呼，不必每次都用。\n` : "")) + RULES[lang];
  const user = lang === "en"
    ? `Current question: ${question || "(unknown)"}\n` + (isFollowUp && followUp ? `Your follow-up just now: ${followUp}\n` : "")
      + `Candidate's answer: ${transcript}\nFollow-ups used: ${used} / ${MAX_FOLLOW_UPS}` + (capped ? " (follow-up limit reached; decision must be next)" : "")
    : `目前題目：${question || "（未提供）"}\n` + (isFollowUp && followUp ? `面試官剛剛的追問：${followUp}\n` : "")
      + `求職者回答：${transcript}\n已追問次數：${used} / ${MAX_FOLLOW_UPS}` + (capped ? "（追問已達上限，decision 必須是 next）" : "");

  let d;
  try {
    // the candidate is waiting for the interviewer: give up fast
    const j = parseJson(await chat(env, system, user, { maxTokens: 300, timeoutMs: 12000, tries: 2 }));
    d = {
      decision: j.decision === "follow_up" ? "follow_up" : "next",
      text: String(j.text || "").trim(),
      reason: String(j.reason || "").trim(),
      tone: TONES.includes(j.tone) ? j.tone : "neutral",
      expression: j.expression === "smile" ? "smile" : "neutral",
    };
  } catch (e) {
    // no usable reply: never risk a broken follow-up, just move on
    console.error("answer:", e.message);
    return answer("next", ACK[lang], { ai_error: true, ai_reason: errorReason(e), tone: "neutral", expression: "neutral" });
  }
  let overridden = false;
  if (d.decision === "follow_up" && (capped || !d.text)) {   // hard limit: never trust the model on this
    d.decision = "next";
    overridden = true;
    if (capped) d.text = "";
  }
  return answer(d.decision, d.text || ACK[lang], { tone: d.tone, expression: d.expression, reason: d.reason, overridden });
}
