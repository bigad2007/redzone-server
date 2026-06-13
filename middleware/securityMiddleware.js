const { db, admin } = require('../utils/firebase');

const userRequestMap = new Map();

const getUserRequests = (uid) => {
  const now = Date.now();
  const windowMs = 60 * 1000;
  if (!userRequestMap.has(uid)) userRequestMap.set(uid, []);
  const filtered = userRequestMap.get(uid).filter(t => now - t < windowMs);
  userRequestMap.set(uid, filtered);
  return filtered;
};

// =========================================================
// 보안 미들웨어
// =========================================================
const securityMiddleware = async (req, res, next) => {
  const uid      = req.user.uid;
  const deviceId = req.deviceId;
  const ip       = req.ip;

  try {
    // 1. 유저별 Rate Limiting
    const requests = getUserRequests(uid);
    if (requests.length >= 30) {
      await logSecurity(uid, 'RATE_LIMIT_USER', { ip, deviceId, count: requests.length });
      return res.status(429).json({ code: 'USER_RATE_LIMIT' });
    }
    requests.push(Date.now());
    userRequestMap.set(uid, requests);

    // 2. 동일 IP 다중 계정 감지
    const ipCountSnap = await db.collection('users')
      .where('lastIp', '==', ip)
      .get();
    const relatedUids = ipCountSnap.docs.map(d => d.id).filter(id => id !== uid);
    if (relatedUids.length >= 3) {
      await logSecurity(uid, 'MULTI_ACCOUNT_IP', { ip, relatedUids });
      await db.collection('users').doc(uid).update({ flagged: true, flagReason: 'MULTI_ACCOUNT_IP' });
    }

    // 3. 기기 ID 검증 (✅ /auth/verify는 새 유저 생성 전이므로 기기 체크 생략)
    const isAuthVerify = req.path === '/verify' || req.originalUrl.includes('/auth/verify');
    if (!isAuthVerify) {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await userRef.get();
      if (userDoc.exists) {
        const data = userDoc.data();
        const registered = data.deviceIds || [];
        if (!registered.includes(deviceId)) {
          if (registered.length >= 2) {
            await logSecurity(uid, 'TOO_MANY_DEVICES', { deviceId, existing: registered });
            return res.status(403).json({ code: 'TOO_MANY_DEVICES' });
          }
          await userRef.update({
            deviceIds: admin.firestore.FieldValue.arrayUnion(deviceId),
            lastIp: ip,
          });
        } else {
          await userRef.update({ lastIp: ip });
        }
      }
    }

    next();
  } catch (err) {
    console.error('Security middleware error:', err);
    next();
  }
};

// =========================================================
// 보안 로그 (별도 export)
// =========================================================
async function logSecurity(uid, type, extra = {}) {
  try {
    await db.collection('securityLogs').add({
      uid, type, ...extra,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.error('Security log error:', e);
  }
}

// ✅ 올바른 export 방식
securityMiddleware.logSecurity = logSecurity;
module.exports = securityMiddleware;
