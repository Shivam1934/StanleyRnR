const { prisma } = require('../config/db');

const DEFAULT_POLICIES = {
  point_to_inr_ratio: 1,
  self_kudos_blocked: true,
  peer_monthly_cap_pts: 500,
  leaver_policy: 'FORFEIT', // FORFEIT, ENCASH, TRANSFER
  wallet_expiry_days: 365,
  carry_forward_pct: 50,
  tax_exempt_limit_inr: 5000,
  milestone_birthday_pts: 500,
  milestone_anniversary_pts_per_year: 500,
  level_silver_pts: 2000,
  level_gold_pts: 5000,
  level_platinum_pts: 10000,
  streak_bonus_threshold: 3,
  vendor_escrow_alert_inr: 100000,
};

async function getPolicies() {
  const rows = await prisma.policyConfig.findMany();
  const merged = { ...DEFAULT_POLICIES };
  for (const r of rows) {
    try {
      merged[r.configKey] = JSON.parse(r.configValueJson);
    } catch {
      merged[r.configKey] = r.configValueJson;
    }
  }
  return merged;
}

async function getPolicy(key) {
  const policies = await getPolicies();
  return policies[key] !== undefined ? policies[key] : DEFAULT_POLICIES[key];
}

async function updatePolicies(updates, actorId) {
  const results = {};
  for (const [key, value] of Object.entries(updates)) {
    if (!(key in DEFAULT_POLICIES)) continue;
    await prisma.policyConfig.upsert({
      where: { configKey: key },
      update: { configValueJson: JSON.stringify(value), updatedBy: actorId || null },
      create: { configKey: key, configValueJson: JSON.stringify(value), updatedBy: actorId || null },
    });
    results[key] = value;
  }
  return getPolicies();
}

module.exports = { DEFAULT_POLICIES, getPolicies, getPolicy, updatePolicies };
