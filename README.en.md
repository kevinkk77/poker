# Qu Game · 趣玩游戏大厅

English | [简体中文](README.md)

![license](https://img.shields.io/badge/license-MIT-blue) ![node](https://img.shields.io/badge/node-%3E%3D20.12-green) ![mysql](https://img.shields.io/badge/mysql-8.0-orange) ![react](https://img.shields.io/badge/react-18-61dafb)

![Qu Game](poker-client/public/og-image.jpg)

**A browser-based card and board game lobby, no download needed**, modeled on the classic QQ Game lobby: sign in, pick a game, pick a table, click an empty seat (or "Quick Start") and play against other people in real time. Playing alone? Fill the table with bots. **16 games** run in any desktop, phone or tablet browser, in Simplified Chinese, Traditional Chinese or English.

Built with React + Node.js + Socket.IO + MySQL. The game rules live in pure JavaScript modules shared by client and server. The project includes a separate admin console and more than 350 automated tests.

> **⚠️ Disclaimer**
> This project is for learning and research. The code is provided "as is" under the [MIT License](LICENSE); the authors accept no liability for any loss arising from its use.
> The in-game currency ("Beans") is play money by default. The project also contains optional USDT deposit, exchange and withdrawal features (they need a separate custodial wallet service and are off by default). Once enabled, real money is involved. Operating real-money card or gambling services without a license is illegal in many countries and regions, including mainland China. Check the laws where you are before deploying or operating it; compliance is your responsibility.

---

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Admin console](#admin-console)
- [Production deployment](#production-deployment)
- [Configuration](#configuration)
- [Optional: USDT deposits and withdrawals](#optional-usdt-deposits-and-withdrawals)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Documentation](#documentation)

---

## Features

### Games

| Category | Games | Notes |
|---|---|---|
| Poker | Texas Hold'em, Guandan, Shuangkou, Dou Dizhu, Shengji (Tractor), Niuniu, Zha Jin Hua | Player vs player; bots can fill empty seats |
| Mahjong | Standard Mahjong, Hangzhou Mahjong (wild tile, "baotou", "piaocai"), Sichuan Mahjong (bloody battle, swap three) | 4 players; bots available |
| Board | Gomoku, Chinese Chess (Xiangqi), Junqi (flip variant), Go | 2 players; play against a bot if you like |
| Others | Blackjack, Lucky 7 (slot machine) | Played against the house; no bots |

Every game has a complete rules implementation (hand recognition and comparison, play hints, scoring, tribute, wild cards, "kong bloom" and so on). The server is authoritative; the client only displays state and sends actions. Bots run on the server and see only what a normal player would see.

### Platform

- **Lobby**: pick a table or Quick Start; four stake tiers (Normal / Mid / High / VIP); tables are added automatically when empty ones run out
- **Accounts**: sign-up and login, email binding, password recovery; reconnect after a refresh (you return to your table); auto-play when disconnected
- **Social**: table chat, friends and direct messages, server-wide broadcast ("horn"), announcements, inbox, support tickets
- **Progression**: VIP levels and gift packs, daily check-in and tasks, referral rewards, match history and win rates
- **Experience**: sound effects, voice callouts, play animations; Simplified / Traditional Chinese / English UI; landscape mobile layout; SEO-friendly landing page
- **Economy**: play currency "Beans"; winners of games against real players pay a service fee that depends on the tier; every balance change and match is recorded

### Admin console

A separate app that listens on localhost only by default. Login requires a password plus an authenticator code (TOTP).

- Dashboard, revenue reports, player list (ban, adjust Beans, reset password, kick)
- Enable/disable and reorder games, inspect and dismiss tables, service-fee rates and other settings
- Deposit and withdrawal records, withdrawal review, risk views (accounts sharing an IP, win/loss flows between players)
- Announcements, horn moderation, support tickets, audit log, error log

## Architecture

```
 Player browser ──HTTP / WebSocket──▶ ┌────────────────────────────────┐
                                      │ poker-server                   │  Express + Socket.IO
                                      │ lobby, table state machines,   │  also serves the player app
                                      │ bots                           │
                                      └─────┬──────────────┬───────────┘
                                            │              │ /internal (localhost, shared key)
                                      ┌─────┴─────┐  ┌─────┴────────┐
                                      │  MySQL 8  │◀─┤ poker-admin  │◀── admins (SSH tunnel / VPN)
                                      └───────────┘  └──────────────┘
          optional: poker-server ◀── signed webhooks / API ──▶ gwallet (USDT deposits, withdrawals)
```

- `shared/`: game rules as pure functions, used by both client (validation, hints) and server (authoritative decisions)
- `poker-server/`: the game server. It caches users and other data in memory and writes changes back to MySQL in batched transactions, so **run exactly one instance**
- `poker-client/`: the player app (React 18 + Vite)
- `poker-admin/`: the admin console (`server` + `web`). It reads the same database; anything that changes data goes through the game server's internal API

See [docs/architecture.md](docs/architecture.md) (in Chinese) for details.

## Quick start

Requires **Node.js ≥ 20.12** (22 recommended) and **MySQL 8**.

```bash
git clone https://github.com/kevinkk77/poker.git
cd poker

# 1. Install dependencies (game server, player app, admin console)
npm run setup

# 2. Create the database and a dedicated account: asks for the MySQL root password,
#    then writes the connection settings into poker-server/.env
npm run db:create-user

# 3. In two terminals
npm run dev:server   # game server at http://localhost:4000 (runs migrations on start)
npm run dev:client   # player app at http://localhost:5173 (proxies /api and /socket.io)
```

Open http://localhost:5173 and register a few accounts (use different browsers or private windows) to play together. Alone? Take a seat and click "🤖 Fill with bots".

## Admin console

```bash
openssl rand -hex 32                                         # 1. generate an internal API key
# 2. put it in INTERNAL_API_KEY in both poker-server/.env and poker-admin/server/.env
cp poker-admin/server/.env.example poker-admin/server/.env   # 3. fill in MYSQL_* (same as poker-server/.env)
npm run admin:create                                         # 4. create an admin (username, password)
npm run dev:admin                                            # 5. admin API at http://localhost:4100
npm run dev:admin-web                                        #    admin UI at http://localhost:5175
```

On first login, scan the QR code with an authenticator app (Google Authenticator, 1Password, Authy…). After that every login and sensitive action asks for a code.

## Production deployment

```bash
npm run build && npm start      # build the player app; the game server serves it on port 4000
```

Run the game server and the admin console with pm2 (see `ecosystem.config.cjs`):

```bash
npm run pm2:start     # build both front ends, start poker-server (4000) and poker-admin (4100)
npm run pm2:logs      # follow the logs
```

Or with Docker:

```bash
docker build -t quwan . && docker run -p 4000:4000 -v quwan-data:/data --env-file poker-server/.env quwan
docker build -f Dockerfile.admin -t quwan-admin . && docker run -p 4100:4100 --env-file poker-admin/server/.env quwan-admin
```

Notes:

- **Run only one poker-server instance** per database (one writer). No pm2 cluster mode, no second machine on the same database
- Behind nginx or another reverse proxy, set `TRUST_PROXY=1` and forward the WebSocket `Upgrade` header
- The admin console listens on `127.0.0.1` by default. Reach it through an SSH tunnel or VPN; don't expose it to the internet
- On shutdown (SIGINT / SIGTERM) every table's current round is voided, Beans on the table are refunded, and data is flushed before exit

## Configuration

Settings live in `poker-server/.env` and `poker-admin/server/.env` (copy the `.env.example` next to each; every option is documented there, in Chinese). `.env` files are ignored by git and Docker. The common ones:

| Variable | Meaning |
|---|---|
| `PORT` | game server port, default 4000 |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` | database (required; database name defaults to `quwan`). Use `MYSQL_SSL=1` for a remote database |
| `TZ` | time zone; keep the game server, admin console and MySQL the same |
| `JWT_SECRET` | login-token signing key; generated and saved in `DATA_DIR` if unset |
| `INTERNAL_API_KEY` | key the admin console uses to call the game server, same on both sides; the internal API is off if unset |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | verification-code emails (email binding, password recovery); both features are off if unset |
| `SITE_URL` | public site URL for canonical links and the sitemap |
| `GWALLET_URL` / `GWALLET_APP_ID` / `GWALLET_APP_SECRET` | optional USDT deposits and withdrawals, see below |
| `LOG_LEVEL` / `LOG_DIR` / `LOG_KEEP_DAYS` | log level, directory (daily JSON log files), retention |

## Optional: USDT deposits and withdrawals

Deposits and withdrawals go through the custodial wallet service [gwallet](https://github.com/kevinkk77/gwallet), supporting USDT on TRON, BSC and Ethereum. They are enabled only when `GWALLET_URL`, `GWALLET_APP_ID` and `GWALLET_APP_SECRET` are all set; otherwise the deposit page shows "not available yet". The integration contract is in [docs/gwallet-api.md](docs/gwallet-api.md) (in Chinese).

Please re-read the [disclaimer](#qu-game--趣玩游戏大厅) before enabling this: it makes the platform handle real money.

## Tests

```bash
npm test
```

No running server or MySQL needed: game and wallet logic is tested with an in-memory database and a controllable clock. The suite includes a 20,000-hand basic-strategy simulation that checks the Blackjack return rate, an exact enumeration of the Lucky 7 return rate, and a translation-table completeness check.

Database and migration tests need a real MySQL and are skipped unless the variables below are set. They wipe dedicated test databases, so don't point them at production:

```bash
MYSQL_TEST_HOST=127.0.0.1 MYSQL_TEST_USER=root MYSQL_TEST_PASSWORD=secret npm test
```

## Project layout

```
shared/              game rules shared by client and server (pure functions), tiers, VIP, fees
poker-server/        game server
  src/lobby.js         lobby: tables, wallets, state pushes
  src/games/           per-game table state machines
  src/bots/            bots
  migrations/          database migrations (applied in order)
  test/                unit tests and simulations
poker-client/        player app (React + Vite)
  src/games/           per-game table UIs
  src/locales/         English and Traditional Chinese translations
poker-admin/         admin console: server (Express) + web (React)
docs/                full specification, architecture, gwallet API
```

## Documentation

The detailed docs are in Chinese:

- [docs/spec.md](docs/spec.md): the full specification (rules and payouts of every game, economy, VIP, admin console, Socket protocol, database); the code follows it
- [docs/architecture.md](docs/architecture.md): how the system is organized and how data flows
- [docs/gwallet-api.md](docs/gwallet-api.md): the USDT deposit / withdrawal integration API
- [CLAUDE.md](CLAUDE.md): development conventions (in English)

## License

[MIT](LICENSE)
