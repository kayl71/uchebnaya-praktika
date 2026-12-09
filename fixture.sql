INSERT INTO consumer VALUES ('C-01', 'Учебный потребитель');
INSERT INTO supply_object VALUES ('A', 'C-01'), ('B', 'C-01');

INSERT INTO reading (object_id, meter_date, hour, kwh)
SELECT 'B', DATE '2026-12-10' - offset_days, hour, 4 + offset_days
FROM generate_series(1, 3) AS dates(offset_days)
CROSS JOIN generate_series(0, 23) AS hours(hour);
