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

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass, field

DEFAULT_PROMPT = "Calm ambient music with soft piano and warm synth pads, slow and gentle, relaxing, no drums"
DEFAULT_CALM = "Very slow and sparse, soft sustained warm pads, gentle, deeply relaxing, peaceful"
DEFAULT_FOCUS = "Steady gentle pulse, clear light piano, flowing and bright, attentive, focused"

WEIGHT_SCALE = 1.5   # 放鬆／專注提示詞的最大權重（基本風格固定 1.0）
MIN_WEIGHT = 0.05    # 權重太小就乾脆不送（Lyria 規定權重不能是 0）
STEP_SEC = 2.0       # 漸變時每一步的間隔（Lyria 的控制延遲最多約 2 秒）

SCALES = {
    "SCALE_UNSPECIFIED", "C_MAJOR_A_MINOR", "D_FLAT_MAJOR_B_FLAT_MINOR", "D_MAJOR_B_MINOR",
    "E_FLAT_MAJOR_C_MINOR", "E_MAJOR_D_FLAT_MINOR", "F_MAJOR_D_MINOR", "G_FLAT_MAJOR_E_FLAT_MINOR",
    "G_MAJOR_E_MINOR", "A_FLAT_MAJOR_F_MINOR", "A_MAJOR_G_FLAT_MINOR", "B_FLAT_MAJOR_G_MINOR",
    "B_MAJOR_A_FLAT_MINOR",
}


def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def lerp(lo: float, hi: float, t: float) -> float:
    return lo + (hi - lo) * t


def _num(raw: dict, key: str, lo: float, hi: float, default: float) -> float:
    try:
        return clamp(float(raw.get(key, default)), lo, hi)
    except (TypeError, ValueError):
        return default


def _text(raw: dict, key: str, default: str) -> str:
    t = str(raw.get(key) or "").strip()[:300]
    return t or default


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

    @classmethod
    def from_request(cls, raw, config=None) -> "Steer":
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
    if raw.get("seed") is not None:
        try:
            cfg["seed"] = int(clamp(int(raw["seed"]), 0, 2_147_483_647))
        except (TypeError, ValueError):
            pass
    return cfg


def arousal_from_df(df: float, steer: Steer) -> float:
    """Δf → 喚醒度 a（0 = 最放鬆，1 = 最專注）"""
    return clamp((float(df) - steer.df_lo) / (steer.df_hi - steer.df_lo), 0.0, 1.0)


def params_for(a: float, base_prompt: str, steer: Steer, fixed: dict) -> tuple[list[dict], dict]:
    """喚醒度 a → (提示詞清單, 完整設定)"""
    a = clamp(a, 0.0, 1.0)
    prompts = [{"text": base_prompt, "weight": 1.0}]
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


def bpm_from_baseline(hr, factor: float = 0.9, lo: int = 60, hi: int = 80) -> int | None:
    """依靜息心率決定音樂速度：略慢於心率（慢節奏音樂與放鬆有關），限制在 60–80 BPM"""
    try:
        hr = float(hr)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(hr) or hr <= 0:
        return None
    return int(clamp(round(hr * factor), lo, hi))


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

    def __post_init__(self):
        self.target = self.a
        self.prompts, self.config = params_for(self.a, self.base_prompt, self.steer, self.fixed)

    def snapshot(self) -> dict:
        return {"a": round(self.a, 3), "target": round(self.target, 3), "prompts": self.prompts,
                "config": self.config, "steps": self.steps_sent}

    async def apply(self, a: float):
        prompts, config = params_for(a, self.base_prompt, self.steer, self.fixed)
        await self.session.set_weighted_prompts(prompts=[self.types.WeightedPrompt(**p) for p in prompts])
        if config != self.config:   # 密度、明亮度有變才送設定（每次都送完整設定）
            await self.session.set_music_generation_config(config=self.types.LiveMusicGenerationConfig(**config))
        self.a, self.prompts, self.config = a, prompts, config
        self.steps_sent += 1
        if self.on_apply:
            await self.on_apply(self.snapshot())

    async def _ramp(self, target: float, ramp_sec: float):
        start = self.a
        n = max(1, math.ceil(ramp_sec / STEP_SEC))
        for i in range(1, n + 1):
            a = start + (target - start) * i / n
            await self.apply(a)
            if self.log:
                w = {p["text"][:18]: p["weight"] for p in self.prompts[1:]}
                self.log("step", f"第 {i}/{n} 步：喚醒度 {a:.2f}，密度 {self.config['density']:.2f}、明亮度 {self.config['brightness']:.2f}",
                         a=round(a, 3), weights=w)
            if i < n:
                await asyncio.sleep(ramp_sec / n)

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
        self._task = asyncio.create_task(self._ramp(target, ramp if ramp > 0 else 0.01))
        self._task.add_done_callback(_ignore_cancel)
        return target

    def close(self):
        if self._task and not self._task.done():
            self._task.cancel()


def _ignore_cancel(task: asyncio.Task):
    """漸變被新指令取消是正常的；其他錯誤（例如連線已關）也不要讓後端噴錯"""
    if not task.cancelled():
        task.exception()
