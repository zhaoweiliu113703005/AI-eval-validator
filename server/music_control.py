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

# from __future__ import annotations：讓「型別標註」（例如 int | None、tuple[list[dict], dict]）
#   只被當成說明文字保存，不在執行時計算；這樣較舊版本的 Python 也不會因為看不懂新寫法而出錯。
#   規定：這一行必須放在所有其他 import 的前面。
from __future__ import annotations

# asyncio：Python 內建的「非同步」工具。這裡用它做三件事：
#   1. asyncio.sleep()：等待幾秒，但等待期間後端還能處理別的使用者或別的訊息（不會整個卡住）
#   2. asyncio.create_task()：把一件工作丟到背景跑，不用等它做完
#   3. asyncio.Task：背景工作的型別，可以用 .cancel() 中途取消
import asyncio
# math：數學模組。這裡用到 math.ceil()（無條件進位）和 math.isfinite()（檢查是不是正常的有限數字）
import math
# dataclass：可以自動幫類別產生 __init__ 建構子的「裝飾器」；
# field：用來設定 dataclass 欄位的特殊預設值（例如每個物件都要有自己的一個新 list）
from dataclasses import dataclass, field

# 預設的提示詞（英文，因為是直接送給 Lyria 的文字）：
#   DEFAULT_PROMPT 基本風格（平靜的環境音樂、柔和鋼琴與溫暖合成器、沒有鼓）
#   DEFAULT_CALM   放鬆方向（非常慢、稀疏、柔和延長的音墊）
#   DEFAULT_FOCUS  專注方向（穩定的脈動、清楚的鋼琴、流暢明亮）
# 和前端 coach.js 的 SETTINGS 預設值相同
# 為什麼要有預設值：如果瀏覽器沒有送提示詞（或送了空字串），後端仍然可以產生合理的音樂。
# 為什麼「沒有鼓」：鼓的節奏感強，容易讓人緊張，不適合要幫助面試者放鬆的背景音樂。
DEFAULT_PROMPT = "Calm ambient music with soft piano and warm synth pads, slow and gentle, relaxing, no drums"
DEFAULT_CALM = "Very slow and sparse, soft sustained warm pads, gentle, deeply relaxing, peaceful"
DEFAULT_FOCUS = "Steady gentle pulse, clear light piano, flowing and bright, attentive, focused"

# 下面三個是「魔術數字」（程式裡直接寫死的數字），集中放在檔案上方並取名字，
# 以後要調整只要改這裡一個地方，也讓讀程式的人知道這些數字的意義。
# WEIGHT_SCALE = 1.5：放鬆/專注提示詞最多比基本風格（1.0）重一半，
#   讓「方向」能明顯影響音樂，但又不會完全蓋過基本風格（音樂不會突然變成另一種曲風）。
WEIGHT_SCALE = 1.5   # 放鬆／專注提示詞的最大權重（基本風格固定 1.0）
MIN_WEIGHT = 0.05    # 權重太小就乾脆不送（Lyria 規定權重不能是 0）
# STEP_SEC = 2.0：送得比 2 秒更頻繁也沒用，因為 Lyria 反應不過來，只會白白增加網路流量。
STEP_SEC = 2.0       # 漸變時每一步的間隔（Lyria 的控制延遲最多約 2 秒）

# SCALES：Lyria 接受的調性名稱（例如 C_MAJOR_A_MINOR = C 大調／A 小調，兩者用同一組音）。
# 用 set（集合）是為了能快速檢查「瀏覽器送來的調性是不是合法的」
#   set 用大括號 { } 包起來、裡面只有值沒有冒號（有冒號的是 dict）。
#   用 "x in 集合" 檢查時，不管集合多大都幾乎一樣快；而且集合裡不會有重複的值。
#   名稱裡 FLAT 是降記號（♭），例如 D_FLAT = D♭。SCALE_UNSPECIFIED 代表「不指定，讓 Lyria 自己決定」。
SCALES = {
    "SCALE_UNSPECIFIED", "C_MAJOR_A_MINOR", "D_FLAT_MAJOR_B_FLAT_MINOR", "D_MAJOR_B_MINOR",
    "E_FLAT_MAJOR_C_MINOR", "E_MAJOR_D_FLAT_MINOR", "F_MAJOR_D_MINOR", "G_FLAT_MAJOR_E_FLAT_MINOR",
    "G_MAJOR_E_MINOR", "A_FLAT_MAJOR_F_MINOR", "A_MAJOR_G_FLAT_MINOR", "B_FLAT_MAJOR_G_MINOR",
    "B_MAJOR_A_FLAT_MINOR",
}


# clamp：把 x 限制在 lo ~ hi 之間。輸入：x、lo、hi；輸出：限制後的數字
# 例：clamp(1.3, 0, 1) → 1；clamp(-0.2, 0, 1) → 0；clamp(0.5, 0, 1) → 0.5
# 誰呼叫：這個檔案裡幾乎每個函式，用來防止瀏覽器送來太大或太小的數字讓音樂失控。
# 寫法 (x: float, ...) -> float 是型別標註：說明參數和回傳值應該是小數，Python 不會強制檢查。
def clamp(x: float, lo: float, hi: float) -> float:
    # 先用 min(hi, x) 把超過上限的壓成 hi，再用 max(lo, ...) 把低於下限的拉回 lo
    return max(lo, min(hi, x))


# lerp（線性內插）：t = 0 → lo、t = 1 → hi、t = 0.5 → 兩者正中間
# 輸入：lo 起點值、hi 終點值、t 進度（0~1）；回傳：對應的中間值。
# 例：lerp(0.15, 0.50, 0.4) = 0.15 + 0.35 × 0.4 = 0.29
# 誰呼叫：params_for()，用喚醒度 a 算出密度與明亮度。
def lerp(lo: float, hi: float, t: float) -> float:
    # (hi - lo) 是總距離，乘上進度 t 就是「走了多遠」，再加上起點 lo
    return lo + (hi - lo) * t


# _num：從瀏覽器送來的 dict 安全地讀一個數字。
# 輸入：raw 資料、key 欄位名稱、lo/hi 合理範圍、default 預設值
# 輸出：轉成數字並限制在範圍內的值；如果不是數字（例如文字亂填）就用預設值
# （開頭的底線 _ 表示「這個檔案內部用的函式」）
# 例：_num({"bpm": "abc"}, "bpm", 60, 200, 70) → 70；_num({"bpm": 999}, "bpm", 60, 200, 70) → 200
# 誰呼叫：Steer.from_request()、fixed_config()。
# 為什麼要這麼小心：瀏覽器送來的資料（JSON）不能完全相信，可能缺欄位、型別錯、或被人故意亂改。
def _num(raw: dict, key: str, lo: float, hi: float, default: float) -> float:
    # try / except：先「嘗試」執行 try 裡的程式；如果發生列出的錯誤，就改跑 except 裡的程式，
    #   而不是讓整個後端當掉。
    try:
        # raw.get(key, default)：dict 有這個欄位就拿它的值，沒有就拿 default
        # float(...)：轉成小數；如果是 "abc" 會丟出 ValueError，如果是 None 或 list 會丟出 TypeError
        return clamp(float(raw.get(key, default)), lo, hi)
    except (TypeError, ValueError):
        # 轉換失敗：用預設值代替
        return default


# _text：從 dict 安全地讀一段文字：去掉前後空白、最多 300 字；是空的就用預設值
# 輸入：raw 資料 dict、key 欄位名稱、default 預設文字；回傳：整理好的文字。
# 誰呼叫：Steer.from_request()，讀放鬆/專注提示詞。
# 為什麼限 300 字：提示詞太長會讓送給 Lyria 的資料變大，也可能被濫用；300 字對描述音樂綽綽有餘。
def _text(raw: dict, key: str, default: str) -> str:
    # 一步一步拆解：
    #   raw.get(key) or ""：欄位不存在或是 None/空字串時，先換成空字串 ""
    #   str(...)：確保是文字（就算瀏覽器送的是數字也轉成文字）
    #   .strip()：去掉前後的空白和換行
    #   [:300]：「切片」，只保留前 300 個字元
    t = str(raw.get(key) or "").strip()[:300]
    # t or default：t 是空字串時（Python 把空字串當成 False），就回傳 default
    return t or default


# Steer：閉環音樂的換算設定（不會改變的部分），由瀏覽器的 steerSpec() 送來、在這裡檢查過範圍
#   enabled 是否開閉環；calm/focus 放鬆/專注提示詞；df_lo/df_hi 對應喚醒度 0 和 1 的 Δf
#   density/brightness：喚醒度 0 → 1 時，密度與明亮度從第一個值變到第二個值
# @dataclass 是「裝飾器 decorator」：寫在 class 或函式上一行、以 @ 開頭，
#   作用是「在定義完之後，自動幫它加上額外功能」。
#   這裡的額外功能：根據下面列出的欄位（名稱: 型別 = 預設值），自動產生 __init__ 建構子，
#   所以可以直接寫 Steer() 或 Steer(df_lo=5.0) 建立物件，不用自己寫一長串 self.xxx = xxx。
# 誰建立：app.py 收到瀏覽器「開始播放」訊息時，呼叫 Steer.from_request(...)。
# tuple（元組）：用小括號的固定組合，例如 (0.15, 0.50)，建立後不能修改，適合當「一組設定」。
@dataclass
class Steer:
    """閉環音樂的換算設定（瀏覽器在開始時送來，後端檢查範圍）"""

    # 下面每一行都是一個欄位：「名稱: 型別 = 預設值」
    enabled: bool = True
    calm: str = DEFAULT_CALM
    focus: str = DEFAULT_FOCUS
    df_lo: float = 6.0     # 放鬆區最低 Δf（喚醒度 0）
    df_hi: float = 20.0    # 專注區最高 Δf（喚醒度 1）
    # 密度（density）：音符多寡，0 很空、1 很滿。放鬆時 0.15（稀疏），專注時 0.50（適中，不會太吵）
    density: tuple = (0.15, 0.50)
    # 明亮度（brightness）：音色亮或暗。放鬆時 0.25（溫暖柔和），專注時 0.60（清楚明亮）
    brightness: tuple = (0.25, 0.60)
    static: tuple = (0.30, 0.40)   # 閉環音樂關閉時用的固定（密度, 明亮度）

    # from_request：從瀏覽器的開始訊息建立 Steer。
    # 輸入：raw = 開始訊息裡的 steer 欄位、config = 開始訊息裡的 config 欄位（取固定的密度/明亮度）
    # 輸出：Steer 物件。資料格式不對就用預設值；df_hi 不大於 df_lo（不合理）時改回 6 和 20
    # @classmethod：這個方法屬於「類別」本身，用 Steer.from_request(...) 呼叫，cls 就是 Steer
    @classmethod
    # 誰呼叫：app.py 的音樂 WebSocket 收到瀏覽器第一則「開始」訊息時。
    # 回傳型別寫成字串 "Steer"：因為寫到這裡時 Steer 類別還沒定義完，用字串可以避免名稱還不存在的問題。
    def from_request(cls, raw, config=None) -> "Steer":
        # 不是 dict（例如瀏覽器沒送或送錯）就當作空的
        # isinstance(raw, dict)：檢查 raw 是不是 dict；「A if 條件 else B」是一行版的 if/else
        raw = raw if isinstance(raw, dict) else {}
        config = config if isinstance(config, dict) else {}
        # cls() 就等於 Steer()：先做出一個全部都是預設值的物件，再一個一個用瀏覽器的值覆蓋
        s = cls()
        # 閉環關閉時用的固定密度/明亮度（0~1 之間，沒送就用 0.30 / 0.40）
        s.static = (_num(config, "density", 0.0, 1.0, 0.30), _num(config, "brightness", 0.0, 1.0, 0.40))
        # bool(...)：轉成 True/False；瀏覽器沒送 enabled 時預設開啟閉環
        s.enabled = bool(raw.get("enabled", True))
        s.calm = _text(raw, "calm", DEFAULT_CALM)
        s.focus = _text(raw, "focus", DEFAULT_FOCUS)
        # Δf 的合理範圍：0.5~40 Hz（雙耳節律常用的範圍），超出就壓回範圍內
        s.df_lo = _num(raw, "df_lo", 0.5, 39.0, 6.0)
        s.df_hi = _num(raw, "df_hi", 1.0, 40.0, 20.0)
        # 防呆：如果上限 ≤ 下限，後面公式會除以 0 或變成負數，所以直接改回預設的 6 和 20
        if s.df_hi <= s.df_lo:
            # Python 可以一行同時設定兩個變數：a, b = 1, 2
            s.df_lo, s.df_hi = 6.0, 20.0
        return s


# 輸入：raw = 瀏覽器開始訊息的 config 欄位（見前端 musicConfig()）
# 輸出：檢查過的設定 dict：
#   bpm 速度（60–200，預設 70）、guidance 多嚴格遵守提示詞（0–6，預設 3.5）、
#   mute_bass / mute_drums 是否關掉貝斯 / 鼓、music_generation_mode 固定用 "QUALITY"（品質優先）、
#   scale 調性（合法才放）、temperature 隨機程度與 seed 隨機種子（有送才放）
# 誰呼叫：app.py 在開始一條 Lyria 串流時呼叫一次，結果交給 Steerer 的 fixed 欄位。
def fixed_config(raw) -> dict:
    """整段音樂固定不變的設定（BPM、調性、引導強度…）。Lyria 規定每次都要送「完整」設定。"""
    # 不是 dict 就當成空的，下面每個欄位都會改用預設值
    raw = raw if isinstance(raw, dict) else {}
    cfg = {
        # BPM 是「每分鐘幾拍」，必須是整數：先 round 四捨五入，再 int 轉成整數
        "bpm": int(round(_num(raw, "bpm", 60, 200, 70))),
        # round(..., 2)：保留到小數點後 2 位，送出去的數字比較乾淨
        "guidance": round(_num(raw, "guidance", 0.0, 6.0, 3.5), 2),
        "mute_bass": bool(raw.get("mute_bass", False)),
        # 預設把鼓關掉（True），理由同上方 DEFAULT_PROMPT：鼓容易讓人緊張
        "mute_drums": bool(raw.get("mute_drums", True)),
        # QUALITY 模式音質較好；另一種模式較重視多樣性。固定寫死，不讓瀏覽器改
        "music_generation_mode": "QUALITY",
    }
    # 沒送調性就用 C 大調／A 小調（最常見、聽起來最中性的調）
    scale = str(raw.get("scale") or "C_MAJOR_A_MINOR")
    # 只有在合法清單裡、而且不是「不指定」時才放進設定；不合法的值就乾脆不送，交給 Lyria 自己決定
    if scale in SCALES and scale != "SCALE_UNSPECIFIED":
        cfg["scale"] = scale
    # temperature（溫度）：越高音樂越隨機、越有變化；越低越保守。瀏覽器有送才放
    # 「is not None」：明確檢查「有沒有值」，這樣即使瀏覽器送 0 也算有送（0 在 if 裡會被當成 False）
    if raw.get("temperature") is not None:
        cfg["temperature"] = round(_num(raw, "temperature", 0.0, 3.0, 1.1), 2)
    # 隨機種子限制在 0 ~ 2147483647（32 位元整數的最大值）；格式不對就不放
    # seed（隨機種子）：同樣的種子＋同樣的設定，比較容易產生相似的音樂，方便實驗重現
    if raw.get("seed") is not None:
        try:
            # 2_147_483_647：數字中的底線只是方便人閱讀（像千分位逗號），Python 會忽略它
            cfg["seed"] = int(clamp(int(raw["seed"]), 0, 2_147_483_647))
        except (TypeError, ValueError):
            # pass：什麼都不做（Python 規定這裡一定要有一行程式，所以用 pass 佔位）
            pass
    return cfg


# 公式：a = (Δf − df_lo) ÷ (df_hi − df_lo)，結果限制在 0~1（和前端 arousalFromDf 相同）
# 輸入：df 雙耳節律的頻率差（Hz）、steer 換算設定；回傳：0~1 的喚醒度。
# 例（預設 6~20）：Δf = 13 → (13 − 6) ÷ 14 = 0.5；Δf = 4 → 負數 → 被 clamp 成 0
# 誰呼叫：Steerer.command()，每次收到瀏覽器的閉環指令時。
# 這其實就是把 Δf 從「6~20 的尺」換到「0~1 的尺」上，也叫做「正規化 normalization」。
def arousal_from_df(df: float, steer: Steer) -> float:
    """Δf → 喚醒度 a（0 = 最放鬆，1 = 最專注）"""
    # float(df)：瀏覽器可能送整數或字串數字，先統一轉成小數再計算
    return clamp((float(df) - steer.df_lo) / (steer.df_hi - steer.df_lo), 0.0, 1.0)


# 輸入：a 喚醒度、base_prompt 基本風格提示詞、steer 換算設定、fixed 固定設定（fixed_config 的結果）
# 輸出：(prompts, config)
#   prompts：[{text, weight}, ...]，第一個一定是基本風格（權重 1.0）
#   config：fixed 再加上這次算出的 density、brightness
# 例：a = 0.5 → 放鬆提示詞權重 1.5×0.5 = 0.75、專注提示詞 1.5×0.5 = 0.75（兩個方向一樣重）
#     a = 0.2 → 放鬆 1.5×0.8 = 1.2、專注 1.5×0.2 = 0.3（偏放鬆）
# 誰呼叫：Steerer.__post_init__()（算起始參數）和 Steerer.apply()（每一步漸變）。
# 這個函式是「純函式」：只根據輸入算出結果，不會改任何外部資料，也不會連網路，所以很好測試。
# 回傳型別 tuple[list[dict], dict]：回傳兩個東西，第一個是 dict 組成的 list，第二個是 dict。
def params_for(a: float, base_prompt: str, steer: Steer, fixed: dict) -> tuple[list[dict], dict]:
    """喚醒度 a → (提示詞清單, 完整設定)"""
    # 再保險一次把 a 限制在 0~1，避免外面傳進奇怪的值
    a = clamp(a, 0.0, 1.0)
    # 基本風格永遠在第一個、權重永遠是 1.0，讓音樂的「底色」保持一致
    prompts = [{"text": base_prompt, "weight": 1.0}]
    # 閉環開啟：依 a 調整兩個方向的提示詞權重，並用 lerp 算出密度與明亮度
    # 閉環關閉：只用基本風格，密度與明亮度用固定值 steer.static
    if steer.enabled:
        # 放鬆權重和專注權重是「此消彼長」：a 越大，放鬆越輕、專注越重，兩者加起來永遠是 1.5
        w_calm = round(WEIGHT_SCALE * (1 - a), 2)
        w_focus = round(WEIGHT_SCALE * a, 2)
        # 權重小於 0.05 就不放進清單（例如 a = 1 時放鬆權重是 0，Lyria 不接受 0）
        if w_calm >= MIN_WEIGHT:
            prompts.append({"text": steer.calm, "weight": w_calm})
        if w_focus >= MIN_WEIGHT:
            prompts.append({"text": steer.focus, "weight": w_focus})
        # *steer.density：星號把 tuple「拆開」成兩個參數，
        #   lerp(*(0.15, 0.50), a) 等於 lerp(0.15, 0.50, a)
        density = lerp(*steer.density, a)
        brightness = lerp(*steer.brightness, a)
    else:
        # 一行把 tuple 的兩個值分別存進兩個變數（稱為「拆包 unpacking」）
        density, brightness = steer.static
    # {**fixed, ...}：把 fixed 的全部欄位複製進新 dict，再加上密度與明亮度。
    #   為什麼要複製：Lyria 規定每次都要送「完整」設定，而且不能改到原本的 fixed（其他步驟還要用）。
    config = {**fixed, "density": round(density, 3), "brightness": round(brightness, 3)}
    # 回傳兩個值時，Python 會自動把它們包成一個 tuple；呼叫的人可以寫 p, c = params_for(...) 接收
    return prompts, config


# 輸入：hr 靜息心率、factor 倍數（預設 0.9）、lo/hi 範圍
# 輸出：整數 BPM（例如心率 80 → 72）；心率不是有效的正數時回傳 None
# 誰呼叫：目前 app.py 和前端都沒有呼叫它（BPM 由瀏覽器在 start 訊息的 config.bpm 直接指定），
#   這是保留下來的工具函式，之後若想「依靜息心率自動決定 BPM」就可以直接用它。
# factor: float = 0.9 這種寫法叫「預設參數」：呼叫時沒給 factor 就自動用 0.9。
# 為什麼乘 0.9：讓音樂比心跳慢一點點，聽的人容易跟著放慢（但不能太慢，所以最低 60）。
# 回傳型別 int | None：可能回傳整數，也可能回傳 None（代表「沒辦法算」，呼叫的人應改用預設 BPM）。
def bpm_from_baseline(hr, factor: float = 0.9, lo: int = 60, hi: int = 80) -> int | None:
    """依靜息心率決定音樂速度：略慢於心率（慢節奏音樂與放鬆有關），限制在 60–80 BPM"""
    # 先嘗試把心率轉成小數；轉不了（例如 None 或 "abc"）就回傳 None
    try:
        hr = float(hr)
    except (TypeError, ValueError):
        return None
    # math.isfinite：排除「無限大 inf」和「不是數字 NaN」這種特殊值；心率也不可能 ≤ 0
    if not math.isfinite(hr) or hr <= 0:
        return None
    # 例：心率 80 → 80 × 0.9 = 72 → 在 60~80 之間 → 72；心率 100 → 90 → 超過 80 → 80
    return int(clamp(round(hr * factor), lo, hi))


# Steerer：每一條 Lyria 音樂串流各有一個（由 app.py 建立），負責「平順地」把音樂帶到新的喚醒度。
# 欄位：
#   session：和 Lyria 的連線（用來送提示詞與設定）
#   types：Google genai 套件的型別模組（用來建立 WeightedPrompt、LiveMusicGenerationConfig 物件）
#   base_prompt 基本風格提示詞；steer 換算設定；fixed 固定設定
#   a：目前（已送出）的喚醒度；target：正在前往的目標喚醒度
#   prompts / config：最後一次送給 Lyria 的提示詞與設定；steps_sent：總共送了幾步
#   _task：正在進行中的漸變工作（asyncio 背景工作）
# 為什麼也用 @dataclass：欄位很多，讓 dataclass 自動產生建構子，app.py 就能寫
#   Steerer(session=..., types=..., base_prompt=..., steer=..., fixed=..., a=..., log=..., on_apply=...)
# 想像成「方向盤」：Steer 是方向盤的規格，Steerer 是真的握著方向盤、慢慢轉動的那個人。
@dataclass
class Steerer:
    """
    在一條 Lyria 串流上執行閉環控制。
    command() 收到新目標 → 取消上一個漸變 → 從目前的喚醒度分小步走到新目標。
    """

    # 沒有預設值的欄位必須寫在前面，而且建立物件時一定要給（dataclass 的規定）
    session: object
    types: object
    base_prompt: str
    steer: Steer
    fixed: dict
    # 有預設值的欄位：起始喚醒度 0.4，偏放鬆一點（剛開始面試時先讓人放鬆）
    a: float = 0.4
    log: object = None          # log(kind, text, **data)
    on_apply: object = None     # 每送一步就呼叫（讓瀏覽器顯示目前參數）
    target: float = 0.4
    # field(default_factory=list)：每建立一個 Steerer，就呼叫 list() 做一個「全新的空 list」。
    #   為什麼不能直接寫 = []：那樣所有 Steerer 會共用同一個 list，一個改了別人也跟著變（常見陷阱），
    #   dataclass 甚至會直接報錯禁止這種寫法。
    prompts: list = field(default_factory=list)
    config: dict = field(default_factory=dict)
    steps_sent: int = 0
    # 一開始沒有任何背景漸變工作，所以是 None
    _task: asyncio.Task | None = None

    # __post_init__：dataclass 自動建構完之後會呼叫這裡；
    # 把目標設成起始喚醒度，並先算好起始的提示詞與設定（這時還沒送給 Lyria）
    # 輸入：無；回傳：無；改變：self.target、self.prompts、self.config。
    # 誰呼叫：Python 自動呼叫（建立 Steerer 物件的那一刻），app.py 之後會用 self.prompts/config 送出第一組參數。
    def __post_init__(self):
        # 剛開始還沒收到任何指令，所以「目標」就是「目前」
        self.target = self.a
        self.prompts, self.config = params_for(self.a, self.base_prompt, self.steer, self.fixed)

    # snapshot：目前狀態的摘要（給監控紀錄與瀏覽器顯示用）
    # 輸出：{ a 目前喚醒度, target 目標, prompts, config, steps 已送步數 }
    # 誰呼叫：apply() 每送一步後傳給 on_apply；app.py 也會用它把狀態寫進監控與回覆瀏覽器。
    def snapshot(self) -> dict:
        # round(..., 3)：取到小數 3 位，畫面上比較好讀，JSON 也比較短
        return {"a": round(self.a, 3), "target": round(self.target, 3), "prompts": self.prompts,
                "config": self.config, "steps": self.steps_sent}

    # apply：真正把喚醒度 a 對應的參數送給 Lyria（一步）。
    # 輸入：a 喚醒度。async = 非同步函式，裡面的 await 會等網路送出完成
    # 送完後更新目前狀態、步數加 1，並呼叫 on_apply 通知（讓瀏覽器看到目前參數）
    # 誰呼叫：_ramp() 的每一步。回傳：無。
    # async def：定義「非同步函式」。呼叫它時不會馬上執行完，而是要用 await 等它；
    #   在 await 等待網路的期間，後端可以先去處理其他事情（例如轉送音訊、回應別的使用者）。
    async def apply(self, a: float):
        # 先算出這個喚醒度對應的提示詞與設定
        prompts, config = params_for(a, self.base_prompt, self.steer, self.fixed)
        # 把每個 {text, weight} dict 轉成 Google 套件要求的 WeightedPrompt 物件：
        #   [... for p in prompts] 是串列推導式（對每個 p 做一次）；
        #   WeightedPrompt(**p)：「**」把 dict 拆成關鍵字參數，等於 WeightedPrompt(text=..., weight=...)
        # await：等到提示詞真的送到 Lyria 才繼續往下
        await self.session.set_weighted_prompts(prompts=[self.types.WeightedPrompt(**p) for p in prompts])
        if config != self.config:   # 密度、明亮度有變才送設定（每次都送完整設定）
            # 兩個 dict 用 != 比較時，會比較裡面每個欄位的值；有任何一個不同就算「有變」
            await self.session.set_music_generation_config(config=self.types.LiveMusicGenerationConfig(**config))
        # 送成功之後才更新目前狀態（如果上面送出時出錯，就不會記成「已經送了」）
        self.a, self.prompts, self.config = a, prompts, config
        self.steps_sent += 1
        # on_apply 是 app.py 傳進來的「回呼函式」：有設定才呼叫，用來把目前參數告訴瀏覽器
        if self.on_apply:
            await self.on_apply(self.snapshot())

    # _ramp：從目前的喚醒度，分 n 步平均地走到 target（漸變）。
    # 輸入：target 目標喚醒度、ramp_sec 總共花幾秒
    # n = 總秒數 ÷ 每步 2 秒（無條件進位，至少 1 步）；例如 10 秒 → 5 步，每步間隔 2 秒
    # 回傳：無。誰呼叫：command() 用 asyncio.create_task 放到背景執行。
    # 如果中途收到新指令，這個工作會被 cancel()，在 await 的地方停下來，不會再送剩下的步驟。
    async def _ramp(self, target: float, ramp_sec: float):
        # 記下起點：之後每一步都從「這次漸變開始時」的位置算，不會越走越歪
        start = self.a
        # math.ceil：無條件進位，例如 ceil(2.5) = 3；max(1, ...) 確保至少走 1 步（ramp 很小時）
        n = max(1, math.ceil(ramp_sec / STEP_SEC))
        # range(1, n + 1) 產生 1, 2, ..., n（range 不包含結尾，所以要 +1）
        for i in range(1, n + 1):
            # 第 i 步的喚醒度 = 起點 + (終點 − 起點) × i/n
            a = start + (target - start) * i / n
            await self.apply(a)
            # 記錄這一步（提示詞只取前 18 個字當名稱，跳過第一個基本風格）
            if self.log:
                # 字典推導式：對每個提示詞 p（[1:] 表示從第 2 個開始），用前 18 字當鍵、權重當值
                #   結果例如 {"Very slow and spar": 1.2, "Steady gentle puls": 0.3}
                w ={p["text"][:18]: p["weight"] for p in self.prompts[1:]}
                # f"..."：f-string，大括號裡的變數會被代入；{a:.2f} 表示顯示到小數點後 2 位
                self.log("step", f"第 {i}/{n} 步：喚醒度 {a:.2f}，密度 {self.config['density']:.2f}、明亮度 {self.config['brightness']:.2f}",
                         a=round(a, 3), weights=w)
            # 最後一步之後就不用再等
            if i < n:
                # asyncio.sleep：非同步地等待（例如 10 秒 ÷ 5 步 = 每步等 2 秒）。
                #   和 time.sleep 不同，它不會讓整個後端停住，等待時音訊轉送照常進行。
                await asyncio.sleep(ramp_sec / n)

    # command：收到瀏覽器的閉環指令（每 5 秒一次）或控制台的手動指令時呼叫。
    # 輸入（只能用關鍵字傳入，因為參數列開頭有 *）：
    #   df 雙耳節拍 Δf（有給就由它換算喚醒度）、arousal 直接指定的喚醒度（沒給 df 時使用）、
    #   ramp 過渡秒數（限制 0–60）、hr 心率與 mode 模式（只用來寫紀錄）
    # 做法：算出目標 → 取消還沒跑完的上一次漸變 → 寫紀錄 → 在背景啟動新的漸變（不等它跑完就回傳）
    # 回傳：新的目標喚醒度（0~1），或 None。
    # 注意這是一般函式（不是 async）：它不等漸變做完就馬上回傳，所以 app.py 可以立刻回覆瀏覽器。
    # 預設 ramp=10.0 秒：配合瀏覽器每 5 秒一次指令、Δf 在 10 秒內漸變（見檔案開頭說明）。
    def command(self, *, df=None, arousal=None, ramp=10.0, hr=None, mode=None) -> float | None:
        """收到閉環指令。回傳新的目標喚醒度（閉環音樂關閉或指令無效時回傳 None）"""
        # 閉環關閉時不理會任何指令，音樂維持固定參數
        if not self.steer.enabled:
            return None
        try:
            # 有 df 就用 Δf 換算；沒有 df 才用直接給的 arousal（控制台手動測試用）
            # 如果 df 和 arousal 都沒給，float(None) 會丟出 TypeError，被下面 except 接住
            target = arousal_from_df(df, self.steer) if df is not None else clamp(float(arousal), 0.0, 1.0)
            # ramp 沒給就用 10 秒；限制最多 60 秒，避免有人送超大數字讓漸變一直不結束
            ramp = clamp(float(ramp if ramp is not None else 10.0), 0.0, 60.0)
        except (TypeError, ValueError):
            # 指令格式不對：直接忽略這次指令，回傳 None
            return None
        self.target = target
        # 如果上一次漸變還沒走完（task 存在、而且還沒 done），就先取消它，
        #   否則兩個漸變會同時送參數給 Lyria、互相打架，音樂會忽高忽低。
        if self._task and not self._task.done():
            self._task.cancel()
        if self.log:
            # dict 的 .get(mode, "手動")：查不到（例如 mode 是 None）時回傳 "手動"
            mode_zh = {"relax": "放鬆模式", "focus": "專注模式"}.get(mode, "手動")
            # isinstance(hr, (int, float))：心率是整數或小數才顯示；{...:.0f} 表示不顯示小數
            hr_txt = f"心率 {float(hr):.0f} BPM → " if isinstance(hr, (int, float)) else ""
            df_txt = f"Δf {float(df):.1f} Hz → " if df is not None else ""
            self.log("loop", f"閉環指令：{hr_txt}{mode_zh}，{df_txt}目標喚醒度 {target:.2f}（{ramp:.0f} 秒內平順過渡）",
                     df=df, hr=hr, mode=mode, target=round(target, 3), ramp=ramp)
        # create_task：把漸變放到背景執行（ramp 是 0 時用 0.01 秒，等於一步直接到位）；
        # 結束時呼叫 _ignore_cancel，安靜地處理被取消或出錯的情況
        # 為什麼不直接 await self._ramp(...)：那樣要等 10 秒才會回傳，期間瀏覽器收不到回覆；
        #   放到背景後，這個函式馬上回傳，漸變自己在背景慢慢跑。
        self._task = asyncio.create_task(self._ramp(target, ramp if ramp > 0 else 0.01))
        # add_done_callback：登記「這個工作結束時（不論成功、出錯或被取消）要呼叫哪個函式」
        self._task.add_done_callback(_ignore_cancel)
        return target

    # close：串流結束時呼叫，取消還在進行中的漸變
    # 輸入：無；回傳：無。誰呼叫：app.py 的 WebSocket 結束（finally 區塊）時。
    # 為什麼需要：連線已經關了，如果漸變還在背景跑，會對已關閉的 Lyria 連線送資料而出錯。
    def close(self):
        if self._task and not self._task.done():
            self._task.cancel()


# _ignore_cancel：背景漸變工作結束時的回呼函式（callback）。
# 呼叫 task.exception() 等於「已經看過這個錯誤了」，
# Python 就不會在背景工作出錯沒人處理時印出「Task exception was never retrieved」警告。
# 輸入：task 剛結束的背景工作（由 asyncio 自動傳入）；回傳：無。
# 誰呼叫：不是我們直接呼叫，而是 asyncio 在 Steerer.command() 建立的漸變工作結束時自動呼叫。
def _ignore_cancel(task: asyncio.Task):
    """漸變被新指令取消是正常的；其他錯誤（例如連線已關）也不要讓後端噴錯"""
    # 被取消的工作不能呼叫 .exception()（會丟出 CancelledError），所以先檢查
    if not task.cancelled():
        # 取出錯誤（沒有錯誤時回傳 None），但不做任何處理，只是「標記為已讀」
        task.exception()
