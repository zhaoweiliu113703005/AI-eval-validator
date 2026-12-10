# AI 臨場教練｜AI Practice Coach

網站 / Live site: https://ai-eval-validator.ai-coach-nccu.workers.dev/

用 AI 練習**模擬面試**和**課堂報告**：AI 面試官（或教授）依你的履歷、職缺說明或報告內容提問與追問，結束後給逐題回饋；練習時用鏡頭在瀏覽器裡量心率、表情與臉部朝向，緊張時可以播放依心率調整的背景音樂。
Practice **mock interviews** and **class presentations** with AI: an AI interviewer (or professor) asks and follows up based on your resume, the job description, or your talk, then gives per-question feedback. The camera measures heart rate, expression, and face direction in the browser, and heart-rate-adaptive music can play when you get nervous.

## 使用方式 / How to use

- 建議用電腦版 Chrome 或 Edge，允許鏡頭和麥克風，並戴耳機（面試官的聲音和音樂才不會被麥克風收進去）。
  Use desktop Chrome or Edge, allow the camera and microphone, and wear headphones.
- 第一次使用會下載約 200 MB 的語音辨識模型，之後瀏覽器會記住；下載完成前可以先打字作答。
  The first visit downloads a ~200 MB speech model (cached afterwards); you can type answers until it is ready.
- 光線充足、臉在畫面中，心率才量得準。Good lighting and a centered face give better heart-rate readings.
- 流程 / Flow：設定 → 準備頁（AI 出題＋約 30 秒靜坐量平靜心率）→ 暖身（問名字／第幾組）→ 作答 → 回饋報告。
  Setup → preparation (AI writes questions while a ~30 s rest sets your baseline heart rate) → warm-up → answers → feedback report.

## 隱私 / Privacy

影像和聲音只在瀏覽器裡分析，不會上傳。送給 AI 的只有文字和數字：履歷、職缺說明、作答逐字稿，以及心率與表情的統計數字。上傳的 PDF／Word／PPT 也是在瀏覽器裡先轉成文字。
Video and audio are analyzed only in the browser and never uploaded. Only text and numbers go to the AI: resume, job description, answer transcript, and heart-rate / expression statistics. Uploaded PDF / Word / PowerPoint files are turned into text in the browser first.

## 檔案 / Files

```
index.html, style.css, app.js   前端（純 HTML/CSS/JS，沒有框架）/ front end, no framework
rppg/          心率（rPPG）與閉環音樂，來自組員的專案 / heart rate and closed-loop music (teammate's project)
models/        表情 CNN（ONNX，在瀏覽器裡執行）/ expression CNN, runs in the browser
cnn/           表情 CNN 的訓練筆記本與說明 / training notebooks and notes
stt/           語音辨識（sherpa-onnx WASM，在 Web Worker 裡執行）/ speech-to-text in a Web Worker
interviewers/  AI 面試官照片（各領域一位，每人 6 個表情）/ interviewer photos, 6 frames each
img/, icons/, music/   背景圖、圖示、內建音樂素材 / images, icons, built-in music stems
worker/        後端（Cloudflare Worker，處理 /api/*）/ backend for /api/*
server/, render.yaml   AI 即時音樂後端（Render）/ real-time AI music backend on Render
tools/         開發用工具，不是網站的一部分 / dev tools, not served
```

## 後端 / Backend

`worker/index.js` 處理 `/api/*`，其他網址回傳網站檔案。AI 模型是 Agnes（`agnes-3.0-flash`），金鑰是 Cloudflare 的 Secret `AI_API_KEY`，只存在後端。沒設定金鑰時回傳範例資料（mock），前端會標示出來。
`worker/index.js` serves `/api/*`; everything else is the static site. The AI is Agnes (`agnes-3.0-flash`); its key is the Cloudflare secret `AI_API_KEY` and never reaches the browser. Without a key the API returns mock data, which the front end labels as such.

| Endpoint | 用途 / Purpose |
|---|---|
| `POST /api/start` | 出題：面試依領域、職缺、履歷、職缺說明；報告依逐字稿、課程與投影片文字 / write the questions |
| `POST /api/answer` | 收一段回答，決定追問（每題最多 1 次）或下一題 / follow up (max once per question) or move on |
| `POST /api/report` | 逐題評分與回饋 / per-question scores and feedback |

詳細欄位寫在各檔案開頭的註解。Request and response fields are documented at the top of each handler in `worker/api/`.

即時 AI 音樂由 `server/`（部署在 Render）提供，Worker 用 `MUSIC_BACKEND_URL`、`MUSIC_ACCESS_CODE` 轉接；沒有設定時改用 `music/` 裡的內建音樂。
Real-time AI music comes from `server/` on Render, proxied by the Worker (`MUSIC_BACKEND_URL`, `MUSIC_ACCESS_CODE`); without it the built-in stems in `music/` are used.

## 部署 / Deploy

推到 GitHub 的 `main` 分支後，Cloudflare Workers Builds 會自動部署（設定在 `wrangler.jsonc`；不公開的檔案列在 `.assetsignore`）。金鑰一律在 Cloudflare／Render 的網頁後台設定，不放進程式碼。
Pushing to `main` deploys automatically with Cloudflare Workers Builds (`wrangler.jsonc`; files not served are listed in `.assetsignore`). Keys are set only in the Cloudflare / Render dashboards, never in the code.

本機預覽 / Local preview: `python -m http.server 8000`，開 http://localhost:8000 。沒有後端時會用範例題目。Without the backend, sample questions are used.
