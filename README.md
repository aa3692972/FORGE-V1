# FORGE

Stream games from your Windows PC to your Android phone.

- `host/` — PC app (Electron): captures the game, pairs with the phone, handles input and updates
- `android/` — phone receiver app (Kotlin + WebView screens)

## Use it

1. **PC:** double-click `START_FORGE.bat` (needs Windows 10/11 and Node.js 22+; it sets up pnpm and FFmpeg itself).
2. **Phone app:** double-click `BUILD_APK.bat` (needs JDK 17 and the Android SDK). The first run creates your private
   signing key. Install `host\release\android\app-arm64-v8a-release.apk` on the phone.
3. In the PC app turn pairing on, then on the phone type the 6-digit PIN or scan the QR code. Phone and PC must be on
   the same Wi-Fi the first time.

Details for each part are in `host/README.md`. Back up `android/forge-release.jks` and `android/keystore.properties`:
phone updates only install over the old version if they are signed with the same key.

`host\BUILD.bat` (Windows installer) needs the `host/scripts/release` folder, which is not in this project yet.

## Built-in player and engine

The phone app now contains the Moonlight player (no second app, no second icon) and the PC app starts the Sunshine engine by
itself. Build the phone app with `BUILD_ON_PHONE.md` (GitHub builds it) or on a PC with `BUILD_APK.bat`. The PC installer needs
`host\scripts\get-sunshine.ps1` run once first. Private use only: both are GPL-3.0 (see `THIRD_PARTY_NOTICES.md`).

## Best streaming quality

For the lowest delay, FORGE can hand the stream to a separate streaming engine on the PC and a separate player app on the phone. Setup is in `STREAMING_SETUP.md`.

## Open-source licenses

FORGE uses open-source software (FFmpeg, node-datachannel, OkHttp and others). Credits and license terms are in
`THIRD_PARTY_NOTICES.md`. Ship that file with every installer and APK.
