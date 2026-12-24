const XLSX = require('xlsx');
const { prisma } = require('../config/db');
const { AppError } = require('../utils/errors');
const { createNomination } = require('./nominationService');

const MAX_BULK_ROWS = 2000;

function generateEmployeeTemplate() {
  const rows = [
    {
      emp_code: 'STN-201',
      full_name: 'Sample Employee',
      email: 'sample201@stanley.com',
      mobile: '9800000201',
      dob: '1995-08-15',
      doj: '2024-04-01',
      department_code: 'ENG',
      location_code: 'BLR',
      grade: 'G3',
      designation: 'Software Engineer',
      manager_emp_code: 'STN-012',
      role_code: 'EMPLOYEE',
    },
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Employees');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function generateNominationTemplate() {
  const rows = [
    {
      award_code: 'AWD-SPOT',
      recipient_emp_code: 'STN-101',
      citation_text: 'Great teamwork delivering the release on time!',
      ai_assisted: 'false',
    },
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Nominations');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function buildErrorWorkbook(errors) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(errors.length ? errors : [{ row: '-', error: 'No errors' }]);
  XLSX.utils.book_append_sheet(wb, ws, 'Errors');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function parseExcelRows(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new AppError('Uploaded Excel file has no sheets.', 422, 'EMPTY_FILE');
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (rows.length === 0) throw new AppError('Uploaded file contains zero rows.', 422, 'EMPTY_ROWS');
  if (rows.length > MAX_BULK_ROWS) {
    throw new AppError(`Maximum ${MAX_BULK_ROWS} rows allowed per upload (got ${rows.length}).`, 422, 'TOO_MANY_ROWS');
  }
  return rows;
}

async function dryRunEmployeeImport(buffer, uploaderId) {
  const rows = parseExcelRows(buffer);
  const depts = await prisma.department.findMany();
  const locs = await prisma.location.findMany();
  const roles = await prisma.rolePermission.findMany();
  const existingEmps = await prisma.employee.findMany({ select: { empCode: true, email: true } });

  const deptMap = new Map(depts.map((d) => [d.code.toUpperCase(), d.id]));
  const locMap = new Map(locs.map((l) => [l.code.toUpperCase(), l.id]));
  const roleMap = new Map(roles.map((r) => [r.roleCode.toUpperCase(), r.id]));
  const empCodes = new Set(existingEmps.map((e) => e.empCode.toUpperCase()));
  const emails = new Set(existingEmps.map((e) => e.email.toLowerCase()));

  const valid = [];
  const errors = [];

  rows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const empCode = String(raw.emp_code || '').trim().toUpperCase();
    const fullName = String(raw.full_name || '').trim();
    const email = String(raw.email || '').trim().toLowerCase();
    const mobile = String(raw.mobile || '').trim() || null;
    const deptCode = String(raw.department_code || 'ENG').trim().toUpperCase();
    const locCode = String(raw.location_code || 'BLR').trim().toUpperCase();
    const roleCode = String(raw.role_code || 'EMPLOYEE').trim().toUpperCase();

    if (!empCode || !fullName || !email || !email.includes('@')) {
      errors.push({ row: rowNum, emp_code: empCode, error: 'emp_code, full_name, and valid email are required' });
      return;
    }
    if (empCodes.has(empCode) || emails.has(email)) {
      errors.push({ row: rowNum, emp_code: empCode, error: 'Duplicate emp_code or email already exists' });
      return;
    }
    if (!deptMap.has(deptCode)) {
      errors.push({ row: rowNum, emp_code: empCode, error: `Unknown department_code: ${deptCode}` });
      return;
    }
    if (!locMap.has(locCode)) {
      errors.push({ row: rowNum, emp_code: empCode, error: `Unknown location_code: ${locCode}` });
      return;
    }
    if (!roleMap.has(roleCode)) {
      errors.push({ row: rowNum, emp_code: empCode, error: `Unknown role_code: ${roleCode}` });
      return;
    }

    empCodes.add(empCode);
    emails.add(email);
    valid.push({
      empCode,
      fullName,
      email,
      mobile,
      dob: String(raw.dob || '').trim() || null,
      doj: String(raw.doj || '').trim() || null,
      departmentId: deptMap.get(deptCode),
      locationId: locMap.get(locCode),
      grade: String(raw.grade || 'G3').trim(),
      designation: String(raw.designation || 'Associate').trim(),
      managerEmpCode: String(raw.manager_emp_code || '').trim().toUpperCase() || null,
      roleId: roleMap.get(roleCode),
    });
  });

  const batch = await prisma.bulkImportBatch.create({
    data: {
      batchType: 'EMPLOYEES',
      uploadedBy: uploaderId,
      status: 'DRY_RUN',
      payloadJson: JSON.stringify(valid),
      errorsJson: JSON.stringify(errors),
      validCount: valid.length,
      errorCount: errors.length,
    },
  });

  return { batch, valid, errors };
}

async function commitEmployeeImport(batchId) {
  const batch = await prisma.bulkImportBatch.findUnique({ where: { id: batchId } });
  if (!batch || batch.batchType !== 'EMPLOYEES') throw new AppError('Batch not found.', 404, 'BATCH_NOT_FOUND');
  if (batch.status === 'COMMITTED') throw new AppError('Batch already committed.', 422, 'ALREADY_COMMITTED');

  const valid = JSON.parse(batch.payloadJson || '[]');
  const managers = await prisma.employee.findMany({ select: { id: true, empCode: true } });
  const mgrMap = new Map(managers.map((m) => [m.empCode.toUpperCase(), m.id]));

  let createdCount = 0;
  await prisma.$transaction(async (tx) => {
    for (const row of valid) {
      await tx.employee.create({
        data: {
          empCode: row.empCode,
          fullName: row.fullName,
          email: row.email,
          mobile: row.mobile,
          dob: row.dob,
          doj: row.doj,
          departmentId: row.departmentId,
          locationId: row.locationId,
          grade: row.grade,
          designation: row.designation,
          managerId: row.managerEmpCode ? mgrMap.get(row.managerEmpCode) || null : null,
          roleId: row.roleId,
          status: 'ACTIVE',
          ssoSubjectId: `mock-sso-${row.email}`,
        },
      });
      createdCount += 1;
    }
    await tx.bulkImportBatch.update({ where: { id: batch.id }, data: { status: 'COMMITTED' } });
  });

  return { batchId: batch.id, createdCount };
}

async function dryRunNominationImport(buffer, uploaderId) {
  const rows = parseExcelRows(buffer);
  const awards = await prisma.awardMaster.findMany({ where: { isActive: true } });
  const employees = await prisma.employee.findMany({ where: { status: 'ACTIVE' } });

  const awardMap = new Map(awards.map((a) => [a.awardCode.toUpperCase(), a]));
  const empMap = new Map(employees.map((e) => [e.empCode.toUpperCase(), e]));

  const valid = [];
  const errors = [];

  rows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const awardCode = String(raw.award_code || '').trim().toUpperCase();
    const recCode = String(raw.recipient_emp_code || '').trim().toUpperCase();
    const citation = String(raw.citation_text || '').trim();
    const aiAssisted = String(raw.ai_assisted || 'false').toLowerCase() === 'true';

    const award = awardMap.get(awardCode);
    const emp = empMap.get(recCode);

    if (!award) {
      errors.push({ row: rowNum, award_code: awardCode, recipient_emp_code: recCode, error: `Unknown/inactive award_code: ${awardCode}` });
      return;
    }
    if (!emp) {
      errors.push({ row: rowNum, award_code: awardCode, recipient_emp_code: recCode, error: `Unknown/inactive recipient_emp_code: ${recCode}` });
      return;
    }
    if (emp.id === uploaderId) {
      errors.push({ row: rowNum, award_code: awardCode, recipient_emp_code: recCode, error: 'Self-nomination is blocked' });
      return;
    }
    if (citation.length < 5) {
      errors.push({ row: rowNum, award_code: awardCode, recipient_emp_code: recCode, error: 'citation_text must be at least 5 characters' });
      return;
    }

    valid.push({
      awardId: award.id,
      awardCode,
      awardTitle: award.title,
      pointsValue: award.pointsValue,
      recipientId: emp.id,
      recipientCode: recCode,
      recipientName: emp.fullName,
      citationText: citation,
      aiAssisted,
    });
  });

  const batch = await prisma.bulkImportBatch.create({
    data: {
      batchType: 'NOMINATIONS',
      uploadedBy: uploaderId,
      status: 'DRY_RUN',
      payloadJson: JSON.stringify(valid),
      errorsJson: JSON.stringify(errors),
      validCount: valid.length,
      errorCount: errors.length,
    },
  });

  return { batch, valid, errors };
}

async function commitNominationImport(batchId, nominator, ipAddress = null) {
  const batch = await prisma.bulkImportBatch.findUnique({ where: { id: batchId } });
  if (!batch || batch.batchType !== 'NOMINATIONS') throw new AppError('Batch not found.', 404, 'BATCH_NOT_FOUND');
  if (batch.status === 'COMMITTED') throw new AppError('Batch already committed.', 422, 'ALREADY_COMMITTED');

  const valid = JSON.parse(batch.payloadJson || '[]');
  const results = [];
  const failures = [];

  for (let i = 0; i < valid.length; i++) {
    const row = valid[i];
    try {
      const nom = await createNomination({
        nominator,
        awardId: row.awardId,
        recipientIds: [row.recipientId],
        citationText: row.citationText,
        aiAssisted: row.aiAssisted,
        batchId: batch.id,
        idempotencyKey: `bulk-${batch.id}-${i}`,
        ipAddress,
      });
      results.push({ id: nom.id, recipient: row.recipientName, status: nom.status });
    } catch (err) {
      failures.push({ recipient: row.recipientName, error: err.message });
    }
  }

  await prisma.bulkImportBatch.update({ where: { id: batch.id }, data: { status: 'COMMITTED' } });
  return { batchId: batch.id, submittedCount: results.length, failedCount: failures.length, results, failures };
}

module.exports = {
  generateEmployeeTemplate,
  generateNominationTemplate,
  buildErrorWorkbook,
  dryRunEmployeeImport,
  commitEmployeeImport,
  dryRunNominationImport,
  commitNominationImport,
};
