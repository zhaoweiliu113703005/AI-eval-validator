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
#   原理：加了這行後，Python 不會在執行時真的去「計算」型別標註，只把它當成文字保存，
#   所以就算舊版 Python 不認得 dict | None 這種寫法，也不會報錯。
#   注意：這行一定要放在檔案最前面（docstring 之後、其他 import 之前），否則 Python 會報錯。
from __future__ import annotations

# time：Python 內建的時間模組。這裡主要用 time.time()，
#   它會回傳「從 1970/1/1 到現在經過了幾秒」（含小數），稱為 Unix 時間戳記。
#   兩個時間戳記相減，就能算出中間經過了幾秒。
import time
# deque（雙向佇列）：設定 maxlen 後，加入新資料時會自動丟掉最舊的，很適合「只保留最近 N 筆」
from collections import deque

# KIND_NAMES：事件種類的英文代號 → 中文名稱（給控制台顯示用）
#   這是一個 dict（字典）：左邊是「鍵 key」，右邊是「值 value」，用 KIND_NAMES["loop"] 就能拿到 "閉環"。
#   全部大寫的變數名稱是 Python 的慣例，代表「常數」：程式執行中不會去改它。
#   各種類的意思：
#     system 系統啟動/設定、key API 金鑰狀態、connect 連上 Lyria、audio 音訊轉送、
#     loop 收到閉環指令（依心率調音樂）、step 參數一步一步慢慢改、save 存進音樂庫、
#     error 錯誤、job 背景預先生成音樂、test 測試用事件
KIND_NAMES = {
    "system": "系統", "key": "金鑰", "connect": "連線", "audio": "音訊", "loop": "閉環",
    "step": "漸變", "save": "存檔", "error": "錯誤", "job": "背景工作", "test": "測試",
}


# Monitor：監控紀錄器。整個後端只有一個（在 app.py 建立），大家共用。
#   class（類別）可以想成一張「設計圖」：裡面定義了資料（屬性）和動作（方法）。
#   app.py 用 Monitor() 依照設計圖做出一個「物件」，之後就呼叫 monitor.log(...) 等方法。
#   做什麼：集中保存事件紀錄、目前串流狀態、背景工作進度、累計統計。
#   誰會用：app.py 的 WebSocket 音樂串流、閉環控制、背景工作，以及 /api/monitor 路由。
#   為什麼只有一個：大家寫進同一個物件，控制台才看得到「整個後端」的完整狀況。
class Monitor:
    # 建構子：準備好空的紀錄
    #   events：最近 400 筆事件；seq：事件流水號（每筆事件一個，越來越大）
    #   started：後端啟動的時間（用來算已經運作多久）
    #   totals：累計統計（串流次數、總音樂秒數、總資料量、閉環指令數、漸變步數）
    # __init__ 是「建構子」：寫 Monitor() 建立物件時，Python 會自動呼叫它一次。
    # self 代表「這個物件自己」，self.xxx = ... 就是把資料存在物件身上，其他方法也能讀到。
    # 輸入：無（self 由 Python 自動傳入）；回傳：無，只是把屬性設定好。
    def __init__(self):
        # deque(maxlen=400)：最多只放 400 筆，第 401 筆進來時最舊的那筆會自動被丟掉，
        #   這樣記憶體不會因為後端跑很久而一直變大。400 筆大約夠控制台看最近幾分鐘的事。
        self.events: deque = deque(maxlen=400)
        # seq 從 0 開始，每記一筆事件就 +1，所以第一筆事件的編號是 1
        self.seq = 0
        self.stream: dict | None = None   # 目前的音樂串流
        self.job: dict | None = None      # 目前（或最近一次）的背景工作
        # 記下建立物件（也就是後端啟動）的那一刻，之後 snapshot() 用現在時間減掉它算出運作秒數
        self.started = time.time()
        # audio_sec 用 0.0（小數）而不是 0，因為音樂秒數會一直加上像 2.0、0.5 這樣的小數
        self.totals = {"streams": 0, "audio_sec": 0.0, "bytes": 0, "commands": 0, "steps": 0}

    # ---------- 事件 ----------
    # log：記錄一筆事件。
    # 輸入：kind 事件種類（見 KIND_NAMES）、text 給人看的說明文字、**data 其他附加資料（任意關鍵字參數）
    # 輸出：這筆事件的 dict { id, t（時間戳記，秒）, kind, text, data? }
    # 另外會順便累計閉環指令（loop）和漸變步數（step）的次數。
    # 誰呼叫：app.py 裡幾乎所有重要的地方，例如 monitor.log("error", "連線失敗", reason="...")。
    # **data 的意思：呼叫時多寫的「名稱=值」參數，會全部被收集成一個 dict 叫 data，
    #   例如 log("step", "調整", bpm=70, steer=0.3) → data = {"bpm": 70, "steer": 0.3}。
    def log(self, kind: str, text: str, **data):
        # 先把流水號 +1，讓每筆事件都有一個唯一、遞增的編號（網頁靠它判斷哪些是新的）
        self.seq += 1
        # round(time.time(), 3)：時間取到小數點後 3 位，也就是精確到「毫秒」，夠用又不會太長
        ev = {"id": self.seq, "t": round(time.time(), 3), "kind": kind, "text": text}
        # 只有真的有附加資料時才加 data 欄位，讓送給網頁的 JSON 比較精簡
        if data:
            ev["data"] = data
        # 放進 deque；如果已經滿 400 筆，最舊的一筆會被自動擠出去
        self.events.append(ev)
        # 依事件種類順便更新累計數字（控制台上的「總閉環指令數」「總漸變步數」）
        if kind == "loop":
            self.totals["commands"] += 1
        elif kind == "step":
            self.totals["steps"] += 1
        return ev

    # since：取出編號大於 after 的事件（網頁只要「上次之後的新事件」，不用每次全部重抓）
    # 輸入：after 上次看到的最後一個事件編號；輸出：事件清單
    # 誰呼叫：app.py 的 GET /api/monitor 路由，控制台網頁每秒問一次。
    # -> list[dict] 是「回傳型別標註」：提醒讀程式的人這個函式會回傳「由 dict 組成的 list」，
    #   Python 本身不會強制檢查，只是說明用。
    def since(self, after: int) -> list[dict]:
        # 這是「串列推導式 list comprehension」：一行就建立新 list。
        #   讀法：「對 self.events 裡的每個 e，如果 e 的編號大於 after，就把 e 放進新 list」
        #   等同於：結果 = []; for e in self.events: if e["id"] > after: 結果.append(e)
        # 第一次開網頁時 after=0，所以會拿到目前保存的全部事件
        return [e for e in self.events if e["id"] > after]

    # ---------- 串流 ----------
    # start_stream：開始一條新的音樂串流時呼叫，建立這條串流的統計資料。
    # 輸入：client 誰在用（例如 'experiment' 實驗、'coach' 教練網站）、record 是否存進音樂庫、
    #       adaptive 是否開啟閉環音樂
    # 輸出：串流統計 dict（t0 開始時間、first_audio_ms 第一段音樂花了幾毫秒、chunks 段數、
    #       bytes 資料量、audio_sec 音樂秒數、last_chunk 最後收到音訊的時間、steer/bpm/scale 目前參數等）
    # 誰呼叫：app.py 的音樂 WebSocket 一開始連線時。
    # 改變了什麼：覆蓋 self.stream（同一時間只追蹤一條串流），並把 totals["streams"] +1。
    def start_stream(self, client: str, record: bool, adaptive: bool):
        # 先把所有統計欄位設成初始值：數量從 0 開始，還不知道的東西先放 None（Python 的「沒有值」）。
        # connected_at、api_version、steer/bpm/scale 之後會由 app.py 在連上 Lyria 或收到指令時填入。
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
    # 回傳：無；改變：更新 self.stream 和 self.totals 裡的數字。
    # 誰呼叫：app.py 從 Lyria 收到一段音訊、轉送給瀏覽器之後。
    def on_audio(self, nbytes: int, seconds: float):
        # 用短名字 st 指向同一個 dict（不是複製），改 st 就等於改 self.stream
        st = self.stream
        # 防呆：如果目前沒有串流（例如已經結束），就直接離開，不做任何事
        if not st:
            return
        # 只呼叫一次 time.time() 存起來，讓下面用到的「現在」都是同一個時間點
        now = time.time()
        # 第一段音訊：記下從開始到現在花了幾毫秒（反映 Lyria 多快開始出聲）
        if st["first_audio_ms"] is None:
            # 秒 × 1000 = 毫秒；round() 四捨五入成整數
            st["first_audio_ms"] = round((now - st["t0"]) * 1000)
        # 這條串流自己的統計：段數 +1、累加位元組與秒數、記下最後一次收到音訊的時間
        st["chunks"] += 1
        st["bytes"] += nbytes
        st["audio_sec"] += seconds
        st["last_chunk"] = now
        # 後端啟動以來的總統計也一起累加（串流結束後這些數字仍會保留）
        self.totals["audio_sec"] += seconds
        self.totals["bytes"] += nbytes

    # end_stream：串流結束時呼叫，清掉目前串流（累計統計 totals 會保留）
    # 輸入：無；回傳：無。
    # 誰呼叫：app.py 的 WebSocket 在使用者關掉音樂或連線中斷時（通常寫在 finally 裡，確保一定會執行）。
    # 設成 None 之後，控制台就會顯示「目前沒有串流」。
    def end_stream(self):
        self.stream = None

    # ---------- 狀態快照 ----------
    # snapshot：整理出「此刻的狀態」給控制台顯示。
    # 輸出：{ uptime: 後端已運作幾秒, stream: 目前串流（沒有則 None）, job: 背景工作, totals: 累計統計 }
    # 輸入：無。誰呼叫：app.py 的 GET /api/monitor 路由，結果會被轉成 JSON 送給網頁。
    # 注意：這個方法只「讀」資料、另外做一份新的 dict 回傳，不會改到原本的紀錄。
    def snapshot(self) -> dict:
        # 先假設沒有串流；如果下面發現有，才換成整理好的資料
        st = None
        if self.stream:
            # s 是原始串流資料，st 是要給網頁看的整理版
            s = self.stream
            # elapsed：串流已經開始幾秒（至少 0.001，避免下面除以 0）
            elapsed = max(0.001, time.time() - s["t0"])
            # 複製一份串流資料（不含 t0），再加上計算出來的欄位：
            #   kbps 平均每秒幾 KB、stalled 是否卡住（超過 4 秒沒收到新音訊）
            # 這是「字典推導式 dict comprehension」：
            #   對 s 裡每一組 (鍵 k, 值 v)，只要 k 不是 "t0" 就放進新的 dict。
            #   為什麼另外複製：等一下要加欄位、改數字，複製後才不會弄亂原本的 self.stream。
            st = {k: v for k, v in s.items() if k != "t0"}
            st["elapsed"] = round(elapsed, 1)
            # 位元組 ÷ 1024 = KB，再 ÷ 經過秒數 = 平均每秒多少 KB（傳輸速度）
            st["kbps"] = round(s["bytes"] / 1024 / elapsed, 1)
            st["audio_sec"] = round(s["audio_sec"], 1)
            # 判斷是否卡住：「曾經收到過音訊」而且「距離最後一次已超過 4 秒」。
            #   4 秒是經驗值：Lyria 正常大約每 1～2 秒送一段，超過 4 秒沒來就很可能出問題了。
            #   用 and 串起來：如果 last_chunk 是 None（還沒收到過），後面就不會計算，避免出錯。
            #   bool(...) 把結果轉成乾淨的 True / False。
            st["stalled"] = bool(s["last_chunk"] and time.time() - s["last_chunk"] > 4)
        # 回傳一個新的 dict，app.py 會把它轉成 JSON 給控制台網頁
        return {
            "uptime": round(time.time() - self.started),
            "stream": st,
            "job": self.job,
            # {**self.totals, ...}：「**」把 totals 的全部欄位攤開複製進新 dict，
            #   再用後面的 audio_sec 覆蓋掉原本的值（只是四捨五入到 1 位小數，比較好看）
            "totals": {**self.totals, "audio_sec": round(self.totals["audio_sec"], 1)},
        }
