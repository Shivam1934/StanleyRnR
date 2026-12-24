const crypto = require('crypto');

/**
 * Mock Integrations behind clean interfaces so real providers can be swapped in production.
 */

const ssoProvider = {
  verifyAssertion(email) {
    // Mock Entra ID / SAML / Google / Okta assertion verification
    return { verified: true, email, subjectId: `mock-sso-${email}` };
  },
};

const otpProvider = {
  DEMO_OTP: '123456',
  async sendOtp(mobile) {
    return { sent: true, mobile, provider: 'MOCK_SMS_OTP', demoOtpHint: '123456' };
  },
  verifyOtp(code) {
    return String(code).trim() === this.DEMO_OTP;
  },
};

const aiCoWriterProvider = {
  async rewriteCitation({ text, valueTag = 'Excellence' }) {
    const clean = String(text || '').trim();
    if (!clean) {
      return {
        rewritten: `Thank you for demonstrating outstanding ${valueTag} and inspiring the team with your commitment and positive impact.`,
        provider: 'MOCK_AI_COWRITER',
      };
    }
    const capitalized = clean.charAt(0).toUpperCase() + clean.slice(1).replace(/\.$/, '');
    return {
      rewritten: `${capitalized}. This exemplifies Stanley's core value of ${valueTag} — raising the bar for quality, ownership, and collaboration across the team.`,
      provider: 'MOCK_AI_COWRITER',
      note: 'Human review required before submitting.',
    };
  },
};

const voucherVendorProvider = {
  async issueVoucher(vendor, { sku, brandName, inrValue }) {
    if (!vendor || !vendor.isActive) {
      const err = new Error(`Vendor ${vendor ? vendor.code : 'UNKNOWN'} is inactive`);
      err.status = 503;
      throw err;
    }
    if (vendor.simulateFailure) {
      const err = new Error(`Vendor ${vendor.name} returned HTTP 500 (Simulated Outage)`);
      err.status = 500;
      throw err;
    }
    const code = `${brandName.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4)}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;
    const pin = String(crypto.randomInt(100000, 999999));
    return {
      vendorRef: `${vendor.code}-${Date.now()}-${crypto.randomInt(100, 999)}`,
      voucherCode: code,
      voucherPin: pin,
      sku,
      inrValue,
    };
  },
};

const notifierProvider = {
  async send({ channel = 'EMAIL', to, subject, body }) {
    // Mock dispatch to Email / Teams / Slack / WhatsApp
    return { dispatched: true, channel, to, subject, preview: String(body).slice(0, 80) };
  },
};

module.exports = {
  ssoProvider,
  otpProvider,
  aiCoWriterProvider,
  voucherVendorProvider,
  notifierProvider,
};
