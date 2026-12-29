# paipu-review

로컬에 저장된 **Epsilon-Prism**, **Miai**, **PxR** 모델로 서버 없이 마작 패보를 복기합니다.

## 주요 기능

- **브라우저 로컬 모델 실행**: 업로드한 모델 파일은 서버로 전송되지 않고 브라우저 OPFS / IndexedDB에만 보관됩니다.
- **Epsilon-Prism**: 4마 `epsilon-prism-v2`, 3마 `epsilon-prism-v3` 모델을 Rust WASM 엔진으로 브라우저에서 실행합니다.
- **Miai**: 4마 및 3마 `.safetensors` 모델을 WebGPU 우선, 미지원 시 WASM으로 실행합니다.
- **패보 입력**: 작혼·천봉 패보 URL 변환, 표준 MJAI JSONL, 천봉 JSON, 저장된 `.review.json`을 지원합니다.
- **복기 UI**: 다크/라이트 테마, 4개 국어, AI 등급, 방총률·기대타점·상대 텐파이율, 퀴즈 모드, 키보드 단축키, 로컬 국면 편집을 제공합니다.

## 사용 방법

1. **로컬 모델** 탭에서 공식 Epsilon-Prism, Miai 모델을 바로 받거나 보유 중인 모델 파일을 등록합니다.
2. **새 복기** 탭에서 패보 URL을 변환하거나 패보 파일을 올리고 복기를 시작합니다.
3. 완료된 복기는 **복기 기록** 탭에 자동 저장되며, 같은 패보를 여러 모델로 복기하면 뷰어 안에서 모델 전환과 비교가 가능합니다.

## 개발 및 빌드

```bash
npm install
npm run dev
npm test
npm run build
npm run preview
```

WASM 바이너리 재빌드가 필요할 때:

```bash
bash scripts/build-prism-wasm.sh
bash scripts/build-mikiri-wasm.sh
```

## 정적 배포

`npm run build`로 생성되는 `dist/`를 그대로 정적 호스팅하면 됩니다.

### Cloudflare Pages

- Build command: `npm run build`
- Build output directory: `dist`
- Custom domain: 원하는 도메인 연결
- `public/_headers`, `public/_redirects`가 빌드에 자동 포함됩니다.

### Caddy / Docker

- Caddy: `dist/`를 `/srv/paipu-review/dist`에 배치하고 `deploy/Caddyfile`을 적용합니다.
- Docker:
  ```bash
  docker build -f deploy/Dockerfile -t paipu-review .
  docker run -d -p 80:80 -p 443:443 paipu-review
  ```

## 패보 URL 변환 서버

중국 서버(`game.maj-soul.com`) 계정을 이용한 자체 패보 URL 변환 서버가 `converter/`에 포함되어 있습니다.

```bash
cd converter
cp .env.example .env
# .env에 ALLOWED_ORIGINS, MAJSOUL_ACCOUNT, MAJSOUL_PASSWORD 설정
npm install
npm start
```

프론트엔드 `.env` 또는 Cloudflare Pages 환경 변수에 `VITE_CONVERT_API_URL`을 등록하면 `새 복기` 화면에서 작혼 URL을 바로 변환해 복기할 수 있습니다.

## 라이선스 및 크레딧

- **License**: [MIT License](./LICENSE)
- **Code Signing Policy**: [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md) — Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
- 이 저장소에는 AI 모델 가중치가 포함되지 않으며, 공식 모델 다운로드 기능은 아래 원 저장소의 GitHub Releases 링크를 직접 참조합니다.
- Epsilon-Prism (모델 Releases 링크 참조): [KoutaChan/Epsilon](https://github.com/KoutaChan/Epsilon)
- Miai / Mikiri (추론 엔진 · 모델 Releases 링크 참조): [nanomena/mikiri](https://github.com/nanomena/mikiri) (MIT License)
- PxR (모델 Releases 링크 참조): [ShintaroMinami/pxr-mahjong](https://github.com/ShintaroMinami/pxr-mahjong)
- 마작패 SVG: [FluffyStuff/riichi-mahjong-tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles) (CC BY 4.0)
- 작혼 패보 변환 모듈: [Equim-chan/tensoul](https://github.com/Equim-chan/tensoul) (MIT License)
