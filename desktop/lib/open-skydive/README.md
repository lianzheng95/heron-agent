# Open Skydive in Heron

Adapted from [Valen Team, Open Skydive 0.6.7](https://github.com/Valen-Team/open-skydive/tree/1f3a4a6790e2b361b432883aa96eebaa65fe51c2) under the [Apache License 2.0](LICENSE). The pinned commit is `1f3a4a6790e2b361b432883aa96eebaa65fe51c2`. The three adapted files carry change notices and use CommonJS for Heron's Electron main process.

| Local file | Upstream desktop sources | Changes in Heron |
| --- | --- | --- |
| foreground.cjs | windows.mjs and privacy-windows.mjs | Combined foreground ownership, executable lookup and normalization. Removed other-window enumeration, control functions and persistent PID caching. Clear the path buffer and verify focus again. |
| frame-delta.cjs | frame-delta.mjs | Retain the stateless tile comparator. The caller holds one short-lived frame per approved foreground window. |
| ocr.cjs | ocr.mjs | Retain TSV parsing, merging, environment filtering and two-pass recognition. Invoke only the local Tesseract executable under Program Files. Remove action binding and output caching. |

Heron supplies the consent flow, lifecycle, foreground client-area reader, category rules, statistics, memory review and workbench. No upstream desktop server, control protocol, input injection, voice, hosted inference or model credentials are required. The optional Tesseract executable and language packs are not distributed here.
