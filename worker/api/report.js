// =====================================================================================================
// POST /api/report  (Route des Cloudflare Workers, siehe worker/index.js)
// Verantwortlich: Nolan.
//
// Was diese Datei macht:
//   Wenn eine Übung (Vorstellungsgespräch oder Präsentation) fertig ist, schickt der Browser die ganze Sitzung hierher.
//   Dieser Code bittet das KI-Modell Agnes (ein KI-Sprachmodell) um Punkte und Feedback zu jeder Frage
//   und gibt sie an den Browser zurück, der sie auf der Berichtsseite anzeigt.
//   Cloudflare Worker = ein kleines Serverprogramm, das im Netz von Cloudflare läuft. Er hält den KI-Schlüssel
//   geheim: Der Schlüssel landet nie im Browser.
//
// Hauptablauf (der Reihe nach):
//   1. JSON der Anfrage lesen und die Antworten aufräumen (Längengrenzen).
//   2. Gibt es keinen KI-Schlüssel, wird ein fertiger Beispielbericht zurückgegeben (Mock-Modus).
//   3. Jede Hauptfrage und ihre Nachfrage zu einem Eintrag zusammenfassen (q3 + q3-f1).
//   4. Die im Browser gemessenen Fakten (Puls, Anspannung in %, Sekunden Musik) in kurze Sätze fassen.
//   5. Den Prompt bauen (Prompt = Anweisungstext für das Modell): Systemnachricht + Benutzernachricht.
//   6. Das Modell fragen; ist die Antwort kein gültiges JSON, wird einmal strenger nachgefragt.
//   7. Die Modellantwort prüfen und aufräumen: Punkte auf 1–10 begrenzen, das Zitat gegen das
//      Transkript (den aus der Sprache erkannten Text) prüfen, die Gesamtpunktzahl im Code berechnen.
//
// Anfrage (JSON):
//   { session_id, lang, track, job_label,
//     answers: [{ question_id, question, transcript }],    // "q3" und seine Nachfrage "q3-f1" werden zusammen bewertet
//     metrics: { avg_hr, rest_hr, peak_hr, tense_pct, music_sec },   // optional, im Browser gemessen
//     mode: "interview" | "present", course, talk }   // Präsentation: ein Professor bewertet den Frage-Antwort-Teil; talk = Anfang des Vortrags
//
// Antwort (JSON):
//   { total, summary, questions: [{ question_id, stage, title, score, good, improve, quote, rewrite, tags }] }
//   total = Durchschnitt der Punkte aller Fragen (wird hier im Code berechnet, nicht vom Modell).
//   quote wird gegen das Transkript geprüft: Steht das Zitat des Modells dort nicht wirklich, bleibt es leer.
//
// Mock-Modus (noch kein KI-Schlüssel): gibt ein festes Beispiel zurück, damit man die Berichtsseite anschließen und testen kann.
// =====================================================================================================

// Hilfsfunktionen aus agnes.js:
//   chat        = ein Aufruf an das Agnes-Modell (versucht es erneut, wenn der Dienst ausgelastet ist), gibt den Antworttext zurück
//   parseJson   = holt das JSON-Objekt aus der Modellantwort (zusätzlicher Text drumherum ist erlaubt)
//   persona     = Rolle des Interviewers je nach Branche (z. B. Vice President einer Investmentbank oder Universitätsprofessor)
//   errorReason = kurzer Fehlergrund für den Browser, z. B. "bad_json" oder "agnes_http_429_..."
//   json        = baut eine HTTP-Antwort, deren Inhalt JSON ist
import { chat, parseJson, persona, errorReason, json } from "./agnes.js";

// RULES = Bewertungsanweisungen für das Modell, eine Version pro Sprache (zh = traditionelles Chinesisch, en = Englisch).
// Die Texte dürfen im Code NICHT geändert werden; hier ihr Inhalt auf Deutsch:
//   - score: 1–10 Punkte, eine Nachkommastelle erlaubt. Kriterien: Die Antwort bleibt beim Thema, enthält ein konkretes
//     Beispiel, die Person schildert ihr eigenes Handeln und das Ergebnis (STAR = Situation, Task, Action, Result, also
//     Situation, Aufgabe, Handlung, Ergebnis), die Struktur ist klar.
//   - title: Thema der Frage (auf Chinesisch höchstens 10 Zeichen, auf Englisch höchstens 5 Wörter).
//   - good: was gut lief, 1–2 Sätze mit Bezug auf die tatsächliche Antwort.
//   - improve: der wichtigste Verbesserungspunkt, 1–2 Sätze, mit Begründung.
//   - quote: WORT FÜR WORT ein kurzes Stück aus der Antwort kopieren, das das Problem am besten zeigt
//     (auf Chinesisch höchstens 30 Zeichen, auf Englisch höchstens 20 Wörter); leerer String, wenn es keines gibt.
//     Nicht mit eigenen Worten umformulieren.
//   - rewrite: eine bessere Version in 2–3 Sätzen. Jede Tatsache, Zahl oder jeder Name, den die Person nicht gesagt hat,
//     wird als Platzhalter geschrieben ([Fill in: Beschreibung] / 〔請填入：說明〕). Keine Fakten erfinden.
//   - tags: 2–3 kurze Schlagwörter, z. B. "STAR: Ergebnis fehlt", "Klare Struktur".
//   - summary: Fazit der ganzen Sitzung in 1–2 Sätzen, zuerst die Stärken, dann der wichtigste Verbesserungspunkt.
//   - Werden Körpermesswerte mitgegeben, darf das Fazit sie erwähnen, aber nur mit den gegebenen Zahlen.
//   - In JSON-Strings keine normalen Anführungszeichen " verwenden (auf Chinesisch 「」,
//     auf Englisch einfache Anführungszeichen), weil sie das JSON kaputt machen würden.
//   - Zum Schluss: nur ein JSON-Objekt ausgeben und sonst nichts, nach der vorgegebenen Vorlage.
// Hinweis: RULES ist für das Vorstellungsgespräch. Im Präsentationsmodus wird unten die Version PRESENT_RULES benutzt.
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

// PRESENT_RULES = dieselben Anweisungen für den Frage-Antwort-Teil nach einer Präsentation. Unterschiede zu RULES:
//   - bewertet werden die Antworten der Studierenden auf Fragen des Professors, kein Vorstellungsgespräch;
//   - Kriterien: klar, beim Thema, begründet (Daten, Methode oder Beispiel), klare Struktur – kein STAR;
//   - statt "Bewerber/in" heißt es hier "Student/in", und die Beispiel-Tags sind z. B. "Keine Belege", "Beim Thema".
const PRESENT_RULES = {
  zh: `你要替這場課堂報告的問答時間寫回饋報告。每一題都要評分並給具體建議。
規則：
- score：1 到 10 分，可以有一位小數。標準：回答清楚、切題、有根據（資料、方法或例子）、條理清楚。
- title：這題的主題，10 個字以內。
- good：做得好的地方，1 到 2 句，要具體提到回答內容。
- improve：最需要改進的一點，1 到 2 句，說明為什麼。
- quote：從學生的回答裡「逐字複製」一小段最能代表問題的原句（不超過 30 個字）；找不到就留空字串。不可以改寫。
- rewrite：改進版本的參考說法，2 到 3 句。學生沒說過的事實、數字、名稱一律用〔請填入：說明〕代替，不可以編造。
- tags：2 到 3 個短標籤，每個 8 個字以內，例如「缺少根據」「回答切題」。
- summary：整場的總評，1 到 2 句，先講優點再講最重要的改進方向。
- 如果有提供生理資料，summary 可以提到，但只能引用提供的數字。
- JSON 字串裡不要用半形雙引號 "，需要引號時用「」。
只輸出一個 JSON 物件，不要任何其他文字：
{"summary": "...", "questions": [{"question_id": "q1", "title": "...", "score": 7.5, "good": "...", "improve": "...", "quote": "...", "rewrite": "...", "tags": ["..."]}]}`,
  en: `Write the feedback report for the Q&A after this class presentation. Score every question and give concrete advice.
Rules:
- score: 1 to 10, one decimal allowed. Criteria: clear, on point, supported by evidence (data, method, or an example), clear structure.
- title: the topic of the question, at most 5 words.
- good: what went well, 1 to 2 sentences that mention the actual answer.
- improve: the single most important improvement, 1 to 2 sentences, with the reason.
- quote: copy WORD FOR WORD a short phrase from the student's answer that best shows the problem (at most 20 words); empty string if none. Never paraphrase.
- rewrite: a better version in 2 to 3 sentences. Any fact, number, or name the student did not say must be written as [Fill in: description]. Never invent facts.
- tags: 2 to 3 short tags, e.g. "No evidence", "On point".
- summary: 1 to 2 sentences for the whole Q&A, strengths first, then the most important thing to improve.
- If body measurements are given, the summary may mention them, using only the numbers provided.
- Inside JSON strings use single quotes, never double quotes.
Output only one JSON object and nothing else:
{"summary": "...", "questions": [{"question_id": "q1", "title": "...", "score": 7.5, "good": "...", "improve": "...", "quote": "...", "rewrite": "...", "tags": ["..."]}]}`,
};

// onRequestPost: verarbeitet eine POST-Anfrage an /api/report.
// Eingabe: request = HTTP-Anfrage des Browsers, env = Umgebung des Workers (Geheimnisse, z. B. env.AI_API_KEY).
// Ausgabe: HTTP-Antwort mit JSON (Bericht oder Fehler).
export async function onRequestPost({ request, env }) {
  // Anfrageinhalt als JSON lesen. Ist es kein JSON, antworten wir mit 400 (ungültige Anfrage).
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected JSON" }, 400);
  }
  // Sprache: nur "en" oder "zh". Alles andere (auch ein fehlender Wert) gilt als Chinesisch, die Standardsprache der Seite.
  const lang = body.lang === "en" ? "en" : "zh";
  // en = kurzer Wahr/Falsch-Wert, mit dem unten an vielen Stellen die Sprache gewählt wird.
  const en = lang === "en";
  // Antworten aufräumen: höchstens 20 Stück, alle Felder als Strings, dazu Längengrenzen
  // (Frage 500 Zeichen, Transkript 4000 Zeichen). So bringt eine zu große oder seltsame Eingabe nichts zum Absturz
  // und treibt die Kosten für das Modell nicht hoch. "a &&" schützt vor dem Fall, dass die Liste einen null-Wert enthält.
  const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 20).map((a) => ({
    id: String((a && a.question_id) || ""),
    question: String((a && a.question) || "").slice(0, 500),
    transcript: String((a && a.transcript) || "").slice(0, 4000),
  }));

  // Mock-Modus: Der KI-Schlüssel (Cloudflare-Secret AI_API_KEY) ist nicht gesetzt.
  // Wir geben einen festen Beispielbericht zurück, damit man die Berichtsseite auch ohne Modell entwickeln kann.
  // mock: true sagt dem Browser, dass das Ergebnis ein Beispiel ist. Die Punkte schwanken leicht (7, 7.4, 7.8, ...),
  // und als Zitat wird das ganze Transkript genommen. Die Texte sind fertige Beispielsätze in zwei Sprachen.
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

  // Jede Hauptfrage mit ihrer Nachfrage gruppieren: q3 + q3-f1 -> ein Eintrag.
  // Map = Schlüssel-Wert-Tabelle, die sich die Reihenfolge des Einfügens merkt. Schlüssel = Kennung der Hauptfrage (z. B. "q3"),
  // Wert = { id, parts }, wobei parts = alle Antworten zu dieser Frage in ihrer Reihenfolge.
  const groups = new Map();
  for (const a of answers) {
    // Der reguläre Ausdruck (Regex) /^q\d+/ nimmt vom Anfang der Kennung "q" + Ziffern, z. B. "q3-f1" -> "q3".
    // Hat die Kennung ein anderes Format, wird sie unverändert benutzt; fehlt sie ganz, wird
    // die nächste freie Kennung erzeugt (q1, q2, ...).
    const base = (a.id.match(/^q\d+/) || [a.id || `q${groups.size + 1}`])[0];
    if (!groups.has(base)) groups.set(base, { id: base, parts: [] });
    groups.get(base).parts.push(a);
  }
  // Nur Gruppen behalten, in denen mindestens eine Antwort Text enthält (leere zu bewerten lohnt sich nicht).
  const items = [...groups.values()].filter((g) => g.parts.some((x) => x.transcript.trim()));
  // Gibt es nichts zu bewerten, antworten wir mit 400 und rufen das Modell nicht unnötig auf.
  if (!items.length) return json({ error: "No answers to grade" }, 400);

  // Im Browser gemessene Zahlen (optional). m = metrics-Objekt oder ein leeres Objekt, wenn keines geschickt wurde.
  const m = body.metrics || {};
  // num(): macht aus dem Wert eine ganze Zahl (gerundet) oder gibt null zurück, wenn er fehlt oder keine Zahl ist.
  // null und "" werden extra geprüft, weil Number(null) und Number("") 0 ergäben statt "kein Wert".
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
  // facts = Liste kurzer Sätze für das Modell, nur zu den Zahlen, die wirklich gemessen wurden:
  //   durchschnittlicher Puls, Ruhepuls, Höchstpuls (bpm = Schläge pro Minute), wie viel % der Zeit das Gesicht
  //   angespannt wirkte, und wie viele Sekunden die pulsgesteuerte Hintergrundmusik lief.
  // Jede Zeile ist entweder ein Satz oder false; das filter(Boolean) am Ende wirft die false-Werte aus der Liste.
  // Die Musik kommt nur dazu, wenn es mehr als 0 Sekunden waren.
  const facts = [
    num(m.avg_hr) !== null && (en ? `average heart rate ${num(m.avg_hr)} bpm` : `平均心率 ${num(m.avg_hr)} bpm`),
    num(m.rest_hr) !== null && (en ? `resting heart rate ${num(m.rest_hr)} bpm` : `平靜心率 ${num(m.rest_hr)} bpm`),
    num(m.peak_hr) !== null && (en ? `peak heart rate ${num(m.peak_hr)} bpm` : `最高心率 ${num(m.peak_hr)} bpm`),
    num(m.tense_pct) !== null && (en ? `looked tense ${num(m.tense_pct)}% of the time` : `表情緊繃時間 ${num(m.tense_pct)}%`),
    num(m.music_sec) > 0 && (en ? `heart-rate music played in the background for ${num(m.music_sec)} s` : `背景播放依心率調整的音樂 ${num(m.music_sec)} 秒`),
  ].filter(Boolean);

  // Präsentationsmodus: Ein Professor bewertet die Antworten im Frage-Antwort-Teil; der Anfang des Vortrags dient als Hintergrund.
  const present = body.mode === "present";
  // Rolle des Interviewers: bei einer Präsentation immer ein Professor, im Vorstellungsgespräch ein Interviewer passend
  // zur gewählten Branche (track). Unbekannte Branche -> agnes.js nimmt standardmäßig die Finance-Rolle.
  const p = persona(present ? "professor" : String(body.track || ""), lang);
  // Angestrebte Stelle, Kursname und Anfang des Vortrags; die Längengrenzen halten den Prompt in vernünftiger Größe.
  const job = String(body.job_label || "").slice(0, 80);
  const course = String(body.course || "").slice(0, 80);
  const talk = String(body.talk || "").slice(0, 3000);
  // system = Systemnachricht (System-Prompt): sagt dem Modell, wer es ist und wie bewertet wird.
  // Sie besteht aus Rollensatz + Anweisungen (Präsentation: PRESENT_RULES, Gespräch: RULES). Die Texte auf Deutsch:
  //   Präsentation: "Du bist [Rolle], hast gerade die Präsentation einer/eines Studierenden (zum Thema "[Kurs]") gehört
  //     und danach Fragen gestellt. Bewerte jede Antwort auf deine Fragen (klar, beim Thema, mit Belegen begründet)
  //     statt nach dem STAR-Schema des Vorstellungsgesprächs."
  //   Gespräch: "Du bist [Rolle] und hast gerade eine/n Studierende/n interviewt (für die Stelle "[Job]")."
  // Kurs- oder Stellenname wird nur eingefügt, wenn er angegeben ist (sonst fällt der Teil weg).
  const system = present
    ? (en ? `You are a ${p.role} who just heard a student's presentation${course ? ` on "${course}"` : ""} and asked questions afterwards. Grade each answer to your questions (clear, on point, supported by evidence) instead of interview STAR.\n`
          : `你是一位${p.role}，剛聽完一位學生${course ? `關於「${course}」的` : ""}課堂報告，並在報告後提問。請評每一題的回答（是否清楚、切題、有根據），不用面試的 STAR 標準。\n`) + PRESENT_RULES[lang]
    : (en ? `You are a ${p.role} who just interviewed a university student${job ? ` for "${job}"` : ""}.\n`
          : `你是一位${p.role}，剛面試完一位${job ? `應徵「${job}」的` : ""}大學生。\n`) + RULES[lang];
  // context = im Präsentationsmodus der Anfang des Vortrags vorne in der Benutzernachricht, mit der Überschrift "Anfang der
  // Präsentation (Spracherkennung, kann Fehler enthalten)". Im Gespräch oder ohne Vortrag ist es leer.
  const context = present && talk
    ? (en ? `Beginning of the presentation (speech-to-text, may contain errors):\n${talk}\n\n` : `報告內容開頭（語音辨識，可能有錯字）：\n${talk}\n\n`)
    : "";
  // user = Benutzernachricht, also das eigentliche Material, das das Modell bewertet. Sie besteht aus diesen Teilen:
  //   1. context (Anfang des Vortrags, nur bei der Präsentation)
  //   2. jede Frage mit Antwort im Format "[q3] Frage: ...\nAntwort: ...". Endet die Kennung auf
  //      "-f" + Ziffern (Regex /-f\d+$/), lautet die Überschrift "Nachfrage" (Follow-up / 追問) statt "Frage".
  //      Eine leere Antwort erscheint als "(keine Antwort)". Teile derselben Gruppe trennt ein Zeilenumbruch,
  //      verschiedene Gruppen eine Leerzeile.
  //   3. die gemessenen Fakten unter der Überschrift "Körpermesswerte (aus dem Browser)", falls vorhanden
  //   4. zum Schluss die Liste der zu bewertenden Kennungen: "Bewerte diese Frage-Kennungen: q1, q2, ..."
  //      (so gibt das Modell dieselben Kennungen zurück, mit denen die Ergebnisse unten zusammengeführt werden).
  const user = context + items.map((g) => g.parts.map((x) => (en
    ? `[${x.id}] ${/-f\d+$/.test(x.id) ? "Follow-up" : "Question"}: ${x.question}\nAnswer: ${x.transcript || "(no answer)"}`
    : `[${x.id}] ${/-f\d+$/.test(x.id) ? "追問" : "題目"}：${x.question}\n回答：${x.transcript || "（沒有回答）"}`)).join("\n")).join("\n\n")
    + (facts.length ? (en ? `\n\nBody measurements (from the browser): ${facts.join(", ")}` : `\n\n生理資料（瀏覽器量測）：${facts.join("、")}`) : "")
    + (en ? `\n\nGrade these question ids: ${items.map((g) => g.id).join(", ")}` : `\n\n請評這些題號：${items.map((g) => g.id).join("、")}`);

  // Eine lange Antwort ist manchmal kein gültiges JSON: Dann wird einmal strenger nachgefragt.
  // again = Zusatztext für den zweiten Versuch: "Deine letzte Antwort war kein gültiges JSON. Gib nur
  // das JSON-Objekt aus, ohne normale Anführungszeichen innerhalb von Strings."
  const again = en ? "\n\nYour last reply was not valid JSON. Output only the JSON object, with no double quotes inside strings."
                   : "\n\n上一次的輸出不是有效的 JSON。請只輸出 JSON 物件，字串裡不要有半形雙引號。";
  // out = Antwort des Modells als JSON-Objekt (null, bis es klappt); why = kurzer Fehlergrund, falls es scheitert.
  let out = null, why = "";
  // Höchstens 2 Versuche; die Schleife endet sofort, sobald out da ist.
  for (let attempt = 0; attempt < 2 && !out; attempt++) {
    try {
      // Modell aufrufen. Beim zweiten Versuch (attempt = 1) wird "again" an die Benutzernachricht angehängt.
      // maxTokens = Höchstlänge der Antwort (Token = ein Stück Text, etwa ein Wort oder Zeichen):
      //   400 + 450 pro Frage, aber höchstens 3000. timeoutMs = höchstens 90 s warten.
      // parseJson wirft einen Fehler (SyntaxError), wenn sich aus der Antwort kein JSON holen lässt.
      out = parseJson(await chat(env, system, attempt ? user + again : user, { maxTokens: Math.min(3000, 400 + 450 * items.length), timeoutMs: 90000 }));
    } catch (e) {
      // Der Fehler wird ins Log des Workers geschrieben (sichtbar im Cloudflare-Dashboard).
      console.error("report:", e.message);
      // Kurzer Grund für den Browser (nie der Schlüssel und nie der Text des Modells).
      why = errorReason(e);
      if (why !== "bad_json") break;   // nur eine kaputte JSON-Antwort lohnt eine neue Anfrage (chat() hat es schon erneut versucht, als der Dienst ausgelastet war)
    }
  }
  // Beide Versuche gescheitert: 502 = der dahinterliegende Dienst (Agnes) hat keine brauchbare Antwort geliefert.
  if (!out) return json({ error: "AI feedback is not available right now", reason: why }, 502);

  // Die vom Modell zurückgegebenen Fragen in eine Nachschlagetabelle nach Kennung (z. B. "q3" -> ihre Bewertung).
  // Ist out.questions keine Liste, wird eine leere Liste genommen, damit der Code nicht abstürzt.
  const byId = new Map((Array.isArray(out.questions) ? out.questions : []).map((q) => [String(q && q.question_id), q]));
  // str(): sicherer String: leer, wenn der Wert fehlt; Leerzeichen an den Rändern weg; höchstens max Zeichen.
  const str = (v, max) => String(v || "").trim().slice(0, max);
  // Die endgültige Bewertung für jeden Eintrag bauen, in derselben Reihenfolge wie items.
  const questions = items.map((g, i) => {
    // Die Bewertung des Modells zuerst über die Kennung suchen; wenn nicht gefunden, die an derselben Listenposition nehmen
    // (vielleicht hat das Modell die Kennung falsch geschrieben); fehlt auch die, ein leeres Objekt.
    const q = byId.get(g.id) || (Array.isArray(out.questions) ? out.questions[i] : null) || {};
    // Punkte: als Zahl (fehlend oder ungültig -> 5), auf 1–10 begrenzen und auf eine Nachkommastelle runden.
    const score = Math.round(Math.min(10, Math.max(1, Number(q.score) || 5)) * 10) / 10;
    // said = alles, was die Person bei diesem Eintrag gesagt hat (Hauptfrage + Nachfrage als ein Text).
    const said = g.parts.map((x) => x.transcript).join(" ");
    // Das vom Modell vorgeschlagene Zitat, höchstens 120 Zeichen.
    const quote = str(q.quote, 120);
    return {
      question_id: g.id,
      // stage = Nummer der Frage: "q3" -> 3. Lässt sich aus der Kennung keine Zahl holen, wird die Position in der Liste genommen.
      stage: Number(g.id.slice(1)) || i + 1,
      // followed_up = wahr, wenn zu dieser Frage auch eine Nachfrage gestellt wurde.
      followed_up: g.parts.length > 1,
      // Textfelder mit Längengrenzen, damit eine zu lange Modellantwort die Berichtsseite nicht kaputt macht.
      title: str(q.title, 40),
      score,
      good: str(q.good, 400),
      improve: str(q.improve, 400),
      // Das Zitat wird nur angezeigt, wenn es genau so im Gesagten der Person vorkommt.
      quote: quote && said.includes(quote) ? quote : "",   // niemals Worte anzeigen, die die Person nicht gesagt hat
      rewrite: str(q.rewrite, 600),
      // Tags: nur eine Liste zählt; jeder höchstens 20 Zeichen, leere weg, höchstens 3 Stück.
      tags: (Array.isArray(q.tags) ? q.tags : []).map((t) => str(t, 20)).filter(Boolean).slice(0, 3),
    };
  });
  // Gesamtpunktzahl = Durchschnitt der Punkte aller Fragen, auf eine Nachkommastelle.
  // Wird im Code berechnet und nicht vom Modell erfragt, damit die Zahl immer stimmt und zu den angezeigten Punkten passt.
  // (questions kann nicht leer sein, weil leere items schon vorher als Fehler zurückgegeben wurden.)
  const total = Math.round((questions.reduce((s, q) => s + q.score, 0) / questions.length) * 10) / 10;
  // Fertigen Bericht an den Browser zurückgeben; das Fazit (summary) kommt vom Modell, höchstens 400 Zeichen.
  return json({ total, summary: str(out.summary, 400), questions });
}
