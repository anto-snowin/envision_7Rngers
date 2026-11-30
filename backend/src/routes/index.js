/**
 * API router. Mounted at `/api` by app.js.
 */
const express = require('express');

const authRoutes = require('./auth.routes');
const patientRoutes = require('./patient.routes');
const locationRoutes = require('./location.routes');
const alertRoutes = require('./alert.routes');
const zoneRoutes = require('./zone.routes');
const dashboardRoutes = require('./dashboard.routes');
const { requireDatabase } = require('../middleware/database.middleware');
const { isDatabaseReady, databaseState } = require('../config/db');

const router = express.Router();

/**
 * GET /api/health
 *
 * Deployment health check. Render polls this to decide whether the instance
 * should receive traffic, so it reports database connectivity rather than just
 * "the process is running" — a process that is up but cannot reach Atlas can
 * serve nothing useful.
 *
 * Declared before the database guard, because reporting that the database is
 * down is precisely this endpoint's job.
 */
router.get('/health', (_req, res) => {
  const healthy = isDatabaseReady();

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    data: {
      status: healthy ? 'ok' : 'degraded',
      database: databaseState(),
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

// Everything below needs the database, and answers 503 quickly without it
// rather than leaving the caller waiting on a buffered query.
router.use(requireDatabase);

router.use('/auth', authRoutes);
router.use('/patients', patientRoutes);
router.use('/location', locationRoutes);
router.use('/alerts', alertRoutes);
router.use('/zones', zoneRoutes);
router.use('/dashboard', dashboardRoutes);

module.exports = router;
