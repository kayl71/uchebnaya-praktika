import { readFile } from 'node:fs/promises';
import {
  approvePlan, calculatePlan, hourlyValues, openDatabase, registerRequest,
} from './planner.mjs';

const date = '2026-12-10';
const defaultRequests = [
  { id: 'A-1', objectId: 'A', date, revision: 1, hourly: Array(24).fill(10) },
  { id: 'A-2', objectId: 'A', date, revision: 2, hourly: Array(24).fill(11) },
];
const requestFile = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
const input = requestFile ? JSON.parse(await readFile(requestFile, 'utf8')) : {
  date, requests: defaultRequests,
};
const db = await openDatabase();
try {
  await db.exec(await readFile(new URL('./fixture.sql', import.meta.url), 'utf8'));
  const { rows: [{ version }] } = await db.query('SELECT version()');
  console.log(version.split(' on ')[0]);
  for (const request of input.requests) {
    console.log('request', JSON.stringify(await registerRequest(db, request)));
  }
  const plan = await calculatePlan(db, input.date);
  console.log('plan', JSON.stringify(plan));
  if (process.argv.includes('--approve') && plan.status === 'draft') {
    console.log('specialist', JSON.stringify(await approvePlan(db, plan.id)));
  }
  const { rows } = await db.query(
    `SELECT r.id, r.revision, COUNT(h.hour)::integer AS hours,
            SUM(h.kwh)::text AS total_kwh
     FROM request r JOIN request_hour h ON h.request_id = r.id
     GROUP BY r.id ORDER BY r.revision`,
  );
  for (const row of rows) console.log('sql', JSON.stringify(row));
  if (process.argv.includes('--benchmark')) {
    for (let i = 0; i < 20; i++) await hourlyValues(db, input.date);
    const started = performance.now();
    for (let i = 0; i < 100; i++) await hourlyValues(db, input.date);
    console.log('benchmark', JSON.stringify({
      operation: 'hourly values query', runs: 100,
      mean_ms: +((performance.now() - started) / 100).toFixed(2),
    }));
  }
} finally {
  await db.close();
}
