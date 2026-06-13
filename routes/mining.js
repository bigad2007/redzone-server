const express = require('express');
const router  = express.Router();
const { db, admin, getUser } = require('../utils/firebase');

const MINING_BASE   = 10;
const MINING_MAX    = 15;
const VAULT_DEFAULT = 100;
const OFFLINE_MAXES = [10, 12, 16, 24];
const BOOST_MULT    = 3;
const BOOST_MIN     = 30;

// GET /mining/status
router.get('/status', async (req, res) => {
  try {
    const user      = await getUser(req.user.uid);
    const vaultData = calcVault(user);
    res.json({
      coins:             user.coins       || 0,
      diamonds:          user.diamonds    || 0,
      miningRatePerHour: vaultData.ratePerHour,
      vaultCurrent:      vaultData.current,
      vaultMax:          vaultData.max,
      boosterActive:     vaultData.boosterActive,
      boosterEndsAt:     user.boosterEndsAt || null,
      upgradeSpeed:      user.upgradeSpeed  || 0,
      upgradeVault:      user.upgradeVault  || 0,
      upgradeOffline:    user.upgradeOffline || 0,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /mining/collect — ✅ res.json()을 트랜잭션 밖으로 이동
router.post('/collect', async (req, res) => {
  const uid = req.user.uid;
  let earned = 0; // ✅ 트랜잭션 밖에 선언

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user = userDoc.data();

      const vaultData = calcVault(user);
      if (vaultData.current < 1) throw new Error('VAULT_EMPTY');

      const today      = new Date().toISOString().split('T')[0];
      const dailyCap   = user.dailyCoinsEarned?.[today] || 0;
      const actualEarn = Math.min(vaultData.current, 3000 - dailyCap);
      if (actualEarn <= 0) throw new Error('DAILY_CAP_EXCEEDED');

      earned = actualEarn; // ✅ 외부 변수에 저장

      tx.update(userRef, {
        coins:        (user.coins || 0) + actualEarn,
        totalEarned:  (user.totalEarned || 0) + actualEarn,
        dailyCoinsEarned: { ...user.dailyCoinsEarned, [today]: dailyCap + actualEarn },
        lastMiningCollect: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt:    admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(db.collection('coinHistory').doc(), {
        uid, amount: actualEarn, description: '채굴 금고 수집',
        type: 'earn', balanceAfter: (user.coins || 0) + actualEarn,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ earned }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = ['VAULT_EMPTY', 'DAILY_CAP_EXCEEDED', 'USER_NOT_FOUND'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /mining/booster
router.post('/booster', async (req, res) => {
  const uid = req.user.uid;
  try {
    const user = await getUser(uid);
    if (user.boosterActive && user.boosterEndsAt) {
      const endsAt = user.boosterEndsAt.toDate ? user.boosterEndsAt.toDate() : new Date(user.boosterEndsAt);
      if (new Date() < endsAt) return res.status(400).json({ code: 'BOOSTER_ALREADY_ACTIVE' });
    }
    const endsAt = new Date(Date.now() + BOOST_MIN * 60 * 1000);
    await db.collection('users').doc(uid).update({
      boosterActive: true, boosterEndsAt: endsAt,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    res.json({ endsAt: endsAt.toISOString() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /mining/upgrade
router.post('/upgrade', async (req, res) => {
  const { type } = req.body;
  const uid = req.user.uid;
  const UPGRADES = {
    speed:   { maxLevel: 5, getCost: (l) => ({ coins: (l + 1) * 500, diamonds: 0 }) },
    vault:   { maxLevel: 5, getCost: (l) => ({ coins: 0, diamonds: (l + 1) * 3 }) },
    offline: { maxLevel: 3, getCost: (l) => ({ coins: 0, diamonds: (l + 1) * 5 }) },
  };
  if (!UPGRADES[type]) return res.status(400).json({ code: 'INVALID_UPGRADE_TYPE' });

  let newLevel = 0; // ✅ 트랜잭션 밖에 선언
  try {
    await db.runTransaction(async (tx) => {
      const userRef  = db.collection('users').doc(uid);
      const userDoc  = await tx.get(userRef);
      const user     = userDoc.data();
      const key      = `upgrade${type.charAt(0).toUpperCase() + type.slice(1)}`;
      const current  = user[key] || 0;
      const config   = UPGRADES[type];
      if (current >= config.maxLevel) throw new Error('ALREADY_MAX_LEVEL');

      const cost = config.getCost(current);
      if (cost.coins > 0 && (user.coins || 0) < cost.coins) throw new Error('INSUFFICIENT_COINS');
      if (cost.diamonds > 0 && (user.diamonds || 0) < cost.diamonds) throw new Error('INSUFFICIENT_DIAMONDS');

      newLevel = current + 1; // ✅ 저장
      const updates = {
        [key]: newLevel,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (cost.coins    > 0) updates.coins    = (user.coins    || 0) - cost.coins;
      if (cost.diamonds > 0) updates.diamonds = (user.diamonds || 0) - cost.diamonds;
      if (type === 'speed') updates.miningRatePerHour = Math.min(MINING_BASE + newLevel, MINING_MAX);
      if (type === 'vault') updates.vaultMax = VAULT_DEFAULT + newLevel * 20;

      tx.update(userRef, updates);
    });

    res.json({ success: true, newLevel }); // ✅ 트랜잭션 완료 후 응답

  } catch (err) {
    const safe = ['ALREADY_MAX_LEVEL', 'INSUFFICIENT_COINS', 'INSUFFICIENT_DIAMONDS'];
    if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

function calcVault(user) {
  const now  = new Date();
  const last = user.lastMiningCollect?.toDate
    ? user.lastMiningCollect.toDate()
    : new Date(user.lastMiningCollect || now);
  const idx          = Math.min(user.upgradeOffline || 0, OFFLINE_MAXES.length - 1);
  const maxH         = OFFLINE_MAXES[idx];
  const hoursElapsed = Math.min((now - last) / 3600000, maxH);
  const boosterActive = user.boosterActive && user.boosterEndsAt
    ? new Date() < (user.boosterEndsAt?.toDate ? user.boosterEndsAt.toDate() : new Date(user.boosterEndsAt))
    : false;
  const ratePerHour  = (user.miningRatePerHour || MINING_BASE) * (boosterActive ? BOOST_MULT : 1);
  const vaultMax     = user.vaultMax || VAULT_DEFAULT;
  const current      = Math.min(Math.floor(hoursElapsed * ratePerHour), vaultMax);
  return { current, max: vaultMax, ratePerHour, boosterActive };
}

module.exports = router;
