# paipu-review 스토어 출시 및 코드 서명 실전 매뉴얼

운영자 표기: **CheeseNabe** (국문: 치즈나베 / 일문: ちぃず鍋) · 문의 이메일: `rnchemie@gmail.com`

---

## 1. 웹사이트 필수 URL (스토어 제출용)

배포 도메인을 `https://<도메인>`이라고 할 때 아래 4개 정적 URL은 `Googlebot`·`Applebot`·`Bingbot` 등 자동 심사 봇 접근 시 항상 `HTTP 200`을 반환합니다.

- 개인정보처리방침 (Privacy Policy URL): `https://<도메인>/privacy/`
- 이용약관 (Terms URL): `https://<도메인>/terms/`
- 지원 페이지 (Support URL): `https://<도메인>/support/`
- 계정 삭제 안내 (Account Deletion URL — Google Play 필수): `https://<도메인>/delete-account/`

---

## 2. Windows Edge SmartScreen 차단 해결

### 방법 A. Microsoft Store (MSIX) 출시 — 무료($0), SmartScreen 경고 100% 제거 (최우선 권장)

1. [Microsoft Partner Center](https://partner.microsoft.com/)에서 개인 개발자 계정 등록 (등록비 **$0**, 신분증 인증).
2. 새 앱 이름(`paipu-review`) 예약 후 **제품 관리 → 제품 ID**에서 다음 2개 값을 복사:
   - `Package/Identity/Name` → GitHub Repository Secret `MSIX_IDENTITY_NAME`에 등록
   - `Package/Identity/Publisher` (`CN=...`) → GitHub Repository Secret `MSIX_PUBLISHER`에 등록
3. GitHub Actions → **Build Windows Microsoft Store MSIX** (`windows-msix.yml`) 실행 → `paipu-review-store-vX.Y.Z.msix` 아티팩트 다운로드.
4. Partner Center에 `.msix` 업로드 및 제출 (Microsoft가 자체 신뢰 인증서로 자동 재서명).
5. 심사 통과 후 스토어 URL을 Cloudflare Pages 환경변수 `VITE_MS_STORE_URL`에 등록하면 웹사이트 상단 다운로드 버튼이 자동으로 Microsoft Store로 전환됩니다.

### 방법 B. SignPath Foundation 오픈소스 무료 코드 서명 (GitHub 직접 `.exe`용)

- 루트의 `LICENSE`(MIT), `CODE_SIGNING_POLICY.md`, `README.md` 크레딧 문구, `.github/workflows/windows-app.yml` 조건부 서명 스텝이 모두 준비되어 있습니다.
- [signpath.org/open-source](https://signpath.org/open-source)에서 `Hot6Mania/paipu-review` 저장소로 신청합니다.
- 승인 후 GitHub Repository Secrets에 아래 값을 등록하면 다음 `win-v*` 태그 빌드부터 GitHub Releases `.exe` 파일이 `SignPath Foundation` 신뢰 인증서로 자동 서명됩니다:
  - `SIGNPATH_API_TOKEN`
  - `SIGNPATH_ORGANIZATION_ID`
  - `SIGNPATH_PROJECT_SLUG` (기본값: `paipu-review`)
  - `SIGNPATH_SIGNING_POLICY_SLUG` (기본값: `release-signing`)

---

## 3. Android — Google Play Store 출시 (플로팅 버블 포함)

### 사전 준비
1. [Google Play Console](https://play.google.com/console) 개발자 등록 (일회성 **$25**, 신분증 인증).
2. **Play App Signing** 활성화.
3. GitHub Actions → **Build Android Google Play AAB** (`android-play-aab.yml`) 실행 → `paipu-review-vX.Y.Z-play.aab` 다운로드.
   - `targetSdk = 36` (Android 16)
   - `arm64-v8a` 네이티브 `.so` 16 KB 메모리 페이지 정렬 자동 검증 완료
   - `REQUEST_INSTALL_PACKAGES` 권한 및 자가 업데이터 자동 제거 완료

### 필수 정책 선언 복붙 가이드

#### (1) 포그라운드 서비스 권한 선언 — `FOREGROUND_SERVICE_SPECIAL_USE` (플로팅 빠른 복기 버블)
- **국문 설명**:
  > 사용자가 대국을 마친 뒤 마작 앱에서 패보 링크를 복사하고, 화면 한쪽의 작은 플로팅 버블을 직접 눌러 `paipu-review`로 전환하지 않고도 즉시 백그라운드 로컬 AI 복기를 예약할 수 있는 사용자 명시적 옵트인 기능입니다. 사용자가 설정에서 버블을 켠 경우에만 동작하며, 원할 때 언제든 버블을 드래그해 닫거나 끌 수 있습니다.
- **English Declaration (Play Console 제출 권장)**:
  > Optional user-initiated floating quick-review bubble (`FloatingBubbleService`). After finishing a mahjong game, users can copy a replay URL and tap the floating bubble to immediately queue offline local AI replay analysis without manually switching apps. The service runs only when explicitly enabled by the user, displays a persistent status notification, and can be dismissed at any time.
- **필수 시연 영상 촬영 대본 (30~50초, YouTube 비공개 링크 제출)**:
  1. 앱 설정에서 `빠른 복기 버블` 토글 ON → Android `다른 앱 위에 표시` 권한 허용 화면 보여주기.
  2. 홈 화면/다른 앱에서 패보 URL 텍스트 복사.
  3. 화면 위 플로팅 버블 탭 → 상태 표시 알림과 함께 로컬 복기가 예약/진행되는 모습 보여주기.
  4. 버블을 길게 눌러 닫기(OFF)하여 즉시 종료되는 모습 보여주기.

#### (2) 포그라운드 서비스 권한 선언 — `FOREGROUND_SERVICE_DATA_SYNC` (백그라운드 로컬 AI 복기)
- **English Declaration**:
  > Runs user-initiated offline neural network inference (Epsilon-Prism / Miai / PxR / custom ONNX) on a full mahjong replay log so analysis does not get killed by the OS when the user switches apps during the 10–60 second computation. Displays real-time progress in a foreground notification and stops immediately upon completion.

#### (3) 데이터 보안 (Data Safety) 체크표
- 데이터 수집 여부: **예** (선택적 클라우드 동기화 로그인 사용자에 한함)
  - 개인정보 → 사용자 ID (Discord/GitHub OAuth ID), 이름(표시명/닉네임): **앱 기능 · 계정 관리** (선택적, 전송 시 HTTPS 암호화, 계정 삭제 지원)
  - 앱 활동 → 기타 사용자 생성 콘텐츠(동기화된 패보 복기 기록·북마크): **앱 기능** (선택적)
- 제3자 공유 여부: **아니오** (광고/추적 SDK 없음)
- 사진 및 동영상: **수집 안 함** (국면 제작 사진 인식은 100% 기기 내 오프라인 처리 후 즉시 해제)

#### (4) 콘텐츠 등급 (IARC)
- 실제 금전 도박 / 시뮬레이션 도박 / 베팅 / 인앱 결제: **모두 아니오** (순수 학습·복기 분석 도구).

#### (5) 신규 개인 계정 비공개 테스트 통과 (12명 · 14일)
- **비공개 테스트(Closed Testing)** 트랙에 `.aab` 업로드 → 테스터 이메일 최소 12명(이탈 대비 15~20명 권장) 등록 → 옵트인 링크 공유 → **14일 연속 12명 이상 옵트인 및 실제 앱 실행 유지** → 프로덕션 액세스 신청(심사 약 3~7일).
- 심사 통과 후 Play Store URL을 Cloudflare Pages 환경변수 `VITE_PLAY_STORE_URL`에 등록하면 웹 상단 Android 버튼이 자동으로 Google Play로 전환됩니다.

---

## 4. 백엔드 계정 삭제 API 자체 서버 배포 안내

`converter/authSync.mjs`는 보안 규칙상 공개 Git 저장소에 커밋하지 않으므로, 자체 패보 변환·동기화 서버를 운영 중인 경우 `DELETE /api/auth/account` 변경을 서버에 반영하고 컨테이너를 재빌드합니다:
```bash
scp -i <SSH_KEY_PATH> converter/authSync.mjs <USER>@<SERVER_HOST>:<CONVERTER_DIR>/authSync.mjs
ssh -i <SSH_KEY_PATH> <USER>@<SERVER_HOST> "cd <CONVERTER_DIR> && docker compose up -d --build"
```
