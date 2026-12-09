"""
後端即時監控：把後端正在做的事記下來，給「AI 音樂後端控制台」網頁顯示

  - 事件紀錄：連線、閉環指令、每一步參數調整、存檔、錯誤…（最近 400 筆）
  - 串流統計：已轉送幾秒音樂、資料量、第一段音樂的延遲、目前的喚醒度與參數
  - 背景工作：預先生成 AI 音樂素材的進度

網頁每秒呼叫一次 GET /api/monitor?after=<上次看到的事件編號>，只拿新的事件。
"""

from __future__ import annotations

import time
from collections import deque

KIND_NAMES = {
    "system": "系統", "key": "金鑰", "connect": "連線", "audio": "音訊", "loop": "閉環",
    "step": "漸變", "save": "存檔", "error": "錯誤", "job": "背景工作", "test": "測試",
}


class Monitor:
    def __init__(self):
        self.events: deque = deque(maxlen=400)
        self.seq = 0
        self.stream: dict | None = None   # 目前的音樂串流
        self.job: dict | None = None      # 目前（或最近一次）的背景工作
        self.started = time.time()
        self.totals = {"streams": 0, "audio_sec": 0.0, "bytes": 0, "commands": 0, "steps": 0}

    # ---------- 事件 ----------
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

    def since(self, after: int) -> list[dict]:
        return [e for e in self.events if e["id"] > after]

    # ---------- 串流 ----------
    def start_stream(self, client: str, record: bool, adaptive: bool):
        self.stream = {
            "client": client, "record": record, "adaptive": adaptive,
            "t0": time.time(), "connected_at": None, "first_audio_ms": None, "api_version": None,
            "chunks": 0, "bytes": 0, "audio_sec": 0.0, "last_chunk": None,
            "steer": None, "bpm": None, "scale": None,
        }
        self.totals["streams"] += 1
        return self.stream

    def on_audio(self, nbytes: int, seconds: float):
        st = self.stream
        if not st:
            return
        now = time.time()
        if st["first_audio_ms"] is None:
            st["first_audio_ms"] = round((now - st["t0"]) * 1000)
        st["chunks"] += 1
        st["bytes"] += nbytes
        st["audio_sec"] += seconds
        st["last_chunk"] = now
        self.totals["audio_sec"] += seconds
        self.totals["bytes"] += nbytes

    def end_stream(self):
        self.stream = None

    # ---------- 狀態快照 ----------
    def snapshot(self) -> dict:
        st = None
        if self.stream:
            s = self.stream
            elapsed = max(0.001, time.time() - s["t0"])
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
