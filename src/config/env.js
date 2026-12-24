require('dotenv').config();

const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET || 'dev-stanley-access-secret-key-min-32-chars!!',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || 'dev-stanley-refresh-secret-key-min-32-chars!!',
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  encryptionKeyHex:
    process.env.ENCRYPTION_KEY ||
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  enableDemoSwitcher: process.env.ENABLE_DEMO_SWITCHER !== 'false' && process.env.NODE_ENV !== 'production',
  timezone: 'Asia/Kolkata',
};

module.exports = { config };
