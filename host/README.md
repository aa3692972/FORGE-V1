# FORGE (PC host)

Windows desktop app (Electron) that streams games from this PC to the FORGE Android receiver.
The Android project lives next to this folder (`../android`).

## Layout

- `apps/host` — Electron host: main process (`src`), UI (`src/ui`), tests (`test`)
- `packages/shared` — protocol, input and shared types
- `scripts` — Windows build, FFmpeg download, patch tooling
- `tools/relay` — optional relay for streaming from outside the home network

## Run

Needs Windows 10/11, Node.js 22+, pnpm 10.17.1 (Corepack is fine).

- `START_FORGE.bat` — installs, builds and starts the app
- `BUILD.bat` — builds the Windows installer and portable exe into `release\windows`
- `BUILD_APK.bat` — builds the Android receiver from `..\android` into `release\android`
- `pnpm test` — runs the full test suite
- `pnpm patch:make` — builds a patch zip for the in-app patcher
