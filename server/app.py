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
#   原理：加了這行後，型別標註只會被當成文字保存、不在執行時計算，所以舊版看不懂的寫法也不會出錯。
#   規定：這行一定要放在所有 import 的最前面（註解和 docstring 除外）。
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
# import 的意思是「把別人寫好的工具箱拿進來用」；這些都是 Python 安裝時就附帶的，不用另外安裝。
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
# 「第三方套件」是別人寫好、要另外用 pip 安裝的工具（列在 requirements.txt 裡，Render 部署時會自動安裝）。
# 「from A import B」：只從工具箱 A 拿出 B 這一樣工具，之後直接寫 B 就能用，不用寫 A.B。
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# ---- 同一個資料夾裡的自家模組 ----
#   music_control（簡稱 mc）：閉環音樂控制，把 Δf／心率換算成 Lyria 的參數
#   Monitor：即時監控，記錄後端每一步在做什麼
# 「import A as B」：匯入 A 但取一個短的別名 B，之後寫 mc.Steerer 就等於 music_control.Steerer
import music_control as mc
from monitor import Monitor

# Google 套件每次連線都會印「實驗性功能」的提醒，我們已經知道了，不要洗版
#   filterwarnings("ignore", message=...)：只忽略「訊息開頭符合這段文字」的警告，其他警告照常顯示
warnings.filterwarnings("ignore", message="Realtime music generation is experimental")

# ---------- 基本設定與常數 ----------
# VERSION：後端版本（用日期表示），會顯示在健康檢查與控制台上
#   每次修改後端後更新這個日期，前端和控制台就能確認 Render 上跑的是不是最新版
VERSION = "2026-11-12"
# HERE／ROOT／CACHE／ENV_FILE：後端資料夾、網站根目錄、音樂快取資料夾、金鑰設定檔的位置
# __file__ 是「這個 app.py 檔案自己的路徑」；resolve() 轉成完整的絕對路徑；.parent 取它所在的資料夾。
# 這樣不管從哪個資料夾啟動後端，都能正確找到旁邊的檔案。
# Path 物件可以用「/」接路徑，例如 HERE / "music_cache"，會自動處理 Windows 的 \ 和 Linux 的 /。
HERE = Path(__file__).resolve().parent          # rPPG-Binaural/server
# ROOT：server 資料夾的上一層，也就是整個網站的檔案（檔案最後的 app.mount 會把它提供給瀏覽器）
ROOT = HERE.parent                              # rPPG-Binaural（網站本體）
# CACHE：錄音檔、AI 素材、說明檔（.json）都放這裡
CACHE = HERE / "music_cache"                    # 音樂庫與 AI 音樂素材
# 音樂快取資料夾不存在就自動建立
#   exist_ok=True：資料夾已經存在也不要報錯（沒有這個參數的話，第二次啟動就會出錯）
#   注意：Render 免費主機重新部署後，這個資料夾裡的檔案會消失（雲端硬碟不是永久的）
CACHE.mkdir(exist_ok=True)
# ENV_FILE：本機開發時存放金鑰的設定檔（這個檔案不會上傳到 GitHub；Render 上通常不存在）
ENV_FILE = HERE / ".env"

# 把 server/.env 裡的設定載入成環境變數（在 Render 上則是直接用 Render 設定的環境變數）
# 「環境變數」：作業系統（或 Render 主機）提供給程式的一組「名稱=值」設定。
#   好處：金鑰這種秘密不用寫死在程式碼裡，程式碼上傳到 GitHub 也不會洩漏金鑰。
#   .env 檔案不存在時（例如在 Render 上），load_dotenv 什麼都不做，也不會報錯。
load_dotenv(ENV_FILE)
# API_KEY：Google Gemini API 金鑰（只存在後端，絕不傳給瀏覽器）
#   os.getenv("名稱", "預設值")：讀環境變數，沒設定就用預設值（這裡是空字串）
#   .strip()：去掉前後空白和換行（從網頁貼上金鑰時常會多帶一個空白）
API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
# MODEL：要使用的 Lyria 模型名稱（預設是實驗版的即時音樂模型）
#   做成環境變數的好處：Google 改模型名稱時，只要在 Render 改設定，不用改程式碼重新部署
MODEL = os.getenv("LYRIA_MODEL", "models/lyria-realtime-exp").strip()
# 官方範例用 v1beta；舊範例出現過 v1alpha。先試 v1beta，連不上再試 v1alpha
# 下面這行是「串列推導式」：
#   1. 讀環境變數（預設 "v1beta,v1alpha"）  2. .split(",") 用逗號切開成 list
#   3. 每個 v 用 .strip() 去空白          4. 最後的 if v.strip() 把空字串（例如多打一個逗號）過濾掉
#   結果例如 ["v1beta", "v1alpha"]
API_VERSIONS = [v.strip() for v in os.getenv("LYRIA_API_VERSION", "v1beta,v1alpha").split(",") if v.strip()]
# 「== "1"」會得到 True 或 False：只有環境變數剛好設成 "1" 才開啟測試模式
FAKE = os.getenv("LYRIA_FAKE", "") == "1"   # 測試用：不連 Google，由後端產生測試和弦（不需要金鑰、不計費）
# 下面這幾個全大寫的名字是「常數」：把重要的數字集中在這裡取名字，要調整時只改這裡就好。
MAX_LIBRARY = 30          # 音樂庫最多保留幾首（超過就刪最舊的）
MIN_SAVE_SEC = 20         # 少於 20 秒的錄音不存
# 寫成 15 * 60 而不是 900：讓人一眼看出是「15 分鐘」，Python 會自己算成 900 秒
MAX_SESSION_SEC = 15 * 60 # 單次串流最長 15 分鐘（避免忘記關掉一直計費）
STEM_SETS_KEEP = 3        # AI 音樂素材最多保留 3 組
STEM_FADE_SEC = 4         # 素材頭尾交叉淡化 4 秒，做成可以無縫循環
# EXTRA_ORIGINS：除了本機之外，允許呼叫這個後端的網站網址清單（從環境變數 ALLOWED_ORIGINS 讀，用逗號分隔）
# Origin（來源）＝瀏覽器自動附上的「這個請求是從哪個網站發出來的」
# .rstrip("/")：去掉網址最後的斜線，例如 "https://abc.vercel.app/" → "https://abc.vercel.app"，
#   因為瀏覽器送來的 Origin 不會有結尾斜線，不去掉的話比對會失敗。
EXTRA_ORIGINS = [o.strip().rstrip("/") for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()]
# LOCAL_HOSTS：代表「這台電腦自己」的主機名稱（[::1] 是 IPv6 版本的 127.0.0.1）
#   用 set（大括號、沒有冒號）：只需要檢查「在不在裡面」，set 查詢最快
LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}

# ---------- 雲端模式（部署到 Render 時開啟）----------
# 在自己電腦上：只有本機網頁能用，金鑰可以在控制台貼上。
# 在雲端：任何人都連得到這台主機，所以要多三道鎖：
#   1. 只接受 ALLOWED_ORIGINS 列出的網站（你的 Vercel 網址）
#   2. 要開 AI 串流、連線測試、生成素材，必須附上「展示密碼」ACCESS_CODE（沒設定就一律拒絕）
#   3. 每天最多生成 DAILY_LIMIT_MIN 分鐘的 AI 音樂（避免被濫用、控制費用）
#   金鑰只能在 Render 的 Environment 設定，網頁不能改。
# bool(os.getenv("RENDER"))：環境變數有值（非空字串）就是 True，沒設定（None）就是 False。
# 用 or 連接：「手動設定 CLOUD_MODE=1」或「在 Render 上」任何一個成立，就算雲端模式。
CLOUD = os.getenv("CLOUD_MODE", "") == "1" or bool(os.getenv("RENDER"))   # Render 會自動設定 RENDER=true
# norm_code：把展示密碼整理成統一格式。
#   輸入：任何值（字串、None…）；輸出：整理後的 UTF-8 位元組（bytes）
#   NFKC 正規化會把全形英數（例如「ＡＢＣ１」）轉成半形（ABC1），再去掉前後的空白與引號。
#   誰呼叫：啟動時整理 ACCESS_CODE 一次；之後每次使用者送來密碼時（code_ok）也整理一次，兩邊格式一致才比對。
def norm_code(s) -> bytes:
    """展示密碼統一格式再比對：全形字→半形（中文輸入法常打出全形英數）、去掉前後空白與引號"""
    # 一步一步：str(s or "") 確保是字串（None 變成 ""）→ normalize 全形轉半形 → strip() 去空白
    #   → strip('"\'') 去掉前後的雙引號或單引號（有人在 Render 設定時會多打引號）→ 再 strip() 一次
    s = unicodedata.normalize("NFKC", str(s or "")).strip().strip('"\'').strip()
    # .encode("utf-8")：把文字轉成 UTF-8 編碼的位元組（一個中文字通常變成 3 個位元組）
    return s.encode("utf-8")   # 轉成位元組：中文密碼也能用 compare_digest 比對


# ACCESS_CODE：雲端模式的「展示密碼」（已整理成統一格式；沒設定就是空的，雲端會一律拒絕 AI 功能）
#   密碼的值只存在 Render 的環境變數裡，這份程式碼裡沒有密碼本身，上傳到 GitHub 也安全
ACCESS_CODE = norm_code(os.getenv("ACCESS_CODE", ""))
# DAILY_LIMIT_SEC：每天最多生成多少秒 AI 音樂（環境變數用「分鐘」設定，預設 60 分鐘，這裡換算成秒）
# 環境變數讀出來一定是「文字」，所以要先用 float() 轉成數字，才能乘以 60
DAILY_LIMIT_SEC = float(os.getenv("DAILY_LIMIT_MIN", "60")) * 60
# usage：全域變數（整個檔案都能讀寫）。day 記錄是哪一天，換日時 sec 會被歸零重新計算
usage = {"day": "", "sec": 0.0}           # 今天已經生成幾秒 AI 音樂（主機重開會歸零）
# failed_codes 的格式：{ "IP 位址": [打錯的時間戳記, 打錯的時間戳記, ...] }
#   dict[str, list[float]] 是型別標註：鍵是文字（IP），值是「小數組成的 list」（時間）
failed_codes: dict[str, list[float]] = {}   # 密碼打錯的紀錄（每個 IP），擋暴力猜密碼
# CLIENT_NAMES：瀏覽器端用來表明自己是誰的代號 → 顯示在監控紀錄上的中文名稱
#   AI 臨場教練的面試頁沒有特別指定時，會被當成 "experiment"（見 music_ws 讀 client 的地方）
CLIENT_NAMES = {"experiment": "實驗流程", "console": "控制台試玩", "preview": "設定頁試聽"}

# Windows 有時把 .js 登錄成 text/plain，瀏覽器就不肯當成模組執行，這裡統一指定
# （MIME 類型＝告訴瀏覽器「這個檔案是什麼種類」的標籤，例如 text/javascript）
# 寫法說明：先建立一個 {副檔名: MIME 類型} 的 dict，.items() 會一組一組拿出 (鍵, 值)，
#   for ext, mime in ...：每一圈把鍵放進 ext、值放進 mime，然後登記到 mimetypes 裡。
#   .wasm / .task / .onnx 是網站用到的 AI 模型檔（例如臉部偵測、語音模型），要當成二進位檔下載。
for ext, mime in {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
                  ".task": "application/octet-stream", ".onnx": "application/octet-stream", ".json": "application/json", ".css": "text/css",
                  ".md": "text/plain"}.items():
    # add_type(類型, 副檔名)：登記「這種副檔名的檔案要用這種類型送給瀏覽器」，之後 StaticFiles 會照這個表設定
    mimetypes.add_type(mime, ext)

# 建立 FastAPI 應用程式本體：下面所有 @app.get／@app.post／@app.websocket 都是掛在它上面的網址
# 變數名稱一定要叫 app：啟動指令「uvicorn app:app」的意思就是「從 app.py 檔案裡找到叫 app 的物件來執行」。
# title、version 會顯示在 FastAPI 自動產生的 API 說明頁上。
app = FastAPI(title="rPPG Binaural Backend", version=VERSION)
# 加上 CORS 中介層（middleware＝每個請求進來前都會先經過的一道關卡）：
# 瀏覽器在別的網站呼叫這個後端時，會依這裡的設定決定是否放行
# 注意：CORS 是「瀏覽器」在遵守的規則，只能擋別的網頁偷用；所以下面 request_ok 還要自己再檢查一次
app.add_middleware(
    # 第一個參數是要加入的中介層類別，後面是它的設定
    CORSMiddleware,
    # 只允許本機的網頁呼叫（之後若部署到雲端，在 .env 的 ALLOWED_ORIGINS 加上網站網址）
    # 兩個 list 用 + 相加會接成一個更長的 list：本機網址 + 環境變數設定的雲端網址
    allow_origins=["http://localhost:8765", "http://127.0.0.1:8765"] + EXTRA_ORIGINS,
    # 只允許 GET（讀資料）和 POST（送資料），這個後端用不到其他方法（例如 DELETE）
    allow_methods=["GET", "POST"],
    # "*" 表示允許任何標頭（例如前端送來的 X-Access-Code 展示密碼標頭）
    allow_headers=["*"],
)

# monitor：全域的監控物件，負責記錄事件與目前串流／工作的狀態（給控制台網頁看）
monitor = Monitor()
# asyncio.Lock（鎖）：像一間只有一把鑰匙的廁所。誰拿到鑰匙（acquire）誰才能進去，
#   用完要還鑰匙（release），下一個人才能進。這裡用來確保「同一時間只有一個人在用 Lyria」。
#   為什麼要限制：Lyria 依使用時間計費，而且同時開很多條串流容易超過 Google 的用量上限。
#   這是 asyncio 版本的鎖，只適用於 async 程式裡（同一個執行緒內的多個非同步工作）。
music_lock = asyncio.Lock()   # 同時只允許一個 AI 音樂串流或生成工作（控制費用）
# 後端一啟動就記一筆紀錄：版本、有沒有金鑰、是不是測試音源、雲端模式的各項設定
# 注意：這裡只記錄「金鑰有沒有設定」，絕對不會把金鑰內容寫進紀錄。
# 下面是三段 f-string 自動接在一起；{... if 條件 else ...} 讓文字依設定顯示不同內容。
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
#   誰呼叫：request_ok()（檢查 Host 與 Origin 時）。
def _host_name(host: str) -> str:
    # 沒有 Host 時用空字串，並轉成小寫（網址主機名稱不分大小寫，統一後才好比對）
    host = (host or "").lower()
    if host.startswith("["):
        # 切片 host[:位置]：取到 "]" 為止（+1 是為了把 "]" 本身也包含進去）
        return host[: host.find("]") + 1]
    # 一般情況：用冒號切開，[0] 取第一段，例如 "localhost:8765" → ["localhost", "8765"] → "localhost"
    return host.split(":")[0]


# request_ok：判斷這個請求「可不可以放行」。
#   輸入：headers＝請求的標頭；require_origin＝是否一定要附 Origin（花錢／改設定的請求要）
#   輸出：True＝放行，False＝拒絕
#   判斷順序：
#     1. Origin 在 ALLOWED_ORIGINS 白名單裡 → 放行
#     2. 雲端模式：沒有 Origin（例如直接在網址列打開、或伺服器對伺服器）而且這個 API 不要求 Origin → 放行；其餘拒絕
#     3. 本機模式：Host 必須是 localhost 類；沒有 Origin 時看是否要求 Origin；
#        有 Origin 時必須和自己同一個網址（也就是本機網頁發出的）
#   誰呼叫：guard()（一般 HTTP API）和 /ws/music（WebSocket 連線一開始）。
#   「標頭 header」：每個網路請求附帶的一些「名稱: 值」資訊，例如 Host（要連哪台主機）、Origin（從哪個網站來）。
def request_ok(headers, require_origin: bool) -> bool:
    # headers.get("名稱", 預設)：拿標頭的值，沒有就用預設值；FastAPI 的標頭名稱不分大小寫
    host = headers.get("host", "")
    # 沒有 Origin 時會得到 None（瀏覽器直接打開網址、或伺服器對伺服器的請求通常不帶 Origin）
    origin = headers.get("origin")
    # 規則 1：在白名單裡的網站（例如 Vercel 上的 AI 臨場教練）一律放行
    if origin and origin.rstrip("/") in EXTRA_ORIGINS:
        return True
    if CLOUD:                                  # 雲端：只認 ALLOWED_ORIGINS
        # 規則 2：雲端上只有「沒有 Origin、而且這個 API 不要求 Origin」才放行（例如健康檢查類的讀取）
        return origin is None and not require_origin
    # 規則 3（本機模式）：Host 不是本機名稱就拒絕。
    #   這是在防「DNS rebinding 攻擊」：壞網站讓自己的網域指向 127.0.0.1，想偷偷呼叫你電腦上的後端。
    if _host_name(host) not in LOCAL_HOSTS:
        return False
    if origin is None:
        # 沒有 Origin：只有「不要求 Origin」的 API 才放行
        return not require_origin
    # 有 Origin：必須和 Host 一樣，代表請求是從本機這個網站自己的網頁發出的
    return origin == f"http://{host}"


# guard：給一般 HTTP API 用的守門員。request_ok 不通過就直接回 403（禁止存取）錯誤，
#   後面的程式就不會執行。輸入：request＝這次的請求；require_origin 同上。沒有回傳值。
#   誰呼叫：幾乎每個 /api/... 路由函式的第一行。
#   raise：「丟出」一個錯誤，函式會立刻中止；FastAPI 接到 HTTPException 會自動回給瀏覽器對應的狀態碼。
#   HTTP 狀態碼 403 = Forbidden（禁止存取）；常見的還有 200 成功、404 找不到、500 伺服器錯誤。
def guard(request: Request, require_origin: bool = True):
    # request.headers：這次請求的所有標頭，交給 request_ok 判斷
    if not request_ok(request.headers, require_origin):
        # detail 是錯誤說明文字，會出現在回給瀏覽器的 JSON 裡
        raise HTTPException(status_code=403, detail="只接受本機或指定網站的請求")


# client_ip：找出使用者的 IP 位址（用來記錄「誰密碼打錯太多次」）。
#   在 Render 上，請求會先經過代理伺服器，真正的使用者 IP 放在 X-Forwarded-For 標頭的第一個；
#   沒有這個標頭就用 fallback（連線本身的位址）。輸出：IP 字串。
#   誰呼叫：需要檢查展示密碼的地方（/ws/music、連線測試、生成素材等），結果交給 code_problem()。
def client_ip(headers, fallback: str = "?") -> str:
    # 沒有這個標頭時得到空字串（本機直接連線時通常沒有）
    fwd = headers.get("x-forwarded-for", "")
    # X-Forwarded-For 可能長得像 "使用者IP, 代理1IP, 代理2IP"，用逗號切開後第一個才是真正的使用者
    return fwd.split(",")[0].strip() if fwd else fallback


# code_problem：雲端模式的三道檢查（輸入：使用者送來的密碼 code、使用者 IP）
#   依序檢查：1 小時內錯 10 次就鎖住 → 後端有沒有設定密碼 → 密碼對不對 → 今天用量滿了沒
#   回傳：None 代表「沒問題，可以用」；dict 代表「有問題」，內容是錯誤代碼 code 和中文提示 hint。
#   改變：密碼打錯時，會把這次時間加進 failed_codes[ip]。
#   誰呼叫：/ws/music、連線測試、生成素材這些「會花 Lyria 費用」的入口。
def code_problem(code, ip: str) -> dict | None:
    """雲端模式檢查展示密碼與每日用量。沒問題回傳 None，有問題回傳錯誤內容。"""
    # 本機模式（自己電腦上）不需要展示密碼，直接放行
    if not CLOUD:
        return None
    now = time.time()
    # 只保留最近 1 小時（3600 秒）內的錯誤紀錄，太舊的自動忘掉
    # 串列推導式：從這個 IP 的錯誤時間清單（沒有就用空 list）中，只留下「現在減去它小於 3600 秒」的
    recent = [t for t in failed_codes.get(ip, []) if now - t < 3600]
    # 把清理過的清單存回去，避免舊紀錄越積越多佔記憶體
    failed_codes[ip] = recent
    # 10 次是在「正常人打錯幾次」和「壞人一直猜」之間取的折衷值
    if len(recent) >= 10:
        return {"code": "locked", "hint": "密碼錯太多次，請一小時後再試。"}
    # Render 上忘了設定 ACCESS_CODE：寧可全部拒絕，也不要變成「誰都能用、一直花錢」
    if not ACCESS_CODE:
        return {"code": "no_code_set", "hint": "雲端後端還沒設定展示密碼（ACCESS_CODE），為了安全不開放 AI 音樂。"}
    # compare_digest：不論密碼錯在第幾個字，比對時間都一樣，壞人無法從「回應快慢」猜出密碼
    if not hmac.compare_digest(norm_code(code), ACCESS_CODE):
        # recent 和 failed_codes[ip] 是「同一個 list」，所以 append 到 recent 也等於記進 failed_codes
        recent.append(now)
        monitor.log("error", "有人輸入了錯誤的展示密碼")   # 不記 IP，監控頁是公開的
        return {"code": "bad_code", "hint": "展示密碼不對：請到控制台輸入正確的展示密碼。"}
    # 密碼正確，最後檢查今天的 AI 音樂用量是否已經用完（控制 Google 費用）
    if usage_today() >= DAILY_LIMIT_SEC:
        return {"code": "daily_limit", "hint": f"今天的 AI 音樂已經用滿 {DAILY_LIMIT_SEC / 60:.0f} 分鐘，明天再試（改用預先生成素材）。"}
    return None


# usage_today：回傳「今天」已經生成幾秒 AI 音樂。
#   如果日期換了（過了午夜），就把計數歸零重新開始。輸出：秒數（float）
#   誰呼叫：code_problem()、add_usage()、/api/health。
#   注意：這裡的「午夜」是主機的時區（Render 主機通常是 UTC，台灣時間早上 8 點才換日）。
def usage_today() -> float:
    # strftime：把現在時間格式化成文字，例如 "2026-12-10"（%Y 年、%m 月、%d 日）
    day = time.strftime("%Y-%m-%d")
    if usage["day"] != day:
        # 換日了：同時把日期更新成今天、秒數歸零
        usage["day"], usage["sec"] = day, 0.0
    return usage["sec"]


# add_usage：把這次新生成的音樂秒數加進今天的用量。
#   先呼叫 usage_today() 確保換日時已經歸零，再累加。輸入：seconds＝秒數
#   回傳：無；改變：全域的 usage["sec"]。誰呼叫：轉送 Lyria 音訊、生成素材的地方。
#   為什麼不用寫 global：我們只是「修改 dict 裡面的值」，不是把 usage 換成另一個物件，所以不需要。
def add_usage(seconds: float):
    # 這裡只需要它「換日歸零」的副作用，所以不接收回傳值
    usage_today()
    usage["sec"] += seconds


# mask：把金鑰遮起來只露出頭尾 4 個字，給控制台顯示「目前用的是哪一把」。
#   輸入：金鑰字串；輸出：遮罩後的字串（太短的金鑰就只顯示「已設定」，空的回傳空字串）
#   誰呼叫：GET /api/config 和 POST /api/config/key（回報給控制台時）。
def mask(key: str) -> str:
    """只顯示金鑰的頭尾，例如 AIza…k3Q9（不會把整把金鑰傳回網頁）"""
    # 沒有金鑰：回傳空字串，控制台就什麼都不顯示
    if not key:
        return ""
    # key[:4] 取前 4 個字、key[-4:] 取最後 4 個字（負數索引代表從後面數）。
    # 少於 12 個字的金鑰如果露出頭尾 8 個字，等於洩漏了大半，所以只顯示「已設定」。
    return f"{key[:4]}…{key[-4:]}" if len(key) >= 12 else "已設定"


# ------------------------------------------------------------
# 錯誤翻譯：把 Google 回傳的英文錯誤換成看得懂的中文建議
# ------------------------------------------------------------
# ERROR_RULES：錯誤對照表。每一條是 (關鍵字們, 錯誤代碼, 中文建議)。
#   錯誤訊息（轉成小寫後）只要含有任一個關鍵字，就認定是這一類錯誤。
#   由上往下比對，先符合的先用，所以順序有意義。
#   例如「金鑰無效」的訊息裡可能也有 "403"，所以 bad_key 要排在 permission 前面，才會給出更精準的建議。
#   資料結構：list 裡面放 tuple，每個 tuple 的第一個元素又是一個 tuple（關鍵字們）。
#   為什麼用對照表而不是一堆 if：新增一種錯誤只要加一行，不用改判斷的程式。
ERROR_RULES = [
    # 規則 1 bad_key：金鑰本身有問題（打錯、少複製一段、過期）
    (("api key not valid", "api_key_invalid", "invalid api key", "api key expired", "key expired"),
     "bad_key", "金鑰無效或已過期：請回 Google AI Studio 重新複製「完整」的金鑰，再貼一次。"),
    # 規則 2 region：Google 限制某些國家或地區不能用這個模型
    (("location is not supported", "user location", "not available in your country", "region"),
     "region", "這個地區或帳號不能使用 Lyria RealTime。"),
    # 規則 3 billing：帳號還沒開通付費
    (("billing", "payment", "prepay", "credit"),
     "billing", "Google 要求先設定付費才能使用這個模型：請金鑰的主人（大人）到 Google AI Studio 的 Billing 頁面設定。"),
    # 規則 4 quota：用量超過上限；429 是 HTTP 的「請求太多 Too Many Requests」狀態碼
    (("quota", "resource_exhausted", "resource exhausted", "rate limit", "429"),
     "quota", "用量額度用完了：請等幾分鐘再試，或到 Google AI Studio 查看用量上限。"),
    # 規則 5 permission：沒有權限；403 = 禁止存取、401 = 沒通過身分驗證
    (("permission", "denied", "forbidden", "403", "unauthenticated", "401"),
     "permission", "這把金鑰沒有使用 Lyria RealTime 的權限：可能需要啟用付費，或帳號不符合使用條件（須年滿 18 歲）。"),
    # 規則 6 model：找不到模型；404 = 找不到
    (("not found", "404", "unknown model", "is not supported"),
     "model", "找不到模型 lyria-realtime-exp：Google 可能改了模型名稱或停用了這個實驗模型（見 docs/09）。"),
    # 規則 7 network：網路連不上。getaddrinfo / 11001 是「查不到網域名稱（DNS 失敗）」的錯誤，
    #   ssl 是加密連線失敗，timeout 是等太久沒回應
    (("getaddrinfo", "11001", "name or service", "nodename", "temporary failure", "unreachable",
      "connection refused", "timeout", "timed out", "ssl", "cannot connect", "connect call failed"),
     "network", "連不到 Google 伺服器：請確認這台電腦有網路（學校網路可能擋住，可以改用手機熱點）。"),
]


# explain_error：把一個 Python 例外（錯誤物件）翻譯成中文建議。
#   輸入：e＝發生的錯誤；輸出：(錯誤代碼, 中文建議, 原始訊息前 400 字)
#   都比對不到就回傳 "unknown"。
#   誰呼叫：fail()，以及其他需要把錯誤翻成中文的地方。
#   BaseException 是 Python 所有錯誤類型的「祖先」，寫它代表「任何錯誤都可以傳進來」。
def explain_error(e: BaseException) -> tuple[str, str, str]:
    """回傳 (錯誤代碼, 中文建議, 原始訊息)"""
    # 原始訊息＝錯誤類型名稱＋錯誤內容，例如 "ConnectionError: ..."
    # type(e).__name__：取得錯誤的類別名稱文字；{e} 會自動變成錯誤的說明文字
    detail = f"{type(e).__name__}: {e}"
    # getattr(物件, "屬性名", 預設)：安全地讀屬性，物件沒有這個屬性時回傳預設值，不會報錯
    rcvd = getattr(e, "rcvd", None)   # websockets 的連線關閉資訊（Google 會在這裡寫原因）
    if rcvd is not None:
        # += 是「接在後面」：把關閉代碼和原因附加到原始訊息裡
        detail += f" (close {getattr(rcvd, 'code', '')} {getattr(rcvd, 'reason', '')})"
    # 轉成小寫再比對，這樣 "API Key" 和 "api key" 都比對得到
    #   （只用來比對，回傳給使用者的 detail 仍保留原本的大小寫）
    low = detail.lower()
    # 一條一條規則檢查；for 後面寫三個名字，會把每個 tuple 拆開成 words、code、hint
    for words, code, hint in ERROR_RULES:
        # any(...)：只要有「任何一個」關鍵字 w 出現在訊息裡就是 True
        if any(w in low for w in words):
            # detail[:400]：最多保留 400 字，避免超長的錯誤訊息塞滿控制台畫面
            return code, hint, detail[:400]
    # 迴圈跑完都沒有 return，代表沒有規則符合
    #   這時至少把原始訊息回傳，讓老師或開發者可以從英文訊息找原因
    return "unknown", "連線失敗（原因不明），請看下面的原始訊息，或把它截圖給老師。", detail[:400]


# fail：發生錯誤時的共用處理：翻譯錯誤 → 記到監控紀錄 → 組成要回給瀏覽器的結果。
#   輸入：e＝錯誤；輸出：{"ok": False, "code": 代碼, "hint": 中文建議, "detail": 原始訊息}
#   誰呼叫：連線測試（/api/music/test）和即時串流（/ws/music）的 except 區塊。
def fail(e: BaseException) -> dict:
    # explain_error 回傳三個值，這裡一次拆開存進三個變數
    code, hint, detail = explain_error(e)
    # 記到監控紀錄，控制台就能看到紅色的錯誤事件
    monitor.log("error", hint, code=code, detail=detail)
    # 回傳的 dict 會被 FastAPI 自動轉成 JSON 送給瀏覽器
    return {"ok": False, "code": code, "hint": hint, "detail": detail}


# ------------------------------------------------------------
# 1. 健康檢查與設定
# ------------------------------------------------------------
# GET /api/health：健康檢查。瀏覽器用它確認「後端活著嗎、能不能用 AI 音樂」。
#   不需要任何安全檢查（只回報狀態，不含金鑰）。
#   輸出：版本、有沒有金鑰、是否測試音源、模型名稱、是否忙碌中、音樂庫與素材數量、
#         是否雲端模式、今天還剩幾分鐘可用（只有雲端才有）
#   誰呼叫：AI 臨場教練的前端（rppg/music.js）和控制台網頁，決定要不要顯示「AI 即時音樂」選項。
#   Render 也會用這個網址檢查主機是否正常（render.yaml 裡的 healthCheckPath: /api/health）。
# @app.get("/api/health") 是「裝飾器」，意思是：
#   「當瀏覽器用 GET 方法請求 /api/health 這個網址時，就執行下面的 health() 函式」。
#   這就是「HTTP 路由 route」：把網址對應到一個函式。GET 通常用來「讀取資料」。
#   函式回傳的 dict 會被 FastAPI 自動轉成 JSON（一種文字格式的資料，像 {"ok": true}）送回瀏覽器。
@app.get("/api/health")
def health():
    # 回傳的每個欄位都只是「狀態」，沒有任何秘密資料，所以這個網址可以公開
    return {
        # ok：後端有回應就是 True（後端掛掉的話瀏覽器根本收不到回應）
        "ok": True,
        "version": VERSION,
        # 測試音源模式不需要金鑰也算「可以用」，所以用 or 連接
        "lyria": bool(API_KEY) or FAKE,  # 有沒有設定 Gemini API 金鑰（不回傳金鑰本身）
        "fake": FAKE,
        # 測試模式顯示 fake-test-tone，提醒使用者現在聽到的不是真的 AI 音樂
        "model": "fake-test-tone" if FAKE else MODEL,
        # .locked()：鎖現在有沒有人拿著；True 代表有人正在用 Lyria，其他人要等
        "busy": music_lock.locked(),
        # list_library、list_stem_sets 定義在檔案更下面；Python 是「呼叫時」才去找函式，所以沒問題
        "library": len(list_library()),
        # len(...)：只回傳「有幾組」，不回傳整個清單，讓健康檢查的回應保持精簡
        "stems": len(list_stem_sets()),
        "steer": True,                   # 這個版本的後端會做閉環音樂控制
        "cloud": CLOUD,                  # 雲端模式：要展示密碼、金鑰不能從網頁改
        # code_required：前端看到 True 就會要求使用者輸入展示密碼（雲端才需要）
        "code_required": CLOUD,
        # 剩餘分鐘 =（每日上限秒數 − 今天已用秒數）÷ 60；max(0.0, ...) 避免出現負數
        "daily_left_min": round(max(0.0, DAILY_LIMIT_SEC - usage_today()) / 60, 1) if CLOUD else None,
    }


# GET /api/config：給控制台看目前的設定（金鑰只回傳遮罩後的樣子，例如 AIza…k3Q9）。
#   輸出：有沒有金鑰、金鑰提示、.env 檔是否存在、模型、是否測試音源、要嘗試的 API 版本、後端版本
#   誰呼叫：控制台網頁（music.html）開啟時。
#   參數 request: Request：FastAPI 看到這個型別，會自動把「這次的請求物件」傳進來，裡面有標頭等資訊。
@app.get("/api/config")
def get_config(request: Request):
    # 只是讀取設定（不花錢、不改東西），所以不要求一定要有 Origin
    guard(request, require_origin=False)
    # 再次強調：回傳的是 mask() 遮罩過的金鑰，完整金鑰永遠不會離開後端
    return {"ok": True, "key_set": bool(API_KEY), "key_hint": mask(API_KEY), "env_file": ENV_FILE.exists(),
            "model": MODEL, "fake": FAKE, "api_versions": API_VERSIONS, "version": VERSION}


# KEY_RE：金鑰格式的檢查規則（正規表示式）：只能是英文字母、數字、底線、減號、句點，長度 20～200 個字
#   符號說明：^ 字串開頭、[...] 允許的字元、{20,200} 重複 20～200 次、$ 字串結尾。
#   有 ^ 和 $ 才能確保「整串」都符合，而不是只有中間一段符合。
#   r"..."：原始字串（raw string），裡面的反斜線不會被 Python 當成跳脫字元，寫正規表示式很方便。
#   re.compile：先把規則「編譯」好存起來，之後每次比對都不用重新解析，比較快。
#   為什麼要檢查格式：避免有人貼進換行或「=」等怪字元，把 .env 檔案弄壞或偷塞其他設定。
KEY_RE = re.compile(r"^[A-Za-z0-9_\-.]{20,200}$")


# write_env：改寫 .env 設定檔中的某一行。
#   輸入：name＝設定名稱（例如 GEMINI_API_KEY）、value＝新的值。沒有回傳值。
#   做法：一行一行讀，遇到 "name=" 開頭的就換成新值；整個檔案都沒有就加在最後。
def write_env(name: str, value: str):
    """把 name=value 寫進 server/.env（其他設定保持不變；沒有 .env 就用 .env.example 當範本）"""
    # 誰呼叫：POST /api/config/key（只在本機模式；雲端模式不會寫檔）。
    # 決定要讀哪個檔案當底稿：已經有 .env 就讀它，沒有就讀範本 .env.example
    src = ENV_FILE if ENV_FILE.exists() else HERE / ".env.example"
    # read_text 讀出整個檔案文字，splitlines() 切成一行一行的 list；兩個檔案都沒有就從空 list 開始
    lines = src.read_text(encoding="utf-8").splitlines() if src.exists() else []
    # out：新檔案的每一行；done：是否已經找到並替換了那一行（一開始還沒有）
    out, done = [], False
    for line in lines:
        # 這一行是 "GEMINI_API_KEY=..." 開頭 → 換成新的值
        if line.strip().startswith(f"{name}="):
            out.append(f"{name}={value}")
            done = True
        else:
            # 其他設定原封不動保留
            out.append(line)
    # 整個檔案都沒有這個設定 → 加在最後一行
    if not done:
        out.append(f"{name}={value}")
    # "\n".join(out)：用換行把每一行接回一整段文字，最後再補一個換行，然後寫回 .env
    #   encoding="utf-8"：明確指定編碼，避免 Windows 用預設的 Big5/CP950 寫檔造成中文註解變亂碼
    ENV_FILE.write_text("\n".join(out) + "\n", encoding="utf-8")


# POST /api/config/key：從控制台網頁設定金鑰（只在本機模式能用）。
#   輸入（JSON）：{"key": "金鑰"}，空字串代表清除金鑰
#   輸出：成功與否、金鑰遮罩、若不是 AIza 開頭會多一個提醒 warn
#   誰呼叫：控制台網頁的「儲存金鑰」按鈕（只在自己電腦上跑後端時有用；部署在 Render 時會被擋下）。
# @app.post：瀏覽器用 POST 方法（通常用來「送出資料、改變東西」）請求這個網址時執行。
# async def：這是非同步函式，因為下面要 await request.json()（等待讀完瀏覽器送來的資料）。
@app.post("/api/config/key")
async def set_key(request: Request):
    """儲存（或清除）Gemini API 金鑰。金鑰寫進 server/.env，馬上生效，不用重開後端。"""
    # global：要修改的是檔案最上面那個全域變數 API_KEY，而不是建立一個新的區域變數
    global API_KEY
    # 會改設定，所以一定要有正確的 Origin（預設 require_origin=True）
    guard(request)
    # 雲端模式：金鑰只能在 Render 後台的環境變數設定，網頁一律不能改（避免被別人換掉金鑰）
    if CLOUD:
        return {"ok": False, "code": "cloud",
                "hint": "雲端後端的金鑰只能在 Render 的 Environment 設定（GEMINI_API_KEY），網頁不能改，這樣比較安全。"}
    # 嘗試把請求內容當成 JSON 解析成 dict；內容不是合法 JSON 會丟出 ValueError
    try:
        body = await request.json()
    except ValueError:
        # 400 = Bad Request（請求格式錯誤）
        raise HTTPException(status_code=400)
    # 去掉使用者貼上時常多帶的空白與引號
    key = str(body.get("key") or "").strip().strip('"').strip("'")
    # 空的金鑰 = 使用者想要「清除」金鑰
    if not key:
        write_env("GEMINI_API_KEY", "")
        # 同時更新記憶體裡的變數，這樣不用重開後端就馬上生效
        API_KEY = ""
        monitor.log("key", "已清除金鑰（server/.env）")
        # 提早 return：清除完成就結束，下面「儲存新金鑰」的程式不用執行
        return {"ok": True, "key_set": False}
    # 使用者如果把整行「GEMINI_API_KEY=xxxx」都貼上來，只取等號後面的金鑰
    if key.lower().startswith("gemini_api_key="):
        # split("=", 1)：只在「第一個」等號切一刀，切成兩段；[1] 取等號後面那段
        key = key.split("=", 1)[1].strip()
    # 用上面定義的 KEY_RE 檢查格式；match 失敗會回傳 None（在 if 裡等於 False）
    if not KEY_RE.match(key):
        return {"ok": False, "code": "format",
                "hint": "金鑰格式不對：應該是一串英文字母與數字（通常是 AIza 開頭、約 39 個字），中間不能有空格或換行。"}
    # 寫進 .env 檔（下次啟動也會讀到），並更新記憶體裡的變數（現在馬上生效）
    write_env("GEMINI_API_KEY", key)
    API_KEY = key
    # 紀錄裡只放遮罩後的金鑰，完整金鑰絕不寫進紀錄
    monitor.log("key", f"已儲存金鑰 {mask(key)} 到 server/.env")
    # Google 的金鑰通常以 AIza 開頭；不是的話仍然儲存，但多給一個提醒
    warn = None if key.startswith("AIza") else "這把金鑰不是 AIza 開頭，請確認是從 Google AI Studio 複製的 Gemini API 金鑰。"
    # 回給控制台：成功、遮罩後的金鑰提示、可能的提醒（warn 是 None 時前端就不顯示）
    return {"ok": True, "key_set": True, "key_hint": mask(key), "warn": warn}


# POST /api/code/check：檢查展示密碼。
#   輸入（JSON）：{"code": "密碼"}；輸出：{"ok": True/False, ...錯誤原因}
#   誰呼叫：控制台或 AI 臨場教練網頁，在使用者輸入展示密碼後先確認一次。
#   為什麼要有這個 API：讓使用者在真正開始面試前就知道密碼對不對，而不是等音樂開不起來才發現。
@app.post("/api/code/check")
async def code_check(request: Request):
    """只檢查展示密碼對不對（不連 Lyria、不花錢）。打錯一樣算進「錯 10 次鎖一小時」。"""
    # 預設 require_origin=True：一定要從允許的網站送來
    guard(request)
    # 讀不到 JSON 時不報錯，當作空的 dict（等一下就會被判定為密碼錯誤）
    try:
        body = await request.json()
    except ValueError:
        body = {}
    # (body or {}).get("code")：就算 body 是 None 也不會出錯
    # request.client.host 是連線的 IP；request.client 可能是 None（例如測試環境），所以先檢查
    problem = code_problem((body or {}).get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    # 「今天用量已滿」不算密碼錯誤：密碼本身是對的，所以這裡仍回報 ok
    if problem and problem["code"] != "daily_limit":
        # {"ok": False, **problem}：建立新 dict，先放 ok，再把 problem 的 code、hint 全部攤開放進來
        return {"ok": False, **problem}
    # 密碼正確（或本機模式不需要密碼）；cloud 讓前端知道現在是不是雲端模式
    return {"ok": True, "cloud": CLOUD}


# POST /api/music/test：AI 音樂連線測試。
#   輸入（JSON）：{"code": "展示密碼"}（雲端才需要）
#   輸出：成功時回傳延遲毫秒數、API 版本、取樣率、聲道數；失敗時回傳中文錯誤建議
#   流程：檢查金鑰 → 檢查密碼 → 確認沒有別的串流在用 → 連 Lyria → 等第一段音樂 → 關閉
#   誰呼叫：控制台網頁的「連線測試」按鈕。用途：在正式實驗前確認金鑰、網路、Google 帳號都沒問題。
@app.post("/api/music/test")
async def music_test(request: Request):
    """連線測試：連上 Lyria、等到第一段音樂就停（只用幾秒鐘），回報延遲或看得懂的錯誤原因"""
    guard(request)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    # 沒有金鑰、也不是測試音源模式 → 根本連不上 Google，直接告訴使用者
    if not API_KEY and not FAKE:
        return {"ok": False, "code": "no_key", "hint": "還沒有設定金鑰：請先完成第 2 步。"}
    # 雲端模式要檢查展示密碼和每日用量（本機模式 code_problem 會直接回傳 None）
    problem = code_problem((body or {}).get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    if problem:
        return {"ok": False, **problem}
    # 先檢查鎖是不是被拿走了：被拿走就直接回「忙碌中」，而不是在這裡排隊乾等
    if music_lock.locked():
        return {"ok": False, "code": "busy", "hint": "後端正在播放或生成 AI 音樂，請先停止再測試。"}
    # async with music_lock：拿到「音樂鎖」才繼續，離開這個區塊時自動釋放（同一時間只能有一個人用 Lyria）
    async with music_lock:
        # 先記一筆「開始測試」，控制台上就能看到後端正在做什麼
        monitor.log("test", "連線測試：正在連到 Lyria RealTime…")
        # time.monotonic()：只會往前走的計時器，適合量經過了多久（不受電腦調時間影響）
        t0 = time.monotonic()
        # 用預設風格、喚醒度 0.3 產生一組測試用的提示詞與設定
        #   mc.Steer()：全部用預設值的換算設定；mc.fixed_config({})：傳空 dict，全部用預設（70 BPM、C 大調）
        #   測試只是要確認「連得上、有聲音」，所以不需要瀏覽器的設定
        prompts, config = mc.params_for(0.3, mc.DEFAULT_PROMPT, mc.Steer(), mc.fixed_config({}))
        try:
            # wait_for(..., timeout=20)：最多等 20 秒，超過就當作失敗（避免一直卡住）
            # open_lyria 回傳三個東西：連線 session、成功的 API 版本、一個用來關閉連線的函式 close
            session, version, close = await asyncio.wait_for(open_lyria(prompts, config), timeout=20)
        # except Exception as e：接住「幾乎所有」錯誤，並把錯誤物件存進變數 e
        # 「# noqa: BLE001」是給程式碼檢查工具看的，意思是「我是故意接住所有錯誤的，不要警告」
        except Exception as e:  # noqa: BLE001 — 任何錯誤都翻譯給使用者看
            return fail(e)
        try:
            # 等 Lyria 送來第一段聲音，拿到取樣率 rate 和聲道數 ch
            rate, ch = await asyncio.wait_for(first_audio(session), timeout=20)
            # 從開始連線到收到第一段音樂共花了幾毫秒（秒 × 1000）
            ms = round((time.monotonic() - t0) * 1000)
        except Exception as e:  # noqa: BLE001
            return fail(e)
        # finally：就算上面的 except 已經 return 了，這裡仍然會先執行完才真正離開函式
        finally:
            # 不管成功或失敗，都要停止並關閉連線（不然會一直生成音樂、一直計費）
            await safe_stop(session)
            await close()
    # 走到這裡代表已經離開 async with，鎖已經自動釋放；記錄成功並回傳測量結果
    monitor.log("test", f"連線測試成功：{ms / 1000:.2f} 秒收到第一段音樂（{'測試音源' if FAKE else 'API ' + version}，{rate} Hz、{ch} 聲道）")
    # 回傳測量結果給控制台顯示（latency_ms 延遲毫秒數越小，代表音樂開始得越快）
    return {"ok": True, "latency_ms": ms, "api_version": version, "rate": rate, "channels": ch, "fake": FAKE}


# GET /api/monitor?after=N：監控資料。
#   輸入：after＝瀏覽器已經拿過的最後一筆事件編號（只回傳比它新的事件，省流量）
#   輸出：目前時間、版本、是否忙碌、金鑰狀態、monitor.snapshot()（目前串流／工作的狀態）、
#         音樂庫數量、最新幾組素材、新的事件紀錄
#   參數 after: int = 0：FastAPI 會自動從網址的「?after=123」讀出 123 並轉成整數；沒寫就用 0。
#   這種寫在網址問號後面的參數叫「查詢參數 query parameter」。
#   注意：這裡用一般的 def（不是 async def），因為裡面沒有任何需要 await 的事情。
@app.get("/api/monitor")
def get_monitor(request: Request, after: int = 0):
    """控制台網頁每秒呼叫一次：目前狀態＋新的事件紀錄"""
    # 只讀取狀態（不花錢、不改東西），所以不要求 Origin；回傳內容也不含金鑰，只有 key_set（有沒有設定）
    guard(request, require_origin=False)
    # **monitor.snapshot()：把快照 dict 的 uptime、stream、job、totals 全部攤開放進回傳結果
    # list_stem_sets()[:STEM_SETS_KEEP]：切片，只取前 3 組（最新的 3 組）素材
    return {"ok": True, "now": time.time(), "version": VERSION, "busy": music_lock.locked(),
            "key_set": bool(API_KEY), "fake": FAKE, "model": MODEL, **monitor.snapshot(),
            "library": len(list_library()), "stems": list_stem_sets()[:STEM_SETS_KEEP],
            # 只回傳編號大於 after 的新事件（網頁會記住最後一個編號，下次帶過來）
            "events": monitor.since(after)}


# ------------------------------------------------------------
# 2. 音樂庫與 AI 音樂素材
#    音樂庫＝即時串流時順便錄下來的 WAV（music-日期-時間.wav，旁邊有同名 .json 說明檔）
#    AI 音樂素材（stem）＝預先生成的「放鬆版 calm」＋「專注版 focus」兩段可循環音樂，
#    一組素材有一個 stems-日期-時間.json 說明檔
# ------------------------------------------------------------
# NAME_RE：允許瀏覽器下載的檔名格式（只有音樂庫與素材的 WAV），例如
#   music-20261112-153000.wav、music-20261112-153000-1.wav、stem-20261112-153000-calm.wav
#   規則拆解：\d{8} 八位數字（日期）、\d{6} 六位數字（時間）、(-\d+)? 可有可無的「-數字」、
#   | 代表「或」、(calm|focus) 只能是這兩個字之一、\.wav 結尾是 .wav（\. 代表真的句點）。
#   為什麼這麼嚴格：防止「路徑穿越攻擊」，例如有人請求 ../.env 想偷讀金鑰檔，格式不符就直接拒絕。
NAME_RE = re.compile(r"^(music-\d{8}-\d{6}(-\d+)?|stem-\d{8}-\d{6}-(calm|focus))\.wav$")


# list_library：列出音樂庫裡的所有錄音（新的在前面）。
#   輸出：清單，每一首包含檔名、秒數、提示詞、建立時間、設定、用途（kind）
#   輸入：無。誰呼叫：/api/music/library、/api/health、/api/monitor。
#   檔案從哪來：WavRecorder.close() 存下來的錄音；每次被呼叫都重新掃描資料夾，所以清單永遠是最新的。
def list_library():
    # 結果清單，一首一個 dict
    items = []
    # CACHE.glob("music-*.wav")：找出資料夾裡所有符合「music-任意字.wav」的檔案（* 是萬用字元）
    # sorted(..., reverse=True)：由大到小排序
    # 檔名裡有日期時間，所以照檔名倒序排就是「最新的在最前面」
    for wav_path in sorted(CACHE.glob("music-*.wav"), reverse=True):
        # 每個 WAV 旁邊有同名的 .json 說明檔；讀不到或壞掉就當作沒有說明
        # with_suffix(".json")：把副檔名換掉，music-xxx.wav → music-xxx.json
        meta_path = wav_path.with_suffix(".json")
        meta = {}
        if meta_path.exists():
            try:
                # json.loads：把 JSON 格式的文字轉成 Python 的 dict
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            # OSError：讀檔失敗（例如檔案被鎖住）；ValueError：內容不是合法的 JSON（例如寫到一半壞掉）
            except (OSError, ValueError):
                meta = {}
        if meta.get("model") == "fake-test-tone" and not FAKE:
            # continue：跳過這一圈剩下的程式，直接處理下一個檔案
            continue   # 測試音源錄的不算 AI 音樂（正式模式不要拿來用）
        # meta.get("欄位")：說明檔裡沒有這個欄位時得到 None，不會報錯
        items.append({"file": wav_path.name, "seconds": meta.get("seconds"), "prompt": meta.get("prompt"),
                      "created": meta.get("created"), "config": meta.get("config"), "kind": meta.get("kind")})
    # 回傳整理好的清單（FastAPI 路由會再把它轉成 JSON）
    return items


# list_stem_sets：列出所有「完整可用」的 AI 音樂素材組（新的在前面）。
#   輸出：每組素材說明檔（dict）的清單；放鬆版或專注版的 WAV 少了任何一個就不列出來
#   輸入：無。誰呼叫：GET /api/music/stems、/api/health、/api/monitor。
#   檔案從哪來：stems_job() 生成的素材；同樣每次都重新掃描資料夾。
def list_stem_sets():
    sets = []
    # 每組素材有一個 stems-日期-時間.json 說明檔，裡面記錄 calm、focus 兩個 WAV 的檔名
    for meta_path in sorted(CACHE.glob("stems-*.json"), reverse=True):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            # 說明檔壞掉：這組素材不能用，跳過
            continue
        if meta.get("model") == "fake-test-tone" and not FAKE:
            continue   # 測試音源做的素材，正式模式不要拿來用
        # all(...)：括號裡「每一個」都成立才是 True。
        #   對 "calm" 和 "focus" 各檢查：說明檔裡有這個欄位（檔名）而且那個 WAV 檔真的存在
        #   （生成到一半失敗時，可能只有其中一個 WAV，這種不完整的素材組不能給瀏覽器用）
        if all(meta.get(k) and (CACHE / meta[k]).exists() for k in ("calm", "focus")):
            # 完整的素材組：整個說明檔（含檔名、BPM、調性、提示詞等）直接放進清單
            sets.append(meta)
    # 因為上面是倒序掃描，sets[0] 就是最新的一組
    return sets


# GET /api/music/library：回傳音樂庫清單（給瀏覽器挑一首來播）
#   輸入：無；輸出：{"ok": True, "tracks": [每首錄音的資訊, ...]}
#   誰呼叫：前端在「沒辦法即時生成 AI 音樂」時，改播以前錄好的音樂。
#   沒有呼叫 guard()：只是列出公開的音樂清單，不花錢、不改設定，任何網頁都可以讀。
@app.get("/api/music/library")
def music_library():
    return {"ok": True, "tracks": list_library()}


# GET /api/music/stems：回傳可用的 AI 音樂素材組清單
#   輸入：無；輸出：{"ok": True, "sets": [素材組說明, ...]}
#   誰呼叫：前端要用「預先生成的放鬆版＋專注版」做交叉淡化時，先問有哪些素材可用。
@app.get("/api/music/stems")
def music_stems():
    return {"ok": True, "sets": list_stem_sets()}


# GET /api/music/file/檔名：下載一個 WAV 檔。
#   輸入：網址裡的檔名；輸出：WAV 檔本身。檔名格式不對或檔案不存在都回 404（找不到）
#   網址裡的 {name} 是「路徑參數」：例如請求 /api/music/file/music-20261112-153000.wav，
#   FastAPI 會把 "music-20261112-153000.wav" 自動傳給函式的 name 參數。
#   誰呼叫：前端的 <audio> 播放器或下載音樂素材時。
@app.get("/api/music/file/{name}")
def music_file(name: str):
    if not NAME_RE.match(name):                      # 只允許音樂庫的檔名格式，避免讀到其他檔案
        raise HTTPException(status_code=404)
    # 通過格式檢查後才組出完整路徑（一定在 music_cache 資料夾裡面）
    path = CACHE / name
    # 格式對但檔案已被清掉（例如超過 30 首被刪了）也回 404
    if not path.exists():
        raise HTTPException(status_code=404)
    # FileResponse：把檔案直接傳給瀏覽器；media_type 告訴瀏覽器這是 WAV 聲音檔
    return FileResponse(path, media_type="audio/wav")


# WavRecorder：錄音機。即時串流時，每收到一段 Lyria 的聲音就寫進 WAV 檔，結束時存進音樂庫。
#   PCM＝最原始的數位聲音格式：一連串「每個瞬間的音量數字」；16-bit＝每個數字佔 2 個位元組。
#   誰使用：/ws/music 的 relay() 在使用者勾選「錄起來」時建立一個；pump() 每收到聲音就呼叫 write()；
#   結束時呼叫 close() 決定要存還是丟掉。
#   為什麼「一邊收一邊寫」：一次 15 分鐘的音樂約 170 MB，全部放在記憶體裡太浪費，直接寫進檔案比較省。
class WavRecorder:
    """把串流的 16-bit PCM 一邊收一邊寫成 WAV 檔"""

    # 建立錄音機：決定檔名（用目前時間；同一秒已有檔案就加 -1、-2…）、打開 WAV 檔並寫好格式。
    #   輸入：prompt＝音樂風格提示詞、config＝音樂設定（存進說明檔用）、
    #         rate＝取樣率（每秒幾個取樣，預設 48000）、channels＝聲道數（2＝立體聲）、kind＝用途
    #   回傳：無（建構子）；改變：在硬碟上建立一個新的 WAV 檔並保持開啟。
    def __init__(self, prompt: str, config: dict, rate: int = 48000, channels: int = 2, kind: str = "experiment"):
        # 時間戳記格式例如 "20261112-153000"（年月日-時分秒），放進檔名讓檔案依時間排序
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.path = CACHE / f"music-{stamp}.wav"
        n = 1
        # while 迴圈：只要檔名已經被用掉，就換下一個編號再試，直到找到沒被用過的檔名
        while self.path.exists():
            self.path = CACHE / f"music-{stamp}-{n}.wav"
            n += 1
        self.rate, self.channels = rate, channels
        # wave.open(路徑, "wb")：用「寫入二進位」模式打開 WAV 檔（w = write，b = binary）
        # str(self.path)：把 Path 物件轉成一般文字路徑，wave 模組比較舊，只吃文字路徑
        self.wav = wave.open(str(self.path), "wb")
        # WAV 檔的開頭要先寫好「格式說明」：幾個聲道、每個取樣幾位元組、每秒幾個取樣
        self.wav.setnchannels(channels)
        # 每個取樣 2 位元組＝16-bit
        self.wav.setsampwidth(2)
        # 取樣率：每秒幾個影格（Lyria 是 48000）
        self.wav.setframerate(rate)
        # 已經寫了幾個「影格」（frame＝同一瞬間所有聲道的取樣）
        self.frames = 0
        # 這三個資料先記著，等 close() 寫說明檔時才用到
        self.prompt, self.config, self.kind = prompt, config, kind

    # write：寫入一段聲音資料，並累計影格數。
    #   一個影格的位元組數＝2（16-bit）×聲道數，所以 影格數＝位元組數 ÷ (2×聲道數)
    #   輸入：data 一段 PCM 位元組；回傳：無。誰呼叫：/ws/music 的 pump()，每收到一段 Lyria 音訊就呼叫。
    def write(self, data: bytes):
        # 直接把原始位元組接在檔案後面（Lyria 送來的就是 16-bit PCM，不用轉換）
        self.wav.writeframes(data)
        # //：整數除法（只取商、去掉小數）。例：立體聲 19200 位元組 ÷ 4 = 4800 個影格 = 0.1 秒（48000 Hz 時）
        self.frames += len(data) // (2 * self.channels)

    # close：結束錄音。
    #   輸出：存檔成功就回傳檔名；錄不到 20 秒（MIN_SAVE_SEC）就刪掉檔案並回傳 None。
    #   存檔時會另外寫一個同名 .json 說明檔，並清掉超過 30 首的舊錄音。
    #   誰呼叫：/ws/music 串流結束時。
    def close(self) -> str | None:
        # 先關閉 WAV 檔：wave 模組會在關閉時把正確的總長度寫回檔頭，沒關閉的 WAV 檔會壞掉
        self.wav.close()
        # 總秒數＝影格數 ÷ 每秒影格數
        seconds = self.frames / self.rate
        # 太短的錄音（例如剛開始就按停止）沒有保存價值，刪掉以免音樂庫塞滿沒用的檔案
        if seconds < MIN_SAVE_SEC:
            # unlink = 刪除檔案；missing_ok=True：檔案已經不在也不要報錯
            self.path.unlink(missing_ok=True)
            return None
        # 說明檔內容：秒數、提示詞、設定、用途、建立時間、用哪個模型（測試音源會標記 fake-test-tone）
        meta = {"seconds": round(seconds, 1), "prompt": self.prompt, "config": self.config, "kind": self.kind,
                "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": "fake-test-tone" if FAKE else MODEL}
        # json.dumps：把 dict 轉成 JSON 文字。
        #   ensure_ascii=False：中文直接存成中文（否則會變成 中 這種看不懂的編碼）
        #   indent=1：每層縮排 1 格，打開檔案時比較好讀
        self.path.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
        # 存完新的一首，順便把超過 30 首的舊錄音刪掉
        prune_library()
        monitor.log("save", f"錄音存檔 {self.path.name}（{seconds:.0f} 秒）→ 音樂庫")
        # .name：只回傳檔名（例如 music-20261112-153000.wav），不回傳完整路徑，避免洩漏主機的資料夾結構
        return self.path.name


# prune_library：清理音樂庫，只保留最新的 MAX_LIBRARY（30）首。
#   檔名照時間排序（舊的在前），files[:-30] 就是「除了最後 30 個以外」＝比較舊的那些，連同 .json 一起刪掉
#   輸入：無；回傳：無；改變：刪除硬碟上的舊檔案。誰呼叫：WavRecorder.close() 存檔之後。
#   為什麼要限制數量：Render 主機的硬碟空間有限，一直累積會塞滿。
def prune_library():
    # 這次是由小到大排序（沒有 reverse），所以最舊的在最前面
    files = sorted(CACHE.glob("music-*.wav"))
    # 負數切片：files[:-30] 表示「從頭取到倒數第 30 個之前」；檔案不到 30 個時會得到空 list，什麼都不刪
    for old in files[:-MAX_LIBRARY]:
        # 刪 WAV，再刪同名的說明檔（兩個要一起刪，不然會留下沒有音樂的說明檔）
        old.unlink(missing_ok=True)
        old.with_suffix(".json").unlink(missing_ok=True)


# prune_stems：清理 AI 音樂素材，只保留最新的 STEM_SETS_KEEP（3）組。
#   每組要刪三個檔案：放鬆版 WAV、專注版 WAV、說明檔 stems-編號.json
#   輸入：無；回傳：無。誰呼叫：生成新的一組素材成功之後。
def prune_stems():
    # 由舊到新排序，跟 prune_library 一樣用負數切片取出「除了最新 3 組以外」的舊說明檔
    metas = sorted(CACHE.glob("stems-*.json"))
    for old in metas[:-STEM_SETS_KEEP]:
        # old.stem 是不含副檔名的檔名，例如 "stems-20261112-153000"，去掉前綴就得到組編號
        #   len("stems-") = 6，所以 [6:] 就是從第 7 個字開始取到最後
        set_id = old.stem[len("stems-"):]
        # 依組編號組出兩個 WAV 的檔名並刪除
        for state in ("calm", "focus"):
            (CACHE / f"stem-{set_id}-{state}.wav").unlink(missing_ok=True)
        # 最後刪說明檔本身（先刪 WAV 再刪說明檔，中途出錯時說明檔還在，list_stem_sets 也會因 WAV 不全而略過它）
        old.unlink(missing_ok=True)


# ------------------------------------------------------------
# 3. 連到 Lyria RealTime
# ------------------------------------------------------------
# open_lyria：建立一條到 Lyria 的音樂連線並開始生成。
#   輸入：prompts＝加權提示詞清單（例如 [{"text": "calm piano", "weight": 1.0}]，權重越大影響越大）、
#         config＝音樂生成設定（速度 bpm、密度、明亮度…）、fast_fake＝測試音源是否要快速產生（生成素材時用）
#   輸出：(session＝連線物件, 實際用的 API 版本, close＝之後用來關閉連線的函式)
#   會依序嘗試 API_VERSIONS 裡的每個版本，全部失敗才丟出最後一個錯誤。
#   誰呼叫：/api/music/test（連線測試）、/ws/music（即時串流）、生成素材的背景工作。
#   這是 async 函式：連網路需要時間，用 await 等待時，後端仍然可以處理其他請求。
#   金鑰的使用：只在這裡把 API_KEY 交給 Google 的套件，金鑰不會被印出或傳給瀏覽器。
async def open_lyria(prompts: list[dict], config: dict, fast_fake: bool = False):
    """連上 Lyria、送出初始提示詞與「完整」設定、開始播放。回傳 (session, API 版本, close)"""
    # 測試模式：不連 Google，改用下面的 FakeMusicSession 產生假音樂
    if FAKE:
        # FakeMusicSession 模仿真正 Lyria 連線的方法名稱，所以呼叫它的程式完全不用改
        session = FakeMusicSession(fast=fast_fake)
        # 和真的 Lyria 一樣的三個步驟：送提示詞 → 送設定 → 開始播放
        #   （假連線直接收 dict 就好，不需要像下面那樣轉成 Google 的型別物件）
        await session.set_weighted_prompts(prompts=prompts)
        await session.set_music_generation_config(config=config)
        await session.play()

        # 假連線的關閉方式：把 playing 設成 False，產生聲音的迴圈就會停下來
        # 在函式裡面定義的函式叫「內部函式」，它可以使用外面的 session 變數
        async def close_fake():
            session.playing = False
        # 回傳三個值（跟真正的 Lyria 版本格式一樣），API 版本寫 "fake"
        # 注意：這裡傳的是函式本身 close_fake（沒有括號），由呼叫的人之後再 await close() 執行
        return session, "fake", close_fake

    # 真正的 Lyria 模式：載入 Google 的 genai 套件（Gemini API 的官方 Python 套件）
    from google import genai               # 放在這裡載入：沒有金鑰時後端也能正常啟動
    # types：Google 套件裡定義的各種資料型別（WeightedPrompt、LiveMusicGenerationConfig 等）
    from google.genai import types

    # 記住最後一次失敗的錯誤，所有版本都失敗時才丟出來給呼叫的人
    last_error: BaseException | None = None
    # 一個一個版本試：通常第一個 v1beta 就會成功，後面的版本只是備用
    for version in API_VERSIONS:
        # 建立 Google API 用戶端：帶上金鑰，並指定這次要試的 API 版本（例如 v1beta）
        client = genai.Client(api_key=API_KEY, http_options={"api_version": version})
        # connect() 回傳的是「非同步情境管理器」（平常用 async with 開關的物件）。
        # 這裡手動呼叫 __aenter__()／__aexit__()，是為了讓連線在這個函式結束後還能繼續開著，
        # 由呼叫的人之後再用 close() 關閉。
        #   client.aio：Google 套件的「非同步版本」功能（aio = async I/O），才能搭配 await 使用
        #   live.music.connect：即時音樂的連線入口；這行只是「準備」，還沒有真的連線
        cm = client.aio.live.music.connect(model=MODEL)
        try:
            # 真正開始連線（建立 WebSocket 連到 Google），成功後得到 session 物件
            session = await cm.__aenter__()
        except Exception as e:  # noqa: BLE001 — 連不上就換下一個 API 版本
            last_error = e
            # continue：跳過下面的程式，回到 for 迴圈試下一個 API 版本
            continue
        try:
            # 連上之後依序：送提示詞 → 送完整設定 → 開始播放（Google 套件要求包成它自己的型別物件）
            #   [types.WeightedPrompt(**p) for p in prompts]：串列推導式，把每個 dict 轉成 Google 的提示詞物件
            await session.set_weighted_prompts(prompts=[types.WeightedPrompt(**p) for p in prompts])
            #   LiveMusicGenerationConfig(**config)：把設定 dict 攤開成關鍵字參數，例如 bpm=70, density=0.3
            await session.set_music_generation_config(config=types.LiveMusicGenerationConfig(**config))
            # play() 之後 Lyria 才會開始不斷送來音樂
            await session.play()
        except Exception as e:  # noqa: BLE001
            # 連上了但設定失敗：先把這條連線關掉，再試下一個 API 版本
            last_error = e
            # 用 _exit 關閉（關閉時的錯誤會被忽略），避免留下一條沒人管的連線
            await _exit(cm)
            continue

        # close 函式：用預設參數 cm=cm 把「這一次的」連線記住，之後呼叫 close() 就會關掉它
        #   為什麼要寫 cm=cm：預設參數的值是在「定義函式的當下」就決定好的，
        #   這樣就算之後 cm 變數被改掉，close 仍然關的是「這一條」連線。
        async def close(cm=cm):
            await _exit(cm)
        # 成功了就馬上 return，不會再試後面的 API 版本
        return session, version, close
    # 迴圈跑完都沒有 return，代表每個版本都失敗了：丟出最後一個錯誤。
    # 「A or B」：last_error 是 None（API_VERSIONS 是空的）時，改丟一個新的 RuntimeError
    raise last_error or RuntimeError("無法連線到 Lyria RealTime")


# _exit：關閉一條 Lyria 連線（離開情境管理器）。關閉時發生錯誤就忽略。
#   輸入：cm＝connect() 回傳的情境管理器；回傳：無。
#   誰呼叫：open_lyria() 設定失敗時，以及 open_lyria 回傳的 close() 函式。
async def _exit(cm):
    try:
        # __aexit__ 的三個參數原本是「錯誤類型、錯誤物件、追蹤資訊」，三個 None 代表「正常離開、沒有錯誤」
        await cm.__aexit__(None, None, None)
    except Exception:  # noqa: BLE001 — 關閉時的錯誤不重要
        # 已經要關了，就算關的時候出錯（例如連線早就斷了）也沒關係，忽略即可
        pass


# safe_stop：請 Lyria 停止生成音樂；連線已經斷了等錯誤一律忽略（「安全版」的 stop）
#   輸入：session＝Lyria 連線；回傳：無。誰呼叫：連線測試、串流結束、生成素材結束時（通常在 finally 裡）。
#   為什麼要「安全版」：這通常是在收尾時呼叫，如果這裡再出錯，會蓋掉真正的錯誤原因或讓收尾中斷。
async def safe_stop(session):
    try:
        await session.stop()
    except Exception:  # noqa: BLE001
        pass


# safe_send：透過 WebSocket 傳一個 JSON 訊息給瀏覽器；傳送失敗（例如瀏覽器已關閉）就忽略
#   輸入：ws＝WebSocket 連線、obj＝要傳的資料（dict）
#   回傳：無。誰呼叫：/ws/music 的各個地方（回報狀態、錯誤、目前參數給瀏覽器）。
async def safe_send(ws: WebSocket, obj: dict):
    try:
        # send_json：自動把 dict 轉成 JSON 文字再送出
        await ws.send_json(obj)
    except Exception:  # noqa: BLE001 — 瀏覽器已經關掉就算了
        pass


# first_audio：等 Lyria 送來第一段「有內容」的聲音，讀出它的格式就回傳（連線測試用）。
#   輸入：session＝Lyria 連線；輸出：(取樣率, 聲道數)；連線結束都沒收到聲音就丟出錯誤
#   誰呼叫：/api/music/test（外面還包了 wait_for 最多等 20 秒）。
async def first_audio(session) -> tuple[int, int]:
    # async for：一則一則地接收 Lyria 傳來的訊息（每則可能含有好幾段聲音 audio_chunks）
    #   和一般 for 不同：每等下一則訊息時，後端可以先去做別的事，不會卡住
    async for message in session.receive():
        # server_content：Lyria 訊息裡「真正的內容」部分（有些訊息只是狀態通知，沒有聲音）
        content = message.server_content
        if content and content.audio_chunks:
            for chunk in content.audio_chunks:
                # chunk.data 是聲音的原始位元組；空的就跳過
                if chunk.data:
                    # mime_type 例如 "audio/l16;rate=48000;channels=2"，交給 parse_format 解析
                    return parse_format(getattr(chunk, "mime_type", None))
    # 跑到這裡代表 Lyria 把連線結束了，卻一段聲音都沒送：丟出錯誤讓連線測試回報失敗
    raise RuntimeError("沒有收到音訊")


# clean_prompts：把瀏覽器送來的提示詞清單「消毒」，避免奇怪的資料送到 Lyria。
#   輸入：raw＝瀏覽器送來的清單（不保證格式正確）
#   輸出：最多 5 個 {"text": 文字(最多 300 字), "weight": 權重(限制在 -5～5)}；
#         權重為 0 或文字是空的就略過；全部無效時用預設風格 mc.DEFAULT_PROMPT
#   誰呼叫：/ws/music 的 start 訊息沒有 prompt 時（取第一個當基本風格），以及 control() 收到手動提示詞訊息時。
#   為什麼要消毒：瀏覽器送來的東西可能被人改過，直接轉給 Google 可能出錯或被濫用。
def clean_prompts(raw) -> list[dict]:
    out = []
    # (raw or [])[:5]：raw 是 None 時改用空 list；[:5] 最多只看前 5 個，避免有人一次塞幾千個提示詞
    for p in (raw or [])[:5]:
        # 每個提示詞必須是 dict（例如 {"text": ..., "weight": ...}），不是就跳過
        if not isinstance(p, dict):
            continue
        text = str(p.get("text", "")).strip()[:300]
        try:
            # 「or 1.0」：如果權重是 0 或 None，先當作 1.0
            weight = float(p.get("weight", 1.0) or 1.0)
        except (TypeError, ValueError):
            weight = 1.0
        if text and weight != 0:
            # max(-5.0, min(5.0, weight))：把權重夾在 -5～5 之間（和 clamp 同樣的寫法）
            # 負的權重在 Lyria 代表「遠離這種風格」
            out.append({"text": text, "weight": max(-5.0, min(5.0, weight))})
    # out 是空的（全部無效）時，「or」會改回傳後面的預設提示詞，確保至少有一個提示詞
    return out or [{"text": mc.DEFAULT_PROMPT, "weight": 1.0}]


# clean_config：把瀏覽器送來的音樂設定「消毒」，只留下允許調整的欄位並限制範圍。
#   輸入：raw＝瀏覽器送來的設定；輸出：整理後的 dict（只含有送來的欄位）
#   可調的數值：density 密度 0～1、brightness 明亮度 0～1、guidance 貼近提示詞的程度 0～6、
#               temperature 隨機性 0～3；開關：靜音貝斯、靜音鼓、只留貝斯和鼓
#   誰呼叫：/ws/music 的 control() 收到帶有 config 的手動調整訊息時。
#   注意：BPM 和調性不在這裡，因為改它們要重設音樂（見 music_control.py 的說明），不允許中途改。
def clean_config(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    # 從空的 dict 開始，只把「有送來、而且合法」的欄位放進去（白名單做法）
    cfg = {}

    # num：內部小工具。raw 裡有 key 這個欄位，就把它轉成數字、夾在 lo～hi 之間後放進 cfg；轉換失敗就略過
    #   cast=float：最後要轉成什麼型別，預設小數（保留這個參數，需要整數時可以傳 int）
    #   num 可以直接修改外面的 cfg，因為它只是「往 dict 裡放東西」，沒有把 cfg 換成新物件
    def num(key, lo, hi, cast=float):
        if raw.get(key) is not None:
            try:
                cfg[key] = cast(max(lo, min(hi, float(raw[key]))))
            except (TypeError, ValueError):
                pass

    # 四個數值設定，各自的合理範圍
    num("density", 0.0, 1.0)
    num("brightness", 0.0, 1.0)
    num("guidance", 0.0, 6.0)
    num("temperature", 0.0, 3.0)
    # 三個開關設定：有送就轉成 True/False 放進去
    for key in ("mute_bass", "mute_drums", "only_bass_and_drums"):
        # 「key in raw」：檢查 dict 裡有沒有這個鍵
        if key in raw:
            cfg[key] = bool(raw[key])
    return cfg


# parse_format：輸入聲音格式字串（可能是 None），輸出 (取樣率, 聲道數)；讀不到就用預設 48000 Hz、2 聲道
#   誰呼叫：first_audio() 和 /ws/music 收到第一段音訊時（決定錄音檔與瀏覽器播放的格式）。
#   取樣率 48000 Hz = 每秒記錄 48000 次音量，是常見的高品質聲音規格；2 聲道 = 立體聲（左右耳）。
def parse_format(mime: str | None) -> tuple[int, int]:
    """從 'audio/l16;rate=48000;channels=2' 這類字串讀出取樣率與聲道數"""
    # 先設預設值，找不到資訊時就用它們
    rate, ch = 48000, 2
    if mime:
        # re.search：在文字中找第一個符合規則的地方；(\d+) 是「一個以上的數字」並把它「抓出來」
        m = re.search(r"rate=(\d+)", mime)
        # 找不到時 m 是 None，就不改預設值
        if m:
            # m.group(1)：拿到第 1 個括號抓到的文字（例如 "48000"），再轉成整數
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
#   誰呼叫：AI 臨場教練面試頁的 rppg/music.js（LiveMusic）以及控制台的試玩功能，
#   在雲端上會先經過 Cloudflare Worker（worker/index.js）轉送過來。
# @app.websocket("/ws/music")：路由裝飾器，和 @app.get 類似，但這條網址用的是 WebSocket。
#   HTTP 是「問一次、答一次就結束」；WebSocket 是「接通後一直保持連線，雙方隨時都能傳訊息」，
#   很適合這種「音樂一直往瀏覽器送、指令一直往後端送」的情境。
@app.websocket("/ws/music")
async def music_ws(ws: WebSocket):
    # 第一道關卡：檢查來源網站；不合格的連線連「接受」都不接受
    if not request_ok(ws.headers, require_origin=True):
        # 記錄被擋下的來源網站，方便查是不是 ALLOWED_ORIGINS 漏設了（Origin 是公開資訊，可以記）
        monitor.log("error", f"擋下一個不是本機網頁的連線（來源：{ws.headers.get('origin') or '不明'}）")
        # 1008＝WebSocket 的「違反政策」關閉代碼
        await ws.close(code=1008)
        return
    # 先接受連線，才能用 safe_send 把錯誤原因告訴瀏覽器
    await ws.accept()
    # 沒有金鑰：送一則錯誤訊息給瀏覽器（前端收到後會改播備援音樂），然後關閉連線
    if not API_KEY and not FAKE:
        await safe_send(ws, {"type": "error", "code": "no_key",
                             "message": "後端還沒有設定 Gemini API 金鑰，改用備援音樂"})
        await ws.close()
        # return：結束這個函式（這條連線的處理就到此為止）
        return
    # 已經有人在用 Lyria：不排隊，直接告訴瀏覽器「忙碌中」
    if music_lock.locked():
        # 前端收到 busy 會改用預先生成的素材或備援音樂，使用者還是有音樂可以聽
        await safe_send(ws, {"type": "error", "code": "busy", "message": "已經有一個 AI 音樂串流或生成工作在進行"})
        await ws.close()
        return

    # async with music_lock：拿到鎖之後才進入下面的區塊；不管區塊怎麼結束（return、出錯），
    #   離開時都會自動還鎖，不會發生「忘記還鎖、之後沒人能用」的情況。
    async with music_lock:
        # 第一則訊息必須是 {"type": "start", ...}，10 秒內沒收到、斷線或不是 JSON 就直接結束
        try:
            # receive_json：等瀏覽器送來一則訊息，並自動把 JSON 文字轉成 Python 的 dict
            start = await asyncio.wait_for(ws.receive_json(), timeout=10)
        # 一次接住三種錯誤：逾時（10 秒沒動靜）、瀏覽器斷線、內容不是合法 JSON
        except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
            return
        # 收到的不是 dict，或 type 不是 "start"，代表格式不對，關掉連線
        if not isinstance(start, dict) or start.get("type") != "start":
            # 這裡直接 return 也沒關係：async with 會自動把鎖還回去
            await ws.close()
            return
        # [AI Coach 複本] AI Coach 網站把展示密碼存在 Cloudflare 的秘密設定（secret）裡，
        # 由它的 Worker 轉送連線時放進 X-Access-Code 標頭，所以瀏覽器本身不需要知道密碼。
        # 這裡先看 start 訊息裡有沒有 code，沒有就改讀標頭。
        # 「A or B」：A 有值就用 A，A 是 None 或空字串才用 B
        code = start.get("code") or ws.headers.get("x-access-code")
        problem = code_problem(code, client_ip(ws.headers, ws.client.host if ws.client else "?"))
        # 密碼錯、被鎖、或今天用量已滿：把中文原因告訴瀏覽器後結束
        if problem:
            # problem["code"]：取出 dict 裡 code 欄位的值（例如 "bad_code"），前端依代碼決定要顯示什麼
            await safe_send(ws, {"type": "error", "code": problem["code"], "message": problem["hint"]})
            await ws.close()
            return
        # 讀出 start 訊息裡的參數：
        #   client＝是誰連來的（實驗流程／控制台／設定頁）、record＝要不要錄音存進音樂庫、
        #   base_prompt＝基本音樂風格（沒給就從 prompts 清單取第一個，再沒有就用預設風格）
        #   [:20]：用途代號最多 20 字，避免有人塞超長文字進監控紀錄
        client = str(start.get("client") or "experiment")[:20]
        record = bool(start.get("record", True))
        #   這行的 or 有兩層意思：prompt 去空白、截到 300 字後如果是空字串，才改用 clean_prompts 的第一個
        base_prompt = str(start.get("prompt") or "").strip()[:300] or clean_prompts(start.get("prompts"))[0]["text"]
        # steer＝閉環音樂控制的設定（放鬆／專注的提示詞、Δf 範圍等，見 music_control.py）
        # fixed＝整段音樂都不會變的設定（速度 bpm、調性 scale）
        steer = mc.Steer.from_request(start.get("steer"), start.get("config"))
        fixed = mc.fixed_config(start.get("config"))
        # a0＝起始「喚醒度」（0＝最放鬆、1＝最專注）：
        #   有給 Δf 就由 Δf 換算；否則用直接給的 arousal（夾在 0～1），格式錯誤就用 0.4
        #   0.4 的理由：稍微偏放鬆，面試剛開始時先讓人平靜下來（和 Steerer 的預設值一致）
        try:
            a0 = mc.arousal_from_df(start["df"], steer) if start.get("df") is not None else mc.clamp(float(start.get("arousal", 0.4)), 0, 1)
        except (TypeError, ValueError):
            a0 = 0.4
        # 依起始喚醒度算出第一組提示詞（含權重）與完整生成設定
        #   這組參數會在 open_lyria 連線時一起送出，所以音樂一開始就是對的風格，不用連上後再改
        prompts, config = mc.params_for(a0, base_prompt, steer, fixed)

        # 在監控裡登記「開始一個新串流」，並記下速度與調性
        #   st 和 monitor.stream 是同一個 dict，改 st 等於直接改監控裡的資料
        st = monitor.start_stream(client, record, steer.enabled)
        # fixed.get("scale", "由模型決定")：沒有指定調性時顯示「由模型決定」
        st["bpm"], st["scale"] = fixed["bpm"], fixed.get("scale", "由模型決定")
        # CLIENT_NAMES.get(client, client)：查得到就顯示中文名稱，查不到就直接顯示原本的代號
        monitor.log("connect", f"瀏覽器連線（{CLIENT_NAMES.get(client, client)}）：速度 {fixed['bpm']} BPM、調性 {st['scale']}、"
                               f"閉環音樂{'開啟' if steer.enabled else '關閉'}、起始喚醒度 {a0:.2f}")
        # 連上 Lyria；連不上就把翻譯好的中文錯誤送給瀏覽器、清掉監控裡的串流，然後結束
        try:
            session, version, close = await open_lyria(prompts, config)
        except Exception as e:  # noqa: BLE001
            # fail() 會翻譯錯誤並寫進監控紀錄，回傳 {"ok": False, "code": ..., "hint": ...}
            r = fail(e)
            # 瀏覽器收到 type="error" 後，會顯示 message 並改播備援音樂
            await safe_send(ws, {"type": "error", "code": r["code"], "message": r["hint"]})
            await ws.close()
            # 剛剛 start_stream 登記的串流要清掉，不然控制台會一直顯示「有串流在跑」
            monitor.end_stream()
            return
        # 連線成功：記下用了哪個 API 版本、以及連上的時間
        st["api_version"] = version
        st["connected_at"] = time.time()
        monitor.log("connect", f"已連上 Lyria RealTime（{'測試音源，不是真的 AI' if FAKE else 'API ' + version}），開始生成音樂")

        # 載入 Google 套件的型別（relay 送新提示詞／設定給 Lyria 時要用）
        #   放在函式裡面才 import：和 open_lyria 一樣，讓沒有安裝或沒用到 Google 套件時，後端也能啟動
        from google.genai import types
        try:
            # 告訴瀏覽器「準備好了」，接著進入 relay() 開始轉送音樂，直到結束才回來
            #   ready 訊息附上模型名稱、API 版本、速度與調性，讓瀏覽器畫面可以顯示目前用的設定
            await ws.send_json({"type": "ready", "model": "fake-test-tone" if FAKE else MODEL, "apiVersion": version,
                                "bpm": fixed["bpm"], "scale": fixed.get("scale")})
            # relay 會一直執行到串流結束；回傳值是錄音存檔的檔名（沒存就是 None）
            saved = await relay(ws, session, types, steer, base_prompt, fixed, a0, record, client)
            # 有存檔就告訴瀏覽器檔名（瀏覽器之後可以從音樂庫播放它）
            if saved:
                await safe_send(ws, {"type": "saved", "file": saved})
        # 瀏覽器自己關掉連線（例如使用者離開頁面）是正常情況，不算錯誤
        except WebSocketDisconnect:
            pass
        except Exception as e:  # noqa: BLE001 — 播放途中出錯：告訴瀏覽器，讓它改用備援音樂
            # 用 safe_send 而不是 ws.send_json：這時瀏覽器可能已經斷線，送不出去也不要再出錯
            r = fail(e)
            await safe_send(ws, {"type": "error", "code": r["code"], "message": r["hint"]})
        # try / except / finally：finally 區塊「無論如何」都會執行（成功、出錯、甚至中途 return 都會）
        finally:
            # 不論正常結束、瀏覽器斷線或出錯，都一定要停止 Lyria 並關閉連線（避免繼續計費）
            await safe_stop(session)
            await close()
            # 在清掉串流資料之前，先把這次的總量記下來
            if monitor.stream:
                # 1048576 = 1024 × 1024，把位元組換算成 MB
                monitor.log("connect", f"串流結束：共 {monitor.stream['audio_sec']:.0f} 秒音樂、"
                                       f"{monitor.stream['bytes'] / 1048576:.1f} MB")
            monitor.end_stream()
            # 最後關閉和瀏覽器的連線；如果瀏覽器早就斷了，close 會出錯，忽略即可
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
#   誰呼叫：music_ws()，在連上 Lyria、送出 ready 之後。
#   為什麼要「同時」跑兩件事：音樂要不停地送，但閉環指令隨時可能進來；
#   如果只用一個迴圈，等指令時音樂就會斷掉，等音樂時指令又會被延誤。
async def relay(ws: WebSocket, session, types, steer, base_prompt, fixed, a0, record, client) -> str | None:
    """同時做兩件事：把 Lyria 的音訊轉給瀏覽器、把瀏覽器的閉環指令換算後送給 Lyria"""
    # 錄音機要等收到第一段聲音、知道格式後才建立，所以先放 None
    recorder = None
    # 記下開始時間，用來檢查是否超過 15 分鐘上限
    t0 = time.monotonic()

    # on_apply：Steerer 每真的送出一步新參數給 Lyria 時會呼叫它，
    #   把目前狀態（snap＝快照）更新到監控，並通知瀏覽器（type＝"steer"）
    #   這是「回呼函式 callback」：我們把它交給 Steerer，由 Steerer 在適當時機回頭呼叫。
    #   輸入：snap＝Steerer.snapshot() 的結果；回傳：無。
    async def on_apply(snap):
        # 更新監控裡「目前閉環參數」，控制台就能即時看到喚醒度、權重的變化
        if monitor.stream:
            monitor.stream["steer"] = snap
        # {"type": "steer", **snap}：在快照的欄位前面加上 type，讓瀏覽器知道這是哪種訊息
        await safe_send(ws, {"type": "steer", **snap})

    # steerer：閉環音樂的「方向盤」（定義在 music_control.py）。收到新目標喚醒度後，
    #   會分成很多小步慢慢改變 Lyria 的提示詞權重、密度、明亮度，讓音樂不會突然跳變
    #   log=monitor.log：把「記錄事件的函式」本身傳進去（沒有括號），Steerer 就能寫監控紀錄
    steerer = mc.Steerer(session=session, types=types, base_prompt=base_prompt, steer=steer, fixed=fixed,
                         a=a0, log=monitor.log, on_apply=on_apply)
    # 一開始先把起始狀態告訴監控與瀏覽器
    #   if monitor.stream：防呆，確認目前真的有登記串流（正常情況一定有）
    if monitor.stream:
        monitor.stream["steer"] = steerer.snapshot()
    # 起始參數在連線時已經送給 Lyria 了，這裡只是「告知」，不會再送一次給 Lyria
    await safe_send(ws, {"type": "steer", **steerer.snapshot()})

    # pump：Lyria → 瀏覽器的聲音搬運工。
    #   每收到一段聲音：第一次先告訴瀏覽器聲音格式（並開始錄音）→ 把聲音原封不動傳給瀏覽器
    #   → 累計秒數與用量 → 寫進錄音檔。
    #   遇到「每日上限用完」或「串流超過 15 分鐘」就自己結束。
    #   輸入：無（直接使用外層 relay 的 ws、session 等變數）；回傳：無，結束就代表串流該停了。
    async def pump():
        # nonlocal：要修改的是外層 relay() 的 recorder 變數，而不是新建一個
        #   （和 global 很像，但 global 指檔案最外層的變數，nonlocal 指「外面一層函式」的變數）
        nonlocal recorder
        # sent_format：是否已經告訴瀏覽器聲音格式了（只需要在第一段聲音時告訴一次）
        sent_format = False
        # 在收到真正的格式之前先用預設值
        rate, ch = 48000, 2
        # 下一次在監控記「已轉送幾秒」的時間點（每 30 秒記一次）
        next_log = 30.0
        # 不斷接收 Lyria 的訊息，直到 Lyria 結束連線、或下面的 return 主動離開
        async for message in session.receive():
            # Lyria 的安全過濾器認為某個提示詞不適當時，會回報被擋下的內容
            if message.filtered_prompt:
                # 記到監控（截到 200 字）並告訴瀏覽器（截到 300 字），讓使用者知道要換一個提示詞
                # 注意：被擋下的訊息也可能同時帶有聲音，所以這裡不用 continue，下面照常處理
                monitor.log("error", f"Lyria 的安全過濾擋下了提示詞：{str(message.filtered_prompt)[:200]}")
                await safe_send(ws, {"type": "filtered", "text": str(message.filtered_prompt)[:300]})
            content = message.server_content
            # 這則訊息沒有聲音（例如只是狀態通知）就跳過，等下一則
            if not content or not content.audio_chunks:
                continue
            # 一則訊息可能有好幾段聲音，一段一段處理
            for chunk in content.audio_chunks:
                # 空的聲音段跳過
                if not chunk.data:
                    continue
                # 第一段聲音：先告訴瀏覽器格式，瀏覽器才知道要怎麼播放這些原始位元組
                if not sent_format:
                    rate, ch = parse_format(getattr(chunk, "mime_type", None))
                    await ws.send_json({"type": "format", "rate": rate, "channels": ch})
                    # 需要錄音才建立錄音機；說明檔裡另外記下「閉環音樂有沒有開」
                    if record:
                        recorder = WavRecorder(base_prompt, {**fixed, "steer": steer.enabled}, rate, ch, kind=client)
                    sent_format = True
                    # 記下「從瀏覽器連線到聽到第一個聲音」花了幾毫秒（反映使用者要等多久才有音樂）
                    #   monitor.stream 是 None 時顯示 "?"，避免讀 None['t0'] 而出錯
                    monitor.log("audio", f"收到第一段音樂：從瀏覽器連線算起 {round((time.time() - monitor.stream['t0']) * 1000) if monitor.stream else '?'} 毫秒")
                # 以二進位方式把這段 PCM 聲音傳給瀏覽器播放
                #   send_bytes 送原始位元組（不像 send_json 要轉成文字），聲音資料又大又多，這樣最省流量
                #   瀏覽器靠「收到的是文字還是二進位」分辨這是控制訊息還是聲音
                await ws.send_bytes(chunk.data)
                # 這段聲音有幾秒＝位元組數 ÷（每取樣 2 位元組 × 聲道數 × 每秒取樣數）
                #   例：19200 位元組 ÷（2 × 2 × 48000）= 0.1 秒
                sec = len(chunk.data) / (2 * ch * rate)
                # 更新監控統計、累加今日用量、寫進錄音檔
                monitor.on_audio(len(chunk.data), sec)
                add_usage(sec)
                if recorder:
                    recorder.write(chunk.data)
            # 每處理完一則訊息就檢查一次：雲端模式下今日用量滿了就停止（return 讓 pump 結束）
            if CLOUD and usage_today() >= DAILY_LIMIT_SEC:
                monitor.log("system", f"今天的 AI 音樂已達上限 {DAILY_LIMIT_SEC / 60:.0f} 分鐘，自動停止")
                # pump 結束 → relay 的 asyncio.wait 會醒來 → 開始收尾、關閉 Lyria
                return
            # 每累積 30 秒音樂記一筆進度（不是每段都記，否則紀錄會被洗版）
            if monitor.stream and monitor.stream["audio_sec"] >= next_log:
                monitor.log("audio", f"已轉送 {monitor.stream['audio_sec']:.0f} 秒音樂（{monitor.stream['bytes'] / 1048576:.1f} MB）")
                next_log += 30
            # 從 relay 開始算已經超過 15 分鐘（900 秒）就自動停止
            if time.monotonic() - t0 > MAX_SESSION_SEC:
                monitor.log("system", "串流超過 15 分鐘，自動停止（避免忘記關掉一直計費）")
                return

    # control：瀏覽器 → Lyria 的指令處理員。一直等瀏覽器送來 JSON 指令，依 type 分別處理：
    #   "loop"    ：閉環指令（每 5 秒一次，含 Δf、心率、模式），交給 steerer 在 ramp 秒內平順過渡（預設 10 秒）
    #   "arousal" ：控制台直接指定喚醒度，在 ramp 秒內過渡（預設 4 秒）
    #   "prompts" ：直接換一組提示詞（先消毒）
    #   "config"  ：直接改部分設定（和目前設定合併成完整設定再送出）
    #   "stop"    ：結束串流
    #   這就是 AI 臨場教練「依心率調整音樂」的入口：面試頁量到心率 → 算出 Δf → 每 5 秒送一則 loop 到這裡。
    #   輸入：無（使用外層的 ws、session、steerer）；回傳：無。
    async def control():
        # while True：無限迴圈，一直等下一則指令；直到收到 stop（return）或瀏覽器斷線（丟出錯誤）才離開
        while True:
            # 等瀏覽器送來下一則 JSON；瀏覽器斷線時這裡會丟出 WebSocketDisconnect，control 任務就結束
            msg = await ws.receive_json()
            # 不是 dict 的訊息看不懂，忽略
            if not isinstance(msg, dict):
                continue
            kind = msg.get("type")
            # 依訊息種類分別處理（if / elif 依序比對，只會執行第一個符合的）
            if kind == "loop":
                # steerer.command 不是 async，馬上就回傳；真正的漸變在背景慢慢做，所以這裡不會卡住
                steerer.command(df=msg.get("df"), ramp=msg.get("ramp", 10), hr=msg.get("hr"), mode=msg.get("mode"))
            elif kind == "arousal":
                # 控制台手動測試用，過渡較快（4 秒），讓人比較快聽到差別
                steerer.command(arousal=msg.get("value"), ramp=msg.get("ramp", 4), mode="manual")
            elif kind == "prompts":
                # 先用 clean_prompts 消毒，再轉成 Google 的 WeightedPrompt 物件送出
                await session.set_weighted_prompts(prompts=[types.WeightedPrompt(**p) for p in clean_prompts(msg.get("prompts"))])
            elif kind == "config":
                # 兩個 ** 攤開合併：先放目前的完整設定，再用新送來的欄位覆蓋（後面的會蓋掉前面同名的）
                cfg = {**steerer.config, **clean_config(msg.get("config"))}   # 一定要送完整設定
                await session.set_music_generation_config(config=types.LiveMusicGenerationConfig(**cfg))
            elif kind == "stop":
                # 使用者按停止：結束 control 任務，relay 就會開始收尾
                return

    # 把 pump 與 control 變成兩個同時進行的任務，等「其中任何一個」結束（FIRST_COMPLETED）
    #   「同時」的意思：兩個任務輪流執行，誰在 await 等待時，就換另一個做事（不是真的兩顆 CPU 同時跑）
    #   asyncio.create_task(pump())：pump() 只是「準備好要做的工作」，create_task 才讓它開始在背景跑
    tasks = [asyncio.create_task(pump()), asyncio.create_task(control())]
    try:
        # asyncio.wait 回傳兩組：done（已結束的任務）和 pending（還在跑的）；用不到的那組習慣用 _ 接住
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        # 先結束的任務如果是因為錯誤而結束，就把錯誤往外丟（瀏覽器斷線不算錯誤）
        for t in done:
            # t.exception()：任務如果是出錯結束，回傳那個錯誤；正常結束回傳 None
            exc = t.exception()
            if exc and not isinstance(exc, WebSocketDisconnect):
                # 往外丟給 music_ws，它的 except 會翻譯錯誤並告訴瀏覽器
                raise exc
    finally:
        # 收尾：停止 steerer 的漸變、取消還在跑的任務、結束錄音並存檔
        steerer.close()
        # 另一個還沒結束的任務也要取消（例如 control 收到 stop 了，pump 還在收音樂）；
        # 對已經結束的任務呼叫 cancel() 不會有任何影響，所以兩個都 cancel 最簡單
        for t in tasks:
            t.cancel()
        # 有錄音就結束錄音，close() 會回傳存檔的檔名（太短沒存則回傳 None）
        if recorder:
            saved = recorder.close()
            recorder = None
        else:
            saved = None
    # finally 執行完之後才會走到這裡（如果上面 raise 了錯誤，就不會走到這行，錯誤會往外傳）
    return saved


# ------------------------------------------------------------
# 5. 預先生成 AI 音樂素材（放鬆版＋專注版）
#    - 用同一個基本風格、同一個速度與調性，各錄一段（喚醒度 0 與 1）
#    - 頭尾交叉淡化，做成可以無縫循環
#    - 實驗時瀏覽器依閉環的喚醒度把兩段交叉淡化 → 不需要網路也有「閉環音樂」
# ------------------------------------------------------------
# JobCancelled：自訂的錯誤類型。使用者按「取消」時，生成迴圈丟出它，就能一路跳到取消的處理程式
#   class JobCancelled(Exception)：括號裡的 Exception 表示「繼承」Python 內建的錯誤類別，
#   所以它可以被 raise 丟出、被 except 接住。內容只寫 pass，因為不需要額外的功能，只要「名字不同」就好。
#   為什麼要自訂：這樣 stems_job 可以用 except JobCancelled 把「使用者取消」和「真正的錯誤」分開處理。
class JobCancelled(Exception):
    pass


# POST /api/music/stems：開始在背景預先生成一組 AI 音樂素材（放鬆版＋專注版）。
#   輸入（JSON）：seconds＝每段長度（限制 30～240 秒，預設 120）、prompt＝基本風格、
#                 steer＝放鬆／專注提示詞設定、config＝速度與調性、code＝展示密碼（雲端才需要）
#   輸出：馬上回傳 {"ok": True, "seconds": 秒數}；真正的生成在背景進行，進度從 /api/monitor 查看
#   誰呼叫：控制台網頁的「預先生成素材」按鈕。
#   注意：這個網址和上面的 GET /api/music/stems 一樣，但方法不同（POST），FastAPI 會分開處理。
#   為什麼放背景：生成 2 段各 2 分鐘的音樂要好幾分鐘，瀏覽器的請求等不了那麼久（會逾時）。
@app.post("/api/music/stems")
async def start_stems(request: Request):
    guard(request)
    # 下面的檢查順序和連線測試一樣：金鑰 → 展示密碼與用量 → 是否忙碌
    if not API_KEY and not FAKE:
        return {"ok": False, "code": "no_key", "hint": "還沒有設定金鑰：請先完成第 2 步。"}
    try:
        body = await request.json()
    except ValueError:
        body = {}
    # 生成素材也會用到 Lyria（花錢），所以同樣要檢查展示密碼與每日用量
    problem = code_problem(body.get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    if problem:
        return {"ok": False, **problem}
    # 有人正在串流或生成：不排隊，直接回忙碌
    if music_lock.locked():
        return {"ok": False, "code": "busy", "hint": "後端正在播放或生成 AI 音樂，請先停止。"}
    # 以下讀取並整理瀏覽器送來的參數（每個都有預設值，瀏覽器什麼都不送也能生成）
    # 每段長度限制在 30～240 秒：太短循環時容易聽出重複，太長生成太久又花錢
    #   float(...) 先轉小數才能夾範圍，最後 int(...) 轉成整數秒（小數部分直接捨去）
    seconds = int(mc.clamp(float(body.get("seconds") or 120), 30, 240))
    # 沒給基本風格就用預設的平靜環境音樂
    base_prompt = str(body.get("prompt") or "").strip()[:300] or mc.DEFAULT_PROMPT
    #   這裡沒有傳 config 給 from_request，因為素材一定開閉環，用不到「閉環關閉時的固定密度/明亮度」
    steer = mc.Steer.from_request(body.get("steer"))
    # 素材一定要用放鬆／專注兩種提示詞來做，所以強制開啟
    steer.enabled = True
    # 固定設定（BPM、調性）：放鬆版和專注版必須用同一組，交叉淡化時兩段的節奏和調性才對得上
    fixed = mc.fixed_config(body.get("config"))
    # 這裡不用 async with，而是手動 acquire()：因為鎖要一直拿到「背景工作結束」才還，
    #   而這個函式馬上就會 return；async with 會在 return 時就把鎖還掉，那就保護不到背景工作了。
    await music_lock.acquire()           # 先拿鎖再開始背景工作，避免同時有人開串流
    # create_task：把 stems_job 丟到背景執行，這個 API 不用等它做完就能先回應瀏覽器
    # （鎖會在 stems_job 結束時的 finally 裡釋放）
    asyncio.create_task(stems_job(seconds, base_prompt, steer, fixed))
    # 立刻回覆瀏覽器「已經開始了」；之後控制台每秒查 /api/monitor 看進度條
    return {"ok": True, "seconds": seconds}


# POST /api/music/stems/cancel：取消正在進行的素材生成。
#   做法只是在工作狀態上舉一個「cancel」旗子，生成迴圈收到下一則訊息時看到旗子就會停下。
#   輸出：有正在進行的工作就 {"ok": True}，否則 {"ok": False}
#   誰呼叫：控制台網頁的「取消生成」按鈕。
#   為什麼用「舉旗子」而不是直接中斷：讓背景工作自己在安全的時間點停下，才能好好關閉 Lyria 連線、刪掉半套檔案。
@app.post("/api/music/stems/cancel")
async def cancel_stems(request: Request):
    guard(request)
    # 有背景工作、而且狀態是「進行中」才能取消
    if monitor.job and monitor.job.get("state") == "running":
        # monitor.job 和 stems_job 裡的 job 是同一個 dict，所以 stems_job 看得到這個旗子
        monitor.job["cancel"] = True
        return {"ok": True}
    return {"ok": False}


# stems_job：在背景實際生成一組素材的工作。
#   輸入：seconds＝每段長度、base_prompt＝基本風格、steer＝閉環提示詞設定、fixed＝速度與調性
#   流程：對「放鬆版（喚醒度 0）」和「專注版（喚醒度 1）」各做一次：
#         連 Lyria → 收集 (seconds + 4) 秒的聲音 → 關閉連線 → 做成可無縫循環的 WAV 存檔
#         兩段都完成後寫一個 stems-編號.json 說明檔，並清掉太舊的素材組。
#   工作狀態（進度 0～1、目前步驟、錯誤訊息）放在 monitor.job，讓控制台顯示。
#   回傳：無（結果寫在檔案和 monitor.job 裡）。誰呼叫：start_stems() 用 asyncio.create_task 放到背景。
#   重要：start_stems 已經先拿了 music_lock，這個函式最後一定要在 finally 裡把鎖還掉。
async def stems_job(seconds: int, base_prompt: str, steer, fixed: dict):
    # 用目前時間當作這組素材的編號
    set_id = time.strftime("%Y%m%d-%H%M%S")
    # 「job = monitor.job = {...}」：連續賦值，兩個名字指向同一個 dict。
    #   這裡改 job，控制台透過 monitor.job 就看得到最新進度。
    job = monitor.job = {"kind": "stems", "id": set_id, "state": "running", "step": None, "progress": 0.0,
                         "seconds": seconds, "error": None, "started": time.time()}
    monitor.log("job", f"開始預先生成 AI 音樂素材：放鬆版與專注版各 {seconds} 秒（速度 {fixed['bpm']} BPM、調性 {fixed.get('scale', '由模型決定')}）")
    # 已經存好的檔案：{"calm": 檔名, "focus": 檔名}
    files = {}
    # 整個生成過程包在 try 裡：成功、取消、出錯三種結果分別由下面的 except / finally 處理
    try:
        # idx＝第幾段（0 或 1，算整體進度用）；state＝放鬆 calm／專注 focus；a＝喚醒度
        #   enumerate(...)：一邊迴圈一邊自動編號，第一圈 idx=0、第二圈 idx=1
        #   (state, a)：每個元素本身是 ("calm", 0.0) 這樣的 tuple，直接拆成兩個變數
        #   喚醒度 0 = 最放鬆、1 = 最專注，這兩個極端錄好後，中間的狀態由瀏覽器混合兩段得到
        for idx, (state, a) in enumerate((("calm", 0.0), ("focus", 1.0))):
            job["step"] = state
            # 這一段從 30 秒開始，每收 30 秒記一筆進度
            job["next_log"] = 30
            name_zh ="放鬆版" if state == "calm" else "專注版"
            # 用和即時串流同一條公式算出這個喚醒度的提示詞與設定
            prompts, config = mc.params_for(a, base_prompt, steer, fixed)
            # 把提示詞整理成一行簡短文字記到監控，例如「Calm ambient mus… ×1.0、…」
            #   "、".join(...)：用「、」把每一段文字接起來；括號裡是「生成器運算式」，和串列推導式類似
            weights = "、".join(f"{p['text'][:16]}… ×{p['weight']}" for p in prompts)
            monitor.log("job", f"生成{name_zh}：喚醒度 {a:.0f}，提示詞 {weights}；密度 {config['density']}、明亮度 {config['brightness']}")
            # fast_fake=True：測試音源模式時快速產生聲音（不用真的等幾分鐘），方便測試
            session, version, close = await open_lyria(prompts, config, fast_fake=True)
            # 收集到的聲音資料（會一直往後接）
            #   bytearray：「可以修改」的位元組陣列，用 extend 接資料比每次建立新的 bytes 快很多
            pcm = bytearray()
            # need＝總共需要幾個位元組（等收到第一段聲音、知道格式後才算得出來）
            rate, ch, need = 48000, 2, None
            # 內層 try / finally：不管這一段怎麼結束，都要關掉這一段的 Lyria 連線
            try:
                # 和 pump() 一樣一則一則接收 Lyria 的訊息，只是這裡把聲音存起來，不轉給瀏覽器
                async for message in session.receive():
                    # 使用者按了取消 → 丟出 JobCancelled，跳到下面的 except JobCancelled
                    if job.get("cancel"):
                        # raise 會立刻離開迴圈；內層的 finally 會先關閉 Lyria，再跳到外層的 except JobCancelled
                        raise JobCancelled()
                    content = message.server_content
                    # 沒有聲音的訊息跳過
                    if not content or not content.audio_chunks:
                        continue
                    for chunk in content.audio_chunks:
                        if not chunk.data:
                            continue
                        # 第一段聲音：讀出格式，算出總共需要多少位元組
                        if need is None:
                            rate, ch = parse_format(getattr(chunk, "mime_type", None))
                            # 多錄 STEM_FADE_SEC（4）秒，給頭尾交叉淡化用；×2 是因為每個取樣 2 位元組
                            #   例：(120 + 4) 秒 × 48000 × 2 聲道 × 2 位元組 ≈ 2380 萬位元組（約 23 MB）
                            need = (seconds + STEM_FADE_SEC) * rate * ch * 2
                        # 把這段聲音接到 pcm 後面，並把秒數算進今日用量（生成素材也算 Lyria 用量）
                        pcm.extend(chunk.data)
                        add_usage(len(chunk.data) / (rate * ch * 2))
                    # need 不是 None（已知道格式）才能計算進度
                    if need:
                        # 整體進度：兩段各佔一半。例如放鬆版收一半＝(0 + 0.5) / 2 = 0.25
                        #   min(1.0, ...)：最後一段可能多收一點點，用 min 確保這一段的進度不會超過 100%
                        job["progress"] = round((idx + min(1.0, len(pcm) / need)) / 2, 3)
                        # 目前已收到幾秒 = 位元組數 ÷（每秒取樣數 × 聲道數 × 2 位元組）
                        got_sec = len(pcm) / (rate * ch * 2)
                        if got_sec >= job.get("next_log", 30):
                            job["next_log"] = got_sec + 30
                            monitor.log("job", f"{name_zh}：已收到 {got_sec:.0f} / {seconds + STEM_FADE_SEC} 秒")
                        # 收夠了：break 跳出 async for 迴圈，不再接收（接著會在 finally 裡關閉連線）
                        if len(pcm) >= need:
                            break
            finally:
                # 收夠了（或取消、出錯）都要關掉這段的 Lyria 連線
                await safe_stop(session)
                await close()
            # 檔名例如 stem-20261112-153000-calm.wav（符合上面 NAME_RE 的格式，瀏覽器才能下載）
            name = f"stem-{set_id}-{state}.wav"
            # bytes(pcm)：把可修改的 bytearray 轉成一般的 bytes 再交給另一條執行緒，避免兩邊同時改到同一份資料
            # 「執行緒 thread」：同一個程式裡可以同時進行的另一條工作線。
            # asyncio.to_thread：把「做交叉淡化＋寫檔」這種花時間的計算丟到另一條執行緒，
            # 避免卡住整個伺服器（其他請求還能照常回應）
            #   寫法：to_thread(函式, 參數1, 參數2, ...)，got 是 write_loop_wav 回傳的實際秒數
            #   await 會等到另一條執行緒做完才繼續，但等待期間主程式仍然可以回應其他請求
            got = await asyncio.to_thread(write_loop_wav, CACHE / name, bytes(pcm), rate, ch, seconds)
            # 記下已經存好的檔名（如果之後出錯，finally 會用這個清單刪掉半套檔案）
            files[state] = name
            monitor.log("save", f"已存檔 {name}（{got:.0f} 秒，頭尾交叉淡化 {STEM_FADE_SEC} 秒，可無縫循環）")
            # 這一圈結束，回到 for 迴圈做下一段（放鬆版做完接著做專注版）
        # 兩段都完成：寫這組素材的說明檔（兩個檔名、長度、速度、調性、用的提示詞、建立時間、模型）
        #   瀏覽器會讀這個說明檔，用 calm / focus 欄位的檔名去 /api/music/file/... 下載兩段音樂
        meta = {"id": set_id, "calm": files["calm"], "focus": files["focus"], "seconds": seconds,
                "bpm": fixed["bpm"], "scale": fixed.get("scale"), "prompt": base_prompt,
                "calm_prompt": steer.calm, "focus_prompt": steer.focus,
                "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": "fake-test-tone" if FAKE else MODEL}
        # 說明檔最後才寫：list_stem_sets 是靠說明檔找素材的，所以兩個 WAV 都存好之前，這組素材不會被列出來
        (CACHE / f"stems-{set_id}.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
        # 只保留最新 3 組，刪掉更舊的
        prune_stems()
        job["state"], job["progress"] = "done", 1.0
        monitor.log("job", "AI 音樂素材完成！實驗時會用它做閉環交叉淡化（不需要網路）")
    # 使用者取消：不算錯誤，只把狀態改成 cancelled
    except JobCancelled:
        job["state"] = "cancelled"
        monitor.log("job", "已取消生成 AI 音樂素材")
    # 其他任何錯誤（網路斷、金鑰無效…）：翻譯成中文寫進工作狀態與監控紀錄
    #   這裡一定要接住所有錯誤：背景工作出錯時沒有人在 await 它，不接住的話錯誤會被默默吞掉
    except Exception as e:  # noqa: BLE001
        job["state"] = "error"
        # 這裡不用 fail()：fail 是組「回給瀏覽器的回應」，背景工作沒有瀏覽器在等，所以直接翻譯錯誤就好
        code, hint, detail = explain_error(e)
        # 控制台會從 monitor.job["error"] 讀到中文原因並顯示
        job["error"] = hint
        monitor.log("error", f"生成 AI 音樂素材失敗：{hint}", code=code, detail=detail)
    finally:
        # 沒有完整做完（取消或出錯）：把已存好的半套檔案刪掉，避免留下只有一半的素材組
        if job["state"] != "done":
            # files.values()：只取 dict 裡的值（也就是檔名），不要鍵（calm/focus）
            for f in files.values():
                (CACHE / f).unlink(missing_ok=True)
        # 清掉內部用的暫時欄位、記錄結束時間，最後一定要釋放音樂鎖（在 start_stems 拿的）
        #   pop("鍵", None)：刪掉這個欄位；第二個參數 None 表示欄位不存在時也不要報錯
        job.pop("cancel", None)
        job.pop("next_log", None)
        # 記下結束時間；job 本身保留在 monitor.job，控制台還能看到「最近一次」工作的結果
        job["finished"] = time.time()
        # 放在 finally 裡，保證成功、取消、出錯三種情況都會還鎖，否則之後所有人都會一直顯示「忙碌中」
        music_lock.release()


# write_loop_wav：把收集到的聲音做成可無縫循環的 WAV 檔。
#   輸入：path＝存檔位置、pcm＝聲音資料（16-bit）、rate＝取樣率、ch＝聲道數、seconds＝想要的循環長度
#   輸出：實際的循環長度（秒）；錄得比預期短時會變短
#   「等功率交叉淡化」：一邊用 sin 曲線慢慢調大、一邊用 cos 曲線慢慢調小，
#   因為 sin² + cos² = 1，兩段疊在一起時總音量（能量）大致維持不變，不會在交接處忽大忽小。
#   誰呼叫：stems_job()，透過 asyncio.to_thread 在另一條執行緒執行。
#   這是一般函式（不是 async）：裡面是純計算和寫檔，沒有要 await 的東西；放到執行緒才不會卡住伺服器。
#   為什麼會花時間：120 秒立體聲 = 120 × 48000 × 2 ≈ 1150 萬個取樣，用 Python 一個個處理需要一點時間。
def write_loop_wav(path: Path, pcm: bytes, rate: int, ch: int, seconds: int) -> float:
    """
    把錄到的音樂做成「可以無縫循環」的 WAV：
    錄的時候多錄 4 秒，把多出來的尾巴（＝音樂接下去的樣子）用等功率交叉淡化疊回開頭，
    循環播放時，從最後一秒跳回第一秒就像音樂自然繼續一樣。
    """
    # "h"＝有正負號的 16-bit 整數；先把位元組數截成偶數，才能完整轉成一個個取樣
    #   array.array("h")：比一般 list 省記憶體很多的「整數陣列」，每個元素固定佔 2 位元組
    samples = array.array("h")
    #   len(pcm) // 2 * 2：先整數除以 2 再乘 2，奇數會變成小 1 的偶數（例如 7 → 6），丟掉最後落單的半個取樣
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    # frames＝影格數（每個影格含各聲道一個取樣）；fade＝交叉淡化長度（影格數）；loop＝循環長度（影格數）
    #   立體聲的取樣是「左、右、左、右…」交錯排列，所以影格數 = 取樣數 ÷ 聲道數
    frames = len(samples) // ch
    # 秒數 × 每秒影格數 = 影格數。例：4 秒 × 48000 = 192000 個影格
    fade = int(STEM_FADE_SEC * rate)
    loop = int(seconds * rate)
    if frames < loop + fade:                 # 錄得比預期短：縮短循環長度
        # 淡化長度最多佔總長的 1/4，避免太短的錄音大半都在淡化
        fade = min(fade, frames // 4)
        # 剩下的全部當循環主體（主體 + 尾巴 = 全部錄到的長度）
        loop = frames - fade
    # head＝要留下來循環播放的主體；tail＝多錄的尾巴＝主體結尾之後音樂「接下去」的樣子
    #   切片的位置要 × ch，因為 samples 是以「取樣」為單位，而 loop、fade 是以「影格」為單位
    head = samples[: loop * ch]
    tail = samples[loop * ch: (loop + fade) * ch]
    # 把尾巴疊到主體的開頭：開頭一開始幾乎全是尾巴（cos≈1），慢慢變成原本的開頭（sin→1）。
    # 這樣循環時從結尾跳回開頭，聽起來就像音樂自然往下接。
    #   i 從 0 跑到「淡化影格數 × 聲道數 − 1」，也就是淡化區間裡的每一個取樣
    for i in range(fade * ch):
        # w＝0→1 的淡化進度（同一影格的各聲道用同一個值）
        #   i // ch：取樣編號換算成影格編號（立體聲時，第 0、1 個取樣都屬於第 0 個影格）
        w = (i // ch) / fade
        # w × π/2 讓角度從 0 走到 90 度：sin 從 0 → 1（原本開頭漸強）、cos 從 1 → 0（尾巴漸弱）
        v = head[i] * math.sin(w * math.pi / 2) + tail[i] * math.cos(w * math.pi / 2)
        # 限制在 16-bit 能表示的範圍內，避免溢位造成爆音
        #   16-bit 有號整數的範圍是 -32768 ～ 32767（2 的 15 次方 = 32768）
        head[i] = int(max(-32768, min(32767, v)))
    # with ... as wf：「情境管理器」，離開這個區塊時會自動關閉檔案（就算中途出錯也會關）
    with wave.open(str(path), "wb") as wf:
        # 寫入格式：聲道數、每個取樣 2 位元組（16-bit）、取樣率
        wf.setnchannels(ch)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        # tobytes()：把整數陣列轉回原始位元組寫進檔案
        wf.writeframes(head.tobytes())
    # 回傳實際循環長度（秒）= 影格數 ÷ 每秒影格數
    return loop / rate


# ------------------------------------------------------------
# 6. 測試用的假 Lyria（LYRIA_FAKE=1）
# ------------------------------------------------------------
# _get：從 obj 取出 key 欄位，不管 obj 是 dict（用 obj[key]）還是一般物件（用 obj.key）都能用；
#   沒有這個欄位就回傳 None
#   誰呼叫：FakeMusicSession.set_music_generation_config()。
#   為什麼需要：測試模式下 open_lyria 傳的是 dict，但 control() 傳的是 Google 的型別物件，兩種都要能讀。
def _get(obj, key):
    # dict 用 .get(key) 取值
    if isinstance(obj, dict):
        return obj.get(key)
    # 一般物件用 getattr 取屬性；沒有這個屬性時回傳 None
    return getattr(obj, key, None)


# FakeMusicSession：模仿 Lyria 連線物件的「假貨」，提供和真的 session 一樣的方法名稱
#   （set_weighted_prompts、set_music_generation_config、play、pause、stop、receive…），
#   所以其他程式完全不用改就能在測試模式下運作。
#   這種「只要方法名稱一樣就能互相替換」的做法，在 Python 裡叫「鴨子型別」：
#   「走起來像鴨子、叫起來像鴨子，就當它是鴨子」。
#   誰建立：open_lyria()，只在環境變數 LYRIA_FAKE=1 時。用途：沒有金鑰或不想花錢時，也能測試整個流程。
class FakeMusicSession:
    """
    測試用的假 Lyria：不連 Google、不需要金鑰、不計費。
    它會「聽指令」：明亮度越高，和弦上方的泛音越大聲 —— 用來驗證閉環控制真的有改變音樂。
    左右耳頻率相同，不會產生拍頻。
    """

    # 建立假連線。fast＝True 時產生聲音幾乎不等待（生成素材用），否則大約照真實時間的速度
    #   回傳：無；建立時還沒開始播放（playing=False），要等 play() 才會產生聲音。
    def __init__(self, fast: bool = False):
        self.playing = False
        self.fast = fast          # 生成素材時不用等真實時間
        # 起始明亮度 0.4，和 Steer 閉環關閉時的預設值一樣
        self.brightness = 0.4

    # 收到提示詞：只記下來，假音樂不會因此改變
    #   雖然裡面沒有 await，仍然寫成 async def，因為真的 Lyria 這個方法是 async，呼叫的人會用 await 呼叫它
    async def set_weighted_prompts(self, prompts):
        # 存起來只是為了除錯時可以查看，假音樂本身不會用到
        self.prompts = prompts

    # 收到生成設定：只看「明亮度」，用來決定泛音大小
    #   誰呼叫：open_lyria()、Steerer.apply()、control() 收到 config 訊息時。
    async def set_music_generation_config(self, config):
        b = _get(config, "brightness")
        # 設定裡有明亮度才更新（有些設定可能沒帶這個欄位）
        if b is not None:
            self.brightness = float(b)

    # play／pause／stop：開始或停止產生聲音（只是切換 playing 旗子）
    #   receive() 的 while 迴圈每一圈都會檢查 playing，變成 False 就停止產生
    async def play(self):
        # 設成 True 之後，receive() 才會開始產生聲音
        self.playing = True

    # pause：暫停產生聲音（和 stop 在假連線裡效果一樣）；目前這個後端沒有呼叫它，保留是為了和真的 Lyria 一致
    async def pause(self):
        self.playing = False

    # reset_context：真的 Lyria 用來「重新開始作曲」；假的不需要做任何事
    #   pass：Python 規定函式至少要有一行程式，什麼都不做時就寫 pass
    async def reset_context(self):
        pass

    # stop：停止產生聲音。誰呼叫：safe_stop()，在串流、連線測試、生成素材結束時
    async def stop(self):
        self.playing = False

    # receive：非同步產生器（async generator），每次 yield 一則「和 Lyria 格式一樣」的訊息，
    #   裡面放 0.5 秒的立體聲 16-bit 聲音，直到 playing 變成 False 為止。
    #   「產生器 generator」：函式裡有 yield，就不是一次回傳全部結果，而是「要一個、給一個」。
    #   呼叫的人用 async for message in session.receive() 一則一則取用，正好和真的 Lyria 用法一樣。
    #   誰呼叫：first_audio()、relay() 的 pump()、stems_job()。
    async def receive(self):
        # SimpleNamespace：可以隨手加欄位的簡單物件，用來假裝成 Lyria 回傳的訊息物件
        from types import SimpleNamespace
        # 注意：這裡的 types 是 Python 內建模組，和 Google 套件的 types 是不同的東西

        # n＝每段的取樣數：24000 ÷ 48000 = 0.5 秒
        rate, n = 48000, 24000
        # 四個和弦（每個和弦三個音的頻率，單位 Hz），輪流播放
        #   例如第一個 (220, 261.63, 329.63) 是 A、C、E 三個音，也就是 A 小調和弦（Am）
        chords = [(220.0, 261.63, 329.63), (174.61, 220.0, 261.63), (196.0, 246.94, 293.66), (164.81, 207.65, 246.94)]
        # k＝已經產生到第幾段
        k = 0
        # 先算好 2π 存起來，下面的迴圈要算幾十萬次，不用每次重算
        two_pi = 2 * math.pi
        # 只要還在播放就一直產生下一段；stop() 把 playing 設成 False 後，下一圈就會離開迴圈、產生器結束
        while self.playing:
            #   k // 8：每 8 段（8 × 0.5 秒 = 4 秒）加 1；% len(chords)：除以 4 取餘數，讓編號在 0～3 之間循環
            freqs = chords[(k // 8) % len(chords)]          # 每 4 秒換一個和弦
            hb = self.brightness                            # 泛音（高八度）的大小 = 明亮度
            # norm：音量縮放係數，讓三個音加上泛音後的總和不會超出 16-bit 的範圍
            #   每個 sin 最大是 1，3 個音 × (1 + 泛音 hb) 是理論最大值，除掉後再乘 6000，
            #   最大音量約 6000（遠小於 32767），聽起來不會太大聲也不會爆音
            norm = 6000 / (len(freqs) * (1 + hb))
            # 這一段的聲音資料，16-bit 整數陣列
            buf = array.array("h")
            for i in range(n):
                # t＝這個取樣的時間點（秒）
                #   用「從頭開始的總取樣編號 k × n + i」來算，段與段之間的波形才會接得剛好，不會有喀喀聲
                t = (k * n + i) / rate
                # v：這個時間點所有音疊加起來的值，從 0 開始累加
                v = 0.0
                # 每個音＝基本頻率的正弦波 ＋ 兩倍頻率（高八度）的正弦波 × 明亮度
                #   正弦波公式 sin(2π × 頻率 × 時間)：頻率越高，波形震動越快，聽起來音越高
                for f in freqs:
                    v += math.sin(two_pi * f * t) + hb * math.sin(two_pi * 2 * f * t)
                # 縮放後轉成整數（16-bit 只能存整數）
                s = int(v * norm)
                # 立體聲的資料格式是「左、右、左、右…」交錯，所以每個時間點要放兩次
                buf.append(s)   # 左
                buf.append(s)   # 右（同頻）
            # 組出和 Lyria 一樣結構的假訊息：message.server_content.audio_chunks[0].data / mime_type
            chunk = SimpleNamespace(data=buf.tobytes(), mime_type=f"audio/l16;rate={rate};channels=2")
            # yield：把這則訊息交給呼叫的人，函式在這裡「暫停」，等對方要下一則時再從這裡繼續
            #   filtered_prompt=None：假音樂不會有提示詞被安全過濾擋下
            yield SimpleNamespace(filtered_prompt=None, server_content=SimpleNamespace(audio_chunks=[chunk]))
            # 下一段：k 加 1，時間 t 就會接著這一段繼續往後算
            k += 1
            # 每段 0.5 秒的聲音大約等 0.45 秒再產生下一段，接近即時播放的速度（fast 模式只等 0.01 秒）
            await asyncio.sleep(0.01 if self.fast else 0.45)


# ------------------------------------------------------------
# 7. 網站本體（放在最後：上面的 /api 與 /ws 優先）
# ------------------------------------------------------------
# SafeStatic：在 FastAPI 內建的 StaticFiles（提供靜態檔案）上多加一道安全檢查。
#   class SafeStatic(StaticFiles)：「繼承」StaticFiles，原本的功能全部保留，只改寫 get_response 這一個方法。
#   誰使用：檔案最後的 app.mount("/", ...)。
#   「靜態檔案」：HTML、JS、CSS、圖片這類不用經過計算、直接把檔案內容送出去的東西。
class SafeStatic(StaticFiles):
    """提供網站檔案，但不讓瀏覽器讀到後端資料夾（裡面有 API 金鑰）與隱藏檔"""

    # 不准瀏覽器讀取的最上層資料夾名稱
    #   這是「類別屬性」：寫在 class 裡、方法外面，所有 SafeStatic 物件共用，用 self.BLOCKED 讀取
    #   擋 server 的原因：裡面有 .env（金鑰）、Python 原始碼、錄音檔，不應該被直接下載
    BLOCKED = ("server", "backend")

    # get_response：每次瀏覽器要一個檔案時呼叫。
    #   輸入：path＝要求的檔案路徑、scope＝請求資訊；輸出：檔案的回應
    #   路徑第一層是 server／backend，或任何一層以「.」開頭（例如 .env、.git）→ 一律回 404 假裝不存在
    #   為什麼回 404 而不是 403：404 讓壞人連「這個檔案存在」都不知道。
    async def get_response(self, path, scope):
        # Path(path).parts：把路徑拆成一層一層，例如 "server/.env" → ("server", ".env")
        # 串列推導式過濾掉空字串和 "."（代表目前資料夾，沒有意義）
        parts = [p for p in Path(path).parts if p not in ("", ".")]
        # parts and (...)：先確認 parts 不是空的（首頁 "/" 時是空的），才去看 parts[0]，避免索引錯誤
        if parts and (parts[0] in self.BLOCKED or any(p.startswith(".") for p in parts)):
            # 例如 /server/.env、/.git/config 都會在這裡被擋下
            raise HTTPException(status_code=404)
        # super()：呼叫「父類別」StaticFiles 原本的 get_response，讓它照常去讀檔案
        response = await super().get_response(path, scope)
        # no-cache：要瀏覽器每次都向伺服器確認有沒有新版，改了網站不會卡在舊檔案
        #   （no-cache 不是「不存」，而是「存了也要先問伺服器」，檔案沒變時伺服器會回 304，仍然很快）
        response.headers["Cache-Control"] = "no-cache"
        return response


# 把整個網站資料夾掛在網址「/」底下；html=True 代表打開資料夾網址時自動回傳 index.html。
# 一定要放在檔案最後，前面定義的 /api 與 /ws 網址才會優先比對到。
#   mount（掛載）：把一整個「子應用程式」接在某個網址底下；這裡接在「/」，所以其他沒對到的網址都交給它。
#   directory=str(ROOT)：網站檔案的資料夾（server 的上一層）；name="site" 只是取個名字方便辨識。
app.mount("/", SafeStatic(directory=str(ROOT), html=True), name="site")
