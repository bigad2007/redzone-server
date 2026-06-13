const { auth, db } = require('../utils/firebase');

module.exports = async (req, res, next) => {
  try {
    // 1. Authorization 헤더 확인
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ code: 'MISSING_TOKEN' });
    }

    const token = authHeader.split('Bearer ')[1];

    // 2. Firebase 토큰 검증 (만료, 변조 체크)
    let decoded;
    try {
      decoded = await auth.verifyIdToken(token, true); // checkRevoked=true
    } catch (e) {
      if (e.code === 'auth/id-token-expired') {
        return res.status(401).json({ code: 'TOKEN_EXPIRED' });
      }
      if (e.code === 'auth/id-token-revoked') {
        return res.status(401).json({ code: 'TOKEN_REVOKED' });
      }
      return res.status(401).json({ code: 'INVALID_TOKEN' });
    }

    // 3. 앱 버전 확인 (구버전 차단)
    const appVersion = req.headers['x-app-version'];
    const MIN_VERSION = '1.0.0';
    if (!appVersion || appVersion < MIN_VERSION) {
      return res.status(400).json({ code: 'APP_UPDATE_REQUIRED' });
    }

    // 4. 기기 ID 확인
    const deviceId = req.headers['x-device-id'];
    if (!deviceId) {
      return res.status(400).json({ code: 'MISSING_DEVICE_ID' });
    }

    // 5. DB에서 유저 상태 확인
    const userDoc = await db.collection('users').doc(decoded.uid).get();

    if (userDoc.exists) {
      const userData = userDoc.data();

      // 계정 정지 확인
      if (userData.status === 'banned') {
        return res.status(403).json({
          code: 'ACCOUNT_BANNED',
          reason: userData.banReason || '이용 약관 위반',
          until: userData.bannedUntil || null,
        });
      }

      // 임시 정지 확인
      if (userData.status === 'suspended') {
        const now = new Date();
        const until = userData.suspendedUntil?.toDate();
        if (until && now < until) {
          return res.status(403).json({
            code: 'ACCOUNT_SUSPENDED',
            until: until.toISOString(),
          });
        } else {
          // 임시정지 해제
          await db.collection('users').doc(decoded.uid).update({ status: 'active' });
        }
      }

      // 기기 ID 불일치 체크 (등록된 기기와 다른 기기)
      if (userData.deviceId && userData.deviceId !== deviceId) {
        // 다른 기기에서 로그인 시도 → 로그 기록
        await db.collection('securityLogs').add({
          uid: decoded.uid,
          type: 'DEVICE_MISMATCH',
          knownDeviceId: userData.deviceId,
          attemptDeviceId: deviceId,
          ip: req.ip,
          createdAt: new Date(),
        });
      }
    }

    // req에 유저 정보 첨부
    req.user = { uid: decoded.uid, email: decoded.email };
    req.deviceId = deviceId;
    next();

  } catch (err) {
    console.error('Auth middleware error:', err);
    return res.status(500).json({ code: 'AUTH_ERROR' });
  }
};
