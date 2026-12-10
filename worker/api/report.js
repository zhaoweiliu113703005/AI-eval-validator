// POST /api/report  (Cloudflare Worker route, see worker/index.js)
// Receives the whole session and returns scores and feedback.
//
// Request (JSON):
//   { session_id, lang, track, job_label,
//     answers: [{ question_id, question, transcript }],    // "q3" and its follow-up "q3-f1" are graded together
//     metrics: { avg_hr, rest_hr, peak_hr, tense_pct, music_sec },   // optional, measured in the browser
//     mode: "interview" | "present", course, talk }   // presentation: the professor grades the Q&A; talk = start of the speech
//
// Response (JSON):
//   { total, summary, questions: [{ question_id, stage, title, score, good, improve, quote, rewrite, tags }] }
//   total = average of the question scores (computed here, not by the model).
//   quote is checked against the transcript: if the model's quote is not really in it, it is left empty.
//
// Mock mode (no AI key yet): returns a fixed sample so the report page can be wired up.

import { chat, parseJson, persona, errorReason, json } from "./agnes.js";

const RULES = {
  zh: `你要替這場模擬面試寫回饋報告。每一題都要評分並給具體建議。
規則：
- score：1 到 10 分，可以有一位小數。標準：回答切題、有具體例子、說明自己的行動和結果（STAR）、條理清楚。
- title：這題的主題，10 個字以內。
- good：做得好的地方，1 到 2 句，要具體提到回答內容。
- improve：最需要改進的一點，1 到 2 句，說明為什麼。
- quote：從求職者的回答裡「逐字複製」一小段最能代表問題的原句（不超過 30 個字）；找不到就留空字串。不可以改寫。
- rewrite：改進版本的參考說法，2 到 3 句。求職者沒說過的事實、數字、名稱一律用〔請填入：說明〕代替，不可以編造。
- tags：2 到 3 個短標籤，每個 8 個字以內，例如「STAR：缺少結果」「結構清楚」。
- summary：整場的總評，1 到 2 句，先講優點再講最重要的改進方向。
- 如果有提供生理資料，summary 可以提到，但只能引用提供的數字。
- JSON 字串裡不要用半形雙引號 "，需要引號時用「」。
只輸出一個 JSON 物件，不要任何其他文字：
{"summary": "...", "questions": [{"question_id": "q1", "title": "...", "score": 7.5, "good": "...", "improve": "...", "quote": "...", "rewrite": "...", "tags": ["..."]}]}`,
  en: `Write the feedback report for this mock interview. Score every question and give concrete advice.
Rules:
- score: 1 to 10, one decimal allowed. Criteria: on topic, a concrete example, the candidate's own actions and result (STAR), clear structure.
- title: the topic of the question, at most 5 words.
- good: what went well, 1 to 2 sentences that mention the actual answer.
- improve: the single most important improvement, 1 to 2 sentences, with the reason.
- quote: copy WORD FOR WORD a short phrase from the candidate's answer that best shows the problem (at most 20 words); empty string if none. Never paraphrase.
- rewrite: a better version in 2 to 3 sentences. Any fact, number, or name the candidate did not say must be written as [Fill in: description]. Never invent facts.
- tags: 2 to 3 short tags, e.g. "STAR: missing result", "Clear structure".
- summary: 1 to 2 sentences for the whole interview, strengths first, then the most important thing to improve.
- If body measurements are given, the summary may mention them, using only the numbers provided.
- Inside JSON strings use single quotes, never double quotes.
Output only one JSON object and nothing else:
{"summary": "...", "questions": [{"question_id": "q1", "title": "...", "score": 7.5, "good": "...", "improve": "...", "quote": "...", "rewrite": "...", "tags": ["..."]}]}`,
};

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected JSON" }, 400);
  }
  const lang = body.lang === "en" ? "en" : "zh";
  const en = lang === "en";
  const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 20).map((a) => ({
    id: String((a && a.question_id) || ""),
    question: String((a && a.question) || "").slice(0, 500),
    transcript: String((a && a.transcript) || "").slice(0, 4000),
  }));

  if (!env.AI_API_KEY) {
    return json({
      mock: true,
      total: 7.4,
      summary: en ? "Clear structure and real examples. Add concrete results and numbers."
                  : "內容有具體經驗、結構清楚；可以加強的是講出結果與數字。",
      questions: answers.map((a, i) => ({
        question_id: a.id || `q${i + 1}`,
        score: 7 + (i % 3) * 0.4,
        good: en ? "You set up the situation clearly." : "情境交代清楚。",
        improve: en ? "The result is vague. Add a number or concrete outcome." : "結果太模糊，補上數字或具體成果。",
        quote: a.transcript || "",
        rewrite: en ? "We finished [fill in: how early], and the result was [fill in: outcome]."
                    : "我們提前〔請填入：多久〕完成，成果是〔請填入：結果〕。",
      })),
    });
  }

  // group each main question with its follow-up: q3 + q3-f1 -> one item
  const groups = new Map();
  for (const a of answers) {
    const base = (a.id.match(/^q\d+/) || [a.id || `q${groups.size + 1}`])[0];
    if (!groups.has(base)) groups.set(base, { id: base, parts: [] });
    groups.get(base).parts.push(a);
  }
  const items = [...groups.values()].filter((g) => g.parts.some((x) => x.transcript.trim()));
  if (!items.length) return json({ error: "No answers to grade" }, 400);

  const m = body.metrics || {};
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
  const facts = [
    num(m.avg_hr) !== null && (en ? `average heart rate ${num(m.avg_hr)} bpm` : `平均心率 ${num(m.avg_hr)} bpm`),
    num(m.rest_hr) !== null && (en ? `resting heart rate ${num(m.rest_hr)} bpm` : `平靜心率 ${num(m.rest_hr)} bpm`),
    num(m.peak_hr) !== null && (en ? `peak heart rate ${num(m.peak_hr)} bpm` : `最高心率 ${num(m.peak_hr)} bpm`),
    num(m.tense_pct) !== null && (en ? `looked tense ${num(m.tense_pct)}% of the time` : `表情緊繃時間 ${num(m.tense_pct)}%`),
    num(m.music_sec) > 0 && (en ? `heart-rate music played in the background for ${num(m.music_sec)} s` : `背景播放依心率調整的音樂 ${num(m.music_sec)} 秒`),
  ].filter(Boolean);

  // presentation mode: the professor grades the Q&A answers; the start of the talk is given as context
  const present = body.mode === "present";
  const p = persona(present ? "professor" : String(body.track || ""), lang);
  const job = String(body.job_label || "").slice(0, 80);
  const course = String(body.course || "").slice(0, 80);
  const talk = String(body.talk || "").slice(0, 3000);
  const system = present
    ? (en ? `You are a ${p.role} who just heard a student's presentation${course ? ` on "${course}"` : ""} and asked questions afterwards. Grade each answer to your questions (clear, on point, supported by evidence) instead of interview STAR.\n`
          : `你是一位${p.role}，剛聽完一位學生${course ? `關於「${course}」的` : ""}課堂報告，並在報告後提問。請評每一題的回答（是否清楚、切題、有根據），不用面試的 STAR 標準。\n`) + RULES[lang]
    : (en ? `You are a ${p.role} who just interviewed a university student${job ? ` for "${job}"` : ""}.\n`
          : `你是一位${p.role}，剛面試完一位${job ? `應徵「${job}」的` : ""}大學生。\n`) + RULES[lang];
  const context = present && talk
    ? (en ? `Beginning of the presentation (speech-to-text, may contain errors):\n${talk}\n\n` : `報告內容開頭（語音辨識，可能有錯字）：\n${talk}\n\n`)
    : "";
  const user = context + items.map((g) => g.parts.map((x) => (en
    ? `[${x.id}] ${/-f\d+$/.test(x.id) ? "Follow-up" : "Question"}: ${x.question}\nAnswer: ${x.transcript || "(no answer)"}`
    : `[${x.id}] ${/-f\d+$/.test(x.id) ? "追問" : "題目"}：${x.question}\n回答：${x.transcript || "（沒有回答）"}`)).join("\n")).join("\n\n")
    + (facts.length ? (en ? `\n\nBody measurements (from the browser): ${facts.join(", ")}` : `\n\n生理資料（瀏覽器量測）：${facts.join("、")}`) : "")
    + (en ? `\n\nGrade these question ids: ${items.map((g) => g.id).join(", ")}` : `\n\n請評這些題號：${items.map((g) => g.id).join("、")}`);

  // A long reply sometimes is not valid JSON: ask once more, more strictly.
  const again = en ? "\n\nYour last reply was not valid JSON. Output only the JSON object, with no double quotes inside strings."
                   : "\n\n上一次的輸出不是有效的 JSON。請只輸出 JSON 物件，字串裡不要有半形雙引號。";
  let out = null, why = "";
  for (let attempt = 0; attempt < 2 && !out; attempt++) {
    try {
      out = parseJson(await chat(env, system, attempt ? user + again : user, { maxTokens: Math.min(3000, 400 + 450 * items.length), timeoutMs: 90000 }));
    } catch (e) {
      console.error("report:", e.message);
      // short reason for the browser (never the key or the model's text)
      why = errorReason(e);
      if (why !== "bad_json") break;   // only a broken JSON reply is worth asking again (chat() already retried when busy)
    }
  }
  if (!out) return json({ error: "AI feedback is not available right now", reason: why }, 502);

  const byId = new Map((Array.isArray(out.questions) ? out.questions : []).map((q) => [String(q && q.question_id), q]));
  const str = (v, max) => String(v || "").trim().slice(0, max);
  const questions = items.map((g, i) => {
    const q = byId.get(g.id) || (Array.isArray(out.questions) ? out.questions[i] : null) || {};
    const score = Math.round(Math.min(10, Math.max(1, Number(q.score) || 5)) * 10) / 10;
    const said = g.parts.map((x) => x.transcript).join(" ");
    const quote = str(q.quote, 120);
    return {
      question_id: g.id,
      stage: Number(g.id.slice(1)) || i + 1,
      followed_up: g.parts.length > 1,
      title: str(q.title, 40),
      score,
      good: str(q.good, 400),
      improve: str(q.improve, 400),
      quote: quote && said.includes(quote) ? quote : "",   // never show words the candidate did not say
      rewrite: str(q.rewrite, 600),
      tags: (Array.isArray(q.tags) ? q.tags : []).map((t) => str(t, 20)).filter(Boolean).slice(0, 3),
    };
  });
  const total = Math.round((questions.reduce((s, q) => s + q.score, 0) / questions.length) * 10) / 10;
  return json({ total, summary: str(out.summary, 400), questions });
}
