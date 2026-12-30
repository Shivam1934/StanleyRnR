const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const cors = require('cors');
const { config } = require('./config/env');
const { applySqlCheckConstraints } = require('./utils/errors');
const { attachUser } = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const apiRoutes = require('./routes/api');
const extrasApiRoutes = require('./routes/extrasApi');
const webRoutes = require('./routes/web');
const extrasWebRoutes = require('./routes/extrasWeb');
const { runDailyMilestoneJob } = require('./services/cronService');
const { getIstDateString } = require('./utils/dates');
const { resolveAwardImage, getAwardImageInfo } = require('./utils/awardImages');
const { seedExtras } = require('./services/seedExtras');

function startDailyMilestoneScheduler() {
  if (process.env.NODE_ENV === 'test') return;
  let lastRunDate = null;
  setInterval(async () => {
    try {
      const nowIst = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
      if (nowIst.getHours() === 9 && nowIst.getMinutes() === 0) {
        const today = getIstDateString();
        if (lastRunDate !== today) {
          lastRunDate = today;
          await runDailyMilestoneJob({ runDate: today, actorId: 'AUTO_CRON_0900_IST' });
        }
      }
    } catch (err) {
      console.error('[CRON] Daily milestone scheduler error:', err.message);
    }
  }, 60 * 1000).unref();
}

function createApp() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));

  app.use(
    helmet({
      contentSecurityPolicy: false, // Allow Tailwind CDN & inline demo scripts
    })
  );
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true, limit: '8mb' }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use(attachUser);
  app.use((req, res, next) => {
    res.locals.resolveAwardImage = resolveAwardImage;
    res.locals.getAwardImageInfo = getAwardImageInfo;
    next();
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', app: 'Stanley RnR', timezone: config.timezone });
  });

  app.use('/api/v1', extrasApiRoutes);
  app.use('/api/v1', apiRoutes);
  app.use('/', extrasWebRoutes);
  app.use('/', webRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

if (require.main === module) {
  applySqlCheckConstraints()
    .then(() => seedExtras().catch((err) => console.error('[SEED EXTRAS]', err.message)))
    .then(() => {
      const app = createApp();
      app.listen(config.port, () => {
        console.log(`Stanley RnR running at http://localhost:${config.port}`);
        startDailyMilestoneScheduler();
      });
    })
    .catch((err) => {
      console.error('Startup error:', err);
      process.exit(1);
    });
}

module.exports = { createApp };
