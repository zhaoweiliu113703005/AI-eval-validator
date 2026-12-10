// POST /api/start  (Cloudflare Worker route, see worker/index.js)
// Receives the setup form (multipart/form-data, built by buildStartForm() in app.js)
// and returns the 5 interview questions:
//   { session_id, lang, questions: [{ id: "q1", stage: 1, text }, ...], mock?, ai_error?, notes? }
//
// With the Cloudflare secret AI_API_KEY set, Agnes (agnes-3.0-flash) writes the questions from the field,
// position, job description and resume. Without it (or if Agnes fails) sample questions are returned,
// so the interview always starts. API keys live only here (env), never in the front end.

import { chat, parseJson, persona, fileText, errorReason, json } from "./agnes.js";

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

// The five stages match the step pills on the interview page.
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

const MAX_FILE = 10 * 1024 * 1024;
const MAX_TEXT = 6000;

export async function onRequestPost({ request, env }) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data" }, 400);
  }

  const lang = form.get("lang") === "en" ? "en" : "zh";
  const track = String(form.get("track") || "").trim();          // English field name
  const job = String(form.get("job") || "").trim();              // English position name, or "other"
  const jobLabel = String(form.get("job_label") || "").trim();   // same position in the practice language
  for (const key of ["jd_file", "resume_file"]) {
    const f = form.get(key);
    if (f && typeof f === "object" && f.size > MAX_FILE) return json({ error: `${key} is larger than 10 MB` }, 413);
  }
  const jobName = jobLabel || (job && job !== "other" ? job : (lang === "en" ? "this position" : "這個職位"));
  const sample = (extra) => json({
    mock: true, session_id: crypto.randomUUID(), lang, ...extra,
    questions: MOCK[lang](jobName).map((q, i) => ({ id: `q${i + 1}`, ...q })),
  });

  if (form.get("mode") === "present") return presentQuestions(form, env, lang);
  if (!env.AI_API_KEY) return sample({});

  // job description and resume: the text boxes plus any attached file
  const notes = [];
  const gather = async (textKey, fileKey) => {
    const typed = String(form.get(textKey) || "").trim();
    const f = await fileText(form.get(fileKey));
    if (f.note) notes.push(f.note);
    return [typed, f.text].filter(Boolean).join("\n\n").slice(0, MAX_TEXT);
  };
  const jd = await gather("jd_text", "jd_file");
  const resume = await gather("resume_text", "resume_file");

  const p = persona(track, lang);
  const none = lang === "en" ? "(not provided)" : "（沒有提供）";
  const system = (lang === "en"
    ? `You are a ${p.role} interviewing a university student for the position "${jobName}". Your style: ${p.style}\n`
    : `你是一位${p.role}，正在面試應徵「${jobName}」的大學生。說話風格：${p.style}\n`) + RULES[lang];
  const user = lang === "en"
    ? `Field: ${track || none}\nPosition: ${jobName}\nJob description:\n${jd || none}\n\nResume:\n${resume || none}`
    : `應徵領域：${track || none}\n職缺：${jobName}\n職缺說明：\n${jd || none}\n\n履歷：\n${resume || none}`;

  try {
    const out = parseJson(await chat(env, system, user, { maxTokens: 900, timeoutMs: 25000, tries: 2 }));
    const list = (Array.isArray(out.questions) ? out.questions : [])
      .map((q) => String((q && q.text) || "").trim())
      .filter((text) => text.length > 3)
      .slice(0, 5);
    if (list.length < 5) throw new Error("Agnes returned too few questions");
    return json({
      session_id: crypto.randomUUID(), lang, notes,
      questions: list.map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })),
    });
  } catch (e) {
    console.error("start:", e.message);
    return sample({ ai_error: true, ai_reason: errorReason(e), notes });
  }
}

// ---------- presentation mode: the professor asks 2-3 questions about the talk (transcript from the browser) ----------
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
const PRESENT_MOCK = {
  zh: ["你報告裡最核心的概念是什麼？可以用一句話重新定義嗎？", "你的資料或例子是從哪裡來的？可信度怎麼確認？", "如果要再做一次，你會怎麼改進研究方法？"],
  en: ["What is the core concept of your presentation? Can you define it in one sentence?", "Where did your data or examples come from, and how did you check they are reliable?", "If you did this again, how would you improve your method?"],
};

async function presentQuestions(form, env, lang) {
  const n = Math.max(1, Math.min(5, Number(form.get("qcount") || 3) || 3));
  const talk = String(form.get("transcript") || "").trim().slice(0, 8000);
  const course = String(form.get("course") || "").trim().slice(0, 120);
  const slides = String(form.get("slides") || "").trim().slice(0, 6000);   // text read from the slides in the browser
  const group = Math.floor(Number(form.get("group")));   // group number from the warm-up ("which group are you?")
  const groupLine = group > 0 && group < 100
    ? (lang === "en" ? `The students are group ${group}; you may start a question with "Group ${group}," now and then.\n`
                     : `報告的是第 ${group} 組，提問時偶爾可以用「第 ${group} 組」稱呼他們。\n`) : "";
  const sample = (extra) => json({ mock: true, session_id: crypto.randomUUID(), lang, ...extra,
    questions: PRESENT_MOCK[lang].concat(PRESENT_MOCK[lang]).slice(0, n).map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })) });
  if (!env.AI_API_KEY || !talk) return sample({});
  const p = persona("professor", lang);
  const system = (lang === "en" ? `You are a ${p.role}. Your style: ${p.style}\n` : `你是一位${p.role}。說話風格：${p.style}\n`)
    + groupLine + PRESENT_RULES[lang].replace("{n}", n);
  const slideBlock = !slides ? "" : lang === "en" ? `Slide text ([n] = slide number):\n${slides}\n\n` : `投影片文字（[n] 是第幾頁）：\n${slides}\n\n`;
  const user = (lang === "en" ? `Course / topic: ${course || "(not given)"}\n\n${slideBlock}Transcript:\n` : `課程與報告主題：${course || "（沒有提供）"}\n\n${slideBlock}逐字稿：\n`) + talk;
  try {
    const out = parseJson(await chat(env, system, user, { maxTokens: 600, timeoutMs: 25000, tries: 2 }));
    const list = (Array.isArray(out.questions) ? out.questions : []).map((q) => String((q && q.text) || q || "").trim()).filter((x) => x.length > 3).slice(0, n);
    if (!list.length) throw new Error("Agnes returned no questions");
    return json({ session_id: crypto.randomUUID(), lang, questions: list.map((text, i) => ({ id: `q${i + 1}`, stage: i + 1, text })) });
  } catch (e) {
    console.error("present:", e.message);
    return sample({ ai_error: true, ai_reason: errorReason(e) });
  }
}
