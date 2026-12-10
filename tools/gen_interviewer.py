# tools/gen_interviewer.py：用 Agnes AI 的 API 產生「AI 面試官」的照片和循環播放的影片。
#
# 這是開發者在自己電腦上執行一次的工具，不是網站的一部分（網站執行時不會用到它）。
# 產生出來的圖片和影片會存進 assets/interviewer/，之後由網站當作一般靜態檔案提供。
#
# API 金鑰從環境變數 AGNES_API_KEY 讀取，不會寫進任何檔案，
# 所以程式碼倉庫（repository）和網站前端都不會出現任何秘密資料。
#
# 使用流程（兩個步驟）：
#   步驟 1：python tools/gen_interviewer.py image
#           產生一張面試官照片 portrait.png；不滿意就重跑，直到滿意為止。
#   步驟 2：python tools/gen_interviewer.py video
#           以那張照片為起點和終點，產生兩段影片：idle.mp4（聆聽中）和 talk.mp4（說話中）。
#           也可以只重做其中一段，例如：python tools/gen_interviewer.py video talk
#
# 兩段影片的第一格和最後一格都是同一張照片，所以循環播放時看不出接縫，
# 網頁在「聆聽」和「說話」兩段影片之間切換時也很順。
#
# 只用 Python 內建的標準函式庫，不需要用 pip 安裝任何套件。
# （下面三個引號包起來的英文是「說明文字」docstring，不帶參數執行時會印出來，所以保持原樣不動。）
"""Generate the AI interviewer's portrait and video loops with the Agnes AI API.

Run this once on your own computer. It is a developer tool, not part of the website.
The API key is read from the AGNES_API_KEY environment variable and is never written
to any file, so nothing secret ends up in the repository or the front end.

Output (served as static files by the site):
    assets/interviewer/portrait.png   still image, also the poster while videos load
    assets/interviewer/idle.mp4       listening loop (blinks, small nods)
    assets/interviewer/talk.mp4       speaking loop (mouth moves), played while the question is read aloud
    assets/interviewer/portrait.json  the portrait's hosted URL (needed by step 2)

Usage (Windows PowerShell):
    $env:AGNES_API_KEY = "your key"
    python tools/gen_interviewer.py image      # step 1: re-run until you like the portrait
    python tools/gen_interviewer.py video      # step 2: make both loops from that portrait
    python tools/gen_interviewer.py video talk # remake only one loop

Both loops start AND end on the same portrait frame (first_frame = last_frame), so they
loop without a visible jump and the page can switch between them smoothly.

Standard library only: no pip install needed.
"""

# 匯入用到的標準函式庫：
#   json：讀寫 JSON 格式資料
#   os：讀取環境變數（API 金鑰）
#   sys：讀取命令列參數、遇到錯誤時結束程式
#   time：暫停等待、計算經過時間
#   urllib.error / urllib.request：送出網路請求（呼叫 API、下載檔案）
#   pathlib.Path：用物件的方式處理檔案路徑
# （import 就是「把別人寫好的工具箱拿進來用」；這些都是 Python 安裝時就內建的，不用另外下載）
import json
import os
import sys
import time
# urllib 是 Python 內建、專門處理網址和網路請求的工具箱：urllib.error 處理網路錯誤，urllib.request 負責送出請求
import urllib.error
import urllib.request
# from ... import ...：只從 pathlib 工具箱拿出 Path 這一個工具，之後可以直接寫 Path，不用寫成 pathlib.Path
from pathlib import Path

# Agnes API 的網址開頭
# 全部大寫的變數名稱是 Python 的慣例，代表「常數」：設定一次之後，程式執行時不會再改它
BASE = "https://apihub.agnes-ai.com"
# 產生圖片用的模型
IMAGE_MODEL = "agnes-image-2.5-flash"   # 目前免費
# 產生影片用的模型
VIDEO_MODEL = "agnes-video-2.5-flash"   # 目前免費；只支援 720P 解析度
# 圖片和影片的長寬比
RATIO = "4:3"                            # 和網頁上視訊畫面方塊的比例一樣
# 輸出資料夾：這支程式所在的 tools/ 往上一層（專案根目錄）底下的 assets/interviewer/
# __file__ 是這支程式檔案自己的路徑；resolve() 把它轉成完整的絕對路徑；
# .parent 是「上一層資料夾」：第一次 .parent 得到 tools/，第二次 .parent 得到專案根目錄；
# 在 Path 物件之間用 / 代表「再往下接一層資料夾」，所以最後得到 專案根目錄/assets/interviewer
OUT = Path(__file__).resolve().parent.parent / "assets" / "interviewer"

# 產生面試官照片用的提示詞（prompt，也就是交給 AI 的文字描述）。
# 描述的是一位虛構的人物（不是真人）：30 多歲的東亞女性、穿深藍色西裝外套、
# 在明亮的辦公室裡、像視訊鏡頭拍到的樣子、嘴巴閉著、看著鏡頭，畫面中不要有文字或浮水印。
# 想改變面試官的外觀，就修改這段文字。
# 寫法說明：外面用小括號包起來，裡面好幾段字串並排，Python 會自動把它們接成一個長字串；
# 所以每一段結尾都要留一個空格，接起來的字才不會黏在一起。
PORTRAIT_PROMPT = (
    # 第 1 段：寫實照片風格、像視訊通話的畫面、一位虛構的專業面試官
    "Photorealistic webcam video-call frame of a fictional professional job interviewer, "
    # 第 2 段：外觀 —— 30 多歲後段的東亞女性、及肩深色頭髮、深藍西裝外套配白襯衫
    "East Asian woman in her late 30s, shoulder-length dark hair, navy blazer over a white blouse, "
    # 第 3 段：表情 —— 友善但專注、嘴巴閉著、直視鏡頭
    "friendly but focused neutral expression, mouth closed, looking straight into the camera, "
    # 第 4 段：構圖 —— 頭和肩膀在畫面中央、頭頂上方留一點空間、坐在明亮現代辦公室的桌前
    "head and shoulders centered with some space above the head, sitting at a desk in a bright modern office, "
    # 第 5 段：背景與光線 —— 模糊的植物和窗戶、柔和的自然光、筆電鏡頭的平視角度
    "softly blurred background with a plant and a window, soft natural daylight, eye-level laptop webcam angle, "
    # 第 6 段：細節 —— 皮膚質感真實；不要出現文字、標誌或浮水印
    "realistic skin texture, no text, no logos, no watermark"
)

# 兩段循環影片各自的提示詞（名稱 → 動作描述）：
#   "idle"（聆聽中）：專心聽應徵者說話，自然眨眼、輕輕點頭、嘴巴閉著。
#   "talk"（說話中）：正在提問，嘴唇和下巴自然開合、輕微挑眉，手不要遮到臉。
# 兩段都要求鏡頭固定不動、不剪接，而且結尾要回到和開頭完全一樣的姿勢，這樣才能無縫循環。
# CLIPS 是一個「字典」（dict）：用 { 鍵: 值 } 存放資料，這裡的鍵是影片名稱、值是提示詞。
# 之後用 CLIPS["idle"] 就能拿到 idle 那段的提示詞。
CLIPS = {
    # idle（聆聽中）的提示詞：專心聽、自然眨眼、輕輕點頭、嘴巴閉著、鏡頭不動、最後回到開頭姿勢
    "idle": (
        "The interviewer listens attentively to a candidate on a video call: natural blinking, "
        "small slow nods, slight breathing movement, mouth stays closed, keeps eye contact with the camera. "
        "Static camera, no zoom, no camera movement, no cuts. Returns to the exact starting pose at the end."
    ),
    # talk（說話中）的提示詞：嘴唇和下巴像在說話一樣動、眨眼、輕微挑眉、手不要遮臉、最後閉嘴回到開頭姿勢
    "talk": (
        "The interviewer calmly asks a question on a video call: lips and jaw move naturally as if speaking, "
        "natural blinking, subtle head movement and a light eyebrow raise, keeps eye contact with the camera. "
        "Static camera, no zoom, no camera movement, no cuts, no hand gestures covering the face. "
        "Returns to the exact starting pose with mouth closed at the end."
    ),
}
# 每段影片的長度（秒）。注意 API 要求的是「字串」不是數字
CLIP_SECONDS = "6"   # 可以設定 "4" 到 "12"


# 呼叫 Agnes API 的共用函式。
#   method：HTTP 方法，"POST"（送出工作）或 "GET"（查詢進度）
#   url：完整的 API 網址
#   body：要送出的資料（Python 字典），會轉成 JSON；GET 時不用給
#   timeout：最多等幾秒（預設 360 秒，因為產生圖片可能比較久）
# 回傳：API 回應的 JSON，轉成 Python 字典。
# 出錯時會印出錯誤原因並直接結束整個程式（sys.exit）。
# 什麼時候被呼叫：make_image 送出圖片工作、make_clip 送出影片工作和查詢進度時，都會用到它。
# def 是「定義函式」的意思；body=None、timeout=360 是「預設值」，呼叫時沒有給就用這個值。
def api(method, url, body=None, timeout=360):
    # 從環境變數讀取金鑰；沒設定就提醒使用者並結束
    # os.environ.get(...)：讀取環境變數，沒有設定時會得到 None（代表「沒有東西」）
    key = os.environ.get("AGNES_API_KEY")
    if not key:
        # sys.exit(文字)：印出這段文字並立刻結束整個程式
        sys.exit("Set the AGNES_API_KEY environment variable first.")
    # 有 body 就轉成 JSON 再轉成位元組（網路傳的是位元組）；沒有就送空的
    # json.dumps 把 Python 字典變成 JSON 文字，.encode() 再把文字變成位元組（預設 UTF-8）；
    # 「A if 條件 else B」是一行版的 if / else：條件成立就得到 A，否則得到 B
    data = json.dumps(body).encode() if body is not None else None
    # 建立請求：金鑰放在 Authorization 標頭（Bearer 格式），並說明內容是 JSON
    # 這裡只是「準備好」一個請求物件，還沒有真的送出去
    req = urllib.request.Request(url, data=data, method=method, headers={
        # headers（標頭）是附在請求上的額外資訊；"Bearer " + key 用 + 把兩段字串接在一起
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
    })
    # try / except：先嘗試執行 try 底下的程式；如果中途出現指定的錯誤，就跳到 except 底下處理，程式不會直接當掉
    try:
        # 送出請求、讀取回應並解析 JSON；with 會在用完後自動關閉連線
        with urllib.request.urlopen(req, timeout=timeout) as r:
            # r.read() 讀出回應的全部內容（位元組）；json.loads 把 JSON 文字轉回 Python 字典；return 把結果交回給呼叫的人
            return json.loads(r.read())
    # HTTPError：伺服器有回應，但回的是錯誤狀態碼（例如 401、429）；as e 把錯誤資訊存進變數 e
    except urllib.error.HTTPError as e:
        # 伺服器回傳錯誤狀態碼：依常見的錯誤碼附上提示
        #   401 金鑰無效、402 餘額不足或沒有這個模型的權限、429 請求太頻繁（等一分鐘再試）、400 參數錯誤
        # 先建立一個「錯誤碼 → 說明」的字典，再用 .get(e.code, "") 查表：查得到就拿說明，查不到就用空字串
        hint = {401: "invalid API key", 402: "no balance / no access to this model",
                429: "rate limit, wait a minute and retry", 400: "bad parameters"}.get(e.code, "")
        # 印出狀態碼、提示和伺服器回的錯誤內容，然後結束程式
        # f"..." 是 f-string：大括號 {} 裡的變數會被代入成文字；\n 是換行；
        # e.read().decode(errors='replace') 把伺服器回的錯誤內容轉成文字，遇到看不懂的字元就用替代符號，不會當掉
        sys.exit(f"HTTP {e.code} {hint}\n{e.read().decode(errors='replace')}")


# 從網址下載檔案，存到指定路徑。
#   url：檔案的網址（API 產生完成後給的網址）
#   path：要存檔的位置（Path 物件）
# 存好後印出相對於專案根目錄的路徑和檔案大小（KB）。
# 輸出：沒有回傳值，結果是硬碟上多了一個檔案。
# 什麼時候被呼叫：make_image 下載照片、make_clip 下載影片時。
def download(url, path):
    # 加上 User-Agent 標頭（說明是哪個程式在下載），有些伺服器沒有這個標頭會拒絕請求
    req = urllib.request.Request(url, headers={"User-Agent": "gen-interviewer"})
    # urlopen 真正送出請求；timeout=300 最多等 300 秒（5 分鐘），因為影片檔比較大
    with urllib.request.urlopen(req, timeout=300) as r:
        # write_bytes：把下載到的位元組原封不動寫進檔案（圖片、影片都是二進位檔，不能當文字處理）
        path.write_bytes(r.read())
    # relative_to(...)：把完整路徑改成「相對於專案根目錄」的短路徑，印出來比較好讀；
    # st_size 是檔案大小（單位是位元組），// 1024 是「整數除法」，換算成 KB 並捨去小數
    print(f"saved {path.relative_to(OUT.parent.parent)} ({path.stat().st_size // 1024} KB)")


# 步驟 1：產生面試官照片。
# 呼叫圖片 API → 下載 portrait.png → 把圖片在網路上的網址和提示詞存進 portrait.json。
# 步驟 2 做影片時需要這個網址（影片 API 要用網址指定第一格和最後一格的畫面）。
# 輸入：沒有。輸出：沒有回傳值，結果是 portrait.png 和 portrait.json 兩個檔案。
# 什麼時候被呼叫：在命令列執行 python tools/gen_interviewer.py image 時。
def make_image():
    # 先印一行訊息，讓使用者知道程式正在跑（產生圖片需要等一下）
    print("Generating portrait...")
    # 送出 POST 請求到「產生圖片」的網址；第三個參數（大括號那一整包）是要送給 API 的設定
    res = api("POST", BASE + "/v1/images/generations", {
        # 用哪個模型、要畫什麼（提示詞）
        "model": IMAGE_MODEL,
        "prompt": PORTRAIT_PROMPT,
        "size": "1K",                       # 在 4:3 比例下是 1152x864 像素
        # 長寬比（4:3）
        "ratio": RATIO,
        # 要求 API 回傳圖片的「網址」，而不是把整張圖片的資料直接塞在回應裡
        "extra_body": {"response_format": "url"},
    })
    # 從回應中取出第一張圖片的網址
    # 回應的格式大致是 {"data": [{"url": "..."}]}：["data"] 取出清單，[0] 取第一張，["url"] 取它的網址
    url = res["data"][0]["url"]
    # 建立輸出資料夾（parents=True：上層資料夾不存在也一起建立；exist_ok=True：已經存在也不報錯）
    OUT.mkdir(parents=True, exist_ok=True)
    # 把圖片下載下來，存成 assets/interviewer/portrait.png
    download(url, OUT / "portrait.png")
    # 記下網址和提示詞，給步驟 2 使用（indent=2 讓 JSON 排版比較好讀）
    (OUT / "portrait.json").write_text(json.dumps({"url": url, "prompt": PORTRAIT_PROMPT}, indent=2))
    # 提示使用者下一步要做什麼
    print("Open assets/interviewer/portrait.png. Not happy? Run 'image' again. Happy? Run 'video'.")


# 產生一段循環影片（"idle" 或 "talk"）。
#   name：影片名稱，必須是 CLIPS 裡的其中一個
#   image_url：面試官照片的網址，同時當作影片的第一格和最後一格
# 影片產生需要好幾分鐘，所以流程是：先送出「工作」拿到工作編號 → 每 3 秒查詢一次進度
#（這種反覆查詢的做法叫「輪詢」polling）→ 完成後下載 mp4；失敗或超過 20 分鐘就結束程式。
# 輸出：沒有回傳值，結果是 <name>.mp4 影片檔。
# 什麼時候被呼叫：make_videos 會對每一段要做的影片各呼叫一次。
def make_clip(name, image_url):
    print(f"Generating '{name}' loop (this can take a few minutes)...")
    # 送出「產生影片」的工作；API 不會等影片做好才回應，而是先回傳一個工作編號
    task = api("POST", BASE + "/v1/videos", {
        # 用哪個影片模型、影片內容的提示詞（從 CLIPS 字典依名稱取出）
        "model": VIDEO_MODEL,
        "prompt": CLIPS[name],
        # keyframe（關鍵影格）模式：由我們指定開頭和結尾的畫面，AI 負責補出中間的動作
        "mode": "keyframe",
        "first_frame": image_url,
        "last_frame": image_url,          # 頭尾用同一張畫面 = 可以無縫循環播放
        # 影片長度、解析度（720P）、長寬比
        "seconds": CLIP_SECONDS,
        "size": "720P",
        "aspect_ratio": RATIO,
    })
    # API 回傳的工作編號，用來查詢進度
    vid = task["video_id"]
    # 查詢進度用的網址
    # f-string 把網址開頭、工作編號、模型名稱組起來；? 後面是「查詢參數」，多個參數之間用 & 分隔
    poll = f"{BASE}/agnesapi?video_id={vid}&model_name={VIDEO_MODEL}"
    # 記下開始時間，用來顯示已經過了幾秒、以及判斷是否逾時
    started = time.time()
    # while True 是「無限迴圈」：會一直重複，直到遇到 return（完成）或 sys.exit（失敗、逾時）才離開
    while True:
        # 每次查詢前先等 3 秒，避免查得太頻繁
        time.sleep(3)
        # 用 GET 查詢目前進度，每次最多等 60 秒
        st = api("GET", poll, timeout=60)
        # .get("status")：從字典取出 status 欄位；如果沒有這個欄位會得到 None，不會出錯
        status = st.get("status")
        # 印出目前狀態、進度百分比和已經過的秒數
        # st.get('progress', 0)：沒有 progress 欄位時用 0；int(...) 把有小數的秒數轉成整數，印出來比較好讀
        print(f"  {name}: {status} {st.get('progress', 0)}%  ({int(time.time() - started)} s)")
        # 完成：下載影片存成 <name>.mp4，結束這個函式
        if status == "completed":
            download(st["url"], OUT / f"{name}.mp4")
            # return 會結束整個函式、回到呼叫它的地方，所以也就離開了 while 迴圈
            return
        # 失敗：印出 API 給的錯誤訊息並結束程式
        if status == "failed":
            # (st.get('error') or {})：如果沒有 error 欄位（得到 None），就改用空字典 {}，
            # 這樣後面的 .get('message') 才不會因為對 None 取值而出錯
            sys.exit(f"'{name}' failed: {(st.get('error') or {}).get('message')}")
        # 超過 1200 秒（20 分鐘）還沒好：放棄，印出工作編號方便之後追查
        # time.time() - started = 從開始到現在已經過了幾秒
        if time.time() - started > 1200:
            sys.exit(f"'{name}' timed out. Task id: {vid}")


# 步驟 2：產生影片。
#   only：只想重做某一段時給它名稱（例如 "talk"）；不給（None）就兩段都做
# 會先讀取步驟 1 存下的 portrait.json 取得照片網址；找不到就提醒先執行 image。
# 輸出：沒有回傳值，結果是 idle.mp4 和 talk.mp4（或只有指定的那一段）。
# 什麼時候被呼叫：在命令列執行 python tools/gen_interviewer.py video（可以再加 idle 或 talk）時。
def make_videos(only=None):
    # 步驟 1 存下來的 portrait.json 的路徑
    meta = OUT / "portrait.json"
    # .exists() 檢查檔案存不存在；不存在代表還沒做過步驟 1
    if not meta.exists():
        sys.exit("Run 'image' first.")
    # 讀出檔案文字 → 用 json.loads 轉成字典 → 取出 "url" 欄位（照片網址）
    url = json.loads(meta.read_text())["url"]
    # 有指定 only 就只處理那一段；否則逐一處理 CLIPS 裡的每一段（idle、talk）
    # [only] 是只有一個元素的清單；對字典 CLIPS 跑 for 迴圈時，會依序拿到它的每一個鍵（"idle"、"talk"）
    for name in ([only] if only else CLIPS):
        # 名稱打錯：列出可以選的名稱並結束
        if name not in CLIPS:
            # ', '.join(CLIPS) 把所有影片名稱用「逗號 + 空格」接成一串文字，例如 idle, talk
            sys.exit(f"Unknown clip '{name}'. Choose from: {', '.join(CLIPS)}")
        # 產生這一段影片；make_clip 會一直等到影片完成才回來，再處理下一段
        make_clip(name, url)
    # 全部完成，提醒使用者重新整理網頁
    print("Done. Reload the interview page to see the interviewer.")
    # 提醒：API 給的照片網址可能過一段時間就失效，失效時要從步驟 1 重來
    print("If the portrait URL has expired (HTTP 400/404 here), run 'image' again, then 'video'.")


# 程式進入點：只有「直接執行這個檔案」時才會跑下面這段（被別的程式 import 時不會跑）。
# 依照命令列的第一個參數決定要做什麼：
#   image → 產生照片；video → 產生影片（第二個參數可指定只做哪一段）；
#   其他或沒給參數 → 印出檔案開頭的英文使用說明（__doc__ 就是那段 docstring）
# __name__ 是 Python 自動設定的變數：直接執行這個檔案時，它的值是 "__main__"；被別的程式 import 時則是模組名稱
if __name__ == "__main__":
    # sys.argv 是命令列參數的清單：sys.argv[0] 是程式檔名，sys.argv[1] 是第一個參數（例如 image）；
    # 沒有給參數時 len(sys.argv) 只有 1，就用空字串，避免取不存在的位置而出錯
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    # if / elif / else 由上往下檢查，只會執行第一個條件成立的那一段
    if cmd == "image":
        # 第一個參數是 image：執行步驟 1
        make_image()
    elif cmd == "video":
        # 第一個參數是 video：執行步驟 2；有第二個參數（例如 talk）就只做那一段，沒有就傳 None 代表兩段都做
        make_videos(sys.argv[2] if len(sys.argv) > 2 else None)
    else:
        # 其他情況：印出使用說明
        print(__doc__)
