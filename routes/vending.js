const express = require('express');
const router  = express.Router();
const { db, admin } = require('../utils/firebase');

const ITEMS = {
  booster_24h:    { cost: 300,  chance: 50, type: 'booster' },
  mining_upgrade: { cost: 400,  chance: 50, type: 'upgrade' },
  diamond_10:     { cost: 600,  chance: 50, type: 'diamonds', amount: 10 },
  bonus_coins:    { cost: 800,  chance: 50, type: 'coins',    amount: 300 },
};

// POST /vending/pull — ✅ res.json() 트랜잭션 밖으로 이동
router.post('/pull', async (req, res) => {
  const { itemId } = req.body;
  const uid  = req.user.uid;
  const item = ITEMS[itemId];
  if (!item) return res.status(400).json({ code: 'INVALID_ITEM' });

  // ✅ 결과 변수를 트랜잭션 밖에 선언
  let success        = false;
  let reward         = null;
  let coinsRemaining = 0;

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user = userDoc.data();

      if ((user.coins || 0) < item.cost) throw new Error('INSUFFICIENT_COINS');

      // 서버에서 확률 계산 (조작 불가)
      success = Math.random() * 100 < item.chance;

      const updates = {
        coins:    (user.coins || 0) - item.cost,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      if (success) {
        if (item.type === 'booster') {
          const endsAt = new Date(Date.now() + 24 * 3600 * 1000);
          updates.boosterActive = true;
          updates.boosterEndsAt = endsAt;
          reward = { type: 'booster', endsAt: endsAt.toISOString() };

        } else if (item.type === 'upgrade') {
          const lvl = Math.min((user.upgradeSpeed || 0) + 1, 5);
          updates.upgradeSpeed = lvl;
          updates.miningRatePerHour = Math.min(10 + lvl, 15);
          reward = { type: 'upgrade', newLevel: lvl };

        } else if (item.type === 'diamonds') {
          updates.diamonds = (user.diamonds || 0) + item.amount;
          reward = { type: 'diamonds', amount: item.amount };

        } else if (item.type === 'coins') {
          const today   = new Date().toISOString().split('T')[0];
          const dailyCap = user.dailyCoinsEarned?.[today] || 0;
          const bonus   = Math.min(item.amount, 3000 - dailyCap);
          if (bonus > 0) {
            updates.coins       = updates.coins + bonus;
            updates.totalEarned = (user.totalEarned || 0) + bonus;
            updates.dailyCoinsEarned = { ...user.dailyCoinsEarned, [today]: dailyCap + bonus };
          }
          reward = { type: 'coins', amount: bonus };
        }
      }

      coinsRemaining = updates.coins; // ✅ 저장

      tx.update(userRef, updates);

      tx.set(db.collection('vendingHistory').doc(), {
        uid, itemId, cost: item.cost, success, reward,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(db.collection('coinHistory').doc(), {
        uid, amount: -item.cost,
        description: `자판기 뽑기: ${itemId} (${success ? '성공' : '실패'})`,
        type: 'spend', balanceAfter: coinsRemaining,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ success, reward, coinsRemaining }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = ['INSUFFICIENT_COINS', 'USER_NOT_FOUND'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

module.exports = router;
