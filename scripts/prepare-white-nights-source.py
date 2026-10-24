"""Read-only source preparation for the opt-in Chinese literary experiment.

Usage: <bundled-python> scripts/prepare-white-nights-source.py <rong.pdf> <out>
Requires pdfplumber. Never downloads, changes words, or silently picks an edition.
"""
import hashlib
import json
from pathlib import Path
import re
import sys

import pdfplumber


def prepare(pdf_path, output):
    pdf_path, output = Path(pdf_path), Path(output)
    with pdfplumber.open(pdf_path) as document:
        pages = [page.extract_text() or "" for page in document.pages]
        if len(pages) != 40 or not all(
            word in pages[1] for word in ("荣如德", "上海译文出版社", "2013")
        ):
            raise ValueError("This fixed experiment requires the checked 40-page Rong PDF")
        paragraphs, mapping = [], []
        for number, page in enumerate(document.pages[5:], start=6):
            for line in page.extract_text_lines():
                text = line["text"].strip()
                if not text:
                    continue
                heading = bool(re.fullmatch(r"第[一二三四]夜|早晨", text))
                if heading or line["x0"] > 20 or not paragraphs:
                    paragraphs.append(("# " if heading else "") + text)
                    mapping.append({"startPage": number, "endPage": number})
                else:
                    paragraphs[-1] += text
                    mapping[-1]["endPage"] = number
    full = "\n\n".join(paragraphs) + "\n"
    if re.findall(r"^# .+$", full, re.M) != [
        "# 第一夜", "# 第二夜", "# 第三夜", "# 第四夜", "# 早晨"
    ]:
        raise ValueError("Unexpected chapter sequence")
    split = full.index("# 第三夜")
    texts = {"full": full, "training": full[:split], "heldout": full[split:]}
    output.mkdir(parents=True, exist_ok=True)
    for name, text in texts.items():
        (output / f"rong-{name}.txt").write_text(text, encoding="utf8")
    manifest = {
        "pdfSha256": hashlib.sha256(pdf_path.read_bytes()).hexdigest(),
        "files": {name: {"characters": len(text), "sha256": hashlib.sha256(text.encode()).hexdigest()} for name, text in texts.items()},
        "paragraphPageMap": mapping,
    }
    (output / "reproduction-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8")
    return manifest


if __name__ == "__main__":
    result = prepare(*sys.argv[1:])
    print(json.dumps({"pdfSha256": result["pdfSha256"], "files": result["files"]}, ensure_ascii=False))
