const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prisma } = require('../src/config/db');
const { createApp } = require('../src/server');
const { applySqlCheckConstraints } = require('../src/utils/errors');
const { getFiscalYearCode, getIstDateString } = require('../src/utils/dates');
const { encryptSecret, decryptSecret } = require('../src/utils/crypto');
const { postWalletTransaction } = require('../src/services/ledgerService');
const { createNomination, decideNomination } = require('../src/services/nominationService');
const { redeemItem } = require('../src/services/redemptionService');
const { runDailyMilestoneJob } = require('../src/services/cronService');

let server;
let baseUrl;

async function loginAs(email) {
  const res = await fetch(`${baseUrl}/api/v1/auth/sso/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(data)}`);
  return {
    token: data.accessToken,
    cookie: `access_token=${data.accessToken}`,
    user: data.user,
  };
}

before(async () => {
  await applySqlCheckConstraints();
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await prisma.$disconnect();
});

describe('Stanley RnR Mandatory QA Suite', () => {
  it('0. AES-256-GCM voucher encryption & decryption round-trip', () => {
    const code = 'AMZN-AB12-CD34-EF56';
    const enc = encryptSecret(code);
    assert.notEqual(enc, code);
    assert.equal(enc.split(':').length, 3);
    assert.equal(decryptSecret(enc), code);
  });

  it('1. Concurrent double-click redemption never gives a negative balance', async () => {
    const emp = await prisma.employee.findUnique({ where: { email: 'shreya@stanley.com' }, include: { role: true } });
    const item = await prisma.catalogueItem.findUnique({ where: { sku: 'AMZ-1000' } }); // 1000 pts

    // Reset wallet cleanly to exact 1000 pts via ledger adjustment
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.employee.findUnique({ where: { id: emp.id } });
      if (fresh.walletBalancePts !== 1000) {
        await postWalletTransaction(tx, {
          employeeId: emp.id,
          idempotencyKey: `test-reset-1-${Date.now()}`,
          txType: 'ADMIN_ADJUST',
          ptsDelta: 1000 - fresh.walletBalancePts,
          referenceType: 'TEST',
          referenceId: 'CONCURRENT_RDM',
          createdBy: 'TEST',
        });
      }
    });

    const empFresh = await prisma.employee.findUnique({ where: { id: emp.id }, include: { role: true } });
    const stamp = Date.now();
    const results = await Promise.allSettled([
      redeemItem({ employee: empFresh, catalogueItemId: item.id, idempotencyKey: `test-rdm-a-${stamp}` }),
      redeemItem({ employee: empFresh, catalogueItemId: item.id, idempotencyKey: `test-rdm-b-${stamp}` }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent redemption should succeed');
    assert.equal(rejected.length, 1, 'Second concurrent redemption must fail');

    const afterEmp = await prisma.employee.findUnique({ where: { id: emp.id } });
    assert.ok(afterEmp.walletBalancePts >= 0, 'Wallet balance must never go negative');
    assert.equal(afterEmp.walletBalancePts, 0);
  });

  it('2. Two concurrent nominations against exact remaining budget: only one succeeds', async () => {
    const fy = getFiscalYearCode();
    const mgr = await prisma.employee.findUnique({ where: { email: 'mgr2@stanley.com' }, include: { role: true } });
    const award = await prisma.awardMaster.findUnique({ where: { awardCode: 'AWD-SPOT' } }); // 500 pts auto-approved
    const rec1 = await prisma.employee.findUnique({ where: { email: 'pooja@stanley.com' } });
    const rec2 = await prisma.employee.findUnique({ where: { email: 'aditya@stanley.com' } });

    const originalBudget = await prisma.managerBudget.findFirst({ where: { managerId: mgr.id, fiscalYear: fy } });
    // Temporarily set remaining to exactly 500 pts
    await prisma.managerBudget.update({
      where: { id: originalBudget.id },
      data: { remainingPts: 500 },
    });

    try {
      const results = await Promise.allSettled([
        createNomination({
          nominator: mgr,
          awardId: award.id,
          recipientIds: [rec1.id],
          citationText: 'Outstanding support on the quarterly showroom launch.',
          idempotencyKey: `test-nom-a-${Date.now()}`,
        }),
        createNomination({
          nominator: mgr,
          awardId: award.id,
          recipientIds: [rec2.id],
          citationText: 'Exceptional teamwork resolving critical client delivery.',
          idempotencyKey: `test-nom-b-${Date.now()}`,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1, 'Exactly one nomination should succeed');
      assert.equal(rejected.length, 1, 'Second nomination must fail due to insufficient budget');

      const afterBudget = await prisma.managerBudget.findUnique({ where: { id: originalBudget.id } });
      assert.equal(afterBudget.remainingPts, 0);
    } finally {
      // Restore remaining pts so other tests have budget
      await prisma.managerBudget.update({
        where: { id: originalBudget.id },
        data: { remainingPts: originalBudget.remainingPts },
      });
    }
  });

  it('3. Rejection requires comment and cleanly releases committed points', async () => {
    const fy = getFiscalYearCode();
    const mgr = await prisma.employee.findUnique({ where: { email: 'mgr1@stanley.com' }, include: { role: true } });
    const approver = await prisma.employee.findUnique({ where: { email: 'dir@stanley.com' }, include: { role: true } });
    const rec = await prisma.employee.findUnique({ where: { email: 'rohan@stanley.com' } });
    const award = await prisma.awardMaster.findUnique({ where: { awardCode: 'AWD-STAR' } }); // 2000 pts approval required

    const beforeBudget = await prisma.managerBudget.findFirst({ where: { managerId: mgr.id, fiscalYear: fy } });
    const nom = await createNomination({
      nominator: mgr,
      awardId: award.id,
      recipientIds: [rec.id],
      citationText: 'Pending nomination to be rejected in test',
      idempotencyKey: `test-reject-${Date.now()}`,
    });
    assert.equal(nom.status, 'PENDING_APPROVAL');

    const committedBudget = await prisma.managerBudget.findUnique({ where: { id: beforeBudget.id } });
    assert.equal(committedBudget.committedPts, beforeBudget.committedPts + 2000);
    assert.equal(committedBudget.remainingPts, beforeBudget.remainingPts - 2000);

    // Reject without comment must fail
    await assert.rejects(
      () => decideNomination({ nominationId: nom.id, approver, decision: 'REJECT', comment: '' }),
      /comment is mandatory/i
    );

    // Reject with comment releases committed points
    const rejected = await decideNomination({
      nominationId: nom.id,
      approver,
      decision: 'REJECT',
      comment: 'Duplicate nomination for this month.',
    });
    assert.equal(rejected.status, 'REJECTED');

    const afterBudget = await prisma.managerBudget.findUnique({ where: { id: beforeBudget.id } });
    assert.equal(afterBudget.committedPts, beforeBudget.committedPts);
    assert.equal(afterBudget.remainingPts, beforeBudget.remainingPts);
  });

  it('4. Self-kudos returns HTTP 403', async () => {
    const emp = await loginAs('employee@stanley.com');
    const res = await fetch(`${baseUrl}/api/v1/kudos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emp.token}` },
      body: JSON.stringify({
        receiverId: emp.user.id,
        valueTag: 'Teamwork',
        message: 'Trying to give kudos to myself',
        points: 50,
      }),
    });
    assert.equal(res.status, 403, 'Self-kudos must return 403');
  });

  it('5. Re-running the daily 09:00 IST milestone job creates zero duplicates', async () => {
    const runDate = getIstDateString();
    const first = await runDailyMilestoneJob({ runDate, actorId: 'TEST' });
    const countAfterFirst = await prisma.pointLedger.count({ where: { txType: 'MILESTONE_CREDIT' } });
    assert.ok(first.recordsScanned >= 20);

    const second = await runDailyMilestoneJob({ runDate, actorId: 'TEST' });
    const countAfterSecond = await prisma.pointLedger.count({ where: { txType: 'MILESTONE_CREDIT' } });
    assert.equal(second.recordsSucceeded, 0, 'Re-run must credit zero new milestone records');
    assert.equal(countAfterSecond, countAfterFirst, 'Point ledger must have zero duplicate milestone credits');
  });

  it('6. Vendor HTTP 500 triggers failover, and double outage triggers wallet refund', async () => {
    const emp = await prisma.employee.findUnique({ where: { email: 'employee@stanley.com' }, include: { role: true } });
    const item = await prisma.catalogueItem.findUnique({ where: { sku: 'SWG-300' } }); // 300 pts
    const primary = await prisma.vendor.findUnique({ where: { code: 'VENDOR_PRIMARY' } });
    const secondary = await prisma.vendor.findUnique({ where: { code: 'VENDOR_SECONDARY' } });

    try {
      // 6A: Primary down, secondary healthy -> failover to secondary
      await prisma.vendor.update({ where: { id: primary.id }, data: { simulateFailure: true } });
      await prisma.vendor.update({ where: { id: secondary.id }, data: { simulateFailure: false } });

      const failover = await redeemItem({
        employee: emp,
        catalogueItemId: item.id,
        idempotencyKey: `test-failover-${Date.now()}`,
      });
      assert.equal(failover.redemption.status, 'ISSUED');
      assert.equal(failover.redemption.vendorId, secondary.id, 'Must fail over to secondary vendor');

      // 6B: Both vendors down -> wallet refund
      await prisma.vendor.update({ where: { id: secondary.id }, data: { simulateFailure: true } });
      const balBefore = (await prisma.employee.findUnique({ where: { id: emp.id } })).walletBalancePts;

      const refunded = await redeemItem({
        employee: emp,
        catalogueItemId: item.id,
        idempotencyKey: `test-refund-${Date.now()}`,
      });
      assert.equal(refunded.redemption.status, 'REFUNDED');
      const balAfter = (await prisma.employee.findUnique({ where: { id: emp.id } })).walletBalancePts;
      assert.equal(balAfter, balBefore, 'Wallet must be refunded cleanly when both vendors fail');
    } finally {
      await prisma.vendor.update({ where: { id: primary.id }, data: { simulateFailure: false } });
      await prisma.vendor.update({ where: { id: secondary.id }, data: { simulateFailure: false } });
    }
  });

  it('7. RBAC: each role is refused unauthorized pages and API endpoints', async () => {
    const emp = await loginAs('employee@stanley.com');
    const mgr = await loginAs('mgr1@stanley.com');
    const fin = await loginAs('finance@stanley.com');
    const hr = await loginAs('hr@stanley.com');

    // Employee blocked from HR, Manager, Finance pages & APIs
    assert.equal((await fetch(`${baseUrl}/admin/dashboard`, { headers: { Cookie: emp.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/manager/dashboard`, { headers: { Cookie: emp.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/finance/budgets`, { headers: { Cookie: emp.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/employees`, { headers: { Authorization: `Bearer ${emp.token}` } })).status, 403);

    // Manager blocked from HR admin & Finance pages
    assert.equal((await fetch(`${baseUrl}/admin/policies`, { headers: { Cookie: mgr.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/finance/settlements`, { headers: { Cookie: mgr.cookie } })).status, 403);

    // Finance blocked from mutating endpoints & HR/Manager pages
    assert.equal((await fetch(`${baseUrl}/admin/policies`, { headers: { Cookie: fin.cookie } })).status, 403);
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/admin/policies`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fin.token}` },
        body: JSON.stringify({ peer_monthly_cap_pts: 9999 }),
      })).status,
      403
    );

    // Smoke check: HR Admin, Manager, Employee, Finance can render ALL 28 pages with HTTP 200
    const pageChecks = [
      ['/login', null],
      ['/notifications', emp.cookie],
      ['/profile', emp.cookie],
      ['/admin/dashboard', hr.cookie],
      ['/admin/employees', hr.cookie],
      ['/admin/budgets', hr.cookie],
      ['/admin/awards', hr.cookie],
      ['/admin/gamification', hr.cookie],
      ['/admin/policies', hr.cookie],
      ['/admin/cron', hr.cookie],
      ['/admin/catalogue', hr.cookie],
      ['/admin/security', hr.cookie],
      ['/admin/reports', hr.cookie],
      ['/manager/dashboard', mgr.cookie],
      ['/manager/budget', mgr.cookie],
      ['/manager/nominate', mgr.cookie],
      ['/manager/nominate/bulk', mgr.cookie],
      ['/manager/approvals', mgr.cookie],
      ['/manager/team', mgr.cookie],
      ['/feed', emp.cookie],
      ['/kudos/new', emp.cookie],
      ['/rewards', emp.cookie],
      ['/rewards/orders', emp.cookie],
      ['/gamification', emp.cookie],
      ['/surveys', emp.cookie],
      ['/finance/budgets', fin.cookie],
      ['/finance/settlements', fin.cookie],
      ['/finance/audit-logs', fin.cookie],
    ];

    for (const [route, cookie] of pageChecks) {
      const headers = cookie ? { Cookie: cookie } : {};
      const res = await fetch(`${baseUrl}${route}`, { headers });
      assert.equal(res.status, 200, `Expected 200 OK for ${route}, got ${res.status}`);
    }
  });
});
