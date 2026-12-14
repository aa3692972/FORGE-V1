import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const android = path.resolve(root, '../android');
const source = (relative) => readFile(path.join(android, 'app/src/main/java/com/forge/receiver', relative), 'utf8');

 test('Android project declares the pinned signaling and Ed25519 dependencies', async () => {
  const gradle = await readFile(path.join(android, 'app/build.gradle.kts'), 'utf8');
  assert.match(gradle, /com\.squareup\.okhttp3:okhttp:5\.5\.0/);
  assert.match(gradle, /org\.bouncycastle:bcprov-jdk18on:1\.80/);
  assert.doesNotMatch(gradle, /webrtc-sdk/, 'the WebView makes the video connection; no WebRTC library is bundled');
});

test('Android manifest exposes only the FORGE pairing deep link and required network permission', async () => {
  const manifest = await readFile(path.join(android, 'app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android\.permission\.INTERNET/);
  assert.match(manifest, /android:launchMode="singleTop"/);
  assert.match(manifest, /android:scheme="forge"\s+android:host="pair"/);
  assert.match(manifest, /android:screenOrientation="sensorLandscape"/);
});

test('receiver identity persists Ed25519 keys with Android Keystore encryption and rejects corruption', async () => {
  const identity = await source('security/DeviceIdentity.kt');
  assert.match(identity, /Ed25519PrivateKeyParameters/);
  assert.match(identity, /Ed25519Signer/);
  assert.match(identity, /AndroidKeyStore/);
  assert.match(identity, /AES\/GCM\/NoPadding/);
  assert.match(identity, /MessageDigest\.isEqual/);
  assert.match(identity, /refusing silent replacement/);
});

test('pairing link parser validates host address, port, certificate pin, PIN and host ID', async () => {
  const pairing = await source('network/PairingConfig.kt');
  for (const expression of [/scheme == "forge"/, /host == "pair"/, /1\.\.65535/, /FINGERPRINT/, /DEVICE_ID/, /PIN/, /isIpv4/]) {
    assert.match(pairing, expression);
  }
  assert.match(pairing, /host_public_key/);
});

test('receiver signaling authenticates the host, pins TLS and signs session messages', async () => {
  const client = await source('network/ReceiverSignalingClient.kt');
  assert.match(client, /sslSocketFactory\(pinnedSslContext\(trustManager\)\.socketFactory, trustManager\)/);
  assert.match(client, /Server certificate fingerprint mismatch/);
  assert.match(client, /hostnameVerifier/);
  assert.match(client, /targetHostId/);
  assert.match(client, /authBytes\("receiver"/);
  assert.match(client, /sessionSignatureBytes\(/);
  assert.match(client, /verifyEd25519\(/);
  assert.match(client, /pair\.request/);
  assert.match(client, /pair\.accept/);
  assert.match(client, /sdp\.answer/);
  assert.match(client, /ice\.candidate/);
  assert.match(client, /session\.close/);
  assert.match(client, /30_000L/);
  assert.doesNotMatch(client, /trustAll|HostnameVerifier\s*\{\s*_,\s*_\s*->\s*true/);
});

test('activity consumes forge links (after the person confirms) and connects signaling to the screens', async () => {
  // The video connection and the input channel are made by the WebView screens (assets/web/index.html);
  // the activity only relays signaling, network setup and statistics.
  const activity = await source('ShellActivity.kt');
  assert.match(activity, /handlePairingIntent/);
  assert.match(activity, /PairingConfig\.parse/);
  assert.match(activity, /Pair with this PC\?/);
  assert.match(activity, /ReceiverSignalingClient/);
  assert.match(activity, /openSession\(\)/);
  assert.match(activity, /client\?\.sendAnswer/);
  assert.match(activity, /client\?\.sendIce/);
  assert.match(activity, /fun networkSetup\(\)/);
  assert.match(activity, /fun telemetry\(/);
  const screens = await readFile(path.join(android, 'app/src/main/assets/web/index.html'), 'utf8');
  assert.match(screens, /new RTCPeerConnection\(netCfg\)/);
  assert.match(screens, /forge-input-v1/);
  assert.match(screens, /Forge\.telemetry\(/);
});

test('signatures are written with the canonical JSON writer, never Android JSONArray.toString', async () => {
  const client = await source('network/ReceiverSignalingClient.kt');
  const canonical = await source('network/CanonicalJson.kt');
  assert.match(client, /CanonicalJson\.write\(listOf\("FORGE-auth"/);
  assert.match(client, /CanonicalJson\.write\(listOf\("FORGE-session"/);
  assert.doesNotMatch(client, /\.put\("FORGE-(auth|session)"\)/);
  assert.match(canonical, /JSON\.stringify/);
  assert.doesNotMatch(canonical, /'\/'\s*->/);
});

test('a bad or late message while connected does not stop reconnecting for good', async () => {
  const client = await source('network/ReceiverSignalingClient.kt');
  assert.match(client, /recoverFromBadMessage/);
  assert.match(client, /val fatal = !wasAuthenticated/);
  assert.match(client, /if \(sessionId != activeSessionId\) return/);
});

test('host supplies requested host identity only after receiver-authenticated handshake', async () => {
  const server = await readFile(path.join(root, 'apps/host/src/networking/signaling-server.ts'), 'utf8');
  const core = await readFile(path.join(root, 'apps/host/src/networking/signaling-core.ts'), 'utf8');
  assert.match(core, /getPeer\(deviceId: string\)/);
  assert.match(server, /targetHostId/);
  assert.match(server, /authReply\.host = \{/);
  assert.match(server, /paired: hub\.core\.isAllowed\(targetHost\.deviceId, id\)/);
  assert.match(core, /isAllowed\(hostId: string, receiverId: string\)/);
});


test('Android signaling reconnect and failure cleanup are safe, with Java/Kotlin target alignment', async () => {
  const client = await source('network/ReceiverSignalingClient.kt');
  assert.match(client, /1_000L \* \(1L shl min\(retryCount, 5\)\)/);
  assert.match(client, /protocol_error/);
  assert.match(client, /SESSION_FAILURE_CODES/);
  assert.match(client, /MAX_SAFE_INTEGER/);
  // The timestamp is the PC's unsigned clock, so it is deliberately not compared with the phone's clock.
  assert.doesNotMatch(client, /MAX_CLOCK_SKEW_MS/);
  assert.match(client, /sequence in 0L\.\.MAX_SAFE_INTEGER && timestamp >= 0L/);
  assert.match(client, /activeSessionId = null/);
  assert.match(client, /payload\.optString\("deviceId"\) == identity\.deviceId/);
  const gradle = await readFile(path.join(android, 'app/build.gradle.kts'), 'utf8');
  assert.match(gradle, /sourceCompatibility = JavaVersion\.VERSION_17/);
  assert.match(gradle, /targetCompatibility = JavaVersion\.VERSION_17/);
});
