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

export const DEPLOY = {
  // [AI Coach copy] empty = same address as the website; the Cloudflare Worker forwards music requests to Render
  backendUrl: '',
};
