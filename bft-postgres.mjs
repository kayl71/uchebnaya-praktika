import { readFile } from 'node:fs/promises';
import { calculatePlan, openDatabase, registerRequest } from './planner.mjs';

const date = '2026-12-10';
const db = await openDatabase();
try {
  const fixture = new URL('./fixture.sql', import.meta.url);
  await db.exec(await readFile(fixture, 'utf8'));
  await registerRequest(db, {
    id: 'A-2', objectId: 'A', date, revision: 2, hourly: Array(24).fill(11),
  });
  const plan = await calculatePlan(db, date);
  const statements = [
    'SELECT version();',
    'SELECT source, COUNT(*) AS hours, SUM(kwh) AS kwh',
    'FROM plan_hour GROUP BY source ORDER BY source;',
  ];
  const version = await db.query(statements[0]);
  console.log('> ' + statements[0]);
  console.log(version.rows[0].version.split(' on ')[0]);
  console.log('> ' + statements[1] + '\n  ' + statements[2]);
  console.log('source     hours  kwh');
  const { rows } = await db.query(statements.slice(1).join('\n'));
  for (const { source, hours, kwh } of rows) {
    console.log(source.padEnd(11) + String(hours).padEnd(7) + kwh);
  }
  if (plan.status !== 'draft' || plan.total_kwh !== '408.00') {
    throw new Error('The demonstration did not produce the expected plan');
  }
} finally {
  await db.close();
}
