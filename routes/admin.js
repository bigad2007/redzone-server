const express = require('express');
const router  = express.Router();
const { db, admin } = require('../utils/firebase');

// GET /admin/dashboard
router.get('/dashboard', async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];

    const [pendingSnap, totalSnap, todaySnap, flaggedSnap] = await Promise.all([
      db.collection('exchangeRequests').where('status', '==', 'pending').get(),
      db.collection('users').get(),
      // ✅ joinedDate 문자열 필드로 쿼리 (auth.js에서 저장)
      db.collection('users').where('joinedDate', '==', today).get(),
      db.collection('users').where('flagged', '==', true).get(),
    ]);

    res.json({
      pendingExchanges: pendingSnap.size,
      totalUsers:       totalSnap.size,
      todayJoins:       todaySnap.size,
      flaggedUsers:     flaggedSnap.size,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// GET /admin/exchanges
router.get('/exchanges', async (req, res) => {
  const { status = 'pending', limit = 50 } = req.query;
  try {
    const snap = await db.collection('exchangeRequests')
      .where('status', '==', status)
      .orderBy('createdAt', 'asc')
      .limit(parseInt(limit))
      .get();
    const list = snap.docs.map(doc => ({
      id: doc.id, ...doc.data(),
      createdAt: doc.data().createdAt?.toDate?.()?.toISOString() || null,
    }));
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/exchanges/:id/approve
router.post('/exchanges/:id/approve', async (req, res) => {
  const { id }       = req.params;
  const { gCoinCode } = req.body;
  const adminUid     = req.user.uid;

  if (!gCoinCode?.trim()) return res.status(400).json({ code: 'MISSING_CODE' });

  try {
    const reqRef = db.collection('exchangeRequests').doc(id);
    const reqDoc = await reqRef.get();
    if (!reqDoc.exists)              return res.status(404).json({ code: 'NOT_FOUND' });
    if (reqDoc.data().status !== 'pending') return res.status(400).json({ code: 'ALREADY_PROCESSED' });

    await reqRef.update({
      status:      'approved',
      gCoinCode:   gCoinCode.trim(),
      approvedBy:  adminUid,
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt:   admin.firestore.FieldValue.serverTimestamp(),
    });

    await logAdmin(adminUid, 'EXCHANGE_APPROVE', { requestId: id, uid: reqDoc.data().uid, gCoinAmount: reqDoc.data().gCoinAmount });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/exchanges/:id/reject
router.post('/exchanges/:id/reject', async (req, res) => {
  const { id }    = req.params;
  const { reason } = req.body;
  const adminUid  = req.user.uid;

  try {
    await db.runTransaction(async (tx) => {
      const reqRef = db.collection('exchangeRequests').doc(id);
      const reqDoc = await tx.get(reqRef);
      if (!reqDoc.exists)              throw new Error('NOT_FOUND');
      if (reqDoc.data().status !== 'pending') throw new Error('ALREADY_PROCESSED');

      const data    = reqDoc.data();
      const userRef = db.collection('users').doc(data.uid);
      const userDoc = await tx.get(userRef);
      const user    = userDoc.data();

      const thisMonth = new Date().toISOString().slice(0, 7);
      const monthlyCount = user.monthlyExchanges?.[thisMonth] || 0;

      tx.update(reqRef, {
        status: 'rejected', rejectReason: reason || '관리자 거절',
        rejectedBy: adminUid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.update(userRef, {
        coins: (user.coins || 0) + data.coinsUsed,
        // ✅ 관리자 거절 시 monthlyExchanges 복원
        monthlyExchanges: {
          ...user.monthlyExchanges,
          [thisMonth]: Math.max(0, monthlyCount - 1),
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('coinHistory').doc(), {
        uid: data.uid, amount: data.coinsUsed,
        description: `${data.gCoinAmount}G코인 교환 거절 (코인 반환)`,
        type: 'refund', balanceAfter: (user.coins || 0) + data.coinsUsed,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    await logAdmin(adminUid, 'EXCHANGE_REJECT', { requestId: id, reason });
    res.json({ success: true });
  } catch (err) {
    const safe = ['NOT_FOUND', 'ALREADY_PROCESSED'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// GET /admin/users
router.get('/users', async (req, res) => {
  const { flagged, limit = 30 } = req.query;
  try {
    let q = db.collection('users').orderBy('joinedAt', 'desc');
    if (flagged === 'true') q = db.collection('users').where('flagged', '==', true).orderBy('joinedAt', 'desc');
    const snap = await q.limit(parseInt(limit)).get();
    const list = snap.docs.map(doc => {
      const d = doc.data();
      return {
        uid: doc.id, displayName: d.displayName, email: d.email,
        coins: d.coins, diamonds: d.diamonds, totalAds: d.totalAds,
        status: d.status, flagged: d.flagged,
        joinedAt: d.joinedAt?.toDate?.()?.toLocaleDateString('ko-KR') || '-',
      };
    });
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// GET /admin/users/:uid
router.get('/users/:uid', async (req, res) => {
  try {
    const [userDoc, logsSnap] = await Promise.all([
      db.collection('users').doc(req.params.uid).get(),
      db.collection('securityLogs').where('uid', '==', req.params.uid)
        .orderBy('createdAt', 'desc').limit(20).get(),
    ]);
    if (!userDoc.exists) return res.status(404).json({ code: 'NOT_FOUND' });
    res.json({
      user:         { uid: userDoc.id, ...userDoc.data() },
      securityLogs: logsSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/users/:uid/ban
router.post('/users/:uid/ban', async (req, res) => {
  const { reason }  = req.body;
  const adminUid    = req.user.uid;
  const targetUid   = req.params.uid;
  if (targetUid === adminUid) return res.status(400).json({ code: 'CANNOT_BAN_SELF' });
  try {
    await db.collection('users').doc(targetUid).update({
      status: 'banned', banReason: reason || '이용 약관 위반',
      bannedAt: admin.firestore.FieldValue.serverTimestamp(),
      bannedBy: adminUid,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await admin.auth().revokeRefreshTokens(targetUid);
    await logAdmin(adminUid, 'USER_BAN', { targetUid, reason });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/users/:uid/suspend
router.post('/users/:uid/suspend', async (req, res) => {
  const { days = 7, reason } = req.body;
  const adminUid  = req.user.uid;
  const targetUid = req.params.uid;
  const until     = new Date(Date.now() + parseInt(days) * 86400000);
  try {
    await db.collection('users').doc(targetUid).update({
      status: 'suspended', suspendedUntil: until,
      suspendReason: reason || '규정 위반',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await logAdmin(adminUid, 'USER_SUSPEND', { targetUid, days, reason });
    res.json({ success: true, until: until.toISOString() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/users/:uid/unban
router.post('/users/:uid/unban', async (req, res) => {
  const adminUid  = req.user.uid;
  const targetUid = req.params.uid;
  try {
    await db.collection('users').doc(targetUid).update({
      status: 'active', banReason: null, flagged: false,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await logAdmin(adminUid, 'USER_UNBAN', { targetUid });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /admin/users/:uid/adjust-coins
router.post('/users/:uid/adjust-coins', async (req, res) => {
  const { amount, reason } = req.body;
  const adminUid  = req.user.uid;
  const targetUid = req.params.uid;
  if (!amount || !reason) return res.status(400).json({ code: 'MISSING_PARAMS' });

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(targetUid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user     = userDoc.data();
      const newCoins = Math.max(0, (user.coins || 0) + parseInt(amount));
      tx.update(userRef, { coins: newCoins, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.set(db.collection('coinHistory').doc(), {
        uid: targetUid, amount: parseInt(amount),
        description: `관리자 조정: ${reason}`,
        type: 'admin', adjustedBy: adminUid, balanceAfter: newCoins,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
    await logAdmin(adminUid, 'COIN_ADJUST', { targetUid, amount, reason });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// GET /admin/security-logs
router.get('/security-logs', async (req, res) => {
  const { type, limit = 50 } = req.query;
  try {
    let q = db.collection('securityLogs').orderBy('createdAt', 'desc');
    if (type) q = db.collection('securityLogs').where('type', '==', type).orderBy('createdAt', 'desc');
    const snap = await q.limit(parseInt(limit)).get();
    const list = snap.docs.map(doc => ({
      id: doc.id, ...doc.data(),
      createdAt: doc.data().createdAt?.toDate?.()?.toISOString() || null,
    }));
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

async function logAdmin(adminUid, action, extra = {}) {
  try {
    await db.collection('adminLogs').add({
      adminUid, action, ...extra,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) { console.error('Admin log error:', e); }
}

module.exports = router;
