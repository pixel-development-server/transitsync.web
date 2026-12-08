/**
 * Unified sign-in contract.
 *
 * The login card never sends a portal selector. These tests prove that the
 * account record alone resolves both the role and the dashboard route, and that
 * the account probe returns the same decision before the password is submitted.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bootServer,
  call,
  insertUser,
  ROLE_KEYS,
} from './support/harness.js';

const ctx = await bootServer();
const { db } = ctx;

test.after(async () => {
  await ctx.close();
});

const STAFF_EMAIL = 'unified.staff@transitsync.edu.np';
const STUDENT_EMAIL = 'unified.student@transitsync.edu.np';
const PASSWORD = 'Copper7!Lantern';

/** A pre-authorized roster row, claimed below through the public setup endpoint. */
async function addRosterStudent(email) {
  const college = await db.get(
    `SELECT id FROM institutions WHERE COALESCE(status, 'ACTIVE') <> 'SUSPENDED' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
  );
  assert.ok(college, 'the seeded test database needs an active institution');

  await db.run(
    `INSERT INTO students
       (full_name, college_id, email, rfid_status, card_status, status, tenant_id, created_at, updated_at)
     VALUES (?, ?, ?, 'ACTIVE', 'ACTIVE', 'ACTIVE', ?, NOW(), NOW())`,
    'Unified Rider',
    `UNI-${Date.now()}`,
    email,
    college.id,
  );
}

test('setup: create a staff user and claim a student roster row', async () => {
  await insertUser(ctx, {
    email: STAFF_EMAIL,
    password: PASSWORD,
    fullName: 'Unified Staff',
    roleKey: ROLE_KEYS.TRANSPORT_STAFF,
  });
  await addRosterStudent(STUDENT_EMAIL);

  const probe = await call(ctx, 'POST', '/api/auth/student-check-email', {
    body: { email: STUDENT_EMAIL },
  });
  assert.equal(probe.status, 200);
  assert.equal(probe.body.data.kind, 'student');

  const claim = await call(ctx, 'POST', '/api/auth/student-register', {
    body: { email: STUDENT_EMAIL, password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(claim.status, 201);
});

test('the unified account probe reports the resolved role and route', async () => {
  const staff = await call(ctx, 'POST', '/api/auth/check-email', {
    body: { email: STAFF_EMAIL },
  });
  assert.equal(staff.status, 200);
  assert.equal(staff.body.data.kind, 'staff');
  assert.equal(staff.body.data.role, ROLE_KEYS.TRANSPORT_STAFF);
  assert.equal(staff.body.data.redirectTo, '/');
  assert.equal(staff.body.data.setupEndpoint, '/auth/set-first-password');

  const student = await call(ctx, 'POST', '/api/auth/check-email', {
    body: { email: STUDENT_EMAIL },
  });
  assert.equal(student.status, 200);
  assert.equal(student.body.data.kind, 'student');
  assert.equal(student.body.data.role, ROLE_KEYS.STUDENT);
  assert.equal(student.body.data.redirectTo, '/student/dashboard');
  assert.equal(student.body.data.setupEndpoint, '/auth/student-register');
});

test('login without portalType routes by the authoritative account role', async () => {
  const staff = await call(ctx, 'POST', '/api/auth/login', {
    body: { email: STAFF_EMAIL, password: PASSWORD },
  });
  assert.equal(staff.status, 200);
  assert.equal(staff.body.data.role, ROLE_KEYS.TRANSPORT_STAFF);
  assert.equal(staff.body.data.redirectTo, '/');
  assert.equal(staff.body.data.user.role, ROLE_KEYS.TRANSPORT_STAFF);
  assert.ok(staff.body.data.token);

  const student = await call(ctx, 'POST', '/api/auth/login', {
    body: { email: STUDENT_EMAIL, password: PASSWORD },
  });
  assert.equal(student.status, 200);
  assert.equal(student.body.data.role, ROLE_KEYS.STUDENT);
  assert.equal(student.body.data.redirectTo, '/student/dashboard');
  assert.equal(student.body.data.user.role, ROLE_KEYS.STUDENT);
  assert.equal(student.body.data.user.collegeId, student.body.data.user.tenantId);
  assert.ok(student.body.data.token);
});

test('an explicit legacy portal is still validated for older API callers', async () => {
  const wrong = await call(ctx, 'POST', '/api/auth/login', {
    body: { email: STUDENT_EMAIL, password: PASSWORD, portalType: 'staff' },
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error.code, 'STUDENT_PORTAL_REQUIRED');
});
