"""Copy the pre-generated interviewer images into the website and write interviewers/index.json.

The images are made once with the Agnes prototype (ai/agnes-test, saved in ai/面試官照片/<id>/<expr>.png).
Run again after new images are generated:  python tools/copy_interviewers.py ../../面試官照片
index.json lists which expressions exist for each interviewer, so the page never requests a missing file.
"""
import json, shutil, sys
from pathlib import Path

EXPRESSIONS = ["neutral", "talk", "blink", "smile", "read", "glance"]
src = Path(sys.argv[1] if len(sys.argv) > 1 else "../../面試官照片")
dst = Path(__file__).resolve().parent.parent / "interviewers"
dst.mkdir(exist_ok=True)
index = {}
for folder in sorted(p for p in src.iterdir() if p.is_dir()):
    files = [f"{e}.png" for e in EXPRESSIONS if (folder / f"{e}.png").is_file()]
    if "neutral.png" not in files:   # every other expression is shown on top of the neutral portrait
        continue
    (dst / folder.name).mkdir(exist_ok=True)
    for f in files:
        shutil.copy2(folder / f, dst / folder.name / f)
    index[folder.name] = files
(dst / "index.json").write_text(json.dumps(index, indent=1), encoding="utf-8")
print(json.dumps(index, indent=1))
