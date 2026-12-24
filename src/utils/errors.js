const { prisma } = require('../config/db');

class AppError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

async function applySqlCheckConstraints() {
  // SQLite triggers to enforce non-negative balances & budgets even if bypassed
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER IF NOT EXISTS trg_employees_wallet_non_negative_upd
    BEFORE UPDATE ON employees
    WHEN NEW.wallet_balance_pts < 0
    BEGIN
      SELECT RAISE(ABORT, 'Wallet balance cannot be negative');
    END;
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER IF NOT EXISTS trg_manager_budgets_non_negative_upd
    BEFORE UPDATE ON manager_budgets
    WHEN NEW.remaining_pts < 0 OR NEW.committed_pts < 0 OR NEW.debited_pts < 0
    BEGIN
      SELECT RAISE(ABORT, 'Manager budget bucket cannot be negative');
    END;
  `);
}

module.exports = { AppError, applySqlCheckConstraints };
