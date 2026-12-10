# tools/copy_interviewers.py：把事先產生好的面試官表情圖片複製進網站，並寫出 interviewers/index.json。
#
# 背景說明：
#   面試官的圖片是用 Agnes 的原型程式（放在 ai/agnes-test）一次產生好的，
#   存在 ai/面試官照片/<面試官編號>/<表情>.png。這支程式不會產生圖片，只負責「搬過來」。
#   網站上的面試官是用「圖片疊加」的方式呈現：底圖是 neutral（平常表情），
#   其他表情（說話、眨眼、微笑……）的圖片疊在它上面切換顯示。
#
# 什麼時候要執行：產生了新的圖片之後，再執行一次：
#   python tools/copy_interviewers.py ../../面試官照片
#
# index.json 會列出每位面試官「實際有哪些表情圖」，
# 網頁讀這份清單，就不會去要求一張不存在的圖片（避免出現 404 錯誤或破圖）。
# 注意：沒給參數時，來源路徑 "../../面試官照片" 是相對於「執行指令時所在的資料夾」，不是相對於這個檔案。
# （下面三個引號包起來的英文是說明文字 docstring，保持原樣不動。）
"""Copy the pre-generated interviewer images into the website and write interviewers/index.json.

The images are made once with the Agnes prototype (ai/agnes-test, saved in ai/面試官照片/<id>/<expr>.png).
Run again after new images are generated:  python tools/copy_interviewers.py ../../面試官照片
index.json lists which expressions exist for each interviewer, so the page never requests a missing file.
"""
# json：寫出 index.json；shutil：複製檔案；sys：讀取命令列參數；Path：處理檔案路徑
import json, shutil, sys
from pathlib import Path

# 支援的表情名稱（也決定在 index.json 裡列出的順序）：
#   neutral 平常表情（底圖，一定要有）、talk 說話、blink 眨眼、smile 微笑、
#   read 低頭看履歷（使用者作答時偶爾出現）、glance 看向筆電（其他時候偶爾出現）
EXPRESSIONS = ["neutral", "talk", "blink", "smile", "read", "glance"]
# 來源資料夾：命令列第一個參數；沒給就用預設的 "../../面試官照片"
src = Path(sys.argv[1] if len(sys.argv) > 1 else "../../面試官照片")
# 目的資料夾：專案根目錄（tools/ 的上一層）底下的 interviewers/
dst = Path(__file__).resolve().parent.parent / "interviewers"
# 建立目的資料夾（已經存在也不報錯）
dst.mkdir(exist_ok=True)
# index：最後要寫進 index.json 的內容，格式是 { 面試官編號: [表情圖片檔名, ...] }
index = {}
# 依名稱排序，逐一處理來源資料夾裡的每個子資料夾（每個子資料夾 = 一位面試官）
for folder in sorted(p for p in src.iterdir() if p.is_dir()):
    # 列出這位面試官「實際存在」的表情圖檔名，例如 ["neutral.png", "talk.png", ...]
    files = [f"{e}.png" for e in EXPRESSIONS if (folder / f"{e}.png").is_file()]
    # 沒有 neutral.png 就跳過這位面試官
    if "neutral.png" not in files:   # 其他表情都是疊在 neutral 底圖上顯示的，所以沒有底圖就不能用
        continue
    # 在目的地建立同名的子資料夾，並把每張圖片複製過去
    # （copy2 會連檔案的修改時間等資訊一起複製）
    (dst / folder.name).mkdir(exist_ok=True)
    for f in files:
        shutil.copy2(folder / f, dst / folder.name / f)
    # 記錄這位面試官有哪些表情
    index[folder.name] = files
# 寫出 interviewers/index.json（UTF-8 編碼，indent=1 讓內容分行比較好讀）
(dst / "index.json").write_text(json.dumps(index, indent=1), encoding="utf-8")
# 同時把結果印在畫面上，方便確認複製了哪些圖片
print(json.dumps(index, indent=1))
