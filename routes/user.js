// ===================== user.js =====================
const express = require('express');
const router  = express.Router();
const { db, admin, getUser } = require('../utils/firebase');

router.get('/profile', async (req, res) => {
  try {
    const user = await getUser(req.user.uid);
    res.json({
      uid:            user.uid,
      displayName:    user.displayName,
      email:          user.email,
      pubgUID:        user.pubgUID || null,
      coins:          user.coins   || 0,
      diamonds:       user.diamonds || 0,
      totalEarned:    user.totalEarned || 0,
      totalAds:       user.totalAds    || 0,
      totalExchanges: user.totalExchanges || 0,
      joinedAt:       user.joinedAt?.toDate?.()?.toLocaleDateString('ko-KR') || '-',
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

router.post('/uid', async (req, res) => {
  const { pubgUID } = req.body;
  const uid = req.user.uid;

  if (!pubgUID || pubgUID.trim().length < 4) {
    return res.status(400).json({ code: 'INVALID_UID' });
  }

  try {
    await db.collection('users').doc(uid).update({
      pubgUID:   pubgUID.trim(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

router.get('/coin-history', async (req, res) => {
  const uid = req.user.uid;
  try {
    const snap = await db.collection('coinHistory')
      .where('uid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(30)
      .get();

    const list = snap.docs.map(doc => {
      const d = doc.data();
      return {
        amount:      d.amount,
        description: d.description,
        type:        d.type,
        createdAt:   d.createdAt?.toDate?.()?.toLocaleDateString('ko-KR') || '-',
      };
    });
    res.json({ list });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

module.exports = router;
