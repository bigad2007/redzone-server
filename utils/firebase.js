const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId:   process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey:  process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    }),
  });
}

const db   = admin.firestore();
const auth = admin.auth();

// =========================================================
// 헬퍼: 유저 문서 가져오기 (없으면 에러)
// =========================================================
const getUser = async (uid) => {
  const doc = await db.collection('users').doc(uid).get();
  if (!doc.exists) throw new Error('USER_NOT_FOUND');
  return { id: doc.id, ...doc.data() };
};

// =========================================================
// 헬퍼: 코인 트랜잭션 (원자성 보장)
// =========================================================
const addCoins = async (uid, amount, description, type = 'earn') => {
  const userRef  = db.collection('users').doc(uid);
  const histRef  = db.collection('coinHistory').doc();

  await db.runTransaction(async (tx) => {
    const userDoc = await tx.get(userRef);
    if (!userDoc.exists) throw new Error('USER_NOT_FOUND');

    const data = userDoc.data();

    // 하루 코인 상한 체크
    const today = new Date().toISOString().split('T')[0];
    const dailyEarned = data.dailyCoinsEarned?.[today] || 0;

    if (type === 'earn' && dailyEarned + amount > 3000) {
      throw new Error('DAILY_CAP_EXCEEDED');
    }

    // 차감 시 잔액 체크
    if (type === 'spend' && data.coins < amount) {
      throw new Error('INSUFFICIENT_COINS');
    }

    const newCoins = type === 'spend'
      ? data.coins - amount
      : data.coins + amount;

    const newTotalEarned = type === 'earn'
      ? (data.totalEarned || 0) + amount
      : data.totalEarned || 0;

    const newDailyEarned = type === 'earn'
      ? { ...data.dailyCoinsEarned, [today]: dailyEarned + amount }
      : data.dailyCoinsEarned;

    // 유저 코인 업데이트
    tx.update(userRef, {
      coins: newCoins,
      totalEarned: newTotalEarned,
      dailyCoinsEarned: newDailyEarned,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // 코인 내역 기록 (불변 로그)
    tx.set(histRef, {
      uid,
      amount: type === 'spend' ? -amount : amount,
      description,
      type,
      balanceAfter: newCoins,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
};

// =========================================================
// 헬퍼: 다이아 트랜잭션
// =========================================================
const addDiamonds = async (uid, amount, description) => {
  const userRef = db.collection('users').doc(uid);
  await db.runTransaction(async (tx) => {
    const userDoc = await tx.get(userRef);
    if (!userDoc.exists) throw new Error('USER_NOT_FOUND');
    const data = userDoc.data();
    if (amount < 0 && data.diamonds < Math.abs(amount)) {
      throw new Error('INSUFFICIENT_DIAMONDS');
    }
    tx.update(userRef, {
      diamonds: (data.diamonds || 0) + amount,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
};

module.exports = { admin, db, auth, getUser, addCoins, addDiamonds };
