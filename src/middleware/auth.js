const jwt = require('jsonwebtoken');
const { prisma } = require('../config/db');
const { config } = require('../config/env');
const { AppError } = require('../utils/errors');

function extractAccessToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies && req.cookies.access_token) {
    return req.cookies.access_token;
  }
  return null;
}

async function resolveUserFromToken(token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtAccessSecret);
    const employee = await prisma.employee.findUnique({
      where: { id: payload.sub },
      include: { role: true, department: true, location: true, manager: { select: { id: true, fullName: true, designation: true } } },
    });
    if (!employee || employee.status !== 'ACTIVE') return null;
    if (employee.tokenVersion !== payload.ver) return null;
    return employee;
  } catch {
    return null;
  }
}

async function attachUser(req, res, next) {
  const token = extractAccessToken(req);
  const user = await resolveUserFromToken(token);
  req.user = user;
  res.locals.user = user;
  res.locals.enableDemoSwitcher = config.enableDemoSwitcher;
  res.locals.currentPath = req.path;

  if (user) {
    const unreadCount = await prisma.notification.count({
      where: { employeeId: user.id, isRead: false },
    });
    res.locals.unreadNotifications = unreadCount;
  } else {
    res.locals.unreadNotifications = 0;
  }
  next();
}

function requireAuthApi(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
  }
  next();
}

function requireAuthWeb(req, res, next) {
  if (!req.user) {
    return res.redirect('/login?reason=auth_required');
  }
  next();
}

function requireRoleApi(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
    }
    const roleCode = req.user.role ? req.user.role.roleCode : null;
    if (!allowedRoles.includes(roleCode)) {
      return next(new AppError(`Forbidden: requires role ${allowedRoles.join(' or ')}.`, 403, 'FORBIDDEN'));
    }
    next();
  };
}

function requireRoleWeb(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.redirect('/login?reason=auth_required');
    }
    const roleCode = req.user.role ? req.user.role.roleCode : null;
    if (!allowedRoles.includes(roleCode)) {
      return res.status(403).render('pages/error', {
        title: 'Access Denied',
        statusCode: 403,
        message: `You do not have permission to access this page. Required role: ${allowedRoles.join(', ')}.`,
      });
    }
    next();
  };
}

function getClientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || req.connection?.remoteAddress || '127.0.0.1';
}

function homePathForRole(roleCode) {
  switch (roleCode) {
    case 'HR_ADMIN':
      return '/admin/dashboard';
    case 'MANAGER':
      return '/manager/dashboard';
    case 'FINANCE_AUDITOR':
      return '/finance/budgets';
    default:
      return '/feed';
  }
}

module.exports = {
  attachUser,
  requireAuthApi,
  requireAuthWeb,
  requireRoleApi,
  requireRoleWeb,
  getClientIp,
  homePathForRole,
};
