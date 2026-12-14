# Low-latency streaming setup

FORGE's own video path plays inside a web view on the phone, which adds delay. For the best picture, a separate
**streaming engine** on the PC sends the video and a separate **player app** on the phone plays it with the phone's own
video decoder. Both are free. FORGE stays your front door: pairing, library and the button that opens the player.

Where to get them: Settings, **Open-source licenses**, section "Programs built into FORGE" (names and download links).

## One-time setup

**On the PC**
1. Install the streaming engine and start it. Allow it through the Windows firewall.
2. Open https://localhost:47990 in a browser. Ignore the certificate warning (it is your own PC). Create a username and password when asked.
3. Under Applications there is already an entry for the whole desktop. Add your games there if you want them listed (name plus the game's .exe).
4. Controllers are handled by the engine itself. If its installer offers a virtual gamepad driver, accept it.

**On the phone**
5. FORGE app, Settings, **Open player**. If the player is not installed, this opens its store page.
6. Your PC shows up in the player on the same Wi-Fi. Tap it. The player shows a 4-digit PIN.
7. On the PC, in the engine's web page, open the PIN tab, type the PIN and a name for the phone, and send.

## Every day
FORGE app, Settings, Open player, tap your PC, tap what to play.

## Away from home
FORGE's relay does not carry this stream. The usual way is a VPN on both PC and phone.

## What FORGE's own streaming is now
It stays as a fallback. The phone screens now ask the web view for the smallest buffering it allows, which helps a little.

## Built-in engine and player (current)

**PC:** FORGE starts the streaming engine itself, hidden, and creates its login. Run `host\scripts\get-sunshine.ps1` once
before building the installer; the installer then carries the engine inside FORGE. FORGE copies your library games into the
engine's list on every start.

**Phone:** the player is part of the FORGE app. Settings, **Open player** opens it inside FORGE.

**First pairing (once per phone):** in the player tap your PC; it shows a 4-digit code. On the PC open FORGE, Remote Play,
"Connect the phone's player", type the code, press Pair phone.

**Home and away:** at home the player talks straight to the PC's local address. Away, it uses the router's internet address
(the engine opens its router ports by UPnP, controlled by the "remote access" setting). If the router blocks that, put a
private VPN (for example Tailscale) on both devices and add the PC's VPN address in the player.

**Not done yet:** the player does not yet get the PC's address list from FORGE by itself (you add the PC once, by name on the
same Wi-Fi or by address away from home), and the PIN is not yet passed automatically over FORGE's own link.
