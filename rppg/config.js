// ============================================================
// 部署設定（放到網路上時才用得到）
//
// 在自己電腦上（http://localhost:8765）：網頁和 Python 後端是同一個網址，這裡不用改。
// 放到 Vercel 之後：網頁在 Vercel，Python 後端在 Render，兩個網址不同，
// 所以要在這裡寫上 Render 後端的網址（例如 https://rppg-backend.onrender.com）。
//
// ⚠️ 這裡只能放「公開也沒關係」的東西（網址）。API 金鑰絕對不能寫在這裡：
//    網頁的檔案任何人都能看到，金鑰只放在 Render 的 Environment（GEMINI_API_KEY）。
// ============================================================

// DEPLOY：部署相關設定，目前只有一個欄位 backendUrl（音樂後端的網址）。
// music.js 會讀這個值來決定要把音樂請求送到哪裡。
export const DEPLOY = {
  // [AI Coach 複製版] 留空字串 = 跟網站同一個網址；
  // 在 AI 臨場教練網站上，是由 Cloudflare Worker（雲端轉接程式）把音樂相關的請求轉送到 Render 後端，
  // 所以網頁本身不需要知道 Render 的網址。
  backendUrl: '',
};
