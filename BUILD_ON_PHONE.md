# Build the FORGE phone app from your phone (no PC)

The phone app now contains Moonlight, which needs Android's C++ toolkit (NDK 29) and Gradle 9. That is heavy for Termux,
so let GitHub build it for free. Your code stays private.

1. Make a free GitHub account, then a **private** repository named `forge`.
2. In Termux, inside this project folder:
   ```
   pkg install git
   git init -b main
   git add -A
   git commit -m "FORGE"
   git remote add origin https://github.com/YOURNAME/forge.git
   git push -u origin main
   ```
   When asked for a password, paste a **personal access token** (GitHub, Settings, Developer settings, Tokens, "repo" access).
3. On github.com open the repo, **Actions**, **Build FORGE APK**, **Run workflow**. It takes about 10 to 25 minutes.
4. Open the finished run, download **FORGE-apk**, unzip, install `app-arm64-v8a-release.apk`.
5. First run only: also download **forge-signing-key** and keep it. To keep installing updates over the app, add its
   values as repository secrets `KEYSTORE_B64` (base64 of forge-release.jks), `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`.
   Without that, each build makes a new key and Android will ask you to uninstall the old app first.

If a build fails, open the run, open the red step, copy the last 40 lines, and send them to me.

`build.sh` (Termux, debug APK) is the old route and will most likely not work now: it needs NDK 29 and Gradle 9.7 on the phone.
