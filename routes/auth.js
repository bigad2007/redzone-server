const express  = require('express');
const router   = express.Router();
const { db, admin } = require('../utils/firebase');

// POST /auth/verify
router.post('/verify', async (req, res) => {
  const { uid, email, displayName } = req.body;
  const deviceId = req.deviceId;
  const ip       = req.ip;

  if (!uid || !email) return res.status(400).json({ code: 'MISSING_PARAMS' });

  try {
    const userRef = db.collection('users').doc(uid);
    const userDoc = await userRef.get();

    // ── 기존 유저 ──
    if (userDoc.exists) {
      const data = userDoc.data();
      return res.json({
        isNew:     false,
        pubgUID:   data.pubgUID  || null,
        banned:    data.status   === 'banned',
        banReason: data.banReason || null,
      });
    }

    // ── 신규 가입: 기기 중복 체크 ──
    const deviceSnap = await db.collection('users')
      .where('deviceIds', 'array-contains', deviceId)
      .get();

    if (!deviceSnap.empty) {
      await db.collection('securityLogs').add({
        uid, type: 'DUPLICATE_DEVICE_SIGNUP',
        deviceId, ip,
        existingUid: deviceSnap.docs[0].id,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return res.status(403).json({ code: 'DEVICE_ALREADY_REGISTERED' });
    }

    // ── 초대 코드 생성 ──
    const inviteCode = generateInviteCode();

    // ✅ joinedDate 문자열 필드 추가 (관리자 쿼리용)
    const today = new Date().toISOString().split('T')[0];

    await userRef.set({
      uid, email, displayName,
      pubgUID:     null,
      coins:       100,
      diamonds:    0,
      status:      'active',
      deviceIds:   [deviceId],
      lastIp:      ip,
      inviteCode,
      invitedBy:   null,
      totalEarned: 100,
      totalAds:    0,
      totalExchanges: 0,
      dailyCoinsEarned: {},
      missionDaily:  {},
      miningRatePerHour: 10,
      vaultMax:      100,
      upgradeSpeed:  0,
      upgradeVault:  0,
      upgradeOffline: 0,
      boosterActive: false,
      boosterEndsAt: null,
      attendanceStreak: 0,
      monthlyExchanges: {},
      lastMiningCollect: admin.firestore.FieldValue.serverTimestamp(),
      flagged:     false,
      flagReason:  null,
      joinedDate:  today,                                          // ✅ 문자열 날짜 (관리자 쿼리용)
      joinedAt:    admin.firestore.FieldValue.serverTimestamp(),   // 타임스탬프
      updatedAt:   admin.firestore.FieldValue.serverTimestamp(),
    });

    // 가입 보너스 내역
    await db.collection('coinHistory').add({
      uid, amount: 100, description: '가입 보너스',
      type: 'earn', balanceAfter: 100,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return res.json({ isNew: true, pubgUID: null, banned: false });

  } catch (err) {
    console.error('Auth verify error:', err);
    return res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// 초대 코드 생성 (8자리, 충돌 가능성 매우 낮음)
function generateInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

module.exports = router;
