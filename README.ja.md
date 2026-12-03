<div align="center">

<p><a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <b>日本語</b> · <a href="README.zh.md">中文</a></p>

<img src="https://capsule-render.vercel.app/api?type=rect&height=150&color=0:000000,50:0d0221,100:000000&text=REDZONE%20SERVER&fontSize=46&fontColor=00F5D4&desc=%E3%82%B3%E3%82%A4%E3%83%B3%E6%8E%A1%E6%8E%98%20%C2%B7%20%E3%83%9F%E3%83%83%E3%82%B7%E3%83%A7%E3%83%B3%20%C2%B7%20%E5%A0%B1%E9%85%AC%E4%BA%A4%E6%8F%9B%E3%83%90%E3%83%83%E3%82%AF%E3%82%A8%E3%83%B3%E3%83%89&descAlignY=73&descSize=15&stroke=9B5DE5&strokeWidth=1" alt="REDZONE SERVER" width="100%" />

# 🪙 Redzone Server

**コイン採掘・ミッション・ガチャ・友達招待・報酬交換までを担うリワードアプリのバックエンド。**

<img src="https://img.shields.io/badge/Node.js-00F5D4?style=for-the-badge&logo=nodedotjs&logoColor=000000" alt="Node.js" />
<img src="https://img.shields.io/badge/Express_4-9B5DE5?style=for-the-badge&logo=express&logoColor=000000" alt="Express" />
<img src="https://img.shields.io/badge/Firebase-00F5D4?style=for-the-badge&logo=firebase&logoColor=000000" alt="Firebase" />
<img src="https://img.shields.io/badge/Auth-ID_Token-9B5DE5?style=for-the-badge&labelColor=000000" alt="ID Token" />

</div>

---

## ✨ このサーバーがすること

モバイルアプリからのリクエストを受け、**コイン残高と報酬をサーバーだけで計算**し、不正利用を防ぐ検証層を二重に置いた構成です。

| 領域 | エンドポイント | 内容 |
|---|---|---|
| 🪙 採掘 | `GET /mining/status` · `POST /mining/collect` · `POST /mining/booster` · `POST /mining/upgrade` | 時間あたりの採掘量、金庫容量、オフライン加算、ブースター (×3) |
| 🎯 ミッション | `GET /missions/list` · `POST /missions/attendance` · `/ad-reward` · `/roulette` · `/quiz` · `/youtube` | 出席 · 広告視聴 · ○×クイズ · ルーレット · YouTube 視聴報酬 |
| 🎰 ガチャ | `POST /vending/pull` | ブースター · 採掘アップグレード · ダイヤ · コイン (確率はサーバーが計算) |
| 👥 友達 | `GET /friends/list` · `GET /friends/invite-code` · `POST /friends/apply` | 招待コードの発行と友達登録 |
| 💱 交換 | `POST /exchange/request` · `GET /exchange/history` · `POST /exchange/cancel/:requestId` | コイン → ギフト券の交換申請、条件検証、管理者承認待ち |
| 👤 ユーザー | `GET /user/profile` · `POST /user/uid` · `GET /user/coin-history` | プロフィール、ゲーム UID 登録、コイン履歴 |
| 🛡️ 管理者 | `GET /admin/dashboard` · `/exchanges` · `POST /exchanges/:id/approve` · `POST /exchanges/:id/reject` · `/users` · `POST /users/:uid/ban` | 交換の承認・却下、ユーザー制裁、コイン調整、セキュリティログ |
| 📺 広告 | `GET /ads/admob-callback` · `GET /ads/status/:transactionId` | AdMob SSV コールバックの受信と処理状況の照会 |

---

## 🧠 しくみ

### リクエスト1件が通る道

```mermaid
flowchart TD
    A["アプリのリクエスト"] --> B["helmet · CORS · JSON 10kB 制限"]
    B --> C["全体レート制限<br/>IPあたり毎分60回"]
    C --> D{"経路"}
    D -->|"GET /ads/admob-callback"| E["署名検証後に広告報酬を付与<br/>(トークン認証なし)"]
    D -->|"その他の /auth 配下"| F["authMiddleware"]
    D -->|"/mining /missions /vending<br/>/exchange /friends /user"| G["authMiddleware"]
    D -->|"/admin"| H["authMiddleware + requireAdmin"]
    F --> I["Bearer トークン検証"]
    G --> I
    H --> I
    I --> J{"Firebase ID トークンは有効?<br/>失効していないか?"}
    J -->|"いいえ"| K["401 トークンエラー<br/>EXPIRED · REVOKED · INVALID"]
    J -->|"はい"| L["アプリバージョン · 端末IDヘッダーを確認"]
    L --> M["securityMiddleware"]
    M --> N["ユーザーごとに毎分30回制限"]
    N --> O["同一IPの複数アカウント検知<br/>3件以上でフラグ"]
    O --> P["登録端末の検証 (最大2台)"]
    P --> Q["ルートハンドラー"]
    Q --> R["Firestore トランザクション<br/>残高確認 → 減算 → 加算"]
    R --> S["JSON レスポンス"]
```

### 残高はアプリで計算しません

コイン・ダイヤ・採掘量は**すべてサーバーで**計算します。アプリが送ってきた数値をそのまま信じる箇所はありません。

- **採掘** — `calcVault()` が最後の受取時刻からの経過時間に毎時の採掘量を掛け、容量上限まで加算します。受取は `db.runTransaction()` の中で処理するため、同時に2回押しても1回しか加算されません。
- **ガチャ** — `Math.random() * 100 < item.chance` で**サーバー側が**当落を決めます。クライアントが確率に介入することはできません。
- **交換** — 申請時に、登録から7日以上・広告50回以上・ゲーム UID 登録済み・アカウントフラグなし・残高十分のすべてを満たす必要があります。通過するとコインを先に減算し、`exchange_requests` に `pending` として登録したうえで、管理者が承認・却下します。

### 交換の条件

```mermaid
flowchart LR
    A["コインを保有"] --> B{"登録から7日以上?"}
    B -->|"いいえ"| X["ACCOUNT_TOO_NEW"]
    B -->|"はい"| C{"累計広告50回以上?"}
    C -->|"いいえ"| X2["INSUFFICIENT_ADS"]
    C -->|"はい"| D{"ゲーム UID 登録済み?"}
    D -->|"いいえ"| X3["PUBG_UID_MISSING"]
    D -->|"はい"| E{"フラグ付きアカウント?"}
    E -->|"はい"| X4["ACCOUNT_FLAGGED"]
    E -->|"いいえ"| F{"残高 ≥ パッケージ価格?"}
    F -->|"いいえ"| X5["INSUFFICIENT_COINS"]
    F -->|"はい"| G["コイン減算 → 交換申請を作成"]
    G --> H{"管理者の審査"}
    H -->|"承認"| I["商品の付与完了処理"]
    H -->|"却下"| J["コイン返還"]
```

- 交換パッケージは `EXCHANGE_RATES` に固定されています (100 / 510 / 1050 / 2700 / 5500 / 11200 単位)。
- 月3回まで、申請間は7日間のクールダウンがあります。

### セキュリティ・ミドルウェアが行う3つ

1. **ユーザー単位のレート制限** — uid あたり毎分30回。IP 制限 (60回) とは別にかけるので、1つの IP に複数アカウントがあってもそれぞれ制限されます。
2. **複数アカウント検知** — 同じ IP から3つ以上のアカウントがアクセスするとセキュリティログを残し、アカウントに `flagged` を付けます。
3. **端末の固定** — アカウントあたり2台まで登録。新しい端末でアクセスすると自動登録するか、`TOO_MANY_DEVICES` で遮断します。

---

## 🗂️ 構成

```text
redzone-server/
├── index.js                  # アプリ組み立て · ミドルウェアチェーン · ルーター登録
├── package.json
├── .env.example              # 必要な環境変数の一覧 (.env にコピーして値を記入)
├── routes/
│   ├── auth.js               # トークン検証 / ユーザー初期化
│   ├── mining.js             # 採掘加算 · ブースター · アップグレード
│   ├── missions.js           # 出席 · 広告 · ルーレット · クイズ · YouTube
│   ├── vending.js            # ガチャ (サーバー側の確率計算)
│   ├── exchange.js           # コイン → ギフト券の交換申請
│   ├── friends.js            # 友達 · 招待コード
│   ├── user.js               # プロフィール · コイン履歴
│   ├── admin.js              # 交換承認 · ユーザー制裁 · セキュリティログ
│   └── ads.js                # AdMob SSV コールバック
├── middleware/
│   ├── authMiddleware.js     # Firebase ID トークン · アプリバージョン · 端末ID
│   └── securityMiddleware.js # ユーザー制限 · 複数アカウント · 端末検証
└── utils/
    └── firebase.js           # Firebase Admin 初期化 · getUser()
```

---

## 🚀 実行

### 1. パッケージのインストール

```bash
git clone https://github.com/bigad2007/redzone-server.git
cd redzone-server
npm install
```

### 2. 環境変数の設定

`.env.example` をコピーして `.env` を作り、値を記入します。

```bash
cp .env.example .env
```

| 変数 | 説明 |
|---|---|
| `FIREBASE_PROJECT_ID` | Firebase プロジェクト ID |
| `FIREBASE_CLIENT_EMAIL` | サービスアカウントのメールアドレス |
| `FIREBASE_PRIVATE_KEY` | サービスアカウントの秘密鍵 |
| `PORT` | サーバーポート (既定 3000) |
| `ADMIN_UID` | 管理者ルートを許可する Firebase Auth UID |
| `ADMOB_SECRET` | AdMob SSV 署名検証用シークレット |
| `APP_INTEGRITY_SECRET` | アプリ整合性トークンのシークレット |

> ⚠️ `.env.example` の値は**例のプレースホルダー**として扱い、実際の配備では絶対にコミットしないでください。`.gitignore` で `.env` は除外していますが、サービスアカウントの鍵を公開リポジトリに上げたことがある場合は**鍵を失効させて再発行**するのが安全です。

### 3. 実行

```bash
npm start      # node index.js
npm run dev    # nodemon
```

`✅ 레드존 서버 실행 중 - PORT 3000` が表示されれば正常です。

### 4. 動作確認

```bash
curl http://localhost:3000/ads/status/test
```

認証が必要なルートは、次の3つのヘッダーをすべて送る必要があります。

```http
Authorization: Bearer <Firebase ID token>
x-app-version: 1.0.0
x-device-id: <device identifier>
```

---

## ⚠️ 運用時の注意

- トークン検証は `verifyIdToken(token, true)` で**失効の有無まで**確認します。クライアントがトークンを更新しないと `TOKEN_EXPIRED` になります。
- `x-app-version` が `1.0.0` より小さいと `APP_UPDATE_REQUIRED` で遮断されます。アプリ更新の強制装置なので、バージョン文字列の管理が必要です。
- 交換の承認は**人が**行います。承認・却下の前に、実際に付与できるかとアカウントの状態を確認してください。
- セキュリティログ (`security-logs`) は複数アカウントや端末超過などのシグナルを集めた場所です。定期的な確認をおすすめします。
- このサーバーは実際に報酬を付与する構造です。広告報酬と交換条件は、アプリストアや広告プラットフォームのポリシーとあわせて検討する必要があります。

---

## 📄 ライセンス & 免責

- 著作権は **비가드 (Bigad)** にあります。無断の複製・再配布を禁じます。
- このコードは個人プロジェクトであり、特定サービスの運用環境を保証するものではありません。配備前にセキュリティレビューと負荷テストを推奨します。

---

<div align="center">

### 🔗 作った人

<a href="https://www.youtube.com/@Bigad2007"><img src="https://img.shields.io/badge/YouTube-FF0033?style=for-the-badge&logo=youtube&logoColor=FFFFFF" alt="YouTube" /></a>
<a href="https://discord.gg/bE5fAxyNWj"><img src="https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=FFFFFF" alt="Discord" /></a>

<sub>© 2026 <b>Bigad</b> (비가드)</sub>

</div>
