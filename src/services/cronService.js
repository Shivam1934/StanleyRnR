const { prisma } = require('../config/db');
const { getIstDateString, getIstMonthDay, getFiscalYearCode } = require('../utils/dates');
const { getPolicies } = require('./policyService');
const { postWalletTransaction } = require('./ledgerService');
const { notifierProvider } = require('./mockIntegrations');

async function runDailyMilestoneJob({ runDate = getIstDateString(), actorId = 'CRON_0900_IST' } = {}) {
  const mmdd = runDate.slice(5); // MM-DD
  const year = parseInt(runDate.slice(0, 4), 10);
  const fy = getFiscalYearCode(new Date(`${runDate}T09:00:00+05:30`));
  const policies = await getPolicies();

  const bdayPts = parseInt(policies.milestone_birthday_pts || 500, 10);
  const annivPtsPerYear = parseInt(policies.milestone_anniversary_pts_per_year || 500, 10);

  const activeStaff = await prisma.employee.findMany({
    where: { status: 'ACTIVE' },
  });

  let scanned = 0;
  let succeeded = 0;
  let failed = 0;
  const errors = [];

  for (const emp of activeStaff) {
    scanned += 1;
    try {
      // Birthday check
      if (emp.dob && emp.dob.slice(5) === mmdd) {
        const idemKey = `milestone-dob-${emp.id}-${runDate}`;
        const created = await prisma.$transaction(async (tx) => {
          const { duplicate } = await postWalletTransaction(tx, {
            employeeId: emp.id,
            idempotencyKey: idemKey,
            txType: 'MILESTONE_CREDIT',
            ptsDelta: bdayPts,
            referenceType: 'MILESTONE_DOB',
            referenceId: `${emp.id}-${runDate}`,
            description: `Happy Birthday! Milestone reward (${runDate})`,
            createdBy: actorId,
            fyCode: fy,
          });
          if (duplicate) return false;

          await tx.feedPost.create({
            data: {
              postType: 'BIRTHDAY',
              actorId: emp.id,
              title: `Happy Birthday, ${emp.fullName}! 🎂`,
              body: `Wishing ${emp.fullName} a wonderful birthday filled with joy and success! (+${bdayPts} pts)`,
              valueTag: 'Celebration',
              pointsShown: bdayPts,
              refId: idemKey,
            },
          });

          await tx.notification.create({
            data: {
              employeeId: emp.id,
              type: 'MILESTONE',
              title: 'Happy Birthday from Stanley! 🎂',
              body: `We credited ${bdayPts} milestone points to your wallet.`,
              linkUrl: '/profile',
            },
          });
          return true;
        });

        if (created) {
          succeeded += 1;
          await notifierProvider.send({
            channel: 'WHATSAPP',
            to: emp.mobile || emp.email,
            subject: 'Happy Birthday!',
            body: `Happy Birthday ${emp.fullName}! ${bdayPts} pts credited.`,
          });
        }
      }

      // Work Anniversary check
      if (emp.doj && emp.doj.slice(5) === mmdd) {
        const joinYear = parseInt(emp.doj.slice(0, 4), 10);
        const yearsCompleted = year - joinYear;
        if (yearsCompleted >= 1) {
          const pts = yearsCompleted * annivPtsPerYear;
          const idemKey = `milestone-doj-${emp.id}-${runDate}`;
          const created = await prisma.$transaction(async (tx) => {
            const { duplicate } = await postWalletTransaction(tx, {
              employeeId: emp.id,
              idempotencyKey: idemKey,
              txType: 'MILESTONE_CREDIT',
              ptsDelta: pts,
              referenceType: 'MILESTONE_DOJ',
              referenceId: `${emp.id}-${runDate}`,
              description: `${yearsCompleted}-Year Work Anniversary reward (${runDate})`,
              createdBy: actorId,
              fyCode: fy,
            });
            if (duplicate) return false;

            await tx.feedPost.create({
              data: {
                postType: 'ANNIVERSARY',
                actorId: emp.id,
                title: `Happy ${yearsCompleted}-Year Work Anniversary, ${emp.fullName}! 🎉`,
                body: `Congratulations on completing ${yearsCompleted} remarkable year(s) with Stanley! (+${pts} pts)`,
                valueTag: 'Loyalty',
                pointsShown: pts,
                refId: idemKey,
              },
            });

            await tx.notification.create({
              data: {
                employeeId: emp.id,
                type: 'MILESTONE',
                title: `Happy ${yearsCompleted}-Year Anniversary! 🎉`,
                body: `We credited ${pts} milestone points to your wallet.`,
                linkUrl: '/profile',
              },
            });
            return true;
          });

          if (created) {
            succeeded += 1;
            await notifierProvider.send({
              channel: 'EMAIL',
              to: emp.email,
              subject: `Happy ${yearsCompleted}-Year Work Anniversary`,
              body: `Congrats ${emp.fullName}! ${pts} pts credited.`,
            });
          }
        }
      }
    } catch (err) {
      failed += 1;
      errors.push({ empCode: emp.empCode, error: err.message });
    }
  }

  const log = await prisma.cronJobLog.create({
    data: {
      jobName: 'DAILY_MILESTONE_RECOGNITION',
      runDate,
      recordsScanned: scanned,
      recordsSucceeded: succeeded,
      recordsFailed: failed,
      errorSummaryJson: errors.length ? JSON.stringify(errors) : null,
      status: failed > 0 ? 'PARTIAL' : 'SUCCESS',
    },
  });

  return log;
}

async function applyLeaverPolicy(employeeId, actorId = 'SYSTEM') {
  const policies = await getPolicies();
  const policy = policies.leaver_policy || 'FORFEIT';
  const fy = getFiscalYearCode();

  return prisma.$transaction(async (tx) => {
    const emp = await tx.employee.findUnique({ where: { id: employeeId } });
    if (!emp || emp.walletBalancePts <= 0) return { policy, adjustedPts: 0 };

    const pts = emp.walletBalancePts;
    const txType =
      policy === 'ENCASH' ? 'LEAVER_ENCASH' : policy === 'TRANSFER' ? 'LEAVER_TRANSFER' : 'LEAVER_FORFEIT';

    await postWalletTransaction(tx, {
      employeeId: emp.id,
      idempotencyKey: `leaver-${policy}-${emp.id}`,
      txType,
      ptsDelta: -pts,
      referenceType: 'LEAVER_POLICY',
      referenceId: emp.id,
      description: `Leaver policy applied: ${policy} (${pts} pts)`,
      createdBy: actorId,
      fyCode: fy,
    });

    if (policy === 'TRANSFER' && emp.managerId) {
      await postWalletTransaction(tx, {
        employeeId: emp.managerId,
        idempotencyKey: `leaver-transfer-in-${emp.id}`,
        txType: 'LEAVER_TRANSFER',
        ptsDelta: pts,
        referenceType: 'LEAVER_POLICY',
        referenceId: emp.id,
        description: `Transferred balance from exited employee ${emp.empCode}`,
        createdBy: actorId,
        fyCode: fy,
      });
    }

    return { policy, adjustedPts: pts };
  });
}

module.exports = { runDailyMilestoneJob, applyLeaverPolicy };
