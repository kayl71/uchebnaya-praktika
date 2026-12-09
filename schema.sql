CREATE TABLE consumer (
    id text PRIMARY KEY,
    name text NOT NULL
);

CREATE TABLE supply_object (
    id text PRIMARY KEY,
    consumer_id text NOT NULL REFERENCES consumer (id)
);

CREATE TABLE request (
    id text PRIMARY KEY,
    object_id text NOT NULL REFERENCES supply_object (id),
    target_date date NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    UNIQUE (object_id, target_date, revision)
);

CREATE TABLE request_hour (
    request_id text NOT NULL REFERENCES request (id),
    hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
    kwh numeric(12, 2) NOT NULL CHECK (kwh >= 0),
    PRIMARY KEY (request_id, hour)
);

CREATE TABLE reading (
    object_id text NOT NULL REFERENCES supply_object (id),
    meter_date date NOT NULL,
    hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
    kwh numeric(12, 2) NOT NULL CHECK (kwh >= 0),
    PRIMARY KEY (object_id, meter_date, hour)
);

CREATE TABLE supply_plan (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    target_date date NOT NULL,
    status text NOT NULL CHECK (
        status IN ('draft', 'stale', 'approved', 'superseded')
    )
);

CREATE UNIQUE INDEX one_approved_plan_per_day
    ON supply_plan (target_date) WHERE status = 'approved';

CREATE TABLE plan_hour (
    plan_id integer NOT NULL REFERENCES supply_plan (id),
    object_id text NOT NULL REFERENCES supply_object (id),
    hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
    kwh numeric(12, 2) NOT NULL CHECK (kwh >= 0),
    source text NOT NULL CHECK (source IN ('request', 'forecast')),
    request_id text,
    history_count integer,
    PRIMARY KEY (plan_id, object_id, hour),
    FOREIGN KEY (request_id, hour) REFERENCES request_hour (request_id, hour),
    CHECK (
        (source = 'request' AND request_id IS NOT NULL AND history_count IS NULL)
        OR
        (source = 'forecast' AND request_id IS NULL
         AND history_count IS NOT NULL AND history_count BETWEEN 3 AND 7)
    )
);
