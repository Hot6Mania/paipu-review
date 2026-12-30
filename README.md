# paipu-review

An offline-first Riichi Mahjong replay reviewer, analytics suite, quiz trainer, Board Studio, and local AI tabletop powered by **Epsilon-Prism**, **Miai**, **PxR**, and custom **`paipu-onnx-v1`** models running entirely on your device.

## Key Features

- **100% On-Device AI Inference**: Downloaded and uploaded AI model weights stay strictly on your device (OPFS / IndexedDB on Web, native storage on Windows & Android) and are never uploaded to external servers.
- **Multi-Engine Support**:
  - **Epsilon-Prism**: 4-player (`epsilon-prism-v2`) and 3-player (`epsilon-prism-v3`) models via Rust WASM.
  - **Miai / Mikiri**: 4-player (`A` / `B` / `C` / `H`) and 3-player (`A` / `B` / `C`) `.safetensors` models via WebGPU / WASM (Web & Android) or native multi-threaded C++17 (Windows).
  - **PxR**: 4-player `.pt` models via local inference.
  - **Custom ONNX (`paipu-onnx-v1`)**: Register your own fine-tuned or self-trained ONNX models locally in a sandboxed worker.
- **Replay Import**: Supports replay URLs & IDs from **Mahjong Soul**, **Tenhou**, **Riichi City**, and **hololive Mahjong -HOLOJONG-**, as well as standard MJAI JSONL, Tenhou JSON, and saved `.review.json` files.
- **Offline Photo-to-Board Studio**: Build any mahjong position manually or automatically detect hands, dora indicators, and discards from real-table photos using an on-device YOLO26n ONNX model (images never leave your device).
- **Rich Review & Practice UX**: Dark/Light themes, 4 languages (`en` / `ja` / `zh-tw` / `ko`), multi-model comparison, deal-in risk & expected loss, opponent tenpai probabilities, blunder quiz, What-to-Discard (Nanikiru) PNG export, and 2D/3D Live AI Play.

## Getting Started

1. Open **Settings → Local Models** to download official open-source models directly from GitHub Releases or upload local model files / ZIP archives.
2. Open **Review**, paste a replay URL/ID or drop a replay file, and start local analysis.
3. Completed reviews are saved automatically in **History** and summarized in **AI Stats**; review the same game with multiple models to compare them side by side.

## Development & Build

```bash
npm install
npm run dev
npm test
npm run build
npm run preview
```

To rebuild the WASM inference binaries when needed:

```bash
bash scripts/build-prism-wasm.sh
bash scripts/build-mikiri-wasm.sh
```

## Static Deployment

`npm run build` outputs a standalone static bundle in `dist/`.

### Cloudflare Pages

- **Build command**: `npm run build`
- **Build output directory**: `dist`
- `public/_headers` and `public/_redirects` are included automatically.

### Caddy / Docker

- **Caddy**: Serve `dist/` from `/srv/paipu-review/dist` using `deploy/Caddyfile`.
- **Docker**:
  ```bash
  docker build -f deploy/Dockerfile -t paipu-review .
  docker run -d -p 80:80 -p 443:443 paipu-review
  ```

## Legal & Support

- [Privacy Policy](https://paipu-review.cnabe.stream/privacy/)
- [Terms of Service](https://paipu-review.cnabe.stream/terms/)
- [Support & FAQ](https://paipu-review.cnabe.stream/support/)
- [Account & Data Deletion](https://paipu-review.cnabe.stream/delete-account/)

## License & Credits

- **License**: [MIT License](./LICENSE)
- **Code Signing Policy**: [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md) — Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
- No AI model weights are bundled in this repository; official model downloads fetch directly from their upstream GitHub Releases under each project's original license:
  - **Epsilon-Prism**: [KoutaChan/Epsilon](https://github.com/KoutaChan/Epsilon)
  - **Miai / Mikiri**: [nanomena/mikiri](https://github.com/nanomena/mikiri) (MIT License)
  - **PxR**: [ShintaroMinami/pxr-mahjong](https://github.com/ShintaroMinami/pxr-mahjong)
  - **Mahjong Tile SVGs**: [FluffyStuff/riichi-mahjong-tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles) (CC BY 4.0)
  - **Replay Conversion**: [Equim-chan/tensoul](https://github.com/Equim-chan/tensoul) (MIT License)
