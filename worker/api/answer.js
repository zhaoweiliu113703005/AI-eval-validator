// POST /api/answer  (Cloudflare Worker route, see worker/index.js)
// Receives one recorded answer and returns what the interviewer says next.
//
// Request: multipart/form-data
//   audio            the recording (webm/ogg/mp4)
//   session_id       from /api/start
//   question_id      current question id, e.g. "q3" or "q3-f1"
//   follow_ups_used  follow-ups already asked for this question (0, 1 or 2)
//   lang             "zh" or "en"
//
// Response:
//   { transcript, decision: "follow_up" | "next" | "end", question: { id, text, stage } | null, follow_ups_used }
//
// Mock mode (no AI key yet): asks one follow-up per question, then moves on; ends after question 5.

const FOLLOW_UP = {
  zh: "你剛剛提到的結果，可以用一個具體的數字或例子說明嗎？",
  en: "Could you give one concrete number or example for the result you mentioned?",
};
const MAX_AUDIO = 10 * 1024 * 1024;

export async function onRequestPost({ request, env }) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data" }, 400);
  }
  const audio = form.get("audio");
  if (audio && typeof audio === "object" && audio.size > MAX_AUDIO) return json({ error: "audio is larger than 10 MB" }, 413);

  const lang = form.get("lang") === "en" ? "en" : "zh";
  const qid = String(form.get("question_id") || "q1");
  const used = Number(form.get("follow_ups_used") || 0);
  const n = Number((qid.match(/^q(\d+)/) || [])[1] || 1);

  if (!env.AI_API_KEY) {
    const transcript = lang === "en" ? "(sample transcript)" : "（範例逐字稿）";
    if (used < 1) {
      return json({ mock: true, transcript, decision: "follow_up", follow_ups_used: used + 1,
        question: { id: `q${n}-f${used + 1}`, stage: n, text: FOLLOW_UP[lang] } });
    }
    if (n >= 5) return json({ mock: true, transcript, decision: "end", follow_ups_used: 0, question: null });
    return json({ mock: true, transcript, decision: "next", follow_ups_used: 0, question: { id: `q${n + 1}`, stage: n + 1, text: null } });
  }

  // TODO (when the services are chosen): speech-to-text on `audio`, then ask the model to decide
  // follow_up (at most 2 per question) / next / end, and return the same shape.
  return json({ error: "AI service not connected yet" }, 501);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
