---
name: open-code-review
description: "Optional multi-agent OCR static/semantic scan via skills/open-code-review/tools/run-ocr.sh; feeds findings into LoopX change-quality without blocking default pipeline."
---

# Open Code Review (Optional)

Run `skills/open-code-review/tools/run-ocr.sh` only when `--with-ocr` is requested or extra cross-check coverage is desired. Output is advisory and never replaces `loopx change-quality` or `code-review`.
