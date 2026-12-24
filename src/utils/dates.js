function getIstNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
}

function getIstDateString(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date); // YYYY-MM-DD
}

function getIstMonthDay(date = new Date()) {
  return getIstDateString(date).slice(5); // MM-DD
}

function getFiscalYearCode(date = new Date()) {
  const d = getIstDateString(date);
  const year = parseInt(d.slice(0, 4), 10);
  const month = parseInt(d.slice(5, 7), 10);
  // Indian Financial Year: April (04) to March (03)
  const startYear = month >= 4 ? year : year - 1;
  const endYearShort = String(startYear + 1).slice(-2);
  return `FY${String(startYear).slice(-2)}-${endYearShort}`;
}

function getIstMonthPrefix(date = new Date()) {
  return getIstDateString(date).slice(0, 7); // YYYY-MM
}

module.exports = {
  getIstNow,
  getIstDateString,
  getIstMonthDay,
  getFiscalYearCode,
  getIstMonthPrefix,
};
