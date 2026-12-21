---
"@strange.computer/airlock": patch
---

Reuse the staging `HEAD` commit subject during `airlock export` instead of generating `"Export staging <branch>"`, add `--message` to override the exported commit message, and check exported commit messages against public disclosure patterns.
