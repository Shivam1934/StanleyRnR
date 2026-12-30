const jwt = require('jsonwebtoken');
const { prisma } = require('../config/db');
const { config } = require('../config/env');
const { AppError } = require('../utils/errors');

const { getTranslator } = require('../utils/i18n');
const { HI_VALUES, translateValue } = require('../utils/i18nValues');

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

  // Language switcher (Point #13) — persist query param & support both cookie names
  const langQuery = req.query.lang;
  const langCookie = (req.cookies && req.cookies.stanley_lang) || (req.cookies && req.cookies.lang) || 'en-US';
  const finalLang = langQuery || langCookie;
  const i18n = getTranslator(finalLang);
  if (langQuery) {
    res.cookie('stanley_lang', i18n.lang, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
    res.cookie('lang', i18n.lang, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
  }
  res.locals.lang = i18n.lang;
  res.locals.t = i18n.t;
  res.locals.tVal = (v) => translateValue(v, i18n.lang);
  res.locals.i18nValues = i18n.lang === 'hi' ? HI_VALUES : {};
  res.locals.translations = i18n.dict;
  res.locals.formatDate = i18n.formatDate;
  res.locals.languages = i18n.languages;

  // HR Admin View Switcher (Point #27): ADMIN vs EMPLOYEE
  const viewModeCookie = req.cookies && req.cookies.stanley_view_mode;
  const isHrAdmin = user && user.role && user.role.roleCode === 'HR_ADMIN';
  res.locals.viewMode = isHrAdmin ? (viewModeCookie === 'EMPLOYEE' ? 'EMPLOYEE' : 'ADMIN') : 'EMPLOYEE';

  if (user) {
    const [unreadCount, cartAgg] = await Promise.all([
      prisma.notification.count({ where: { employeeId: user.id, isRead: false } }),
      prisma.cartItem.aggregate({ where: { employeeId: user.id }, _sum: { quantity: true } }).catch(() => ({ _sum: { quantity: 0 } })),
    ]);
    res.locals.unreadNotifications = unreadCount;
    res.locals.cartCount = (cartAgg && cartAgg._sum && cartAgg._sum.quantity) || 0;
  } else {
    res.locals.unreadNotifications = 0;
    res.locals.cartCount = 0;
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
      return '/admin/dashboard';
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
