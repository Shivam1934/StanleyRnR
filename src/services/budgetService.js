const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');

async function notifyBudgetThresholds(tx, managerBudget) {
  if (managerBudget.allocatedPts <= 0) return;
  const usedPts = managerBudget.committedPts + managerBudget.debitedPts;
  const pct = Math.floor((usedPts / managerBudget.allocatedPts) * 100);
  if (pct < 80) return;

  const threshold = pct >= 95 ? 95 : 80;
  const hrAdmins = await tx.employee.findMany({
    where: { status: 'ACTIVE', role: { roleCode: 'HR_ADMIN' } },
    select: { id: true },
  });

  const title = `Budget Alert (${threshold}% used)`;
  const body = `Manager budget ${managerBudget.id} has reached ${pct}% utilisation (${usedPts}/${managerBudget.allocatedPts} pts).`;

  for (const hr of hrAdmins) {
    const existing = await tx.notification.findFirst({
      where: {
        employeeId: hr.id,
        type: 'BUDGET_ALERT',
        title,
        body: { contains: managerBudget.id },
      },
    });
    if (!existing) {
      await tx.notification.create({
        data: {
          employeeId: hr.id,
          type: 'BUDGET_ALERT',
          title,
          body,
          linkUrl: '/admin/budgets',
        },
      });
    }
  }
}

/**
 * Commit points on manager budget when approval is required.
 * Atomic conditional update ensures remaining_pts >= requiredPts and is_frozen = false.
 */
async function commitManagerBudget(tx, { managerBudgetId, requiredPts, idempotencyKey, referenceId, createdBy }) {
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey } });
  if (existing) return existing;

  const res = await tx.managerBudget.updateMany({
    where: {
      id: managerBudgetId,
      isFrozen: false,
      remainingPts: { gte: requiredPts },
    },
    data: {
      committedPts: { increment: requiredPts },
      remainingPts: { decrement: requiredPts },
    },
  });

  if (res.count === 0) {
    throw new AppError(
      'Budget is frozen or has insufficient remaining points.',
      422,
      'BUDGET_INSUFFICIENT_OR_FROZEN'
    );
  }

  const updated = await tx.managerBudget.findUnique({ where: { id: managerBudgetId } });
  const entry = await tx.budgetLedger.create({
    data: {
      managerBudgetId,
      idempotencyKey,
      txType: 'COMMIT',
      committedDelta: requiredPts,
      remainingDelta: -requiredPts,
      remainingAfter: updated.remainingPts,
      referenceType: 'NOMINATION',
      referenceId: String(referenceId),
      note: `Committed ${requiredPts} pts awaiting approval`,
      createdBy: String(createdBy),
    },
  });

  await notifyBudgetThresholds(tx, updated);
  return entry;
}

/**
 * Direct debit on manager budget when award is auto-approved.
 */
async function debitManagerBudgetDirect(tx, { managerBudgetId, requiredPts, idempotencyKey, referenceId, createdBy }) {
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey } });
  if (existing) return existing;

  const res = await tx.managerBudget.updateMany({
    where: {
      id: managerBudgetId,
      isFrozen: false,
      remainingPts: { gte: requiredPts },
    },
    data: {
      debitedPts: { increment: requiredPts },
      remainingPts: { decrement: requiredPts },
    },
  });

  if (res.count === 0) {
    throw new AppError(
      'Budget is frozen or has insufficient remaining points.',
      422,
      'BUDGET_INSUFFICIENT_OR_FROZEN'
    );
  }

  const updated = await tx.managerBudget.findUnique({ where: { id: managerBudgetId } });
  const entry = await tx.budgetLedger.create({
    data: {
      managerBudgetId,
      idempotencyKey,
      txType: 'DEBIT_DIRECT',
      debitedDelta: requiredPts,
      remainingDelta: -requiredPts,
      remainingAfter: updated.remainingPts,
      referenceType: 'NOMINATION',
      referenceId: String(referenceId),
      note: `Auto-approved debit of ${requiredPts} pts`,
      createdBy: String(createdBy),
    },
  });

  await notifyBudgetThresholds(tx, updated);
  return entry;
}

/**
 * On APPROVE: committed_pts -= requiredPts; debited_pts += requiredPts.
 */
async function convertCommittedToDebited(tx, { managerBudgetId, requiredPts, idempotencyKey, referenceId, createdBy }) {
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey } });
  if (existing) return existing;

  const res = await tx.managerBudget.updateMany({
    where: {
      id: managerBudgetId,
      committedPts: { gte: requiredPts },
    },
    data: {
      committedPts: { decrement: requiredPts },
      debitedPts: { increment: requiredPts },
    },
  });

  if (res.count === 0) {
    throw new AppError('Committed points bucket insufficient to approve.', 422, 'COMMITTED_MISMATCH');
  }

  const updated = await tx.managerBudget.findUnique({ where: { id: managerBudgetId } });
  return tx.budgetLedger.create({
    data: {
      managerBudgetId,
      idempotencyKey,
      txType: 'DEBIT_COMMITTED',
      committedDelta: -requiredPts,
      debitedDelta: requiredPts,
      remainingAfter: updated.remainingPts,
      referenceType: 'NOMINATION',
      referenceId: String(referenceId),
      note: `Approved: converted ${requiredPts} pts from committed to debited`,
      createdBy: String(createdBy),
    },
  });
}

/**
 * On REJECT: committed_pts -= requiredPts; remaining_pts += requiredPts.
 */
async function releaseCommittedBudget(tx, { managerBudgetId, requiredPts, idempotencyKey, referenceId, createdBy }) {
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey } });
  if (existing) return existing;

  const res = await tx.managerBudget.updateMany({
    where: {
      id: managerBudgetId,
      committedPts: { gte: requiredPts },
    },
    data: {
      committedPts: { decrement: requiredPts },
      remainingPts: { increment: requiredPts },
    },
  });

  if (res.count === 0) {
    throw new AppError('Committed points bucket insufficient to release.', 422, 'COMMITTED_MISMATCH');
  }

  const updated = await tx.managerBudget.findUnique({ where: { id: managerBudgetId } });
  return tx.budgetLedger.create({
    data: {
      managerBudgetId,
      idempotencyKey,
      txType: 'RELEASE',
      committedDelta: -requiredPts,
      remainingDelta: requiredPts,
      remainingAfter: updated.remainingPts,
      referenceType: 'NOMINATION',
      referenceId: String(referenceId),
      note: `Rejected: released ${requiredPts} pts back to remaining`,
      createdBy: String(createdBy),
    },
  });
}

async function allocateToManager(tx, { programBudgetId, managerId, amountPts, idempotencyKey, createdBy, txType = 'ALLOCATE', note = null }) {
  if (!Number.isInteger(amountPts) || amountPts <= 0) {
    throw new AppError('Allocation amount must be a positive integer.', 422, 'INVALID_AMOUNT');
  }
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey } });
  if (existing) return existing;

  const pbRes = await tx.programBudget.updateMany({
    where: {
      id: programBudgetId,
      status: 'ACTIVE',
      remainingUnallocatedPts: { gte: amountPts },
    },
    data: {
      allocatedPts: { increment: amountPts },
      remainingUnallocatedPts: { decrement: amountPts },
    },
  });

  if (pbRes.count === 0) {
    throw new AppError('Program budget is not active or has insufficient unallocated points.', 422, 'PROGRAM_BUDGET_INSUFFICIENT');
  }

  const pb = await tx.programBudget.findUnique({ where: { id: programBudgetId } });

  let mb = await tx.managerBudget.findUnique({
    where: { programBudgetId_managerId: { programBudgetId, managerId } },
  });

  if (!mb) {
    mb = await tx.managerBudget.create({
      data: {
        programBudgetId,
        managerId,
        fiscalYear: pb.fiscalYear,
        allocatedPts: amountPts,
        remainingPts: amountPts,
      },
    });
  } else {
    mb = await tx.managerBudget.update({
      where: { id: mb.id },
      data: {
        allocatedPts: { increment: amountPts },
        remainingPts: { increment: amountPts },
      },
    });
  }

  return tx.budgetLedger.create({
    data: {
      managerBudgetId: mb.id,
      idempotencyKey,
      txType,
      allocatedDelta: amountPts,
      remainingDelta: amountPts,
      remainingAfter: mb.remainingPts,
      referenceType: 'PROGRAM_BUDGET',
      referenceId: programBudgetId,
      note: note || `${txType} ${amountPts} pts`,
      createdBy: String(createdBy),
    },
  });
}

async function reallocateBetweenManagers(tx, { fromManagerBudgetId, toManagerId, amountPts, idempotencyKey, createdBy, note = null }) {
  if (!Number.isInteger(amountPts) || amountPts <= 0) {
    throw new AppError('Reallocation amount must be a positive integer.', 422, 'INVALID_AMOUNT');
  }
  const existing = await tx.budgetLedger.findUnique({ where: { idempotencyKey: `${idempotencyKey}-out` } });
  if (existing) return existing;

  const source = await tx.managerBudget.findUnique({ where: { id: fromManagerBudgetId } });
  if (!source) throw new AppError('Source manager budget not found.', 404, 'SOURCE_NOT_FOUND');
  if (source.managerId === toManagerId) {
    throw new AppError('Source and destination managers must be different.', 422, 'SAME_MANAGER');
  }

  const decRes = await tx.managerBudget.updateMany({
    where: { id: source.id, isFrozen: false, remainingPts: { gte: amountPts } },
    data: { allocatedPts: { decrement: amountPts }, remainingPts: { decrement: amountPts } },
  });
  if (decRes.count === 0) {
    throw new AppError('Source budget is frozen or has insufficient remaining points.', 422, 'INSUFFICIENT_OR_FROZEN');
  }

  const updatedSource = await tx.managerBudget.findUnique({ where: { id: source.id } });
  await tx.budgetLedger.create({
    data: {
      managerBudgetId: source.id,
      idempotencyKey: `${idempotencyKey}-out`,
      txType: 'REALLOCATE_OUT',
      allocatedDelta: -amountPts,
      remainingDelta: -amountPts,
      remainingAfter: updatedSource.remainingPts,
      referenceType: 'REALLOCATION',
      referenceId: toManagerId,
      note: note || `Reallocated ${amountPts} pts out`,
      createdBy: String(createdBy),
    },
  });

  let dest = await tx.managerBudget.findUnique({
    where: { programBudgetId_managerId: { programBudgetId: source.programBudgetId, managerId: toManagerId } },
  });
  if (!dest) {
    dest = await tx.managerBudget.create({
      data: {
        programBudgetId: source.programBudgetId,
        managerId: toManagerId,
        fiscalYear: source.fiscalYear,
        allocatedPts: amountPts,
        remainingPts: amountPts,
      },
    });
  } else {
    dest = await tx.managerBudget.update({
      where: { id: dest.id },
      data: { allocatedPts: { increment: amountPts }, remainingPts: { increment: amountPts } },
    });
  }

  return tx.budgetLedger.create({
    data: {
      managerBudgetId: dest.id,
      idempotencyKey: `${idempotencyKey}-in`,
      txType: 'REALLOCATE_IN',
      allocatedDelta: amountPts,
      remainingDelta: amountPts,
      remainingAfter: dest.remainingPts,
      referenceType: 'REALLOCATION',
      referenceId: source.managerId,
      note: note || `Reallocated ${amountPts} pts in`,
      createdBy: String(createdBy),
    },
  });
}

module.exports = {
  commitManagerBudget,
  debitManagerBudgetDirect,
  convertCommittedToDebited,
  releaseCommittedBudget,
  allocateToManager,
  reallocateBetweenManagers,
};
