<div align="center">

<p><a href="README.md">English</a> · <b>한국어</b> · <a href="README.ja.md">日本語</a> · <a href="README.zh.md">中文</a></p>

<img src="https://capsule-render.vercel.app/api?type=rect&height=150&color=0:000000,50:0d0221,100:000000&text=REDZONE%20SERVER&fontSize=46&fontColor=00F5D4&desc=Coin%20Mining%20%C2%B7%20Mission%20%C2%B7%20Reward%20Exchange%20Backend&descAlignY=73&descSize=15&stroke=9B5DE5&strokeWidth=1" alt="REDZONE SERVER" width="100%" />

# 🪙 Redzone Server

**코인 채굴 · 미션 · 뽑기 · 친구 초대 · 리워드 교환까지 담은 리워드 앱 백엔드.**

<img src="https://img.shields.io/badge/Node.js-00F5D4?style=for-the-badge&logo=nodedotjs&logoColor=000000" alt="Node.js" />
<img src="https://img.shields.io/badge/Express_4-9B5DE5?style=for-the-badge&logo=express&logoColor=000000" alt="Express" />
<img src="https://img.shields.io/badge/Firebase-00F5D4?style=for-the-badge&logo=firebase&logoColor=000000" alt="Firebase" />
<img src="https://img.shields.io/badge/Auth-ID_Token-9B5DE5?style=for-the-badge&labelColor=000000" alt="ID Token" />

</div>

---

## ✨ 이 서버가 하는 일

모바일 앱이 보내는 요청을 받아 **코인 잔액과 보상을 서버에서만 계산**하고, 부정 사용을 막는 검증 계층을 두 겹으로 세운 구조입니다.

| 영역 | 엔드포인트 | 내용 |
|---|---|---|
| 🪙 채굴 | `GET /mining/status` · `POST /mining/collect` · `POST /mining/booster` · `POST /mining/upgrade` | 시간당 채굴량, 금고 용량, 오프라인 적립, 부스터(×3) |
| 🎯 미션 | `GET /missions/list` · `POST /missions/attendance` · `/ad-reward` · `/roulette` · `/quiz` · `/youtube` | 출석 · 광고 시청 · OX 퀴즈 · 룰렛 · 유튜브 시청 보상 |
| 🎰 뽑기 | `POST /vending/pull` | 부스터 · 채굴 업그레이드 · 다이아 · 코인 (확률은 서버가 계산) |
| 👥 친구 | `GET /friends/list` · `GET /friends/invite-code` · `POST /friends/apply` | 초대 코드 발급과 친구 등록 |
| 💱 교환 | `POST /exchange/request` · `GET /exchange/history` · `POST /exchange/cancel/:requestId` | 코인 → 상품권 교환 신청, 조건 검증, 관리자 승인 대기 |
| 👤 유저 | `GET /user/profile` · `POST /user/uid` · `GET /user/coin-history` | 프로필, 게임 UID 등록, 코인 이력 |
| 🛡️ 관리자 | `GET /admin/dashboard` · `/exchanges` · `POST /exchanges/:id/approve` · `POST /exchanges/:id/reject` · `/users` · `POST /users/:uid/ban` 등 | 교환 승인·거절, 유저 제재, 코인 조정, 보안 로그 |
| 📺 광고 | `GET /ads/admob-callback` · `GET /ads/status/:transactionId` | AdMob SSV 콜백 수신과 처리 상태 조회 |

---

## 🧠 작동 원리

### 요청 한 건이 지나가는 길

```mermaid
flowchart TD
    A["앱 요청"] --> B["helmet · CORS · JSON 10kb 제한"]
    B --> C["전역 Rate Limit<br/>IP당 분당 60회"]
    C --> D{"경로"}
    D -->|"GET /ads/admob-callback"| E["서명 검증 후 광고 보상 처리<br/>(토큰 인증 없음)"]
    D -->|"그 외 /auth 이하"| F["authMiddleware"]
    D -->|"/mining /missions /vending<br/>/exchange /friends /user"| G["authMiddleware"]
    D -->|"/admin"| H["authMiddleware + requireAdmin"]
    F --> I["Bearer 토큰 검증"]
    G --> I
    H --> I
    I --> J{"Firebase ID 토큰 유효?<br/>폐기되지 않았는가?"}
    J -->|"아니오"| K["401 토큰 오류<br/>EXPIRED · REVOKED · INVALID"]
    J -->|"예"| L["앱 버전 · 기기 ID 헤더 확인"]
    L --> M["securityMiddleware"]
    M --> N["유저별 분당 30회 제한"]
    N --> O["동일 IP 다중 계정 탐지<br/>3개 이상이면 플래그"]
    O --> P["등록 기기 검증 (최대 2대)"]
    P --> Q["라우트 핸들러"]
    Q --> R["Firestore 트랜잭션<br/>잔액 확인 → 차감 → 적립"]
    R --> S["JSON 응답"]
```

### 잔액은 앱에서 계산하지 않습니다

코인·다이아·채굴량은 **전부 서버에서** 계산합니다. 앱이 보낸 숫자를 그대로 믿는 곳은 없습니다.

- **채굴** — `calcVault()`가 마지막 수령 시각부터 지난 시간에 시간당 채굴량을 곱해 용량 한도까지만 적립합니다. 수령은 `db.runTransaction()` 안에서 처리해, 동시에 두 번 눌러도 한 번만 적립됩니다.
- **뽑기** — `Math.random() * 100 < item.chance` 로 **서버에서** 성공 여부를 뽑습니다. 클라이언트가 확률에 개입할 수 없습니다.
- **교환** — 신청 시 가입 7일 이상, 광고 50회 이상, 게임 UID 등록, 계정 플래그 없음, 잔액 충분을 모두 통과해야 합니다. 통과하면 코인을 먼저 차감하고 `exchange_requests`에 `pending`으로 넣은 뒤, 관리자가 승인·거절합니다.

### 교환 조건

```mermaid
flowchart LR
    A["코인 보유"] --> B{"가입 7일 이상?"}
    B -->|"아니오"| X["ACCOUNT_TOO_NEW"]
    B -->|"예"| C{"누적 광고 50회 이상?"}
    C -->|"아니오"| X2["INSUFFICIENT_ADS"]
    C -->|"예"| D{"게임 UID 등록됨?"}
    D -->|"아니오"| X3["PUBG_UID_MISSING"]
    D -->|"예"| E{"플래그된 계정인가?"}
    E -->|"예"| X4["ACCOUNT_FLAGGED"]
    E -->|"아니오"| F{"잔액 ≥ 패키지 가격?"}
    F -->|"아니오"| X5["INSUFFICIENT_COINS"]
    F -->|"예"| G["코인 차감 → 교환 신청 생성"]
    G --> H{"관리자 검토"}
    H -->|"승인"| I["상품 지급 완료 처리"]
    H -->|"거절"| J["코인 환급"]
```

- 교환 패키지는 `EXCHANGE_RATES`에 고정되어 있습니다 (100 / 510 / 1050 / 2700 / 5500 / 11200 단위).
- 월 3회, 신청 간 7일 쿨다운이 적용됩니다.

### 보안 미들웨어가 하는 세 가지

1. **유저 단위 속도 제한** — uid당 분당 30회. IP 제한(60회)과 별도로 걸어 한 IP에 여러 계정이 있어도 각각 제한됩니다.
2. **다중 계정 탐지** — 같은 IP로 3개 이상 계정이 접근하면 보안 로그를 남기고 계정에 `flagged`를 표시합니다.
3. **기기 고정** — 계정당 기기 2대까지 등록. 새 기기로 접근하면 자동 등록하거나 `TOO_MANY_DEVICES`로 막습니다.

---

## 🗂️ 구조

```text
redzone-server/
├── index.js                  # 앱 조립 · 미들웨어 체인 · 라우터 마운트
├── package.json
├── .env.example              # 필요한 환경변수 목록 (직접 값을 채워 .env 로 복사)
├── routes/
│   ├── auth.js               # 토큰 검증 / 유저 초기화
│   ├── mining.js             # 채굴 적립 · 부스터 · 업그레이드
│   ├── missions.js           # 출석 · 광고 · 룰렛 · 퀴즈 · 유튜브
│   ├── vending.js            # 뽑기 (서버 확률 계산)
│   ├── exchange.js           # 코인 → 상품권 교환 신청
│   ├── friends.js            # 친구 · 초대 코드
│   ├── user.js               # 프로필 · 코인 이력
│   ├── admin.js              # 교환 승인 · 유저 제재 · 보안 로그
│   └── ads.js                # AdMob SSV 콜백
├── middleware/
│   ├── authMiddleware.js     # Firebase ID 토큰 · 앱 버전 · 기기 ID
│   └── securityMiddleware.js # 유저 속도 제한 · 다중 계정 · 기기 검증
└── utils/
    └── firebase.js           # Firebase Admin 초기화 · getUser()
```

---

## 🚀 실행

### 1. 패키지 설치

```bash
git clone https://github.com/bigad2007/redzone-server.git
cd redzone-server
npm install
```

### 2. 환경변수 설정

`.env.example`을 복사해 `.env`를 만들고 값을 채웁니다.

```bash
cp .env.example .env
```

| 변수 | 설명 |
|---|---|
| `FIREBASE_PROJECT_ID` | Firebase 프로젝트 ID |
| `FIREBASE_CLIENT_EMAIL` | 서비스 계정 이메일 |
| `FIREBASE_PRIVATE_KEY` | 서비스 계정 개인 키 |
| `PORT` | 서버 포트 (기본 3000) |
| `ADMIN_UID` | 관리자 라우트를 허용할 Firebase Auth UID |
| `ADMOB_SECRET` | AdMob SSV 서명 검증 시크릿 |
| `APP_INTEGRITY_SECRET` | 앱 무결성 토큰 시크릿 |

> ⚠️ `.env.example`의 값은 **예시 자리표시자**로 취급하고, 실제 배포에는 절대 커밋하지 마세요. 이 저장소는 `.gitignore`로 `.env`를 제외하지만, 서비스 계정 키를 공개 저장소에 올린 적이 있다면 **키를 폐기하고 재발급**하는 것이 안전합니다.

### 3. 실행

```bash
npm start      # node index.js
npm run dev    # nodemon
```

`✅ 레드존 서버 실행 중 - PORT 3000` 이 찍히면 정상입니다.

### 4. 동작 확인

```bash
curl http://localhost:3000/ads/status/test
```

인증이 필요한 라우트는 아래 세 헤더를 모두 보내야 응답합니다.

```http
Authorization: Bearer <Firebase ID 토큰>
x-app-version: 1.0.0
x-device-id: <기기 고유값>
```

---

## ⚠️ 운영할 때 주의

- 토큰 검증은 `verifyIdToken(token, true)`로 **폐기 여부까지** 확인합니다. 클라이언트에서 토큰을 갱신하지 않으면 `TOKEN_EXPIRED`가 납니다.
- `x-app-version`이 `1.0.0`보다 작으면 `APP_UPDATE_REQUIRED`로 막힙니다. 앱 업데이트 강제 장치이므로 버전 문자열 관리가 필요합니다.
- 교환 승인은 **사람이** 합니다. 승인·거절 처리 전에 실제 지급 가능 여부와 계정 상태를 확인하세요.
- 보안 로그(`security-logs`)는 다중 계정·기기 초과 같은 신호를 모아둔 곳입니다. 주기적으로 확인하는 것을 권장합니다.
- 이 서버는 실제 보상을 지급하는 구조입니다. 광고 보상과 교환 조건은 앱스토어·광고 플랫폼 정책과 함께 검토해야 합니다.

---

## 📄 라이선스 & 면책

- 저작권은 **비가드(Bigad)** 에게 있습니다. 무단 복제·재배포를 금합니다.
- 이 코드는 개인 프로젝트로, 특정 서비스의 운영 환경을 보증하지 않습니다. 배포 전 보안 검토와 부하 테스트를 권장합니다.

---

<div align="center">

### 🔗 만든 사람

<a href="https://www.youtube.com/@Bigad2007"><img src="https://img.shields.io/badge/YouTube-FF0033?style=for-the-badge&logo=youtube&logoColor=FFFFFF" alt="YouTube" /></a>
<a href="https://discord.gg/bE5fAxyNWj"><img src="https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=FFFFFF" alt="Discord" /></a>

<sub>© 2026 <b>Bigad</b> (비가드)</sub>

</div>
