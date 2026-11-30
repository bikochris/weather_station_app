"""Rebuildable, bounded-memory index of saved observation upload sources."""
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from .data_upload_engine import parse_source
from .observation_storage import STORAGE_ROOT


def open_index(root=None):
    root = Path(root or STORAGE_ROOT)
    root.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(root / "analysis-cache.sqlite", timeout=30)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA cache_size=-32768")
    connection.execute("""CREATE TABLE IF NOT EXISTS observations (
        station TEXT, element TEXT, stamp TEXT, value REAL, run_id INTEGER,
        PRIMARY KEY(station,element,stamp)) WITHOUT ROWID""")
    connection.execute("CREATE INDEX IF NOT EXISTS analysis_time ON observations(stamp,station,element)")
    connection.execute("""CREATE TABLE IF NOT EXISTS indexed_runs (
        run_id INTEGER PRIMARY KEY, invalid_rows INTEGER NOT NULL)""")
    return connection


def index_source(connection, run_id, source, filename):
    if connection.execute("SELECT 1 FROM indexed_runs WHERE run_id=?", (run_id,)).fetchone():
        return
    parsed = parse_source(source, filename)
    try:
        lookup = parsed["minute_observations"]
        if hasattr(lookup, "store"):
            rows = lookup.store.connection.execute(
                "SELECT station,element,day,slot,value FROM observations WHERE kind=0 AND value IS NOT NULL")
        else:
            rows = ((station, element, day.isoformat(), slot, value)
                for (station, element, day, slot), value in lookup.items() if value is not None)
        batch = []
        connection.execute("BEGIN IMMEDIATE")
        with connection:
            if connection.execute("SELECT 1 FROM indexed_runs WHERE run_id=?", (run_id,)).fetchone():
                return
            for station, element, day, slot, value in rows:
                stamp = f"{day} {slot // 60:02d}:{slot % 60:02d}"
                batch.append((station, element, stamp, value, run_id))
                if len(batch) >= 10000:
                    _insert(connection, batch)
                    batch.clear()
            if batch:
                _insert(connection, batch)
            connection.execute("INSERT INTO indexed_runs VALUES (?,?)",
                               (run_id, parsed["invalid_rows"]))
    finally:
        if parsed.get("close"):
            parsed["close"]()


def _insert(connection, rows):
    connection.executemany("""INSERT INTO observations VALUES (?,?,?,?,?)
        ON CONFLICT(station,element,stamp) DO UPDATE SET value=excluded.value,run_id=excluded.run_id
        WHERE excluded.run_id>observations.run_id""", rows)


def uploaded_data_counts(connection, stations, month_from=None, month_to=None, categories=()):
    """Count deduplicated numeric observations by registry category and month."""
    def month(value):
        if value is None:
            return None
        if len(value) != 7 or value[4] != "-" or not value[:4].isdigit() or not value[5:].isdigit():
            raise ValueError("Use YYYY-MM for month filters")
        parsed = datetime.strptime(value, "%Y-%m")
        return parsed.strftime("%Y-%m")

    first, last = month(month_from), month(month_to)
    if first and last and first > last:
        raise ValueError("From month must not be after To month")
    registry = {str(station["station_code"]): station["station_category"] for station in stations}
    selected = set(categories)
    where, params = [], []
    if first:
        where.append("stamp >= ?")
        params.append(first + "-01 00:00")
    if last:
        year, number = map(int, last.split("-"))
        next_month = f"{year + (number == 12):04d}-{number % 12 + 1:02d}-01 00:00"
        where.append("stamp < ?")
        params.append(next_month)
    query = "SELECT station, substr(stamp,1,7) AS month, COUNT(*) FROM observations"
    if where:
        query += " WHERE " + " AND ".join(where)
    query += " GROUP BY station, substr(stamp,1,7)"
    totals = {}
    for code, record_month, count in connection.execute(query, params):
        category = registry.get(code)
        if category is None or selected and category not in selected:
            continue
        key = record_month, category
        totals[key] = totals.get(key, 0) + count
    return [dict(record_month=record_month, station_category=category,
                 station_categories=[category], record_count=count, entry_type="uploaded")
            for (record_month, category), count in sorted(totals.items(), reverse=True)]


def uploaded_reporting_stations(connection, stations):
    """Return one reporting count per month from the uploaded observation index.

    A station is counted once in a month when it has at least one saved numeric
    observation.  Only station codes supplied by the current station registry are
    included, so stale or unknown codes in an uploaded file cannot inflate the
    reporting status.
    """
    registered_codes = {str(station["station_code"]) for station in stations}
    reported = {}
    for station_code, report_month in connection.execute(
        "SELECT station, substr(stamp, 1, 7) FROM observations GROUP BY station, substr(stamp, 1, 7)"
    ):
        if station_code not in registered_codes:
            continue
        reported.setdefault(report_month, set()).add(station_code)
    return [
        dict(report_month=report_month, reported_stations=len(station_codes),
             station_codes=sorted(station_codes))
        for report_month, station_codes in sorted(reported.items(), reverse=True)
    ]


def uploaded_element_extremes(connection, stations, start=None, end=None):
    """Return numeric minima and maxima per registered station and element.

    Date inputs are inclusive calendar days.  The index only contains numeric
    uploaded values, so a returned row always represents actual observations.
    """
    def day(value, label):
        if value is None:
            return None
        try:
            return datetime.strptime(value, "%Y-%m-%d").date()
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Use YYYY-MM-DD for {label}") from exc

    first, last = day(start, "the start day"), day(end, "the end day")
    if first and last and first > last:
        raise ValueError("Start day must not be after end day")
    registry = {str(station["station_code"]): station for station in stations}
    if not registry:
        return []
    where = ["station IN (" + ",".join("?" for _ in registry) + ")"]
    params = list(registry)
    if first:
        where.append("stamp >= ?")
        params.append(first.isoformat() + " 00:00")
    if last:
        where.append("stamp < ?")
        params.append((last + timedelta(days=1)).isoformat() + " 00:00")
    query = """WITH filtered AS (
            SELECT station, element, stamp, value FROM observations WHERE """ + " AND ".join(where) + """
        ), grouped AS (
            SELECT station, element, MIN(value) AS minimum, MAX(value) AS maximum,
                COUNT(*) AS readings, MIN(stamp) AS first_at, MAX(stamp) AS last_at
            FROM filtered GROUP BY station, element
        ), minimums AS (
            SELECT filtered.station, filtered.element, MIN(filtered.stamp) AS minimum_at
            FROM filtered JOIN grouped ON grouped.station = filtered.station
                AND grouped.element = filtered.element AND grouped.minimum = filtered.value
            GROUP BY filtered.station, filtered.element
        ), maximums AS (
            SELECT filtered.station, filtered.element, MAX(filtered.stamp) AS maximum_at
            FROM filtered JOIN grouped ON grouped.station = filtered.station
                AND grouped.element = filtered.element AND grouped.maximum = filtered.value
            GROUP BY filtered.station, filtered.element
        )
        SELECT grouped.station, grouped.element, grouped.minimum, grouped.maximum,
            grouped.readings, grouped.first_at, grouped.last_at, minimums.minimum_at, maximums.maximum_at
        FROM grouped JOIN minimums ON minimums.station = grouped.station AND minimums.element = grouped.element
            JOIN maximums ON maximums.station = grouped.station AND maximums.element = grouped.element"""
    rows = []
    for (station_code, element_id, minimum, maximum, readings, first_at, last_at,
         minimum_at, maximum_at) in connection.execute(query, params):
        station = registry[station_code]
        rows.append(dict(
            station_code=station_code,
            station_name=station.get("station_name") or station_code,
            station_category=station.get("station_category"),
            district=station.get("district"),
            element_id=str(element_id),
            minimum=minimum,
            maximum=maximum,
            minimum_at=minimum_at,
            maximum_at=maximum_at,
            readings=readings,
            first_at=first_at,
            last_at=last_at,
        ))
    return sorted(rows, key=lambda row: (row["station_name"].casefold(), row["element_id"]))


def stored_source(run):
    import json
    snapshot = json.loads(run["config_snapshot"]) if run.get("config_snapshot") else {}
    key = snapshot.get("source_file", {}).get("storage_key")
    if key:
        if Path(key).name != key or "/" in key or "\\" in key:
            raise ValueError("Invalid observation source storage reference")
        source = STORAGE_ROOT / key
        if not source.is_file():
            raise ValueError("A saved observation source is missing. Restore its observation storage backup.")
        return source
    if not run.get("source_data"):
        raise ValueError("A saved observation source is missing. Restore its database backup.")
    return run["source_data"]


def time_range(start, end, connection, station_codes, days=False):
    """UI dates are local station times; the exclusive end avoids double counting."""
    if not station_codes:
        latest = None
    else:
        marks = ",".join("?" for _ in station_codes)
        latest = connection.execute(f"SELECT MAX(stamp) FROM observations WHERE station IN ({marks})", station_codes).fetchone()[0]
    def stamp(value):
        result = datetime.fromisoformat(value)
        if result.tzinfo is not None:
            raise ValueError("Use station local dates and times without a timezone suffix")
        return result.replace(second=0, microsecond=0)
    stop = stamp(end) if end else (stamp(latest) + timedelta(minutes=1) if latest else datetime.now().replace(second=0,microsecond=0))
    begin = stamp(start) if start else (stop - timedelta(days=31)).replace(hour=0,minute=0)
    if days:
        stop = (stamp(end or latest).replace(hour=0, minute=0) if end or latest else stop.replace(hour=0, minute=0)) + timedelta(days=1)
        begin = stamp(start).replace(hour=0,minute=0) if start else (stop - timedelta(days=31))
    if begin >= stop:
        raise ValueError("Start day must not be after end day" if days else "From must be before To (To is exclusive)")
    if (stop - begin).days > 3660:
        raise ValueError("Select at most ten years at a time")
    return begin.strftime("%Y-%m-%d %H:%M"), stop.strftime("%Y-%m-%d %H:%M")
