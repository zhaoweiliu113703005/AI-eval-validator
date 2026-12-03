# AI 臨場教練｜AI Practice Coach（前端示意版）

純前端，**尚未串接任何 AI 模型**，畫面中的分析結果都是範例資料。
Front-end only. **No AI model is connected yet**; all analysis results are sample data.

## 檔案 / Files

```
index.html   頁面骨架 / page shell
style.css    樣式（自動支援深色模式）/ styles (with dark mode)
app.js       畫面切換、中英文、鏡頭 / routing, i18n, camera
tools/gen_interviewer.py   產生 AI 面試官影像（開發用，不是網站的一部分）/ generates the interviewer media (dev tool)
assets/interviewer/        產生出來的面試官照片與影片 / generated interviewer image and video loops
worker/                    後端（Cloudflare Worker，處理 /api/*）/ backend
wrangler.jsonc             Cloudflare 設定 / Cloudflare config
.assetsignore              不公開的檔案 / files not served on the site
models/                    表情 CNN 模型（瀏覽器裡執行）/ expression CNN, runs in the browser
cnn/                       表情 CNN 的訓練筆記本與說明 / training notebooks and notes
```

## AI 面試官影像 / AI interviewer video

面試畫面左邊是 AI 面試官：平常播「聆聽」影片，朗讀題目時切換成「說話」影片。影片是事先用 Agnes AI 產生好的檔案，網站執行時**不會**呼叫任何 API。還沒產生檔案時，畫面會顯示一個「AI」佔位圖。
The interview screen shows an AI interviewer: an "idle" loop while listening and a "talk" loop while the question is read aloud. The videos are generated once with Agnes AI and served as static files; the site makes **no** API call at runtime. Without the files, a plain "AI" placeholder is shown.

Generate them (Python 3, no extra packages; the key stays in an environment variable and is never saved):
```
$env:AGNES_API_KEY = "your key"
python tools/gen_interviewer.py image   # portrait; re-run until you like it
python tools/gen_interviewer.py video   # idle.mp4 + talk.mp4 from that portrait
```
To change the interviewer's look or movement, edit `PORTRAIT_PROMPT` and `CLIPS` in the script.

## 目前能用的功能 / What works now

- 五個畫面：首頁簡介 → 設定 → 面試進行中／課堂報告 → 回饋報告（網址 `#intro`、`#setup`、`#interview`、`#present`、`#report`）
- 右上角中文／English 切換，會記住選擇
- 「開啟鏡頭」顯示真的鏡頭畫面（只在瀏覽器裡，不上傳）
- 表情辨識：開鏡頭後，用 MediaPipe 找臉，再用我們自己訓練的 CNN（`models/expression_cnn.onnx`，用 FER+ 標籤訓練，8 種表情，FER+ 測試準確率 82.4%）在瀏覽器裡判斷表情；前 15 秒是暖身基準，之後依「負面表情比例」比基準高多少顯示放鬆／略緊繃／緊繃。訓練方式見 `cnn/README.md`
  Expression: after the camera turns on, MediaPipe finds the face and our own CNN (`models/expression_cnn.onnx`, trained on FERPlus labels, 8 expressions, 82.4% on the FERPlus test set) classifies it in the browser. The first 15 s set a personal baseline; tension is how far the share of negative expressions rises above it. See `cnn/README.md` for training.
- 偵測到緊張時可以「播放放鬆音樂」：面試照常進行，音樂在背景播放，直到使用者停止。目前只有畫面、計時和音量條，沒有聲音；之後接上組員測試的音樂 API（接的位置見 app.js 的 `startMusic`）
  Relaxing music plays in the background while the interview continues. Visual only for now; hook the team's music API into `startMusic` in app.js.
- 「再唸一次題目」用瀏覽器內建語音朗讀
- 職缺說明、履歷可以上傳 PDF／Word（.docx）／TXT／Markdown（.md）／JPG／PNG 或拖曳檔案；檔案原樣交給後端，再由後端送給 AI 讀取
  Job description and resume accept PDF / Word (.docx) / TXT / Markdown (.md) / JPG / PNG (upload or drag and drop). Files are sent as-is to the backend, which passes them to the AI model.

## 後端 / Backend: Cloudflare Worker (`worker/`)

後端放在 `worker/`（入口 `worker/index.js`，三支 API 在 `worker/api/`），部署到 Cloudflare 後就是同網址的 `/api/...`；其他網址都回傳網站檔案。還沒設定 AI 金鑰時是**模擬模式**，回傳範例資料，整個流程照樣能跑。
The backend lives in `worker/` (entry `worker/index.js`, handlers in `worker/api/`) and serves `/api/...` on the same Cloudflare site; everything else is the static website. Until an AI key is set it runs in **mock mode** and returns sample data, so the whole flow works.

| Endpoint | Request | Response |
|---|---|---|
| `POST /api/start` | `multipart/form-data` from `buildStartForm()` (fields below) | `{ session_id, lang, questions: [{ id, stage, text }] }` |
| `POST /api/answer` | `multipart/form-data`: `audio`, `session_id`, `question_id`, `follow_ups_used`, `lang` | `{ transcript, decision: "follow_up" \| "next" \| "end", question, follow_ups_used }` |
| `POST /api/report` | JSON: `{ session_id, lang, answers: [{ question_id, question, transcript }], metrics }` | `{ total, summary, questions: [{ question_id, score, good, improve, quote, rewrite }] }` |

`/api/start` fields (try `buildStartForm()` in the browser console):

| Field | Value |
|---|---|
| `mode` | `interview` or `present` |
| `track` | field name in English, e.g. `Finance`, `Software / Data` |
| `job` | position name in English, or `other` |
| `job_label` | the same position in the practice language (for display) |
| `lang` | `zh` or `en` — language for questions, follow-ups, and the report |
| `jd_text`, `resume_text` | text typed or pasted by the user (may be empty) |
| `jd_file`, `resume_file` | optional uploaded file (max 10 MB) |

The AI services are still to be decided. When one is chosen, put its key in the Worker
(Settings → Variables and Secrets, name `AI_API_KEY`) and fill in the `TODO` in each handler. Keys never go in the front end.
Most AI models read PDF, images, and plain text directly but **not .docx**, so convert .docx to text first.

前端在連不到後端時（本機預覽、或 Vercel 這種不跑 `worker/` 的地方）會自動改用範例題目。
Without a backend (local preview, or hosts that don't run `worker/`) the front end falls back to the sample question.

## 部署到 Cloudflare / Deploy to Cloudflare Workers (free)

1. dash.cloudflare.com → **Workers & Pages** → **Create** → **Import a repository**，連 GitHub，選 `AI-eval-validator`。
2. 專案名稱用 **`ai-eval-validator`**（要跟 `wrangler.jsonc` 的 `name` 一樣），其他設定用預設（Deploy command：`npx wrangler deploy`）。
3. 之後每次推到 `main` 會自動部署到 `ai-eval-validator.<帳號子網域>.workers.dev`；推到其他分支會有預覽網址。
4. （選好 AI 服務後）Worker 的 Settings → Variables and Secrets 加上 `AI_API_KEY`（類型 Secret）。

`wrangler.jsonc` serves the repo root as static assets (minus `.assetsignore`) and runs `worker/index.js` only for `/api/*`.
Free plan: 100,000 Worker requests per day; static files don't count. Request bodies up to 100 MB, so 10 MB uploads are fine.

## 之後要串模型時 / Next steps

- 錄音與停頓偵測（前端），接上 `/api/answer` 的追問流程
- 選定 AI 服務後，填入 `worker/api/` 裡的 `TODO`；金鑰只放 Cloudflare 的環境變數
- 眼神（MediaPipe）、心率（rPPG）分析在瀏覽器裡跑，跟表情 CNN 一樣不上傳影像
