import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { approvePlan, calculatePlan, openDatabase, registerRequest } from './planner.mjs';

const date = '2026-12-10';
const request = (overrides = {}) => ({
  id: 'A-1', objectId: 'A', date, revision: 1, hourly: Array(24).fill(10),
  ...overrides,
});
let db;
beforeEach(async () => {
  db = await openDatabase();
  await db.exec(await readFile(new URL('./fixture.sql', import.meta.url), 'utf8'));
});
afterEach(async () => db.close());

test('T01: request enters the register with 24 hourly values', async () => {
  assert.equal((await registerRequest(db, request())).status, 'accepted');
  const { rows: [row] } = await db.query(
    'SELECT COUNT(*)::integer AS count, SUM(kwh)::text AS sum FROM request_hour',
  );
  assert.deepEqual(row, { count: 24, sum: '240.00' });
});

test('T02: invalid date, negative volume and short request are rejected', async () => {
  for (const invalid of [
    request({ date: '2026-02-30' }),
    request({ hourly: Array(24).fill(-1) }),
    request({ hourly: [1] }),
  ]) {
    assert.equal((await registerRequest(db, invalid)).reason, 'invalid_input');
  }
  const { rows: [row] } = await db.query('SELECT COUNT(*)::integer AS count FROM request');
  assert.equal(row.count, 0);
});

test('T03: exact duplicate is idempotent and a conflicting ID is rejected', async () => {
  await registerRequest(db, request());
  assert.equal((await registerRequest(db, request())).status, 'duplicate');
  const conflicting = await registerRequest(db, request({ hourly: Array(24).fill(12) }));
  assert.equal(conflicting.reason, 'conflicting_id');
  const { rows: [row] } = await db.query('SELECT COUNT(*)::integer AS count FROM request');
  assert.equal(row.count, 1);
});

test('T04: only the latest revision contributes to the plan', async () => {
  await registerRequest(db, request());
  await registerRequest(db, request({ id: 'A-2', revision: 2, hourly: Array(24).fill(11) }));
  assert.equal((await registerRequest(db, request({ id: 'A-old' }))).reason, 'old_revision');
  const plan = await calculatePlan(db, date);
  assert.equal(plan.total_kwh, '408.00');
  const { rows: [row] } = await db.query(
    "SELECT COUNT(*)::integer AS count FROM plan_hour WHERE request_id = 'A-1'",
  );
  assert.equal(row.count, 0);
});

test('T05: missing request is forecast from preceding readings only', async () => {
  await registerRequest(db, request());
  await db.query("INSERT INTO reading VALUES ('B', $1, 0, 10000)", [date]);
  const plan = await calculatePlan(db, date);
  assert.deepEqual(plan, {
    status: 'draft', id: 1, total_kwh: '384.00', hours: 48, forecast_hours: 24,
  });
  const { rows: [row] } = await db.query(
    `SELECT kwh::text, history_count FROM plan_hour
     WHERE object_id = 'B' AND hour = 0`,
  );
  assert.deepEqual(row, { kwh: '6.00', history_count: 3 });
});

test('T06: insufficient history preserves the last approved result', async () => {
  await registerRequest(db, request());
  const plan = await calculatePlan(db, date);
  await approvePlan(db, plan.id);
  await db.exec("DELETE FROM reading WHERE object_id = 'B' AND hour = 5");
  assert.deepEqual(await calculatePlan(db, date), { status: 'incomplete', missing: 1 });
  const { rows } = await db.query("SELECT id FROM supply_plan WHERE status = 'approved'");
  assert.deepEqual(rows, [{ id: plan.id }]);
});

test('T07: only a current draft can be confirmed by a specialist', async () => {
  await registerRequest(db, request());
  const first = await calculatePlan(db, date);
  await registerRequest(db, request({ id: 'A-2', revision: 2 }));
  assert.equal((await approvePlan(db, first.id)).reason, 'not_current_draft');
  const next = await calculatePlan(db, date);
  assert.equal((await approvePlan(db, next.id)).status, 'approved');
  const final = await calculatePlan(db, date);
  await approvePlan(db, final.id);
  const { rows } = await db.query('SELECT status FROM supply_plan ORDER BY id');
  assert.deepEqual(rows, [
    { status: 'stale' }, { status: 'superseded' }, { status: 'approved' },
  ]);
});

test('T08: PostgreSQL rolls back an invalid write', async () => {
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec("INSERT INTO consumer VALUES ('TEMP', 'Temporary')");
      await tx.exec("INSERT INTO reading VALUES ('B', '2026-12-01', 24, 1)");
    }),
    { code: '23514' },
  );
  const { rows } = await db.query("SELECT id FROM consumer WHERE id = 'TEMP'");
  assert.deepEqual(rows, []);
});
