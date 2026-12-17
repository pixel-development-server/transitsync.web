import express from 'express';

import { getDb } from '../db/connection.js';
import { asyncHandler, validate, parsePagination, paginationMeta } from '../lib/http.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireAuth, requireStudent } from '../middleware/auth.js';
import { requirePermission } from '../middleware/requirePermission.js';
import { recordAudit, fromRequest } from '../services/audit.js';
import { operationalTenantScope, assertCampusRowVisible } from '../lib/tenantScope.js';
import hub from '../services/realtime.js';
import { idSchema, createComplaintSchema, complaintQuerySchema, updateComplaintSchema } from '../validation/schemas.js';

export const studentComplaintsRouter = express.Router();
export const adminComplaintsRouter = express.Router();
studentComplaintsRouter.use(requireAuth, requireStudent);
adminComplaintsRouter.use(requireAuth);

async function findStudentForUser(db, userId) {
  return (await db.get('SELECT * FROM students WHERE user_id = ?', userId)) ?? null;
}

function maskComplaint(row, { privileged = false } = {}) {
  const anonymous = Boolean(row.is_anonymous);
  const base = {
    id: row.id,
    tenantId: row.tenant_id ?? null,
    category: row.category,
    subject: row.subject,
    description: row.description,
    busId: row.bus_id ?? null,
    busCode: row.bus_code ?? null,
    routeId: row.route_id ?? null,
    routeCode: row.route_code ?? null,
    routeName: row.route_name ?? null,
    status: row.status,
    priority: row.priority,
    isAnonymous: anonymous,
    adminResponse: row.admin_response ?? null,
    resolutionNotes: row.resolution_notes ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at ?? null,
  };
  // Student identity is NEVER exposed for anonymous tickets, even to admins.
  if (anonymous) {
    return { ...base, studentId: null, studentName: null, studentEmail: null, collegeId: null, submittedBy: 'Anonymous' };
  }
  return {
    ...base,
    studentId: row.student_id ?? null,
    studentName: row.student_name ?? null,
    studentEmail: row.student_email ?? null,
    collegeId: row.student_college_id ?? null,
    submittedBy: row.student_name ?? 'Student',
  };
}

const SELECT = `
  SELECT c.*, s.full_name AS student_name, s.email AS student_email, s.college_id AS student_college_id,
         b.code AS bus_code, r.code AS route_code, r.name AS route_name
    FROM complaint_tickets c
    LEFT JOIN students s ON s.id = c.student_id
    LEFT JOIN buses b ON b.id = c.bus_id
    LEFT JOIN routes r ON r.id = c.route_id
`;

// Student: create ticket
studentComplaintsRouter.post('/', validate(createComplaintSchema), asyncHandler(async (req, res) => {
  const db = getDb();
  const student = await findStudentForUser(db, req.user.id);
  if (!student) throw notFound('Student record');
  if (!student.tenant_id) throw badRequest('Your account is not assigned to a college. Please contact administration.');

  const body = req.body;
  // Validate optional references belong to same tenant / exist.
  if (body.routeId) {
    const route = await db.get('SELECT id, tenant_id FROM routes WHERE id=?', body.routeId);
    if (!route || (route.tenant_id && route.tenant_id !== student.tenant_id)) throw notFound('Route');
  }
  if (body.busId) {
    const bus = await db.get('SELECT id, tenant_id FROM buses WHERE id=?', body.busId);
    if (!bus || (bus.tenant_id && bus.tenant_id !== student.tenant_id)) throw notFound('Bus');
  }

  const result = await db.run(
    `INSERT INTO complaint_tickets
      (tenant_id, student_id, submitted_by_user_id, is_anonymous, category, subject, description, bus_id, route_id, status, priority, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, NOW(), NOW())`,
    student.tenant_id,
    // Keep student_id null for anonymous tickets (no identity in admin views/exports).
    body.isAnonymous ? null : student.id,
    // Store submitter user id for "My tickets" ownership only; NEVER exposed in admin responses.
    req.user.id,
    body.isAnonymous ? 1 : 0,
    body.category,
    body.subject,
    body.description,
    body.busId ?? null,
    body.routeId ?? null,
    body.priority || 'MEDIUM',
  );
  const id = Number(result.lastInsertRowid);
  const row = await db.get(`${SELECT} WHERE c.id=?`, id);
  const ticket = maskComplaint(row);
  const ownTicket = {
    ...ticket,
    // Student can still see their own anonymous ticket in "My tickets" by ownership link via user; but we stored no identity.
    // For anonymous submissions we return a reference only.
  };

  recordAudit(fromRequest(req, 'complaint.create', { entity: 'complaint_ticket', entityId: id, detail: { category: body.category, anonymous: Boolean(body.isAnonymous) } }));
  // Notify campus admins via tenant-scoped channel; payload contains masked ticket (no identity when anonymous).
  hub.broadcast('complaints', 'complaint_updated', { action: 'created', ticket }, student.tenant_id);
  // Also send a personal event to submitter (safe: it's their own session).
  hub.sendToUser(req.user.id, 'my_complaint_updated', { action: 'created', ticket: { ...ticket, mine: true } });

  res.status(201).json({ success: true, data: { ticket } });
}));

// Student: list my tickets (own submissions). Ownership uses submitted_by_user_id.
// Admin-facing endpoints never expose this field or student identity for anonymous tickets.
studentComplaintsRouter.get('/mine', asyncHandler(async (req, res) => {
  const db = getDb();
  const student = await findStudentForUser(db, req.user.id);
  if (!student) throw notFound('Student record');
  const rows = await db.all(
    `${SELECT} WHERE c.submitted_by_user_id = ?
     ORDER BY c.created_at DESC, c.id DESC LIMIT 200`,
    req.user.id,
  );
  res.json({ success: true, data: { tickets: rows.map((r) => ({ ...maskComplaint(r), mine: true })) } });
}));

// Admin: list tickets for own college (tenant-scoped)
adminComplaintsRouter.get('/', requirePermission('complaints:read'), validate(complaintQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const db = getDb();
  const { status, category, anonymous, search } = req.query;
  const { limit, page, offset } = parsePagination(req.query, { defaultLimit: 25 });
  const clauses = [];
  const params = [];
  const scope = await operationalTenantScope(db, req.user, req.query, 'c');
  clauses.push(scope.clause); params.push(...scope.params);
  if (status && status !== 'all') { clauses.push('c.status = ?'); params.push(status); }
  if (category) { clauses.push('c.category = ?'); params.push(category); }
  if (anonymous === 'true') clauses.push('c.is_anonymous = 1');
  if (anonymous === 'false') clauses.push('c.is_anonymous = 0');
  if (search) {
    const term = `%${search}%`;
    clauses.push('(c.subject LIKE ? OR c.description LIKE ? OR c.category LIKE ? OR s.full_name LIKE ? OR b.code LIKE ? OR r.code LIKE ?)');
    params.push(term, term, term, term, term, term);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all(
    `${SELECT} ${where} ORDER BY CASE c.status WHEN 'OPEN' THEN 0 WHEN 'IN_PROGRESS' THEN 1 WHEN 'RESOLVED' THEN 2 ELSE 3 END, c.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    ...params,
  );
  const total = (await db.get(
    `SELECT COUNT(*) AS n FROM complaint_tickets c LEFT JOIN students s ON s.id=c.student_id LEFT JOIN buses b ON b.id=c.bus_id LEFT JOIN routes r ON r.id=c.route_id ${where}`,
    ...params,
  )).n;
  // Admin list always masked for anonymous tickets.
  res.json({ success: true, data: { tickets: rows.map((r) => maskComplaint(r, { privileged: true })), meta: paginationMeta({ total, limit, page }) } });
}));

adminComplaintsRouter.get('/:id', requirePermission('complaints:read'), validate(idSchema, 'params'), asyncHandler(async (req, res) => {
  const db = getDb();
  const row = await db.get(`${SELECT} WHERE c.id=?`, Number(req.params.id));
  if (!row) throw notFound('Complaint ticket');
  assertCampusRowVisible(req.user, row, 'Complaint ticket');
  res.json({ success: true, data: { ticket: maskComplaint(row, { privileged: true }) } });
}));

adminComplaintsRouter.patch('/:id', requirePermission('complaints:resolve'), validate(idSchema, 'params'), validate(updateComplaintSchema), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = await db.get('SELECT * FROM complaint_tickets WHERE id=?', id);
  if (!existing) throw notFound('Complaint ticket');
  assertCampusRowVisible(req.user, existing, 'Complaint ticket');

  const { status, adminResponse, resolutionNotes } = req.body;
  const nextStatus = status || existing.status;
  const resolvedAt = (nextStatus === 'RESOLVED' || nextStatus === 'CLOSED') ? (existing.resolved_at || new Date()) : null;
  const resolvedBy = (nextStatus === 'RESOLVED' || nextStatus === 'CLOSED') ? (existing.resolved_by || req.user.id) : null;
  await db.run(
    `UPDATE complaint_tickets
        SET status=?, admin_response=?, resolution_notes=?, resolved_at=?, resolved_by=?, updated_at=NOW()
      WHERE id=?`,
    nextStatus,
    adminResponse !== undefined ? (adminResponse || null) : existing.admin_response,
    resolutionNotes !== undefined ? (resolutionNotes || null) : existing.resolution_notes,
    resolvedAt,
    resolvedBy,
    id,
  );
  recordAudit(fromRequest(req, 'complaint.update', { entity: 'complaint_ticket', entityId: id, detail: { status: nextStatus } }));
  const row = await db.get(`${SELECT} WHERE c.id=?`, id);
  const ticket = maskComplaint(row, { privileged: true });
  hub.broadcast('complaints', 'complaint_updated', { action: 'updated', ticket }, row.tenant_id ?? null);
  if (row.submitted_by_user_id) {
    hub.sendToUser(row.submitted_by_user_id, 'my_complaint_updated', { action: 'updated', ticket: { ...ticket, mine: true } });
  }
  res.json({ success: true, data: { ticket } });
}));

export default adminComplaintsRouter;
