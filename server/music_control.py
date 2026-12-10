"""
閉環音樂控制器：後端「處理」的核心

瀏覽器每 5 秒把閉環的判斷結果（心率、放鬆／專注模式、雙耳節律的 Δf）送到後端，
後端把它換算成 Lyria RealTime 能懂的控制參數，再分成好幾小步、平順地送給 Lyria：

    Δf（Hz）──►  喚醒度 a（0 = 最放鬆、1 = 最專注）
                  ├─► 提示詞權重：基本風格 1.0（固定）＋ 放鬆提示詞 1.5×(1−a) ＋ 專注提示詞 1.5×a
                  ├─► 密度 density：      0.15（稀疏）→ 0.50（較多音符）
                  └─► 明亮度 brightness：  0.25（溫暖）→ 0.60（明亮）

    a = (Δf − 放鬆區最低) ÷ (專注區最高 − 放鬆區最低)，預設 (Δf − 6) ÷ (20 − 6)
    放鬆模式 Δf 6–10 Hz → a ≈ 0.00–0.29；專注模式 Δf 14–20 Hz → a ≈ 0.57–1.00

為什麼要「分小步」：Lyria 官方文件說，一次大幅改提示詞，音樂轉換會有點突兀，
建議送出中間的權重做交叉淡化。所以每次收到新目標，後端在 10 秒內每 2 秒送一次中間值，
跟瀏覽器裡 Δf 的 10 秒漸變同步。

速度（BPM）與調性（scale）只在每段音樂開始時決定一次：官方文件說改這兩個要 reset_context，
音樂會「硬切換」，不適合在實驗中途改。

前端 js/music.js 的 arousalFromDf() 是同一條公式（預先生成素材的交叉淡化也用它）。
"""

# ============================================================
# music_control.py：把「閉環結果」翻譯成「Lyria 音樂參數」
#
# 在整個網站中的位置：
#   AI 臨場教練的面試頁（rppg/coach.js）→ rppg/music.js 的 LiveMusic 每 5 秒送 { type: 'loop', df, mode, hr }
#   → 後端 server/app.py 收到後呼叫這裡的 Steerer.command()
#   → 這裡算出新的提示詞權重與密度/明亮度，分小步送給 Google Lyria RealTime（即時 AI 音樂生成服務）。
#   （在這個網站中，前端的 rppg/music.js 就是上面說的 js/music.js。）
#
# 名詞：
#   Lyria RealTime：Google 的即時音樂生成模型，用「加權的文字提示詞」控制音樂風格，可以邊播邊改。
#   提示詞權重（weight）：數字越大，那段文字描述對音樂的影響越大。
#   喚醒度（arousal）：0 = 很放鬆，1 = 很專注/有精神。
#   dataclass：Python 的一種「自動產生建構子」的類別寫法，只要列出欄位和預設值就好。
#   asyncio：Python 的非同步工具，讓程式在「等待」（例如 sleep、網路）時可以去做別的事。
# ============================================================

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass, field

# 預設的提示詞（英文，因為是直接送給 Lyria 的文字）：
#   DEFAULT_PROMPT 基本風格（平靜的環境音樂、柔和鋼琴與溫暖合成器、沒有鼓）
#   DEFAULT_CALM   放鬆方向（非常慢、稀疏、柔和延長的音墊）
#   DEFAULT_FOCUS  專注方向（穩定的脈動、清楚的鋼琴、流暢明亮）
# 和前端 coach.js 的 SETTINGS 預設值相同
DEFAULT_PROMPT = "Calm ambient music with soft piano and warm synth pads, slow and gentle, relaxing, no drums"
DEFAULT_CALM = "Very slow and sparse, soft sustained warm pads, gentle, deeply relaxing, peaceful"
DEFAULT_FOCUS = "Steady gentle pulse, clear light piano, flowing and bright, attentive, focused"

WEIGHT_SCALE = 1.5   # 放鬆／專注提示詞的最大權重（基本風格固定 1.0）
MIN_WEIGHT = 0.05    # 權重太小就乾脆不送（Lyria 規定權重不能是 0）
STEP_SEC = 2.0       # 漸變時每一步的間隔（Lyria 的控制延遲最多約 2 秒）

# SCALES：Lyria 接受的調性名稱（例如 C_MAJOR_A_MINOR = C 大調／A 小調，兩者用同一組音）。
# 用 set（集合）是為了能快速檢查「瀏覽器送來的調性是不是合法的」
SCALES = {
    "SCALE_UNSPECIFIED", "C_MAJOR_A_MINOR", "D_FLAT_MAJOR_B_FLAT_MINOR", "D_MAJOR_B_MINOR",
    "E_FLAT_MAJOR_C_MINOR", "E_MAJOR_D_FLAT_MINOR", "F_MAJOR_D_MINOR", "G_FLAT_MAJOR_E_FLAT_MINOR",
    "G_MAJOR_E_MINOR", "A_FLAT_MAJOR_F_MINOR", "A_MAJOR_G_FLAT_MINOR", "B_FLAT_MAJOR_G_MINOR",
    "B_MAJOR_A_FLAT_MINOR",
}


# clamp：把 x 限制在 lo ~ hi 之間。輸入：x、lo、hi；輸出：限制後的數字
def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


# lerp（線性內插）：t = 0 → lo、t = 1 → hi、t = 0.5 → 兩者正中間
def lerp(lo: float, hi: float, t: float) -> float:
    return lo + (hi - lo) * t


# _num：從瀏覽器送來的 dict 安全地讀一個數字。
# 輸入：raw 資料、key 欄位名稱、lo/hi 合理範圍、default 預設值
# 輸出：轉成數字並限制在範圍內的值；如果不是數字（例如文字亂填）就用預設值
# （開頭的底線 _ 表示「這個檔案內部用的函式」）
def _num(raw: dict, key: str, lo: float, hi: float, default: float) -> float:
    try:
        return clamp(float(raw.get(key, default)), lo, hi)
    except (TypeError, ValueError):
        return default


# _text：從 dict 安全地讀一段文字：去掉前後空白、最多 300 字；是空的就用預設值
def _text(raw: dict, key: str, default: str) -> str:
    t = str(raw.get(key) or "").strip()[:300]
    return t or default


# Steer：閉環音樂的換算設定（不會改變的部分），由瀏覽器的 steerSpec() 送來、在這裡檢查過範圍
#   enabled 是否開閉環；calm/focus 放鬆/專注提示詞；df_lo/df_hi 對應喚醒度 0 和 1 的 Δf
#   density/brightness：喚醒度 0 → 1 時，密度與明亮度從第一個值變到第二個值
@dataclass
class Steer:
    """閉環音樂的換算設定（瀏覽器在開始時送來，後端檢查範圍）"""

    enabled: bool = True
    calm: str = DEFAULT_CALM
    focus: str = DEFAULT_FOCUS
    df_lo: float = 6.0     # 放鬆區最低 Δf（喚醒度 0）
    df_hi: float = 20.0    # 專注區最高 Δf（喚醒度 1）
    density: tuple = (0.15, 0.50)
    brightness: tuple = (0.25, 0.60)
    static: tuple = (0.30, 0.40)   # 閉環音樂關閉時用的固定（密度, 明亮度）

    # from_request：從瀏覽器的開始訊息建立 Steer。
    # 輸入：raw = 開始訊息裡的 steer 欄位、config = 開始訊息裡的 config 欄位（取固定的密度/明亮度）
    # 輸出：Steer 物件。資料格式不對就用預設值；df_hi 不大於 df_lo（不合理）時改回 6 和 20
    # @classmethod：這個方法屬於「類別」本身，用 Steer.from_request(...) 呼叫，cls 就是 Steer
    @classmethod
    def from_request(cls, raw, config=None) -> "Steer":
        # 不是 dict（例如瀏覽器沒送或送錯）就當作空的
        raw = raw if isinstance(raw, dict) else {}
        config = config if isinstance(config, dict) else {}
        s = cls()
        s.static = (_num(config, "density", 0.0, 1.0, 0.30), _num(config, "brightness", 0.0, 1.0, 0.40))
        s.enabled = bool(raw.get("enabled", True))
        s.calm = _text(raw, "calm", DEFAULT_CALM)
        s.focus = _text(raw, "focus", DEFAULT_FOCUS)
        s.df_lo = _num(raw, "df_lo", 0.5, 39.0, 6.0)
        s.df_hi = _num(raw, "df_hi", 1.0, 40.0, 20.0)
        if s.df_hi <= s.df_lo:
            s.df_lo, s.df_hi = 6.0, 20.0
        return s


# 輸入：raw = 瀏覽器開始訊息的 config 欄位（見前端 musicConfig()）
# 輸出：檢查過的設定 dict：
#   bpm 速度（60–200，預設 70）、guidance 多嚴格遵守提示詞（0–6，預設 3.5）、
#   mute_bass / mute_drums 是否關掉貝斯 / 鼓、music_generation_mode 固定用 "QUALITY"（品質優先）、
#   scale 調性（合法才放）、temperature 隨機程度與 seed 隨機種子（有送才放）
def fixed_config(raw) -> dict:
    """整段音樂固定不變的設定（BPM、調性、引導強度…）。Lyria 規定每次都要送「完整」設定。"""
    raw = raw if isinstance(raw, dict) else {}
    cfg = {
        "bpm": int(round(_num(raw, "bpm", 60, 200, 70))),
        "guidance": round(_num(raw, "guidance", 0.0, 6.0, 3.5), 2),
        "mute_bass": bool(raw.get("mute_bass", False)),
        "mute_drums": bool(raw.get("mute_drums", True)),
        "music_generation_mode": "QUALITY",
    }
    scale = str(raw.get("scale") or "C_MAJOR_A_MINOR")
    if scale in SCALES and scale != "SCALE_UNSPECIFIED":
        cfg["scale"] = scale
    if raw.get("temperature") is not None:
        cfg["temperature"] = round(_num(raw, "temperature", 0.0, 3.0, 1.1), 2)
    # 隨機種子限制在 0 ~ 2147483647（32 位元整數的最大值）；格式不對就不放
    if raw.get("seed") is not None:
        try:
            cfg["seed"] = int(clamp(int(raw["seed"]), 0, 2_147_483_647))
        except (TypeError, ValueError):
            pass
    return cfg


# 公式：a = (Δf − df_lo) ÷ (df_hi − df_lo)，結果限制在 0~1（和前端 arousalFromDf 相同）
def arousal_from_df(df: float, steer: Steer) -> float:
    """Δf → 喚醒度 a（0 = 最放鬆，1 = 最專注）"""
    return clamp((float(df) - steer.df_lo) / (steer.df_hi - steer.df_lo), 0.0, 1.0)


# 輸入：a 喚醒度、base_prompt 基本風格提示詞、steer 換算設定、fixed 固定設定（fixed_config 的結果）
# 輸出：(prompts, config)
#   prompts：[{text, weight}, ...]，第一個一定是基本風格（權重 1.0）
#   config：fixed 再加上這次算出的 density、brightness
# 例：a = 0.5 → 放鬆提示詞權重 1.5×0.5 = 0.75、專注提示詞 1.5×0.5 = 0.75（兩個方向一樣重）
#     a = 0.2 → 放鬆 1.5×0.8 = 1.2、專注 1.5×0.2 = 0.3（偏放鬆）
def params_for(a: float, base_prompt: str, steer: Steer, fixed: dict) -> tuple[list[dict], dict]:
    """喚醒度 a → (提示詞清單, 完整設定)"""
    a = clamp(a, 0.0, 1.0)
    prompts = [{"text": base_prompt, "weight": 1.0}]
    # 閉環開啟：依 a 調整兩個方向的提示詞權重，並用 lerp 算出密度與明亮度
    # 閉環關閉：只用基本風格，密度與明亮度用固定值 steer.static
    if steer.enabled:
        w_calm = round(WEIGHT_SCALE * (1 - a), 2)
        w_focus = round(WEIGHT_SCALE * a, 2)
        if w_calm >= MIN_WEIGHT:
            prompts.append({"text": steer.calm, "weight": w_calm})
        if w_focus >= MIN_WEIGHT:
            prompts.append({"text": steer.focus, "weight": w_focus})
        density = lerp(*steer.density, a)
        brightness = lerp(*steer.brightness, a)
    else:
        density, brightness = steer.static
    config = {**fixed, "density": round(density, 3), "brightness": round(brightness, 3)}
    return prompts, config


# 輸入：hr 靜息心率、factor 倍數（預設 0.9）、lo/hi 範圍
# 輸出：整數 BPM（例如心率 80 → 72）；心率不是有效的正數時回傳 None
def bpm_from_baseline(hr, factor: float = 0.9, lo: int = 60, hi: int = 80) -> int | None:
    """依靜息心率決定音樂速度：略慢於心率（慢節奏音樂與放鬆有關），限制在 60–80 BPM"""
    try:
        hr = float(hr)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(hr) or hr <= 0:
        return None
    return int(clamp(round(hr * factor), lo, hi))


# Steerer：每一條 Lyria 音樂串流各有一個（由 app.py 建立），負責「平順地」把音樂帶到新的喚醒度。
# 欄位：
#   session：和 Lyria 的連線（用來送提示詞與設定）
#   types：Google genai 套件的型別模組（用來建立 WeightedPrompt、LiveMusicGenerationConfig 物件）
#   base_prompt 基本風格提示詞；steer 換算設定；fixed 固定設定
#   a：目前（已送出）的喚醒度；target：正在前往的目標喚醒度
#   prompts / config：最後一次送給 Lyria 的提示詞與設定；steps_sent：總共送了幾步
#   _task：正在進行中的漸變工作（asyncio 背景工作）
@dataclass
class Steerer:
    """
    在一條 Lyria 串流上執行閉環控制。
    command() 收到新目標 → 取消上一個漸變 → 從目前的喚醒度分小步走到新目標。
    """

    session: object
    types: object
    base_prompt: str
    steer: Steer
    fixed: dict
    a: float = 0.4
    log: object = None          # log(kind, text, **data)
    on_apply: object = None     # 每送一步就呼叫（讓瀏覽器顯示目前參數）
    target: float = 0.4
    prompts: list = field(default_factory=list)
    config: dict = field(default_factory=dict)
    steps_sent: int = 0
    _task: asyncio.Task | None = None

    # __post_init__：dataclass 自動建構完之後會呼叫這裡；
    # 把目標設成起始喚醒度，並先算好起始的提示詞與設定（這時還沒送給 Lyria）
    def __post_init__(self):
        self.target = self.a
        self.prompts, self.config = params_for(self.a, self.base_prompt, self.steer, self.fixed)

    # snapshot：目前狀態的摘要（給監控紀錄與瀏覽器顯示用）
    # 輸出：{ a 目前喚醒度, target 目標, prompts, config, steps 已送步數 }
    def snapshot(self) -> dict:
        return {"a": round(self.a, 3), "target": round(self.target, 3), "prompts": self.prompts,
                "config": self.config, "steps": self.steps_sent}

    # apply：真正把喚醒度 a 對應的參數送給 Lyria（一步）。
    # 輸入：a 喚醒度。async = 非同步函式，裡面的 await 會等網路送出完成
    # 送完後更新目前狀態、步數加 1，並呼叫 on_apply 通知（讓瀏覽器看到目前參數）
    async def apply(self, a: float):
        prompts, config = params_for(a, self.base_prompt, self.steer, self.fixed)
        await self.session.set_weighted_prompts(prompts=[self.types.WeightedPrompt(**p) for p in prompts])
        if config != self.config:   # 密度、明亮度有變才送設定（每次都送完整設定）
            await self.session.set_music_generation_config(config=self.types.LiveMusicGenerationConfig(**config))
        self.a, self.prompts, self.config = a, prompts, config
        self.steps_sent += 1
        if self.on_apply:
            await self.on_apply(self.snapshot())

    # _ramp：從目前的喚醒度，分 n 步平均地走到 target（漸變）。
    # 輸入：target 目標喚醒度、ramp_sec 總共花幾秒
    # n = 總秒數 ÷ 每步 2 秒（無條件進位，至少 1 步）；例如 10 秒 → 5 步，每步間隔 2 秒
    async def _ramp(self, target: float, ramp_sec: float):
        start = self.a
        n = max(1, math.ceil(ramp_sec / STEP_SEC))
        for i in range(1, n + 1):
            # 第 i 步的喚醒度 = 起點 + (終點 − 起點) × i/n
            a = start + (target - start) * i / n
            await self.apply(a)
            # 記錄這一步（提示詞只取前 18 個字當名稱，跳過第一個基本風格）
            if self.log:
                w ={p["text"][:18]: p["weight"] for p in self.prompts[1:]}
                self.log("step", f"第 {i}/{n} 步：喚醒度 {a:.2f}，密度 {self.config['density']:.2f}、明亮度 {self.config['brightness']:.2f}",
                         a=round(a, 3), weights=w)
            # 最後一步之後就不用再等
            if i < n:
                await asyncio.sleep(ramp_sec / n)

    # command：收到瀏覽器的閉環指令（每 5 秒一次）或控制台的手動指令時呼叫。
    # 輸入（只能用關鍵字傳入，因為參數列開頭有 *）：
    #   df 雙耳節拍 Δf（有給就由它換算喚醒度）、arousal 直接指定的喚醒度（沒給 df 時使用）、
    #   ramp 過渡秒數（限制 0–60）、hr 心率與 mode 模式（只用來寫紀錄）
    # 做法：算出目標 → 取消還沒跑完的上一次漸變 → 寫紀錄 → 在背景啟動新的漸變（不等它跑完就回傳）
    def command(self, *, df=None, arousal=None, ramp=10.0, hr=None, mode=None) -> float | None:
        """收到閉環指令。回傳新的目標喚醒度（閉環音樂關閉或指令無效時回傳 None）"""
        if not self.steer.enabled:
            return None
        try:
            target = arousal_from_df(df, self.steer) if df is not None else clamp(float(arousal), 0.0, 1.0)
            ramp = clamp(float(ramp if ramp is not None else 10.0), 0.0, 60.0)
        except (TypeError, ValueError):
            return None
        self.target = target
        if self._task and not self._task.done():
            self._task.cancel()
        if self.log:
            mode_zh = {"relax": "放鬆模式", "focus": "專注模式"}.get(mode, "手動")
            hr_txt = f"心率 {float(hr):.0f} BPM → " if isinstance(hr, (int, float)) else ""
            df_txt = f"Δf {float(df):.1f} Hz → " if df is not None else ""
            self.log("loop", f"閉環指令：{hr_txt}{mode_zh}，{df_txt}目標喚醒度 {target:.2f}（{ramp:.0f} 秒內平順過渡）",
                     df=df, hr=hr, mode=mode, target=round(target, 3), ramp=ramp)
        # create_task：把漸變放到背景執行（ramp 是 0 時用 0.01 秒，等於一步直接到位）；
        # 結束時呼叫 _ignore_cancel，安靜地處理被取消或出錯的情況
        self._task = asyncio.create_task(self._ramp(target, ramp if ramp > 0 else 0.01))
        self._task.add_done_callback(_ignore_cancel)
        return target

    # close：串流結束時呼叫，取消還在進行中的漸變
    def close(self):
        if self._task and not self._task.done():
            self._task.cancel()


# _ignore_cancel：背景漸變工作結束時的回呼函式（callback）。
# 呼叫 task.exception() 等於「已經看過這個錯誤了」，
# Python 就不會在背景工作出錯沒人處理時印出「Task exception was never retrieved」警告。
def _ignore_cancel(task: asyncio.Task):
    """漸變被新指令取消是正常的；其他錯誤（例如連線已關）也不要讓後端噴錯"""
    if not task.cancelled():
        task.exception()
