import express from 'express';

import { getDb } from '../db/connection.js';
import { asyncHandler, validate } from '../lib/http.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/requirePermission.js';
import { recordAudit, fromRequest } from '../services/audit.js';
import { operationalTenantScope, resolveOperationalTenant, assertCampusRowVisible } from '../lib/tenantScope.js';
import hub from '../services/realtime.js';
import {
  idSchema,
  scheduleRunQuerySchema,
  generateRunsSchema,
  assignRunBusSchema,
  upsertScheduleOverrideSchema,
} from '../validation/schemas.js';
import {
  autoGenerateUpcomingRuns,
  computeRunStatus,
  generateRunsForDate,
  nptToday,
  syncRunStatuses,
} from '../services/scheduleEngine.js';

const router = express.Router();
router.use(requireAuth);

function shapeRun(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id ?? null,
    routeId: row.route_id,
    routeCode: row.route_code ?? null,
    routeName: row.route_name ?? null,
    busId: row.bus_id ?? null,
    busCode: row.bus_code ?? null,
    busName: row.bus_name ?? null,
    shiftKey: row.shift_key,
    serviceDate: String(row.service_date).slice(0, 10),
    pickupTime: row.pickup_time,
    dropTime: row.drop_time,
    status: computeRunStatus({
      serviceDate: String(row.service_date).slice(0, 10),
      pickupTime: row.pickup_time,
      dropTime: row.drop_time,
    }),
    source: row.source,
    overrideId: row.override_id ?? null,
    notes: row.notes ?? null,
    generatedAt: row.generated_at ?? null,
  };
}

router.get('/runs', requirePermission('fleet:read'), validate(scheduleRunQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const db = getDb();
  const { date, from, to, routeId, status, shiftKey } = req.query;
  const clauses = [];
  const params = [];
  const scope = await operationalTenantScope(db, req.user, req.query, 'rr');
  clauses.push(scope.clause); params.push(...scope.params);
  if (date) { clauses.push('rr.service_date = ?'); params.push(date); }
  if (from) { clauses.push('rr.service_date >= ?'); params.push(from); }
  if (to) { clauses.push('rr.service_date <= ?'); params.push(to); }
  if (routeId) { clauses.push('rr.route_id = ?'); params.push(Number(routeId)); }
  if (shiftKey && shiftKey !== 'all') { clauses.push('rr.shift_key = ?'); params.push(shiftKey); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all(
    `SELECT rr.*, r.code AS route_code, r.name AS route_name, b.code AS bus_code, b.name AS bus_name
       FROM route_runs rr
       JOIN routes r ON r.id = rr.route_id
       LEFT JOIN buses b ON b.id = rr.bus_id
      ${where}
      ORDER BY rr.service_date DESC, rr.pickup_time ASC, r.code ASC`,
    ...params,
  );
  // sync statuses lazily in response (non-persistent quick compute) and optionally persist when changed
  const shaped = rows.map(shapeRun).filter((r) => (status && status !== 'all' ? r.status === status : true));
  res.json({ success: true, data: { runs: shaped } });
}));

router.post('/runs/generate', requirePermission('fleet:edit'), validate(generateRunsSchema), asyncHandler(async (req, res) => {
  const db = getDb();
  const tenantId = await resolveOperationalTenant(db, req.user, req.body || {});
  const date = req.body?.date || nptToday();
  const result = await generateRunsForDate(db, date, { tenantId });
  recordAudit(fromRequest(req, 'schedule.generate_runs', { entity: 'route_run', detail: { date, tenantId, result } }));
  res.json({ success: true, data: result });
}));

router.post('/runs/auto-generate', requirePermission('fleet:edit'), asyncHandler(async (req, res) => {
  const db = getDb();
  const result = await autoGenerateUpcomingRuns(db);
  recordAudit(fromRequest(req, 'schedule.auto_generate_runs', { entity: 'route_run', detail: result }));
  res.json({ success: true, data: result });
}));

router.patch('/runs/:id/assign-bus', requirePermission('fleet:edit'), validate(idSchema, 'params'), validate(assignRunBusSchema), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const run = await db.get('SELECT rr.*, r.tenant_id AS route_tenant_id FROM route_runs rr JOIN routes r ON r.id=rr.route_id WHERE rr.id=?', id);
  if (!run) throw notFound('Route run');
  assertCampusRowVisible(req.user, { tenant_id: run.tenant_id ?? run.route_tenant_id }, 'Route run');
  const busId = req.body.busId ?? null;
  if (busId != null) {
    const bus = await db.get('SELECT id, tenant_id, status FROM buses WHERE id=?', busId);
    if (!bus) throw notFound('Bus');
    assertCampusRowVisible(req.user, bus, 'Bus');
    if (bus.status !== 'ACTIVE') throw badRequest('Only active buses can be allocated.');
  }
  await db.run('UPDATE route_runs SET bus_id=?, updated_at=NOW() WHERE id=?', busId, id);
  recordAudit(fromRequest(req, 'schedule.assign_bus', { entity: 'route_run', entityId: id, detail: { busId } }));
  const row = await db.get(`SELECT rr.*, r.code AS route_code, r.name AS route_name, b.code AS bus_code, b.name AS bus_name
    FROM route_runs rr JOIN routes r ON r.id=rr.route_id LEFT JOIN buses b ON b.id=rr.bus_id WHERE rr.id=?`, id);
  const shaped = shapeRun(row);
  hub.broadcast('fleet', 'route_run_updated', { action: 'assigned', run: shaped }, row.tenant_id ?? null);
  res.json({ success: true, data: { run: shaped } });
}));

router.get('/overrides', requirePermission('fleet:read'), asyncHandler(async (req, res) => {
  const db = getDb();
  const clauses = [];
  const params = [];
  const scope = await operationalTenantScope(db, req.user, req.query, 'o');
  clauses.push(scope.clause); params.push(...scope.params);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all(
    `SELECT o.*, r.code AS route_code, r.name AS route_name
       FROM route_schedule_overrides o
       LEFT JOIN routes r ON r.id=o.route_id
      ${where}
      ORDER BY o.start_date DESC, o.id DESC`,
    ...params,
  );
  res.json({ success: true, data: { overrides: rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id ?? null,
    routeId: r.route_id ?? null,
    routeCode: r.route_code ?? null,
    routeName: r.route_name ?? null,
    shiftKey: r.shift_key ?? null,
    label: r.label,
    startDate: String(r.start_date).slice(0,10),
    endDate: String(r.end_date).slice(0,10),
    pickupTime: r.pickup_time ?? null,
    dropTime: r.drop_time ?? null,
    isActive: Boolean(r.is_active),
    notes: r.notes ?? null,
  })) } });
}));

router.post('/overrides', requirePermission('fleet:edit'), validate(upsertScheduleOverrideSchema), asyncHandler(async (req, res) => {
  const db = getDb();
  const body = req.body;
  const tenantId = await resolveOperationalTenant(db, req.user, body);
  if (body.routeId) {
    const route = await db.get('SELECT id, tenant_id FROM routes WHERE id=?', body.routeId);
    if (!route) throw notFound('Route');
    assertCampusRowVisible(req.user, route, 'Route');
  }
  if (body.endDate < body.startDate) throw badRequest('endDate must be on or after startDate.');
  const result = await db.run(
    `INSERT INTO route_schedule_overrides (tenant_id, route_id, shift_key, label, start_date, end_date, pickup_time, drop_time, is_active, notes, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    tenantId, body.routeId ?? null, body.shiftKey ?? null, body.label || 'Exam schedule', body.startDate, body.endDate,
    body.pickupTime ?? null, body.dropTime ?? null, body.isActive ? 1 : 0, body.notes ?? null, req.user.id,
  );
  const id = Number(result.lastInsertRowid);
  recordAudit(fromRequest(req, 'schedule.override_create', { entity: 'route_schedule_override', entityId: id, detail: { startDate: body.startDate, endDate: body.endDate } }));
  // Re-generate affected range minimally (start date..end date) for operating days
  const start = new Date(`${body.startDate}T00:00:00Z`);
  const end = new Date(`${body.endDate}T00:00:00Z`);
  for (let d = new Date(start); d <= end; d = new Date(d.getTime() + 86400000)) {
    const iso = d.toISOString().slice(0, 10);
    await generateRunsForDate(db, iso, { tenantId }).catch(() => {});
  }
  const row = await db.get('SELECT * FROM route_schedule_overrides WHERE id=?', id);
  res.status(201).json({ success: true, data: { override: { ...row, isActive: Boolean(row.is_active) } } });
}));

router.delete('/overrides/:id', requirePermission('fleet:edit'), validate(idSchema, 'params'), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const row = await db.get('SELECT * FROM route_schedule_overrides WHERE id=?', id);
  if (!row) throw notFound('Schedule override');
  assertCampusRowVisible(req.user, row, 'Schedule override');
  await db.run('DELETE FROM route_schedule_overrides WHERE id=?', id);
  recordAudit(fromRequest(req, 'schedule.override_delete', { entity: 'route_schedule_override', entityId: id }));
  res.json({ success: true, data: { message: 'Override removed.' } });
}));

export default router;
