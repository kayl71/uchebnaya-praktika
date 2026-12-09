import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

export async function openDatabase() {
  const db = new PGlite();
  try {
    const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
    await db.exec(schema);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function registerRequest(db, input) {
  const { id, objectId, date, revision, hourly } = input ?? {};
  const valid = typeof id === 'string' && id.trim() !== ''
    && typeof objectId === 'string' && objectId.trim() !== ''
    && validDate(date) && Number.isInteger(revision)
    && revision > 0 && revision <= 2_147_483_647
    && Array.isArray(hourly) && hourly.length === 24
    && Array.from(hourly).every((value) => Number.isFinite(value)
      && value >= 0 && value <= 9_999_999_999.99
      && Number(value.toFixed(2)) === value);
  if (!valid) return { status: 'rejected', reason: 'invalid_input' };

  return db.transaction(async (tx) => {
    const existing = await tx.query(
      `SELECT r.object_id, r.target_date::text AS date, r.revision,
              ARRAY_AGG(h.kwh ORDER BY h.hour) AS hourly
       FROM request r JOIN request_hour h ON h.request_id = r.id
       WHERE r.id = $1 GROUP BY r.id`, [id],
    );
    if (existing.rows.length) {
      const saved = existing.rows[0];
      const same = saved.object_id === objectId && saved.date === date
        && saved.revision === revision
        && saved.hourly.every((value, hour) => Number(value) === hourly[hour]);
      return same ? { status: 'duplicate', id }
        : { status: 'rejected', reason: 'conflicting_id' };
    }

    const objects = await tx.query(
      'SELECT id FROM supply_object WHERE id = $1', [objectId],
    );
    if (!objects.rows.length) return { status: 'rejected', reason: 'unknown_object' };
    const latest = await tx.query(
      `SELECT COALESCE(MAX(revision), 0) AS revision FROM request
       WHERE object_id = $1 AND target_date = $2`, [objectId, date],
    );
    if (revision <= latest.rows[0].revision) {
      return { status: 'rejected', reason: 'old_revision' };
    }

    await tx.query(
      `INSERT INTO request (id, object_id, target_date, revision)
       VALUES ($1, $2, $3, $4)`, [id, objectId, date, revision],
    );
    await tx.query(
      `INSERT INTO request_hour (request_id, hour, kwh)
       SELECT $1, ordinality - 1, kwh
       FROM unnest($2::numeric[]) WITH ORDINALITY AS values_by_hour(kwh, ordinality)`,
      [id, hourly],
    );
    await tx.query(
      `UPDATE supply_plan SET status = 'stale'
       WHERE target_date = $1 AND status = 'draft'`, [date],
    );
    return { status: 'accepted', id };
  });
}

export async function hourlyValues(db, date) {
  const { rows } = await db.query(
    `WITH latest AS (
       SELECT DISTINCT ON (object_id) object_id, id
       FROM request WHERE target_date = $1::date
       ORDER BY object_id, revision DESC
     ), forecast AS (
       SELECT object_id, hour, ROUND(AVG(kwh), 2) AS kwh,
              COUNT(*)::integer AS history_count
       FROM reading WHERE meter_date >= $1::date - 7 AND meter_date < $1::date
       GROUP BY object_id, hour HAVING COUNT(*) >= 3
     )
     SELECT o.id AS object_id, hours.hour,
            COALESCE(h.kwh, f.kwh) AS kwh, h.request_id,
            CASE WHEN h.request_id IS NULL THEN f.history_count END AS history_count
     FROM supply_object o CROSS JOIN generate_series(0, 23) AS hours(hour)
     LEFT JOIN latest l ON l.object_id = o.id
     LEFT JOIN request_hour h ON h.request_id = l.id AND h.hour = hours.hour
     LEFT JOIN forecast f ON f.object_id = o.id AND f.hour = hours.hour
     ORDER BY o.id, hours.hour`, [date],
  );
  return rows;
}

export async function calculatePlan(db, date) {
  if (!validDate(date)) return { status: 'rejected', reason: 'invalid_date' };
  return db.transaction(async (tx) => {
    await tx.query(
      `UPDATE supply_plan SET status = 'stale'
       WHERE target_date = $1 AND status = 'draft'`, [date],
    );
    const values = await hourlyValues(tx, date);
    const missing = values.filter((row) => row.kwh === null);
    if (!values.length || missing.length) {
      return { status: 'incomplete', missing: missing.length };
    }
    const { rows: [plan] } = await tx.query(
      `INSERT INTO supply_plan (target_date, status)
       VALUES ($1, 'draft') RETURNING id`, [date],
    );
    await tx.query(
      `INSERT INTO plan_hour
         (plan_id, object_id, hour, kwh, source, request_id, history_count)
       SELECT $1, v.object_id, v.hour, v.kwh,
              CASE WHEN v.request_id IS NULL THEN 'forecast' ELSE 'request' END,
              v.request_id, v.history_count
       FROM jsonb_to_recordset($2::jsonb)
          AS v(object_id text, hour smallint, kwh numeric,
               request_id text, history_count integer)`,
      [plan.id, JSON.stringify(values)],
    );
    const { rows: [summary] } = await tx.query(
      `SELECT SUM(kwh)::text AS total_kwh, COUNT(*)::integer AS hours,
              COUNT(*) FILTER (WHERE source = 'forecast')::integer AS forecast_hours
       FROM plan_hour WHERE plan_id = $1`, [plan.id],
    );
    return { status: 'draft', id: plan.id, ...summary };
  });
}

export async function approvePlan(db, id) {
  return db.transaction(async (tx) => {
    const { rows: [plan] } = await tx.query(
      'SELECT target_date::text AS date, status FROM supply_plan WHERE id = $1',
      [id],
    );
    if (plan?.status === 'approved') return { status: 'approved', id };
    if (plan?.status !== 'draft') return { status: 'rejected', reason: 'not_current_draft' };
    await tx.query(
      `UPDATE supply_plan SET status = 'superseded'
       WHERE target_date = $1 AND status = 'approved'`, [plan.date],
    );
    await tx.query("UPDATE supply_plan SET status = 'approved' WHERE id = $1", [id]);
    return { status: 'approved', id };
  });
}
