const express = require('express');
const router  = require('express').Router();
const crypto  = require('crypto');
const { db, admin } = require('../utils/firebase');

// =========================================================
// GET /ads/admob-callback — AdMob SSV (Server-Side Verification)
//
// AdMob이 광고 완료 시 이 URL로 GET 요청을 보냄
// https://your-server.com/ads/admob-callback?...params...&signature=xxx
// =========================================================
router.get('/admob-callback', async (req, res) => {
  try {
    const { ad_network, ad_unit, custom_data, reward_amount, reward_item, timestamp, transaction_id, user_id, signature, key_id } = req.query;

    // ─── 1. 필수 파라미터 확인 ───
    if (!signature || !transaction_id || !user_id) {
      return res.status(400).send('BAD_REQUEST');
    }

    // ─── 2. AdMob 서명 검증 (ECDSA) ───
    // 실제 구현은 Google의 AdMob SSV 문서 참고
    // https://developers.google.com/admob/android/ssv
    const queryString = Object.entries(req.query)
      .filter(([k]) => k !== 'signature' && k !== 'key_id')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');

    // TODO: 실제 AdMob 공개키로 서명 검증
    // const isValid = verifyAdMobSignature(queryString, signature, key_id);
    // if (!isValid) return res.status(400).send('INVALID_SIGNATURE');

    // ─── 3. 중복 처리 방지 (트랜잭션 ID 체크) ───
    const txDoc = await db.collection('pendingAdRewards').doc(transaction_id).get();
    if (txDoc.exists) {
      return res.status(200).send('OK'); // 이미 처리됨
    }

    // ─── 4. 유저 존재 확인 ───
    const userDoc = await db.collection('users').doc(user_id).get();
    if (!userDoc.exists) {
      return res.status(400).send('USER_NOT_FOUND');
    }

    // ─── 5. 펜딩 리워드 저장 (앱에서 클레임하면 지급) ───
    await db.collection('pendingAdRewards').doc(transaction_id).set({
      uid:           user_id,
      transactionId: transaction_id,
      adUnit:        ad_unit || '',
      rewardAmount:  parseInt(reward_amount || '1'),
      rewardItem:    reward_item || '',
      claimed:       false,
      createdAt:     admin.firestore.FieldValue.serverTimestamp(),
      expiresAt:     new Date(Date.now() + 10 * 60 * 1000), // 10분 내 클레임
    });

    // AdMob은 200 OK를 받아야 함
    return res.status(200).send('OK');

  } catch (err) {
    console.error('AdMob callback error:', err);
    return res.status(500).send('SERVER_ERROR');
  }
});

// =========================================================
// GET /ads/status/:transactionId — 광고 토큰 유효 여부 확인
// =========================================================
router.get('/status/:transactionId', async (req, res) => {
  const { transactionId } = req.params;
  try {
    const doc = await db.collection('pendingAdRewards').doc(transactionId).get();
    if (!doc.exists) return res.json({ valid: false });

    const data = doc.data();
    const expired = new Date() > new Date(data.expiresAt.toDate ? data.expiresAt.toDate() : data.expiresAt);

    res.json({ valid: !data.claimed && !expired });
  } catch (err) {
    res.status(500).json({ code: 'SERVER_ERROR' });
  }
});

module.exports = router;
