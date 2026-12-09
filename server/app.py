# [AI Coach copy] Copied from the teammate's project (rppg-binaural, server/app.py).
# Only change: /ws/music also accepts the access code from the X-Access-Code header (added by worker/index.js).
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

from __future__ import annotations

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

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

import music_control as mc
from monitor import Monitor

# Google 套件每次連線都會印「實驗性功能」的提醒，我們已經知道了，不要洗版
warnings.filterwarnings("ignore", message="Realtime music generation is experimental")

VERSION = "2026-11-12"
HERE = Path(__file__).resolve().parent          # rPPG-Binaural/server
ROOT = HERE.parent                              # rPPG-Binaural（網站本體）
CACHE = HERE / "music_cache"                    # 音樂庫與 AI 音樂素材
CACHE.mkdir(exist_ok=True)
ENV_FILE = HERE / ".env"

load_dotenv(ENV_FILE)
API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL = os.getenv("LYRIA_MODEL", "models/lyria-realtime-exp").strip()
# 官方範例用 v1beta；舊範例出現過 v1alpha。先試 v1beta，連不上再試 v1alpha
API_VERSIONS = [v.strip() for v in os.getenv("LYRIA_API_VERSION", "v1beta,v1alpha").split(",") if v.strip()]
FAKE = os.getenv("LYRIA_FAKE", "") == "1"   # 測試用：不連 Google，由後端產生測試和弦（不需要金鑰、不計費）
MAX_LIBRARY = 30          # 音樂庫最多保留幾首（超過就刪最舊的）
MIN_SAVE_SEC = 20         # 少於 20 秒的錄音不存
MAX_SESSION_SEC = 15 * 60 # 單次串流最長 15 分鐘（避免忘記關掉一直計費）
STEM_SETS_KEEP = 3        # AI 音樂素材最多保留 3 組
STEM_FADE_SEC = 4         # 素材頭尾交叉淡化 4 秒，做成可以無縫循環
EXTRA_ORIGINS = [o.strip().rstrip("/") for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()]
LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}

# ---------- 雲端模式（部署到 Render 時開啟）----------
# 在自己電腦上：只有本機網頁能用，金鑰可以在控制台貼上。
# 在雲端：任何人都連得到這台主機，所以要多三道鎖：
#   1. 只接受 ALLOWED_ORIGINS 列出的網站（你的 Vercel 網址）
#   2. 要開 AI 串流、連線測試、生成素材，必須附上「展示密碼」ACCESS_CODE（沒設定就一律拒絕）
#   3. 每天最多生成 DAILY_LIMIT_MIN 分鐘的 AI 音樂（避免被濫用、控制費用）
#   金鑰只能在 Render 的 Environment 設定，網頁不能改。
CLOUD = os.getenv("CLOUD_MODE", "") == "1" or bool(os.getenv("RENDER"))   # Render 會自動設定 RENDER=true
def norm_code(s) -> bytes:
    """展示密碼統一格式再比對：全形字→半形（中文輸入法常打出全形英數）、去掉前後空白與引號"""
    s = unicodedata.normalize("NFKC", str(s or "")).strip().strip('"\'').strip()
    return s.encode("utf-8")   # 轉成位元組：中文密碼也能用 compare_digest 比對


ACCESS_CODE = norm_code(os.getenv("ACCESS_CODE", ""))
DAILY_LIMIT_SEC = float(os.getenv("DAILY_LIMIT_MIN", "60")) * 60
usage = {"day": "", "sec": 0.0}           # 今天已經生成幾秒 AI 音樂（主機重開會歸零）
failed_codes: dict[str, list[float]] = {}   # 密碼打錯的紀錄（每個 IP），擋暴力猜密碼
CLIENT_NAMES = {"experiment": "實驗流程", "console": "控制台試玩", "preview": "設定頁試聽"}

# Windows 有時把 .js 登錄成 text/plain，瀏覽器就不肯當成模組執行，這裡統一指定
for ext, mime in {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
                  ".task": "application/octet-stream", ".onnx": "application/octet-stream", ".json": "application/json", ".css": "text/css",
                  ".md": "text/plain"}.items():
    mimetypes.add_type(mime, ext)

app = FastAPI(title="rPPG Binaural Backend", version=VERSION)
app.add_middleware(
    CORSMiddleware,
    # 只允許本機的網頁呼叫（之後若部署到雲端，在 .env 的 ALLOWED_ORIGINS 加上網站網址）
    allow_origins=["http://localhost:8765", "http://127.0.0.1:8765"] + EXTRA_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

monitor = Monitor()
music_lock = asyncio.Lock()   # 同時只允許一個 AI 音樂串流或生成工作（控制費用）
monitor.log("system", f"後端啟動（版本 {VERSION}）；金鑰{'已設定' if API_KEY else '尚未設定'}；"
                      f"{'測試音源模式（不連 Google）' if FAKE else '模型 ' + MODEL}"
                      f"{f'；雲端模式（允許網站 {len(EXTRA_ORIGINS)} 個、每日上限 {DAILY_LIMIT_SEC / 60:.0f} 分鐘、展示密碼' + ('已設定' if ACCESS_CODE else '未設定→不開放 AI') + '）' if CLOUD else ''}")


# ------------------------------------------------------------
# 0. 安全檢查：只接受「這台電腦上的網頁」
#    - Host 一定要是 localhost／127.0.0.1（擋掉 DNS rebinding 攻擊）
#    - 會花錢或改設定的請求（POST、WebSocket）還要檢查 Origin：
#      別的網站就算知道網址，也不能偷用你的金鑰
# ------------------------------------------------------------
def _host_name(host: str) -> str:
    host = (host or "").lower()
    if host.startswith("["):
        return host[: host.find("]") + 1]
    return host.split(":")[0]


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


def guard(request: Request, require_origin: bool = True):
    if not request_ok(request.headers, require_origin):
        raise HTTPException(status_code=403, detail="只接受本機或指定網站的請求")


def client_ip(headers, fallback: str = "?") -> str:
    fwd = headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() if fwd else fallback


def code_problem(code, ip: str) -> dict | None:
    """雲端模式檢查展示密碼與每日用量。沒問題回傳 None，有問題回傳錯誤內容。"""
    if not CLOUD:
        return None
    now = time.time()
    recent = [t for t in failed_codes.get(ip, []) if now - t < 3600]
    failed_codes[ip] = recent
    if len(recent) >= 10:
        return {"code": "locked", "hint": "密碼錯太多次，請一小時後再試。"}
    if not ACCESS_CODE:
        return {"code": "no_code_set", "hint": "雲端後端還沒設定展示密碼（ACCESS_CODE），為了安全不開放 AI 音樂。"}
    if not hmac.compare_digest(norm_code(code), ACCESS_CODE):
        recent.append(now)
        monitor.log("error", "有人輸入了錯誤的展示密碼")   # 不記 IP，監控頁是公開的
        return {"code": "bad_code", "hint": "展示密碼不對：請到控制台輸入正確的展示密碼。"}
    if usage_today() >= DAILY_LIMIT_SEC:
        return {"code": "daily_limit", "hint": f"今天的 AI 音樂已經用滿 {DAILY_LIMIT_SEC / 60:.0f} 分鐘，明天再試（改用預先生成素材）。"}
    return None


def usage_today() -> float:
    day = time.strftime("%Y-%m-%d")
    if usage["day"] != day:
        usage["day"], usage["sec"] = day, 0.0
    return usage["sec"]


def add_usage(seconds: float):
    usage_today()
    usage["sec"] += seconds


def mask(key: str) -> str:
    """只顯示金鑰的頭尾，例如 AIza…k3Q9（不會把整把金鑰傳回網頁）"""
    if not key:
        return ""
    return f"{key[:4]}…{key[-4:]}" if len(key) >= 12 else "已設定"


# ------------------------------------------------------------
# 錯誤翻譯：把 Google 回傳的英文錯誤換成看得懂的中文建議
# ------------------------------------------------------------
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


def explain_error(e: BaseException) -> tuple[str, str, str]:
    """回傳 (錯誤代碼, 中文建議, 原始訊息)"""
    detail = f"{type(e).__name__}: {e}"
    rcvd = getattr(e, "rcvd", None)   # websockets 的連線關閉資訊（Google 會在這裡寫原因）
    if rcvd is not None:
        detail += f" (close {getattr(rcvd, 'code', '')} {getattr(rcvd, 'reason', '')})"
    low = detail.lower()
    for words, code, hint in ERROR_RULES:
        if any(w in low for w in words):
            return code, hint, detail[:400]
    return "unknown", "連線失敗（原因不明），請看下面的原始訊息，或把它截圖給老師。", detail[:400]


def fail(e: BaseException) -> dict:
    code, hint, detail = explain_error(e)
    monitor.log("error", hint, code=code, detail=detail)
    return {"ok": False, "code": code, "hint": hint, "detail": detail}


# ------------------------------------------------------------
# 1. 健康檢查與設定
# ------------------------------------------------------------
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


@app.get("/api/config")
def get_config(request: Request):
    guard(request, require_origin=False)
    return {"ok": True, "key_set": bool(API_KEY), "key_hint": mask(API_KEY), "env_file": ENV_FILE.exists(),
            "model": MODEL, "fake": FAKE, "api_versions": API_VERSIONS, "version": VERSION}


KEY_RE = re.compile(r"^[A-Za-z0-9_\-.]{20,200}$")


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


@app.post("/api/config/key")
async def set_key(request: Request):
    """儲存（或清除）Gemini API 金鑰。金鑰寫進 server/.env，馬上生效，不用重開後端。"""
    global API_KEY
    guard(request)
    if CLOUD:
        return {"ok": False, "code": "cloud",
                "hint": "雲端後端的金鑰只能在 Render 的 Environment 設定（GEMINI_API_KEY），網頁不能改，這樣比較安全。"}
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(status_code=400)
    key = str(body.get("key") or "").strip().strip('"').strip("'")
    if not key:
        write_env("GEMINI_API_KEY", "")
        API_KEY = ""
        monitor.log("key", "已清除金鑰（server/.env）")
        return {"ok": True, "key_set": False}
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


@app.post("/api/code/check")
async def code_check(request: Request):
    """只檢查展示密碼對不對（不連 Lyria、不花錢）。打錯一樣算進「錯 10 次鎖一小時」。"""
    guard(request)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    problem = code_problem((body or {}).get("code"), client_ip(request.headers, request.client.host if request.client else "?"))
    if problem and problem["code"] != "daily_limit":
        return {"ok": False, **problem}
    return {"ok": True, "cloud": CLOUD}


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
    async with music_lock:
        monitor.log("test", "連線測試：正在連到 Lyria RealTime…")
        t0 = time.monotonic()
        prompts, config = mc.params_for(0.3, mc.DEFAULT_PROMPT, mc.Steer(), mc.fixed_config({}))
        try:
            session, version, close = await asyncio.wait_for(open_lyria(prompts, config), timeout=20)
        except Exception as e:  # noqa: BLE001 — 任何錯誤都翻譯給使用者看
            return fail(e)
        try:
            rate, ch = await asyncio.wait_for(first_audio(session), timeout=20)
            ms = round((time.monotonic() - t0) * 1000)
        except Exception as e:  # noqa: BLE001
            return fail(e)
        finally:
            await safe_stop(session)
            await close()
    monitor.log("test", f"連線測試成功：{ms / 1000:.2f} 秒收到第一段音樂（{'測試音源' if FAKE else 'API ' + version}，{rate} Hz、{ch} 聲道）")
    return {"ok": True, "latency_ms": ms, "api_version": version, "rate": rate, "channels": ch, "fake": FAKE}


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
# ------------------------------------------------------------
NAME_RE = re.compile(r"^(music-\d{8}-\d{6}(-\d+)?|stem-\d{8}-\d{6}-(calm|focus))\.wav$")


def list_library():
    items = []
    for wav_path in sorted(CACHE.glob("music-*.wav"), reverse=True):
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


@app.get("/api/music/library")
def music_library():
    return {"ok": True, "tracks": list_library()}


@app.get("/api/music/stems")
def music_stems():
    return {"ok": True, "sets": list_stem_sets()}


@app.get("/api/music/file/{name}")
def music_file(name: str):
    if not NAME_RE.match(name):                      # 只允許音樂庫的檔名格式，避免讀到其他檔案
        raise HTTPException(status_code=404)
    path = CACHE / name
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path, media_type="audio/wav")


class WavRecorder:
    """把串流的 16-bit PCM 一邊收一邊寫成 WAV 檔"""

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
        self.wav.setsampwidth(2)
        self.wav.setframerate(rate)
        self.frames = 0
        self.prompt, self.config, self.kind = prompt, config, kind

    def write(self, data: bytes):
        self.wav.writeframes(data)
        self.frames += len(data) // (2 * self.channels)

    def close(self) -> str | None:
        self.wav.close()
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


def prune_library():
    files = sorted(CACHE.glob("music-*.wav"))
    for old in files[:-MAX_LIBRARY]:
        old.unlink(missing_ok=True)
        old.with_suffix(".json").unlink(missing_ok=True)


def prune_stems():
    metas = sorted(CACHE.glob("stems-*.json"))
    for old in metas[:-STEM_SETS_KEEP]:
        set_id = old.stem[len("stems-"):]
        for state in ("calm", "focus"):
            (CACHE / f"stem-{set_id}-{state}.wav").unlink(missing_ok=True)
        old.unlink(missing_ok=True)


# ------------------------------------------------------------
# 3. 連到 Lyria RealTime
# ------------------------------------------------------------
async def open_lyria(prompts: list[dict], config: dict, fast_fake: bool = False):
    """連上 Lyria、送出初始提示詞與「完整」設定、開始播放。回傳 (session, API 版本, close)"""
    if FAKE:
        session = FakeMusicSession(fast=fast_fake)
        await session.set_weighted_prompts(prompts=prompts)
        await session.set_music_generation_config(config=config)
        await session.play()

        async def close_fake():
            session.playing = False
        return session, "fake", close_fake

    from google import genai               # 放在這裡載入：沒有金鑰時後端也能正常啟動
    from google.genai import types

    last_error: BaseException | None = None
    for version in API_VERSIONS:
        client = genai.Client(api_key=API_KEY, http_options={"api_version": version})
        cm = client.aio.live.music.connect(model=MODEL)
        try:
            session = await cm.__aenter__()
        except Exception as e:  # noqa: BLE001 — 連不上就換下一個 API 版本
            last_error = e
            continue
        try:
            await session.set_weighted_prompts(prompts=[types.WeightedPrompt(**p) for p in prompts])
            await session.set_music_generation_config(config=types.LiveMusicGenerationConfig(**config))
            await session.play()
        except Exception as e:  # noqa: BLE001
            last_error = e
            await _exit(cm)
            continue

        async def close(cm=cm):
            await _exit(cm)
        return session, version, close
    raise last_error or RuntimeError("無法連線到 Lyria RealTime")


async def _exit(cm):
    try:
        await cm.__aexit__(None, None, None)
    except Exception:  # noqa: BLE001 — 關閉時的錯誤不重要
        pass


async def safe_stop(session):
    try:
        await session.stop()
    except Exception:  # noqa: BLE001
        pass


async def safe_send(ws: WebSocket, obj: dict):
    try:
        await ws.send_json(obj)
    except Exception:  # noqa: BLE001 — 瀏覽器已經關掉就算了
        pass


async def first_audio(session) -> tuple[int, int]:
    async for message in session.receive():
        content = message.server_content
        if content and content.audio_chunks:
            for chunk in content.audio_chunks:
                if chunk.data:
                    return parse_format(getattr(chunk, "mime_type", None))
    raise RuntimeError("沒有收到音訊")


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


def clean_config(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    cfg = {}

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
@app.websocket("/ws/music")
async def music_ws(ws: WebSocket):
    if not request_ok(ws.headers, require_origin=True):
        monitor.log("error", f"擋下一個不是本機網頁的連線（來源：{ws.headers.get('origin') or '不明'}）")
        await ws.close(code=1008)
        return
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
        try:
            start = await asyncio.wait_for(ws.receive_json(), timeout=10)
        except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
            return
        if not isinstance(start, dict) or start.get("type") != "start":
            await ws.close()
            return
        # [AI Coach copy] the AI Coach site keeps the code in a Cloudflare secret; its Worker adds it as a header
        code = start.get("code") or ws.headers.get("x-access-code")
        problem = code_problem(code, client_ip(ws.headers, ws.client.host if ws.client else "?"))
        if problem:
            await safe_send(ws, {"type": "error", "code": problem["code"], "message": problem["hint"]})
            await ws.close()
            return
        client = str(start.get("client") or "experiment")[:20]
        record = bool(start.get("record", True))
        base_prompt = str(start.get("prompt") or "").strip()[:300] or clean_prompts(start.get("prompts"))[0]["text"]
        steer = mc.Steer.from_request(start.get("steer"), start.get("config"))
        fixed = mc.fixed_config(start.get("config"))
        try:
            a0 = mc.arousal_from_df(start["df"], steer) if start.get("df") is not None else mc.clamp(float(start.get("arousal", 0.4)), 0, 1)
        except (TypeError, ValueError):
            a0 = 0.4
        prompts, config = mc.params_for(a0, base_prompt, steer, fixed)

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

        from google.genai import types
        try:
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
            await safe_stop(session)
            await close()
            if monitor.stream:
                monitor.log("connect", f"串流結束：共 {monitor.stream['audio_sec']:.0f} 秒音樂、"
                                       f"{monitor.stream['bytes'] / 1048576:.1f} MB")
            monitor.end_stream()
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass


async def relay(ws: WebSocket, session, types, steer, base_prompt, fixed, a0, record, client) -> str | None:
    """同時做兩件事：把 Lyria 的音訊轉給瀏覽器、把瀏覽器的閉環指令換算後送給 Lyria"""
    recorder = None
    t0 = time.monotonic()

    async def on_apply(snap):
        if monitor.stream:
            monitor.stream["steer"] = snap
        await safe_send(ws, {"type": "steer", **snap})

    steerer = mc.Steerer(session=session, types=types, base_prompt=base_prompt, steer=steer, fixed=fixed,
                         a=a0, log=monitor.log, on_apply=on_apply)
    if monitor.stream:
        monitor.stream["steer"] = steerer.snapshot()
    await safe_send(ws, {"type": "steer", **steerer.snapshot()})

    async def pump():
        nonlocal recorder
        sent_format = False
        rate, ch = 48000, 2
        next_log = 30.0
        async for message in session.receive():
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
                await ws.send_bytes(chunk.data)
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

    tasks = [asyncio.create_task(pump()), asyncio.create_task(control())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in done:
            exc = t.exception()
            if exc and not isinstance(exc, WebSocketDisconnect):
                raise exc
    finally:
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
class JobCancelled(Exception):
    pass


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
    steer.enabled = True
    fixed = mc.fixed_config(body.get("config"))
    await music_lock.acquire()           # 先拿鎖再開始背景工作，避免同時有人開串流
    asyncio.create_task(stems_job(seconds, base_prompt, steer, fixed))
    return {"ok": True, "seconds": seconds}


@app.post("/api/music/stems/cancel")
async def cancel_stems(request: Request):
    guard(request)
    if monitor.job and monitor.job.get("state") == "running":
        monitor.job["cancel"] = True
        return {"ok": True}
    return {"ok": False}


async def stems_job(seconds: int, base_prompt: str, steer, fixed: dict):
    set_id = time.strftime("%Y%m%d-%H%M%S")
    job = monitor.job = {"kind": "stems", "id": set_id, "state": "running", "step": None, "progress": 0.0,
                         "seconds": seconds, "error": None, "started": time.time()}
    monitor.log("job", f"開始預先生成 AI 音樂素材：放鬆版與專注版各 {seconds} 秒（速度 {fixed['bpm']} BPM、調性 {fixed.get('scale', '由模型決定')}）")
    files = {}
    try:
        for idx, (state, a) in enumerate((("calm", 0.0), ("focus", 1.0))):
            job["step"] = state
            job["next_log"] = 30
            name_zh ="放鬆版" if state == "calm" else "專注版"
            prompts, config = mc.params_for(a, base_prompt, steer, fixed)
            weights = "、".join(f"{p['text'][:16]}… ×{p['weight']}" for p in prompts)
            monitor.log("job", f"生成{name_zh}：喚醒度 {a:.0f}，提示詞 {weights}；密度 {config['density']}、明亮度 {config['brightness']}")
            session, version, close = await open_lyria(prompts, config, fast_fake=True)
            pcm = bytearray()
            rate, ch, need = 48000, 2, None
            try:
                async for message in session.receive():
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
                            need = (seconds + STEM_FADE_SEC) * rate * ch * 2
                        pcm.extend(chunk.data)
                        add_usage(len(chunk.data) / (rate * ch * 2))
                    if need:
                        job["progress"] = round((idx + min(1.0, len(pcm) / need)) / 2, 3)
                        got_sec = len(pcm) / (rate * ch * 2)
                        if got_sec >= job.get("next_log", 30):
                            job["next_log"] = got_sec + 30
                            monitor.log("job", f"{name_zh}：已收到 {got_sec:.0f} / {seconds + STEM_FADE_SEC} 秒")
                        if len(pcm) >= need:
                            break
            finally:
                await safe_stop(session)
                await close()
            name = f"stem-{set_id}-{state}.wav"
            got = await asyncio.to_thread(write_loop_wav, CACHE / name, bytes(pcm), rate, ch, seconds)
            files[state] = name
            monitor.log("save", f"已存檔 {name}（{got:.0f} 秒，頭尾交叉淡化 {STEM_FADE_SEC} 秒，可無縫循環）")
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
        if job["state"] != "done":
            for f in files.values():
                (CACHE / f).unlink(missing_ok=True)
        job.pop("cancel", None)
        job.pop("next_log", None)
        job["finished"] = time.time()
        music_lock.release()


def write_loop_wav(path: Path, pcm: bytes, rate: int, ch: int, seconds: int) -> float:
    """
    把錄到的音樂做成「可以無縫循環」的 WAV：
    錄的時候多錄 4 秒，把多出來的尾巴（＝音樂接下去的樣子）用等功率交叉淡化疊回開頭，
    循環播放時，從最後一秒跳回第一秒就像音樂自然繼續一樣。
    """
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    frames = len(samples) // ch
    fade = int(STEM_FADE_SEC * rate)
    loop = int(seconds * rate)
    if frames < loop + fade:                 # 錄得比預期短：縮短循環長度
        fade = min(fade, frames // 4)
        loop = frames - fade
    head = samples[: loop * ch]
    tail = samples[loop * ch: (loop + fade) * ch]
    for i in range(fade * ch):
        w = (i // ch) / fade
        v = head[i] * math.sin(w * math.pi / 2) + tail[i] * math.cos(w * math.pi / 2)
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
def _get(obj, key):
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


class FakeMusicSession:
    """
    測試用的假 Lyria：不連 Google、不需要金鑰、不計費。
    它會「聽指令」：明亮度越高，和弦上方的泛音越大聲 —— 用來驗證閉環控制真的有改變音樂。
    左右耳頻率相同，不會產生拍頻。
    """

    def __init__(self, fast: bool = False):
        self.playing = False
        self.fast = fast          # 生成素材時不用等真實時間
        self.brightness = 0.4

    async def set_weighted_prompts(self, prompts):
        self.prompts = prompts

    async def set_music_generation_config(self, config):
        b = _get(config, "brightness")
        if b is not None:
            self.brightness = float(b)

    async def play(self):
        self.playing = True

    async def pause(self):
        self.playing = False

    async def reset_context(self):
        pass

    async def stop(self):
        self.playing = False

    async def receive(self):
        from types import SimpleNamespace

        rate, n = 48000, 24000
        chords = [(220.0, 261.63, 329.63), (174.61, 220.0, 261.63), (196.0, 246.94, 293.66), (164.81, 207.65, 246.94)]
        k = 0
        two_pi = 2 * math.pi
        while self.playing:
            freqs = chords[(k // 8) % len(chords)]          # 每 4 秒換一個和弦
            hb = self.brightness                            # 泛音（高八度）的大小 = 明亮度
            norm = 6000 / (len(freqs) * (1 + hb))
            buf = array.array("h")
            for i in range(n):
                t = (k * n + i) / rate
                v = 0.0
                for f in freqs:
                    v += math.sin(two_pi * f * t) + hb * math.sin(two_pi * 2 * f * t)
                s = int(v * norm)
                buf.append(s)   # 左
                buf.append(s)   # 右（同頻）
            chunk = SimpleNamespace(data=buf.tobytes(), mime_type=f"audio/l16;rate={rate};channels=2")
            yield SimpleNamespace(filtered_prompt=None, server_content=SimpleNamespace(audio_chunks=[chunk]))
            k += 1
            await asyncio.sleep(0.01 if self.fast else 0.45)


# ------------------------------------------------------------
# 7. 網站本體（放在最後：上面的 /api 與 /ws 優先）
# ------------------------------------------------------------
class SafeStatic(StaticFiles):
    """提供網站檔案，但不讓瀏覽器讀到後端資料夾（裡面有 API 金鑰）與隱藏檔"""

    BLOCKED = ("server", "backend")

    async def get_response(self, path, scope):
        parts = [p for p in Path(path).parts if p not in ("", ".")]
        if parts and (parts[0] in self.BLOCKED or any(p.startswith(".") for p in parts)):
            raise HTTPException(status_code=404)
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/", SafeStatic(directory=str(ROOT), html=True), name="site")
