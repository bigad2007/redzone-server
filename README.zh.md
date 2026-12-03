<div align="center">

<p><a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <b>中文</b></p>

<img src="https://capsule-render.vercel.app/api?type=rect&height=150&color=0:000000,50:0d0221,100:000000&text=REDZONE%20SERVER&fontSize=46&fontColor=00F5D4&desc=%E9%87%91%E5%B8%81%E6%8C%96%E7%9F%BF%20%C2%B7%20%E4%BB%BB%E5%8A%A1%20%C2%B7%20%E5%A5%96%E5%8A%B1%E5%85%91%E6%8D%A2%E5%90%8E%E7%AB%AF&descAlignY=73&descSize=15&stroke=9B5DE5&strokeWidth=1" alt="REDZONE SERVER" width="100%" />

# 🪙 Redzone Server

**涵盖金币挖矿、任务、抽奖、好友邀请和奖励兑换的奖励应用后端。**

<img src="https://img.shields.io/badge/Node.js-00F5D4?style=for-the-badge&logo=nodedotjs&logoColor=000000" alt="Node.js" />
<img src="https://img.shields.io/badge/Express_4-9B5DE5?style=for-the-badge&logo=express&logoColor=000000" alt="Express" />
<img src="https://img.shields.io/badge/Firebase-00F5D4?style=for-the-badge&logo=firebase&logoColor=000000" alt="Firebase" />
<img src="https://img.shields.io/badge/Auth-ID_Token-9B5DE5?style=for-the-badge&labelColor=000000" alt="ID Token" />

</div>

---

## ✨ 这个服务器做什么

接收移动端应用的请求，**金币余额与奖励只在服务器端计算**，并在前面加了两层校验来防止滥用。

| 领域 | 接口 | 内容 |
|---|---|---|
| 🪙 挖矿 | `GET /mining/status` · `POST /mining/collect` · `POST /mining/booster` · `POST /mining/upgrade` | 每小时产出、金库容量、离线累积、加速器（×3） |
| 🎯 任务 | `GET /missions/list` · `POST /missions/attendance` · `/ad-reward` · `/roulette` · `/quiz` · `/youtube` | 签到 · 看广告 · 判断题 · 转盘 · 看 YouTube 奖励 |
| 🎰 抽奖 | `POST /vending/pull` | 加速器 · 挖矿升级 · 钻石 · 金币（概率由服务器计算） |
| 👥 好友 | `GET /friends/list` · `GET /friends/invite-code` · `POST /friends/apply` | 发放邀请码与好友登记 |
| 💱 兑换 | `POST /exchange/request` · `GET /exchange/history` · `POST /exchange/cancel/:requestId` | 金币 → 礼品卡申请、条件校验、等待管理员审核 |
| 👤 用户 | `GET /user/profile` · `POST /user/uid` · `GET /user/coin-history` | 个人资料、游戏 UID 登记、金币记录 |
| 🛡️ 管理 | `GET /admin/dashboard` · `/exchanges` · `POST /exchanges/:id/approve` · `POST /exchanges/:id/reject` · `/users` · `POST /users/:uid/ban` | 兑换批准与拒绝、封禁用户、调整金币、安全日志 |
| 📺 广告 | `GET /ads/admob-callback` · `GET /ads/status/:transactionId` | 接收 AdMob SSV 回调并查询处理状态 |

---

## 🧠 工作原理

### 一个请求经过的路径

```mermaid
flowchart TD
    A["应用请求"] --> B["helmet · CORS · JSON 10kB 上限"]
    B --> C["全局限流<br/>每个 IP 每分钟 60 次"]
    C --> D{"路由"}
    D -->|"GET /ads/admob-callback"| E["验证签名后发放广告奖励<br/>(无令牌认证)"]
    D -->|"其他 /auth 路由"| F["authMiddleware"]
    D -->|"/mining /missions /vending<br/>/exchange /friends /user"| G["authMiddleware"]
    D -->|"/admin"| H["authMiddleware + requireAdmin"]
    F --> I["校验 Bearer 令牌"]
    G --> I
    H --> I
    I --> J{"Firebase ID 令牌有效?<br/>未被吊销?"}
    J -->|"否"| K["401 令牌错误<br/>EXPIRED · REVOKED · INVALID"]
    J -->|"是"| L["检查应用版本与设备 ID 请求头"]
    L --> M["securityMiddleware"]
    M --> N["每个用户每分钟 30 次"]
    N --> O["检测同一 IP 多账号<br/>3 个及以上打标记"]
    O --> P["校验已登记设备（最多 2 台）"]
    P --> Q["路由处理器"]
    Q --> R["Firestore 事务<br/>检查余额 → 扣减 → 增加"]
    R --> S["JSON 响应"]
```

### 余额不在应用里计算

金币、钻石和挖矿产出**全部由服务器**计算。没有任何一处直接相信应用发来的数字。

- **挖矿** — `calcVault()` 用距离上次领取的小时数乘以每小时产出，并按容量上限封顶。领取在 `db.runTransaction()` 中处理，同时点两次也只会计入一次。
- **抽奖** — 用 `Math.random() * 100 < item.chance` 在**服务器端**判定是否中奖。客户端无法干预概率。
- **兑换** — 申请时必须同时满足：注册满 7 天、累计看广告 50 次以上、已登记游戏 UID、账号未被标记、余额充足。通过后先扣除金币，在 `exchange_requests` 中写入 `pending`，再由管理员批准或拒绝。

### 兑换条件

```mermaid
flowchart LR
    A["持有金币"] --> B{"注册满 7 天?"}
    B -->|"否"| X["ACCOUNT_TOO_NEW"]
    B -->|"是"| C{"累计广告 50 次以上?"}
    C -->|"否"| X2["INSUFFICIENT_ADS"]
    C -->|"是"| D{"已登记游戏 UID?"}
    D -->|"否"| X3["PUBG_UID_MISSING"]
    D -->|"是"| E{"账号被标记?"}
    E -->|"是"| X4["ACCOUNT_FLAGGED"]
    E -->|"否"| F{"余额 ≥ 礼包价格?"}
    F -->|"否"| X5["INSUFFICIENT_COINS"]
    F -->|"是"| G["扣除金币 → 创建兑换申请"]
    G --> H{"管理员审核"}
    H -->|"批准"| I["标记发放完成"]
    H -->|"拒绝"| J["退还金币"]
```

- 兑换礼包固定在 `EXCHANGE_RATES` 中（100 / 510 / 1050 / 2700 / 5500 / 11200 单位）。
- 每月最多 3 次，两次申请之间需间隔 7 天。

### 安全中间件做的三件事

1. **按用户限流** — 每个 uid 每分钟 30 次，与 IP 限流（60 次）分开，因此同一 IP 下的多个账号各自受限。
2. **多账号检测** — 同一 IP 出现 3 个以上账号时写入安全日志并给账号打上 `flagged`。
3. **设备绑定** — 每个账号最多登记 2 台设备。新设备会自动登记，或以 `TOO_MANY_DEVICES` 拦截。

---

## 🗂️ 结构

```text
redzone-server/
├── index.js                  # 应用组装 · 中间件链 · 路由挂载
├── package.json
├── .env.example              # 所需环境变量列表（复制为 .env 后填写）
├── routes/
│   ├── auth.js               # 令牌校验 / 用户初始化
│   ├── mining.js             # 挖矿累积 · 加速器 · 升级
│   ├── missions.js           # 签到 · 广告 · 转盘 · 答题 · YouTube
│   ├── vending.js            # 抽奖（服务器端计算概率）
│   ├── exchange.js           # 金币 → 礼品卡申请
│   ├── friends.js            # 好友 · 邀请码
│   ├── user.js               # 个人资料 · 金币记录
│   ├── admin.js              # 兑换批准 · 用户封禁 · 安全日志
│   └── ads.js                # AdMob SSV 回调
├── middleware/
│   ├── authMiddleware.js     # Firebase ID 令牌 · 应用版本 · 设备 ID
│   └── securityMiddleware.js # 用户限流 · 多账号 · 设备校验
└── utils/
    └── firebase.js           # Firebase Admin 初始化 · getUser()
```

---

## 🚀 运行

### 1. 安装依赖

```bash
git clone https://github.com/bigad2007/redzone-server.git
cd redzone-server
npm install
```

### 2. 配置环境变量

复制 `.env.example` 为 `.env` 并填入值。

```bash
cp .env.example .env
```

| 变量 | 说明 |
|---|---|
| `FIREBASE_PROJECT_ID` | Firebase 项目 ID |
| `FIREBASE_CLIENT_EMAIL` | 服务账号邮箱 |
| `FIREBASE_PRIVATE_KEY` | 服务账号私钥 |
| `PORT` | 服务器端口（默认 3000） |
| `ADMIN_UID` | 允许调用管理路由的 Firebase Auth UID |
| `ADMOB_SECRET` | 校验 AdMob SSV 签名用的密钥 |
| `APP_INTEGRITY_SECRET` | 应用完整性令牌密钥 |

> ⚠️ 把 `.env.example` 里的值都当作**示例占位符**，绝不要提交真实部署值。`.gitignore` 已排除 `.env`，但如果服务账号密钥曾被推送到公开仓库，**吊销并重新签发**才是安全的做法。

### 3. 启动

```bash
npm start      # node index.js
npm run dev    # nodemon
```

日志出现 `✅ 레드존 서버 실행 중 - PORT 3000` 即为正常。

### 4. 确认可用

```bash
curl http://localhost:3000/ads/status/test
```

需要认证的路由必须同时发送三个请求头。

```http
Authorization: Bearer <Firebase ID token>
x-app-version: 1.0.0
x-device-id: <device identifier>
```

---

## ⚠️ 运维注意

- 令牌校验使用 `verifyIdToken(token, true)`，会**连吊销一起检查**。客户端不刷新令牌就会出现 `TOKEN_EXPIRED`。
- `x-app-version` 小于 `1.0.0` 会被 `APP_UPDATE_REQUIRED` 拦截。这是强制更新的机制，所以版本字符串需要维护。
- 兑换审批由**人**完成。批准或拒绝之前，请确认实际能否发放以及账号状态。
- 安全日志（`security-logs`）汇总了多账号、设备超额等信号，建议定期查看。
- 这个服务器会真实发放奖励。广告奖励与兑换条件需要结合应用商店和广告平台的政策一起评估。

---

## 📄 许可与免责

- 版权归 **비가드 (Bigad)** 所有。禁止擅自复制与再分发。
- 这是个人项目，不保证适用于任何特定服务的生产环境。部署前建议做安全审查与压力测试。

---

<div align="center">

### 🔗 作者

<a href="https://www.youtube.com/@Bigad2007"><img src="https://img.shields.io/badge/YouTube-FF0033?style=for-the-badge&logo=youtube&logoColor=FFFFFF" alt="YouTube" /></a>
<a href="https://discord.gg/bE5fAxyNWj"><img src="https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=FFFFFF" alt="Discord" /></a>

<sub>© 2026 <b>Bigad</b> (비가드)</sub>

</div>
