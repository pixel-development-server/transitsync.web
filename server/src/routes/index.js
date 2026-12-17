import express from 'express';

import { asyncHandler } from '../lib/http.js';
import { authenticate, requirePasswordRotated } from '../middleware/auth.js';
import authRoutes from './auth.routes.js';
import userRoutes, { rolesRouter } from './users.routes.js';
import studentRoutes from './students.routes.js';
import { busesRouter, routesRouter } from './fleet.routes.js';
import attendanceRoutes from './attendance.routes.js';
import alertRoutes from './alerts.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import simulatorRoutes from './simulator.routes.js';
import scanRoutes from './scans.routes.js';
import streamRoutes from './stream.routes.js';
import settingsRoutes from './settings.routes.js';
import adminRoutes from './admin.routes.js';
import adminStudentRoutes from './admin.student.routes.js';
import systemRoutes from './system.routes.js';
import institutionRoutes from './institution.routes.js';
import superAdminRoutes from './superadmin.routes.js';
import studentPortalRoutes from './student.routes.js';
import bookingRoutes from './bookings.routes.js';
import scheduleRoutes from './schedule.routes.js';
import adminComplaintsRouter, { studentComplaintsRouter } from './complaints.routes.js';
import { getDb } from '../db/connection.js';
import { hub } from '../services/realtime.js';

const router = express.Router();

/** Liveness + build info. Public by design so it can sit behind a load balancer. */
router.get('/health', asyncHandler(async (req, res) => {
  const db = getDb();
  let database = 'down';
  try {
    await db.get('SELECT 1');
    database = 'up';
  } catch {
    database = 'down';
  }
  res.json({
    success: database === 'up',
    data: {
      status: database === 'up' ? 'healthy' : 'degraded',
      version: '1.0.0',
      uptimeSeconds: Math.round(process.uptime()),
      database,
      streamClients: hub.clients.size,
      timestamp: new Date().toISOString(),
    },
  });
}));

// ---------------------------------------------------------------------------
// Bootstrap surface. Deliberately mounted OUTSIDE the forced-rotation gate so a
// staff member awaiting their first password change can still sign in and rotate.
// ---------------------------------------------------------------------------
router.use('/auth', authRoutes);

// Hardware ingest. Mounted outside the session gate on purpose: the Wokwi relay
// is a local process with no user session. It carries its own shared-secret
// guard (see scans.routes.js) instead of the JWT/RBAC chain.
router.use('/scans', scanRoutes);

// Public system status (maintenance flag) — must be readable with no session so
// the sign-in screen can show the maintenance banner. Only GET /status is
// defined here; any other /system request falls through to the gated router.
router.use('/system', systemRoutes);

// ---------------------------------------------------------------------------
// Everything else requires a valid session, then a rotated password.
//
// `authenticate` must run first: it is what verifies the JWT, checks the
// backing session row, honours `token_version` revocations and rejects
// suspended accounts. `requirePasswordRotated` only inspects `req.user`, so
// mounting it alone would reject every request with a bare 401.
// ---------------------------------------------------------------------------
router.use(authenticate);
router.use(requirePasswordRotated);

router.use('/users', userRoutes);
router.use('/roles', rolesRouter);
router.use('/students', studentRoutes);
router.use('/buses', busesRouter);
router.use('/routes', routesRouter);
router.use('/attendance', attendanceRoutes);
router.use('/alerts', alertRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/simulator', simulatorRoutes);
router.use('/stream', streamRoutes);
// Settings are mounted under both /settings (what the console calls) and the
// legacy /system path, so either base keeps working.
router.use('/settings', settingsRoutes);
router.use('/system', settingsRoutes);
// System Control — exclusive to the Level 100 System Administrator.
router.use('/admin', adminRoutes);
router.use('/admin', adminStudentRoutes);
// Tenant-scoped maintenance — campus System Administrator (Level 100) or the
// Level 200 platform owner.
router.use('/institution', institutionRoutes);
// Platform Master — exclusive to the Level 200 Super Administrator.
router.use('/super-admin', superAdminRoutes);
// Rider portal — exclusive to the Level 1 `student` role.
router.use('/student', studentPortalRoutes);
// Daily route/bus bookings - riders manage their own, staff read the ledger.
router.use('/bookings', bookingRoutes);
// Double-shift schedule runs / exam overrides.
router.use('/schedule', scheduleRoutes);
// Student complaint tickets (rider + admin).
router.use('/student/complaints', studentComplaintsRouter);
router.use('/complaints', adminComplaintsRouter);

export default router;
