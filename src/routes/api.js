const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const { z } = require('zod');
const { prisma } = require('../config/db');
const { config } = require('../config/env');
const { AppError } = require('../utils/errors');
const { maskEmail, maskMobile } = require('../utils/crypto');
const { getFiscalYearCode, getIstDateString } = require('../utils/dates');
const {
  loginWithSso,
  sendOtp,
  verifyOtpAndLogin,
  refreshAccessToken,
  revokeRefreshToken,
} = require('../services/authService');
const { allocateToManager, reallocateBetweenManagers } = require('../services/budgetService');
const { createNomination, decideNomination } = require('../services/nominationService');
const { sendKudos } = require('../services/kudosService');
const { redeemItem, revealVoucherCode } = require('../services/redemptionService');
const { runDailyMilestoneJob, applyLeaverPolicy } = require('../services/cronService');
const { getPolicies, updatePolicies } = require('../services/policyService');
const { logAudit } = require('../services/auditService');
const { aiCoWriterProvider, notifierProvider } = require('../services/mockIntegrations');
const {
  generateEmployeeTemplate,
  generateNominationTemplate,
  buildErrorWorkbook,
  dryRunEmployeeImport,
  commitEmployeeImport,
  dryRunNominationImport,
  commitNominationImport,
} = require('../services/bulkService');
const { requireAuthApi, requireRoleApi, getClientIp, homePathForRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
});

function setAuthCookies(res, accessToken, refreshToken) {
  const isProd = config.nodeEnv === 'production';
  res.cookie('access_token', accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 30 * 60 * 1000,
  });
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/v1/auth',
  });
}

function sendWorkbook(res, filename, rows, sheetName = 'Report', format = 'xlsx') {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ info: 'No records' }]);
  if (String(format).toLowerCase() === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    const csvName = filename.replace(/\.xlsx$/i, '.csv');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${csvName}"`);
    return res.send(csv);
  }
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(buf);
}

// ======================= AUTH =======================
router.post(
  '/auth/sso/callback',
  asyncHandler(async (req, res) => {
    const schema = z.object({ email: z.string().email() });
    const { email } = schema.parse(req.body);
    const { employee, accessToken, refreshToken } = await loginWithSso(email, getClientIp(req));
    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      redirect: homePathForRole(employee.role.roleCode),
      user: {
        id: employee.id,
        empCode: employee.empCode,
        fullName: employee.fullName,
        email: employee.email,
        role: employee.role.roleCode,
        walletBalancePts: employee.walletBalancePts,
      },
    });
  })
);

router.post(
  '/auth/otp/send',
  asyncHandler(async (req, res) => {
    const schema = z.object({ mobile: z.string().min(8) });
    const { mobile } = schema.parse(req.body);
    const result = await sendOtp(mobile);
    res.json(result);
  })
);

router.post(
  '/auth/otp/verify',
  asyncHandler(async (req, res) => {
    const schema = z.object({ mobile: z.string().min(8), otp: z.string().min(4) });
    const { mobile, otp } = schema.parse(req.body);
    const { employee, accessToken, refreshToken } = await verifyOtpAndLogin(mobile, otp, getClientIp(req));
    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      redirect: homePathForRole(employee.role.roleCode),
      user: {
        id: employee.id,
        empCode: employee.empCode,
        fullName: employee.fullName,
        role: employee.role.roleCode,
        walletBalancePts: employee.walletBalancePts,
      },
    });
  })
);

router.post(
  '/auth/refresh',
  asyncHandler(async (req, res) => {
    const raw = req.cookies?.refresh_token || req.body?.refreshToken;
    const { employee, accessToken, refreshToken } = await refreshAccessToken(raw);
    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      user: { id: employee.id, fullName: employee.fullName, role: employee.role.roleCode },
    });
  })
);

router.post(
  '/auth/logout',
  asyncHandler(async (req, res) => {
    await revokeRefreshToken(req.cookies?.refresh_token);
    res.clearCookie('access_token');
    res.clearCookie('refresh_token', { path: '/api/v1/auth' });
    res.json({ ok: true });
  })
);

router.post(
  '/auth/demo-switch',
  asyncHandler(async (req, res) => {
    if (!config.enableDemoSwitcher) {
      throw new AppError('Demo role switcher is disabled.', 403, 'DEMO_SWITCH_DISABLED');
    }
    const emailMap = {
      HR_ADMIN: 'hr@stanley.com',
      MANAGER: 'mgr1@stanley.com',
      APPROVER: 'dir@stanley.com',
      EMPLOYEE: 'employee@stanley.com',
      FINANCE_AUDITOR: 'finance@stanley.com',
    };
    const email = req.body?.email || emailMap[req.body?.role];
    if (!email) throw new AppError('Invalid demo role or email.', 422, 'INVALID_DEMO_ROLE');
    const { employee, accessToken, refreshToken } = await loginWithSso(email, getClientIp(req));
    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      redirect: homePathForRole(employee.role.roleCode),
      user: { id: employee.id, fullName: employee.fullName, role: employee.role.roleCode },
    });
  })
);

router.get(
  '/auth/me',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const u = req.user;
    res.json({
      id: u.id,
      empCode: u.empCode,
      fullName: u.fullName,
      email: u.email,
      role: u.role.roleCode,
      department: u.department?.name || null,
      walletBalancePts: u.walletBalancePts,
    });
  })
);

// ======================= EMPLOYEES (HR_ADMIN) =======================
router.get(
  '/employees',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const where = q
      ? {
          OR: [
            { fullName: { contains: q } },
            { empCode: { contains: q } },
            { email: { contains: q } },
          ],
        }
      : {};
    const employees = await prisma.employee.findMany({
      where,
      include: { department: true, location: true, role: true, manager: { select: { fullName: true, empCode: true } } },
      orderBy: { empCode: 'asc' },
    });
    res.json({ data: employees });
  })
);

router.post(
  '/employees',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      empCode: z.string().min(2),
      fullName: z.string().min(2),
      email: z.string().email(),
      mobile: z.string().optional().nullable(),
      dob: z.string().optional().nullable(),
      doj: z.string().optional().nullable(),
      departmentId: z.string().optional().nullable(),
      locationId: z.string().optional().nullable(),
      grade: z.string().optional(),
      designation: z.string().optional(),
      managerId: z.string().optional().nullable(),
      roleId: z.string().min(1),
    });
    const data = schema.parse(req.body);
    const created = await prisma.employee.create({
      data: {
        ...data,
        empCode: data.empCode.trim().toUpperCase(),
        email: data.email.trim().toLowerCase(),
        mobile: data.mobile || null,
        managerId: data.managerId || null,
        departmentId: data.departmentId || null,
        locationId: data.locationId || null,
        ssoSubjectId: `mock-sso-${data.email.trim().toLowerCase()}`,
      },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'EMPLOYEES',
      action: 'CREATE',
      entityId: created.id,
      newValue: { empCode: created.empCode, fullName: created.fullName, email: created.email },
    });
    res.status(201).json({ data: created });
  })
);

router.put(
  '/employees/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const existing = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError('Employee not found.', 404, 'NOT_FOUND');
    const updated = await prisma.employee.update({
      where: { id: existing.id },
      data: {
        fullName: req.body.fullName ?? existing.fullName,
        designation: req.body.designation ?? existing.designation,
        grade: req.body.grade ?? existing.grade,
        departmentId: req.body.departmentId ?? existing.departmentId,
        managerId: req.body.managerId === '' ? null : req.body.managerId ?? existing.managerId,
        status: req.body.status ?? existing.status,
      },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'EMPLOYEES',
      action: 'UPDATE',
      entityId: updated.id,
      oldValue: { status: existing.status, designation: existing.designation, grade: existing.grade },
      newValue: { status: updated.status, designation: updated.designation, grade: updated.grade },
    });
    res.json({ data: updated });
  })
);

router.post(
  '/employees/:id/exit',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const existing = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError('Employee not found.', 404, 'NOT_FOUND');
    await prisma.employee.update({
      where: { id: existing.id },
      data: { status: 'EXITED', exitedAt: new Date(), tokenVersion: { increment: 1 } },
    });
    const policyResult = await applyLeaverPolicy(existing.id, req.user.id);
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'EMPLOYEES',
      action: 'EXIT_EMPLOYEE',
      entityId: existing.id,
      oldValue: { status: existing.status, walletBalancePts: existing.walletBalancePts },
      newValue: { status: 'EXITED', ...policyResult },
    });
    res.json({ ok: true, policyResult });
  })
);

router.get(
  '/employees/template',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const buf = generateEmployeeTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="stanley_employees_template.xlsx"');
    res.send(buf);
  })
);

router.post(
  '/employees/bulk-import',
  requireRoleApi(['HR_ADMIN']),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError('Please attach an Excel (.xlsx) file.', 422, 'FILE_REQUIRED');
    const result = await dryRunEmployeeImport(req.file.buffer, req.user.id);
    res.json({
      batchId: result.batch.id,
      validCount: result.valid.length,
      errorCount: result.errors.length,
      errors: result.errors,
      preview: result.valid.slice(0, 20),
    });
  })
);

router.post(
  '/employees/bulk-import/:batchId/commit',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const result = await commitEmployeeImport(req.params.batchId);
    res.json(result);
  })
);

router.get(
  '/employees/bulk-import/:batchId/errors',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const batch = await prisma.bulkImportBatch.findUnique({ where: { id: req.params.batchId } });
    if (!batch) throw new AppError('Batch not found.', 404, 'NOT_FOUND');
    const errors = JSON.parse(batch.errorsJson || '[]');
    const buf = buildErrorWorkbook(errors);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="employee_import_errors_${batch.id.slice(0, 8)}.xlsx"`);
    res.send(buf);
  })
);

// ======================= BUDGETS =======================
router.post(
  '/budgets/annual',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(3),
      fiscalYear: z.string().min(4),
      totalAmountPts: z.coerce.number().int().positive(),
      alertThresholdPct: z.coerce.number().int().min(50).max(99).optional(),
    });
    const data = schema.parse(req.body);
    const created = await prisma.programBudget.create({
      data: {
        name: data.name,
        fiscalYear: data.fiscalYear,
        totalAmountPts: data.totalAmountPts,
        allocatedPts: 0,
        remainingUnallocatedPts: data.totalAmountPts,
        status: 'ACTIVE',
        alertThresholdPct: data.alertThresholdPct || 80,
      },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'BUDGETS',
      action: 'CREATE_ANNUAL',
      entityId: created.id,
      newValue: created,
    });
    res.status(201).json({ data: created });
  })
);

router.post(
  '/budgets/allocate',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      programBudgetId: z.string().min(1),
      managerId: z.string().min(1),
      amountPts: z.coerce.number().int().positive(),
      note: z.string().optional(),
    });
    const data = schema.parse(req.body);
    const entry = await prisma.$transaction((tx) =>
      allocateToManager(tx, {
        ...data,
        idempotencyKey: `alloc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdBy: req.user.id,
        txType: 'TOPUP',
      })
    );
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'BUDGETS',
      action: 'ALLOCATE_MANAGER',
      entityId: entry.managerBudgetId,
      newValue: data,
    });
    res.status(201).json({ data: entry });
  })
);

router.post(
  '/budgets/reallocate',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      fromManagerBudgetId: z.string().min(1),
      toManagerId: z.string().min(1),
      amountPts: z.coerce.number().int().positive(),
      note: z.string().optional(),
    });
    const data = schema.parse(req.body);
    const entry = await prisma.$transaction((tx) =>
      reallocateBetweenManagers(tx, {
        ...data,
        idempotencyKey: `realloc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdBy: req.user.id,
      })
    );
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'BUDGETS',
      action: 'REALLOCATE_MANAGER',
      entityId: entry.managerBudgetId,
      newValue: data,
    });
    res.status(201).json({ data: entry });
  })
);

router.post(
  '/budgets/:id/freeze',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const mb = await prisma.managerBudget.findUnique({ where: { id: req.params.id } });
    if (!mb) throw new AppError('Manager budget not found.', 404, 'NOT_FOUND');
    const updated = await prisma.managerBudget.update({
      where: { id: mb.id },
      data: { isFrozen: !mb.isFrozen },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'BUDGETS',
      action: updated.isFrozen ? 'FREEZE' : 'UNFREEZE',
      entityId: mb.id,
      oldValue: { isFrozen: mb.isFrozen },
      newValue: { isFrozen: updated.isFrozen },
    });
    res.json({ data: updated });
  })
);

router.get(
  '/budgets/statement',
  requireRoleApi(['HR_ADMIN', 'MANAGER', 'FINANCE_AUDITOR']),
  asyncHandler(async (req, res) => {
    const isManagerOnly = req.user.role.roleCode === 'MANAGER';
    const where = isManagerOnly ? { managerId: req.user.id } : {};
    const budgets = await prisma.managerBudget.findMany({
      where,
      include: {
        manager: { select: { empCode: true, fullName: true, department: { select: { name: true } } } },
        budgetLedger: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    res.json({ data: budgets });
  })
);

// ======================= AWARDS =======================
router.get(
  '/awards',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const awards = await prisma.awardMaster.findMany({ orderBy: { pointsValue: 'asc' } });
    res.json({ data: awards });
  })
);

router.post(
  '/awards',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      awardCode: z.string().min(2),
      title: z.string().min(2),
      description: z.string().optional(),
      category: z.enum(['MONETARY', 'NON_MONETARY']),
      cadence: z.string().default('MONTHLY'),
      scope: z.enum(['INDIVIDUAL', 'TEAM']).default('INDIVIDUAL'),
      pointsValue: z.coerce.number().int().min(0),
      approvalRequired: z.coerce.boolean().default(false),
      approverType: z.string().optional().nullable(),
      approverRef: z.string().optional().nullable(),
      valueTag: z.string().optional().nullable(),
    });
    const data = schema.parse(req.body);
    const created = await prisma.awardMaster.create({
      data: { ...data, awardCode: data.awardCode.trim().toUpperCase() },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'AWARDS',
      action: 'CREATE',
      entityId: created.id,
      newValue: created,
    });
    res.status(201).json({ data: created });
  })
);

router.put(
  '/awards/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const existing = await prisma.awardMaster.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError('Award not found.', 404, 'NOT_FOUND');
    const updated = await prisma.awardMaster.update({
      where: { id: existing.id },
      data: {
        title: req.body.title ?? existing.title,
        pointsValue: req.body.pointsValue !== undefined ? parseInt(req.body.pointsValue, 10) : existing.pointsValue,
        approvalRequired: req.body.approvalRequired !== undefined ? Boolean(req.body.approvalRequired) : existing.approvalRequired,
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : existing.isActive,
        valueTag: req.body.valueTag ?? existing.valueTag,
      },
    });
    res.json({ data: updated });
  })
);

router.delete(
  '/awards/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const updated = await prisma.awardMaster.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });
    res.json({ data: updated });
  })
);

// ======================= NOMINATIONS =======================
router.get(
  '/nominations',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const where = req.user.role.roleCode === 'HR_ADMIN' ? {} : { OR: [{ nominatorId: req.user.id }, { currentApproverId: req.user.id }] };
    const nominations = await prisma.nomination.findMany({
      where,
      include: { award: true, nominator: { select: { fullName: true } }, recipients: { include: { employee: { select: { fullName: true, empCode: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ data: nominations });
  })
);

router.post(
  '/nominations',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      awardId: z.string().min(1),
      recipientIds: z.array(z.string().min(1)).min(1),
      citationText: z.string().min(5),
      aiAssisted: z.boolean().optional(),
      idempotencyKey: z.string().optional(),
    });
    const data = schema.parse(req.body);
    const nom = await createNomination({
      nominator: req.user,
      awardId: data.awardId,
      recipientIds: data.recipientIds,
      citationText: data.citationText,
      aiAssisted: data.aiAssisted,
      idempotencyKey: req.headers['idempotency-key'] || data.idempotencyKey,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ data: nom });
  })
);

router.post(
  '/nominations/:id/decision',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      decision: z.enum(['APPROVE', 'REJECT']),
      comment: z.string().optional().default(''),
    });
    const { decision, comment } = schema.parse(req.body);
    const nom = await decideNomination({
      nominationId: req.params.id,
      approver: req.user,
      decision,
      comment,
      ipAddress: getClientIp(req),
    });
    res.json({ data: nom });
  })
);

router.get(
  '/nominations/bulk/template',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const buf = generateNominationTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="stanley_nominations_template.xlsx"');
    res.send(buf);
  })
);

router.post(
  '/nominations/bulk',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError('Please attach an Excel (.xlsx) file.', 422, 'FILE_REQUIRED');
    const result = await dryRunNominationImport(req.file.buffer, req.user.id);
    res.json({
      batchId: result.batch.id,
      validCount: result.valid.length,
      errorCount: result.errors.length,
      errors: result.errors,
      preview: result.valid.slice(0, 20),
    });
  })
);

router.post(
  '/nominations/bulk/:batchId/commit',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const result = await commitNominationImport(req.params.batchId, req.user, getClientIp(req));
    res.json(result);
  })
);

router.get(
  '/nominations/bulk/:batchId/errors',
  requireRoleApi(['MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const batch = await prisma.bulkImportBatch.findUnique({ where: { id: req.params.batchId } });
    if (!batch) throw new AppError('Batch not found.', 404, 'NOT_FOUND');
    const errors = JSON.parse(batch.errorsJson || '[]');
    const buf = buildErrorWorkbook(errors);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="nomination_errors_${batch.id.slice(0, 8)}.xlsx"`);
    res.send(buf);
  })
);

// ======================= AI CO-WRITER =======================
router.post(
  '/ai/rewrite-citation',
  requireRoleApi(['MANAGER', 'EMPLOYEE', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      text: z.string().trim().min(3, 'Please provide at least a short draft note to polish.'),
      valueTag: z.string().trim().optional().default('Excellence'),
    });
    const { text, valueTag } = schema.parse(req.body || {});
    const result = await aiCoWriterProvider.rewriteCitation({ text, valueTag });
    res.json(result);
  })
);

// ======================= FEED & KUDOS =======================
router.get(
  '/feed',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const take = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
    const cursor = req.query.cursor ? String(req.query.cursor) : null;
    const posts = await prisma.feedPost.findMany({
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        actor: { select: { id: true, fullName: true, designation: true, email: true, mobile: true } },
        reactions: true,
        comments: {
          include: { employee: { select: { fullName: true, designation: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    const hasMore = posts.length > take;
    const slice = hasMore ? posts.slice(0, take) : posts;
    const nextCursor = hasMore ? slice[slice.length - 1].id : null;
    // Mask PII in feed responses
    const safePosts = slice.map((p) => ({
      ...p,
      actor: p.actor
        ? {
            id: p.actor.id,
            fullName: p.actor.fullName,
            designation: p.actor.designation,
            emailMasked: maskEmail(p.actor.email),
            mobileMasked: maskMobile(p.actor.mobile),
          }
        : null,
    }));
    res.json({ data: safePosts, nextCursor });
  })
);

router.post(
  '/kudos',
  requireRoleApi(['EMPLOYEE', 'MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      receiverId: z.string().min(1),
      valueTag: z.string().default('Teamwork'),
      message: z.string().min(3),
      points: z.coerce.number().int().min(0).default(0),
      gifTag: z.string().optional().nullable(),
      aiAssisted: z.boolean().optional(),
    });
    const data = schema.parse(req.body);
    const kudos = await sendKudos({
      giver: req.user,
      ...data,
      idempotencyKey: req.headers['idempotency-key'] || undefined,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ data: kudos });
  })
);

router.post(
  '/feed/:id/react',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const emoji = String(req.body?.emoji || '👏').slice(0, 8);
    const postId = req.params.id;
    const existing = await prisma.feedReaction.findUnique({
      where: { postId_employeeId_emoji: { postId, employeeId: req.user.id, emoji } },
    });
    if (existing) {
      await prisma.feedReaction.delete({ where: { id: existing.id } });
      return res.json({ toggled: 'removed' });
    }
    const created = await prisma.feedReaction.create({
      data: { postId, employeeId: req.user.id, emoji },
    });
    res.status(201).json({ toggled: 'added', data: created });
  })
);

router.post(
  '/feed/:id/comments',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const body = String(req.body?.body || '').trim();
    if (!body) throw new AppError('Comment cannot be empty.', 422, 'EMPTY_COMMENT');
    const created = await prisma.feedComment.create({
      data: { postId: req.params.id, employeeId: req.user.id, body },
      include: { employee: { select: { fullName: true } } },
    });
    res.status(201).json({ data: created });
  })
);

// ======================= CATALOGUE & REDEMPTIONS =======================
router.get(
  '/catalogue/items',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const { q, category, brand, deliveryType, minPts, maxPts, sort, withinBalance, taxExempt, inStock } = req.query;
    const where = { isActive: true };
    if (q) {
      where.OR = [{ title: { contains: String(q) } }, { brandName: { contains: String(q) } }];
    }
    if (category && category !== 'ALL') where.category = String(category);
    if (brand && brand !== 'ALL') where.brandName = String(brand);
    if (deliveryType && deliveryType !== 'ALL') where.deliveryType = String(deliveryType);
    if (inStock === 'true') where.inStock = true;
    if (taxExempt === 'true') where.isTaxExempt = true;
    const ptsFilter = {};
    if (minPts !== undefined && minPts !== '') ptsFilter.gte = parseInt(String(minPts), 10) || 0;
    if (maxPts !== undefined && maxPts !== '') ptsFilter.lte = parseInt(String(maxPts), 10);
    if (withinBalance === 'true') {
      ptsFilter.lte = ptsFilter.lte !== undefined ? Math.min(ptsFilter.lte, req.user.walletBalancePts) : req.user.walletBalancePts;
    }
    if (Object.keys(ptsFilter).length > 0) where.pointsRequired = ptsFilter;

    let orderBy = { pointsRequired: 'asc' };
    if (sort === 'pts_desc') orderBy = { pointsRequired: 'desc' };
    if (sort === 'brand') orderBy = { brandName: 'asc' };

    const items = await prisma.catalogueItem.findMany({ where, orderBy });
    res.json({ data: items });
  })
);

router.post(
  '/catalogue/wishlist/:itemId',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const catalogueItemId = req.params.itemId;
    const existing = await prisma.wishlist.findUnique({
      where: { employeeId_catalogueItemId: { employeeId: req.user.id, catalogueItemId } },
    });
    if (existing) {
      await prisma.wishlist.delete({ where: { id: existing.id } });
      return res.json({ wished: false });
    }
    await prisma.wishlist.create({ data: { employeeId: req.user.id, catalogueItemId } });
    res.json({ wished: true });
  })
);

router.post(
  '/redemptions',
  requireRoleApi(['EMPLOYEE', 'MANAGER', 'HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const itemId = req.body?.catalogueItemId;
    if (!itemId) throw new AppError('catalogueItemId is required.', 422, 'MISSING_ITEM');
    const idempotencyKey =
      req.headers['idempotency-key'] ||
      req.body?.idempotencyKey ||
      `rdm-${req.user.id}-${itemId}-${Date.now()}`;
    const result = await redeemItem({
      employee: req.user,
      catalogueItemId: itemId,
      idempotencyKey: String(idempotencyKey),
      ipAddress: getClientIp(req),
    });
    res.status(result.failed ? 200 : 201).json(result);
  })
);

router.get(
  '/redemptions/my',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const orders = await prisma.redemption.findMany({
      where: { employeeId: req.user.id },
      include: { vendor: { select: { name: true, code: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({
      data: orders.map((o) => ({
        id: o.id,
        brandName: o.brandName,
        itemTitle: o.itemTitle,
        ptsDebited: o.ptsDebited,
        lockedInrRate: o.lockedInrRate,
        inrValue: o.inrValue,
        status: o.status,
        isTaxable: o.isTaxable,
        fyCode: o.fyCode,
        vendor: o.vendor,
        failureReason: o.failureReason,
        createdAt: o.createdAt,
      })),
    });
  })
);

router.post(
  '/redemptions/:id/reveal',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const result = await revealVoucherCode(req.params.id, req.user, getClientIp(req));
    res.json(result);
  })
);

router.post(
  '/redemptions/:id/resend',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const order = await prisma.redemption.findUnique({ where: { id: req.params.id } });
    if (!order || order.employeeId !== req.user.id) {
      throw new AppError('Order not found.', 404, 'NOT_FOUND');
    }
    const dispatched = await notifierProvider.send({
      channel: 'EMAIL',
      to: req.user.email,
      subject: `Resent: Your ${order.brandName} Voucher`,
      body: `Order ${order.id} details resent.`,
    });
    res.json({ ok: true, dispatched });
  })
);

// ======================= SURVEYS & NOTIFICATIONS =======================
router.post(
  '/surveys/:id/respond',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    const existing = await prisma.surveyResponse.findUnique({
      where: { surveyId_employeeId: { surveyId: req.params.id, employeeId: req.user.id } },
    });
    if (existing) throw new AppError('You have already responded to this survey.', 422, 'ALREADY_RESPONDED');
    const created = await prisma.surveyResponse.create({
      data: {
        surveyId: req.params.id,
        employeeId: req.user.id,
        answersJson: JSON.stringify(req.body.answers || {}),
        enpsScore: req.body.enpsScore !== undefined ? parseInt(req.body.enpsScore, 10) : null,
      },
    });
    res.status(201).json({ data: created });
  })
);

router.post(
  '/notifications/read-all',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    await prisma.notification.updateMany({
      where: { employeeId: req.user.id, isRead: false },
      data: { isRead: true },
    });
    res.json({ ok: true });
  })
);

router.post(
  '/notifications/:id/read',
  requireAuthApi,
  asyncHandler(async (req, res) => {
    await prisma.notification.updateMany({
      where: { id: req.params.id, employeeId: req.user.id },
      data: { isRead: true },
    });
    res.json({ ok: true });
  })
);

// ======================= ADMIN CONFIG / VENDORS / CRON / SECURITY =======================
router.put(
  '/admin/policies',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const oldPolicies = await getPolicies();
    const updated = await updatePolicies(req.body || {}, req.user.id);
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'POLICIES',
      action: 'UPDATE',
      entityId: 'GLOBAL',
      oldValue: oldPolicies,
      newValue: updated,
    });
    res.json({ data: updated });
  })
);

router.post(
  '/admin/values',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const created = await prisma.companyValue.create({
      data: {
        code: String(req.body.code).trim().toUpperCase(),
        name: String(req.body.name).trim(),
        description: req.body.description || null,
        colorHex: req.body.colorHex || '#0f766e',
      },
    });
    res.status(201).json({ data: created });
  })
);

router.post(
  '/admin/badges',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const created = await prisma.badge.create({
      data: {
        code: String(req.body.code).trim().toUpperCase(),
        name: String(req.body.name).trim(),
        icon: req.body.icon || '🏅',
        criteria: String(req.body.criteria || 'Earn points'),
        minPoints: parseInt(req.body.minPoints || 0, 10),
      },
    });
    res.status(201).json({ data: created });
  })
);

router.post(
  '/admin/challenges',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const created = await prisma.challenge.create({
      data: {
        title: String(req.body.title).trim(),
        description: String(req.body.description || ''),
        targetPts: parseInt(req.body.targetPts || 500, 10),
        rewardBadge: req.body.rewardBadge || null,
        startDate: req.body.startDate || getIstDateString(),
        endDate: req.body.endDate || '2027-03-31',
      },
    });
    res.status(201).json({ data: created });
  })
);

router.put(
  '/admin/values/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const updated = await prisma.companyValue.update({
      where: { id: req.params.id },
      data: {
        ...(req.body.name !== undefined ? { name: String(req.body.name).trim() } : {}),
        ...(req.body.description !== undefined ? { description: req.body.description || null } : {}),
        ...(req.body.colorHex !== undefined ? { colorHex: req.body.colorHex } : {}),
        ...(req.body.isActive !== undefined ? { isActive: Boolean(req.body.isActive) } : {}),
      },
    });
    res.json({ data: updated });
  })
);

router.delete(
  '/admin/values/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    await prisma.companyValue.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  })
);

router.put(
  '/admin/badges/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const updated = await prisma.badge.update({
      where: { id: req.params.id },
      data: {
        ...(req.body.name !== undefined ? { name: String(req.body.name).trim() } : {}),
        ...(req.body.icon !== undefined ? { icon: req.body.icon } : {}),
        ...(req.body.criteria !== undefined ? { criteria: String(req.body.criteria) } : {}),
        ...(req.body.minPoints !== undefined ? { minPoints: parseInt(req.body.minPoints, 10) } : {}),
      },
    });
    res.json({ data: updated });
  })
);

router.delete(
  '/admin/badges/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    await prisma.badge.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  })
);

router.put(
  '/admin/challenges/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const updated = await prisma.challenge.update({
      where: { id: req.params.id },
      data: {
        ...(req.body.title !== undefined ? { title: String(req.body.title).trim() } : {}),
        ...(req.body.description !== undefined ? { description: String(req.body.description) } : {}),
        ...(req.body.targetPts !== undefined ? { targetPts: parseInt(req.body.targetPts, 10) } : {}),
        ...(req.body.isActive !== undefined ? { isActive: Boolean(req.body.isActive) } : {}),
      },
    });
    res.json({ data: updated });
  })
);

router.delete(
  '/admin/challenges/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    await prisma.challenge.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  })
);

router.put(
  '/admin/vendors/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const vendor = await prisma.vendor.findUnique({ where: { id: req.params.id } });
    if (!vendor) throw new AppError('Vendor not found.', 404, 'NOT_FOUND');
    const updated = await prisma.vendor.update({
      where: { id: vendor.id },
      data: {
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : vendor.isActive,
        simulateFailure: req.body.simulateFailure !== undefined ? Boolean(req.body.simulateFailure) : vendor.simulateFailure,
        healthStatus:
          req.body.simulateFailure === true ? 'SIMULATED_500' : req.body.simulateFailure === false ? 'HEALTHY' : vendor.healthStatus,
      },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'VENDORS',
      action: 'UPDATE',
      entityId: vendor.id,
      oldValue: { isActive: vendor.isActive, simulateFailure: vendor.simulateFailure },
      newValue: { isActive: updated.isActive, simulateFailure: updated.simulateFailure },
    });
    res.json({ data: updated });
  })
);

router.put(
  '/admin/catalogue/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const item = await prisma.catalogueItem.findUnique({ where: { id: req.params.id } });
    if (!item) throw new AppError('Item not found.', 404, 'NOT_FOUND');
    const updated = await prisma.catalogueItem.update({
      where: { id: item.id },
      data: {
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : item.isActive,
        inStock: req.body.inStock !== undefined ? Boolean(req.body.inStock) : item.inStock,
        markupPct: req.body.markupPct !== undefined ? Number(req.body.markupPct) : item.markupPct,
        locationTag: req.body.locationTag !== undefined ? String(req.body.locationTag) : item.locationTag,
      },
    });
    res.json({ data: updated });
  })
);

router.put(
  '/admin/templates/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const updated = await prisma.messageTemplate.update({
      where: { id: req.params.id },
      data: { subject: req.body.subject, body: req.body.body },
    });
    res.json({ data: updated });
  })
);

router.post(
  '/admin/cron/run',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const runDate = req.body?.runDate || getIstDateString();
    const log = await runDailyMilestoneJob({ runDate, actorId: req.user.id });
    res.json({ data: log });
  })
);

router.put(
  '/admin/roles/:id',
  requireRoleApi(['HR_ADMIN']),
  asyncHandler(async (req, res) => {
    const role = await prisma.rolePermission.findUnique({ where: { id: req.params.id } });
    if (!role) throw new AppError('Role not found.', 404, 'NOT_FOUND');
    const updated = await prisma.rolePermission.update({
      where: { id: role.id },
      data: { permissionsJson: JSON.stringify(req.body.permissions || {}) },
    });
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role.roleCode,
      ipAddress: getClientIp(req),
      module: 'SECURITY',
      action: 'UPDATE_ROLE_MATRIX',
      entityId: role.id,
      oldValue: role.permissionsJson,
      newValue: updated.permissionsJson,
    });
    res.json({ data: updated });
  })
);

// ======================= AUDIT LOGS & REPORTS =======================
router.get(
  '/audit-logs',
  requireRoleApi(['HR_ADMIN', 'FINANCE_AUDITOR']),
  asyncHandler(async (req, res) => {
    const logs = await prisma.auditLog.findMany({
      include: { actor: { select: { empCode: true, fullName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json({ data: logs });
  })
);

router.get(
  '/reports/:type',
  requireRoleApi(['HR_ADMIN', 'FINANCE_AUDITOR', 'MANAGER']),
  asyncHandler(async (req, res) => {
    const type = req.params.type;
    const format = String(req.query.format || 'xlsx').toLowerCase();
    if (req.user.role.roleCode === 'MANAGER' && type !== 'budget-statement') {
      throw new AppError('Managers may only export their budget statement.', 403, 'FORBIDDEN');
    }

    if (type === 'employees') {
      const emps = await prisma.employee.findMany({ include: { department: true, location: true, role: true } });
      return sendWorkbook(
        res,
        'stanley_employees.xlsx',
        emps.map((e) => ({
          EmpCode: e.empCode,
          Name: e.fullName,
          Email: e.email,
          Department: e.department?.name || '',
          Location: e.location?.name || '',
          Grade: e.grade,
          Role: e.role?.roleCode || '',
          Status: e.status,
          WalletPts: e.walletBalancePts,
        })),
        'Employees',
        format
      );
    }

    if (type === 'budget-statement') {
      const where = req.user.role.roleCode === 'MANAGER' ? { managerId: req.user.id } : {};
      const mbs = await prisma.managerBudget.findMany({
        where,
        include: { manager: { select: { empCode: true, fullName: true } } },
      });
      return sendWorkbook(
        res,
        'stanley_budget_statement.xlsx',
        mbs.map((b) => ({
          FiscalYear: b.fiscalYear,
          ManagerCode: b.manager.empCode,
          ManagerName: b.manager.fullName,
          AllocatedPts: b.allocatedPts,
          CommittedPts: b.committedPts,
          DebitedPts: b.debitedPts,
          RemainingPts: b.remainingPts,
          Frozen: b.isFrozen ? 'YES' : 'NO',
        })),
        'Budgets',
        format
      );
    }

    if (type === 'redemptions' || type === 'tax-perquisite') {
      const orders = await prisma.redemption.findMany({
        include: { employee: { select: { empCode: true, fullName: true } }, vendor: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return sendWorkbook(
        res,
        `stanley_${type}.xlsx`,
        orders.map((o) => ({
          OrderId: o.id,
          EmpCode: o.employee.empCode,
          Employee: o.employee.fullName,
          Brand: o.brandName,
          Item: o.itemTitle,
          PtsDebited: o.ptsDebited,
          InrRate: o.lockedInrRate,
          InrValue: o.inrValue,
          Vendor: o.vendor?.name || '',
          Status: o.status,
          Taxable: o.isTaxable ? 'YES' : 'NO',
          FY: o.fyCode,
          Date: o.createdAt.toISOString(),
        })),
        'Settlements',
        format
      );
    }

    if (type === 'adoption' || type === 'fairness') {
      const emps = await prisma.employee.findMany({
        where: { status: 'ACTIVE' },
        include: { department: true, nominationReceipts: true },
      });
      return sendWorkbook(
        res,
        `stanley_${type}.xlsx`,
        emps.map((e) => ({
          EmpCode: e.empCode,
          Name: e.fullName,
          Department: e.department?.name || '',
          AwardsReceived: e.nominationReceipts.length,
          TotalAwardPts: e.nominationReceipts.reduce((s, r) => s + r.ptsAwarded, 0),
          WalletBalance: e.walletBalancePts,
        })),
        'Adoption',
        format
      );
    }

    throw new AppError('Unknown report type.', 404, 'UNKNOWN_REPORT');
  })
);

module.exports = router;
