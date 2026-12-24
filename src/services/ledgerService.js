const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');
const { getFiscalYearCode } = require('../utils/dates');

/**
 * Append-only wallet ledger movement inside a DB transaction.
 * Because SQLite ignores SELECT ... FOR UPDATE, we also enforce
 * atomic conditional UPDATE (wallet_balance_pts + ptsDelta >= 0)
 * plus a SQLite trigger preventing negative balances.
 */
async function postWalletTransaction(
  tx,
  {
    employeeId,
    idempotencyKey,
    txType,
    ptsDelta,
    referenceType,
    referenceId,
    description = null,
    createdBy = 'SYSTEM',
    expiresAt = null,
    fyCode = null,
  }
) {
  if (!Number.isInteger(ptsDelta)) {
    throw new AppError('Points delta must be an integer.', 422, 'INVALID_POINTS');
  }
  if (!idempotencyKey) {
    throw new AppError('idempotencyKey is required for ledger transactions.', 422, 'MISSING_IDEMPOTENCY_KEY');
  }

  // Idempotency check
  const existing = await tx.pointLedger.findUnique({ where: { idempotencyKey } });
  if (existing) {
    return { entry: existing, duplicate: true };
  }

  if (ptsDelta < 0) {
    const absDelta = Math.abs(ptsDelta);
    // Conditional atomic update: only succeeds if balance >= absDelta
    const updated = await tx.employee.updateMany({
      where: { id: employeeId, walletBalancePts: { gte: absDelta } },
      data: { walletBalancePts: { decrement: absDelta } },
    });
    if (updated.count === 0) {
      throw new AppError('Insufficient wallet points balance.', 422, 'INSUFFICIENT_BALANCE');
    }
  } else if (ptsDelta > 0) {
    const updated = await tx.employee.updateMany({
      where: { id: employeeId },
      data: { walletBalancePts: { increment: ptsDelta } },
    });
    if (updated.count === 0) {
      throw new AppError('Employee not found for wallet credit.', 404, 'EMPLOYEE_NOT_FOUND');
    }
  }

  const emp = await tx.employee.findUnique({
    where: { id: employeeId },
    select: { walletBalancePts: true },
  });

  if (!emp || emp.walletBalancePts < 0) {
    throw new AppError('Wallet balance invariant violation.', 422, 'NEGATIVE_BALANCE');
  }

  const entry = await tx.pointLedger.create({
    data: {
      employeeId,
      idempotencyKey,
      txType,
      ptsDelta,
      balanceAfter: emp.walletBalancePts,
      referenceType,
      referenceId: String(referenceId),
      description,
      fyCode: fyCode || getFiscalYearCode(),
      expiresAt,
      createdBy: String(createdBy),
    },
  });

  return { entry, duplicate: false };
}

async function getWalletBalance(employeeId) {
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { walletBalancePts: true },
  });
  return emp ? emp.walletBalancePts : 0;
}

module.exports = { postWalletTransaction, getWalletBalance };
