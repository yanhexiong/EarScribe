"""Read local bilingual captions at every original cue involved in a dedup merge.
No remote inference. Original English is frozen; Chinese is newly measured, not historical API output.
"""

import argparse
import json
import re
import subprocess
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["video", "cues", "output", "python", "ffmpeg"]:
    p.add_argument("--" + k, required=True)
a = p.parse_args()
d = json.loads(Path(a.cues).read_text())
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
log = (out / "ocr.log").open("w")
proc = subprocess.Popen(
    [a.python, "scripts/subtitle-ocr.py"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=log,
    text=True,
)
rows = []
try:
    for i, c in enumerate(d["inputCues"]):
        if not any(
            c["startMs"] < m["endMs"] and c["endMs"] > m["startMs"]
            for m in d["changes"]
        ):
            continue
        at = min(c["endMs"] - 1, c["startMs"] + 125)
        image = out / f"{at}.jpg"
        subprocess.run(
            [
                a.ffmpeg,
                "-v",
                "error",
                "-y",
                "-ss",
                str(at / 1000),
                "-i",
                a.video,
                "-frames:v",
                "1",
                "-vf",
                "crop=iw:ih*0.18:0:ih*0.82,scale=960:-1",
                str(image),
            ],
            check=True,
        )
        proc.stdin.write(
            json.dumps({"id": str(i), "path": str(image), "bilingual": True}) + "\n"
        )
        proc.stdin.flush()
        result = json.loads(proc.stdout.readline())
        if "error" in result:
            raise RuntimeError(result["error"])
        zh = [l for l in result["lines"] if re.search("[\u3400-\u9fff]", l["text"])]
        # The translation directly above English is the lowest Chinese caption row.
        selected = max(zh, key=lambda l: l["y"]) if zh else None
        rows.append(
            {
                "cue": i,
                "atMs": at,
                "text": c["text"],
                "translation": selected["text"] if selected else "",
                "lines": result["lines"],
            }
        )
        (out / "translations.json").write_text(
            json.dumps(rows, ensure_ascii=False, indent=2)
        )
        print(json.dumps({"cue": i, "processed": len(rows)}), flush=True)
finally:
    proc.stdin.close()
    proc.wait()
    log.close()
