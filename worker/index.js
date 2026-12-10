// worker/index.js：Cloudflare Worker 的入口檔（整個後端的「總機」）。
//
// 什麼是 Cloudflare Worker？
//   一小段放在 Cloudflare 伺服器上執行的 JavaScript 程式。使用者的瀏覽器每送出一個請求（request），
//   Cloudflare 就會呼叫這裡的 fetch() 函式，由它決定要回傳什麼回應（response）。
//   因為程式跑在伺服器上而不是使用者電腦上，所以可以安全地使用 API 金鑰等秘密資料。
//
// 這個檔案把請求分成三類（依照網址路徑 pathname 判斷）：
//   1. /api/start、/api/answer、/api/report：交給 worker/api/ 資料夾裡對應的處理程式
//      （開始一場練習並產生題目、送出回答並取得追問、產生最後的回饋報告）。
//   2. /ws/music 和幾個「只讀取」的音樂路徑：轉送（proxy，代理）給 AI 音樂後端（詳見下方 proxyMusic）。
//   3. 其他所有請求：從網站的靜態檔案回傳（也就是 wrangler.jsonc 裡設定的 "assets"，
//      例如 index.html、app.js、style.css、圖片）。
// 補充：如果請求的網址剛好對應到一個存在的靜態檔案，Cloudflare 會直接回傳該檔案，
// 根本不會執行到這段程式碼，所以一般瀏覽網站不會消耗 Worker 的執行時間（免費方案有額度限制）。

// 匯入三個 API 處理程式。「import * as start」的意思是把 start.js 匯出的所有東西
// 打包成一個叫 start 的物件，之後用 start.onRequestPost(...) 呼叫它。
import * as start from "./api/start.js";
import * as answer from "./api/answer.js";
import * as report from "./api/report.js";

// 路由表（ROUTES）：「網址路徑 → 處理程式」的對照表。
// 收到請求時用路徑查這張表，查得到就交給對應的處理程式；查不到就是 undefined。
const ROUTES = {
  "/api/start": start,
  "/api/answer": answer,
  "/api/report": report,
};

// Worker 的主程式。Cloudflare 規定要「預設匯出」（export default）一個物件，
// 裡面的 fetch() 會在每個請求進來時被呼叫。
//   request：瀏覽器送來的請求（網址、方法 GET/POST、標頭 headers、內容 body）
//   env：環境設定，包含在 Cloudflare 後台設定的秘密（例如 AI_API_KEY）和靜態檔案服務 ASSETS
//   ctx：執行環境的工具（例如讓工作在回應送出後繼續跑），這裡只是原封不動傳給處理程式
// 回傳值：一個 Response（回應），Cloudflare 會把它送回瀏覽器。
export default {
  async fetch(request, env, ctx) {
    // 從完整網址中只取出路徑部分，例如 "https://網站/api/start?x=1" → "/api/start"
    const { pathname } = new URL(request.url);
    // 用路徑查路由表，看看是不是我們的三個 API 之一
    const handler = ROUTES[pathname];
    if (handler) {
      // 這三個 API 只接受 POST（瀏覽器要「送資料」過來）；用其他方法就回 405「方法不允許」，
      // 並在 Allow 標頭告訴對方只能用 POST
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
      }
      try {
        // 交給對應的處理程式，等它做完並回傳它的回應
        return await handler.onRequestPost({ request, env, ctx });
      } catch (err) {
        // 處理程式裡發生沒預料到的錯誤：把細節記在伺服器的紀錄（log）裡方便除錯，
        // 但只回給瀏覽器一句籠統的 "Server error"（HTTP 500 = 伺服器內部錯誤），不洩漏內部資訊
        console.error(pathname, err);
        return Response.json({ error: "Server error" }, { status: 500 });
      }
    }
    // 音樂相關的路徑：轉送給 Render 上的音樂後端
    if (isMusicPath(pathname)) return proxyMusic(request, env, pathname);
    // 其他以 /api/ 開頭但不認識的路徑：回 404「找不到」，用 JSON 格式方便前端讀取
    if (pathname.startsWith("/api/")) return Response.json({ error: "Not found" }, { status: 404 });
    // 剩下的都當作要拿網站檔案，交給 Cloudflare 的靜態檔案服務處理（找不到檔案時它會自己回 404）
    return env.ASSETS.fetch(request);
  },
};

// ---------- AI 音樂後端（隊友寫的 Python 伺服器，部署在 Render 雲端平台上） ----------
// 瀏覽器只會和「本網站」溝通；由 Worker 把音樂相關的請求轉送到 Render，並在轉送時加上存取碼，
// 所以 Render 的實際網址和存取碼都不會出現在網站的前端檔案裡（別人看原始碼也拿不到）。
//   需要在 Cloudflare 後台設定的秘密（secrets）：
//     MUSIC_BACKEND_URL：音樂後端的網址（例如 https://xxx.onrender.com）
//     MUSIC_ACCESS_CODE：音樂後端要求的存取碼
// 只轉送「只讀取」的請求和 Lyria（Google 的即時 AI 音樂生成服務）的 WebSocket 連線；
// 音樂後端其他會改變東西的 POST 功能（測試連線、產生分軌音樂 stems、修改設定）
// 從這個網站是連不到的，避免被別人亂用。

// 判斷一個路徑是不是要轉送給音樂後端的路徑。
//   輸入 p：網址路徑字串
//   輸出：true（是音樂路徑）或 false
// 允許的路徑：
//   /ws/music：即時音樂串流的 WebSocket（一種可以長時間雙向傳資料的連線）
//   /api/health：檢查音樂後端是否還活著
//   /api/music/library、/api/music/stems：音樂清單與分軌清單
//   /api/music/file/...：下載某個音樂檔案
function isMusicPath(p) {
  return p === "/ws/music" || p === "/api/health" || p === "/api/music/library"
    || p === "/api/music/stems" || p.startsWith("/api/music/file/");
}

// 把一個音樂請求轉送給 Render 上的音樂後端，並把後端的回應原樣回傳給瀏覽器。
//   輸入：request（原始請求）、env（含秘密設定）、pathname（網址路徑）
//   輸出：音樂後端的回應，或是錯誤回應（404 / 405 / 403）
async function proxyMusic(request, env, pathname) {
  // 取出後端網址：去掉前後空白，再用正規表示式去掉結尾的斜線 "/"，避免接路徑時變成 "//"
  const base = (env.MUSIC_BACKEND_URL || "").trim().replace(/\/+$/, "");
  // 沒設定後端網址：代表音樂功能沒開，回 404
  if (!base) return Response.json({ error: "Music backend not configured" }, { status: 404 });
  // 只允許 GET（讀取）；WebSocket 連線一開始也是用 GET 發起的，所以也會通過
  if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET" } });

  const url = new URL(request.url);
  // 是不是要開即時音樂串流（WebSocket）
  const isSocket = pathname === "/ws/music";
  // Lyria 是要花錢的服務：只允許本網站自己的頁面開啟音樂串流。
  // 瀏覽器開 WebSocket 時一定會附上 Origin 標頭（說明請求來自哪個網站），
  // 如果 Origin 不是本網站，就回 403「禁止存取」。
  if (isSocket && request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });

  // 複製一份原始請求的標頭，再做幾個調整後才送給後端
  const headers = new Headers(request.headers);
  // 刪掉 Cookie：使用者在本網站的 Cookie 不該傳給別的伺服器
  headers.delete("Cookie");
  // 刪掉 Host：讓 fetch 依照後端網址自動填入正確的 Host，否則 Render 會認不得這個請求
  headers.delete("Host");
  // 只有 WebSocket 串流需要存取碼；有設定的話就加在 X-Access-Code 標頭裡
  if (isSocket && env.MUSIC_ACCESS_CODE) headers.set("X-Access-Code", env.MUSIC_ACCESS_CODE);
  // 送出請求：後端網址 + 同樣的路徑 + 同樣的查詢字串（? 後面那段）。
  // 如果是 WebSocket 的「升級」請求，會直接整條接通：之後每一則訊息都由 Cloudflare 自己轉送，
  // 不會每則訊息都執行一次這段程式碼（所以不會一直消耗 Worker 時間）。
  return fetch(base + pathname + url.search, { method: "GET", headers });
}
