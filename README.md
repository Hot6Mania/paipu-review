# paipu-review

브라우저에 올린 **Epsilon-Prism**, **Miai** 로컬 모델로 서버 없이 마작 패보를 복기하는 웹 서비스입니다.

## 주요 기능

- **브라우저 로컬 모델 실행**: 업로드한 모델 파일은 서버로 전송되지 않고 브라우저 OPFS / IndexedDB에만 보관됩니다.
- **Epsilon-Prism**: 4마 `epsilon-prism-v2`, 3마 `epsilon-prism-v3` 모델을 Rust WASM 엔진으로 브라우저에서 실행합니다.
- **Miai**: 4마 및 3마 `.safetensors` 모델을 WebGPU 우선, 미지원 시 WASM으로 실행합니다.
- **패보 입력**: [PAIPU SELECT](https://paipu-select.onrender.com/)의 `Epsilon-Prism용 전체 JSONL 저장` 파일, 표준 MJAI JSONL, 천봉 JSON, 저장된 `.review.json`을 지원합니다.
- **복기 UI**: `holo-tracker` 패보 복기 뷰어 기반의 다크/라이트 테마, 4개 국어, AI 등급, 방총률·기대타점·상대 텐파이율, 퀴즈 모드, 키보드 단축키, 로컬 국면 편집을 제공합니다.

## 사용 방법

1. **로컬 모델** 탭에서 보유 중인 Epsilon-Prism `.zip` / 폴더 또는 Miai `.safetensors` 파일을 등록합니다.
2. [PAIPU SELECT](https://paipu-select.onrender.com/)에서 `Epsilon-Prism용 전체 JSONL 저장`으로 패보를 내려받습니다.
3. **새 복기** 탭에 패보 파일을 올리고 모델과 시점을 선택한 뒤 복기를 시작합니다.
4. 완료된 복기는 **복기 기록** 탭에 자동 저장되며, 같은 패보를 여러 모델로 복기하면 뷰어 안에서 모델 전환과 비교가 가능합니다.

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

- 이 저장소에는 AI 모델 가중치가 포함되지 않습니다.
- Mikiri: `nanomena/mikiri`, MIT License
- 마작패 SVG: `FluffyStuff/riichi-mahjong-tiles`, CC BY 4.0
- 작혼 패보 변환 모듈: `Equim-chan/tensoul`, MIT License (`converter/vendor/`)
- 복기 뷰어 UI: `holo-tracker`
