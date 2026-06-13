const express = require('express');
const router  = express.Router();
const { db, admin } = require('../utils/firebase');

const REWARDS = {
  attendance: 50,
  ad_reward:  50,
  ox_quiz:    50,
  roulette:   { min: 10, max: 200 },
  youtube:    50,
};
const LIMITS = { ad_reward: 20, ox_quiz: 3, roulette: 3, youtube: 2 };

// GET /missions/list
router.get('/list', async (req, res) => {
  try {
    const snap = await db.collection('users').doc(req.user.uid).get();
    if (!snap.exists) return res.status(404).json({ code: 'USER_NOT_FOUND' });
    const user  = snap.data();
    const today = todayKey();
    const daily = user.missionDaily?.[today] || {};

    res.json({
      coins:    user.coins    || 0,
      diamonds: user.diamonds || 0,
      missions: {
        attendance: { dailyCount: daily.attendance ? 1 : 0, claimed: !!daily.attendance },
        ad_reward:  { dailyCount: daily.ad_reward  || 0 },
        ox_quiz:    { dailyCount: daily.ox_quiz    || 0 },
        roulette:   { dailyCount: daily.roulette   || 0 },
        youtube:    { dailyCount: daily.youtube    || 0 },
        // ✅ seven_day는 missionDaily에 실제 저장된 값 사용
        seven_day:  { streak: user.attendanceStreak || 0, claimed: !!daily.seven_day },
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

// POST /missions/attendance
router.post('/attendance', async (req, res) => {
  const uid = req.user.uid;
  let coinsEarned = 0;

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user  = userDoc.data();
      const today = todayKey();
      const daily = user.missionDaily?.[today] || {};

      if (daily.attendance) throw new Error('ALREADY_CLAIMED');

      const yesterday = yesterdayKey();
      const streak    = user.missionDaily?.[yesterday]?.attendance
        ? (user.attendanceStreak || 0) + 1
        : 1;

      const sevenDayBonus = (streak === 7) ? 500 : 0;
      const reward        = REWARDS.attendance + sevenDayBonus;
      checkDailyCap(user, today, reward);

      coinsEarned = reward;

      // ✅ seven_day 플래그도 missionDaily에 저장
      const newDaily = {
        ...daily,
        attendance: true,
        ...(streak === 7 ? { seven_day: true } : {}),
      };

      tx.update(userRef, {
        coins:           (user.coins || 0) + reward,
        totalEarned:     (user.totalEarned || 0) + reward,
        attendanceStreak: streak,
        missionDaily:    { ...user.missionDaily, [today]: newDaily },
        dailyCoinsEarned: updateDailyCap(user.dailyCoinsEarned, today, reward),
        updatedAt:       admin.firestore.FieldValue.serverTimestamp(),
      });

      logCoin(tx, uid, reward,
        `출석 체크${sevenDayBonus ? ' + 7일 카니발' : ''}`,
        (user.coins || 0) + reward
      );
    });

    res.json({ coinsEarned });
  } catch (err) { handleMissionError(res, err); }
});

// POST /missions/ad-reward
router.post('/ad-reward', async (req, res) => {
  const uid = req.user.uid;
  const { adToken } = req.body;
  if (!adToken) return res.status(400).json({ code: 'MISSING_AD_TOKEN' });

  try {
    const adDoc = await db.collection('pendingAdRewards').doc(adToken).get();
    if (!adDoc.exists)         return res.status(400).json({ code: 'INVALID_AD_TOKEN' });
    const adData = adDoc.data();
    if (adData.uid !== uid)    return res.status(400).json({ code: 'AD_TOKEN_MISMATCH' });
    if (adData.claimed)        return res.status(400).json({ code: 'AD_ALREADY_CLAIMED' });

    // 만료 체크
    const expiresAt = adData.expiresAt?.toDate ? adData.expiresAt.toDate() : new Date(adData.expiresAt);
    if (new Date() > expiresAt) return res.status(400).json({ code: 'AD_TOKEN_EXPIRED' });

    let coinsEarned = 0;
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user  = userDoc.data();
      const today = todayKey();
      const daily = user.missionDaily?.[today] || {};
      const count = daily.ad_reward || 0;

      if (count >= LIMITS.ad_reward) throw new Error('DAILY_LIMIT_REACHED');

      const reward = REWARDS.ad_reward;
      checkDailyCap(user, today, reward);
      coinsEarned = reward;

      tx.update(db.collection('pendingAdRewards').doc(adToken), { claimed: true });
      tx.update(userRef, {
        coins:       (user.coins || 0) + reward,
        totalEarned: (user.totalEarned || 0) + reward,
        totalAds:    (user.totalAds   || 0) + 1,
        missionDaily: { ...user.missionDaily, [today]: { ...daily, ad_reward: count + 1 } },
        dailyCoinsEarned: updateDailyCap(user.dailyCoinsEarned, today, reward),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logCoin(tx, uid, reward, '리워드 광고 시청', (user.coins || 0) + reward);
    });

    res.json({ coinsEarned });
  } catch (err) { handleMissionError(res, err); }
});

// POST /missions/roulette
router.post('/roulette', async (req, res) => {
  const uid = req.user.uid;
  let coinsEarned = 0;

  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user  = userDoc.data();
      const today = todayKey();
      const daily = user.missionDaily?.[today] || {};
      const count = daily.roulette || 0;

      if (count >= LIMITS.roulette) throw new Error('DAILY_LIMIT_REACHED');

      const r = REWARDS.roulette;
      const reward = Math.floor(Math.random() * (r.max - r.min + 1)) + r.min;
      checkDailyCap(user, today, reward);
      coinsEarned = reward;

      tx.update(userRef, {
        coins:       (user.coins || 0) + reward,
        totalEarned: (user.totalEarned || 0) + reward,
        missionDaily: { ...user.missionDaily, [today]: { ...daily, roulette: count + 1 } },
        dailyCoinsEarned: updateDailyCap(user.dailyCoinsEarned, today, reward),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logCoin(tx, uid, reward, '룰렛 스핀', (user.coins || 0) + reward);
    });

    res.json({ coinsEarned });
  } catch (err) { handleMissionError(res, err); }
});

// POST /missions/quiz
router.post('/quiz', async (req, res) => {
  const uid = req.user.uid;
  const { questionId, answer } = req.body;
  if (!questionId || answer === undefined) return res.status(400).json({ code: 'MISSING_PARAMS' });

  try {
    const qDoc = await db.collection('quizQuestions').doc(questionId).get();
    if (!qDoc.exists) return res.status(400).json({ code: 'INVALID_QUESTION' });

    if (qDoc.data().answer !== answer) return res.json({ coinsEarned: 0, correct: false });

    let coinsEarned = 0;
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user  = userDoc.data();
      const today = todayKey();
      const daily = user.missionDaily?.[today] || {};
      const count = daily.ox_quiz || 0;

      if (count >= LIMITS.ox_quiz) throw new Error('DAILY_LIMIT_REACHED');

      const reward = REWARDS.ox_quiz;
      checkDailyCap(user, today, reward);
      coinsEarned = reward;

      tx.update(userRef, {
        coins:       (user.coins || 0) + reward,
        totalEarned: (user.totalEarned || 0) + reward,
        missionDaily: { ...user.missionDaily, [today]: { ...daily, ox_quiz: count + 1 } },
        dailyCoinsEarned: updateDailyCap(user.dailyCoinsEarned, today, reward),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logCoin(tx, uid, reward, 'OX 퀴즈 정답', (user.coins || 0) + reward);
    });

    res.json({ coinsEarned, correct: true });
  } catch (err) { handleMissionError(res, err); }
});

// ── 유틸 함수 ──────────────────────────────────────────
function todayKey()     { return new Date().toISOString().split('T')[0]; }
function yesterdayKey() {
  const d = new Date(); d.setDate(d.getDate() - 1);
  return d.toISOString().split('T')[0];
}
function checkDailyCap(user, today, amount) {
  const earned = user.dailyCoinsEarned?.[today] || 0;
  if (earned + amount > 3000) throw new Error('DAILY_CAP_EXCEEDED');
}
function updateDailyCap(current = {}, today, amount) {
  return { ...current, [today]: (current[today] || 0) + amount };
}
function logCoin(tx, uid, amount, description, balanceAfter) {
  tx.set(db.collection('coinHistory').doc(), {
    uid, amount, description, type: 'earn', balanceAfter,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}
function handleMissionError(res, err) {
  const safe = [
    'ALREADY_CLAIMED', 'DAILY_LIMIT_REACHED', 'DAILY_CAP_EXCEEDED',
    'INVALID_QUESTION', 'AD_ALREADY_CLAIMED', 'INVALID_AD_TOKEN',
    'AD_TOKEN_MISMATCH', 'MISSING_AD_TOKEN', 'AD_TOKEN_EXPIRED', 'USER_NOT_FOUND',
  ];
  if (safe.includes(err.message)) return res.status(400).json({ code: err.message });
  console.error(err);
  return res.status(500).json({ code: 'SERVER_ERROR' });
}

module.exports = router;

// POST /missions/youtube — ✅ 추가
router.post('/youtube', async (req, res) => {
  const uid = req.user.uid;
  // TODO: 유튜브 영상 시청 완료 검증 로직 추가
  // 현재는 구조만 준비, 실제 서비스 시 verificationToken 검증 필요
  const { verificationToken } = req.body;
  if (!verificationToken) return res.status(400).json({ code: 'MISSING_TOKEN' });

  let coinsEarned = 0;
  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(uid);
      const userDoc = await tx.get(userRef);
      if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
      const user  = userDoc.data();
      const today = todayKey();
      const daily = user.missionDaily?.[today] || {};
      const count = daily.youtube || 0;

      if (count >= LIMITS.youtube) throw new Error('DAILY_LIMIT_REACHED');

      const reward = REWARDS.youtube;
      checkDailyCap(user, today, reward);
      coinsEarned = reward;

      tx.update(userRef, {
        coins:       (user.coins || 0) + reward,
        totalEarned: (user.totalEarned || 0) + reward,
        missionDaily: { ...user.missionDaily, [today]: { ...daily, youtube: count + 1 } },
        dailyCoinsEarned: updateDailyCap(user.dailyCoinsEarned, today, reward),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logCoin(tx, uid, reward, '유튜브 이벤트 시청', (user.coins || 0) + reward);
    });

    res.json({ coinsEarned });
  } catch (err) { handleMissionError(res, err); }
});
