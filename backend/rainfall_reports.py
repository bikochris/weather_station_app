"""Dated rainfall report uploads and accumulated station exports."""

import csv
import io
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

from fastapi import Depends, HTTPException, Query, Request
from fastapi.responses import Response
from openpyxl import Workbook, load_workbook


REPORT_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS rainfall_report_uploads (
        report_id INT AUTO_INCREMENT PRIMARY KEY,
        report_date DATE NOT NULL UNIQUE,
        filename VARCHAR(255) NOT NULL,
        station_count INT NOT NULL,
        uploaded_by_username VARCHAR(50),
        uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )""",
    """CREATE TABLE IF NOT EXISTS rainfall_report_readings (
        reading_id BIGINT AUTO_INCREMENT PRIMARY KEY,
        report_id INT NOT NULL,
        station_key VARCHAR(240) NOT NULL,
        station_name VARCHAR(100) NOT NULL,
        district VARCHAR(100) NOT NULL,
        latitude DECIMAL(10,7) NOT NULL,
        longitude DECIMAL(10,7) NOT NULL,
        rainfall_mm DECIMAL(12,3) NOT NULL,
        UNIQUE KEY uq_report_station (report_id, station_key),
        CONSTRAINT fk_rainfall_report FOREIGN KEY (report_id)
            REFERENCES rainfall_report_uploads(report_id) ON DELETE CASCADE
    )""",
)


def ensure_rainfall_tables(connection):
    cursor = connection.cursor()
    try:
        for statement in REPORT_SCHEMA:
            cursor.execute(statement)
    finally:
        cursor.close()


def station_key(name, district):
    return "|".join(" ".join(re.sub(r"[_-]+", " ", value.casefold()).split())
                    for value in (name, district))


def selected_values(value, casefold=False):
    values = {part.strip() for part in str(value or "").split(",") if part.strip()}
    return {item.casefold() for item in values} if casefold else values


def parse_rainfall_workbook(content):
    try:
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Upload a valid .xlsx rainfall workbook") from exc
    try:
        if len(workbook.worksheets) != 1:
            raise HTTPException(status_code=400, detail="Rainfall workbook must have one worksheet")
        sheet = workbook.active
        rows = sheet.iter_rows(values_only=True)
        header = next(rows, None)
        if not header:
            raise HTTPException(status_code=400, detail="Rainfall workbook is empty")
        normalized = [re.sub(r"[^a-z0-9]", "", str(value or "").casefold()) for value in header]
        required = ("stationname", "district", "latitude", "longitude", "rainfallmm")
        if any(normalized.count(name) != 1 for name in required):
            raise HTTPException(status_code=400, detail="Expected columns: Station_Name, District, Latitude, Longitude, Rainfall (mm)")
        columns = [normalized.index(name) for name in required]
        readings = []
        seen = set()
        for row_number, row in enumerate(rows, start=2):
            if not any(value is not None and str(value).strip() for value in row):
                continue
            if len(readings) >= 5000:
                raise HTTPException(status_code=400, detail="Limit a rainfall report to 5,000 stations")
            try:
                name, district, lat, lon, rain = (row[index] if index < len(row) else None for index in columns)
                name, district = str(name or "").strip(), str(district or "").strip()
                latitude, longitude, rainfall = (Decimal(str(value)) for value in (lat, lon, rain))
                if (not name or not district or len(name) > 100 or len(district) > 100
                        or not all(value.is_finite() for value in (latitude, longitude, rainfall))
                        or not -90 <= latitude <= 90 or not -180 <= longitude <= 180
                        or rainfall < 0 or rainfall > 999999999):
                    raise ValueError("invalid station or measurement")
            except (InvalidOperation, TypeError, ValueError) as exc:
                raise HTTPException(status_code=400, detail=f"Row {row_number}: enter a station, district, coordinates, and non-negative rainfall") from exc
            key = station_key(name, district)
            if len(key) > 240 or key in seen:
                raise HTTPException(status_code=400, detail=f"Row {row_number}: duplicate or overly long station identity")
            seen.add(key)
            readings.append((key, name, district, latitude, longitude, rainfall))
        if not readings:
            raise HTTPException(status_code=400, detail="Rainfall workbook contains no readings")
        return readings
    finally:
        workbook.close()


def accumulate_rows(raw_rows, from_date, to_date, comparison="all", threshold_mm=None,
                    station_search="", district="", station_key_filter="", station_category="",
                    station_keys="", districts="", station_categories=""):
    threshold = Decimal(str(threshold_mm)) if threshold_mm is not None else None
    if comparison != "all" and threshold is None:
        raise HTTPException(status_code=400, detail="Enter a rainfall threshold")
    operations = {
        "gt": lambda value: value > threshold, "gte": lambda value: value >= threshold,
        "lt": lambda value: value < threshold, "lte": lambda value: value <= threshold,
        "eq": lambda value: value == threshold,
    }
    selected_station_keys = selected_values(station_key_filter) | selected_values(station_keys)
    selected_districts = selected_values(district, casefold=True) | selected_values(districts, casefold=True)
    selected_categories = selected_values(station_category, casefold=True) | selected_values(station_categories, casefold=True)
    result = []
    for row in raw_rows:
        total = Decimal(str(row["rainfall_mm"]))
        key = row.get("station_key") or station_key(row["station_name"], row["district"])
        category = row.get("station_category") or "Not classified"
        if comparison != "all" and not operations[comparison](total):
            continue
        if station_search and station_search.casefold() not in row["station_name"].casefold():
            continue
        if selected_station_keys and key not in selected_station_keys:
            continue
        if selected_districts and row["district"].casefold() not in selected_districts:
            continue
        if selected_categories and category.casefold() not in selected_categories:
            continue
        result.append({"station_key": key, "station_name": row["station_name"], "district": row["district"],
                       "station_category": category,
                       "latitude": float(row["latitude"]), "longitude": float(row["longitude"]),
                       "rainfall_mm": float(total), "days_reported": int(row["days_reported"]),
                       "days_in_range": (to_date - from_date).days + 1})
    return sorted(result, key=lambda row: (-row["rainfall_mm"], row["station_name"].casefold()))


def export_accumulation(rows, from_date, to_date, file_format):
    headers = ["Station", "District", "Station category", "Latitude", "Longitude", "Accumulated rainfall (mm)",
               "Days reported", "Days in range"]
    values = [[row["station_name"], row["district"], row.get("station_category", "Not classified"),
               row["latitude"], row["longitude"], row["rainfall_mm"], row["days_reported"],
               row["days_in_range"]] for row in rows]
    if file_format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(headers)
        writer.writerows(values)
        content = "\ufeff".encode() + output.getvalue().encode("utf-8")
        media_type = "text/csv; charset=utf-8"
    else:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Rainfall accumulation"
        sheet.append(headers)
        for row in values:
            sheet.append(row)
        sheet.freeze_panes = "A2"
        sheet.auto_filter.ref = sheet.dimensions
        for column, width in zip("ABCDEFGH", (28, 22, 25, 14, 14, 28, 17, 17)):
            sheet.column_dimensions[column].width = width
        output = io.BytesIO()
        workbook.save(output)
        content = output.getvalue()
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    filename = f"rainfall_{from_date}_{to_date}.{file_format}"
    return Response(content=content, media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


def install_rainfall_report_routes(app):
    from . import main as core

    @app.get("/rainfall-reports")
    def list_rainfall_reports(user=Depends(core.require_reporting_view)):
        connection = core.get_connection()
        try:
            ensure_rainfall_tables(connection)
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT report_date, filename, station_count, uploaded_by_username, uploaded_at
                FROM rainfall_report_uploads ORDER BY report_date DESC""")
            return {"items": cursor.fetchall()}
        finally:
            if "cursor" in locals(): cursor.close()
            connection.close()

    @app.post("/rainfall-reports")
    async def upload_rainfall_report(request: Request, report_date: date,
                                     filename: str = Query(min_length=1, max_length=255),
                                     user=Depends(core.require_reporting_view)):
        if user["department"] in core.READ_ONLY_ALL_ROLES:
            raise HTTPException(status_code=403, detail="Rainfall report upload is not available for this role")
        if Path(filename).suffix.lower() != ".xlsx":
            raise HTTPException(status_code=415, detail="Upload an .xlsx rainfall workbook")
        content = await request.body()
        if len(content) > 5 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Rainfall workbook must be 5 MB or smaller")
        readings = parse_rainfall_workbook(content)
        connection = core.get_connection()
        try:
            ensure_rainfall_tables(connection)
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""INSERT INTO rainfall_report_uploads
                (report_date, filename, station_count, uploaded_by_username) VALUES (%s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE filename=VALUES(filename), station_count=VALUES(station_count),
                    uploaded_by_username=VALUES(uploaded_by_username), uploaded_at=CURRENT_TIMESTAMP""",
                (report_date, Path(filename).name, len(readings), user["username"]))
            cursor.execute("SELECT report_id FROM rainfall_report_uploads WHERE report_date=%s", (report_date,))
            report_id = cursor.fetchone()["report_id"]
            cursor.execute("DELETE FROM rainfall_report_readings WHERE report_id=%s", (report_id,))
            cursor.executemany("""INSERT INTO rainfall_report_readings
                (report_id, station_key, station_name, district, latitude, longitude, rainfall_mm)
                VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                [(report_id, *row) for row in readings])
            connection.commit()
            return {"report_date": report_date, "stations": len(readings), "filename": Path(filename).name}
        except Exception:
            connection.rollback()
            raise
        finally:
            if "cursor" in locals(): cursor.close()
            connection.close()

    def station_category_lookup(cursor):
        cursor.execute("""SELECT station_name, district, station_category FROM stations
            WHERE station_name IS NOT NULL AND station_name <> ''
                AND district IS NOT NULL AND district <> ''
                AND station_category IS NOT NULL AND station_category <> ''""")
        lookup = {}
        for row in cursor.fetchall():
            lookup.setdefault(station_key(row["station_name"], row["district"]), set()).add(row["station_category"])
        return lookup

    def category_for_row(row, categories):
        matches = categories.get(row["station_key"], set())
        return next(iter(matches)) if len(matches) == 1 else "Not classified"

    def load_accumulation(from_date, to_date, comparison, threshold_mm, station_search, district,
                          station_key_filter="", station_category="", station_keys="", districts="",
                          station_categories=""):
        if from_date > to_date:
            raise HTTPException(status_code=400, detail="Start date must be on or before end date")
        connection = core.get_connection()
        try:
            ensure_rainfall_tables(connection)
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT r.station_key, MIN(r.station_name) AS station_name,
                MIN(r.district) AS district, AVG(r.latitude) AS latitude, AVG(r.longitude) AS longitude,
                SUM(r.rainfall_mm) AS rainfall_mm, COUNT(*) AS days_reported
                FROM rainfall_report_readings r JOIN rainfall_report_uploads u ON u.report_id=r.report_id
                WHERE u.report_date BETWEEN %s AND %s GROUP BY r.station_key""", (from_date, to_date))
            raw_rows = cursor.fetchall()
            categories = station_category_lookup(cursor)
            for row in raw_rows:
                row["station_category"] = category_for_row(row, categories)
            rows = accumulate_rows(raw_rows, from_date, to_date, comparison,
                                   threshold_mm, station_search, district, station_key_filter, station_category,
                                   station_keys, districts, station_categories)
            cursor.execute("SELECT COUNT(*) AS report_days FROM rainfall_report_uploads WHERE report_date BETWEEN %s AND %s",
                           (from_date, to_date))
            return {"items": rows, "report_days": cursor.fetchone()["report_days"],
                    "from_date": from_date, "to_date": to_date}
        finally:
            if "cursor" in locals(): cursor.close()
            connection.close()

    @app.get("/rainfall-reports/accumulation")
    def rainfall_accumulation(
        from_date: date, to_date: date,
        comparison: str = Query(default="all", pattern="^(all|gt|gte|lt|lte|eq)$"),
        threshold_mm: float | None = Query(default=None, ge=0),
        station_search: str = Query(default="", max_length=100),
        district: str = Query(default="", max_length=100),
        station_key_filter: str = Query(default="", max_length=240),
        station_category: str = Query(default="", max_length=60),
        station_keys: str = Query(default="", max_length=4000),
        districts: str = Query(default="", max_length=1500),
        station_categories: str = Query(default="", max_length=1000),
        user=Depends(core.require_reporting_view),
    ):
        return load_accumulation(from_date, to_date, comparison, threshold_mm, station_search, district,
                                 station_key_filter, station_category, station_keys, districts, station_categories)

    @app.get("/rainfall-reports/filter-options")
    def rainfall_report_filter_options(user=Depends(core.require_reporting_view)):
        connection = core.get_connection()
        try:
            ensure_rainfall_tables(connection)
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT station_key, MIN(station_name) AS station_name, MIN(district) AS district
                FROM rainfall_report_readings GROUP BY station_key""")
            rainfall_rows = cursor.fetchall()
            categories = station_category_lookup(cursor)
            items = []
            for row in rainfall_rows:
                row["station_category"] = category_for_row(row, categories)
                items.append(row)
            return {"items": sorted(items, key=lambda row: (row["district"].casefold(),
                                                               row["station_name"].casefold()))}
        finally:
            if "cursor" in locals(): cursor.close()
            connection.close()

    @app.get("/rainfall-reports/export")
    def export_rainfall_report(
        from_date: date, to_date: date,
        file_format: str = Query(default="xlsx", pattern="^(csv|xlsx)$"),
        comparison: str = Query(default="all", pattern="^(all|gt|gte|lt|lte|eq)$"),
        threshold_mm: float | None = Query(default=None, ge=0),
        station_search: str = Query(default="", max_length=100),
        district: str = Query(default="", max_length=100),
        station_key_filter: str = Query(default="", max_length=240),
        station_category: str = Query(default="", max_length=60),
        station_keys: str = Query(default="", max_length=4000),
        districts: str = Query(default="", max_length=1500),
        station_categories: str = Query(default="", max_length=1000),
        user=Depends(core.require_reporting_view),
    ):
        data = load_accumulation(from_date, to_date, comparison, threshold_mm, station_search, district,
                                 station_key_filter, station_category, station_keys, districts, station_categories)
        return export_accumulation(data["items"], from_date, to_date, file_format)
