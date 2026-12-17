/**
 * Double-shift timetable engine.
 *
 * Responsibilities:
 * - Seed/update route + stop timetables for the 2026 double-shift routes.
 * - Generate upcoming route runs (Sunday-Friday) after 18:00 NPT.
 * - Apply exam schedule overrides by date range / route / shift.
 * - Compute dynamic run status (UPCOMING/CURRENT/COMPLETED) from NPT clock.
 */

import { getDb } from '../db/connection.js';
import { nptDay, nowNptStamp } from '../lib/time.js';
import { parseMinutesSinceMidnight, nowNptMinutesSinceMidnight } from '../lib/schedule.js';
import hub from './realtime.js';

export const OPERATING_DAYS = new Set([0, 1, 2, 3, 4, 5]); // Sun-Fri
export const SHIFT_DEFAULTS = {
  MORNING: { key: 'MORNING', label: 'Morning Shift', defaultDrop: '12:30' },
  DAY: { key: 'DAY', label: 'Day / Evening Shift', defaultDrop: '16:00' },
};

const NPT_OFFSET_MINUTES = (5 * 60) + 45;

function nptNowParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false, weekday: 'short',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const hour = Number(get('hour') ?? 0);
  const minute = Number(get('minute') ?? 0);
  const second = Number(get('second') ?? 0);
  return {
    isoDate: `${get('year')}-${get('month')}-${get('day')}`,
    hour: hour === 24 ? 0 : hour,
    minute,
    second,
    minutes: (hour === 24 ? 0 : hour) * 60 + minute,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
  };
}

export function nptToday() {
  return nptNowParts().isoDate;
}

export function nptWeekday(isoDate) {
  const d = new Date(`${isoDate}T00:00:00+05:45`);
  return new Date(d.getTime() + NPT_OFFSET_MINUTES * 60000).getUTCDay();
}

export function isOperatingDate(isoDate) {
  return OPERATING_DAYS.has(nptWeekday(isoDate));
}

export function nextOperatingDate(fromIsoDate, { includeFrom = false } = {}) {
  let d = new Date(`${fromIsoDate}T00:00:00Z`);
  if (!includeFrom) d = new Date(d.getTime() + 86400000);
  for (let i = 0; i < 14; i += 1) {
    const iso = d.toISOString().slice(0, 10);
    if (isOperatingDate(iso)) return iso;
    d = new Date(d.getTime() + 86400000);
  }
  return fromIsoDate;
}

export function computeRunStatus({ serviceDate, pickupTime, dropTime, now = new Date() }) {
  const current = nptNowParts(now);
  const pickup = parseMinutesSinceMidnight(pickupTime);
  const drop = parseMinutesSinceMidnight(dropTime);
  if (pickup == null || drop == null) return 'UPCOMING';
  if (serviceDate > current.isoDate) return 'UPCOMING';
  if (serviceDate < current.isoDate) return 'COMPLETED';
  const nowMin = current.minutes;
  if (nowMin < pickup) return 'UPCOMING';
  if (nowMin >= drop) return 'COMPLETED';
  return 'CURRENT';
}

function normalizeTime(value) {
  if (!value) return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(String(value).trim());
  if (!m) return null;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

export const DOUBLE_SHIFT_ROUTES = [
  {
    code: 'DS-DH-AMH',
    name: 'Dharan Amarhat',
    startPoint: 'Amarhat',
    endPoint: 'College',
    color: '#38BDF8',
    description: 'Dharan Amarhat double-shift route (2026).',
    contactNumbers: ['9842358377', '9800966330'],
    shifts: {
      MORNING: { pickupTime: '07:00', dropTime: '12:30', stops: [
        ['Amarhat', '07:00'], ['Tinkune', '07:05'], ['Dharan Bus stand', '07:10'], ['Bishnupaduka', '07:15'],
        ['Bhanu Chowk', '07:20'], ['Sabhagriha Chowk', '07:25'], ['Agriculture Campus', '07:30'], ['Paanch Kanya', '07:40'], ['College', '07:50'],
      ] },
      DAY: { pickupTime: '11:00', dropTime: '16:00', stops: [
        ['Amarhat', '11:00'], ['Tinkune', '11:05'], ['Dharan Bus stand', '11:10'], ['Bishnupaduka', '11:15'],
        ['Bhanu Chowk', '11:20'], ['Sabhagriha Chowk', '11:25'], ['Agriculture Campus', '11:30'], ['Paanch Kanya', '11:40'], ['College', '11:50'],
      ] },
    },
  },
  {
    code: 'DS-DH-BPKIHS',
    name: 'Dharan BPKIHS',
    startPoint: 'Kirant Chowk',
    endPoint: 'College',
    color: '#A78BFA',
    description: 'Dharan BPKIHS double-shift route (2026).',
    contactNumbers: ['9842066205', '9824358228'],
    shifts: {
      MORNING: { pickupTime: '06:30', dropTime: '12:30', stops: [
        ['Kirant Chowk', '06:30'], ['Bishal Chowk', '06:35'], ['Sano Pathivara Chowk', '06:40'], ['Naya Bazar Chowk', '06:45'],
        ['BPKIHS Gate', '06:55'], ['Buddha Chowk', '07:05'], ['Shyam Chowk', '07:10'], ['Paanch Kanya', '07:40'], ['College', '07:50'],
      ] },
      DAY: { pickupTime: '10:30', dropTime: '16:00', stops: [
        ['Kirant Chowk', '10:30'], ['Bishal Chowk', '10:35'], ['Sano Pathivara Chowk', '10:40'], ['Naya Bazar Chowk', '10:45'],
        ['BPKIHS Gate', '10:55'], ['Buddha Chowk', '11:05'], ['Shyam Chowk', '11:10'], ['Paanch Kanya', '11:40'], ['College', '11:50'],
      ] },
    },
  },
  {
    code: 'DS-BRT',
    name: 'Biratnagar Bus Route',
    startPoint: 'Koshi Project',
    endPoint: 'College',
    color: '#34D399',
    description: 'Biratnagar double-shift route (2026). Contact: Pradip Mandal.',
    contactNumbers: ['9807322620', '9800923393'],
    shifts: {
      MORNING: { pickupTime: '06:45', dropTime: '12:30', stops: [
        ['Koshi Project', '06:45'], ['Kanchanbari', '06:50'], ['Rani', '06:55'], ['Birat Chowk', '07:00'],
        ['Mahendra Chowk', '07:10'], ['Oil Nigam', '07:15'], ['Nimuwa', '07:25'], ['College', '07:50'],
      ] },
      DAY: { pickupTime: '10:45', dropTime: '16:00', stops: [
        ['Koshi Project', '10:45'], ['Kanchanbari', '10:50'], ['Rani', '10:55'], ['Birat Chowk', '11:00'],
        ['Mahendra Chowk', '11:10'], ['Oil Nigam', '11:15'], ['Nimuwa', '11:25'], ['College', '11:50'],
      ] },
    },
  },
  {
    code: 'DS-IRW',
    name: 'Inaruwa Bus Route',
    startPoint: 'Jhakan Jhora',
    endPoint: 'College',
    color: '#FBBF24',
    description: 'Inaruwa double-shift route (2026).',
    contactNumbers: ['9815327027', '9804308878'],
    shifts: {
      MORNING: { pickupTime: '06:45', dropTime: '12:30', stops: [
        ['Jhakan Jhora', '06:45'], ['Madhumalla', '06:55'], ['Madhuban Chowk', '07:05'], ['Sattar Chowk', '07:15'],
        ['Inaruwa Bus Park', '07:25'], ['Inaruwa Campus', '07:30'], ['Halgada', '07:40'], ['College', '07:50'],
      ] },
      DAY: { pickupTime: '10:45', dropTime: '16:00', stops: [
        ['Jhakan Jhora', '10:45'], ['Madhumalla', '10:55'], ['Madhuban Chowk', '11:05'], ['Sattar Chowk', '11:15'],
        ['Inaruwa Bus Park', '11:25'], ['Inaruwa Campus', '11:30'], ['Halgada', '11:40'], ['College', '11:50'],
      ] },
    },
  },
  {
    code: 'DS-DMK',
    name: 'Damak Bus Route',
    startPoint: 'Kerkha',
    endPoint: 'Gachhiya',
    color: '#FB7185',
    description: 'Damak double-shift route (2026).',
    contactNumbers: ['9842636374', '9804994584'],
    shifts: {
      MORNING: { pickupTime: '06:00', dropTime: '12:30', stops: [
        ['Kerkha', '06:00'], ['Beldangi', '06:10'], ['Damak Campus', '06:20'], ['Kankai Campus', '06:25'],
        ['Damak Buspark', '06:30'], ['Holi Chowk', '06:35'], ['Damak chowk', '06:40'], ['Sano Sadak', '06:45'],
        ['Sivasatakshi', '06:50'], ['Duhabi Chok', '07:00'], ['Sadak Chowk', '07:10'], ['Itahari Bus Park', '07:20'],
        ['Sahid Chowk', '07:30'], ['Sathi Petrol Pump', '07:35'], ['Kanchhi chowk', '07:40'], ['Sundar Haraicha Chowk', '07:45'], ['Gachhiya', '07:50'],
      ] },
      DAY: { pickupTime: '10:00', dropTime: '16:00', stops: [
        ['Kerkha', '10:00'], ['Beldangi', '10:10'], ['Damak Campus', '10:20'], ['Kankai Campus', '10:25'],
        ['Damak Buspark', '10:30'], ['Holi Chowk', '10:35'], ['Damak chowk', '10:40'], ['Sano Sadak', '10:45'],
        ['Sivasatakshi', '10:50'], ['Duhabi Chok', '11:00'], ['Sadak Chowk', '11:10'], ['Itahari Bus Park', '11:20'],
        ['Sahid Chowk', '11:30'], ['Sathi Petrol Pump', '11:35'], ['Kanchhi chowk', '11:40'], ['Sundar Haraicha Chowk', '11:45'], ['Gachhiya', '11:50'],
      ] },
    },
  },
];

async function ensureRoute(db, def, tenantId = null) {
  const existing = await db.get('SELECT * FROM routes WHERE code = ? AND (tenant_id <=> ?)', def.code, tenantId);
  const desc = `${def.description} Contact: ${def.contactNumbers.join(', ')}.`;
  if (existing) {
    await db.run(
      `UPDATE routes SET name=?, description=?, start_point=?, end_point=?, shift='BOTH', departure_time=?, arrival_time=?, color=?, is_active=1, tenant_id=?, updated_at=NOW() WHERE id=?`,
      def.name, desc, def.startPoint, def.endPoint, def.shifts.MORNING.pickupTime, def.shifts.DAY.dropTime, def.color, tenantId, existing.id,
    );
    return existing.id;
  }
  const result = await db.run(
    `INSERT INTO routes (code, name, description, start_point, end_point, shift, departure_time, arrival_time, color, is_active, tenant_id)
     VALUES (?, ?, ?, ?, ?, 'BOTH', ?, ?, ?, 1, ?)`,
    def.code, def.name, desc, def.startPoint, def.endPoint, def.shifts.MORNING.pickupTime, def.shifts.DAY.dropTime, def.color, tenantId,
  );
  return Number(result.lastInsertRowid);
}

async function replaceStops(db, routeId, shiftKey, stops) {
  // Keep per-shift stop times for the double-shift timetable.
  await db.run('DELETE FROM route_shift_stops WHERE route_id = ? AND shift_key = ?', routeId, shiftKey);
  for (let i = 0; i < stops.length; i += 1) {
    const [name, time] = stops[i];
    await db.run(
      'INSERT INTO route_shift_stops (route_id, shift_key, sequence, name, scheduled_time) VALUES (?, ?, ?, ?, ?)',
      routeId, shiftKey, i + 1, name, time,
    );
  }
  // Backward-compatible route_stops mirror uses MORNING times.
  if (shiftKey === 'MORNING') {
    await db.run('DELETE FROM route_stops WHERE route_id = ?', routeId);
    for (let i = 0; i < stops.length; i += 1) {
      const [name, time] = stops[i];
      await db.run('INSERT INTO route_stops (route_id, sequence, name, scheduled_time) VALUES (?, ?, ?, ?)', routeId, i + 1, name, time);
    }
  }
}

export async function ensureDoubleShiftTemplates(db = getDb(), { tenantId = null } = {}) {
  const summary = [];
  for (const def of DOUBLE_SHIFT_ROUTES) {
    const routeId = await ensureRoute(db, def, tenantId);
    for (const shiftKey of ['MORNING', 'DAY']) {
      const shift = def.shifts[shiftKey];
      await replaceStops(db, routeId, shiftKey, shift.stops);
      await db.run(
        `INSERT INTO route_shift_templates
          (route_id, tenant_id, shift_key, label, pickup_time, drop_time, operates_sun, operates_mon, operates_tue, operates_wed, operates_thu, operates_fri, operates_sat, is_active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1,1,1,1,1,1,0, 1, NOW())
         ON DUPLICATE KEY UPDATE
          tenant_id=VALUES(tenant_id), label=VALUES(label), pickup_time=VALUES(pickup_time), drop_time=VALUES(drop_time),
          operates_sun=1,operates_mon=1,operates_tue=1,operates_wed=1,operates_thu=1,operates_fri=1,operates_sat=0,
          is_active=1, updated_at=NOW()`,
        routeId, tenantId, shiftKey, SHIFT_DEFAULTS[shiftKey].label, shift.pickupTime, shift.dropTime,
      );
    }
    summary.push({ code: def.code, routeId });
  }
  return summary;
}

function templateOperatesOn(template, isoDate) {
  const day = nptWeekday(isoDate);
  const map = [template.operates_sun, template.operates_mon, template.operates_tue, template.operates_wed, template.operates_thu, template.operates_fri, template.operates_sat];
  return Boolean(map[day]);
}

async function findOverride(db, { tenantId, routeId, shiftKey, serviceDate }) {
  return db.get(
    `SELECT * FROM route_schedule_overrides
      WHERE is_active = 1
        AND start_date <= ? AND end_date >= ?
        AND (tenant_id <=> ? OR tenant_id IS NULL)
        AND (route_id IS NULL OR route_id = ?)
        AND (shift_key IS NULL OR shift_key = ?)
      ORDER BY (route_id = ?) DESC, (shift_key = ?) DESC, (tenant_id <=> ?) DESC, id DESC
      LIMIT 1`,
    serviceDate, serviceDate, tenantId ?? null, routeId, shiftKey, routeId, shiftKey, tenantId ?? null,
  );
}

export async function generateRunsForDate(db = getDb(), serviceDate, { tenantId = null, actorId = null } = {}) {
  if (!isOperatingDate(serviceDate)) return { serviceDate, created: 0, updated: 0, skipped: 'non-operating-day' };

  const normalizedDate = String(serviceDate).slice(0, 10);
  const params = [];
  let tenantClause = '';
  if (tenantId) {
    tenantClause = `AND (r.tenant_id <=> ? OR t.tenant_id <=> ? OR (r.tenant_id IS NULL AND t.tenant_id IS NULL))`;
    params.push(tenantId, tenantId);
  }

  const templates = await db.all(
    `SELECT t.*, r.tenant_id AS route_tenant_id, r.is_active AS route_active
       FROM route_shift_templates t
       JOIN routes r ON r.id = t.route_id
      WHERE t.is_active = 1 AND r.is_active = 1 ${tenantClause}
      ORDER BY r.code ASC, t.shift_key ASC`,
    ...params,
  );

  let created = 0; let updated = 0;
  for (const t of templates) {
    if (!templateOperatesOn(t, normalizedDate)) continue;
    // Canonical tenant comes from the route (source of truth for campus isolation).
    const effectiveTenant = t.route_tenant_id ?? t.tenant_id ?? tenantId ?? null;
    if (tenantId && effectiveTenant && effectiveTenant !== tenantId) continue;

    const override = await findOverride(db, { tenantId: effectiveTenant, routeId: t.route_id, shiftKey: t.shift_key, serviceDate: normalizedDate });
    const pickupTime = normalizeTime(override?.pickup_time) || normalizeTime(t.pickup_time);
    const dropTime = normalizeTime(override?.drop_time) || normalizeTime(t.drop_time) || SHIFT_DEFAULTS[t.shift_key]?.defaultDrop;
    if (!pickupTime || !dropTime) continue;

    const status = computeRunStatus({ serviceDate: normalizedDate, pickupTime, dropTime });
    const existing = await db.get(
      `SELECT id, bus_id, tenant_id FROM route_runs
        WHERE route_id = ? AND shift_key = ? AND DATE(service_date) = ?
        ORDER BY id DESC LIMIT 1`,
      t.route_id, t.shift_key, normalizedDate,
    );

    if (existing) {
      await db.run(
        `UPDATE route_runs
            SET tenant_id=COALESCE(?, tenant_id), pickup_time=?, drop_time=?, status=?, source=?, override_id=?, updated_at=NOW()
          WHERE id=?`,
        effectiveTenant ?? existing.tenant_id ?? null, pickupTime, dropTime, status, override ? 'OVERRIDE' : 'AUTO', override?.id ?? null, existing.id,
      );
      updated += 1;
    } else {
      await db.run(
        `INSERT INTO route_runs
          (tenant_id, route_id, bus_id, shift_key, service_date, pickup_time, drop_time, status, source, override_id, notes, generated_at, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NOW(), NOW(), NOW())`,
        effectiveTenant, t.route_id, t.shift_key, normalizedDate, pickupTime, dropTime, status, override ? 'OVERRIDE' : 'AUTO', override?.id ?? null,
      );
      created += 1;
    }
  }
  return { serviceDate: normalizedDate, created, updated, total: created + updated };
}

export async function syncRunStatuses(db = getDb(), { tenantId = null } = {}) {
  const rows = await db.all(
    `SELECT id, tenant_id, service_date, pickup_time, drop_time, status FROM route_runs
      WHERE status <> 'COMPLETED' OR service_date >= DATE_SUB(CURDATE(), INTERVAL 2 DAY)
      ${tenantId ? 'AND tenant_id <=> ?' : ''}`,
    ...(tenantId ? [tenantId] : []),
  );
  let changed = 0;
  for (const row of rows) {
    const next = computeRunStatus({ serviceDate: String(row.service_date).slice(0, 10), pickupTime: row.pickup_time, dropTime: row.drop_time });
    if (next !== row.status) {
      await db.run('UPDATE route_runs SET status=?, updated_at=NOW() WHERE id=?', next, row.id);
      changed += 1;
      hub.broadcast('fleet', 'route_run_updated', { action: 'status', id: row.id, status: next }, row.tenant_id ?? null);
    }
  }
  return { changed };
}

export async function autoGenerateUpcomingRuns(db = getDb()) {
  const now = nptNowParts();
  const today = now.isoDate;
  // After 18:00 NPT generate next operating day; also ensure today exists.
  const targets = [today];
  if (now.hour >= 18) targets.push(nextOperatingDate(today, { includeFrom: false }));
  const results = [];
  for (const date of targets) {
    if (!isOperatingDate(date)) continue;
    results.push(await generateRunsForDate(db, date, {}));
  }
  const synced = await syncRunStatuses(db, {});
  return { at: nowNptStamp(), targets, results, synced };
}

let schedulerTimer = null;
let lastAutoKey = null;

export function startScheduleEngine() {
  if (schedulerTimer) return;
  const tick = async () => {
    try {
      const db = getDb();
      const now = nptNowParts();
      // Ensure timetable templates exist (idempotent) before generation.
      await ensureDoubleShiftTemplates(db, { tenantId: null }).catch(() => {});
      await syncRunStatuses(db, {});
      // Run once after 18:00 NPT per day.
      if (now.hour >= 18) {
        const key = `${now.isoDate}:after18`;
        if (lastAutoKey !== key) {
          await autoGenerateUpcomingRuns(db);
          lastAutoKey = key;
        }
      } else {
        // Also ensure today's runs exist (startup/reconciliation) without allocating buses.
        if (isOperatingDate(now.isoDate)) {
          await generateRunsForDate(db, now.isoDate, {});
        }
      }
    } catch (error) {
      process.stderr.write(`[schedule-engine] ${error.message}\n`);
    }
  };
  // Startup reconciliation + periodic checks.
  tick();
  schedulerTimer = setInterval(tick, 60_000);
  schedulerTimer.unref?.();
}

export function stopScheduleEngine() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}
