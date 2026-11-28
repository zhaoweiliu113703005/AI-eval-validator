// POST /api/start  (Cloudflare Worker route, see worker/index.js)
// Receives the setup form (multipart/form-data, built by buildStartForm() in app.js)
// and returns the interview questions.
//
// Mock mode: until the AI service is chosen and its key is set in the Cloudflare
// Worker settings (Settings -> Variables and Secrets), this returns sample questions
// built from the chosen field and position, so the whole flow can be tested.
// API keys live only here (context.env), never in the front end.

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

const MAX_FILE = 10 * 1024 * 1024;

export async function onRequestPost({ request, env }) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data" }, 400);
  }

  const lang = form.get("lang") === "en" ? "en" : "zh";
  const job = String(form.get("job") || "").trim();             // English name, for the AI prompt
  const jobLabel = String(form.get("job_label") || "").trim();  // same position in the practice language
  for (const key of ["jd_file", "resume_file"]) {
    const f = form.get(key);
    if (f && typeof f === "object" && f.size > MAX_FILE) return json({ error: `${key} is larger than 10 MB` }, 413);
  }

  if (!env.AI_API_KEY) {
    const jobName = jobLabel || (job && job !== "other" ? job : (lang === "en" ? "this position" : "這個職位"));
    const questions = MOCK[lang](jobName).map((q, i) => ({ id: `q${i + 1}`, ...q }));
    return json({ mock: true, session_id: crypto.randomUUID(), lang, questions });
  }

  // TODO (when the AI service is chosen): upload jd_file / resume_file to the model,
  // convert .docx to text first, ask for 5 questions in `lang`, and return them in the same shape.
  return json({ error: "AI service not connected yet" }, 501);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
