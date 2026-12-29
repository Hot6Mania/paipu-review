# Code Signing Policy

This project provides free, open-source Windows binaries built transparently from source via GitHub Actions.

## Scope & Build Integrity

- Official Windows releases (`paipu-review-setup-win-v*.exe` and Microsoft Store `.msix` packages) are built exclusively from tagged commits in the public repository `Hot6Mania/paipu-review` using GitHub Actions workflows (`.github/workflows/windows-app.yml`, `.github/workflows/windows-msix.yml`).
- Source code is licensed under the MIT License (`LICENSE`).
- Release builds do not include telemetry, adware, or undisclosed closed-source executables.

## Privacy & User Data

- All mahjong replay reviews, local AI model weights, and custom ONNX models are stored and processed strictly on the user's device.
- Optional cloud synchronization occurs only when explicitly initiated by the user via OAuth login. See the published [Privacy Policy](public/privacy/index.html).

## Maintainers & Security

- Maintainer: CheeseNabe (`Hot6Mania`, contact: `rnchemie@gmail.com`)
- All repository maintainers use Multi-Factor Authentication (MFA) on GitHub.
- Free code signing for Windows installers may be provided by the SignPath Foundation (certificate by SignPath.io) or Microsoft Store re-signing for MSIX packages.
