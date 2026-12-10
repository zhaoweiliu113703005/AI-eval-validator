// =====================================================================================================
// POST /api/report  (Cloudflare Workerin reitti, katso worker/index.js)
// Omistaja: Nolan.
//
// Mitä tämä tiedosto tekee:
//   Kun harjoitus (työhaastattelu tai esitelmä) on valmis, selain lähettää koko session tänne.
//   Tämä koodi pyytää Agnes-tekoälymallilta (AI-kielimalli) pisteet ja palautteen jokaisesta kysymyksestä
//   ja palauttaa ne selaimelle, joka näyttää ne raporttisivulla.
//   Cloudflare Worker = pieni palvelinohjelma, joka ajetaan Cloudflaren verkossa. Se pitää AI-avaimen
//   salassa: avain ei koskaan päädy selaimeen.
//
// Pääkulku (järjestyksessä):
//   1. Luetaan pyynnön JSON ja siistitään vastaukset (pituusrajat).
//   2. Jos AI-avainta ei ole, palautetaan valmis esimerkkiraportti (mock-tila).
//   3. Ryhmitellään jokainen pääkysymys ja sen jatkokysymys yhdeksi kohdaksi (q3 + q3-f1).
//   4. Kootaan selaimessa mitatut faktat (syke, jännittyneisyys %, musiikin sekunnit) lyhyiksi lauseiksi.
//   5. Rakennetaan kehote (prompt = mallille annettava ohjeteksti): järjestelmäviesti + käyttäjäviesti.
//   6. Kysytään mallilta; jos vastaus ei ole kelvollista JSONia, kysytään kerran uudestaan tiukemmin.
//   7. Tarkistetaan ja siistitään mallin vastaus: pisteet välille 1–10, lainaus tarkistetaan
//      litteraattia (puheesta tunnistettua tekstiä) vasten, kokonaispisteet lasketaan koodissa.
//
// Pyyntö (JSON):
//   { session_id, lang, track, job_label,
//     answers: [{ question_id, question, transcript }],    // "q3" ja sen jatkokysymys "q3-f1" arvioidaan yhdessä
//     metrics: { avg_hr, rest_hr, peak_hr, tense_pct, music_sec },   // valinnainen, mitattu selaimessa
//     mode: "interview" | "present", course, talk }   // esitelmä: professori arvioi kysymys–vastaus-osuuden; talk = puheen alku
//
// Vastaus (JSON):
//   { total, summary, questions: [{ question_id, stage, title, score, good, improve, quote, rewrite, tags }] }
//   total = kysymysten pisteiden keskiarvo (lasketaan täällä koodissa, ei mallin toimesta).
//   quote tarkistetaan litteraattia vasten: jos mallin lainaus ei oikeasti löydy sieltä, se jätetään tyhjäksi.
//
// Mock-tila (AI-avainta ei vielä ole): palauttaa kiinteän esimerkin, jotta raporttisivun voi kytkeä ja testata.
// =====================================================================================================

// Apufunktiot tiedostosta agnes.js:
//   chat        = yksi kutsu Agnes-malliin (yrittää uudelleen, jos palvelu on kiireinen), palauttaa vastaustekstin
//   parseJson   = poimii JSON-olion mallin vastauksesta (sallii ympärillä olevan ylimääräisen tekstin)
//   persona     = haastattelijan rooli alan mukaan (esim. sijoituspankin varatoimitusjohtaja tai yliopiston professori)
//   errorReason = lyhyt virheen syy selaimelle, esim. "bad_json" tai "agnes_http_429_..."
//   json        = tekee HTTP-vastauksen, jonka runko on JSONia
import { chat, parseJson, persona, errorReason, json } from "./agnes.js";

// RULES = arviointiohjeet mallille, yksi versio kummallekin kielelle (zh = perinteinen kiina, en = englanti).
// Tekstejä EI saa muuttaa koodissa; tässä niiden sisältö suomeksi:
//   - score: 1–10 pistettä, yksi desimaali sallittu. Kriteerit: vastaus pysyy aiheessa, siinä on konkreettinen
//     esimerkki, hakija kertoo omat tekonsa ja tuloksen (STAR = Situation, Task, Action, Result eli
//     tilanne, tehtävä, toiminta, tulos), rakenne on selkeä.
//   - title: kysymyksen aihe (kiinaksi enintään 10 merkkiä, englanniksi enintään 5 sanaa).
//   - good: mikä meni hyvin, 1–2 lausetta, joissa viitataan oikeaan vastaukseen.
//   - improve: yksi tärkein parannettava asia, 1–2 lausetta, perusteluineen.
//   - quote: kopioi SANASTA SANAAN lyhyt pätkä hakijan vastauksesta, joka näyttää ongelman parhaiten
//     (kiinaksi enintään 30 merkkiä, englanniksi enintään 20 sanaa); tyhjä merkkijono, jos sellaista ei ole.
//     Ei saa muotoilla omin sanoin.
//   - rewrite: parempi versio 2–3 lauseella. Jokainen fakta, luku tai nimi, jota hakija ei sanonut,
//     kirjoitetaan paikkamerkkinä ([Fill in: kuvaus] / 〔請填入：說明〕). Faktoja ei saa keksiä.
//   - tags: 2–3 lyhyttä tunnistetta, esim. "STAR: tulos puuttuu", "Selkeä rakenne".
//   - summary: koko session yhteenveto 1–2 lauseella, ensin vahvuudet, sitten tärkein kehityskohde.
//   - Jos kehon mittaustiedot annetaan, yhteenvedossa saa mainita ne, mutta vain annetuilla luvuilla.
//   - JSON-merkkijonojen sisällä ei saa käyttää tavallisia lainausmerkkejä " (kiinaksi käytetään 「」,
//     englanniksi yksinkertaisia lainausmerkkejä), koska ne rikkoisivat JSONin.
//   - Lopuksi: tulosta vain yksi JSON-olio eikä mitään muuta, annetun mallin mukaisesti.
// Huom: RULES on haastattelua varten. Esitelmätilassa käytetään alla olevaa PRESENT_RULES-versiota.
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

// PRESENT_RULES = samat ohjeet esitelmän kysymys–vastaus-osuutta varten. Erot RULES-versioon:
//   - arvioidaan opiskelijan vastauksia professorin kysymyksiin, ei työhaastattelua;
//   - kriteerit: selkeä, asiassa pysyvä, perusteltu (data, menetelmä tai esimerkki), selkeä rakenne – ei STARia;
//   - "hakija" on tässä "opiskelija", ja esimerkkitunnisteet ovat esim. "Perustelut puuttuvat", "Asiassa pysyvä".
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

// onRequestPost: käsittelee POST-pyynnön osoitteeseen /api/report.
// Syöte: request = selaimen HTTP-pyyntö, env = Workerin ympäristö (salaisuudet, esim. env.AI_API_KEY).
// Tuloste: HTTP-vastaus, jossa on JSON (raportti tai virhe).
export async function onRequestPost({ request, env }) {
  // Luetaan pyynnön runko JSONina. Jos se ei ole JSONia, vastataan 400 (virheellinen pyyntö).
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected JSON" }, 400);
  }
  // Kieli: vain "en" tai "zh". Kaikki muu (myös puuttuva) tulkitaan kiinaksi, joka on sivuston oletus.
  const lang = body.lang === "en" ? "en" : "zh";
  // en = lyhyt tosi/epätosi-arvo, jota käytetään alla monessa kohdassa kielen valintaan.
  const en = lang === "en";
  // Siistitään vastaukset: enintään 20 kappaletta, kaikki kentät merkkijonoiksi ja pituusrajat
  // (kysymys 500 merkkiä, litteraatti 4000 merkkiä). Näin liian iso tai outo syöte ei kaada mitään
  // eikä kasvata mallin kustannuksia. "a &&" suojaa tilanteelta, jossa listassa on null-arvo.
  const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 20).map((a) => ({
    id: String((a && a.question_id) || ""),
    question: String((a && a.question) || "").slice(0, 500),
    transcript: String((a && a.transcript) || "").slice(0, 4000),
  }));

  // Mock-tila: AI-avainta (Cloudflare-salaisuus AI_API_KEY) ei ole asetettu.
  // Palautetaan kiinteä esimerkkiraportti, jotta raporttisivua voi kehittää ilman mallia.
  // mock: true kertoo selaimelle, että tulos on esimerkki. Pisteet vaihtelevat vähän (7, 7.4, 7.8, ...),
  // ja lainaukseksi laitetaan koko litteraatti. Tekstit ovat valmiita esimerkkilauseita kahdella kielellä.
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

  // Ryhmitellään jokainen pääkysymys ja sen jatkokysymys: q3 + q3-f1 -> yksi kohta.
  // Map = avain–arvo-taulukko, joka muistaa lisäysjärjestyksen. Avain on pääkysymyksen tunnus (esim. "q3"),
  // arvo on { id, parts }, jossa parts = kaikki tähän kysymykseen kuuluvat vastaukset järjestyksessä.
  const groups = new Map();
  for (const a of answers) {
    // Säännöllinen lauseke (regex) /^q\d+/ poimii tunnuksen alusta "q" + numerot, esim. "q3-f1" -> "q3".
    // Jos tunnus on muuta muotoa, käytetään sitä sellaisenaan; jos se puuttuu kokonaan, keksitään
    // seuraava vapaa tunnus (q1, q2, ...).
    const base = (a.id.match(/^q\d+/) || [a.id || `q${groups.size + 1}`])[0];
    if (!groups.has(base)) groups.set(base, { id: base, parts: [] });
    groups.get(base).parts.push(a);
  }
  // Pidetään vain ryhmät, joissa ainakin yksi vastaus sisältää tekstiä (tyhjiä ei kannata arvioida).
  const items = [...groups.values()].filter((g) => g.parts.some((x) => x.transcript.trim()));
  // Jos mitään arvioitavaa ei ole, vastataan 400 eikä kutsuta mallia turhaan.
  if (!items.length) return json({ error: "No answers to grade" }, 400);

  // Selaimessa mitatut luvut (valinnaisia). m = metrics-olio tai tyhjä olio, jos sitä ei lähetetty.
  const m = body.metrics || {};
  // num(): muuttaa arvon kokonaisluvuksi (pyöristys), tai palauttaa null, jos arvo puuttuu tai ei ole luku.
  // null ja "" tarkistetaan erikseen, koska Number(null) ja Number("") olisivat 0 eivätkä "ei arvoa".
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
  // facts = lista lyhyitä lauseita mallille, vain niistä luvuista jotka oikeasti on mitattu:
  //   keskisyke, leposyke, huippusyke (bpm = lyöntiä minuutissa), kuinka monta % ajasta ilme näytti
  //   jännittyneeltä, ja kuinka monta sekuntia sykkeen mukaan säätyvää taustamusiikkia soi.
  // Jokainen rivi on joko lause tai false; lopun filter(Boolean) poistaa false-arvot listasta.
  // Musiikki otetaan mukaan vain, jos sekunteja on enemmän kuin 0.
  const facts = [
    num(m.avg_hr) !== null && (en ? `average heart rate ${num(m.avg_hr)} bpm` : `平均心率 ${num(m.avg_hr)} bpm`),
    num(m.rest_hr) !== null && (en ? `resting heart rate ${num(m.rest_hr)} bpm` : `平靜心率 ${num(m.rest_hr)} bpm`),
    num(m.peak_hr) !== null && (en ? `peak heart rate ${num(m.peak_hr)} bpm` : `最高心率 ${num(m.peak_hr)} bpm`),
    num(m.tense_pct) !== null && (en ? `looked tense ${num(m.tense_pct)}% of the time` : `表情緊繃時間 ${num(m.tense_pct)}%`),
    num(m.music_sec) > 0 && (en ? `heart-rate music played in the background for ${num(m.music_sec)} s` : `背景播放依心率調整的音樂 ${num(m.music_sec)} 秒`),
  ].filter(Boolean);

  // Esitelmätila: professori arvioi kysymys–vastaus-osuuden vastaukset; puheen alku annetaan taustatiedoksi.
  const present = body.mode === "present";
  // Haastattelijan rooli: esitelmässä aina professori, haastattelussa valitun alan (track) mukainen
  // haastattelija. Tuntematon ala -> agnes.js käyttää oletuksena Finance-roolia.
  const p = persona(present ? "professor" : String(body.track || ""), lang);
  // Haettava työpaikka, kurssin nimi ja puheen alku; pituusrajat pitävät kehotteen kohtuullisena.
  const job = String(body.job_label || "").slice(0, 80);
  const course = String(body.course || "").slice(0, 80);
  const talk = String(body.talk || "").slice(0, 3000);
  // system = järjestelmäviesti (system prompt): kertoo mallille, kuka se on ja miten arvioidaan.
  // Se on rooli-lause + ohjeet (esitelmä: PRESENT_RULES, haastattelu: RULES). Tekstit suomeksi:
  //   Esitelmä: "Olet [rooli], joka juuri kuuli opiskelijan esitelmän (aiheesta "[kurssi]") ja esitti
  //     sen jälkeen kysymyksiä. Arvioi jokainen vastaus kysymyksiisi (selkeä, asiassa pysyvä, perusteltu
  //     todisteilla) haastattelun STAR-mallin sijaan."
  //   Haastattelu: "Olet [rooli], joka juuri haastatteli yliopisto-opiskelijaa (tehtävään "[työ]")."
  // Kurssin tai työn nimi lisätään vain, jos se on annettu (muuten kohta jää pois).
  const system = present
    ? (en ? `You are a ${p.role} who just heard a student's presentation${course ? ` on "${course}"` : ""} and asked questions afterwards. Grade each answer to your questions (clear, on point, supported by evidence) instead of interview STAR.\n`
          : `你是一位${p.role}，剛聽完一位學生${course ? `關於「${course}」的` : ""}課堂報告，並在報告後提問。請評每一題的回答（是否清楚、切題、有根據），不用面試的 STAR 標準。\n`) + PRESENT_RULES[lang]
    : (en ? `You are a ${p.role} who just interviewed a university student${job ? ` for "${job}"` : ""}.\n`
          : `你是一位${p.role}，剛面試完一位${job ? `應徵「${job}」的` : ""}大學生。\n`) + RULES[lang];
  // context = esitelmätilassa puheen alku käyttäjäviestin alkuun, otsikolla "Esitelmän alku
  // (puheentunnistus, voi sisältää virheitä)". Haastattelussa tai ilman puhetta se on tyhjä.
  const context = present && talk
    ? (en ? `Beginning of the presentation (speech-to-text, may contain errors):\n${talk}\n\n` : `報告內容開頭（語音辨識，可能有錯字）：\n${talk}\n\n`)
    : "";
  // user = käyttäjäviesti eli varsinainen aineisto, jonka malli arvioi. Se koostuu osista:
  //   1. context (puheen alku, vain esitelmässä)
  //   2. jokainen kysymys ja vastaus muodossa "[q3] Kysymys: ...\nVastaus: ...". Jos tunnus päättyy
  //      "-f" + numero (regex /-f\d+$/), otsikko on "Jatkokysymys" (Follow-up / 追問) eikä "Kysymys".
  //      Tyhjä vastaus näkyy muodossa "(ei vastausta)". Saman ryhmän osat erotetaan rivinvaihdolla,
  //      eri ryhmät tyhjällä rivillä.
  //   3. mitatut faktat otsikolla "Kehon mittaustiedot (selaimesta)", jos niitä on
  //   4. lopuksi lista arvioitavista tunnuksista: "Arvioi nämä kysymystunnukset: q1, q2, ..."
  //      (näin malli palauttaa samat tunnukset, joilla tulokset yhdistetään alla).
  const user = context + items.map((g) => g.parts.map((x) => (en
    ? `[${x.id}] ${/-f\d+$/.test(x.id) ? "Follow-up" : "Question"}: ${x.question}\nAnswer: ${x.transcript || "(no answer)"}`
    : `[${x.id}] ${/-f\d+$/.test(x.id) ? "追問" : "題目"}：${x.question}\n回答：${x.transcript || "（沒有回答）"}`)).join("\n")).join("\n\n")
    + (facts.length ? (en ? `\n\nBody measurements (from the browser): ${facts.join(", ")}` : `\n\n生理資料（瀏覽器量測）：${facts.join("、")}`) : "")
    + (en ? `\n\nGrade these question ids: ${items.map((g) => g.id).join(", ")}` : `\n\n請評這些題號：${items.map((g) => g.id).join("、")}`);

  // Pitkä vastaus ei joskus ole kelvollista JSONia: silloin kysytään kerran uudestaan, tiukemmin.
  // again = lisäteksti toiseen yritykseen: "Edellinen vastauksesi ei ollut kelvollista JSONia. Tulosta
  // vain JSON-olio, ilman tavallisia lainausmerkkejä merkkijonojen sisällä."
  const again = en ? "\n\nYour last reply was not valid JSON. Output only the JSON object, with no double quotes inside strings."
                   : "\n\n上一次的輸出不是有效的 JSON。請只輸出 JSON 物件，字串裡不要有半形雙引號。";
  // out = mallin vastaus JSON-oliona (null, kunnes onnistuu); why = virheen lyhyt syy, jos epäonnistuu.
  let out = null, why = "";
  // Enintään 2 yritystä; silmukka loppuu heti, kun out on saatu.
  for (let attempt = 0; attempt < 2 && !out; attempt++) {
    try {
      // Kutsutaan mallia. Toisella yrityksellä (attempt = 1) käyttäjäviestin perään lisätään "again".
      // maxTokens = vastauksen enimmäispituus (token = tekstin pala, noin sana tai merkki):
      //   400 + 450 jokaista kysymystä kohti, mutta enintään 3000. timeoutMs = odotetaan enintään 90 s.
      // parseJson heittää virheen (SyntaxError), jos vastauksesta ei saa JSONia.
      out = parseJson(await chat(env, system, attempt ? user + again : user, { maxTokens: Math.min(3000, 400 + 450 * items.length), timeoutMs: 90000 }));
    } catch (e) {
      // Virhe kirjataan Workerin lokiin (näkyy Cloudflaren hallintapaneelissa).
      console.error("report:", e.message);
      // Lyhyt syy selaimelle (ei koskaan avainta eikä mallin tekstiä).
      why = errorReason(e);
      if (why !== "bad_json") break;   // vain rikkinäinen JSON-vastaus kannattaa kysyä uudestaan (chat() yritti jo uudelleen, kun palvelu oli kiireinen)
    }
  }
  // Molemmat yritykset epäonnistuivat: 502 = taustapalvelu (Agnes) ei antanut käyttökelpoista vastausta.
  if (!out) return json({ error: "AI feedback is not available right now", reason: why }, 502);

  // Mallin palauttamat kysymykset hakutaulukkoon tunnuksen mukaan (esim. "q3" -> sen arvio).
  // Jos out.questions ei ole lista, käytetään tyhjää listaa, jotta koodi ei kaadu.
  const byId = new Map((Array.isArray(out.questions) ? out.questions : []).map((q) => [String(q && q.question_id), q]));
  // str(): turvallinen merkkijono: tyhjä, jos arvo puuttuu; välilyönnit reunoilta pois; enintään max merkkiä.
  const str = (v, max) => String(v || "").trim().slice(0, max);
  // Rakennetaan lopullinen arvio jokaiselle kohdalle samassa järjestyksessä kuin items.
  const questions = items.map((g, i) => {
    // Etsitään mallin arvio ensin tunnuksella; jos sitä ei löydy, otetaan arvio samasta kohdasta listaa
    // (malli on ehkä kirjoittanut tunnuksen väärin); jos sitäkään ei ole, käytetään tyhjää oliota.
    const q = byId.get(g.id) || (Array.isArray(out.questions) ? out.questions[i] : null) || {};
    // Pisteet: luvuksi (puuttuva tai virheellinen -> 5), rajataan välille 1–10 ja pyöristetään yhteen desimaaliin.
    const score = Math.round(Math.min(10, Math.max(1, Number(q.score) || 5)) * 10) / 10;
    // said = kaikki mitä hakija sanoi tässä kohdassa (pääkysymys + jatkokysymys yhteen tekstiin).
    const said = g.parts.map((x) => x.transcript).join(" ");
    // Mallin ehdottama lainaus, enintään 120 merkkiä.
    const quote = str(q.quote, 120);
    return {
      question_id: g.id,
      // stage = kysymyksen järjestysnumero: "q3" -> 3. Jos tunnuksesta ei saa numeroa, käytetään sijaintia listassa.
      stage: Number(g.id.slice(1)) || i + 1,
      // followed_up = tosi, jos tähän kysymykseen esitettiin myös jatkokysymys.
      followed_up: g.parts.length > 1,
      // Tekstikentät pituusrajoineen, jotta liian pitkä mallin vastaus ei riko raporttisivua.
      title: str(q.title, 40),
      score,
      good: str(q.good, 400),
      improve: str(q.improve, 400),
      // Lainaus näytetään vain, jos se löytyy sellaisenaan hakijan sanomasta tekstistä.
      quote: quote && said.includes(quote) ? quote : "",   // älä koskaan näytä sanoja, joita hakija ei sanonut
      rewrite: str(q.rewrite, 600),
      // Tunnisteet: vain lista kelpaa; kukin enintään 20 merkkiä, tyhjät pois, enintään 3 kappaletta.
      tags: (Array.isArray(q.tags) ? q.tags : []).map((t) => str(t, 20)).filter(Boolean).slice(0, 3),
    };
  });
  // Kokonaispisteet = kysymysten pisteiden keskiarvo yhden desimaalin tarkkuudella.
  // Lasketaan koodissa eikä kysytä mallilta, jotta luku on aina oikein ja vastaa näytettyjä pisteitä.
  // (questions ei voi olla tyhjä, koska tyhjä items palautettiin jo aiemmin virheenä.)
  const total = Math.round((questions.reduce((s, q) => s + q.score, 0) / questions.length) * 10) / 10;
  // Palautetaan valmis raportti selaimelle; yhteenveto (summary) tulee mallilta, enintään 400 merkkiä.
  return json({ total, summary: str(out.summary, 400), questions });
}
