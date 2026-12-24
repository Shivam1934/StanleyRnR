const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { prisma } = require('../config/db');
const { config } = require('../config/env');
const { sha256 } = require('../utils/crypto');
const { AppError } = require('../utils/errors');
const { ssoProvider, otpProvider } = require('./mockIntegrations');
const { logAudit } = require('./auditService');

function signAccessToken(employee) {
  return jwt.sign(
    {
      sub: employee.id,
      empCode: employee.empCode,
      role: employee.role.roleCode,
      ver: employee.tokenVersion,
    },
    config.jwtAccessSecret,
    { expiresIn: config.jwtAccessExpiresIn }
  );
}

async function issueTokens(employee) {
  const accessToken = signAccessToken(employee);
  const rawRefresh = crypto.randomBytes(40).toString('hex');
  const tokenHash = sha256(rawRefresh);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await prisma.refreshToken.create({
    data: {
      employeeId: employee.id,
      tokenHash,
      expiresAt,
    },
  });

  return { accessToken, refreshToken: rawRefresh, expiresAt };
}

async function loginWithSso(email, ipAddress = null) {
  const result = ssoProvider.verifyAssertion(String(email || '').trim().toLowerCase());
  if (!result.verified) {
    throw new AppError('SSO verification failed.', 401, 'SSO_FAILED');
  }

  const employee = await prisma.employee.findUnique({
    where: { email: result.email },
    include: { role: true, department: true },
  });

  if (!employee || employee.status !== 'ACTIVE') {
    throw new AppError('Active employee account not found for this email.', 401, 'ACCOUNT_INACTIVE');
  }

  const tokens = await issueTokens(employee);
  await logAudit({
    actorId: employee.id,
    actorRole: employee.role.roleCode,
    ipAddress,
    module: 'AUTH',
    action: 'LOGIN_SSO',
    entityId: employee.id,
  });

  return { employee, ...tokens };
}

async function sendOtp(mobile) {
  const clean = String(mobile || '').trim();
  const employee = await prisma.employee.findFirst({
    where: { mobile: clean, status: 'ACTIVE' },
    select: { id: true, fullName: true, mobile: true },
  });
  if (!employee) {
    throw new AppError('No active employee found for this mobile number.', 404, 'MOBILE_NOT_FOUND');
  }
  return otpProvider.sendOtp(clean);
}

async function verifyOtpAndLogin(mobile, otp, ipAddress = null) {
  if (!otpProvider.verifyOtp(otp)) {
    throw new AppError('Invalid OTP. Use 123456 for demo mode.', 401, 'INVALID_OTP');
  }
  const clean = String(mobile || '').trim();
  const employee = await prisma.employee.findFirst({
    where: { mobile: clean, status: 'ACTIVE' },
    include: { role: true, department: true },
  });
  if (!employee) {
    throw new AppError('Active employee account not found.', 401, 'ACCOUNT_INACTIVE');
  }
  const tokens = await issueTokens(employee);
  await logAudit({
    actorId: employee.id,
    actorRole: employee.role.roleCode,
    ipAddress,
    module: 'AUTH',
    action: 'LOGIN_OTP',
    entityId: employee.id,
  });
  return { employee, ...tokens };
}

async function refreshAccessToken(rawRefreshToken) {
  if (!rawRefreshToken) {
    throw new AppError('Refresh token missing.', 401, 'NO_REFRESH_TOKEN');
  }
  const tokenHash = sha256(rawRefreshToken);
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { employee: { include: { role: true, department: true } } },
  });
  if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
    throw new AppError('Refresh token invalid or expired.', 401, 'INVALID_REFRESH_TOKEN');
  }
  if (!stored.employee || stored.employee.status !== 'ACTIVE') {
    throw new AppError('Account is no longer active.', 401, 'ACCOUNT_INACTIVE');
  }

  // Rotate refresh token
  await prisma.refreshToken.update({
    where: { id: stored.id },
    data: { revokedAt: new Date() },
  });

  const tokens = await issueTokens(stored.employee);
  return { employee: stored.employee, ...tokens };
}

async function revokeRefreshToken(rawRefreshToken) {
  if (!rawRefreshToken) return;
  const tokenHash = sha256(rawRefreshToken);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

module.exports = {
  signAccessToken,
  loginWithSso,
  sendOtp,
  verifyOtpAndLogin,
  refreshAccessToken,
  revokeRefreshToken,
};
