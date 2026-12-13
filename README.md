# Music Player (React + Node.js) with Cross-Device Speaker Sync

A self-hosted web music player built with **React + Vite** and **Node.js + Express + SQLite**, featuring **account-scoped cross-device coherent speaker synchronization**, **automatic microphone acoustic calibration**, a **dedicated mobile web UI**, and a **native Windows Server Control Panel (`.exe`)**.

## Features

- **Cross-Device Coherent Speaker Sync (Mac, Windows, iPhone, iPad, Android)**
  - Devices signed into the **same account** join an isolated WebSocket sync room (`/ws/sync`) with NTP-style Wi-Fi clock synchronization and closed-loop PLL drift correction.
  - Real-time per-device song loading status (`Loading` / `Loaded`) across all synced speakers.
  - **Automatic Microphone Calibration:** Plays a swept-sine chirp (`250 Hz → 5.5 kHz`) sequentially from each speaker, captures uncompressed audio via `AudioWorklet`, and computes sub-millisecond direct-path delays (`autoDelayMs`) and optional volume matching (`autoGain`) using an FFT matched filter.
  - **Live Manual Calibration:** Real-time `DelayNode` offset adjustment (`-400 ms` to `+400 ms` at `0.2 ms` step), polarity invert (`Ø 180°`), channel routing (`Stereo / Left / Right / Mono`), per-device gain/mute/solo, and built-in **Sync Click** & **Phase Pink Noise** test loops.
  - Per-device calibrations are saved per account in SQLite (`sync_device_calibrations`).
- **Desktop & Dedicated Mobile Web Interfaces**
  - Frosted-glass Apple Music–inspired UI with Dark & Light themes, ambient blurred album art, 3-band EQ, visualizer, synced `.lrc` / embedded FLAC & MP3 lyrics with active-line highlighting, favorites, playlists, Up Next queue, and Live Radio mode.
  - Automatically renders a dedicated touch-first **Mobile Web Player** on iPhone, iPad, and Android (bottom tab bar, persistent mini-player, slide-up sheets, iOS lock-screen/background audio keepalive, and RAM-safe `.flac` buffer caching) without changing the desktop layout.
- **Native Windows Server Control Panel (`.exe`)**
  - Start, stop, and restart the server, edit settings (`server.config.json`), rescan the library, copy LAN URLs & invite codes, view live server logs, and manage users/devices (create, reset password, kick devices, delete) both online and offline.
- **Single-Port HTTP / HTTPS Mode**
  - Runs on a **single port** (default `8080`). When HTTPS is enabled, automatically generates a local self-signed TLS certificate (with LAN IP SANs) and redirects plain HTTP requests on that same port to `https://`.
- **Hardened Security**
  - `scrypt` password hashing with timing-safe verification, invite-code sign-up, SQLite-backed persistent sessions with **Remember Me (30 days)**, session ID regeneration on login/sign-up, CSRF protection, strict CSP (`script-src 'self'`), CSWSH Origin validation on WebSockets, IP + per-account brute-force rate limiting, session-bound one-time encrypted stream tokens, and loopback + ephemeral-token protection on `/admin/api/*`.

---

## Requirements

- **Node.js `>= 22.5`** (uses Node's built-in `node:sqlite`)
- **Windows only (optional):** Built-in `.NET Framework 4.x` (`csc.exe`) to compile `MusicPlayerServerPanel.exe`

---

## Quick Start

1. **Install dependencies and build the React client:**
   ```bash
   npm install
   npm run build
   ```
2. **Add your music files:**
   - Place `.mp3`, `.flac`, or `.wav` files (with optional `.lrc` lyrics and `.jpg`/`.png` covers, or embedded tags) inside the `music/` folder — or configure a custom folder in `server.config.json` / Server Panel.
3. **Run the server:**
   - **Option A — Windows Server Control Panel (`.exe`):**
     ```bash
     npm run build:panel
     ```
     Then double-click **`MusicPlayerServerPanel.exe`**, configure your IP/port/music folder in **Server Settings**, and click **Start Server**.
   - **Option B — Command Line (Windows / macOS / Linux):**
     ```bash
     npm start
     ```
     On first run, `server.config.json` is auto-created with a generated invite code and session secret.

---

## Configuration

Copy [`server.config.example.json`](server.config.example.json) to `server.config.json` (or edit via the Windows Server Panel):

| Field | Default | Env Override | Description |
| --- | --- | --- | --- |
| `host` | `"0.0.0.0"` | `MUSIC_PLAYER_HOST` | Bind IP (`0.0.0.0` for all interfaces, `127.0.0.1` for local only, or a specific LAN IP) |
| `port` | `8080` | `MUSIC_PLAYER_PORT` | Single server port |
| `https` | `false` | `MUSIC_PLAYER_HTTPS` | Enable single-port HTTPS (required for phone/iPad mic calibration over Wi-Fi) |
| `musicDir` | `"music"` | `MUSIC_PLAYER_MUSIC_DIR` | Path to your music library folder |
| `inviteCode` | *(auto)* | `MUSIC_PLAYER_INVITE_CODE` | Required code for creating new user accounts |
| `autoOpenBrowser` | `false` | `MUSIC_PLAYER_AUTO_OPEN` | Open the web player automatically on startup |
| `corsOrigins` | `""` | `MUSIC_PLAYER_CORS_ORIGINS` | Comma-separated allowed origins (optional) |
| `sessionSecret` | *(auto)* | `MUSIC_PLAYER_SECRET_KEY` | Secret used to sign `mp.sid` session cookies |

---

## Using Cross-Device Speaker Sync

1. Open the server URL on your **Mac, Windows PC, iPhone, or iPad** on the same Wi-Fi (or scan the QR code from the **Sync** tab).
   - *If HTTPS is enabled:* accept the local self-signed certificate once (`Show Details → Visit this website` on Safari, or `Advanced → Proceed` on Chrome/Edge).
2. Sign in with the **same account** on each device.
3. Open the **Sync** tab and tap **Join Sync Group** on each device to unlock audio output.
4. Calibrate manually (using **Sync Click** or **Phase Pink Noise** + live delay sliders) or automatically (**Mic** on the listening device → **Start Auto-Calibration**), then play any track from your Library or Playlists.

---

## Development & Testing

```bash
# Run frontend dev server (proxies API & WebSockets to port 8080)
cd client && npm run dev

# Build production frontend bundle
npm run build

# Build Windows Server Control Panel .exe
npm run build:panel

# Run automated DSP, sync, admin, and security tests
npm test
```

## License

[MIT](LICENSE)
