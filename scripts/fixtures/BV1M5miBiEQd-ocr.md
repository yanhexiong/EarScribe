# BV1M5miBiEQd held-out subtitle references

- Public source: https://www.bilibili.com/video/BV1M5miBiEQd/
- Title: 【官方双语】2025年 拨号上网体验有多烂？ #linus谈科技
- Uploader: LinusTechTips, Bilibili UID 12434430; public video duration 921.663 seconds.
- Recorded on 2026-10-18 by visually inspecting the actual source frames, before attempting the API evaluation. References were not copied from an OCR hypothesis. No media is committed.
- Fourteen timestamps, twelve English-caption frames and two blank-caption frames. Samples include website prose behind subtitles, an inset video on a black band, and the end-card store logo.
- The main layout is still Chinese above English. This is a second-video/content holdout, **not** evidence for a reversed subtitle-language layout.
- Scoring follows `scripts/lib/ocr-audit.ts`: case/punctuation normalized; numbers and contractions retained. Empty-caption frames measure false positives separately.

Run the configured provider explicitly:

```bash
pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video VIDEO.mp4 \
  --references scripts/fixtures/BV1M5miBiEQd-ocr.json \
  --batch-size 7 --output test-results/holdout-new-run --yes
```

Omit `--yes` for a dry run. `--mock` checks the harness only and never measures recognition quality. The 2026-10-18 real attempt sent the first seven images in one request and received HTTP 522; the remaining seven were not sent. No holdout WER or exact-match result is available. See `docs/ACCEPTANCE_20261018.md`.
