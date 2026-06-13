const express = require('express');
const router  = express.Router();
const { db, admin } = require('../utils/firebase');

router.get('/list', async (req, res) => {
  try {
    const snap = await db.collection('users')
      .where('invitedBy', '==', req.user.uid)
      .orderBy('joinedAt', 'desc').limit(50).get();
    const list = snap.docs.map(doc => {
      const d = doc.data();
      return {
        name:     d.displayName,
        joinedAt: d.joinedAt?.toDate?.()?.toLocaleDateString('ko-KR') || '-',
        adWatched: (d.totalAds || 0) > 0,
      };
    });
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

router.get('/invite-code', async (req, res) => {
  try {
    const doc = await db.collection('users').doc(req.user.uid).get();
    res.json({ code: doc.data()?.inviteCode || '' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /friends/apply — ✅ res.json() 트랜잭션 밖으로 이동
router.post('/apply', async (req, res) => {
  const uid      = req.user.uid;
  const { code } = req.body;
  const deviceId = req.deviceId;
  if (!code) return res.status(400).json({ code: 'MISSING_CODE' });

  let bonus = 0; // ✅ 트랜잭션 밖에 선언

  try {
    await db.runTransaction(async (tx) => {
      const meRef = db.collection('users').doc(uid);
      const meDoc = await tx.get(meRef);
      const me    = meDoc.data();

      if (me.invitedBy) throw new Error('ALREADY_USED');

      const inviterSnap = await db.collection('users')
        .where('inviteCode', '==', code.toUpperCase()).get();
      if (inviterSnap.empty) throw new Error('INVALID_CODE');

      const inviterDoc  = inviterSnap.docs[0];
      const inviterUid  = inviterDoc.id;
      const inviterData = inviterDoc.data();

      if (inviterUid === uid) throw new Error('SELF_INVITE');
      if ((inviterData.deviceIds || []).includes(deviceId)) throw new Error('SAME_DEVICE');

      bonus = 200; // ✅ 저장

      const inviterRef = db.collection('users').doc(inviterUid);
      tx.update(meRef, {
        invitedBy: inviterUid,
        coins: (me.coins || 0) + bonus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.update(inviterRef, {
        coins: (inviterData.coins || 0) + bonus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('coinHistory').doc(), {
        uid, amount: bonus, description: '친구 초대 코드 사용',
        type: 'earn', balanceAfter: (me.coins || 0) + bonus,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('coinHistory').doc(), {
        uid: inviterUid, amount: bonus,
        description: `친구 초대 보상 (${me.displayName})`,
        type: 'earn', balanceAfter: (inviterData.coins || 0) + bonus,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ bonus }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = ['ALREADY_USED', 'INVALID_CODE', 'SELF_INVITE', 'SAME_DEVICE'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

module.exports = router;
