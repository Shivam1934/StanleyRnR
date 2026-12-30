const express = require('express');
const { prisma } = require('../config/db');
const { getFiscalYearCode, getIstDateString } = require('../utils/dates');
const { getPolicies } = require('../services/policyService');
const { requireAuthWeb, requireRoleWeb, homePathForRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

const router = express.Router();

function computeLevel(pts) {
  if (pts >= 10000) return { name: 'Platinum', next: 10000, pct: 100, color: 'text-indigo-600' };
  if (pts >= 5000) return { name: 'Gold', next: 10000, pct: Math.min(100, Math.round((pts / 10000) * 100)), color: 'text-amber-600' };
  if (pts >= 2000) return { name: 'Silver', next: 5000, pct: Math.min(100, Math.round((pts / 5000) * 100)), color: 'text-slate-600' };
  return { name: 'Bronze', next: 2000, pct: Math.min(100, Math.round((pts / 2000) * 100)), color: 'text-orange-700' };
}

router.get('/', (req, res) => {
  if (!req.user) return res.redirect('/login');
  return res.redirect(homePathForRole(req.user.role.roleCode));
});

// ================= PG-COM-01: Login / SSO =================
router.get('/login', (req, res) => {
  if (req.user) return res.redirect(homePathForRole(req.user.role.roleCode));
  res.render('pages/login', { title: res.locals.t('login_title'), reason: req.query.reason || null });
});

// ================= PG-COM-02: Notifications Center =================
router.get(
  '/notifications',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const filter = req.query.filter || 'all';
    const where = { employeeId: req.user.id };
    if (filter === 'unread') where.isRead = false;
    if (filter === 'read') where.isRead = true;
    const notifications = await prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.render('pages/notifications', { title: 'Notifications', notifications, filter });
  })
);

// ================= PG-COM-03: My Profile & Wallet =================
router.get(
  '/profile',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const policies = await getPolicies();
    const ledger = await prisma.pointLedger.findMany({
      where: { employeeId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const earnedBadges = await prisma.employeeBadge.findMany({
      where: { employeeId: req.user.id },
      include: { badge: true },
    });
    const lifetimeAgg = await prisma.pointLedger.aggregate({
      where: { employeeId: req.user.id, ptsDelta: { gt: 0 } },
      _sum: { ptsDelta: true },
    });
    const lifetimePts = lifetimeAgg._sum.ptsDelta || 0;
    const level = computeLevel(lifetimePts);
    res.render('pages/profile', {
      title: 'My Profile & Wallet',
      policies,
      ledger,
      earnedBadges,
      lifetimePts,
      level,
    });
  })
);

// ================= PG-HR-01: Executive HR Dashboard =================
router.get(
  '/admin/dashboard',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const programBudgets = await prisma.programBudget.findMany({ where: { fiscalYear: fy } });
    const managerBudgets = await prisma.managerBudget.findMany({
      include: { manager: { include: { department: true } } },
    });
    const activeAwards = await prisma.awardMaster.count({ where: { isActive: true } });
    const activeEmployees = await prisma.employee.count({ where: { status: 'ACTIVE' } });
    const recognizedDistinct = await prisma.nominationRecipient.groupBy({ by: ['employeeId'] });
    const participationPct = activeEmployees > 0 ? Math.round((recognizedDistinct.length / activeEmployees) * 100) : 0;

    const totalBudget = programBudgets.reduce((s, b) => s + b.totalAmountPts, 0);
    const totalAllocated = managerBudgets.reduce((s, b) => s + b.allocatedPts, 0);
    const totalCommitted = managerBudgets.reduce((s, b) => s + b.committedPts, 0);
    const totalDebited = managerBudgets.reduce((s, b) => s + b.debitedPts, 0);
    const totalRemaining = managerBudgets.reduce((s, b) => s + b.remainingPts, 0);

    const deptSpend = {};
    for (const mb of managerBudgets) {
      const dept = mb.manager.department?.name || 'General';
      deptSpend[dept] = (deptSpend[dept] || 0) + mb.debitedPts + mb.committedPts;
    }

    const alerts = managerBudgets
      .map((mb) => {
        const pct = mb.allocatedPts > 0 ? Math.round(((mb.committedPts + mb.debitedPts) / mb.allocatedPts) * 100) : 0;
        return { manager: mb.manager.fullName, pct, remaining: mb.remainingPts, isFrozen: mb.isFrozen };
      })
      .filter((a) => a.pct >= 80 || a.isFrozen);

    const [pendingApprovals, statusGroups, wallOfFame] = await Promise.all([
      prisma.nomination.count({ where: { status: 'PENDING_APPROVAL' } }),
      prisma.nomination.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.feedPost.findMany({
        where: { postType: { in: ['AWARD', 'KUDOS'] } },
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { 
          actor: { select: { fullName: true, designation: true, department: { select: { name: true } } } },
          award: true 
        },
      }),
    ]);

    const statusCounts = { AUTO_APPROVED: 0, APPROVED: 0, PENDING_APPROVAL: 0, REJECTED: 0 };
    for (const g of statusGroups) {
      statusCounts[g.status] = g._count._all;
    }

    res.render('pages/admin_dashboard', {
      title: res.locals.t('admin_dashboard_title'),
      fy,
      kpis: { totalBudget, totalAllocated, totalCommitted, totalDebited, totalRemaining, participationPct, activeAwards, activeEmployees, pendingApprovals },
      deptSpend,
      alerts,
      statusCounts,
      wallOfFame,
    });
  })
);

// ================= PG-HR-02: Employee & Hierarchy Master =================
router.get(
  '/admin/employees',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const where = q
      ? { OR: [{ fullName: { contains: q } }, { empCode: { contains: q } }, { email: { contains: q } }] }
      : {};
    const [employees, departments, locations, roles] = await Promise.all([
      prisma.employee.findMany({
        where,
        include: { department: true, location: true, role: true, manager: { select: { id: true, fullName: true, empCode: true } } },
        orderBy: { empCode: 'asc' },
      }),
      prisma.department.findMany({ orderBy: { name: 'asc' } }),
      prisma.location.findMany({ orderBy: { name: 'asc' } }),
      prisma.rolePermission.findMany({ orderBy: { roleCode: 'asc' } }),
    ]);
    res.render('pages/admin_employees', { title: res.locals.t('admin_employees_title'), employees, departments, locations, roles, q });
  })
);

// ================= PG-HR-03: Budget Management =================
router.get(
  '/admin/budgets',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [programBudgets, managerBudgets, managers] = await Promise.all([
      prisma.programBudget.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.managerBudget.findMany({
        include: { manager: { include: { department: true } }, programBudget: true },
        orderBy: { fiscalYear: 'desc' },
      }),
      prisma.employee.findMany({
        where: { status: 'ACTIVE', role: { roleCode: { in: ['MANAGER', 'HR_ADMIN'] } } },
        orderBy: { fullName: 'asc' },
      }),
    ]);
    res.render('pages/admin_budgets', { title: res.locals.t('admin_budgets_title'), programBudgets, managerBudgets, managers });
  })
);

// ================= PG-HR-04: Awards Master =================
router.get(
  '/admin/awards',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [awards, values] = await Promise.all([
      prisma.awardMaster.findMany({ orderBy: { pointsValue: 'asc' } }),
      prisma.companyValue.findMany({ where: { isActive: true } }),
    ]);
    res.render('pages/admin_awards', { title: res.locals.t('admin_awards_title'), awards, values });
  })
);

// ================= PG-HR-05: Values, Badges & Gamification =================
router.get(
  '/admin/gamification',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [values, badges, challenges] = await Promise.all([
      prisma.companyValue.findMany({ orderBy: { name: 'asc' } }),
      prisma.badge.findMany({ orderBy: { minPoints: 'asc' } }),
      prisma.challenge.findMany({ orderBy: { createdAt: 'desc' } }),
    ]);
    res.render('pages/admin_gamification', { title: 'Values, Badges & Gamification', values, badges, challenges });
  })
);

// ================= PG-HR-06: Point Conversion & Policy =================
router.get(
  '/admin/policies',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const policies = await getPolicies();
    res.render('pages/admin_policies', { title: res.locals.t('admin_policies_title'), policies });
  })
);

// ================= PG-HR-07: Cron & Templates Console =================
router.get(
  '/admin/cron',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [logs, templates] = await Promise.all([
      prisma.cronJobLog.findMany({ orderBy: { createdAt: 'desc' }, take: 30 }),
      prisma.messageTemplate.findMany({ orderBy: { code: 'asc' } }),
    ]);
    res.render('pages/admin_cron', { title: res.locals.t('admin_cron_title'), logs, templates, todayIst: getIstDateString() });
  })
);

// ================= PG-HR-08: Catalogue & Vendor Control =================
router.get(
  '/admin/catalogue',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [vendors, items] = await Promise.all([
      prisma.vendor.findMany({ orderBy: { priority: 'asc' } }),
      prisma.catalogueItem.findMany({ orderBy: [{ category: 'asc' }, { pointsRequired: 'asc' }] }),
    ]);
    res.render('pages/admin_catalogue', { title: res.locals.t('admin_catalogue_title'), vendors, items });
  })
);

// ================= PG-HR-09: Roles, RBAC & Audit Logs =================
router.get(
  '/admin/security',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const [roles, auditLogs] = await Promise.all([
      prisma.rolePermission.findMany({ orderBy: { roleCode: 'asc' } }),
      prisma.auditLog.findMany({
        where: q ? { OR: [{ module: { contains: q } }, { action: { contains: q } }] } : {},
        include: { actor: { select: { empCode: true, fullName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    res.render('pages/admin_security', { title: res.locals.t('admin_security_title'), roles, auditLogs, q });
  })
);

// ================= PG-HR-10: Reports & Analytics Hub =================
router.get(
  '/admin/reports',
  requireRoleWeb(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [empCount, nomCount, rdmCount, totalPtsIssued] = await Promise.all([
      prisma.employee.count({ where: { status: 'ACTIVE' } }),
      prisma.nomination.count(),
      prisma.redemption.count({ where: { status: 'ISSUED' } }),
      prisma.pointLedger.aggregate({ where: { ptsDelta: { gt: 0 } }, _sum: { ptsDelta: true } }),
    ]);
    res.render('pages/admin_reports', {
      title: res.locals.t('admin_reports_title'),
      stats: { empCount, nomCount, rdmCount, totalPtsIssued: totalPtsIssued._sum.ptsDelta || 0 },
    });
  })
);

// ================= PG-MGR-01: Manager Dashboard =================
router.get(
  '/manager/dashboard',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const budget = await prisma.managerBudget.findFirst({
      where: { managerId: req.user.id, fiscalYear: fy },
    });
    const approverWhere = {
      status: 'PENDING_APPROVAL',
      ...(req.user.role.roleCode === 'HR_ADMIN' ? {} : { currentApproverId: req.user.id }),
    };
    const [pendingApprovals, pendingQueue, recentNominations, wallOfFame] = await Promise.all([
      prisma.nomination.count({ where: approverWhere }),
      prisma.nomination.findMany({
        where: approverWhere,
        include: {
          award: true,
          nominator: { select: { fullName: true, empCode: true } },
          recipients: { include: { employee: { select: { fullName: true, empCode: true } } } },
        },
        orderBy: { createdAt: 'asc' },
        take: 5,
      }),
      prisma.nomination.findMany({
        where: { nominatorId: req.user.id },
        include: { award: true, recipients: { include: { employee: true } } },
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
      prisma.feedPost.findMany({
        where: { postType: { in: ['AWARD', 'KUDOS'] } },
        orderBy: { createdAt: 'desc' },
        take: 4,
        include: { 
          actor: { select: { fullName: true, designation: true, department: { select: { name: true } } } },
          award: true 
        },
      }),
    ]);

    const daysSinceLastNom = req.user.lastNominatedAt
      ? Math.floor((Date.now() - new Date(req.user.lastNominatedAt).getTime()) / (1000 * 60 * 60 * 24))
      : 45; // Demo nudge shown if never nominated
    const showNudge = daysSinceLastNom >= 30;

    res.render('pages/manager_dashboard', {
      title: res.locals.t('manager_dashboard_title'),
      fy,
      budget,
      pendingApprovals,
      pendingQueue,
      recentNominations,
      wallOfFame,
      showNudge,
      daysSinceLastNom,
    });
  })
);

// ================= PG-MGR-02: My Budget Statement =================
router.get(
  '/manager/budget',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const budgets = await prisma.managerBudget.findMany({
      where: req.user.role.roleCode === 'HR_ADMIN' ? { fiscalYear: fy } : { managerId: req.user.id, fiscalYear: fy },
      include: {
        manager: { select: { fullName: true, empCode: true } },
        budgetLedger: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    res.render('pages/manager_budget', { title: res.locals.t('manager_budget_title'), fy, budgets });
  })
);

// ================= PG-MGR-03: Nominate Employee (Single / Team) =================
router.get(
  '/manager/nominate',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const [awards, employees, budget] = await Promise.all([
      prisma.awardMaster.findMany({ where: { isActive: true }, orderBy: { pointsValue: 'asc' } }),
      prisma.employee.findMany({
        where: { status: 'ACTIVE', id: { not: req.user.id } },
        include: { department: true },
        orderBy: { fullName: 'asc' },
      }),
      prisma.managerBudget.findFirst({ where: { managerId: req.user.id, fiscalYear: fy } }),
    ]);
    res.render('pages/manager_nominate', { title: res.locals.t('manager_nominate_title'), awards, employees, budget, fy });
  })
);

// ================= PG-MGR-04: Bulk Excel Nomination =================
router.get(
  '/manager/nominate/bulk',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const batches = await prisma.bulkImportBatch.findMany({
      where: { batchType: 'NOMINATIONS', uploadedBy: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.render('pages/manager_nominate_bulk', { title: res.locals.t('bulk_nom_title'), batches });
  })
);

// ================= PG-MGR-05: Approvals Queue =================
router.get(
  '/manager/approvals',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const where =
      req.user.role.roleCode === 'HR_ADMIN'
        ? { status: 'PENDING_APPROVAL' }
        : { status: 'PENDING_APPROVAL', currentApproverId: req.user.id };
    const queue = await prisma.nomination.findMany({
      where,
      include: {
        award: true,
        nominator: { select: { fullName: true, empCode: true, designation: true } },
        recipients: { include: { employee: { select: { fullName: true, empCode: true, designation: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    });
    res.render('pages/manager_approvals', { title: res.locals.t('manager_approvals_title'), queue });
  })
);

// ================= PG-MGR-06: Team History & Feed =================
router.get(
  '/manager/team',
  requireRoleWeb(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const statusFilter = req.query.status || 'ALL';
    const where = { nominatorId: req.user.id };
    if (statusFilter !== 'ALL') where.status = statusFilter;
    const [nominations, leaderboard] = await Promise.all([
      prisma.nomination.findMany({
        where,
        include: { award: true, recipients: { include: { employee: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.employee.findMany({
        where: { status: 'ACTIVE', managerId: req.user.id },
        orderBy: { walletBalancePts: 'desc' },
        take: 10,
      }),
    ]);
    res.render('pages/manager_team', { title: res.locals.t('manager_team_title'), nominations, leaderboard, statusFilter });
  })
);

// ================= PG-EMP-01: Home / Social Feed =================
router.get(
  '/feed',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const isManager = req.user.role && req.user.role.roleCode === 'MANAGER';
    const [posts, values, myAwardsCount, lifetimeAgg, allEmployees, awards, winnerContest, managerBudget, policies, fyRecipients] = await Promise.all([
      prisma.feedPost.findMany({
        take: 40,
        orderBy: { createdAt: 'desc' },
        include: {
          actor: { select: { id: true, fullName: true, designation: true, department: { select: { name: true } } } },
          award: true,
          nominator: { select: { fullName: true, empCode: true } },
          reactions: true,
          comments: {
            include: { employee: { select: { fullName: true } } },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      prisma.companyValue.findMany({ where: { isActive: true } }),
      prisma.nominationRecipient.count({ where: { employeeId: req.user.id } }),
      prisma.pointLedger.aggregate({
        where: { employeeId: req.user.id, ptsDelta: { gt: 0 } },
        _sum: { ptsDelta: true },
      }),
      prisma.employee.findMany({
        where: { status: 'ACTIVE' },
        include: { department: { select: { name: true } } },
        orderBy: { walletBalancePts: 'desc' },
      }),
      prisma.awardMaster.findMany({ where: { isActive: true }, orderBy: { pointsValue: 'asc' } }),
      prisma.contest.findFirst({ where: { winnerEntryId: { not: null } }, orderBy: { createdAt: 'desc' } }),
      isManager ? prisma.managerBudget.findFirst({ where: { managerId: req.user.id, fiscalYear: fy } }) : Promise.resolve(null),
      getPolicies(),
      prisma.nominationRecipient.findMany({
        include: {
          employee: { select: { id: true, fullName: true, designation: true, department: { select: { name: true } } } },
          nomination: { select: { createdAt: true, award: { select: { pointsValue: true } } } },
        },
      }),
    ]);

    // Current FY (April - March) Top Award Winners Leaderboard (Point #5)
    const fyStartYear = new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1;
    const fyStartDate = new Date(fyStartYear, 3, 1);
    const fyEndDate = new Date(fyStartYear + 1, 2, 31, 23, 59, 59);
    const winnerMap = new Map();
    for (const r of fyRecipients) {
      const dt = r.nomination ? new Date(r.nomination.createdAt) : null;
      if (dt && dt >= fyStartDate && dt <= fyEndDate && r.employee) {
        const cur = winnerMap.get(r.employee.id) || {
          id: r.employee.id,
          fullName: r.employee.fullName,
          department: r.employee.department ? r.employee.department.name : 'Stanley',
          awardsCount: 0,
          pointsPts: 0,
        };
        cur.awardsCount += 1;
        cur.pointsPts += r.pointsAwarded || (r.nomination.award ? r.nomination.award.pointsValue : 0);
        winnerMap.set(r.employee.id, cur);
      }
    }
    let fyLeaderboard = Array.from(winnerMap.values())
      .sort((a, b) => b.awardsCount - a.awardsCount || b.pointsPts - a.pointsPts)
      .slice(0, 6);
    if (fyLeaderboard.length === 0) {
      fyLeaderboard = allEmployees.slice(0, 6).map((e) => ({
        id: e.id,
        fullName: e.fullName,
        department: e.department ? e.department.name : 'Stanley',
        awardsCount: 0,
        pointsPts: e.walletBalancePts || 0,
      }));
    }

    // Recent & Upcoming Birthdays (Points #17, #18)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const recentBirthdays = [];
    const upcomingBirthdays = [];
    for (const e of allEmployees) {
      if (!e.dob) continue;
      const parts = String(e.dob).split('-');
      if (parts.length !== 3) continue;
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      if (Number.isNaN(m) || Number.isNaN(d)) continue;
      let target = new Date(today.getFullYear(), m, d);
      let diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
      if (diffDays < -180) {
        target = new Date(today.getFullYear() + 1, m, d);
        diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
      } else if (diffDays > 180) {
        target = new Date(today.getFullYear() - 1, m, d);
        diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
      }
      const dateLabel = target.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      const item = { id: e.id, fullName: e.fullName, department: e.department ? e.department.name : 'Stanley', dateLabel, diffDays };
      if (diffDays >= -7 && diffDays <= 0) {
        recentBirthdays.push(item);
      } else if (diffDays > 0 && diffDays <= 45) {
        upcomingBirthdays.push(item);
      }
    }
    recentBirthdays.sort((a, b) => b.diffDays - a.diffDays);
    upcomingBirthdays.sort((a, b) => a.diffDays - b.diffDays);

    const wallOfFame = posts.filter((p) => p.postType === 'AWARD' || p.postType === 'KUDOS').slice(0, 4);
    const lifetimePts = lifetimeAgg._sum.ptsDelta || 0;
    res.render('pages/feed', {
      title: res.locals.t('feed_home_title'),
      fy,
      posts,
      values,
      wallOfFame,
      myAwardsCount,
      lifetimePts,
      fyLeaderboard,
      recentBirthdays: recentBirthdays.slice(0, 6),
      upcomingBirthdays: upcomingBirthdays.slice(0, 6),
      employees: allEmployees,
      awards,
      policies,
      winnerContest,
      managerBudget,
    });
  })
);

// ================= PG-EMP-02: Give Peer Kudos =================
router.get(
  '/kudos/new',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const [employees, values, policies] = await Promise.all([
      prisma.employee.findMany({
        where: { status: 'ACTIVE' },
        include: { department: true },
        orderBy: { fullName: 'asc' },
      }),
      prisma.companyValue.findMany({ where: { isActive: true } }),
      getPolicies(),
    ]);
    res.render('pages/kudos_new', { title: res.locals.t('give_peer_kudos'), employees, values, policies });
  })
);

// ================= PG-EMP-03: Rewards Catalogue =================
router.get(
  '/rewards',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const { q = '', category = 'ALL', sort = 'pts_asc', withinBalance = '', taxExempt = '' } = req.query;
    const where = { isActive: true };
    if (q) where.OR = [{ title: { contains: q } }, { brandName: { contains: q } }];
    if (category && category !== 'ALL') where.category = category;
    if (withinBalance === '1') where.pointsRequired = { lte: req.user.walletBalancePts };
    if (taxExempt === '1') where.isTaxExempt = true;

    let orderBy = { pointsRequired: 'asc' };
    if (sort === 'pts_desc') orderBy = { pointsRequired: 'desc' };
    if (sort === 'brand') orderBy = { brandName: 'asc' };

    const [items, allCategories, wishlists, policies] = await Promise.all([
      prisma.catalogueItem.findMany({ where, orderBy }),
      prisma.catalogueItem.findMany({ where: { isActive: true }, select: { category: true }, distinct: ['category'] }),
      prisma.wishlist.findMany({ where: { employeeId: req.user.id }, select: { catalogueItemId: true } }),
      getPolicies(),
    ]);
    const wishedIds = new Set(wishlists.map((w) => w.catalogueItemId));
    res.render('pages/rewards', {
      title: res.locals.t('rewards_title'),
      items,
      categories: allCategories.map((c) => c.category),
      wishedIds,
      policies,
      filters: { q, category, sort, withinBalance, taxExempt },
    });
  })
);

// ================= PG-EMP-04: Checkout & Order History =================
router.get(
  '/rewards/orders',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const orders = await prisma.redemption.findMany({
      where: { employeeId: req.user.id },
      include: { vendor: { select: { name: true, code: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.render('pages/rewards_orders', { title: res.locals.t('order_history'), orders });
  })
);

// ================= PG-EMP-05: Gamification & Leaderboard =================
router.get(
  '/gamification',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const [badges, earnedBadges, challenges, leaderboard, lifetimeAgg] = await Promise.all([
      prisma.badge.findMany({ orderBy: { minPoints: 'asc' } }),
      prisma.employeeBadge.findMany({ where: { employeeId: req.user.id }, select: { badgeId: true } }),
      prisma.challenge.findMany({ where: { isActive: true } }),
      prisma.employee.findMany({
        where: { status: 'ACTIVE' },
        include: { department: true },
        orderBy: { walletBalancePts: 'desc' },
        take: 10,
      }),
      prisma.pointLedger.aggregate({
        where: { employeeId: req.user.id, ptsDelta: { gt: 0 } },
        _sum: { ptsDelta: true },
      }),
    ]);
    const earnedIds = new Set(earnedBadges.map((b) => b.badgeId));
    const lifetimePts = lifetimeAgg._sum.ptsDelta || 0;
    const level = computeLevel(lifetimePts);
    res.render('pages/gamification', { title: 'Gamification & Leaderboard', badges, earnedIds, challenges, leaderboard, lifetimePts, level });
  })
);

// ================= PG-EMP-06: Surveys & eNPS =================
router.get(
  '/surveys',
  requireAuthWeb,
  asyncHandler(async (req, res) => {
    const [surveys, responses] = await Promise.all([
      prisma.survey.findMany({ where: { isActive: true }, orderBy: { createdAt: 'desc' } }),
      prisma.surveyResponse.findMany({ where: { employeeId: req.user.id }, select: { surveyId: true } }),
    ]);
    const completedIds = new Set(responses.map((r) => r.surveyId));
    res.render('pages/surveys', { title: res.locals.t('surveys_title'), surveys, completedIds });
  })
);

// ================= PG-FIN-01: Budget & Spend Overview =================
router.get(
  '/finance/budgets',
  requireRoleWeb(['FINANCE_AUDITOR', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const [programBudgets, managerBudgets, issuedCount] = await Promise.all([
      prisma.programBudget.findMany({ orderBy: { fiscalYear: 'desc' } }),
      prisma.managerBudget.findMany({
        include: { manager: { include: { department: true } } },
        orderBy: { allocatedPts: 'desc' },
      }),
      prisma.redemption.count({ where: { status: 'ISSUED' } }),
    ]);
    const totals = {
      allocated: managerBudgets.reduce((s, b) => s + b.allocatedPts, 0),
      committed: managerBudgets.reduce((s, b) => s + b.committedPts, 0),
      debited: managerBudgets.reduce((s, b) => s + b.debitedPts, 0),
      remaining: managerBudgets.reduce((s, b) => s + b.remainingPts, 0),
      issuedCount,
    };
    res.render('pages/finance_budgets', { title: res.locals.t('finance_budgets_title'), programBudgets, managerBudgets, totals });
  })
);

// ================= PG-FIN-02: Voucher Settlement & Tax =================
router.get(
  '/finance/settlements',
  requireRoleWeb(['FINANCE_AUDITOR', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const fy = getFiscalYearCode();
    const orders = await prisma.redemption.findMany({
      include: { employee: { select: { empCode: true, fullName: true } }, vendor: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const taxableByEmp = {};
    for (const o of orders) {
      if (o.status !== 'ISSUED') continue;
      const key = `${o.employee.empCode}|${o.employee.fullName}`;
      if (!taxableByEmp[key]) taxableByEmp[key] = { empCode: o.employee.empCode, fullName: o.employee.fullName, totalInr: 0, taxableInr: 0 };
      taxableByEmp[key].totalInr += o.inrValue;
      if (o.isTaxable) taxableByEmp[key].taxableInr += o.inrValue;
    }
    res.render('pages/finance_settlements', {
      title: res.locals.t('finance_settlements_title'),
      fy,
      orders,
      taxSummary: Object.values(taxableByEmp),
    });
  })
);

// ================= PG-FIN-03: Audit Log Explorer =================
router.get(
  '/finance/audit-logs',
  requireRoleWeb(['FINANCE_AUDITOR', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const moduleFilter = String(req.query.module || '').trim();
    const where = moduleFilter ? { module: moduleFilter } : {};
    const auditLogs = await prisma.auditLog.findMany({
      where,
      include: { actor: { select: { empCode: true, fullName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const modules = ['AUTH', 'EMPLOYEES', 'BUDGETS', 'AWARDS', 'NOMINATIONS', 'KUDOS', 'REDEMPTIONS', 'POLICIES', 'VENDORS', 'SECURITY', 'SYSTEM'];
    res.render('pages/finance_audit_logs', { title: res.locals.t('finance_audit_title'), auditLogs, modules, moduleFilter });
  })
);

module.exports = router;
