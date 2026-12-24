const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');
const { getFiscalYearCode } = require('../utils/dates');
const { encryptSecret, decryptSecret } = require('../utils/crypto');
const { getPolicies } = require('./policyService');
const { postWalletTransaction } = require('./ledgerService');
const { voucherVendorProvider, notifierProvider } = require('./mockIntegrations');
const { logAudit } = require('./auditService');

async function redeemItem({ employee, catalogueItemId, idempotencyKey, ipAddress = null }) {
  if (!idempotencyKey) {
    throw new AppError('Idempotency-Key header or field is required.', 422, 'MISSING_IDEMPOTENCY_KEY');
  }

  // Idempotent return if already processed
  const existing = await prisma.redemption.findUnique({
    where: { idempotencyKey },
    include: { vendor: true },
  });
  if (existing) {
    return { redemption: existing, duplicate: true };
  }

  const item = await prisma.catalogueItem.findUnique({ where: { id: catalogueItemId } });
  if (!item || !item.isActive || !item.inStock) {
    throw new AppError('Reward item is unavailable or out of stock.', 404, 'ITEM_UNAVAILABLE');
  }

  const policies = await getPolicies();
  const lockedInrRate = Number(policies.point_to_inr_ratio || 1);
  const ptsRequired = item.pointsRequired;
  const inrValue = Math.round(ptsRequired * lockedInrRate);
  const fy = getFiscalYearCode();

  // Compute FY cumulative redemptions for taxable perquisite tagging
  const fySum = await prisma.redemption.aggregate({
    where: { employeeId: employee.id, fyCode: fy, status: 'ISSUED' },
    _sum: { inrValue: true },
  });
  const priorInr = fySum._sum.inrValue || 0;
  const exemptLimit = Number(policies.tax_exempt_limit_inr || 5000);
  const isTaxable = item.isTaxExempt ? false : priorInr + inrValue > exemptLimit;

  // Step 1: Atomically reserve points & create redemption record in RESERVED state
  let redemption;
  try {
    redemption = await prisma.$transaction(async (tx) => {
      const created = await tx.redemption.create({
        data: {
          employeeId: employee.id,
          idempotencyKey,
          catalogueSku: item.sku,
          brandName: item.brandName,
          itemTitle: item.title,
          ptsDebited: ptsRequired,
          lockedInrRate,
          inrValue,
          status: 'RESERVED',
          isTaxable,
          fyCode: fy,
        },
      });

      await postWalletTransaction(tx, {
        employeeId: employee.id,
        idempotencyKey: `rdm-reserve-${created.id}`,
        txType: 'REDEMPTION_RESERVE',
        ptsDelta: -ptsRequired,
        referenceType: 'REDEMPTION',
        referenceId: created.id,
        description: `Reserved for ${item.brandName} - ${item.title}`,
        createdBy: employee.id,
        fyCode: fy,
      });

      return created;
    });
  } catch (err) {
    // Handle unique idempotencyKey race
    if (err.code === 'P2002') {
      const dup = await prisma.redemption.findUnique({ where: { idempotencyKey }, include: { vendor: true } });
      if (dup) return { redemption: dup, duplicate: true };
    }
    throw err;
  }

  // Step 2: Call primary vendor -> failover to secondary vendor
  const vendors = await prisma.vendor.findMany({
    where: { isActive: true },
    orderBy: { priority: 'asc' },
  });

  let issued = null;
  let usedVendor = null;
  const errors = [];

  for (const vendor of vendors) {
    try {
      issued = await voucherVendorProvider.issueVoucher(vendor, {
        sku: item.sku,
        brandName: item.brandName,
        inrValue,
      });
      usedVendor = vendor;
      break;
    } catch (err) {
      errors.push(`${vendor.name}: ${err.message}`);
    }
  }

  if (issued && usedVendor) {
    // Step 3A: Encrypt voucher code & PIN with AES-256-GCM and mark ISSUED
    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.redemption.update({
        where: { id: redemption.id },
        data: {
          vendorId: usedVendor.id,
          vendorRef: issued.vendorRef,
          status: 'ISSUED',
          voucherCodeEnc: encryptSecret(issued.voucherCode),
          voucherPinEnc: encryptSecret(issued.voucherPin),
        },
        include: { vendor: true },
      });

      await tx.vendor.update({
        where: { id: usedVendor.id },
        data: { escrowBalanceInr: { decrement: inrValue } },
      });

      await tx.notification.create({
        data: {
          employeeId: employee.id,
          type: 'AWARD',
          title: `Voucher Issued: ${item.brandName}`,
          body: `Your ${item.title} voucher is ready in Order History.`,
          linkUrl: '/rewards/orders',
        },
      });

      await logAudit(
        {
          actorId: employee.id,
          actorRole: employee.role ? employee.role.roleCode : 'EMPLOYEE',
          ipAddress,
          module: 'REDEMPTIONS',
          action: 'ISSUED',
          entityId: r.id,
          newValue: { sku: item.sku, vendor: usedVendor.code, inrValue, isTaxable },
        },
        tx
      );

      return r;
    });

    await notifierProvider.send({
      channel: 'EMAIL',
      to: employee.email,
      subject: `Your ${item.brandName} Voucher`,
      body: `Order ${updated.id} issued via ${usedVendor.name}.`,
    });

    return { redemption: updated, duplicate: false };
  }

  // Step 3B: Both vendors failed -> refund reserved points atomically
  const failedReason = errors.join(' | ') || 'No active vendors available.';
  const refunded = await prisma.$transaction(async (tx) => {
    const r = await tx.redemption.update({
      where: { id: redemption.id },
      data: {
        status: 'REFUNDED',
        failureReason: failedReason,
      },
    });

    await postWalletTransaction(tx, {
      employeeId: employee.id,
      idempotencyKey: `rdm-refund-${redemption.id}`,
      txType: 'REDEMPTION_REFUND',
      ptsDelta: ptsRequired,
      referenceType: 'REDEMPTION',
      referenceId: redemption.id,
      description: `Refund for failed redemption (${item.brandName})`,
      createdBy: 'SYSTEM',
      fyCode: fy,
    });

    await logAudit(
      {
        actorId: employee.id,
        actorRole: employee.role ? employee.role.roleCode : 'EMPLOYEE',
        ipAddress,
        module: 'REDEMPTIONS',
        action: 'FAIL_AND_REFUND',
        entityId: r.id,
        newValue: { reason: failedReason, refundedPts: ptsRequired },
      },
      tx
    );

    return r;
  });

  return { redemption: refunded, duplicate: false, failed: true, reason: failedReason };
}

async function revealVoucherCode(redemptionId, actor, ipAddress = null) {
  const redemption = await prisma.redemption.findUnique({ where: { id: redemptionId } });
  if (!redemption) throw new AppError('Order not found.', 404, 'NOT_FOUND');
  if (redemption.employeeId !== actor.id) {
    throw new AppError('You can only view your own voucher codes.', 403, 'FORBIDDEN');
  }
  if (redemption.status !== 'ISSUED') {
    throw new AppError('Voucher code is not available for this order.', 422, 'NOT_ISSUED');
  }

  await logAudit({
    actorId: actor.id,
    actorRole: actor.role ? actor.role.roleCode : 'EMPLOYEE',
    ipAddress,
    module: 'REDEMPTIONS',
    action: 'REVEAL_VOUCHER',
    entityId: redemption.id,
  });

  return {
    id: redemption.id,
    voucherCode: decryptSecret(redemption.voucherCodeEnc),
    voucherPin: decryptSecret(redemption.voucherPinEnc),
  };
}

module.exports = { redeemItem, revealVoucherCode };
