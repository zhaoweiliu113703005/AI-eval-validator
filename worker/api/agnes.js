// Shared helpers for the Agnes text model (OpenAI-compatible chat API) and for reading uploaded files.
// The key is the Cloudflare secret AI_API_KEY: it stays in the Worker, is never sent to the browser,
// and is never written to logs or error messages.

const CHAT_URL = "https://apihub.agnes-ai.com/v1/chat/completions";
export const MODEL = "agnes-3.0-flash";

/** One chat call. Retries (up to `tries` attempts in all) when Agnes is busy (429 / 5xx) or slow. Returns the reply text. */
export async function chat(env, system, user, { maxTokens = 600, timeoutMs = 45000, tries = 3 } = {}) {
  let last = null, wait = 0;
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, wait));
    let res;
    try {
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
      last = new Error("Agnes request failed: " + (e && e.name));
      continue;
    }
    if (res.ok) {
      const j = await res.json().catch(() => null);
      const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (typeof text === "string" && text.trim()) return text;
      throw new Error("Agnes returned an empty reply");
    }
    // keep only Agnes's short error code (e.g. rate_limit_exceeded), never the request or the key
    let code = "";
    try { const e = JSON.parse(await res.text()).error; code = String((e && (e.code || e.type)) || ""); } catch { /* not JSON */ }
    last = new Error(`Agnes HTTP ${res.status}${code ? " " + code.replace(/[^\w.-]/g, "").slice(0, 40) : ""}`);
    if (res.status !== 429 && res.status < 500) break;   // a wrong key or bad request will not get better
    const after = Number(res.headers.get("retry-after"));   // seconds Agnes asks us to wait
    wait = Number.isFinite(after) && after > 0 ? Math.min(after, 20) * 1000 : 2000 * (attempt + 1);
  }
  throw last;
}

/** Short reason for the browser and the logs, e.g. "agnes_http_429_rate_limit_exceeded" / "bad_json". */
export function errorReason(e) {
  if (e instanceof SyntaxError) return "bad_json";
  const m = /^Agnes HTTP (\d+)(?: (\S+))?/.exec((e && e.message) || "");
  return m ? `agnes_http_${m[1]}${m[2] ? "_" + m[2] : ""}` : "agnes_unreachable";
}

/** The model is asked for JSON; tolerate code fences or a few words around it. Throws when there is none. */
export function parseJson(raw) {
  const s = String(raw);
  const m = s.match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : s);
}

// ---------- interviewer personas: the same six fields as the setup page (+ the professor for presentations) ----------
// Matched by the English field name the setup form sends. `style` tells the model how this interviewer talks.
const PERSONAS = {
  "Finance": {
    zh: ["投資銀行的副總裁", "說話正式、精準，重視數字和邏輯，追問時會要求具體金額或比例。"],
    en: ["vice president at an investment bank", "Formal and precise; cares about numbers and logic; follow-ups ask for concrete amounts or percentages."],
  },
  "Business / Consulting / Marketing": {
    zh: ["管理顧問公司的經理", "節奏快、有條理，重視架構和結論，喜歡問「所以重點是什麼」。"],
    en: ["manager at a management consulting firm", "Fast-paced and structured; cares about frameworks and conclusions; likes to ask \"so what is the key point?\""],
  },
  "Software / Data": {
    zh: ["軟體公司的技術主管", "口氣輕鬆直接，重視技術細節和你實際做了什麼，會追問技術選擇的理由。"],
    en: ["engineering lead at a software company", "Relaxed and direct; cares about technical details and what you actually did; asks why you made technical choices."],
  },
  "HR / User Research": {
    zh: ["企業的人資經理", "語氣溫和、會鼓勵，重視動機、人際互動和自我覺察。"],
    en: ["HR manager at a company", "Warm and encouraging; cares about motivation, teamwork, and self-awareness."],
  },
  "Public Policy / International Organizations": {
    zh: ["智庫的資深研究員", "沉穩、講究證據，重視分析方法和對議題的理解，會問「你的依據是什麼」。"],
    en: ["senior researcher at a think tank", "Calm and evidence-minded; cares about analytical method and understanding of issues; asks \"what is your evidence?\""],
  },
  "International Business": {
    zh: ["跨國企業的業務經理", "自信、外向，重視溝通和跨文化經驗，偶爾會夾一兩個英文詞。"],
    en: ["sales manager at a multinational company", "Confident and outgoing; cares about communication and cross-cultural experience."],
  },
  professor: {
    zh: ["大學教授", "像在課堂上聽學生報告，問題清楚、有耐心，會追問概念定義、研究方法和資料來源，也會指出推論的漏洞。"],
    en: ["university professor", "Listens like a teacher in class; clear and patient; asks about definitions, methods, and data sources, and points out gaps in reasoning."],
  },
};
export function persona(track, lang) {
  const p = PERSONAS[track] || PERSONAS.Finance;
  const [role, style] = p[lang === "en" ? "en" : "zh"];
  return { role, style };
}

// ---------- uploaded files -> text ----------
// .txt / .md are read directly; .docx is unzipped here (word/document.xml). PDF and images cannot be read yet,
// so they come back with a note and the text box content is used instead.
const MAX_TEXT = 6000;
export async function fileText(file) {
  if (!file || typeof file !== "object" || !file.size) return { text: "", note: null };
  const name = String(file.name || "").toLowerCase();
  try {
    if (/\.(txt|md)$/.test(name) || (file.type || "").startsWith("text/")) return { text: (await file.text()).slice(0, MAX_TEXT), note: null };
    if (name.endsWith(".docx")) return { text: (await docxText(await file.arrayBuffer())).slice(0, MAX_TEXT), note: null };
  } catch (e) {
    return { text: "", note: `${name}: could not be read` };
  }
  return { text: "", note: `${name}: PDF and images cannot be read yet; paste the text instead` };
}

// A .docx file is a zip archive; the text is in word/document.xml (usually deflate-compressed).
async function docxText(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let eocd = -1;   // end of central directory record
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return "";
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let k = 0; k < count && p + 46 <= u8.length; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const fname = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    if (fname === "word/document.xml") {
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = u8.subarray(start, start + size);
      let xml;
      if (method === 0) xml = new TextDecoder().decode(data);
      else if (method === 8) xml = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      else return "";
      return xml
        .replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, " ").replace(/<w:br\/>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
        .replace(/\n{3,}/g, "\n\n").trim();
    }
    p += 46 + nlen + elen + clen;
  }
  return "";
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
