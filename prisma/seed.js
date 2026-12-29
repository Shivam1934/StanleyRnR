const { prisma } = require('../src/config/db');
const { applySqlCheckConstraints } = require('../src/utils/errors');
const { getIstDateString, getFiscalYearCode } = require('../src/utils/dates');
const { postWalletTransaction } = require('../src/services/ledgerService');
const { allocateToManager } = require('../src/services/budgetService');
const { DEFAULT_POLICIES } = require('../src/services/policyService');
const { logAudit } = require('../src/services/auditService');

async function main() {
  console.log('Seeding Stanley RnR database...');
  await applySqlCheckConstraints();

  const today = getIstDateString(); // YYYY-MM-DD
  const mmdd = today.slice(5);
  const currentYear = parseInt(today.slice(0, 4), 10);
  const fy = getFiscalYearCode();

  // 1. Roles & Permissions
  const roleDefs = [
    {
      roleCode: 'HR_ADMIN',
      roleName: 'HR / Super Admin',
      permissions: {
        pages: ['*'],
        api: ['*'],
        canManageEmployees: true,
        canManageBudgets: true,
        canManageAwards: true,
        canManagePolicies: true,
        canManageVendors: true,
        canRunCron: true,
        canApprove: true,
        canExport: true,
      },
    },
    {
      roleCode: 'MANAGER',
      roleName: 'Manager (L1–Ln)',
      permissions: {
        pages: ['COM', 'MGR', 'EMP'],
        api: ['nominations', 'budgets:read', 'approvals', 'feed', 'kudos', 'rewards', 'surveys', 'gamification', 'ai'],
        canNominate: true,
        canApprove: true,
        canExport: true,
      },
    },
    {
      roleCode: 'EMPLOYEE',
      roleName: 'Employee',
      permissions: {
        pages: ['COM', 'EMP'],
        api: ['feed', 'kudos', 'rewards', 'surveys', 'gamification', 'ai'],
        canGiveKudos: true,
        canRedeem: true,
      },
    },
    {
      roleCode: 'FINANCE_AUDITOR',
      roleName: 'Finance / Auditor',
      permissions: {
        pages: ['COM', 'FIN'],
        api: ['finance', 'audit:read', 'reports:read', 'budgets:read'],
        readOnly: true,
        canExport: true,
      },
    },
  ];

  const roles = {};
  for (const r of roleDefs) {
    roles[r.roleCode] = await prisma.rolePermission.upsert({
      where: { roleCode: r.roleCode },
      update: { roleName: r.roleName, permissionsJson: JSON.stringify(r.permissions) },
      create: { roleCode: r.roleCode, roleName: r.roleName, permissionsJson: JSON.stringify(r.permissions) },
    });
  }

  // 2. Departments & Locations
  const deptDefs = [
    { code: 'ENG', name: 'Engineering' },
    { code: 'SALES', name: 'Sales & Commercial' },
    { code: 'OPS', name: 'Manufacturing & Ops' },
    { code: 'FINHR', name: 'Finance & HR' },
  ];
  const depts = {};
  for (const d of deptDefs) {
    depts[d.code] = await prisma.department.upsert({
      where: { code: d.code },
      update: { name: d.name },
      create: d,
    });
  }

  const locDefs = [
    { code: 'BLR', name: 'Bengaluru HQ', city: 'Bengaluru' },
    { code: 'BOM', name: 'Mumbai Office', city: 'Mumbai' },
    { code: 'DEL', name: 'Delhi NCR Hub', city: 'Gurugram' },
  ];
  const locs = {};
  for (const l of locDefs) {
    locs[l.code] = await prisma.location.upsert({
      where: { code: l.code },
      update: { name: l.name, city: l.city },
      create: l,
    });
  }

  // 3. Policies
  for (const [key, val] of Object.entries(DEFAULT_POLICIES)) {
    await prisma.policyConfig.upsert({
      where: { configKey: key },
      update: { configValueJson: JSON.stringify(val) },
      create: { configKey: key, configValueJson: JSON.stringify(val), updatedBy: 'SEED' },
    });
  }

  // Helper to upsert employee
  async function upsertEmp(data) {
    return prisma.employee.upsert({
      where: { empCode: data.empCode },
      update: {
        fullName: data.fullName,
        email: data.email,
        mobile: data.mobile,
        dob: data.dob,
        doj: data.doj,
        departmentId: data.departmentId,
        locationId: data.locationId,
        grade: data.grade,
        designation: data.designation,
        managerId: data.managerId || null,
        status: data.status || 'ACTIVE',
        roleId: data.roleId,
        ssoSubjectId: `mock-sso-${data.email}`,
      },
      create: {
        empCode: data.empCode,
        fullName: data.fullName,
        email: data.email,
        mobile: data.mobile,
        dob: data.dob,
        doj: data.doj,
        departmentId: data.departmentId,
        locationId: data.locationId,
        grade: data.grade,
        designation: data.designation,
        managerId: data.managerId || null,
        status: data.status || 'ACTIVE',
        roleId: data.roleId,
        ssoSubjectId: `mock-sso-${data.email}`,
      },
    });
  }

  // 4. Key Personas & 3-level Manager Hierarchy
  const hrAdmin = await upsertEmp({
    empCode: 'STN-001',
    fullName: 'Priya Menon',
    email: 'hr@stanley.com',
    mobile: '9800000001',
    dob: '1988-05-14',
    doj: '2019-06-01',
    departmentId: depts.FINHR.id,
    locationId: locs.BLR.id,
    grade: 'G7',
    designation: 'VP - Human Resources',
    roleId: roles.HR_ADMIN.id,
  });

  const financeUser = await upsertEmp({
    empCode: 'STN-002',
    fullName: 'Arvind Krishnan',
    email: 'finance@stanley.com',
    mobile: '9800000002',
    dob: '1984-11-20',
    doj: '2020-02-15',
    departmentId: depts.FINHR.id,
    locationId: locs.BLR.id,
    grade: 'G6',
    designation: 'Head of Finance & Audit',
    roleId: roles.FINANCE_AUDITOR.id,
  });

  const vp = await upsertEmp({
    empCode: 'STN-010',
    fullName: 'Rajesh Nair',
    email: 'vp@stanley.com',
    mobile: '9800000010',
    dob: '1979-08-03',
    doj: '2017-04-01',
    departmentId: depts.ENG.id,
    locationId: locs.BLR.id,
    grade: 'G8',
    designation: 'VP Engineering',
    roleId: roles.MANAGER.id,
  });

  const director = await upsertEmp({
    empCode: 'STN-011',
    fullName: 'Meera Iyer',
    email: 'dir@stanley.com',
    mobile: '9800000011',
    dob: '1985-03-19',
    doj: `${currentYear - 4}-${mmdd}`, // Anniversary today!
    departmentId: depts.ENG.id,
    locationId: locs.BLR.id,
    grade: 'G7',
    designation: 'Director',
    managerId: vp.id,
    roleId: roles.MANAGER.id,
  });

  const mgr1 = await upsertEmp({
    empCode: 'STN-012',
    fullName: 'Vikram Deshmukh',
    email: 'mgr1@stanley.com',
    mobile: '9800000012',
    dob: '1989-07-22',
    doj: '2021-01-10',
    departmentId: depts.ENG.id,
    locationId: locs.BLR.id,
    grade: 'G6',
    designation: 'Engineering Manager',
    managerId: director.id,
    roleId: roles.MANAGER.id,
  });

  const mgr2 = await upsertEmp({
    empCode: 'STN-013',
    fullName: 'Sneha Kulkarni',
    email: 'mgr2@stanley.com',
    mobile: '9800000013',
    dob: '1990-09-12',
    doj: '2020-08-18',
    departmentId: depts.SALES.id,
    locationId: locs.BOM.id,
    grade: 'G6',
    designation: 'Regional Sales Manager',
    managerId: director.id,
    roleId: roles.MANAGER.id,
  });

  // 5. 20 Employees across 4 Departments (some with DOB or DOJ today)
  const empData = [
    ['STN-101', 'Aarav Sharma', 'employee@stanley.com', '9800000101', `1994-${mmdd}`, '2022-03-15', 'ENG', 'BLR', 'G4', 'Senior Engineer', mgr1.id],
    ['STN-102', 'Ananya Verma', 'ananya@stanley.com', '9800000102', '1995-02-11', `${currentYear - 3}-${mmdd}`, 'ENG', 'BLR', 'G3', 'Software Engineer', mgr1.id],
    ['STN-103', 'Rohan Gupta', 'rohan@stanley.com', '9800000103', '1992-06-25', '2021-09-01', 'ENG', 'BLR', 'G4', 'QA Lead', mgr1.id],
    ['STN-104', 'Kavya Reddy', 'kavya@stanley.com', '9800000104', '1996-10-08', '2023-01-12', 'ENG', 'BLR', 'G3', 'Frontend Engineer', mgr1.id],
    ['STN-105', 'Siddharth Joshi', 'siddharth@stanley.com', '9800000105', '1993-04-30', '2020-11-05', 'ENG', 'DEL', 'G4', 'DevOps Engineer', mgr1.id],
    ['STN-106', 'Neha Kapoor', 'neha@stanley.com', '9800000106', '1991-01-19', '2022-07-01', 'SALES', 'BOM', 'G4', 'Account Executive', mgr2.id],
    ['STN-107', 'Karan Malhotra', 'karan@stanley.com', '9800000107', `1993-${mmdd}`, '2023-04-10', 'SALES', 'BOM', 'G3', 'Sales Associate', mgr2.id],
    ['STN-108', 'Pooja Bhatia', 'pooja@stanley.com', '9800000108', '1990-12-03', '2019-10-21', 'SALES', 'DEL', 'G5', 'Key Account Manager', mgr2.id],
    ['STN-109', 'Aditya Rao', 'aditya@stanley.com', '9800000109', '1994-07-17', '2021-05-14', 'SALES', 'BOM', 'G3', 'Inside Sales Rep', mgr2.id],
    ['STN-110', 'Divya Pillai', 'divya@stanley.com', '9800000110', '1992-09-28', `${currentYear - 2}-${mmdd}`, 'SALES', 'DEL', 'G4', 'Channel Partner Lead', mgr2.id],
    ['STN-111', 'Manish Patel', 'manish@stanley.com', '9800000111', '1988-03-07', '2018-11-19', 'OPS', 'BLR', 'G4', 'Plant Supervisor', director.id],
    ['STN-112', 'Ritu Chatterjee', 'ritu@stanley.com', '9800000112', '1993-08-22', '2022-02-01', 'OPS', 'BOM', 'G3', 'Quality Inspector', director.id],
    ['STN-113', 'Suresh Gowda', 'suresh@stanley.com', '9800000113', '1987-05-05', '2019-03-11', 'OPS', 'BLR', 'G4', 'Production Planner', director.id],
    ['STN-114', 'Nisha Agarwal', 'nisha@stanley.com', '9800000114', '1995-11-15', '2023-06-20', 'OPS', 'DEL', 'G3', 'Supply Chain Analyst', director.id],
    ['STN-115', 'Deepak Tiwari', 'deepak@stanley.com', '9800000115', '1990-04-02', '2021-08-09', 'OPS', 'BLR', 'G4', 'Safety Coordinator', director.id],
    ['STN-116', 'Swati Saxena', 'swati@stanley.com', '9800000116', '1994-12-27', '2022-10-03', 'FINHR', 'BLR', 'G3', 'HR Business Partner', hrAdmin.id],
    ['STN-117', 'Nikhil Jain', 'nikhil@stanley.com', '9800000117', '1991-06-14', '2020-07-22', 'FINHR', 'BOM', 'G4', 'Senior Accountant', financeUser.id],
    ['STN-118', 'Tanvi Mehta', 'tanvi@stanley.com', '9800000118', '1996-03-29', '2023-09-04', 'FINHR', 'DEL', 'G3', 'Payroll Specialist', financeUser.id],
    ['STN-119', 'Gaurav Sinha', 'gaurav@stanley.com', '9800000119', '1989-10-16', '2021-12-01', 'FINHR', 'BLR', 'G4', 'Compliance Analyst', financeUser.id],
    ['STN-120', 'Shreya Banerjee', 'shreya@stanley.com', '9800000120', '1997-01-24', '2024-02-12', 'FINHR', 'BLR', 'G3', 'Talent Acquisition', hrAdmin.id],
  ];

  const employees = [];
  for (const [code, name, email, mobile, dob, doj, dept, loc, grade, desig, mgrId] of empData) {
    const e = await upsertEmp({
      empCode: code,
      fullName: name,
      email,
      mobile,
      dob,
      doj,
      departmentId: depts[dept].id,
      locationId: locs[loc].id,
      grade,
      designation: desig,
      managerId: mgrId,
      roleId: roles.EMPLOYEE.id,
    });
    employees.push(e);
  }

  // Seed starting wallet points via append-only ledger (idempotent)
  await prisma.$transaction(async (tx) => {
    const seedWallets = [
      [employees[0].id, 6500], // Aarav (demo employee)
      [employees[1].id, 4200],
      [employees[2].id, 3800],
      [employees[5].id, 5100],
      [mgr1.id, 3500],
      [mgr2.id, 4000],
      [director.id, 5000],
      [hrAdmin.id, 2500],
    ];
    for (const [empId, pts] of seedWallets) {
      await postWalletTransaction(tx, {
        employeeId: empId,
        idempotencyKey: `seed-opening-${empId}`,
        txType: 'ADMIN_ADJUST',
        ptsDelta: pts,
        referenceType: 'SEED',
        referenceId: 'OPENING_BALANCE',
        description: 'Opening demo wallet balance',
        createdBy: 'SEED',
        fyCode: fy,
      });
    }
  });

  // 6. Program Budget & Manager Allocations
  let programBudget = await prisma.programBudget.findFirst({ where: { fiscalYear: fy } });
  if (!programBudget) {
    programBudget = await prisma.programBudget.create({
      data: {
        name: `Stanley Annual RnR Pool (${fy})`,
        fiscalYear: fy,
        totalAmountPts: 500000,
        allocatedPts: 0,
        remainingUnallocatedPts: 500000,
        status: 'ACTIVE',
        alertThresholdPct: 80,
      },
    });
  }

  await prisma.$transaction(async (tx) => {
    await allocateToManager(tx, {
      programBudgetId: programBudget.id,
      managerId: vp.id,
      amountPts: 100000,
      idempotencyKey: `seed-alloc-${programBudget.id}-${vp.id}`,
      createdBy: hrAdmin.id,
      note: 'Initial FY allocation (VP)',
    });
    await allocateToManager(tx, {
      programBudgetId: programBudget.id,
      managerId: director.id,
      amountPts: 80000,
      idempotencyKey: `seed-alloc-${programBudget.id}-${director.id}`,
      createdBy: hrAdmin.id,
      note: 'Initial FY allocation (Director)',
    });
    await allocateToManager(tx, {
      programBudgetId: programBudget.id,
      managerId: mgr1.id,
      amountPts: 50000,
      idempotencyKey: `seed-alloc-${programBudget.id}-${mgr1.id}`,
      createdBy: hrAdmin.id,
      note: 'Initial FY allocation (ENG Manager)',
    });
    await allocateToManager(tx, {
      programBudgetId: programBudget.id,
      managerId: mgr2.id,
      amountPts: 45000,
      idempotencyKey: `seed-alloc-${programBudget.id}-${mgr2.id}`,
      createdBy: hrAdmin.id,
      note: 'Initial FY allocation (SALES Manager)',
    });
  });

  // 7. Awards Master
  const awardDefs = [
    {
      awardCode: 'AWD-SPOT',
      title: 'Instant Spot Award',
      description: 'Quick recognition for going above and beyond on a deliverable.',
      category: 'MONETARY',
      cadence: 'ADHOC',
      scope: 'INDIVIDUAL',
      pointsValue: 500,
      approvalRequired: false,
      approverType: null,
      valueTag: 'Ownership',
      imagePath: '/assets/awards/awd-spot.svg',
    },
    {
      awardCode: 'AWD-STAR',
      title: 'Star of the Month',
      description: 'Exceptional monthly contribution requiring L2 Manager approval.',
      category: 'MONETARY',
      cadence: 'MONTHLY',
      scope: 'INDIVIDUAL',
      pointsValue: 2000,
      approvalRequired: true,
      approverType: 'L2_MANAGER',
      valueTag: 'Excellence',
      imagePath: '/assets/awards/awd-star.svg',
    },
    {
      awardCode: 'AWD-TEAM',
      title: 'Team Excellence Award',
      description: 'Celebrates cross-functional teams delivering high-impact outcomes.',
      category: 'MONETARY',
      cadence: 'QUARTERLY',
      scope: 'TEAM',
      pointsValue: 1000,
      approvalRequired: true,
      approverType: 'L2_MANAGER',
      valueTag: 'Teamwork',
      imagePath: '/assets/awards/awd-team.svg',
    },
    {
      awardCode: 'AWD-INNOV',
      title: 'Innovation Champion',
      description: 'Recognizes breakthrough ideas and process improvements.',
      category: 'MONETARY',
      cadence: 'QUARTERLY',
      scope: 'INDIVIDUAL',
      pointsValue: 3000,
      approvalRequired: true,
      approverType: 'HR_ADMIN',
      valueTag: 'Innovation',
      imagePath: '/assets/awards/awd-innov.svg',
    },
    {
      awardCode: 'AWD-PAT',
      title: 'Pat on the Back',
      description: 'Non-monetary appreciation badge for everyday teamwork.',
      category: 'NON_MONETARY',
      cadence: 'ADHOC',
      scope: 'INDIVIDUAL',
      pointsValue: 0,
      approvalRequired: false,
      approverType: null,
      valueTag: 'Customer First',
      imagePath: '/assets/awards/awd-pat.svg',
    },
  ];
  for (const a of awardDefs) {
    await prisma.awardMaster.upsert({
      where: { awardCode: a.awardCode },
      update: a,
      create: a,
    });
  }

  // 8. Company Values, Badges & Challenges
  const valueDefs = [
    { code: 'EXCELLENCE', name: 'Excellence', description: 'Strive for the highest craft and quality.', colorHex: '#0f766e' },
    { code: 'OWNERSHIP', name: 'Ownership', description: 'Think like an owner and deliver reliably.', colorHex: '#1d4ed8' },
    { code: 'TEAMWORK', name: 'Teamwork', description: 'Win together across functions and locations.', colorHex: '#7c3aed' },
    { code: 'INNOVATION', name: 'Innovation', description: 'Simplify, automate, and invent better ways.', colorHex: '#d97706' },
    { code: 'CUSTOMER', name: 'Customer First', description: 'Put customers at the center of every decision.', colorHex: '#be123c' },
  ];
  for (const v of valueDefs) {
    await prisma.companyValue.upsert({ where: { code: v.code }, update: v, create: v });
  }

  const badgeDefs = [
    { code: 'BDG-FIRST', name: 'First Recognition', icon: '🌟', criteria: 'Receive your first award or kudos', minPoints: 100 },
    { code: 'BDG-COLLAB', name: 'Super Collaborator', icon: '🤝', criteria: 'Give 5 peer kudos', minPoints: 500 },
    { code: 'BDG-RISING', name: 'Rising Star', icon: '🚀', criteria: 'Earn 2,000 lifetime points', minPoints: 2000 },
    { code: 'BDG-CHAMP', name: 'Stanley Champion', icon: '🏆', criteria: 'Earn 5,000 lifetime points', minPoints: 5000 },
    { code: 'BDG-STREAK', name: 'Consistency Pro', icon: '🔥', criteria: 'Maintain a 3x recognition streak', minPoints: 1000 },
    { code: 'BDG-LEGEND', name: 'Platinum Legend', icon: '💎', criteria: 'Earn 10,000 lifetime points', minPoints: 10000 },
  ];
  const badges = {};
  for (const b of badgeDefs) {
    badges[b.code] = await prisma.badge.upsert({ where: { code: b.code }, update: b, create: b });
  }

  // Award sample badges to demo employee
  for (const code of ['BDG-FIRST', 'BDG-RISING', 'BDG-CHAMP']) {
    await prisma.employeeBadge.upsert({
      where: { employeeId_badgeId: { employeeId: employees[0].id, badgeId: badges[code].id } },
      update: {},
      create: { employeeId: employees[0].id, badgeId: badges[code].id },
    });
  }

  if ((await prisma.challenge.count()) === 0) {
    await prisma.challenge.createMany({
      data: [
        {
          title: 'Q4 Kudos Sprint',
          description: 'Share appreciation with at least 5 peers across departments this quarter.',
          targetPts: 500,
          rewardBadge: 'Super Collaborator',
          startDate: today,
          endDate: `${currentYear + 1}-03-31`,
        },
        {
          title: 'Quality Zero-Defect Quest',
          description: 'Maintain zero production regressions and earn an Excellence award.',
          targetPts: 2000,
          rewardBadge: 'Rising Star',
          startDate: today,
          endDate: `${currentYear + 1}-03-31`,
        },
        {
          title: 'Innovation Month',
          description: 'Submit one process automation or customer delight idea.',
          targetPts: 3000,
          rewardBadge: 'Stanley Champion',
          startDate: today,
          endDate: `${currentYear + 1}-03-31`,
        },
      ],
    });
  }

  // 9. Vendors (2 Aggregators with demo failure switch)
  await prisma.vendor.upsert({
    where: { code: 'VENDOR_PRIMARY' },
    update: { name: 'Qwikcilver Mock (Primary)', priority: 1, isActive: true },
    create: {
      code: 'VENDOR_PRIMARY',
      name: 'Qwikcilver Mock (Primary)',
      priority: 1,
      isActive: true,
      simulateFailure: false,
      escrowBalanceInr: 750000,
      healthStatus: 'HEALTHY',
    },
  });
  await prisma.vendor.upsert({
    where: { code: 'VENDOR_SECONDARY' },
    update: { name: 'Xoxoday Mock (Failover)', priority: 2, isActive: true },
    create: {
      code: 'VENDOR_SECONDARY',
      name: 'Xoxoday Mock (Failover)',
      priority: 2,
      isActive: true,
      simulateFailure: false,
      escrowBalanceInr: 500000,
      healthStatus: 'HEALTHY',
    },
  });

  // 10. 20 Catalogue Items
  const catalogueDefs = [
    ['AMZ-500', 'Amazon Pay', 'Amazon Pay E-Gift Card ₹500', 'Shopping', 'INSTANT_EVOUCHER', 500, 500, false, '🛒'],
    ['AMZ-1000', 'Amazon Pay', 'Amazon Pay E-Gift Card ₹1000', 'Shopping', 'INSTANT_EVOUCHER', 1000, 1000, false, '🛒'],
    ['AMZ-2500', 'Amazon Pay', 'Amazon Pay E-Gift Card ₹2500', 'Shopping', 'INSTANT_EVOUCHER', 2500, 2500, false, '🛍️'],
    ['FLK-500', 'Flipkart', 'Flipkart Gift Voucher ₹500', 'Shopping', 'INSTANT_EVOUCHER', 500, 500, false, '📦'],
    ['FLK-1500', 'Flipkart', 'Flipkart Gift Voucher ₹1500', 'Shopping', 'INSTANT_EVOUCHER', 1500, 1500, false, '📦'],
    ['SWG-300', 'Swiggy', 'Swiggy Food & Instamart ₹300', 'Dining', 'INSTANT_EVOUCHER', 300, 300, false, '🍔'],
    ['SWG-1000', 'Swiggy', 'Swiggy Feast Card ₹1000', 'Dining', 'INSTANT_EVOUCHER', 1000, 1000, false, '🍕'],
    ['ZMT-500', 'Zomato', 'Zomato E-Gift Card ₹500', 'Dining', 'INSTANT_EVOUCHER', 500, 500, false, '🍽️'],
    ['SBX-500', 'Starbucks', 'Starbucks Coffee Card ₹500', 'Dining', 'INSTANT_EVOUCHER', 500, 500, false, '☕'],
    ['BMS-600', 'BookMyShow', 'BookMyShow Movie Pass ₹600', 'Entertainment', 'INSTANT_EVOUCHER', 600, 600, false, '🎬'],
    ['MYN-1000', 'Myntra', 'Myntra Fashion E-Card ₹1000', 'Fashion', 'INSTANT_EVOUCHER', 1000, 1000, false, '👗'],
    ['MYN-2000', 'Myntra', 'Myntra Style Pass ₹2000', 'Fashion', 'INSTANT_EVOUCHER', 2000, 2000, false, '👔'],
    ['CRM-1000', 'Croma', 'Croma Electronics Voucher ₹1000', 'Electronics', 'INSTANT_EVOUCHER', 1000, 1000, false, '🎧'],
    ['CRM-3000', 'Croma', 'Croma Tech Card ₹3000', 'Electronics', 'INSTANT_EVOUCHER', 3000, 3000, false, '💻'],
    ['MMT-2000', 'MakeMyTrip', 'MakeMyTrip Holiday Card ₹2000', 'Travel', 'INSTANT_EVOUCHER', 2000, 2000, false, '✈️'],
    ['MMT-5000', 'MakeMyTrip', 'MakeMyTrip Getaway ₹5000', 'Travel', 'INSTANT_EVOUCHER', 5000, 5000, false, '🏖️'],
    ['UBR-500', 'Uber', 'Uber Ride Credit ₹500', 'Travel', 'INSTANT_EVOUCHER', 500, 500, false, '🚗'],
    ['BIG-1000', 'BigBasket', 'BigBasket Grocery Card ₹1000', 'Groceries', 'INSTANT_EVOUCHER', 1000, 1000, true, '🥦'],
    ['DEC-1500', 'Decathlon', 'Decathlon Sports E-Card ₹1500', 'Wellness', 'INSTANT_EVOUCHER', 1500, 1500, true, '🏃'],
    ['CLF-2500', 'Cult.fit', 'Cult.fit Wellness Pass ₹2500', 'Wellness', 'EXPERIENCE', 2500, 2500, true, '🧘'],
  ];
  for (const [sku, brandName, title, category, deliveryType, denominationInr, pointsRequired, isTaxExempt, imageEmoji] of catalogueDefs) {
    await prisma.catalogueItem.upsert({
      where: { sku },
      update: { brandName, title, category, deliveryType, denominationInr, pointsRequired, isTaxExempt, imageEmoji },
      create: {
        sku,
        brandName,
        title,
        description: `Redeem ${brandName} ${title} instantly with your Stanley RnR points.`,
        category,
        deliveryType,
        denominationInr,
        pointsRequired,
        inStock: true,
        isTaxExempt,
        isActive: true,
        locationTag: 'ALL',
        imageEmoji,
      },
    });
  }

  // 11. Message Templates
  const templates = [
    {
      code: 'DOB_FEED',
      name: 'Birthday Feed Post',
      channel: 'FEED',
      subject: 'Happy Birthday!',
      body: 'Wishing {{name}} a fantastic birthday! May the year ahead bring joy and success. (+{{pts}} pts)',
    },
    {
      code: 'DOJ_FEED',
      name: 'Work Anniversary Feed Post',
      channel: 'FEED',
      subject: 'Happy Work Anniversary!',
      body: 'Congratulations {{name}} on completing {{years}} amazing year(s) at Stanley! (+{{pts}} pts)',
    },
    {
      code: 'DOB_EMAIL',
      name: 'Birthday Email Greeting',
      channel: 'EMAIL',
      subject: 'Happy Birthday from Stanley RnR!',
      body: 'Dear {{name}}, we have credited {{pts}} milestone points to your wallet. Celebrate!',
    },
    {
      code: 'DOJ_WHATSAPP',
      name: 'Anniversary WhatsApp Greeting',
      channel: 'WHATSAPP',
      subject: 'Work Anniversary',
      body: 'Happy {{years}}-year anniversary {{name}}! Enjoy {{pts}} pts in your Stanley wallet.',
    },
  ];
  for (const t of templates) {
    await prisma.messageTemplate.upsert({ where: { code: t.code }, update: t, create: t });
  }

  // 12. Sample Feed Posts
  const spotAward = await prisma.awardMaster.findUnique({ where: { awardCode: 'AWD-SPOT' } });
  const samplePosts = [
    {
      refId: 'seed-post-1',
      postType: 'AWARD',
      actorId: employees[0].id,
      awardId: spotAward ? spotAward.id : null,
      nominatorId: mgr1.id,
      title: 'Instant Spot Award awarded to Aarav Sharma',
      body: 'Outstanding ownership leading the zero-downtime migration ahead of schedule. True Stanley excellence!',
      valueTag: 'Ownership',
      pointsShown: 500,
    },
    {
      refId: 'seed-post-2',
      postType: 'KUDOS',
      actorId: employees[2].id,
      nominatorId: employees[1].id,
      title: 'Ananya Verma gave Kudos to Rohan Gupta',
      body: 'Huge thanks for jumping in late on Friday to verify the release test suite. Lifesaver!',
      valueTag: 'Teamwork',
      pointsShown: 100,
    },
    {
      refId: 'seed-post-3',
      postType: 'AWARD',
      actorId: employees[5].id,
      awardId: spotAward ? spotAward.id : null,
      nominatorId: mgr2.id,
      title: 'Instant Spot Award awarded to Neha Kapoor',
      body: 'Closed a delayed client order two days early and turned around customer feedback.',
      valueTag: 'Customer First',
      pointsShown: 500,
    },
  ];
  for (const p of samplePosts) {
    await prisma.feedPost.upsert({
      where: { refId: p.refId },
      update: {
        actorId: p.actorId,
        awardId: p.awardId || null,
        nominatorId: p.nominatorId || null,
        title: p.title,
        body: p.body,
      },
      create: p,
    });
  }

  // 13. Sample Survey
  if ((await prisma.survey.count()) === 0) {
    await prisma.survey.create({
      data: {
        title: 'Q4 Recognition & eNPS Pulse',
        description: 'Takes under 60 seconds. Your responses are anonymous and help us improve Stanley RnR.',
        questionsJson: JSON.stringify([
          { id: 'q1', type: 'enps', label: 'How likely are you to recommend Stanley as a great place to work? (0–10)' },
          { id: 'q2', type: 'rating', label: 'How meaningful do you find our peer kudos & rewards program? (1–5)' },
          { id: 'q3', type: 'text', label: 'One suggestion to make recognition even better?' },
        ]),
        isActive: true,
      },
    });
  }

  // 14. Seed Audit Log
  if ((await prisma.auditLog.count()) === 0) {
    await logAudit({
      actorId: hrAdmin.id,
      actorRole: 'HR_ADMIN',
      ipAddress: '127.0.0.1',
      module: 'SYSTEM',
      action: 'SEED_DATABASE',
      entityId: fy,
      newValue: { fiscalYear: fy, seededEmployees: employees.length + 6 },
    });
  }

  console.log(`Seed complete! Fiscal Year: ${fy}, IST Date: ${today}`);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
