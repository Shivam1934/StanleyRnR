const { prisma } = require('../config/db');

async function seedExtras() {
  // 1. Seed Quiz Questions if none exist
  const qCount = await prisma.quizQuestion.count();
  if (qCount === 0) {
    const questions = [
      {
        category: 'Stanley Heritage',
        question: 'What is the signature tagline associated with the Stanley brand?',
        optionsJson: JSON.stringify(['Makers Of Beautiful', 'Crafting Tomorrow', 'Luxury Reimagined', 'Design First']),
        correctIndex: 0,
      },
      {
        category: 'Core Values',
        question: 'Which Stanley core value focuses on thinking like an owner and delivering reliably?',
        optionsJson: JSON.stringify(['Speed', 'Ownership', 'Hierarchy', 'Tradition']),
        correctIndex: 1,
      },
      {
        category: 'Workplace',
        question: 'What period does the Stanley Rewards & Recognition Financial Year cover?',
        optionsJson: JSON.stringify(['January – December', 'July – June', 'April – March', 'October – September']),
        correctIndex: 2,
      },
      {
        category: 'Culture',
        question: 'How often can employees participate in the Daily Recognition Quiz?',
        optionsJson: JSON.stringify(['Once a week', 'Once a month', 'Once a day', 'Unlimited times']),
        correctIndex: 2,
      },
      {
        category: 'Rewards',
        question: 'How many points are awarded for each correct answer in the Daily Quiz?',
        optionsJson: JSON.stringify(['5 points', '10 points', '20 points', '50 points']),
        correctIndex: 1,
      },
      {
        category: 'Craftsmanship',
        question: 'Which commitment best represents Stanley Lifestyles luxury quality?',
        optionsJson: JSON.stringify(['Lowest possible cost', 'Precision craftsmanship & timeless design', 'Mass disposable goods', 'One-size-fits-all']),
        correctIndex: 1,
      },
      {
        category: 'Recognition',
        question: 'What is the best way to celebrate a colleague’s everyday win on the home page?',
        optionsJson: JSON.stringify(['Send a peer kudos popup', 'Wait until annual review', 'Keep it private only', 'File a ticket']),
        correctIndex: 0,
      },
      {
        category: 'Rewards',
        question: 'If you do not have enough points for a reward, what can you use at checkout?',
        optionsJson: JSON.stringify(['Points + Cash option', 'Borrow from HR', 'Wait next year only', 'Cancel account']),
        correctIndex: 0,
      },
    ];
    for (const q of questions) {
      await prisma.quizQuestion.create({ data: q });
    }
  }

  // 2. Seed Contests & sample entries if none exist
  const cCount = await prisma.contest.count();
  if (cCount === 0) {
    const sampleEmployees = await prisma.employee.findMany({ where: { status: 'ACTIVE' }, take: 4 });
    const contest1 = await prisma.contest.create({
      data: {
        title: 'Craftsmanship in Action — FY26 Photography Contest',
        description: 'Share a photo capturing precision, teamwork, or beauty in your workspace or showroom. Include a short title and story behind your shot!',
        startDate: '2026-12-01',
        endDate: '2027-01-31',
        status: 'ACTIVE',
      },
    });
    const contest2 = await prisma.contest.create({
      data: {
        title: 'Customer Delight Stories',
        description: 'Tell us about a memorable moment where your team went above and beyond to create an unforgettable Stanley experience.',
        startDate: '2026-12-10',
        endDate: '2027-02-15',
        status: 'ACTIVE',
      },
    });
    if (sampleEmployees[0]) {
      await prisma.contestEntry.create({
        data: {
          contestId: contest1.id,
          employeeId: sampleEmployees[0].id,
          title: 'Showroom Morning Light',
          description: 'Opening the flagship showroom with every leather stitch inspected and gleaming before the first guest arrived.',
          imageUrl: '/assets/awards/awd-star.svg',
        },
      });
    }
    if (sampleEmployees[1]) {
      const winnerEntry = await prisma.contestEntry.create({
        data: {
          contestId: contest2.id,
          employeeId: sampleEmployees[1].id,
          title: 'Zero-Defect Weekend Delivery',
          description: 'Our operations and quality teams stayed coordinated late into the evening to deliver a bespoke living room suite right on time for a family celebration.',
          imageUrl: '/assets/awards/awd-team.svg',
        },
      });
      await prisma.contest.update({
        where: { id: contest2.id },
        data: {
          winnerEntryId: winnerEntry.id,
          winnerBannerText: `Congratulations to ${sampleEmployees[1].fullName} for winning with "${winnerEntry.title}"!`,
        },
      });
    }
  }

  // 3. Ensure there are recent & upcoming birthdays relative to today for demo richness
  const emps = await prisma.employee.findMany({ where: { status: 'ACTIVE' }, orderBy: { empCode: 'asc' }, take: 8 });
  const now = new Date();
  const fmtDob = (offsetDays, year) => {
    const d = new Date(now);
    d.setDate(now.getDate() + offsetDays);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
  };
  const offsets = [-3, -1, 0, 2, 5, 9, 14, 21];
  for (let i = 0; i < emps.length; i++) {
    if (!emps[i].dob) {
      await prisma.employee.update({
        where: { id: emps[i].id },
        data: { dob: fmtDob(offsets[i], 1990 + (i % 8)) },
      });
    } else if (i < 4) {
      // Check if existing seeded birthdays fall within ±30 days; if none, nudge demo DOBs
    }
  }
  const hasNearbyBday = emps.some((e) => {
    if (!e.dob) return false;
    const parts = e.dob.split('-');
    if (parts.length !== 3) return false;
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    const target = new Date(now.getFullYear(), m, d);
    const diff = (target - now) / (1000 * 60 * 60 * 24);
    return diff >= -7 && diff <= 30;
  });
  if (!hasNearbyBday && emps.length >= 6) {
    for (let i = 0; i < Math.min(emps.length, offsets.length); i++) {
      await prisma.employee.update({
        where: { id: emps[i].id },
        data: { dob: fmtDob(offsets[i], 1990 + (i % 8)) },
      });
    }
  }
}

module.exports = { seedExtras };
