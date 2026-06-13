const express = require('express');
const router  = express.Router();
const { db, admin } = require('../utils/firebase');

const EXCHANGE_RATES = {
  100:    30000,
  510:   150000,
  1050:  300000,
  2700:  730000,
  5500: 1440000,
  11200:2880000,
};
const MIN_DAYS  = 7;
const MIN_ADS   = 50;
const MONTHLY   = 3;
const COOLDOWN  = 7;

// POST /exchange/request — ✅ res.json() 트랜잭션 밖으로 이동
router.post('/request', async (req, res) => {
  const uid = req.user.uid;
  const { gCoinAmount } = req.body;
  if (!EXCHANGE_RATES[gCoinAmount]) return res.status(400).json({ code: 'INVALID_PACKAGE' });

  const coinsNeeded = EXCHANGE_RATES[gCoinAmount];
  let requestId = null; // ✅ 트랜잭션 밖에 선언

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user = userDoc.data();

      // 조건 검증
      const joinedAt  = user.joinedAt?.toDate ? user.joinedAt.toDate() : new Date(user.joinedAt);
      if ((Date.now() - joinedAt.getTime()) / 86400000 < MIN_DAYS) throw new Error('ACCOUNT_TOO_NEW');
      if ((user.totalAds || 0) < MIN_ADS) throw new Error('INSUFFICIENT_ADS');
      if (!user.pubgUID) throw new Error('PUBG_UID_MISSING');
      if (user.flagged)  throw new Error('ACCOUNT_FLAGGED');
      if ((user.coins || 0) < coinsNeeded) throw new Error('INSUFFICIENT_COINS');

      const thisMonth    = new Date().toISOString().slice(0, 7);
      const monthlyCount = user.monthlyExchanges?.[thisMonth] || 0;
      if (monthlyCount >= MONTHLY) throw new Error('MONTHLY_LIMIT');

      if (user.lastExchangeAt) {
        const lastEx = user.lastExchangeAt.toDate ? user.lastExchangeAt.toDate() : new Date(user.lastExchangeAt);
        if ((Date.now() - lastEx.getTime()) / 86400000 < COOLDOWN) throw new Error('COOLDOWN_ACTIVE');
      }

      const newCoins = user.coins - coinsNeeded;
      const reqRef   = db.collection('exchangeRequests').doc();
      requestId = reqRef.id; // ✅ 저장

      tx.update(userRef, {
        coins: newCoins,
        lastExchangeAt: admin.firestore.FieldValue.serverTimestamp(),
        totalExchanges: (user.totalExchanges || 0) + 1,
        monthlyExchanges: { ...user.monthlyExchanges, [thisMonth]: monthlyCount + 1 },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(reqRef, {
        id: reqRef.id, uid, pubgUID: user.pubgUID,
        displayName: user.displayName,
        gCoinAmount, coinsUsed: coinsNeeded,
        status: 'pending', deviceId: req.deviceId, ip: req.ip,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(db.collection('coinHistory').doc(), {
        uid, amount: -coinsNeeded,
        description: `${gCoinAmount}G코인 교환 신청`,
        type: 'spend', balanceAfter: newCoins,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ success: true, requestId }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = [
      'ACCOUNT_TOO_NEW','INSUFFICIENT_ADS','PUBG_UID_MISSING',
      'ACCOUNT_FLAGGED','INSUFFICIENT_COINS','MONTHLY_LIMIT',
      'COOLDOWN_ACTIVE','INVALID_PACKAGE','USER_NOT_FOUND',
    ];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// GET /exchange/history
router.get('/history', async (req, res) => {
  try {
    const snap = await db.collection('exchangeRequests')
      .where('uid', '==', req.user.uid)
      .orderBy('createdAt', 'desc').limit(20).get();
    const list = snap.docs.map(doc => {
      const d = doc.data();
      return {
        id: doc.id, gAmount: d.gCoinAmount, coinsUsed: d.coinsUsed,
        status: d.status,
        createdAt:   d.createdAt?.toDate?.()?.toLocaleDateString('ko-KR') || '-',
        completedAt: d.completedAt?.toDate?.()?.toLocaleDateString('ko-KR') || null,
      };
    });
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /exchange/cancel/:id
router.post('/cancel/:requestId', async (req, res) => {
  const uid = req.user.uid;
  const { requestId } = req.params;
  let refunded = 0; // ✅ 트랜잭션 밖에 선언

  try {
    await db.runTransaction(async (tx) => {
      const reqRef = db.collection('exchangeRequests').doc(requestId);
      const reqDoc = await tx.get(reqRef);
      if (!reqDoc.exists) throw new Error('REQUEST_NOT_FOUND');
      const data = reqDoc.data();
      if (data.uid !== uid) throw new Error('FORBIDDEN');
      if (data.status !== 'pending') throw new Error('CANNOT_CANCEL');

      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      const user    = userDoc.data();
      refunded      = data.coinsUsed; // ✅ 저장

      // ✅ 취소 시 monthlyExchanges도 복원
      const thisMonthC = new Date().toISOString().slice(0, 7);
      const monthlyCnt = user.monthlyExchanges?.[thisMonthC] || 0;
      tx.update(reqRef, { status: 'cancelled', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.update(userRef, {
        coins: (user.coins || 0) + data.coinsUsed,
        monthlyExchanges: {
          ...user.monthlyExchanges,
          [thisMonthC]: Math.max(0, monthlyCnt - 1),
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('coinHistory').doc(), {
        uid, amount: data.coinsUsed,
        description: `${data.gCoinAmount}G코인 교환 취소 (환불)`,
        type: 'refund', balanceAfter: (user.coins || 0) + data.coinsUsed,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ success: true, refunded }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = ['REQUEST_NOT_FOUND', 'FORBIDDEN', 'CANNOT_CANCEL'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

module.exports = router;
