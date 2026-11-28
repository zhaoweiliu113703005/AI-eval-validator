// POST /api/report  (Cloudflare Worker route, see worker/index.js)
// Receives the whole session and returns scores and feedback.
//
// Request (JSON):
//   { session_id, lang, answers: [{ question_id, question, transcript }],
//     metrics: { eye_contact, expression_tension, heart_rate, pace } }   // computed in the browser
//
// Response (JSON):
//   { total, summary, questions: [{ question_id, score, good, improve, quote, rewrite }] }
//
// Mock mode (no AI key yet): returns a fixed sample so the report page can be wired up.

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected JSON" }, 400);
  }
  const en = body.lang === "en";
  const answers = Array.isArray(body.answers) ? body.answers : [];

  if (!env.AI_API_KEY) {
    return json({
      mock: true,
      total: 7.4,
      summary: en ? "Clear structure and real examples. Add concrete results and numbers."
                  : "內容有具體經驗、結構清楚；可以加強的是講出結果與數字。",
      questions: answers.map((a, i) => ({
        question_id: a.question_id || `q${i + 1}`,
        score: 7 + (i % 3) * 0.4,
        good: en ? "You set up the situation clearly." : "情境交代清楚。",
        improve: en ? "The result is vague. Add a number or concrete outcome." : "結果太模糊，補上數字或具體成果。",
        quote: a.transcript || "",
        rewrite: en ? "We finished [fill in: how early], and the result was [fill in: outcome]."
                    : "我們提前〔請填入：多久〕完成，成果是〔請填入：結果〕。",
      })),
    });
  }

  // TODO (when the AI service is chosen): ask the model to score each answer and write feedback in the same shape.
  return json({ error: "AI service not connected yet" }, 501);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
