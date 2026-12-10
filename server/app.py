# [AI Coach 複本] 這個檔案是從隊友的專案（rppg-binaural 的 server/app.py）複製過來的。
# 唯一的修改：/ws/music 除了從 start 訊息讀展示密碼，也接受 HTTP 標頭 X-Access-Code 裡的密碼
# （這個標頭是由 worker/index.js，也就是 Cloudflare Worker 轉送請求時自動加上的）。
#
# ============================================================
# 檔案說明（給第一次讀的人）
# ------------------------------------------------------------
# 這是「AI 臨場教練」網站放鬆音樂功能的 Python 後端，部署在 Render 雲端主機上。
# 它用 FastAPI（一個 Python 的網頁伺服器框架）寫成，主要做三類事情：
#   (1) 一般 HTTP API（/api/...）：健康檢查、設定金鑰、檢查展示密碼、連線測試、
#       列出音樂庫、預先生成音樂素材、給控制台看的監控資料。
#   (2) WebSocket（/ws/music）：WebSocket 是一種「瀏覽器和伺服器之間一直開著」的雙向連線。
#       瀏覽器透過它把「心率、模式、Δf（雙耳節律的頻率差）」每 5 秒送過來，
#       後端把這些換算成 Google Lyria RealTime（Google 的即時 AI 作曲模型）的參數，
#       同時把 Lyria 生成的音樂（一小段一小段的 PCM 聲音資料）轉送回瀏覽器播放。
#   (3) 靜態網站：把整個網站的 HTML/JS/CSS 檔案提供給瀏覽器（放在檔案最後）。
#
# 主要流程（即時 AI 音樂）：
#   瀏覽器連上 /ws/music → 安全檢查（來源網站、展示密碼、每日用量）→ 連上 Lyria
#   → relay() 同時跑兩件事：pump() 把音樂轉給瀏覽器、control() 接收閉環指令調整音樂
#   → 結束時把錄音存成 WAV 放進「音樂庫」。
#
# 下面這段三個引號包起來的文字是 Python 的「文件字串」（docstring），是原作者寫的總說明。
# ============================================================
"""
rPPG 閉環雙耳節律系統 — Python 後端（FastAPI）

這個後端負責五件事：
  1. 提供網頁：在 http://localhost:8765 提供整個網站（同一個網址，舊資料不會不見）
  2. 保管 API 金鑰：金鑰只放在 server/.env，瀏覽器看不到。
     可以在「AI 音樂後端控制台」（music.html）貼上金鑰，後端幫你寫進 .env。
  3. 即時 AI 音樂＋閉環控制：瀏覽器 ⇄ 後端 ⇄ Google Lyria RealTime
     - 瀏覽器每 5 秒送來閉環結果（心率、模式、Δf），後端換算成 Lyria 的提示詞權重、密度、明亮度，
       再分小步平順地送給 Lyria（換算規則在 music_control.py）
     - 同時把音樂錄成 WAV 存進「音樂庫」
  4. 預先生成 AI 音樂素材：放鬆版＋專注版各一段，實驗時在瀏覽器依閉環交叉淡化（不需要網路）
  5. 即時監控（monitor.py）：把後端每一步在做什麼記下來，給控制台網頁顯示

啟動方式：雙擊「啟動系統.bat」（會自動用這個後端）
手動啟動：server\\.venv\\Scripts\\python.exe -m uvicorn app:app --app-dir server --port 8765
"""

# 讓型別標註（例如 dict | None）在較舊的 Python 版本也能使用
from __future__ import annotations

# ---- Python 內建模組 ----
#   array：緊湊的數字陣列，用來存 16-bit 聲音取樣
#   asyncio：非同步（async/await）：讓伺服器同時處理很多連線而不卡住
#   hmac：這裡只用它的 compare_digest：安全地比對密碼（避免從比對時間猜出密碼）
#   json：讀寫 JSON 格式（音樂庫的說明檔）
#   math：sin/cos/pi 等數學函式（交叉淡化、測試音源）
#   mimetypes：設定檔案類型（例如 .js 要當成 JavaScript）
#   os：讀環境變數（金鑰、設定）
#   re：正規表示式：檢查字串格式
#   time：取得時間（時間戳記、計時）
#   unicodedata：文字正規化（全形轉半形）
#   warnings：關掉不需要的警告訊息
#   wave：讀寫 WAV 聲音檔
#   Path：處理檔案路徑
import array
import asyncio
import hmac
import json
import math
import mimetypes
import os
import re
import time
import unicodedata
import warnings
import wave
from pathlib import Path

# ---- 第三方套件 ----
#   load_dotenv：從 .env 檔案讀取設定（例如 API 金鑰）
#   FastAPI 等：網頁伺服器框架本體、錯誤回應、請求、WebSocket 連線與「連線中斷」錯誤
#   CORSMiddleware：CORS，控制「哪些網站可以呼叫這個後端」
#   FileResponse：直接把檔案（WAV）回傳給瀏覽器
#   StaticFiles：提供網站的靜態檔案
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# ---- 同一個資料夾裡的自家模組 ----
#   music_control（簡稱 mc）：閉環音樂控制，把 Δf／心率換算成 Lyria 的參數
#   Monitor：即時監控，記錄後端每一步在做什麼
import music_control as mc
from monitor import Monitor

# Google 套件每次連線都會印「實驗性功能」的提醒，我們已經知道了，不要洗版
warnings.filterwarnings("ignore", message="Realtime music generation is experimental")

# ---------- 基本設定與常數 ----------
# VERSION：後端版本（用日期表示），會顯示在健康檢查與控制台上
VERSION = "2026-11-12"
# HERE／ROOT／CACHE／ENV_FILE：後端資料夾、網站根目錄、音樂快取資料夾、金鑰設定檔的位置
HERE = Path(__file__).resolve().parent          # rPPG-Binaural/server
ROOT = HERE.parent                              # rPPG-Binaural（網站本體）
CACHE = HERE / "music_cache"                    # 音樂庫與 AI 音樂素材
# 音樂快取資料夾不存在就自動建立
CACHE.mkdir(exist_ok=True)
ENV_FILE = HERE / ".env"

# 把 server/.env 裡的設定載入成環境變數（在 Render 上則是直接用 Render 設定的環境變數）
load_dotenv(ENV_FILE)
# API_KEY：Google Gemini API 金鑰（只存在後端，絕不傳給瀏覽器）
API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
# MODEL：要使用的 Lyria 模型名稱（預設是實驗版的即時音樂模型）
MODEL = os.getenv("LYRIA_MODEL", "models/lyria-realtime-exp").strip()
# 官方範例用 v1beta；舊範例出現過 v1alpha。先試 v1beta，連不上再試 v1alpha
API_VERSIONS = [v.strip() for v in os.getenv("LYRIA_API_VERSION", "v1beta,v1alpha").split(",") if v.strip()]
FAKE = os.getenv("LYRIA_FAKE", "") == "1"   # 測試用：不連 Google，由後端產生測試和弦（不需要金鑰、不計費）
MAX_LIBRARY = 30          # 音樂庫最多保留幾首（超過就刪最舊的）
MIN_SAVE_SEC = 20         # 少於 20 秒的錄音不存
MAX_SESSION_SEC = 15 * 60 # 單次串流最長 15 分鐘（避免忘記關掉一直計費）
STEM_SETS_KEEP = 3        # AI 音樂素材最多保留 3 組
STEM_FADE_SEC = 4         # 素材頭尾交叉淡化 4 秒，做成可以無縫循環
# EXTRA_ORIGINS：除了本機之外，允許呼叫這個後端的網站網址清單（從環境變數 ALLOWED_ORIGINS 讀，用逗號分隔）
# Origin（來源）＝瀏覽器自動附上的「這個請求是從哪個網站發出來的」
EXTRA_ORIGINS = [o.strip().rstrip("/") for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()]
# LOCAL_HOSTS：代表「這台電腦自己」的主機名稱（[::1] 是 IPv6 版本的 127.0.0.1）
LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}

# ---------- 雲端模式（部署到 Render 時開啟）----------
# 在自己電腦上：只有本機網頁能用，金鑰可以在控制台貼上。
# 在雲端：任何人都連得到這台主機，所以要多三道鎖：
#   1. 只接受 ALLOWED_ORIGINS 列出的網站（你的 Vercel 網址）
#   2. 要開 AI 串流、連線測試、生成素材，必須附上「展示密碼」ACCESS_CODE（沒設定就一律拒絕）
#   3. 每天最多生成 DAILY_LIMIT_MIN 分鐘的 AI 音樂（避免被濫用、控制費用）
#   金鑰只能在 Render 的 Environment 設定，網頁不能改。
CLOUD = os.getenv("CLOUD_MODE", "") == "1" or bool(os.getenv("RENDER"))   # Render 會自動設定 RENDER=true
# norm_code：把展示密碼整理成統一格式。
#   輸入：任何值（字串、None…）；輸出：整理後的 UTF-8 位元組（bytes）
#   NFKC 正規化會把全形英數（例如「ＡＢＣ１」）轉成半形（ABC1），再去掉前後的空白與引號。
def norm_code(s) -> bytes:
    """展示密碼統一格式再比對：全形字→半形（中文輸入法常打出全形英數）、去掉前後空白與引號"""
    s = unicodedata.normalize("NFKC", str(s or "")).strip().strip('"\'').strip()
    return s.encode("utf-8")   # 轉成位元組：中文密碼也能用 compare_digest 比對


# ACCESS_CODE：雲端模式的「展示密碼」（已整理成統一格式；沒設定就是空的，雲端會一律拒絕 AI 功能）
ACCESS_CODE = norm_code(os.getenv("ACCESS_CODE", ""))
# DAILY_LIMIT_SEC：每天最多生成多少秒 AI 音樂（環境變數用「分鐘」設定，預設 60 分鐘，這裡換算成秒）
DAILY_LIMIT_SEC = float(os.getenv("DAILY_LIMIT_MIN", "60")) * 60
usage = {"day": "", "sec": 0.0}           # 今天已經生成幾秒 AI 音樂（主機重開會歸零）
failed_codes: dict[str, list[float]] = {}   # 密碼打錯的紀錄（每個 IP），擋暴力猜密碼
# CLIENT_NAMES：瀏覽器端用來表明自己是誰的代號 → 顯示在監控紀錄上的中文名稱
CLIENT_NAMES = {"experiment": "實驗流程", "console": "控制台試玩", "preview": "設定頁試聽"}

# Windows 有時把 .js 登錄成 text/plain，瀏覽器就不肯當成模組執行，這裡統一指定
# （MIME 類型＝告訴瀏覽器「這個檔案是什麼種類」的標籤，例如 text/javascript）
for ext, mime in {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
                  ".task": "application/octet-stream", ".onnx": "application/octet-stream", ".json": "application/json", ".css": "text/css",
                  ".md": "text/plain"}.items():
    mimetypes.add_type(mime, ext)

# 建立 FastAPI 應用程式本體：下面所有 @app.get／@app.post／@app.websocket 都是掛在它上面的網址
app = FastAPI(title="rPPG Binaural Backend", version=VERSION)
# 加上 CORS 中介層（middleware＝每個請求進來前都會先經過的一道關卡）：
# 瀏覽器在別的網站呼叫這個後端時，會依這裡的設定決定是否放行
app.add_middleware(
    CORSMiddleware,
    # 只允許本機的網頁呼叫（之後若部署到雲端，在 .env 的 ALLOWED_ORIGINS 加上網站網址）
    allow_origins=["http://localhost:8765", "http://127.0.0.1:8765"] + EXTRA_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

# monitor：全域的監控物件，負責記錄事件與目前串流／工作的狀態（給控制台網頁看）
monitor = Monitor()
music_lock = asyncio.Lock()   # 同時只允許一個 AI 音樂串流或生成工作（控制費用）
# 後端一啟動就記一筆紀錄：版本、有沒有金鑰、是不是測試音源、雲端模式的各項設定
monitor.log("system", f"後端啟動（版本 {VERSION}）；金鑰{'已設定' if API_KEY else '尚未設定'}；"
                      f"{'測試音源模式（不連 Google）' if FAKE else '模型 ' + MODEL}"
                      f"{f'；雲端模式（允許網站 {len(EXTRA_ORIGINS)} 個、每日上限 {DAILY_LIMIT_SEC / 60:.0f} 分鐘、展示密碼' + ('已設定' if ACCESS_CODE else '未設定→不開放 AI') + '）' if CLOUD else ''}")


# ------------------------------------------------------------
# 0. 安全檢查：只接受「這台電腦上的網頁」
#    - Host 一定要是 localhost／127.0.0.1（擋掉 DNS rebinding 攻擊）
#    - 會花錢或改設定的請求（POST、WebSocket）還要檢查 Origin：
#      別的網站就算知道網址，也不能偷用你的金鑰
#    - 雲端模式例外：只認 ALLOWED_ORIGINS 列出的網站（見下面 request_ok）
# ------------------------------------------------------------
# _host_name：從 Host 標頭取出「主機名稱」（去掉後面的 :埠號）。
#   輸入：例如 "localhost:8765" 或 "[::1]:8765"；輸出：例如 "localhost" 或 "[::1]"
#   IPv6 位址本身含有冒號，所以用中括號包起來，要特別處理到 "]" 為止。
def _host_name(host: str) -> str:
    host = (host or "").lower()
    if host.startswith("["):
        return host[: host.find("]") + 1]
    return host.split(":")[0]


# request_ok：判斷這個請求「可不可以放行」。
#   輸入：headers＝請求的標頭；require_origin＝是否一定要附 Origin（花錢／改設定的請求要）
#   輸出：True＝放行，False＝拒絕
#   判斷順序：
#     1. Origin 在 ALLOWED_ORIGINS 白名單裡 → 放行
#     2. 雲端模式：沒有 Origin（例如直接在網址列打開、或伺服器對伺服器）而且這個 API 不要求 Origin → 放行；其餘拒絕
#     3. 本機模式：Host 必須是 localhost 類；沒有 Origin 時看是否要求 Origin；
#        有 Origin 時必須和自己同一個網址（也就是本機網頁發出的）
def request_ok(headers, require_origin: bool) -> bool:
    host = headers.get("host", "")
    origin = headers.get("origin")
    if origin and origin.rstrip("/") in EXTRA_ORIGINS:
        return True
    if CLOUD:                                  # 雲端：只認 ALLOWED_ORIGINS
        return origin is None and not require_origin
    if _host_name(host) not in LOCAL_HOSTS:
        return False
    if origin is None:
        return not require_origin
    return origin == f"http://{host}"


# guard：給一般 HTTP API 用的守門員。request_ok 不通過就直接回 403（禁止存取）錯誤，
#   後面的程式就不會執行。輸入：request＝這次的請求；require_origin 同上。沒有回傳值。
def guard(request: Request, require_origin: bool = True):
    if not request_ok(request.headers, require_origin):
        raise HTTPException(status_code=403, detail="只接受本機或指定網站的請求")


# client_ip：找出使用者的 IP 位址（用來記錄「誰密碼打錯太多次」）。
#   在 Render 上，請求會先經過代理伺服器，真正的使用者 IP 放在 X-Forwarded-For 標頭的第一個；
#   沒有這個標頭就用 fallback（連線本身的位址）。輸出：IP 字串。
def client_ip(headers, fallback: str = "?") -> str:
    fwd = headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() if fwd else fallback


# code_problem：雲端模式的三道檢查（輸入：使用者送來的密碼 code、使用者 IP）
#   依序檢查：1 小時內錯 10 次就鎖住 → 後端有沒有設定密碼 → 密碼對不對 → 今天用量滿了沒
def code_problem(code, ip: str) -> dict | None:
    """雲端模式檢查展示密碼與每日用量。沒問題回傳 None，有問題回傳錯誤內容。"""
    if not CLOUD:
        return None
    now = time.time()
    # 只保留最近 1 小時（3600 秒）內的錯誤紀錄，太舊的自動忘掉
    recent = [t for t in failed_codes.get(ip, []) if now - t < 3600]
    failed_codes[ip] = recent
    if len(recent) >= 10:
        return {"code": "locked", "hint": "密碼錯太多次，請一小時後再試。"}
    if not ACCESS_CODE:
        return {"code": "no_code_set", "hint": "雲端後端還沒設定展示密碼（ACCESS_CODE），為了安全不開放 AI 音樂。"}
    # compare_digest：不論密碼錯在第幾個字，比對時間都一樣，壞人無法從「回應快慢」猜出密碼
    if not hmac.compare_digest(norm_code(code), ACCESS_CODE):
        recent.append(now)
        monitor.log("error", "有人輸入了錯誤的展示密碼")   # 不記 IP，監控頁是公開的
        return {"code": "bad_code", "hint": "展示密碼不對：請到控制台輸入正確的展示密碼。"}
    if usage_today() >= DAILY_LIMIT_SEC:
        return {"code": "daily_limit", "hint": f"今天的 AI 音樂已經用滿 {DAILY_LIMIT_SEC / 60:.0f} 分鐘，明天再試（改用預先生成素材）。"}
    return None


# usage_today：回傳「今天」已經生成幾秒 AI 音樂。
#   如果日期換了（過了午夜），就把計數歸零重新開始。輸出：秒數（float）
def usage_today() -> float:
    day = time.strftime("%Y-%m-%d")
    if usage["day"] != day:
        usage["day"], usage["sec"] = day, 0.0
    return usage["sec"]


# add_usage：把這次新生成的音樂秒數加進今天的用量。
#   先呼叫 usage_today() 確保換日時已經歸零，再累加。輸入：seconds＝秒數
def add_usage(seconds: float):
    usage_today()
    usage["sec"] += seconds


# mask：把金鑰遮起來只露出頭尾 4 個字，給控制台顯示「目前用的是哪一把」。
#   輸入：金鑰字串；輸出：遮罩後的字串（太短的金鑰就只顯示「已設定」，空的回傳空字串）
def mask(key: str) -> str:
    """只顯示金鑰的頭尾，例如 AIza…k3Q9（不會把整把金鑰傳回網頁）"""
    if not key:
        return ""
    return f"{key[:4]}…{key[-4:]}" if len(key) >= 12 else "已設定"


# ------------------------------------------------------------
# 錯誤翻譯：把 Google 回傳的英文錯誤換成看得懂的中文建議
# ------------------------------------------------------------
# ERROR_RULES：錯誤對照表。每一條是 (關鍵字們, 錯誤代碼, 中文建議)。
#   錯誤訊息（轉成小寫後）只要含有任一個關鍵字，就認定是這一類錯誤。
#   由上往下比對，先符合的先用，所以順序有意義。
ERROR_RULES = [
    (("api key not valid", "api_key_invalid", "invalid api key", "api key expired", "key expired"),
     "bad_key", "金鑰無效或已過期：請回 Google AI Studio 重新複製「完整」的金鑰，再貼一次。"),
    (("location is not supported", "user location", "not available in your country", "region"),
     "region", "這個地區或帳號不能使用 Lyria RealTime。"),
    (("billing", "payment", "prepay", "credit"),
     "billing", "Google 要求先設定付費才能使用這個模型：請金鑰的主人（大人）到 Google AI Studio 的 Billing 頁面設定。"),
    (("quota", "resource_exhausted", "resource exhausted", "rate limit", "429"),
     "quota", "用量額度用完了：請等幾分鐘再試，或到 Google AI Studio 查看用量上限。"),
    (("permission", "denied", "forbidden", "403", "unauthenticated", "401"),
     "permission", "這把金鑰沒有使用 Lyria RealTime 的權限：可能需要啟用付費，或帳號不符合使用條件（須年滿 18 歲）。"),
    (("not found", "404", "unknown model", "is not supported"),
     "model", "找不到模型 lyria-realtime-exp：Google 可能改了模型名稱或停用了這個實驗模型（見 docs/09）。"),
    (("getaddrinfo", "11001", "name or service", "nodename", "temporary failure", "unreachable",
      "connection refused", "timeout", "timed out", "ssl", "cannot connect", "connect call failed"),
     "network", "連不到 Google 伺服器：請確認這台電腦有網路（學校網路可能擋住，可以改用手機熱點）。"),
]


# explain_error：把一個 Python 例外（錯誤物件）翻譯成中文建議。
#   輸入：e＝發生的錯誤；輸出：(錯誤代碼, 中文建議, 原始訊息前 400 字)
#   都比對不到就回傳 "unknown"。
def explain_error(e: BaseException) -> tuple[str, str, str]:
    """回傳 (錯誤代碼, 中文建議, 原始訊息)"""
    # 原始訊息＝錯誤類型名稱＋錯誤內容，例如 "ConnectionError: ..."
    detail = f"{type(e).__name__}: {e}"
    rcvd = getattr(e, "rcvd", None)   # websockets 的連線關閉資訊（Google 會在這裡寫原因）
    if rcvd is not None:
        detail += f" (close {getattr(rcvd, 'code', '')} {getattr(rcvd, 'reason', '')})"
    low = detail.lower()
    for words, code, hint in ERROR_RULES:
        if any(w in low for w in words):
            return code, hint, detail[:400]
    return "unknown", "連線失敗（原因不明），請看下面的原始訊息，或把它截圖給老師。", detail[:400]


# fail：發生錯誤時的共用處理：翻譯錯誤 → 記到監控紀錄 → 組成要回給瀏覽器的結果。
#   輸入：e＝錯誤；輸出：{"ok": False, "code": 代碼, "hint": 中文建議, "detail": 原始訊息}
def fail(e: BaseException) -> dict:
    code, hint, detail = explain_error(e)
    monitor.log("error", hint, code=code, detail=detail)
    return {"ok": False, "code": code, "hint": hint, "detail": detail}


# ------------------------------------------------------------
# 1. 健康檢查與設定
# ------------------------------------------------------------
# GET /api/health：健康檢查。瀏覽器用它確認「後端活著嗎、能不能用 AI 音樂」。
#   不需要任何安全檢查（只回報狀態，不含金鑰）。
#   輸出：版本、有沒有金鑰、是否測試音源、模型名稱、是否忙碌中、音樂庫與素材數量、
#         是否雲端模式、今天還剩幾分鐘可用（只有雲端才有）
@app.get("/api/health")
def health():
    return {
        "ok": True,
        "version": VERSION,
        "lyria": bool(API_KEY) or FAKE,  # 有沒有設定 Gemini API 金鑰（不回傳金鑰本身）
        "fake": FAKE,
        "model": "fake-test-tone" if FAKE else MODEL,
        "busy": music_lock.locked(),
        "library": len(list_library()),
        "stems": len(list_stem_sets()),
        "steer": True,                   # 這個版本的後端會做閉環音樂控制
        "cloud": CLOUD,                  # 雲端模式：要展示密碼、金鑰不能從網頁改
        "code_required": CLOUD,
        "daily_left_min": round(max(0.0, DAILY_LIMIT_SEC - usage_today()) / 60, 1) if CLOUD else None,
    }


# GET /api/config：給控制台看目前的設定（金鑰只回傳遮罩後的樣子，例如 AIza…k3Q9）。
#   輸出：有沒有金鑰、金鑰提示、.env 檔是否存在、模型、是否測試音源、要嘗試的 API 版本、後端版本
@app.get("/api/config")
def get_config(request: Request):
    guard(request, require_origin=False)
    return {"ok": True, "key_set": bool(API_KEY), "key_hint": mask(API_KEY), "env_file": ENV_FILE.exists(),
            "model": MODEL, "fake": FAKE, "api_versions": API_VERSIONS, "version": VERSION}


# KEY_RE：金鑰格式的檢查規則（正規表示式）：只能是英文字母、數字、底線、減號、句點，長度 20～200 個字
KEY_RE = re.compile(r"^[A-Za-z0-9_\-.]{20,200}$")


# write_env：改寫 .env 設定檔中的某一行。
#   輸入：name＝設定名稱（例如 GEMINI_API_KEY）、value＝新的值。沒有回傳值。
#   做法：一行一行讀，遇到 "name=" 開頭的就換成新值；整個檔案都沒有就加在最後。
def write_env(name: str, value: str):
    """把 name=value 寫進 server/.env（其他設定保持不變；沒有 .env 就用 .env.example 當範本）"""
    src = ENV_FILE if ENV_FILE.exists() else HERE / ".env.example"
    lines = src.read_text(encoding="utf-8").splitlines() if src.exists() else []
    out, done = [], False
    for line in lines:
        if line.strip().startswith(f"{name}="):
            out.append(f"{name}={value}")
            done = True
        else:
            out.append(line)
    if not done:
        out.append(f"{name}={value}")
    ENV_FILE.write_text("\n".join(out) + "\n", encoding="utf-8")


# POST /api/config/key：從控制台網頁設定金鑰（只在本機模式能用）。
#   輸入（JSON）：{"key": "金鑰"}，空字串代表清除金鑰
#   輸出：成功與否、金鑰遮罩、若不是 AIza 開頭會多一個提醒 warn
@app.post("/api/config/key")
async def set_key(request: Request):
    """儲存（或清除）Gemini API 金鑰。金鑰寫進 server/.env，馬上生效，不用重開後端。"""
    # global：要修改的是檔案最上面那個全域變數 API_KEY，而不是建立一個新的區域變數
    global API_KEY
    guard(request)
    if CLOUD:
        return {"ok": False, "code": "cloud",
                "hint": "雲端後端的金鑰只能在 Render 的 Environment 設定（GEMINI_API_KEY），網頁不能改，這樣比較安全。"}
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(status_code=400)
    # 去掉使用者貼上時常多帶的空白與引號
    key = str(body.get("key") or "").strip().strip('"').strip("'")
    if not key:
        write_env("GEMINI_API_KEY", "")
        API_KEY = ""
        monitor.log("key", "已清除金鑰（server/.env）")
        return {"ok": True, "key_set": False}
    # 使用者如果把整行「GEMINI_API_KEY=xxxx」都貼上來，只取等號後面的金鑰
    if key.lower().startswith("gemini_api_key="):
        key = key.split("=", 1)[1].strip()
    if not KEY_RE.match(key):
        return {"ok": False, "code": "format",
                "hint": "金鑰格式不對：應該是一串英文字母與數字（通常是 AIza 開頭、約 39 個字），中間不能有空格或換行。"}
    write_env("GEMINI_API_KEY", key)
    API_KEY = key
    monitor.log("key", f"已儲存金鑰 {mask(key)} 到 server/.env")
    warn = None if key.startswith("AIza") else "這把金鑰不是 AIza 開頭，請確認是從 Google AI Studio 複製的 Gemini API 金鑰。"
    return {"ok": True, "key_set": True, "key_hint": mask(key), "warn": warn}


# POST /api/code/check：檢查展示密碼。
#   輸入（JSON）：{"code": "密碼"}；輸出：{"ok": True/False, ...錯誤原因}
@app.post("/api/code/check")
async def code_check(request: Request):
    """只檢查展示密碼對不對（不連 Lyria、不花錢）。打錯一樣算進「錯 10 次鎖一小時」。"""
    guard(request)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    problem = code_problem((body or {}).get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    # 「今天用量已滿」不算密碼錯誤：密碼本身是對的，所以這裡仍回報 ok
    if problem and problem["code"] != "daily_limit":
        return {"ok": False, **problem}
    return {"ok": True, "cloud": CLOUD}


# POST /api/music/test：AI 音樂連線測試。
#   輸入（JSON）：{"code": "展示密碼"}（雲端才需要）
#   輸出：成功時回傳延遲毫秒數、API 版本、取樣率、聲道數；失敗時回傳中文錯誤建議
#   流程：檢查金鑰 → 檢查密碼 → 確認沒有別的串流在用 → 連 Lyria → 等第一段音樂 → 關閉
@app.post("/api/music/test")
async def music_test(request: Request):
    """連線測試：連上 Lyria、等到第一段音樂就停（只用幾秒鐘），回報延遲或看得懂的錯誤原因"""
    guard(request)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    if not API_KEY and not FAKE:
        return {"ok": False, "code": "no_key", "hint": "還沒有設定金鑰：請先完成第 2 步。"}
    problem = code_problem((body or {}).get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    if problem:
        return {"ok": False, **problem}
    if music_lock.locked():
        return {"ok": False, "code": "busy", "hint": "後端正在播放或生成 AI 音樂，請先停止再測試。"}
    # async with music_lock：拿到「音樂鎖」才繼續，離開這個區塊時自動釋放（同一時間只能有一個人用 Lyria）
    async with music_lock:
        monitor.log("test", "連線測試：正在連到 Lyria RealTime…")
        # time.monotonic()：只會往前走的計時器，適合量經過了多久（不受電腦調時間影響）
        t0 = time.monotonic()
        # 用預設風格、喚醒度 0.3 產生一組測試用的提示詞與設定
        prompts, config = mc.params_for(0.3, mc.DEFAULT_PROMPT, mc.Steer(), mc.fixed_config({}))
        try:
            # wait_for(..., timeout=20)：最多等 20 秒，超過就當作失敗（避免一直卡住）
            session, version, close = await asyncio.wait_for(open_lyria(prompts, config), timeout=20)
        except Exception as e:  # noqa: BLE001 — 任何錯誤都翻譯給使用者看
            return fail(e)
        try:
            rate, ch = await asyncio.wait_for(first_audio(session), timeout=20)
            ms = round((time.monotonic() - t0) * 1000)
        except Exception as e:  # noqa: BLE001
            return fail(e)
        finally:
            # 不管成功或失敗，都要停止並關閉連線（不然會一直生成音樂、一直計費）
            await safe_stop(session)
            await close()
    monitor.log("test", f"連線測試成功：{ms / 1000:.2f} 秒收到第一段音樂（{'測試音源' if FAKE else 'API ' + version}，{rate} Hz、{ch} 聲道）")
    return {"ok": True, "latency_ms": ms, "api_version": version, "rate": rate, "channels": ch, "fake": FAKE}


# GET /api/monitor?after=N：監控資料。
#   輸入：after＝瀏覽器已經拿過的最後一筆事件編號（只回傳比它新的事件，省流量）
#   輸出：目前時間、版本、是否忙碌、金鑰狀態、monitor.snapshot()（目前串流／工作的狀態）、
#         音樂庫數量、最新幾組素材、新的事件紀錄
@app.get("/api/monitor")
def get_monitor(request: Request, after: int = 0):
    """控制台網頁每秒呼叫一次：目前狀態＋新的事件紀錄"""
    guard(request, require_origin=False)
    return {"ok": True, "now": time.time(), "version": VERSION, "busy": music_lock.locked(),
            "key_set": bool(API_KEY), "fake": FAKE, "model": MODEL, **monitor.snapshot(),
            "library": len(list_library()), "stems": list_stem_sets()[:STEM_SETS_KEEP],
            "events": monitor.since(after)}


# ------------------------------------------------------------
# 2. 音樂庫與 AI 音樂素材
#    音樂庫＝即時串流時順便錄下來的 WAV（music-日期-時間.wav，旁邊有同名 .json 說明檔）
#    AI 音樂素材（stem）＝預先生成的「放鬆版 calm」＋「專注版 focus」兩段可循環音樂，
#    一組素材有一個 stems-日期-時間.json 說明檔
# ------------------------------------------------------------
# NAME_RE：允許瀏覽器下載的檔名格式（只有音樂庫與素材的 WAV），例如
#   music-20261112-153000.wav、music-20261112-153000-1.wav、stem-20261112-153000-calm.wav
NAME_RE = re.compile(r"^(music-\d{8}-\d{6}(-\d+)?|stem-\d{8}-\d{6}-(calm|focus))\.wav$")


# list_library：列出音樂庫裡的所有錄音（新的在前面）。
#   輸出：清單，每一首包含檔名、秒數、提示詞、建立時間、設定、用途（kind）
def list_library():
    items = []
    # 檔名裡有日期時間，所以照檔名倒序排就是「最新的在最前面」
    for wav_path in sorted(CACHE.glob("music-*.wav"), reverse=True):
        # 每個 WAV 旁邊有同名的 .json 說明檔；讀不到或壞掉就當作沒有說明
        meta_path = wav_path.with_suffix(".json")
        meta = {}
        if meta_path.exists():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                meta = {}
        if meta.get("model") == "fake-test-tone" and not FAKE:
            continue   # 測試音源錄的不算 AI 音樂（正式模式不要拿來用）
        items.append({"file": wav_path.name, "seconds": meta.get("seconds"), "prompt": meta.get("prompt"),
                      "created": meta.get("created"), "config": meta.get("config"), "kind": meta.get("kind")})
    return items


# list_stem_sets：列出所有「完整可用」的 AI 音樂素材組（新的在前面）。
#   輸出：每組素材說明檔（dict）的清單；放鬆版或專注版的 WAV 少了任何一個就不列出來
def list_stem_sets():
    sets = []
    for meta_path in sorted(CACHE.glob("stems-*.json"), reverse=True):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if meta.get("model") == "fake-test-tone" and not FAKE:
            continue   # 測試音源做的素材，正式模式不要拿來用
        if all(meta.get(k) and (CACHE / meta[k]).exists() for k in ("calm", "focus")):
            sets.append(meta)
    return sets


# GET /api/music/library：回傳音樂庫清單（給瀏覽器挑一首來播）
@app.get("/api/music/library")
def music_library():
    return {"ok": True, "tracks": list_library()}


# GET /api/music/stems：回傳可用的 AI 音樂素材組清單
@app.get("/api/music/stems")
def music_stems():
    return {"ok": True, "sets": list_stem_sets()}


# GET /api/music/file/檔名：下載一個 WAV 檔。
#   輸入：網址裡的檔名；輸出：WAV 檔本身。檔名格式不對或檔案不存在都回 404（找不到）
@app.get("/api/music/file/{name}")
def music_file(name: str):
    if not NAME_RE.match(name):                      # 只允許音樂庫的檔名格式，避免讀到其他檔案
        raise HTTPException(status_code=404)
    path = CACHE / name
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path, media_type="audio/wav")


# WavRecorder：錄音機。即時串流時，每收到一段 Lyria 的聲音就寫進 WAV 檔，結束時存進音樂庫。
#   PCM＝最原始的數位聲音格式：一連串「每個瞬間的音量數字」；16-bit＝每個數字佔 2 個位元組。
class WavRecorder:
    """把串流的 16-bit PCM 一邊收一邊寫成 WAV 檔"""

    # 建立錄音機：決定檔名（用目前時間；同一秒已有檔案就加 -1、-2…）、打開 WAV 檔並寫好格式。
    #   輸入：prompt＝音樂風格提示詞、config＝音樂設定（存進說明檔用）、
    #         rate＝取樣率（每秒幾個取樣，預設 48000）、channels＝聲道數（2＝立體聲）、kind＝用途
    def __init__(self, prompt: str, config: dict, rate: int = 48000, channels: int = 2, kind: str = "experiment"):
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.path = CACHE / f"music-{stamp}.wav"
        n = 1
        while self.path.exists():
            self.path = CACHE / f"music-{stamp}-{n}.wav"
            n += 1
        self.rate, self.channels = rate, channels
        self.wav = wave.open(str(self.path), "wb")
        self.wav.setnchannels(channels)
        # 每個取樣 2 位元組＝16-bit
        self.wav.setsampwidth(2)
        self.wav.setframerate(rate)
        # 已經寫了幾個「影格」（frame＝同一瞬間所有聲道的取樣）
        self.frames = 0
        self.prompt, self.config, self.kind = prompt, config, kind

    # write：寫入一段聲音資料，並累計影格數。
    #   一個影格的位元組數＝2（16-bit）×聲道數，所以 影格數＝位元組數 ÷ (2×聲道數)
    def write(self, data: bytes):
        self.wav.writeframes(data)
        self.frames += len(data) // (2 * self.channels)

    # close：結束錄音。
    #   輸出：存檔成功就回傳檔名；錄不到 20 秒（MIN_SAVE_SEC）就刪掉檔案並回傳 None。
    #   存檔時會另外寫一個同名 .json 說明檔，並清掉超過 30 首的舊錄音。
    def close(self) -> str | None:
        self.wav.close()
        # 總秒數＝影格數 ÷ 每秒影格數
        seconds = self.frames / self.rate
        if seconds < MIN_SAVE_SEC:
            self.path.unlink(missing_ok=True)
            return None
        meta = {"seconds": round(seconds, 1), "prompt": self.prompt, "config": self.config, "kind": self.kind,
                "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": "fake-test-tone" if FAKE else MODEL}
        self.path.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
        prune_library()
        monitor.log("save", f"錄音存檔 {self.path.name}（{seconds:.0f} 秒）→ 音樂庫")
        return self.path.name


# prune_library：清理音樂庫，只保留最新的 MAX_LIBRARY（30）首。
#   檔名照時間排序（舊的在前），files[:-30] 就是「除了最後 30 個以外」＝比較舊的那些，連同 .json 一起刪掉
def prune_library():
    files = sorted(CACHE.glob("music-*.wav"))
    for old in files[:-MAX_LIBRARY]:
        old.unlink(missing_ok=True)
        old.with_suffix(".json").unlink(missing_ok=True)


# prune_stems：清理 AI 音樂素材，只保留最新的 STEM_SETS_KEEP（3）組。
#   每組要刪三個檔案：放鬆版 WAV、專注版 WAV、說明檔 stems-編號.json
def prune_stems():
    metas = sorted(CACHE.glob("stems-*.json"))
    for old in metas[:-STEM_SETS_KEEP]:
        # old.stem 是不含副檔名的檔名，例如 "stems-20261112-153000"，去掉前綴就得到組編號
        set_id = old.stem[len("stems-"):]
        for state in ("calm", "focus"):
            (CACHE / f"stem-{set_id}-{state}.wav").unlink(missing_ok=True)
        old.unlink(missing_ok=True)


# ------------------------------------------------------------
# 3. 連到 Lyria RealTime
# ------------------------------------------------------------
# open_lyria：建立一條到 Lyria 的音樂連線並開始生成。
#   輸入：prompts＝加權提示詞清單（例如 [{"text": "calm piano", "weight": 1.0}]，權重越大影響越大）、
#         config＝音樂生成設定（速度 bpm、密度、明亮度…）、fast_fake＝測試音源是否要快速產生（生成素材時用）
#   輸出：(session＝連線物件, 實際用的 API 版本, close＝之後用來關閉連線的函式)
#   會依序嘗試 API_VERSIONS 裡的每個版本，全部失敗才丟出最後一個錯誤。
async def open_lyria(prompts: list[dict], config: dict, fast_fake: bool = False):
    """連上 Lyria、送出初始提示詞與「完整」設定、開始播放。回傳 (session, API 版本, close)"""
    # 測試模式：不連 Google，改用下面的 FakeMusicSession 產生假音樂
    if FAKE:
        session = FakeMusicSession(fast=fast_fake)
        await session.set_weighted_prompts(prompts=prompts)
        await session.set_music_generation_config(config=config)
        await session.play()

        # 假連線的關閉方式：把 playing 設成 False，產生聲音的迴圈就會停下來
        async def close_fake():
            session.playing = False
        return session, "fake", close_fake

    from google import genai               # 放在這裡載入：沒有金鑰時後端也能正常啟動
    from google.genai import types

    last_error: BaseException | None = None
    for version in API_VERSIONS:
        client = genai.Client(api_key=API_KEY, http_options={"api_version": version})
        # connect() 回傳的是「非同步情境管理器」（平常用 async with 開關的物件）。
        # 這裡手動呼叫 __aenter__()／__aexit__()，是為了讓連線在這個函式結束後還能繼續開著，
        # 由呼叫的人之後再用 close() 關閉。
        cm = client.aio.live.music.connect(model=MODEL)
        try:
            session = await cm.__aenter__()
        except Exception as e:  # noqa: BLE001 — 連不上就換下一個 API 版本
            last_error = e
            continue
        try:
            # 連上之後依序：送提示詞 → 送完整設定 → 開始播放（Google 套件要求包成它自己的型別物件）
            await session.set_weighted_prompts(prompts=[types.WeightedPrompt(**p) for p in prompts])
            await session.set_music_generation_config(config=types.LiveMusicGenerationConfig(**config))
            await session.play()
        except Exception as e:  # noqa: BLE001
            # 連上了但設定失敗：先把這條連線關掉，再試下一個 API 版本
            last_error = e
            await _exit(cm)
            continue

        # close 函式：用預設參數 cm=cm 把「這一次的」連線記住，之後呼叫 close() 就會關掉它
        async def close(cm=cm):
            await _exit(cm)
        return session, version, close
    raise last_error or RuntimeError("無法連線到 Lyria RealTime")


# _exit：關閉一條 Lyria 連線（離開情境管理器）。關閉時發生錯誤就忽略。
async def _exit(cm):
    try:
        await cm.__aexit__(None, None, None)
    except Exception:  # noqa: BLE001 — 關閉時的錯誤不重要
        pass


# safe_stop：請 Lyria 停止生成音樂；連線已經斷了等錯誤一律忽略（「安全版」的 stop）
async def safe_stop(session):
    try:
        await session.stop()
    except Exception:  # noqa: BLE001
        pass


# safe_send：透過 WebSocket 傳一個 JSON 訊息給瀏覽器；傳送失敗（例如瀏覽器已關閉）就忽略
#   輸入：ws＝WebSocket 連線、obj＝要傳的資料（dict）
async def safe_send(ws: WebSocket, obj: dict):
    try:
        await ws.send_json(obj)
    except Exception:  # noqa: BLE001 — 瀏覽器已經關掉就算了
        pass


# first_audio：等 Lyria 送來第一段「有內容」的聲音，讀出它的格式就回傳（連線測試用）。
#   輸入：session＝Lyria 連線；輸出：(取樣率, 聲道數)；連線結束都沒收到聲音就丟出錯誤
async def first_audio(session) -> tuple[int, int]:
    # async for：一則一則地接收 Lyria 傳來的訊息（每則可能含有好幾段聲音 audio_chunks）
    async for message in session.receive():
        content = message.server_content
        if content and content.audio_chunks:
            for chunk in content.audio_chunks:
                if chunk.data:
                    return parse_format(getattr(chunk, "mime_type", None))
    raise RuntimeError("沒有收到音訊")


# clean_prompts：把瀏覽器送來的提示詞清單「消毒」，避免奇怪的資料送到 Lyria。
#   輸入：raw＝瀏覽器送來的清單（不保證格式正確）
#   輸出：最多 5 個 {"text": 文字(最多 300 字), "weight": 權重(限制在 -5～5)}；
#         權重為 0 或文字是空的就略過；全部無效時用預設風格 mc.DEFAULT_PROMPT
def clean_prompts(raw) -> list[dict]:
    out = []
    for p in (raw or [])[:5]:
        if not isinstance(p, dict):
            continue
        text = str(p.get("text", "")).strip()[:300]
        try:
            weight = float(p.get("weight", 1.0) or 1.0)
        except (TypeError, ValueError):
            weight = 1.0
        if text and weight != 0:
            out.append({"text": text, "weight": max(-5.0, min(5.0, weight))})
    return out or [{"text": mc.DEFAULT_PROMPT, "weight": 1.0}]


# clean_config：把瀏覽器送來的音樂設定「消毒」，只留下允許調整的欄位並限制範圍。
#   輸入：raw＝瀏覽器送來的設定；輸出：整理後的 dict（只含有送來的欄位）
#   可調的數值：density 密度 0～1、brightness 明亮度 0～1、guidance 貼近提示詞的程度 0～6、
#               temperature 隨機性 0～3；開關：靜音貝斯、靜音鼓、只留貝斯和鼓
def clean_config(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    cfg = {}

    # num：內部小工具。raw 裡有 key 這個欄位，就把它轉成數字、夾在 lo～hi 之間後放進 cfg；轉換失敗就略過
    def num(key, lo, hi, cast=float):
        if raw.get(key) is not None:
            try:
                cfg[key] = cast(max(lo, min(hi, float(raw[key]))))
            except (TypeError, ValueError):
                pass

    num("density", 0.0, 1.0)
    num("brightness", 0.0, 1.0)
    num("guidance", 0.0, 6.0)
    num("temperature", 0.0, 3.0)
    for key in ("mute_bass", "mute_drums", "only_bass_and_drums"):
        if key in raw:
            cfg[key] = bool(raw[key])
    return cfg


# parse_format：輸入聲音格式字串（可能是 None），輸出 (取樣率, 聲道數)；讀不到就用預設 48000 Hz、2 聲道
def parse_format(mime: str | None) -> tuple[int, int]:
    """從 'audio/l16;rate=48000;channels=2' 這類字串讀出取樣率與聲道數"""
    rate, ch = 48000, 2
    if mime:
        m = re.search(r"rate=(\d+)", mime)
        if m:
            rate = int(m.group(1))
        m = re.search(r"channels=(\d+)", mime)
        if m:
            ch = int(m.group(1))
    return rate, ch


# ------------------------------------------------------------
# 4. 即時 AI 音樂（WebSocket 轉接 Lyria RealTime ＋ 閉環音樂控制）
#
# 瀏覽器 → 後端（JSON）：
#   {"type":"start","client":"experiment","prompt":"基本風格","steer":{...},"config":{"bpm":66,"scale":"C_MAJOR_A_MINOR"},
#    "df":15.5,"record":true}
#   {"type":"loop","df":8.2,"mode":"relax","hr":92,"ramp":10}   閉環指令（每 5 秒）
#   {"type":"arousal","value":0.3,"ramp":4}                     直接指定喚醒度（控制台試玩）
#   {"type":"stop"}
# 後端 → 瀏覽器：
#   JSON {"type":"ready"} / {"type":"format","rate":48000,"channels":2} / {"type":"steer","a":0.16,...}
#        {"type":"saved","file":...} / {"type":"error","code":...,"message":...}
#   二進位：一段一段的 16-bit PCM 音訊
# ------------------------------------------------------------
# music_ws：/ws/music 這條 WebSocket 連線的主程式（每有一個瀏覽器連上來就跑一次）。
#   輸入：ws＝和瀏覽器之間的 WebSocket 連線；沒有回傳值（結果都透過 ws 傳給瀏覽器）
#   流程：
#     1. 安全檢查（來源網站）→ 接受連線 → 檢查有沒有金鑰、是不是已經有人在用
#     2. 拿音樂鎖，等瀏覽器在 10 秒內送來 "start" 訊息
#     3. 雲端模式檢查展示密碼與每日用量
#     4. 讀出起始參數（風格、速度、調性、起始喚醒度），連上 Lyria
#     5. 交給 relay() 一邊轉送音樂、一邊接收閉環指令，直到結束
#     6. 收尾：停止 Lyria、關閉連線、記錄這次串流的總量
@app.websocket("/ws/music")
async def music_ws(ws: WebSocket):
    if not request_ok(ws.headers, require_origin=True):
        monitor.log("error", f"擋下一個不是本機網頁的連線（來源：{ws.headers.get('origin') or '不明'}）")
        # 1008＝WebSocket 的「違反政策」關閉代碼
        await ws.close(code=1008)
        return
    # 先接受連線，才能用 safe_send 把錯誤原因告訴瀏覽器
    await ws.accept()
    if not API_KEY and not FAKE:
        await safe_send(ws, {"type": "error", "code": "no_key",
                             "message": "後端還沒有設定 Gemini API 金鑰，改用備援音樂"})
        await ws.close()
        return
    if music_lock.locked():
        await safe_send(ws, {"type": "error", "code": "busy", "message": "已經有一個 AI 音樂串流或生成工作在進行"})
        await ws.close()
        return

    async with music_lock:
        # 第一則訊息必須是 {"type": "start", ...}，10 秒內沒收到、斷線或不是 JSON 就直接結束
        try:
            start = await asyncio.wait_for(ws.receive_json(), timeout=10)
        except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
            return
        if not isinstance(start, dict) or start.get("type") != "start":
            await ws.close()
            return
        # [AI Coach 複本] AI Coach 網站把展示密碼存在 Cloudflare 的秘密設定（secret）裡，
        # 由它的 Worker 轉送連線時放進 X-Access-Code 標頭，所以瀏覽器本身不需要知道密碼。
        # 這裡先看 start 訊息裡有沒有 code，沒有就改讀標頭。
        code = start.get("code") or ws.headers.get("x-access-code")
        problem = code_problem(code, client_ip(ws.headers, ws.client.host if ws.client else "?"))
        if problem:
            await safe_send(ws, {"type": "error", "code": problem["code"], "message": problem["hint"]})
            await ws.close()
            return
        # 讀出 start 訊息裡的參數：
        #   client＝是誰連來的（實驗流程／控制台／設定頁）、record＝要不要錄音存進音樂庫、
        #   base_prompt＝基本音樂風格（沒給就從 prompts 清單取第一個，再沒有就用預設風格）
        client = str(start.get("client") or "experiment")[:20]
        record = bool(start.get("record", True))
        base_prompt = str(start.get("prompt") or "").strip()[:300] or clean_prompts(start.get("prompts"))[0]["text"]
        # steer＝閉環音樂控制的設定（放鬆／專注的提示詞、Δf 範圍等，見 music_control.py）
        # fixed＝整段音樂都不會變的設定（速度 bpm、調性 scale）
        steer = mc.Steer.from_request(start.get("steer"), start.get("config"))
        fixed = mc.fixed_config(start.get("config"))
        # a0＝起始「喚醒度」（0＝最放鬆、1＝最專注）：
        #   有給 Δf 就由 Δf 換算；否則用直接給的 arousal（夾在 0～1），格式錯誤就用 0.4
        try:
            a0 = mc.arousal_from_df(start["df"], steer) if start.get("df") is not None else mc.clamp(float(start.get("arousal", 0.4)), 0, 1)
        except (TypeError, ValueError):
            a0 = 0.4
        # 依起始喚醒度算出第一組提示詞（含權重）與完整生成設定
        prompts, config = mc.params_for(a0, base_prompt, steer, fixed)

        # 在監控裡登記「開始一個新串流」，並記下速度與調性
        st = monitor.start_stream(client, record, steer.enabled)
        st["bpm"], st["scale"] = fixed["bpm"], fixed.get("scale", "由模型決定")
        monitor.log("connect", f"瀏覽器連線（{CLIENT_NAMES.get(client, client)}）：速度 {fixed['bpm']} BPM、調性 {st['scale']}、"
                               f"閉環音樂{'開啟' if steer.enabled else '關閉'}、起始喚醒度 {a0:.2f}")
        try:
            session, version, close = await open_lyria(prompts, config)
        except Exception as e:  # noqa: BLE001
            r = fail(e)
            await safe_send(ws, {"type": "error", "code": r["code"], "message": r["hint"]})
            await ws.close()
            monitor.end_stream()
            return
        st["api_version"] = version
        st["connected_at"] = time.time()
        monitor.log("connect", f"已連上 Lyria RealTime（{'測試音源，不是真的 AI' if FAKE else 'API ' + version}），開始生成音樂")

        # 載入 Google 套件的型別（relay 送新提示詞／設定給 Lyria 時要用）
        from google.genai import types
        try:
            # 告訴瀏覽器「準備好了」，接著進入 relay() 開始轉送音樂，直到結束才回來
            await ws.send_json({"type": "ready", "model": "fake-test-tone" if FAKE else MODEL, "apiVersion": version,
                                "bpm": fixed["bpm"], "scale": fixed.get("scale")})
            saved = await relay(ws, session, types, steer, base_prompt, fixed, a0, record, client)
            if saved:
                await safe_send(ws, {"type": "saved", "file": saved})
        except WebSocketDisconnect:
            pass
        except Exception as e:  # noqa: BLE001 — 播放途中出錯：告訴瀏覽器，讓它改用備援音樂
            r = fail(e)
            await safe_send(ws, {"type": "error", "code": r["code"], "message": r["hint"]})
        finally:
            # 不論正常結束、瀏覽器斷線或出錯，都一定要停止 Lyria 並關閉連線（避免繼續計費）
            await safe_stop(session)
            await close()
            if monitor.stream:
                # 1048576 = 1024 × 1024，把位元組換算成 MB
                monitor.log("connect", f"串流結束：共 {monitor.stream['audio_sec']:.0f} 秒音樂、"
                                       f"{monitor.stream['bytes'] / 1048576:.1f} MB")
            monitor.end_stream()
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass


# relay：串流期間的核心「轉接」工作。
#   輸入：ws＝瀏覽器連線、session＝Lyria 連線、types＝Google 套件型別、steer／fixed＝閉環與固定設定、
#         base_prompt＝基本風格、a0＝起始喚醒度、record＝是否錄音、client＝用途代號
#   輸出：有錄音而且成功存檔就回傳檔名，否則回傳 None
#   內部同時跑兩個「任務」（task，可以同時進行的工作）：
#     pump()    ：Lyria → 瀏覽器，搬運聲音（順便錄音、計算用量、檢查時間上限）
#     control() ：瀏覽器 → Lyria，接收閉環指令並交給 Steerer 平順地調整音樂
#   任何一個先結束（例如瀏覽器送 stop、斷線、超時），整個 relay 就收尾。
async def relay(ws: WebSocket, session, types, steer, base_prompt, fixed, a0, record, client) -> str | None:
    """同時做兩件事：把 Lyria 的音訊轉給瀏覽器、把瀏覽器的閉環指令換算後送給 Lyria"""
    recorder = None
    t0 = time.monotonic()

    # on_apply：Steerer 每真的送出一步新參數給 Lyria 時會呼叫它，
    #   把目前狀態（snap＝快照）更新到監控，並通知瀏覽器（type＝"steer"）
    async def on_apply(snap):
        if monitor.stream:
            monitor.stream["steer"] = snap
        await safe_send(ws, {"type": "steer", **snap})

    # steerer：閉環音樂的「方向盤」（定義在 music_control.py）。收到新目標喚醒度後，
    #   會分成很多小步慢慢改變 Lyria 的提示詞權重、密度、明亮度，讓音樂不會突然跳變
    steerer = mc.Steerer(session=session, types=types, base_prompt=base_prompt, steer=steer, fixed=fixed,
                         a=a0, log=monitor.log, on_apply=on_apply)
    # 一開始先把起始狀態告訴監控與瀏覽器
    if monitor.stream:
        monitor.stream["steer"] = steerer.snapshot()
    await safe_send(ws, {"type": "steer", **steerer.snapshot()})

    # pump：Lyria → 瀏覽器的聲音搬運工。
    #   每收到一段聲音：第一次先告訴瀏覽器聲音格式（並開始錄音）→ 把聲音原封不動傳給瀏覽器
    #   → 累計秒數與用量 → 寫進錄音檔。
    #   遇到「每日上限用完」或「串流超過 15 分鐘」就自己結束。
    async def pump():
        # nonlocal：要修改的是外層 relay() 的 recorder 變數，而不是新建一個
        nonlocal recorder
        sent_format = False
        rate, ch = 48000, 2
        # 下一次在監控記「已轉送幾秒」的時間點（每 30 秒記一次）
        next_log = 30.0
        async for message in session.receive():
            # Lyria 的安全過濾器認為某個提示詞不適當時，會回報被擋下的內容
            if message.filtered_prompt:
                monitor.log("error", f"Lyria 的安全過濾擋下了提示詞：{str(message.filtered_prompt)[:200]}")
                await safe_send(ws, {"type": "filtered", "text": str(message.filtered_prompt)[:300]})
            content = message.server_content
            if not content or not content.audio_chunks:
                continue
            for chunk in content.audio_chunks:
                if not chunk.data:
                    continue
                if not sent_format:
                    rate, ch = parse_format(getattr(chunk, "mime_type", None))
                    await ws.send_json({"type": "format", "rate": rate, "channels": ch})
                    if record:
                        recorder = WavRecorder(base_prompt, {**fixed, "steer": steer.enabled}, rate, ch, kind=client)
                    sent_format = True
                    monitor.log("audio", f"收到第一段音樂：從瀏覽器連線算起 {round((time.time() - monitor.stream['t0']) * 1000) if monitor.stream else '?'} 毫秒")
                # 以二進位方式把這段 PCM 聲音傳給瀏覽器播放
                await ws.send_bytes(chunk.data)
                # 這段聲音有幾秒＝位元組數 ÷（每取樣 2 位元組 × 聲道數 × 每秒取樣數）
                sec = len(chunk.data) / (2 * ch * rate)
                monitor.on_audio(len(chunk.data), sec)
                add_usage(sec)
                if recorder:
                    recorder.write(chunk.data)
            if CLOUD and usage_today() >= DAILY_LIMIT_SEC:
                monitor.log("system", f"今天的 AI 音樂已達上限 {DAILY_LIMIT_SEC / 60:.0f} 分鐘，自動停止")
                return
            if monitor.stream and monitor.stream["audio_sec"] >= next_log:
                monitor.log("audio", f"已轉送 {monitor.stream['audio_sec']:.0f} 秒音樂（{monitor.stream['bytes'] / 1048576:.1f} MB）")
                next_log += 30
            if time.monotonic() - t0 > MAX_SESSION_SEC:
                monitor.log("system", "串流超過 15 分鐘，自動停止（避免忘記關掉一直計費）")
                return

    # control：瀏覽器 → Lyria 的指令處理員。一直等瀏覽器送來 JSON 指令，依 type 分別處理：
    #   "loop"    ：閉環指令（每 5 秒一次，含 Δf、心率、模式），交給 steerer 在 ramp 秒內平順過渡（預設 10 秒）
    #   "arousal" ：控制台直接指定喚醒度，在 ramp 秒內過渡（預設 4 秒）
    #   "prompts" ：直接換一組提示詞（先消毒）
    #   "config"  ：直接改部分設定（和目前設定合併成完整設定再送出）
    #   "stop"    ：結束串流
    async def control():
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            kind = msg.get("type")
            if kind == "loop":
                steerer.command(df=msg.get("df"), ramp=msg.get("ramp", 10), hr=msg.get("hr"), mode=msg.get("mode"))
            elif kind == "arousal":
                steerer.command(arousal=msg.get("value"), ramp=msg.get("ramp", 4), mode="manual")
            elif kind == "prompts":
                await session.set_weighted_prompts(prompts=[types.WeightedPrompt(**p) for p in clean_prompts(msg.get("prompts"))])
            elif kind == "config":
                cfg = {**steerer.config, **clean_config(msg.get("config"))}   # 一定要送完整設定
                await session.set_music_generation_config(config=types.LiveMusicGenerationConfig(**cfg))
            elif kind == "stop":
                return

    # 把 pump 與 control 變成兩個同時進行的任務，等「其中任何一個」結束（FIRST_COMPLETED）
    tasks = [asyncio.create_task(pump()), asyncio.create_task(control())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        # 先結束的任務如果是因為錯誤而結束，就把錯誤往外丟（瀏覽器斷線不算錯誤）
        for t in done:
            exc = t.exception()
            if exc and not isinstance(exc, WebSocketDisconnect):
                raise exc
    finally:
        # 收尾：停止 steerer 的漸變、取消還在跑的任務、結束錄音並存檔
        steerer.close()
        for t in tasks:
            t.cancel()
        if recorder:
            saved = recorder.close()
            recorder = None
        else:
            saved = None
    return saved


# ------------------------------------------------------------
# 5. 預先生成 AI 音樂素材（放鬆版＋專注版）
#    - 用同一個基本風格、同一個速度與調性，各錄一段（喚醒度 0 與 1）
#    - 頭尾交叉淡化，做成可以無縫循環
#    - 實驗時瀏覽器依閉環的喚醒度把兩段交叉淡化 → 不需要網路也有「閉環音樂」
# ------------------------------------------------------------
# JobCancelled：自訂的錯誤類型。使用者按「取消」時，生成迴圈丟出它，就能一路跳到取消的處理程式
class JobCancelled(Exception):
    pass


# POST /api/music/stems：開始在背景預先生成一組 AI 音樂素材（放鬆版＋專注版）。
#   輸入（JSON）：seconds＝每段長度（限制 30～240 秒，預設 120）、prompt＝基本風格、
#                 steer＝放鬆／專注提示詞設定、config＝速度與調性、code＝展示密碼（雲端才需要）
#   輸出：馬上回傳 {"ok": True, "seconds": 秒數}；真正的生成在背景進行，進度從 /api/monitor 查看
@app.post("/api/music/stems")
async def start_stems(request: Request):
    guard(request)
    if not API_KEY and not FAKE:
        return {"ok": False, "code": "no_key", "hint": "還沒有設定金鑰：請先完成第 2 步。"}
    try:
        body = await request.json()
    except ValueError:
        body = {}
    problem = code_problem(body.get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    if problem:
        return {"ok": False, **problem}
    if music_lock.locked():
        return {"ok": False, "code": "busy", "hint": "後端正在播放或生成 AI 音樂，請先停止。"}
    seconds = int(mc.clamp(float(body.get("seconds") or 120), 30, 240))
    base_prompt = str(body.get("prompt") or "").strip()[:300] or mc.DEFAULT_PROMPT
    steer = mc.Steer.from_request(body.get("steer"))
    # 素材一定要用放鬆／專注兩種提示詞來做，所以強制開啟
    steer.enabled = True
    fixed = mc.fixed_config(body.get("config"))
    await music_lock.acquire()           # 先拿鎖再開始背景工作，避免同時有人開串流
    # create_task：把 stems_job 丟到背景執行，這個 API 不用等它做完就能先回應瀏覽器
    # （鎖會在 stems_job 結束時的 finally 裡釋放）
    asyncio.create_task(stems_job(seconds, base_prompt, steer, fixed))
    return {"ok": True, "seconds": seconds}


# POST /api/music/stems/cancel：取消正在進行的素材生成。
#   做法只是在工作狀態上舉一個「cancel」旗子，生成迴圈收到下一則訊息時看到旗子就會停下。
#   輸出：有正在進行的工作就 {"ok": True}，否則 {"ok": False}
@app.post("/api/music/stems/cancel")
async def cancel_stems(request: Request):
    guard(request)
    if monitor.job and monitor.job.get("state") == "running":
        monitor.job["cancel"] = True
        return {"ok": True}
    return {"ok": False}


# stems_job：在背景實際生成一組素材的工作。
#   輸入：seconds＝每段長度、base_prompt＝基本風格、steer＝閉環提示詞設定、fixed＝速度與調性
#   流程：對「放鬆版（喚醒度 0）」和「專注版（喚醒度 1）」各做一次：
#         連 Lyria → 收集 (seconds + 4) 秒的聲音 → 關閉連線 → 做成可無縫循環的 WAV 存檔
#         兩段都完成後寫一個 stems-編號.json 說明檔，並清掉太舊的素材組。
#   工作狀態（進度 0～1、目前步驟、錯誤訊息）放在 monitor.job，讓控制台顯示。
async def stems_job(seconds: int, base_prompt: str, steer, fixed: dict):
    # 用目前時間當作這組素材的編號
    set_id = time.strftime("%Y%m%d-%H%M%S")
    job = monitor.job = {"kind": "stems", "id": set_id, "state": "running", "step": None, "progress": 0.0,
                         "seconds": seconds, "error": None, "started": time.time()}
    monitor.log("job", f"開始預先生成 AI 音樂素材：放鬆版與專注版各 {seconds} 秒（速度 {fixed['bpm']} BPM、調性 {fixed.get('scale', '由模型決定')}）")
    # 已經存好的檔案：{"calm": 檔名, "focus": 檔名}
    files = {}
    try:
        # idx＝第幾段（0 或 1，算整體進度用）；state＝放鬆 calm／專注 focus；a＝喚醒度
        for idx, (state, a) in enumerate((("calm", 0.0), ("focus", 1.0))):
            job["step"] = state
            job["next_log"] = 30
            name_zh ="放鬆版" if state == "calm" else "專注版"
            prompts, config = mc.params_for(a, base_prompt, steer, fixed)
            # 把提示詞整理成一行簡短文字記到監控，例如「Calm ambient mus… ×1.0、…」
            weights = "、".join(f"{p['text'][:16]}… ×{p['weight']}" for p in prompts)
            monitor.log("job", f"生成{name_zh}：喚醒度 {a:.0f}，提示詞 {weights}；密度 {config['density']}、明亮度 {config['brightness']}")
            session, version, close = await open_lyria(prompts, config, fast_fake=True)
            # 收集到的聲音資料（會一直往後接）
            pcm = bytearray()
            # need＝總共需要幾個位元組（等收到第一段聲音、知道格式後才算得出來）
            rate, ch, need = 48000, 2, None
            try:
                async for message in session.receive():
                    # 使用者按了取消 → 丟出 JobCancelled，跳到下面的 except JobCancelled
                    if job.get("cancel"):
                        raise JobCancelled()
                    content = message.server_content
                    if not content or not content.audio_chunks:
                        continue
                    for chunk in content.audio_chunks:
                        if not chunk.data:
                            continue
                        if need is None:
                            rate, ch = parse_format(getattr(chunk, "mime_type", None))
                            # 多錄 STEM_FADE_SEC（4）秒，給頭尾交叉淡化用；×2 是因為每個取樣 2 位元組
                            need = (seconds + STEM_FADE_SEC) * rate * ch * 2
                        pcm.extend(chunk.data)
                        add_usage(len(chunk.data) / (rate * ch * 2))
                    if need:
                        # 整體進度：兩段各佔一半。例如放鬆版收一半＝(0 + 0.5) / 2 = 0.25
                        job["progress"] = round((idx + min(1.0, len(pcm) / need)) / 2, 3)
                        got_sec = len(pcm) / (rate * ch * 2)
                        if got_sec >= job.get("next_log", 30):
                            job["next_log"] = got_sec + 30
                            monitor.log("job", f"{name_zh}：已收到 {got_sec:.0f} / {seconds + STEM_FADE_SEC} 秒")
                        if len(pcm) >= need:
                            break
            finally:
                # 收夠了（或取消、出錯）都要關掉這段的 Lyria 連線
                await safe_stop(session)
                await close()
            name = f"stem-{set_id}-{state}.wav"
            # asyncio.to_thread：把「做交叉淡化＋寫檔」這種花時間的計算丟到另一條執行緒，
            # 避免卡住整個伺服器（其他請求還能照常回應）
            got = await asyncio.to_thread(write_loop_wav, CACHE / name, bytes(pcm), rate, ch, seconds)
            files[state] = name
            monitor.log("save", f"已存檔 {name}（{got:.0f} 秒，頭尾交叉淡化 {STEM_FADE_SEC} 秒，可無縫循環）")
        # 兩段都完成：寫這組素材的說明檔（兩個檔名、長度、速度、調性、用的提示詞、建立時間、模型）
        meta = {"id": set_id, "calm": files["calm"], "focus": files["focus"], "seconds": seconds,
                "bpm": fixed["bpm"], "scale": fixed.get("scale"), "prompt": base_prompt,
                "calm_prompt": steer.calm, "focus_prompt": steer.focus,
                "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": "fake-test-tone" if FAKE else MODEL}
        (CACHE / f"stems-{set_id}.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
        prune_stems()
        job["state"], job["progress"] = "done", 1.0
        monitor.log("job", "AI 音樂素材完成！實驗時會用它做閉環交叉淡化（不需要網路）")
    except JobCancelled:
        job["state"] = "cancelled"
        monitor.log("job", "已取消生成 AI 音樂素材")
    except Exception as e:  # noqa: BLE001
        job["state"] = "error"
        code, hint, detail = explain_error(e)
        job["error"] = hint
        monitor.log("error", f"生成 AI 音樂素材失敗：{hint}", code=code, detail=detail)
    finally:
        # 沒有完整做完（取消或出錯）：把已存好的半套檔案刪掉，避免留下只有一半的素材組
        if job["state"] != "done":
            for f in files.values():
                (CACHE / f).unlink(missing_ok=True)
        # 清掉內部用的暫時欄位、記錄結束時間，最後一定要釋放音樂鎖（在 start_stems 拿的）
        job.pop("cancel", None)
        job.pop("next_log", None)
        job["finished"] = time.time()
        music_lock.release()


# write_loop_wav：把收集到的聲音做成可無縫循環的 WAV 檔。
#   輸入：path＝存檔位置、pcm＝聲音資料（16-bit）、rate＝取樣率、ch＝聲道數、seconds＝想要的循環長度
#   輸出：實際的循環長度（秒）；錄得比預期短時會變短
#   「等功率交叉淡化」：一邊用 sin 曲線慢慢調大、一邊用 cos 曲線慢慢調小，
#   因為 sin² + cos² = 1，兩段疊在一起時總音量（能量）大致維持不變，不會在交接處忽大忽小。
def write_loop_wav(path: Path, pcm: bytes, rate: int, ch: int, seconds: int) -> float:
    """
    把錄到的音樂做成「可以無縫循環」的 WAV：
    錄的時候多錄 4 秒，把多出來的尾巴（＝音樂接下去的樣子）用等功率交叉淡化疊回開頭，
    循環播放時，從最後一秒跳回第一秒就像音樂自然繼續一樣。
    """
    # "h"＝有正負號的 16-bit 整數；先把位元組數截成偶數，才能完整轉成一個個取樣
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    # frames＝影格數（每個影格含各聲道一個取樣）；fade＝交叉淡化長度（影格數）；loop＝循環長度（影格數）
    frames = len(samples) // ch
    fade = int(STEM_FADE_SEC * rate)
    loop = int(seconds * rate)
    if frames < loop + fade:                 # 錄得比預期短：縮短循環長度
        fade = min(fade, frames // 4)
        loop = frames - fade
    # head＝要留下來循環播放的主體；tail＝多錄的尾巴＝主體結尾之後音樂「接下去」的樣子
    head = samples[: loop * ch]
    tail = samples[loop * ch: (loop + fade) * ch]
    # 把尾巴疊到主體的開頭：開頭一開始幾乎全是尾巴（cos≈1），慢慢變成原本的開頭（sin→1）。
    # 這樣循環時從結尾跳回開頭，聽起來就像音樂自然往下接。
    for i in range(fade * ch):
        # w＝0→1 的淡化進度（同一影格的各聲道用同一個值）
        w = (i // ch) / fade
        v = head[i] * math.sin(w * math.pi / 2) + tail[i] * math.cos(w * math.pi / 2)
        # 限制在 16-bit 能表示的範圍內，避免溢位造成爆音
        head[i] = int(max(-32768, min(32767, v)))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(ch)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(head.tobytes())
    return loop / rate


# ------------------------------------------------------------
# 6. 測試用的假 Lyria（LYRIA_FAKE=1）
# ------------------------------------------------------------
# _get：從 obj 取出 key 欄位，不管 obj 是 dict（用 obj[key]）還是一般物件（用 obj.key）都能用；
#   沒有這個欄位就回傳 None
def _get(obj, key):
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


# FakeMusicSession：模仿 Lyria 連線物件的「假貨」，提供和真的 session 一樣的方法名稱
#   （set_weighted_prompts、set_music_generation_config、play、pause、stop、receive…），
#   所以其他程式完全不用改就能在測試模式下運作。
class FakeMusicSession:
    """
    測試用的假 Lyria：不連 Google、不需要金鑰、不計費。
    它會「聽指令」：明亮度越高，和弦上方的泛音越大聲 —— 用來驗證閉環控制真的有改變音樂。
    左右耳頻率相同，不會產生拍頻。
    """

    # 建立假連線。fast＝True 時產生聲音幾乎不等待（生成素材用），否則大約照真實時間的速度
    def __init__(self, fast: bool = False):
        self.playing = False
        self.fast = fast          # 生成素材時不用等真實時間
        self.brightness = 0.4

    # 收到提示詞：只記下來，假音樂不會因此改變
    async def set_weighted_prompts(self, prompts):
        self.prompts = prompts

    # 收到生成設定：只看「明亮度」，用來決定泛音大小
    async def set_music_generation_config(self, config):
        b = _get(config, "brightness")
        if b is not None:
            self.brightness = float(b)

    # play／pause／stop：開始或停止產生聲音（只是切換 playing 旗子）
    async def play(self):
        self.playing = True

    async def pause(self):
        self.playing = False

    # reset_context：真的 Lyria 用來「重新開始作曲」；假的不需要做任何事
    async def reset_context(self):
        pass

    async def stop(self):
        self.playing = False

    # receive：非同步產生器（async generator），每次 yield 一則「和 Lyria 格式一樣」的訊息，
    #   裡面放 0.5 秒的立體聲 16-bit 聲音，直到 playing 變成 False 為止。
    async def receive(self):
        # SimpleNamespace：可以隨手加欄位的簡單物件，用來假裝成 Lyria 回傳的訊息物件
        from types import SimpleNamespace

        # n＝每段的取樣數：24000 ÷ 48000 = 0.5 秒
        rate, n = 48000, 24000
        # 四個和弦（每個和弦三個音的頻率，單位 Hz），輪流播放
        chords = [(220.0, 261.63, 329.63), (174.61, 220.0, 261.63), (196.0, 246.94, 293.66), (164.81, 207.65, 246.94)]
        # k＝已經產生到第幾段
        k = 0
        two_pi = 2 * math.pi
        while self.playing:
            freqs = chords[(k // 8) % len(chords)]          # 每 4 秒換一個和弦
            hb = self.brightness                            # 泛音（高八度）的大小 = 明亮度
            # norm：音量縮放係數，讓三個音加上泛音後的總和不會超出 16-bit 的範圍
            norm = 6000 / (len(freqs) * (1 + hb))
            buf = array.array("h")
            for i in range(n):
                # t＝這個取樣的時間點（秒）
                t = (k * n + i) / rate
                v = 0.0
                # 每個音＝基本頻率的正弦波 ＋ 兩倍頻率（高八度）的正弦波 × 明亮度
                for f in freqs:
                    v += math.sin(two_pi * f * t) + hb * math.sin(two_pi * 2 * f * t)
                s = int(v * norm)
                buf.append(s)   # 左
                buf.append(s)   # 右（同頻）
            chunk = SimpleNamespace(data=buf.tobytes(), mime_type=f"audio/l16;rate={rate};channels=2")
            yield SimpleNamespace(filtered_prompt=None, server_content=SimpleNamespace(audio_chunks=[chunk]))
            k += 1
            # 每段 0.5 秒的聲音大約等 0.45 秒再產生下一段，接近即時播放的速度（fast 模式只等 0.01 秒）
            await asyncio.sleep(0.01 if self.fast else 0.45)


# ------------------------------------------------------------
# 7. 網站本體（放在最後：上面的 /api 與 /ws 優先）
# ------------------------------------------------------------
# SafeStatic：在 FastAPI 內建的 StaticFiles（提供靜態檔案）上多加一道安全檢查。
class SafeStatic(StaticFiles):
    """提供網站檔案，但不讓瀏覽器讀到後端資料夾（裡面有 API 金鑰）與隱藏檔"""

    # 不准瀏覽器讀取的最上層資料夾名稱
    BLOCKED = ("server", "backend")

    # get_response：每次瀏覽器要一個檔案時呼叫。
    #   輸入：path＝要求的檔案路徑、scope＝請求資訊；輸出：檔案的回應
    #   路徑第一層是 server／backend，或任何一層以「.」開頭（例如 .env、.git）→ 一律回 404 假裝不存在
    async def get_response(self, path, scope):
        parts = [p for p in Path(path).parts if p not in ("", ".")]
        if parts and (parts[0] in self.BLOCKED or any(p.startswith(".") for p in parts)):
            raise HTTPException(status_code=404)
        response = await super().get_response(path, scope)
        # no-cache：要瀏覽器每次都向伺服器確認有沒有新版，改了網站不會卡在舊檔案
        response.headers["Cache-Control"] = "no-cache"
        return response


# 把整個網站資料夾掛在網址「/」底下；html=True 代表打開資料夾網址時自動回傳 index.html。
# 一定要放在檔案最後，前面定義的 /api 與 /ws 網址才會優先比對到。
app.mount("/", SafeStatic(directory=str(ROOT), html=True), name="site")
