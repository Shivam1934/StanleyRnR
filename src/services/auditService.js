const { prisma } = require('../config/db');

async function logAudit({
  actorId = null,
  actorRole = null,
  ipAddress = null,
  module,
  action,
  entityId = null,
  oldValue = null,
  newValue = null,
}, tx = prisma) {
  return tx.auditLog.create({
    data: {
      actorId,
      actorRole,
      ipAddress,
      module,
      action,
      entityId: entityId ? String(entityId) : null,
      oldValueJson: oldValue !== null ? JSON.stringify(oldValue) : null,
      newValueJson: newValue !== null ? JSON.stringify(newValue) : null,
    },
  });
}

module.exports = { logAudit };
