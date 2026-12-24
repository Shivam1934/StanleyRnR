const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');
const { getFiscalYearCode, getIstMonthPrefix } = require('../utils/dates');
const { getPolicies } = require('./policyService');
const { postWalletTransaction } = require('./ledgerService');
const { logAudit } = require('./auditService');

async function sendKudos({
  giver,
  receiverId,
  valueTag,
  message,
  points = 0,
  gifTag = null,
  aiAssisted = false,
  idempotencyKey = null,
  ipAddress = null,
}) {
  const pts = parseInt(points || 0, 10);
  if (!Number.isInteger(pts) || pts < 0) {
    throw new AppError('Points must be a non-negative integer.', 422, 'INVALID_POINTS');
  }
  if (!message || String(message).trim().length < 3) {
    throw new AppError('Please enter a short appreciation message.', 422, 'INVALID_MESSAGE');
  }

  const policies = await getPolicies();
  if (policies.self_kudos_blocked && giver.id === receiverId) {
    throw new AppError('Self-kudos is blocked by policy.', 403, 'SELF_KUDOS_BLOCKED');
  }

  const receiver = await prisma.employee.findUnique({ where: { id: receiverId } });
  if (!receiver || receiver.status !== 'ACTIVE') {
    throw new AppError('Recipient employee not found or inactive.', 404, 'RECEIVER_NOT_FOUND');
  }

  const monthPrefix = getIstMonthPrefix();
  const monthStart = new Date(`${monthPrefix}-01T00:00:00+05:30`);
  const monthlyAgg = await prisma.kudos.aggregate({
    where: { giverId: giver.id, createdAt: { gte: monthStart } },
    _sum: { points: true },
  });
  const alreadyGiven = monthlyAgg._sum.points || 0;
  const cap = Number(policies.peer_monthly_cap_pts || 500);

  if (alreadyGiven + pts > cap) {
    throw new AppError(
      `Monthly peer kudos cap exceeded (${alreadyGiven}/${cap} pts used this month).`,
      422,
      'MONTHLY_CAP_EXCEEDED'
    );
  }

  const idemKey = idempotencyKey || `kudos-${giver.id}-${receiverId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const fy = getFiscalYearCode();

  return prisma.$transaction(async (tx) => {
    const existing = await tx.kudos.findUnique({ where: { idempotencyKey: idemKey } });
    if (existing) return existing;

    const kudos = await tx.kudos.create({
      data: {
        giverId: giver.id,
        receiverId,
        valueTag: valueTag || 'Teamwork',
        points: pts,
        message: String(message).trim(),
        gifTag: gifTag || null,
        aiAssisted: Boolean(aiAssisted),
        idempotencyKey: idemKey,
      },
      include: { giver: true, receiver: true },
    });

    if (pts > 0) {
      await postWalletTransaction(tx, {
        employeeId: receiverId,
        idempotencyKey: `kudos-credit-${kudos.id}`,
        txType: 'KUDOS_CREDIT',
        ptsDelta: pts,
        referenceType: 'KUDOS',
        referenceId: kudos.id,
        description: `Peer kudos from ${giver.fullName}`,
        createdBy: giver.id,
        fyCode: fy,
      });
    }

    await tx.feedPost.create({
      data: {
        postType: 'KUDOS',
        actorId: giver.id,
        title: `${giver.fullName} gave Kudos to ${receiver.fullName}`,
        body: String(message).trim(),
        valueTag: valueTag || 'Teamwork',
        pointsShown: pts,
        refId: `kudos-${kudos.id}`,
      },
    });

    await tx.notification.create({
      data: {
        employeeId: receiverId,
        type: 'AWARD',
        title: `New Kudos from ${giver.fullName}!`,
        body: `${String(message).trim()}${pts > 0 ? ` (+${pts} pts)` : ''}`,
        linkUrl: '/feed',
      },
    });

    await logAudit(
      {
        actorId: giver.id,
        actorRole: giver.role ? giver.role.roleCode : 'EMPLOYEE',
        ipAddress,
        module: 'KUDOS',
        action: 'SEND_KUDOS',
        entityId: kudos.id,
        newValue: { receiverId, valueTag, points: pts },
      },
      tx
    );

    return kudos;
  });
}

module.exports = { sendKudos };
