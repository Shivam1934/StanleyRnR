const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { prisma } = require('../config/db');
const { requireAuthApi, requireRoleApi } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { AppError } = require('../utils/errors');
const { getIstDateString, getFiscalYearCode } = require('../utils/dates');
const { saveBase64Image } = require('../utils/uploads');
const { getPolicies } = require('../services/policyService');
const { SUPPORTED_LANGUAGES, normalizeLang } = require('../utils/i18n');

const router = express.Router();

// ================= LANGUAGE SWITCHER (Point #13) =================
router.post(
  '/preferences/language',
  asyncHandler(async (req, res) => {
    const schema = z.object({ lang: z.string() });
    const { lang } = schema.parse(req.body);
    const valid = normalizeLang(lang);
    res.cookie('stanley_lang', valid, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
    res.cookie('lang', valid, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
    res.json({ ok: true, lang: valid });
  })
);

// ================= HR ADMIN VIEW SWITCHER (Point #27) =================
router.post(
  '/preferences/view-mode',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({ mode: z.enum(['ADMIN', 'EMPLOYEE']) });
    const { mode } = schema.parse(req.body);
    res.cookie('stanley_view_mode', mode, { maxAge: 30 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
    res.json({
      ok: true,
      mode,
      redirect: mode === 'EMPLOYEE' ? '/feed' : '/admin/dashboard',
    });
  })
);

// ================= CREATE FEED POST (Points #10, #11) =================
router.post(
  '/feed/posts',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      body: z.string().max(2000).optional().default(''),
      title: z.string().max(160).optional().default(''),
      imageDataUrl: z.string().optional().nullable(),
      valueTag: z.string().max(60).optional().nullable(),
    });
    const parsed = schema.parse(req.body);
    const text = (parsed.body || '').trim();
    let imageUrl = null;
    if (parsed.imageDataUrl) {
      try {
        imageUrl = saveBase64Image(parsed.imageDataUrl, 'post');
      } catch (err) {
        throw new AppError(err.message, 400, 'INVALID_IMAGE');
      }
    }
    if (!text && !imageUrl) {
      throw new AppError('Please write a message or attach an image to post.', 400, 'EMPTY_POST');
    }
    const post = await prisma.feedPost.create({
      data: {
        postType: 'POST',
        actorId: req.user.id,
        title: parsed.title.trim() || `${req.user.fullName} shared a moment`,
        body: text || 'Shared a photo with the team.',
        imageUrl,
        valueTag: parsed.valueTag ? parsed.valueTag.trim().replace(/^#/, '') : null,
        pointsShown: 0,
      },
      include: {
        actor: { select: { fullName: true, designation: true, department: { select: { name: true } } } },
        reactions: true,
        comments: true,
      },
    });
    res.status(201).json({ ok: true, post });
  })
);

// ================= REWARDS CART (Points #20, #21, #22) =================
async function getCartSummary(employeeId) {
  const [items, policies, emp] = await Promise.all([
    prisma.cartItem.findMany({
      where: { employeeId },
      include: { catalogueItem: true },
      orderBy: { createdAt: 'asc' },
    }),
    getPolicies(),
    prisma.employee.findUnique({ where: { id: employeeId }, select: { walletBalancePts: true } }),
  ]);
  const ptValueInr = Number(policies.point_value_inr || policies.inrPerPoint || 1);
  const totalPts = items.reduce((s, it) => s + it.catalogueItem.pointsRequired * it.quantity, 0);
  const totalInr = items.reduce((s, it) => s + it.catalogueItem.denominationInr * it.quantity, 0);
  const walletPts = emp ? emp.walletBalancePts : 0;
  const maxUsablePts = Math.min(walletPts, totalPts);
  const shortfallPts = Math.max(0, totalPts - maxUsablePts);
  const shortfallInr = Math.round(shortfallPts * ptValueInr);
  return {
    items,
    totalCount: items.reduce((s, it) => s + it.quantity, 0),
    totalPts,
    totalInr,
    walletPts,
    ptValueInr,
    maxUsablePts,
    shortfallPts,
    shortfallInr,
  };
}

router.get(
  '/cart',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const summary = await getCartSummary(req.user.id);
    res.json(summary);
  })
);

router.post(
  '/cart/items',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      catalogueItemId: z.string().min(1),
      quantity: z.number().int().min(1).max(20).optional().default(1),
    });
    const { catalogueItemId, quantity } = schema.parse(req.body);
    const catItem = await prisma.catalogueItem.findUnique({ where: { id: catalogueItemId } });
    if (!catItem || !catItem.isActive) {
      throw new AppError('Reward item not found or unavailable.', 404, 'NOT_FOUND');
    }
    await prisma.cartItem.upsert({
      where: { employeeId_catalogueItemId: { employeeId: req.user.id, catalogueItemId } },
      update: { quantity: { increment: quantity } },
      create: { employeeId: req.user.id, catalogueItemId, quantity },
    });
    const summary = await getCartSummary(req.user.id);
    res.status(201).json({ ok: true, ...summary });
  })
);

router.patch(
  '/cart/items/:id',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({ quantity: z.number().int().min(0).max(50) });
    const { quantity } = schema.parse(req.body);
    const existing = await prisma.cartItem.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.employeeId !== req.user.id) {
      throw new AppError('Cart item not found.', 404, 'NOT_FOUND');
    }
    if (quantity <= 0) {
      await prisma.cartItem.delete({ where: { id: existing.id } });
    } else {
      await prisma.cartItem.update({ where: { id: existing.id }, data: { quantity } });
    }
    const summary = await getCartSummary(req.user.id);
    res.json({ ok: true, ...summary });
  })
);

router.delete(
  '/cart/items/:id',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const existing = await prisma.cartItem.findUnique({ where: { id: req.params.id } });
    if (existing && existing.employeeId === req.user.id) {
      await prisma.cartItem.delete({ where: { id: existing.id } });
    }
    const summary = await getCartSummary(req.user.id);
    res.json({ ok: true, ...summary });
  })
);

router.delete(
  '/cart',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    await prisma.cartItem.deleteMany({ where: { employeeId: req.user.id } });
    const summary = await getCartSummary(req.user.id);
    res.json({ ok: true, ...summary });
  })
);

router.post(
  '/cart/checkout',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      pointsToUse: z.number().int().min(0),
      paymentMethod: z.enum(['POINTS_ONLY', 'CREDIT_CARD', 'DEBIT_CARD', 'NET_BANKING', 'UPI']).default('POINTS_ONLY'),
    });
    const { pointsToUse, paymentMethod } = schema.parse(req.body);

    const summary = await getCartSummary(req.user.id);
    if (summary.items.length === 0) {
      throw new AppError('Your cart is empty.', 400, 'EMPTY_CART');
    }

    const usedPts = Math.min(Math.max(0, pointsToUse), summary.walletPts, summary.totalPts);
    const remainingPts = Math.max(0, summary.totalPts - usedPts);
    const cashRequiredInr = Math.round(remainingPts * summary.ptValueInr);

    if (cashRequiredInr > 0 && paymentMethod === 'POINTS_ONLY') {
      throw new AppError('Please choose a dummy payment method (Card, Net Banking, or UPI) for the remaining cash balance.', 400, 'PAYMENT_METHOD_REQUIRED');
    }

    const fy = getFiscalYearCode();
    const defaultVendor = await prisma.vendor.findFirst({ where: { isActive: true }, orderBy: { priority: 'asc' } });
    const paymentRef = cashRequiredInr > 0 ? `DUMMY-${paymentMethod}-${Date.now().toString(36).toUpperCase()}` : null;

    const result = await prisma.$transaction(async (tx) => {
      const emp = await tx.employee.findUnique({ where: { id: req.user.id } });
      if (emp.walletBalancePts < usedPts) {
        throw new AppError('Insufficient points balance.', 400, 'INSUFFICIENT_POINTS');
      }

      let ptsLeftToAllocate = usedPts;
      let cashLeftToAllocate = cashRequiredInr;
      const createdOrders = [];

      for (let i = 0; i < summary.items.length; i++) {
        const it = summary.items[i];
        const linePts = it.catalogueItem.pointsRequired * it.quantity;
        const lineInr = it.catalogueItem.denominationInr * it.quantity;
        const linePtsUsed = i === summary.items.length - 1 ? ptsLeftToAllocate : Math.min(linePts, ptsLeftToAllocate);
        ptsLeftToAllocate -= linePtsUsed;
        const lineCash = i === summary.items.length - 1 ? cashLeftToAllocate : Math.min(lineInr, Math.round((linePts - linePtsUsed) * summary.ptValueInr));
        cashLeftToAllocate = Math.max(0, cashLeftToAllocate - lineCash);

        const order = await tx.redemption.create({
          data: {
            employeeId: req.user.id,
            idempotencyKey: `CART-${req.user.id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${i}`,
            catalogueSku: it.catalogueItem.sku,
            brandName: it.catalogueItem.brandName,
            itemTitle: `${it.catalogueItem.title}${it.quantity > 1 ? ` (×${it.quantity})` : ''}`,
            quantity: it.quantity,
            ptsDebited: linePtsUsed,
            cashPaidInr: lineCash,
            paymentMethod: lineCash > 0 ? paymentMethod : 'POINTS_ONLY',
            paymentRef: lineCash > 0 ? paymentRef : null,
            lockedInrRate: summary.ptValueInr,
            inrValue: lineInr,
            vendorId: defaultVendor ? defaultVendor.id : null,
            status: 'ISSUED',
            vendorRef: `VND-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
            isTaxable: !it.catalogueItem.isTaxExempt,
            fyCode: fy,
          },
        });
        createdOrders.push(order);
      }

      let newBalance = emp.walletBalancePts;
      if (usedPts > 0) {
        const updatedEmp = await tx.employee.update({
          where: { id: req.user.id },
          data: { walletBalancePts: { decrement: usedPts } },
        });
        newBalance = updatedEmp.walletBalancePts;
        await tx.pointLedger.create({
          data: {
            employeeId: req.user.id,
            idempotencyKey: `LEDGER-CART-${createdOrders[0]?.id || Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            txType: 'REDEMPTION_RESERVE',
            ptsDelta: -usedPts,
            balanceAfter: newBalance,
            referenceType: 'CART_CHECKOUT',
            referenceId: createdOrders[0]?.id || paymentRef || String(Date.now()),
            description: `Cart Redemption (${summary.totalCount} item${summary.totalCount > 1 ? 's' : ''})${cashRequiredInr > 0 ? ` + ₹${cashRequiredInr.toLocaleString('en-IN')} dummy ${paymentMethod.replace('_', ' ')}` : ''}`,
            fyCode: fy,
            createdBy: req.user.id,
          },
        });
      }

      await tx.cartItem.deleteMany({ where: { employeeId: req.user.id } });
      return { orders: createdOrders, newBalance, usedPts, cashRequiredInr, paymentRef };
    });

    res.status(201).json({ ok: true, ...result });
  })
);

// ================= CONTESTS (Points #14, #15, #16) =================
router.post(
  '/contests',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(3).max(140),
      description: z.string().min(5).max(1500),
      startDate: z.string().min(8),
      endDate: z.string().min(8),
      bannerImageDataUrl: z.string().optional().nullable(),
    });
    const parsed = schema.parse(req.body);
    let bannerImageUrl = null;
    if (parsed.bannerImageDataUrl) {
      try {
        bannerImageUrl = saveBase64Image(parsed.bannerImageDataUrl, 'contest');
      } catch (err) {
        throw new AppError(err.message, 400, 'INVALID_IMAGE');
      }
    }
    const contest = await prisma.contest.create({
      data: {
        title: parsed.title.trim(),
        description: parsed.description.trim(),
        startDate: parsed.startDate,
        endDate: parsed.endDate,
        bannerImageUrl,
        status: 'ACTIVE',
      },
    });
    res.status(201).json({ ok: true, contest });
  })
);

router.post(
  '/contests/:id/entries',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(2).max(120),
      description: z.string().min(4).max(1200),
      imageDataUrl: z.string().optional().nullable(),
    });
    const parsed = schema.parse(req.body);
    const contest = await prisma.contest.findUnique({ where: { id: req.params.id } });
    if (!contest) throw new AppError('Contest not found.', 404, 'NOT_FOUND');

    let imageUrl = null;
    if (parsed.imageDataUrl) {
      try {
        imageUrl = saveBase64Image(parsed.imageDataUrl, 'entry');
      } catch (err) {
        throw new AppError(err.message, 400, 'INVALID_IMAGE');
      }
    }

    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id,
        employeeId: req.user.id,
        title: parsed.title.trim(),
        description: parsed.description.trim(),
        imageUrl,
      },
      include: { employee: { select: { fullName: true } } },
    });
    res.status(201).json({ ok: true, entry });
  })
);

router.post(
  '/contests/:id/winner',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({ entryId: z.string().min(1) });
    const { entryId } = schema.parse(req.body);
    const entry = await prisma.contestEntry.findUnique({
      where: { id: entryId },
      include: { employee: { select: { fullName: true } } },
    });
    if (!entry || entry.contestId !== req.params.id) {
      throw new AppError('Contest entry not found.', 404, 'NOT_FOUND');
    }
    const contest = await prisma.contest.update({
      where: { id: req.params.id },
      data: {
        winnerEntryId: entry.id,
        winnerBannerText: `Congratulations to ${entry.employee.fullName} for winning with "${entry.title}"!`,
        status: 'CLOSED',
      },
    });
    res.json({ ok: true, contest });
  })
);

// ================= DAILY QUIZ (Point #19) =================
router.get(
  '/quiz/today',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const today = getIstDateString();
    const existing = await prisma.quizAttempt.findUnique({
      where: { employeeId_attemptDate: { employeeId: req.user.id, attemptDate: today } },
    });
    if (existing) {
      return res.json({ alreadyPlayed: true, attempt: existing, questions: [] });
    }
    const allQs = await prisma.quizQuestion.findMany({ where: { isActive: true } });
    // Deterministic daily shuffle by date
    const seed = today.split('-').join('');
    const picked = [...allQs]
      .sort((a, b) => ((a.id + seed).localeCompare(b.id + seed) % 2 === 0 ? 1 : -1))
      .slice(0, 5)
      .map((q) => ({
        id: q.id,
        category: q.category,
        question: q.question,
        options: JSON.parse(q.optionsJson),
      }));
    res.json({ alreadyPlayed: false, attempt: null, questions: picked });
  })
);

router.post(
  '/quiz/submit',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      answers: z.array(z.object({ questionId: z.string(), selectedIndex: z.number().int().min(-1).max(10) })),
    });
    const { answers } = schema.parse(req.body);
    const today = getIstDateString();

    const existing = await prisma.quizAttempt.findUnique({
      where: { employeeId_attemptDate: { employeeId: req.user.id, attemptDate: today } },
    });
    if (existing) {
      throw new AppError('You have already completed today’s quiz. Come back tomorrow!', 409, 'ALREADY_PLAYED');
    }

    const qIds = answers.map((a) => a.questionId);
    const qs = await prisma.quizQuestion.findMany({ where: { id: { in: qIds } } });
    const qMap = new Map(qs.map((q) => [q.id, q]));

    let score = 0;
    for (const ans of answers.slice(0, 5)) {
      const q = qMap.get(ans.questionId);
      if (q && ans.selectedIndex === q.correctIndex) score += 1;
    }
    const pointsAwarded = score * 10;

    const result = await prisma.$transaction(async (tx) => {
      const attempt = await tx.quizAttempt.create({
        data: {
          employeeId: req.user.id,
          attemptDate: today,
          score,
          totalQs: Math.min(5, Math.max(1, answers.length)),
          pointsAwarded,
          answersJson: JSON.stringify(answers),
        },
      });
      let newBalance = req.user.walletBalancePts;
      if (pointsAwarded > 0) {
        const updatedEmp = await tx.employee.update({
          where: { id: req.user.id },
          data: { walletBalancePts: { increment: pointsAwarded } },
        });
        newBalance = updatedEmp.walletBalancePts;
        await tx.pointLedger.create({
          data: {
            employeeId: req.user.id,
            idempotencyKey: `LEDGER-QUIZ-${attempt.id}`,
            txType: 'QUIZ_REWARD',
            ptsDelta: pointsAwarded,
            balanceAfter: newBalance,
            referenceType: 'DAILY_QUIZ',
            referenceId: attempt.id,
            description: `Daily Quiz Reward (${score}/5 correct × 10 pts)`,
            fyCode: getFiscalYearCode(),
            createdBy: req.user.id,
          },
        });
      }
      return { attempt, newBalance, score, pointsAwarded };
    });

    res.status(201).json({ ok: true, ...result });
  })
);

// ================= SPIN THE WHEEL (Point #19) =================
const SPIN_SEGMENTS = [
  { points: 0, weight: 20, label: 'Better Luck Next Time' },
  { points: 10, weight: 35, label: '10 pts' },
  { points: 20, weight: 25, label: '20 pts' },
  { points: 50, weight: 15, label: '50 pts' },
  { points: 100, weight: 5, label: '100 pts' },
];

function pickWeightedPrize() {
  const total = SPIN_SEGMENTS.reduce((s, seg) => s + seg.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < SPIN_SEGMENTS.length; i++) {
    r -= SPIN_SEGMENTS[i].weight;
    if (r <= 0) return { index: i, ...SPIN_SEGMENTS[i] };
  }
  return { index: 1, ...SPIN_SEGMENTS[1] };
}

router.post(
  '/spin',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const today = getIstDateString();
    const existing = await prisma.spinAttempt.findUnique({
      where: { employeeId_attemptDate: { employeeId: req.user.id, attemptDate: today } },
    });
    if (existing) {
      throw new AppError('You have already spun the wheel today. Try again tomorrow!', 409, 'ALREADY_SPUN');
    }
    const prize = pickWeightedPrize();
    const result = await prisma.$transaction(async (tx) => {
      const attempt = await tx.spinAttempt.create({
        data: {
          employeeId: req.user.id,
          attemptDate: today,
          pointsAwarded: prize.points,
        },
      });
      let newBalance = req.user.walletBalancePts;
      if (prize.points > 0) {
        const updatedEmp = await tx.employee.update({
          where: { id: req.user.id },
          data: { walletBalancePts: { increment: prize.points } },
        });
        newBalance = updatedEmp.walletBalancePts;
        await tx.pointLedger.create({
          data: {
            employeeId: req.user.id,
            idempotencyKey: `LEDGER-SPIN-${attempt.id}`,
            txType: 'SPIN_REWARD',
            ptsDelta: prize.points,
            balanceAfter: newBalance,
            referenceType: 'SPIN_WHEEL',
            referenceId: attempt.id,
            description: `Spin the Wheel Prize (+${prize.points} pts)`,
            fyCode: getFiscalYearCode(),
            createdBy: req.user.id,
          },
        });
      }
      return { attempt, prize, newBalance };
    });
    res.status(201).json({ ok: true, ...result });
  })
);

module.exports = router;
