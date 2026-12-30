const express = require('express');
const { prisma } = require('../config/db');
const { requireAuthWeb } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { getIstDateString, getFiscalYearCode } = require('../utils/dates');
const { getPolicies } = require('../services/policyService');
const { normalizeLang } = require('../utils/i18n');

const router = express.Router();

// Language switcher route (safe fallback, keeps user on current page when possible)
router.get('/language/switch', (req, res) => {
  const lang = req.query.lang;
  if (lang) {
    const valid = normalizeLang(lang);
    res.cookie('stanley_lang', valid, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
    res.cookie('lang', valid, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
  }
  let target = '/';
  const referer = req.get('Referer');
  if (referer) {
    try {
      const u = new URL(referer);
      if (u.pathname && u.pathname !== '/language/switch') target = u.pathname + u.search;
    } catch {}
  }
  res.redirect(target);
});
router.get(
  '/points-statement',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const ledger = await prisma.pointLedger.findMany({
      where: { employeeId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const earned = ledger.filter((l) => l.ptsDelta > 0).reduce((s, l) => s + l.ptsDelta, 0);
    const spent = ledger.filter((l) => l.ptsDelta < 0).reduce((s, l) => s + Math.abs(l.ptsDelta), 0);
    res.render('pages/points_statement', {
      title: res.locals.t('points_statement_title'),
      fy: getFiscalYearCode(),
      ledger,
      earned,
      spent,
    });
  })
);

// ================= REWARDS CART & DUMMY CHECKOUT (Points #20, #21, #22) =================
router.get(
  '/cart',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const [items, policies] = await Promise.all([
      prisma.cartItem.findMany({
        where: { employeeId: req.user.id },
        include: { catalogueItem: true },
        orderBy: { createdAt: 'asc' },
      }),
      getPolicies(),
    ]);
    const ptValueInr = Number(policies.point_value_inr || policies.inrPerPoint || 1);
    const totalPts = items.reduce((s, it) => s + it.catalogueItem.pointsRequired * it.quantity, 0);
    const totalInr = items.reduce((s, it) => s + it.catalogueItem.denominationInr * it.quantity, 0);
    const walletPts = req.user.walletBalancePts || 0;
    const maxUsablePts = Math.min(walletPts, totalPts);
    res.render('pages/cart', {
      title: res.locals.t('cart_title'),
      items,
      totalPts,
      totalInr,
      walletPts,
      ptValueInr,
      maxUsablePts,
    });
  })
);

// ================= CONTESTS (Points #14, #15, #16) =================
router.get(
  '/contests',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const contests = await prisma.contest.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        entries: {
          orderBy: { createdAt: 'desc' },
          include: { employee: { select: { id: true, fullName: true, designation: true, department: { select: { name: true } } } } },
        },
      },
    });
    const isHrAdmin = req.user.role && req.user.role.roleCode === 'HR_ADMIN';
    res.render('pages/contests', {
      title: res.locals.t('contests_title'),
      contests,
      isHrAdmin,
    });
  })
);

// ================= QUIZ & SPIN THE WHEEL (Point #19) =================
router.get(
  '/engagement',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const today = getIstDateString();
    const [quizAttempt, spinAttempt, recentQuiz, recentSpin] = await Promise.all([
      prisma.quizAttempt.findUnique({
        where: { employeeId_attemptDate: { employeeId: req.user.id, attemptDate: today } },
      }),
      prisma.spinAttempt.findUnique({
        where: { employeeId_attemptDate: { employeeId: req.user.id, attemptDate: today } },
      }),
      prisma.quizAttempt.findMany({
        where: { employeeId: req.user.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      prisma.spinAttempt.findMany({
        where: { employeeId: req.user.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
    ]);
    res.render('pages/engagement', {
      title: res.locals.t('engagement_title'),
      today,
      quizAttempt,
      spinAttempt,
      recentQuiz,
      recentSpin,
    });
  })
);

module.exports = router;
