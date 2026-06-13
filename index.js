require('dotenv').config();
const express    = require('express');
const helmet     = require('helmet');
const cors       = require('cors');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');

const authMiddleware     = require('./middleware/authMiddleware');
const securityMiddleware = require('./middleware/securityMiddleware');

const authRoutes     = require('./routes/auth');
const miningRoutes   = require('./routes/mining');
const missionRoutes  = require('./routes/missions');
const vendingRoutes  = require('./routes/vending');
const exchangeRoutes = require('./routes/exchange');
const friendsRoutes  = require('./routes/friends');
const userRoutes     = require('./routes/user');
const adminRoutes    = require('./routes/admin');
const adRoutes       = require('./routes/ads');

const app  = express();
const PORT = process.env.PORT || 3000;

// ====================================================
// 기본 보안 헤더
// ====================================================
app.use(helmet());
app.use(cors({ origin: '*', methods: ['GET', 'POST'] }));
app.use(express.json({ limit: '10kb' })); // 요청 크기 제한
app.use(morgan('combined'));

// ====================================================
// 전역 Rate Limiting (IP당 분당 60회)
// ====================================================
app.use(rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { code: 'RATE_LIMIT_EXCEEDED', message: '요청이 너무 많습니다. 잠시 후 시도해주세요.' },
  standardHeaders: true,
  legacyHeaders: false,
}));

// ====================================================
// AdMob SSV 콜백 (인증 없이 허용, 서명 검증으로 보안)
// ====================================================
app.use('/ads', adRoutes);

// ====================================================
// 인증이 필요한 라우트 (Firebase 토큰 검증)
// ====================================================
app.use('/auth',     authMiddleware, authRoutes);
app.use('/mining',   authMiddleware, securityMiddleware, miningRoutes);
app.use('/missions', authMiddleware, securityMiddleware, missionRoutes);
app.use('/vending',  authMiddleware, securityMiddleware, vendingRoutes);
app.use('/exchange', authMiddleware, securityMiddleware, exchangeRoutes);
app.use('/friends',  authMiddleware, securityMiddleware, friendsRoutes);
app.use('/user',     authMiddleware, securityMiddleware, userRoutes);

// ====================================================
// 관리자 전용 라우트 (Firebase 토큰 + 관리자 권한 검증)
// ====================================================
app.use('/admin', authMiddleware, requireAdmin, adminRoutes);

function requireAdmin(req, res, next) {
  if (req.user.uid !== process.env.ADMIN_UID) {
    return res.status(403).json({ code: 'FORBIDDEN', message: '관리자 권한이 필요합니다.' });
  }
  next();
}

// ====================================================
// 404 처리
// ====================================================
app.use((req, res) => {
  res.status(404).json({ code: 'NOT_FOUND' });
});

// ====================================================
// 전역 에러 핸들러
// ====================================================
app.use((err, req, res, next) => {
  console.error('SERVER ERROR:', err);
  res.status(500).json({ code: 'SERVER_ERROR', message: '서버 오류가 발생했습니다.' });
});

app.listen(PORT, () => {
  console.log(`✅ 레드존 서버 실행 중 - PORT ${PORT}`);
});

module.exports = app;
