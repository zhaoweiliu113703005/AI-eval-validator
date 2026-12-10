"""
後端即時監控：把後端正在做的事記下來，給「AI 音樂後端控制台」網頁顯示

  - 事件紀錄：連線、閉環指令、每一步參數調整、存檔、錯誤…（最近 400 筆）
  - 串流統計：已轉送幾秒音樂、資料量、第一段音樂的延遲、目前的喚醒度與參數
  - 背景工作：預先生成 AI 音樂素材的進度

網頁每秒呼叫一次 GET /api/monitor?after=<上次看到的事件編號>，只拿新的事件。
"""

# ============================================================
# monitor.py：後端的「行車紀錄器」
#
# 在整個網站中的位置：
#   這是音樂後端（server/app.py，部署在 Render）的一部分。app.py 建立一個 Monitor 物件，
#   在連線、收到閉環指令、轉送音訊、發生錯誤時呼叫它記錄下來；
#   控制台網頁再透過 /api/monitor 讀取這些紀錄顯示出來。
#   AI 臨場教練的面試頁本身不會讀這些紀錄，但它的音樂串流也會被記錄。
#
# 所有資料都只存在記憶體裡，後端重新啟動就會清空（不寫進檔案或資料庫）。
# ============================================================

# from __future__ import annotations：讓型別標註（例如 dict | None）在舊版 Python 也能用
from __future__ import annotations

import time
# deque（雙向佇列）：設定 maxlen 後，加入新資料時會自動丟掉最舊的，很適合「只保留最近 N 筆」
from collections import deque

# KIND_NAMES：事件種類的英文代號 → 中文名稱（給控制台顯示用）
KIND_NAMES = {
    "system": "系統", "key": "金鑰", "connect": "連線", "audio": "音訊", "loop": "閉環",
    "step": "漸變", "save": "存檔", "error": "錯誤", "job": "背景工作", "test": "測試",
}


# Monitor：監控紀錄器。整個後端只有一個（在 app.py 建立），大家共用。
class Monitor:
    # 建構子：準備好空的紀錄
    #   events：最近 400 筆事件；seq：事件流水號（每筆事件一個，越來越大）
    #   started：後端啟動的時間（用來算已經運作多久）
    #   totals：累計統計（串流次數、總音樂秒數、總資料量、閉環指令數、漸變步數）
    def __init__(self):
        self.events: deque = deque(maxlen=400)
        self.seq = 0
        self.stream: dict | None = None   # 目前的音樂串流
        self.job: dict | None = None      # 目前（或最近一次）的背景工作
        self.started = time.time()
        self.totals = {"streams": 0, "audio_sec": 0.0, "bytes": 0, "commands": 0, "steps": 0}

    # ---------- 事件 ----------
    # log：記錄一筆事件。
    # 輸入：kind 事件種類（見 KIND_NAMES）、text 給人看的說明文字、**data 其他附加資料（任意關鍵字參數）
    # 輸出：這筆事件的 dict { id, t（時間戳記，秒）, kind, text, data? }
    # 另外會順便累計閉環指令（loop）和漸變步數（step）的次數。
    def log(self, kind: str, text: str, **data):
        self.seq += 1
        ev = {"id": self.seq, "t": round(time.time(), 3), "kind": kind, "text": text}
        if data:
            ev["data"] = data
        self.events.append(ev)
        if kind == "loop":
            self.totals["commands"] += 1
        elif kind == "step":
            self.totals["steps"] += 1
        return ev

    # since：取出編號大於 after 的事件（網頁只要「上次之後的新事件」，不用每次全部重抓）
    # 輸入：after 上次看到的最後一個事件編號；輸出：事件清單
    def since(self, after: int) -> list[dict]:
        return [e for e in self.events if e["id"] > after]

    # ---------- 串流 ----------
    # start_stream：開始一條新的音樂串流時呼叫，建立這條串流的統計資料。
    # 輸入：client 誰在用（例如 'experiment' 實驗、'coach' 教練網站）、record 是否存進音樂庫、
    #       adaptive 是否開啟閉環音樂
    # 輸出：串流統計 dict（t0 開始時間、first_audio_ms 第一段音樂花了幾毫秒、chunks 段數、
    #       bytes 資料量、audio_sec 音樂秒數、last_chunk 最後收到音訊的時間、steer/bpm/scale 目前參數等）
    def start_stream(self, client: str, record: bool, adaptive: bool):
        self.stream = {
            "client": client, "record": record, "adaptive": adaptive,
            "t0": time.time(), "connected_at": None, "first_audio_ms": None, "api_version": None,
            "chunks": 0, "bytes": 0, "audio_sec": 0.0, "last_chunk": None,
            "steer": None, "bpm": None, "scale": None,
        }
        self.totals["streams"] += 1
        return self.stream

    # on_audio：每轉送一段音訊給瀏覽器就呼叫一次，更新統計。
    # 輸入：nbytes 這段有幾個位元組、seconds 這段是幾秒的音樂
    def on_audio(self, nbytes: int, seconds: float):
        st = self.stream
        if not st:
            return
        now = time.time()
        # 第一段音訊：記下從開始到現在花了幾毫秒（反映 Lyria 多快開始出聲）
        if st["first_audio_ms"] is None:
            st["first_audio_ms"] = round((now - st["t0"]) * 1000)
        st["chunks"] += 1
        st["bytes"] += nbytes
        st["audio_sec"] += seconds
        st["last_chunk"] = now
        self.totals["audio_sec"] += seconds
        self.totals["bytes"] += nbytes

    # end_stream：串流結束時呼叫，清掉目前串流（累計統計 totals 會保留）
    def end_stream(self):
        self.stream = None

    # ---------- 狀態快照 ----------
    # snapshot：整理出「此刻的狀態」給控制台顯示。
    # 輸出：{ uptime: 後端已運作幾秒, stream: 目前串流（沒有則 None）, job: 背景工作, totals: 累計統計 }
    def snapshot(self) -> dict:
        st = None
        if self.stream:
            s = self.stream
            # elapsed：串流已經開始幾秒（至少 0.001，避免下面除以 0）
            elapsed = max(0.001, time.time() - s["t0"])
            # 複製一份串流資料（不含 t0），再加上計算出來的欄位：
            #   kbps 平均每秒幾 KB、stalled 是否卡住（超過 4 秒沒收到新音訊）
            st = {k: v for k, v in s.items() if k != "t0"}
            st["elapsed"] = round(elapsed, 1)
            st["kbps"] = round(s["bytes"] / 1024 / elapsed, 1)
            st["audio_sec"] = round(s["audio_sec"], 1)
            st["stalled"] = bool(s["last_chunk"] and time.time() - s["last_chunk"] > 4)
        return {
            "uptime": round(time.time() - self.started),
            "stream": st,
            "job": self.job,
            "totals": {**self.totals, "audio_sec": round(self.totals["audio_sec"], 1)},
        }
