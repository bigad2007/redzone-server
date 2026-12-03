<div align="center">

<p><b>English</b> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <a href="README.zh.md">中文</a></p>

<img src="https://capsule-render.vercel.app/api?type=rect&height=150&color=0:000000,50:0d0221,100:000000&text=REDZONE%20SERVER&fontSize=46&fontColor=00F5D4&desc=Coin%20Mining%20%C2%B7%20Mission%20%C2%B7%20Reward%20Exchange%20Backend&descAlignY=73&descSize=15&stroke=9B5DE5&strokeWidth=1" alt="REDZONE SERVER" width="100%" />

# 🪙 Redzone Server

**A rewards-app backend covering coin mining, missions, draws, friend invites and reward exchange.**

<img src="https://img.shields.io/badge/Node.js-00F5D4?style=for-the-badge&logo=nodedotjs&logoColor=000000" alt="Node.js" />
<img src="https://img.shields.io/badge/Express_4-9B5DE5?style=for-the-badge&logo=express&logoColor=000000" alt="Express" />
<img src="https://img.shields.io/badge/Firebase-00F5D4?style=for-the-badge&logo=firebase&logoColor=000000" alt="Firebase" />
<img src="https://img.shields.io/badge/Auth-ID_Token-9B5DE5?style=for-the-badge&labelColor=000000" alt="ID Token" />

</div>

---

## ✨ What this server does

It takes requests from a mobile app, **computes coin balances and rewards only on the server**, and puts two layers of validation in front to stop abuse.

| Area | Endpoints | What it does |
|---|---|---|
| 🪙 Mining | `GET /mining/status` · `POST /mining/collect` · `POST /mining/booster` · `POST /mining/upgrade` | Hourly yield, vault capacity, offline accrual, booster (×3) |
| 🎯 Missions | `GET /missions/list` · `POST /missions/attendance` · `/ad-reward` · `/roulette` · `/quiz` · `/youtube` | Attendance · ad watch · true/false quiz · roulette · YouTube watch rewards |
| 🎰 Draws | `POST /vending/pull` | Boosters · mining upgrades · diamonds · coins (odds computed server-side) |
| 👥 Friends | `GET /friends/list` · `GET /friends/invite-code` · `POST /friends/apply` | Invite codes and friend registration |
| 💱 Exchange | `POST /exchange/request` · `GET /exchange/history` · `POST /exchange/cancel/:requestId` | Coin → gift-card requests, eligibility checks, admin approval queue |
| 👤 User | `GET /user/profile` · `POST /user/uid` · `GET /user/coin-history` | Profile, game UID registration, coin history |
| 🛡️ Admin | `GET /admin/dashboard` · `/exchanges` · `POST /exchanges/:id/approve` · `POST /exchanges/:id/reject` · `/users` · `POST /users/:uid/ban` | Approve or reject exchanges, ban users, adjust coins, security logs |
| 📺 Ads | `GET /ads/admob-callback` · `GET /ads/status/:transactionId` | AdMob SSV callback intake and processing status |

---

## 🧠 How it works

### The path of one request

```mermaid
flowchart TD
    A["App request"] --> B["helmet · CORS · 10 kB JSON limit"]
    B --> C["Global rate limit<br/>60 requests per minute per IP"]
    C --> D{"Route"}
    D -->|"GET /ads/admob-callback"| E["Verify signature, credit ad reward<br/>(no token auth)"]
    D -->|"other /auth routes"| F["authMiddleware"]
    D -->|"/mining /missions /vending<br/>/exchange /friends /user"| G["authMiddleware"]
    D -->|"/admin"| H["authMiddleware + requireAdmin"]
    F --> I["Verify Bearer token"]
    G --> I
    H --> I
    I --> J{"Valid Firebase ID token?<br/>Not revoked?"}
    J -->|"no"| K["401 token error<br/>EXPIRED · REVOKED · INVALID"]
    J -->|"yes"| L["Check app version and device ID headers"]
    L --> M["securityMiddleware"]
    M --> N["30 requests per minute per user"]
    N --> O["Detect multiple accounts on one IP<br/>3 or more get flagged"]
    O --> P["Verify registered device (max 2)"]
    P --> Q["Route handler"]
    Q --> R["Firestore transaction<br/>check balance → debit → credit"]
    R --> S["JSON response"]
```

### Balances are not calculated in the app

Coins, diamonds and mining output are **all computed on the server**. Nothing trusts a number the app sent.

- **Mining** — `calcVault()` multiplies the hours since the last collection by the hourly rate and caps it at the vault limit. Collection runs inside `db.runTransaction()`, so two taps at once credit only once.
- **Draws** — `Math.random() * 100 < item.chance` decides the result **on the server**. A client cannot influence the odds.
- **Exchange** — a request must pass all of: account at least 7 days old, 50+ ads watched, game UID registered, no account flag, sufficient balance. On success the coins are debited first, an `exchange_requests` document is created as `pending`, and an admin approves or rejects it.

### Exchange eligibility

```mermaid
flowchart LR
    A["Holds enough coins"] --> B{"Account 7 days or older?"}
    B -->|"no"| X["ACCOUNT_TOO_NEW"]
    B -->|"yes"| C{"50+ ads watched in total?"}
    C -->|"no"| X2["INSUFFICIENT_ADS"]
    C -->|"yes"| D{"Game UID registered?"}
    D -->|"no"| X3["PUBG_UID_MISSING"]
    D -->|"yes"| E{"Account flagged?"}
    E -->|"yes"| X4["ACCOUNT_FLAGGED"]
    E -->|"no"| F{"Balance ≥ package price?"}
    F -->|"no"| X5["INSUFFICIENT_COINS"]
    F -->|"yes"| G["Debit coins → create exchange request"]
    G --> H{"Admin review"}
    H -->|"approve"| I["Mark delivery complete"]
    H -->|"reject"| J["Refund coins"]
```

- Exchange packages are fixed in `EXCHANGE_RATES` (100 / 510 / 1050 / 2700 / 5500 / 11200 units).
- There is a limit of three per month and a 7-day cooldown between requests.

### What the security middleware does

1. **Per-user rate limit** — 30 requests per minute per uid, separate from the 60-per-minute IP limit, so several accounts behind one IP are each limited.
2. **Multi-account detection** — three or more accounts from the same IP write a security log entry and mark the accounts `flagged`.
3. **Device binding** — two devices per account. A new device is registered automatically, or blocked with `TOO_MANY_DEVICES`.

---

## 🗂️ Structure

```text
redzone-server/
├── index.js                  # app assembly · middleware chain · router mounts
├── package.json
├── .env.example              # required environment variables (copy to .env and fill in)
├── routes/
│   ├── auth.js               # token verification / user initialisation
│   ├── mining.js             # mining accrual · booster · upgrade
│   ├── missions.js           # attendance · ads · roulette · quiz · YouTube
│   ├── vending.js            # draws (server-side odds)
│   ├── exchange.js           # coin → gift-card requests
│   ├── friends.js            # friends · invite codes
│   ├── user.js               # profile · coin history
│   ├── admin.js              # exchange approval · user bans · security logs
│   └── ads.js                # AdMob SSV callback
├── middleware/
│   ├── authMiddleware.js     # Firebase ID token · app version · device ID
│   └── securityMiddleware.js # user rate limit · multi-account · device check
└── utils/
    └── firebase.js           # Firebase Admin init · getUser()
```

---

## 🚀 Running it

### 1. Install

```bash
git clone https://github.com/bigad2007/redzone-server.git
cd redzone-server
npm install
```

### 2. Environment variables

Copy `.env.example` to `.env` and fill in the values.

```bash
cp .env.example .env
```

| Variable | Meaning |
|---|---|
| `FIREBASE_PROJECT_ID` | Firebase project ID |
| `FIREBASE_CLIENT_EMAIL` | Service account email |
| `FIREBASE_PRIVATE_KEY` | Service account private key |
| `PORT` | Server port (default 3000) |
| `ADMIN_UID` | Firebase Auth UID allowed to call admin routes |
| `ADMOB_SECRET` | Secret used to verify AdMob SSV signatures |
| `APP_INTEGRITY_SECRET` | App integrity token secret |

> ⚠️ Treat every value in `.env.example` as a **placeholder**. Never commit a real deployment value. `.gitignore` excludes `.env`, but if a service account key has ever been pushed to a public repository, **revoke it and issue a new one**.

### 3. Start

```bash
npm start      # node index.js
npm run dev    # nodemon
```

`✅ 레드존 서버 실행 중 - PORT 3000` in the log means it is up.

### 4. Check it responds

```bash
curl http://localhost:3000/ads/status/test
```

Authenticated routes need all three headers.

```http
Authorization: Bearer <Firebase ID token>
x-app-version: 1.0.0
x-device-id: <device identifier>
```

---

## ⚠️ Operating notes

- Tokens are verified with `verifyIdToken(token, true)`, which also checks **revocation**. A client that does not refresh its token gets `TOKEN_EXPIRED`.
- An `x-app-version` below `1.0.0` is rejected with `APP_UPDATE_REQUIRED`. This is the force-update mechanism, so the version string has to be maintained.
- Exchange approval is **manual**. Check that delivery is actually possible and that the account is in good standing before approving or rejecting.
- `security-logs` collects signals such as multiple accounts and excess devices. Review it regularly.
- This server hands out real rewards. Ad rewards and exchange eligibility should be reviewed alongside App Store and ad-network policies.

---

## 📄 Licence & disclaimer

- Copyright belongs to **비가드 (Bigad)**. Do not copy or redistribute without permission.
- This is a personal project and does not guarantee fitness for any particular production environment. Run a security review and load test before deploying.

---

<div align="center">

### 🔗 Built by

<a href="https://www.youtube.com/@Bigad2007"><img src="https://img.shields.io/badge/YouTube-FF0033?style=for-the-badge&logo=youtube&logoColor=FFFFFF" alt="YouTube" /></a>
<a href="https://discord.gg/bE5fAxyNWj"><img src="https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=FFFFFF" alt="Discord" /></a>

<sub>© 2026 <b>Bigad</b> (비가드)</sub>

</div>
