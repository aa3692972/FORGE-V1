#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
ANDROID_DIR="$ROOT/android"
DOWNLOADS="${HOME}/storage/downloads"

if [[ ! -d "$ANDROID_DIR" ]]; then
  echo "ERROR: Android project folder not found: $ANDROID_DIR" >&2
  exit 1
fi
if [[ ! -x "$ANDROID_DIR/gradlew" ]]; then
  chmod +x "$ANDROID_DIR/gradlew"
fi

# Termux storage permission is granted once with: termux-setup-storage
if [[ ! -d "$DOWNLOADS" ]]; then
  echo "ERROR: Downloads folder is unavailable. Run: termux-setup-storage" >&2
  exit 1
fi

# Prefer an SDK already configured by the user; otherwise use common Termux SDK paths.
if [[ -z "${ANDROID_HOME:-}" && -z "${ANDROID_SDK_ROOT:-}" ]]; then
  for candidate in "$HOME/Android/Sdk" "$HOME/android-sdk" "$PREFIX/opt/android-sdk"; do
    if [[ -d "$candidate" ]]; then
      export ANDROID_HOME="$candidate"
      export ANDROID_SDK_ROOT="$candidate"
      break
    fi
  done
fi

cd "$ANDROID_DIR"
echo "Building FORGE Android debug APK..."
./gradlew --no-daemon --stacktrace assembleDebug

APK="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
if [[ ! -f "$APK" ]]; then
  echo "ERROR: Gradle finished but debug APK was not found." >&2
  exit 1
fi
DEST="$DOWNLOADS/FORGE-debug.apk"
cp -f "$APK" "$DEST"
echo
echo "SUCCESS: APK copied to $DEST"
echo "Install it from your Downloads folder."
