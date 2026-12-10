import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { approvePlan, calculatePlan, openDatabase, registerRequest } from './planner.mjs';

const date = '2026-12-10';
const sizes = [2, 50, 200];
const sampleCount = 7;

async function run(size) {
  const db = await openDatabase();
  try {
    await db.exec("INSERT INTO consumer VALUES ('C', 'Synthetic')");
    await db.query(
      "INSERT INTO supply_object SELECT 'O-' || n, 'C' FROM generate_series(1, $1::integer) AS n",
      [size],
    );
    await db.query(
      "INSERT INTO reading SELECT 'O-' || n, $2::date - d, h, 4 + d"
      + " FROM generate_series($1::integer + 1, $1::integer * 2) AS n"
      + " CROSS JOIN generate_series(1, 3) AS d"
      + " CROSS JOIN generate_series(0, 23) AS h",
      [size / 2, date],
    );
    const registerStart = performance.now();
    for (let n = 1; n <= size / 2; n++) {
      const result = await registerRequest(db, {
        id: 'R-' + n, objectId: 'O-' + n, date,
        revision: 1, hourly: Array(24).fill(11),
      });
      assert.equal(result.status, 'accepted');
    }
    const registerMs = performance.now() - registerStart;
    const elapsed = [];
    let finalPlan;
    for (let n = 0; n < sampleCount + 2; n++) {
      const start = performance.now();
      finalPlan = await calculatePlan(db, date);
      assert.equal(finalPlan.hours, size * 24);
      assert.equal(finalPlan.forecast_hours, size * 12);
      assert.equal(Number(finalPlan.total_kwh), size * 204);
      assert.equal((await approvePlan(db, finalPlan.id)).status, 'approved');
      if (n >= 2) elapsed.push(performance.now() - start);
    }
    elapsed.sort((a, b) => a - b);
    const { rows: [row] } = await db.query(
      "SELECT COUNT(*)::integer AS approved FROM supply_plan WHERE status = 'approved'",
    );
    assert.equal(row.approved, 1);
    console.log([
      size, size / 2, finalPlan.hours, finalPlan.forecast_hours,
      finalPlan.total_kwh, registerMs.toFixed(1), elapsed[3].toFixed(1),
      elapsed.at(-1).toFixed(1), row.approved,
    ].join('\t'));
  } finally {
    await db.close();
  }
}

console.log('objects\trequests\trows\tforecast\tkwh\tintake_ms\tmedian_ms\tmax_ms\tapproved');
for (const size of sizes) await run(size);
