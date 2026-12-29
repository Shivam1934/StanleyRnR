const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');
const { getFiscalYearCode } = require('../utils/dates');
const {
  commitManagerBudget,
  debitManagerBudgetDirect,
  convertCommittedToDebited,
  releaseCommittedBudget,
} = require('./budgetService');
const { postWalletTransaction } = require('./ledgerService');
const { logAudit } = require('./auditService');
const { getPolicy } = require('./policyService');

async function resolveApprover(tx, award, nominator) {
  if (!award.approvalRequired) return null;

  if (award.approverType === 'L2_MANAGER' && nominator.managerId) {
    const l2 = await tx.employee.findUnique({ where: { id: nominator.managerId } });
    if (l2 && l2.status === 'ACTIVE') return l2.id;
  }

  if (award.approverType === 'DESIGNATION' && award.approverRef) {
    const byDesig = await tx.employee.findFirst({
      where: { designation: award.approverRef, status: 'ACTIVE' },
    });
    if (byDesig) return byDesig.id;
  }

  // Fallback to HR Admin
  const hr = await tx.employee.findFirst({
    where: { status: 'ACTIVE', role: { roleCode: 'HR_ADMIN' } },
  });
  return hr ? hr.id : null;
}

async function createNomination({
  nominator,
  awardId,
  recipientIds,
  citationText,
  aiAssisted = false,
  idempotencyKey = null,
  batchId = null,
  ipAddress = null,
}) {
  const uniqueIds = [...new Set((recipientIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new AppError('At least one recipient is required.', 422, 'NO_RECIPIENTS');
  }
  if (!citationText || String(citationText).trim().length < 5) {
    throw new AppError('Citation text must be at least 5 characters.', 422, 'INVALID_CITATION');
  }

  const selfBlocked = await getPolicy('self_kudos_blocked');
  if (selfBlocked && uniqueIds.includes(nominator.id)) {
    throw new AppError('Self-nomination is blocked by policy.', 403, 'SELF_NOMINATION_BLOCKED');
  }

  const fy = getFiscalYearCode();
  const idemKey = idempotencyKey || `nom-${nominator.id}-${awardId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return prisma.$transaction(async (tx) => {
    const existingNom = await tx.nomination.findUnique({
      where: { idempotencyKey: idemKey },
      include: { award: true, recipients: { include: { employee: true } } },
    });
    if (existingNom) return existingNom;

    const award = await tx.awardMaster.findUnique({ where: { id: awardId } });
    if (!award || !award.isActive) {
      throw new AppError('Selected award is not active.', 404, 'AWARD_NOT_FOUND');
    }

    const recipients = await tx.employee.findMany({
      where: { id: { in: uniqueIds }, status: 'ACTIVE' },
    });
    if (recipients.length !== uniqueIds.length) {
      throw new AppError('One or more recipients are invalid or inactive.', 422, 'INVALID_RECIPIENT');
    }

    const requiredPts = award.pointsValue * recipients.length;

    const managerBudget = await tx.managerBudget.findFirst({
      where: { managerId: nominator.id, fiscalYear: fy },
    });
    if (!managerBudget) {
      throw new AppError(`No manager budget found for ${fy}.`, 422, 'NO_MANAGER_BUDGET');
    }

    const status = award.approvalRequired ? 'PENDING_APPROVAL' : 'AUTO_APPROVED';
    const approverId = await resolveApprover(tx, award, nominator);

    const nomination = await tx.nomination.create({
      data: {
        awardId: award.id,
        nominatorId: nominator.id,
        batchId,
        idempotencyKey: idemKey,
        citationText: String(citationText).trim(),
        aiAssisted: Boolean(aiAssisted),
        status,
        currentApproverId: approverId,
        totalPts: requiredPts,
        fiscalYear: fy,
      },
    });

    if (award.approvalRequired) {
      await commitManagerBudget(tx, {
        managerBudgetId: managerBudget.id,
        requiredPts,
        idempotencyKey: `bgt-commit-${nomination.id}`,
        referenceId: nomination.id,
        createdBy: nominator.id,
      });

      for (const r of recipients) {
        await tx.nominationRecipient.create({
          data: {
            nominationId: nomination.id,
            employeeId: r.id,
            ptsAwarded: award.pointsValue,
          },
        });
      }

      if (approverId) {
        await tx.notification.create({
          data: {
            employeeId: approverId,
            type: 'APPROVAL',
            title: `Approval Required: ${award.title}`,
            body: `${nominator.fullName} nominated ${recipients.map((r) => r.fullName).join(', ')} (${requiredPts} pts).`,
            linkUrl: '/manager/approvals',
          },
        });
      }
    } else {
      await debitManagerBudgetDirect(tx, {
        managerBudgetId: managerBudget.id,
        requiredPts,
        idempotencyKey: `bgt-debit-${nomination.id}`,
        referenceId: nomination.id,
        createdBy: nominator.id,
      });

      for (const r of recipients) {
        const { entry } = await postWalletTransaction(tx, {
          employeeId: r.id,
          idempotencyKey: `nom-credit-${nomination.id}-${r.id}`,
          txType: 'AWARD_CREDIT',
          ptsDelta: award.pointsValue,
          referenceType: 'NOMINATION',
          referenceId: nomination.id,
          description: `${award.title} from ${nominator.fullName}`,
          createdBy: nominator.id,
          fyCode: fy,
        });

        await tx.nominationRecipient.create({
          data: {
            nominationId: nomination.id,
            employeeId: r.id,
            ptsAwarded: award.pointsValue,
            walletTxId: entry.id,
          },
        });

        await tx.employee.update({
          where: { id: r.id },
          data: { lastRecognizedAt: new Date(), streakCount: { increment: 1 } },
        });

        await tx.notification.create({
          data: {
            employeeId: r.id,
            type: 'AWARD',
            title: `You received ${award.title}!`,
            body: `${nominator.fullName} awarded you ${award.pointsValue} pts.`,
            linkUrl: '/profile',
          },
        });
      }

      await tx.feedPost.create({
        data: {
          postType: 'AWARD',
          actorId: recipients[0] ? recipients[0].id : nominator.id,
          awardId: award.id,
          nominatorId: nominator.id,
          title: `${award.title} awarded to ${recipients.map((r) => r.fullName).join(', ')}`,
          body: String(citationText).trim(),
          valueTag: award.valueTag || 'Excellence',
          pointsShown: award.pointsValue,
          refId: `nom-${nomination.id}`,
        },
      });
    }

    await tx.employee.update({
      where: { id: nominator.id },
      data: { lastNominatedAt: new Date() },
    });

    await logAudit(
      {
        actorId: nominator.id,
        actorRole: nominator.role ? nominator.role.roleCode : 'MANAGER',
        ipAddress,
        module: 'NOMINATIONS',
        action: status === 'AUTO_APPROVED' ? 'CREATE_AUTO_APPROVED' : 'CREATE_PENDING',
        entityId: nomination.id,
        newValue: { awardId, recipients: uniqueIds, totalPts: requiredPts, status },
      },
      tx
    );

    return tx.nomination.findUnique({
      where: { id: nomination.id },
      include: { award: true, recipients: { include: { employee: true } } },
    });
  });
}

async function decideNomination({ nominationId, approver, decision, comment = '', ipAddress = null }) {
  const act = String(decision || '').toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(act)) {
    throw new AppError('Decision must be APPROVE or REJECT.', 422, 'INVALID_DECISION');
  }
  if (act === 'REJECT' && (!comment || String(comment).trim().length < 3)) {
    throw new AppError('A comment is mandatory when rejecting a nomination.', 422, 'COMMENT_REQUIRED');
  }

  return prisma.$transaction(async (tx) => {
    const nomination = await tx.nomination.findUnique({
      where: { id: nominationId },
      include: {
        award: true,
        nominator: true,
        recipients: { include: { employee: true } },
      },
    });

    if (!nomination) {
      throw new AppError('Nomination not found.', 404, 'NOT_FOUND');
    }
    if (nomination.status !== 'PENDING_APPROVAL') {
      throw new AppError(`Nomination is already ${nomination.status}.`, 422, 'ALREADY_DECIDED');
    }

    const isHr = approver.role && approver.role.roleCode === 'HR_ADMIN';
    if (!isHr && nomination.currentApproverId && nomination.currentApproverId !== approver.id) {
      throw new AppError('You are not the assigned approver for this nomination.', 403, 'FORBIDDEN_APPROVER');
    }

    // Atomic guard so concurrent approve/reject cannot double-process
    const guard = await tx.nomination.updateMany({
      where: { id: nomination.id, status: 'PENDING_APPROVAL' },
      data: {
        status: act === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        decisionComment: String(comment || '').trim() || null,
        decidedAt: new Date(),
      },
    });
    if (guard.count === 0) {
      throw new AppError('Nomination was already processed concurrently.', 409, 'CONCURRENT_DECISION');
    }

    const managerBudget = await tx.managerBudget.findFirst({
      where: { managerId: nomination.nominatorId, fiscalYear: nomination.fiscalYear },
    });
    if (!managerBudget) {
      throw new AppError('Associated manager budget not found.', 500, 'BUDGET_MISSING');
    }

    if (act === 'APPROVE') {
      await convertCommittedToDebited(tx, {
        managerBudgetId: managerBudget.id,
        requiredPts: nomination.totalPts,
        idempotencyKey: `bgt-approve-${nomination.id}`,
        referenceId: nomination.id,
        createdBy: approver.id,
      });

      for (const nr of nomination.recipients) {
        const { entry } = await postWalletTransaction(tx, {
          employeeId: nr.employeeId,
          idempotencyKey: `nom-credit-${nomination.id}-${nr.employeeId}`,
          txType: 'AWARD_CREDIT',
          ptsDelta: nr.ptsAwarded,
          referenceType: 'NOMINATION',
          referenceId: nomination.id,
          description: `${nomination.award.title} (Approved by ${approver.fullName})`,
          createdBy: approver.id,
          fyCode: nomination.fiscalYear,
        });
        await tx.nominationRecipient.update({
          where: { id: nr.id },
          data: { walletTxId: entry.id },
        });
        await tx.employee.update({
          where: { id: nr.employeeId },
          data: { lastRecognizedAt: new Date(), streakCount: { increment: 1 } },
        });
        await tx.notification.create({
          data: {
            employeeId: nr.employeeId,
            type: 'AWARD',
            title: `Award Approved: ${nomination.award.title}`,
            body: `You received ${nr.ptsAwarded} pts.`,
            linkUrl: '/profile',
          },
        });
      }

      await tx.feedPost.create({
        data: {
          postType: 'AWARD',
          actorId: nomination.recipients[0] ? nomination.recipients[0].employeeId : nomination.nominatorId,
          awardId: nomination.awardId,
          nominatorId: nomination.nominatorId,
          title: `${nomination.award.title} awarded to ${nomination.recipients.map((r) => r.employee.fullName).join(', ')}`,
          body: nomination.citationText,
          valueTag: nomination.award.valueTag || 'Excellence',
          pointsShown: nomination.award.pointsValue,
          refId: `nom-${nomination.id}`,
        },
      });
    } else {
      await releaseCommittedBudget(tx, {
        managerBudgetId: managerBudget.id,
        requiredPts: nomination.totalPts,
        idempotencyKey: `bgt-reject-${nomination.id}`,
        referenceId: nomination.id,
        createdBy: approver.id,
      });

      await tx.notification.create({
        data: {
          employeeId: nomination.nominatorId,
          type: 'APPROVAL',
          title: `Nomination Rejected: ${nomination.award.title}`,
          body: `Reason: ${String(comment).trim()}. ${nomination.totalPts} pts released back to your budget.`,
          linkUrl: '/manager/team',
        },
      });
    }

    await logAudit(
      {
        actorId: approver.id,
        actorRole: approver.role ? approver.role.roleCode : 'MANAGER',
        ipAddress,
        module: 'NOMINATIONS',
        action: act === 'APPROVE' ? 'APPROVE' : 'REJECT',
        entityId: nomination.id,
        oldValue: { status: 'PENDING_APPROVAL' },
        newValue: { status: act === 'APPROVE' ? 'APPROVED' : 'REJECTED', comment },
      },
      tx
    );

    return tx.nomination.findUnique({
      where: { id: nomination.id },
      include: { award: true, recipients: { include: { employee: true } } },
    });
  });
}

module.exports = { createNomination, decideNomination };
