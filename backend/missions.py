"""Staff directory, mission budgets, draft memos and travel clearances."""

import csv
import io
import json
import re
import zipfile
from copy import deepcopy
from datetime import timedelta
from pathlib import Path

from docx import Document
from fastapi import Body, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, ValidationError, model_validator

from .mission_budget import AllowanceInput, MissionInput, RATES, RouteInput, SOURCE, StaffInput, ZONES, calculate_mission
from .mission_review import changed_fields, mission_summary, review_mission
from .mission_schedule import find_schedule_conflicts

TEMPLATE = Path(__file__).resolve().parent / "templates" / "travel_clearance.docx"
STAFF_CSV_COLUMNS = ("staff_id", "name", "national_id", "position", "bank_account", "level", "workplace")
ROUTE_CSV_COLUMNS = ("route_id", "origin", "destination", "one_way_rwf")
ALLOWANCE_CSV_COLUMNS = ("level", "daily_rwf", "zone1_rwf", "zone2_rwf", "zone3_rwf")


def staff_csv(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=STAFF_CSV_COLUMNS)
    writer.writeheader()
    writer.writerows({key: row.get(key) if row.get(key) is not None else ""
                      for key in STAFF_CSV_COLUMNS} for row in rows)
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="mission_staff.csv"'})


def parse_staff_csv(content):
    if len(content) > 1_000_000:
        raise HTTPException(status_code=413, detail="Staff CSV must be smaller than 1 MB")
    try:
        reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="strict")), strict=True)
        if reader.fieldnames is None or tuple(reader.fieldnames) != STAFF_CSV_COLUMNS:
            raise ValueError("Use the downloaded CSV template with the exact column headings")
        entries, seen_ids = [], set()
        for row_number, row in enumerate(reader, 2):
            if row_number > 1001:
                raise ValueError("Import at most 1,000 staff rows at a time")
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"Row {row_number}: incorrect number of columns")
            if not any(value.strip() for value in row.values()):
                continue
            raw_id = row["staff_id"].strip()
            if raw_id and (not raw_id.isdecimal() or int(raw_id) <= 0):
                raise ValueError(f"Row {row_number}: staff_id must be a positive number or blank")
            staff_id = int(raw_id) if raw_id else None
            if staff_id in seen_ids and staff_id is not None:
                raise ValueError(f"Row {row_number}: staff_id appears more than once")
            seen_ids.add(staff_id)
            try:
                item = StaffInput.model_validate({key: row[key] for key in STAFF_CSV_COLUMNS if key != "staff_id"})
            except ValidationError as exc:
                raise ValueError(f"Row {row_number}: {exc.errors()[0]['msg']}") from exc
            entries.append((staff_id, item))
        if not entries:
            raise ValueError("The CSV has no staff rows")
        return entries
    except (UnicodeError, csv.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def route_csv(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=ROUTE_CSV_COLUMNS)
    writer.writeheader()
    writer.writerows({key: row.get(key) if row.get(key) is not None else ""
                      for key in ROUTE_CSV_COLUMNS} for row in rows)
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="mission_transport_routes.csv"'})


def parse_route_csv(content):
    if len(content) > 1_000_000:
        raise HTTPException(status_code=413, detail="Route CSV must be smaller than 1 MB")
    try:
        reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="strict")), strict=True)
        if reader.fieldnames is None or tuple(reader.fieldnames) != ROUTE_CSV_COLUMNS:
            raise ValueError("Use the downloaded route CSV template with the exact column headings")
        entries, seen_ids, seen_routes = [], set(), set()
        for row_number, row in enumerate(reader, 2):
            if row_number > 1001:
                raise ValueError("Import at most 1,000 routes at a time")
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"Row {row_number}: incorrect number of columns")
            if not any(value.strip() for value in row.values()):
                continue
            raw_id = row["route_id"].strip()
            if raw_id and (not raw_id.isdecimal() or int(raw_id) <= 0):
                raise ValueError(f"Row {row_number}: route_id must be a positive number or blank")
            route_id = int(raw_id) if raw_id else None
            if route_id is not None and route_id in seen_ids:
                raise ValueError(f"Row {row_number}: route_id appears more than once")
            seen_ids.add(route_id)
            try:
                item = RouteInput.model_validate({"origin": row["origin"], "destination": row["destination"],
                                                  "one_way_rwf": row["one_way_rwf"].strip()})
            except ValidationError as exc:
                raise ValueError(f"Row {row_number}: {exc.errors()[0]['msg']}") from exc
            key = (item.origin.casefold(), item.destination.casefold())
            if key in seen_routes:
                raise ValueError(f"Row {row_number}: this road appears more than once")
            seen_routes.add(key)
            entries.append((route_id, item))
        if not entries:
            raise ValueError("The CSV has no routes")
        return entries
    except (UnicodeError, csv.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def allowance_csv(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=ALLOWANCE_CSV_COLUMNS)
    writer.writeheader()
    writer.writerows({key: row.get(key) if row.get(key) is not None else ""
                      for key in ALLOWANCE_CSV_COLUMNS} for row in rows)
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="mission_allowances.csv"'})


def parse_allowance_csv(content):
    if len(content) > 100_000:
        raise HTTPException(status_code=413, detail="Allowance CSV must be smaller than 100 KB")
    try:
        reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="strict")), strict=True)
        if reader.fieldnames is None or tuple(reader.fieldnames) != ALLOWANCE_CSV_COLUMNS:
            raise ValueError("Use the downloaded allowance CSV with the exact column headings")
        items = []
        for row_number, row in enumerate(reader, 2):
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"Row {row_number}: incorrect number of columns")
            if not any(value.strip() for value in row.values()):
                continue
            try:
                item = AllowanceInput.model_validate({key: (row[key].strip() or None)
                                                      for key in ALLOWANCE_CSV_COLUMNS})
            except ValidationError as exc:
                raise ValueError(f"Row {row_number}: {exc.errors()[0]['msg']}") from exc
            if any(existing.level == item.level for existing in items):
                raise ValueError(f"Row {row_number}: job level appears more than once")
            items.append(item)
        if not items:
            raise ValueError("The CSV has no allowance rows")
        return items
    except (UnicodeError, csv.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS mission_staff (
        staff_id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL, position VARCHAR(120) NOT NULL,
        national_id VARCHAR(60) NOT NULL DEFAULT '', bank_account VARCHAR(120) NOT NULL DEFAULT '',
        job_level VARCHAR(20), workplace VARCHAR(120) NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )""",
    """CREATE TABLE IF NOT EXISTS mission_transport_fares (
        staff_id INT NOT NULL, destination_district VARCHAR(60) NOT NULL,
        one_way_rwf INT NOT NULL,
        PRIMARY KEY (staff_id, destination_district),
        FOREIGN KEY (staff_id) REFERENCES mission_staff(staff_id) ON DELETE CASCADE
    )""",
    """CREATE TABLE IF NOT EXISTS mission_transport_routes (
        route_id INT AUTO_INCREMENT PRIMARY KEY,
        origin VARCHAR(120) NOT NULL,
        destination VARCHAR(120) NOT NULL,
        one_way_rwf INT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE KEY unique_route (origin,destination)
    )""",
    """CREATE TABLE IF NOT EXISTS mission_allowance_rates (
        job_level VARCHAR(20) PRIMARY KEY,
        daily_rwf INT NOT NULL,
        zone1_rwf INT NULL,
        zone2_rwf INT NULL,
        zone3_rwf INT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS mission_car_rates (
        car_id INT AUTO_INCREMENT PRIMARY KEY,
        car_type VARCHAR(80) NOT NULL UNIQUE,
        daily_rwf INT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE
    )""",
    """CREATE TABLE IF NOT EXISTS mission_catering_rates (
        meal_type VARCHAR(20) PRIMARY KEY,
        per_person_rwf INT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS mission_plans (
        mission_id INT AUTO_INCREMENT PRIMARY KEY,
        subject VARCHAR(250) NOT NULL, departure_date DATE NOT NULL,
        destination_district VARCHAR(60) NOT NULL,
        payload_json LONGTEXT NOT NULL, calculation_json LONGTEXT NOT NULL,
        created_by_user_id INT NOT NULL, created_by_name VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )""",
    """CREATE TABLE IF NOT EXISTS mission_change_history (
        change_id BIGINT AUTO_INCREMENT PRIMARY KEY,
        entity_type VARCHAR(20) NOT NULL,
        entity_id VARCHAR(80) NOT NULL,
        entity_label VARCHAR(250) NOT NULL,
        action VARCHAR(20) NOT NULL,
        changes_json LONGTEXT NOT NULL,
        changed_by_user_id INT NOT NULL,
        changed_by_name VARCHAR(100) NOT NULL,
        changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX history_entity (entity_type, entity_id, change_id)
    )""",
    """CREATE TABLE IF NOT EXISTS mission_seed_state (
        seed_key VARCHAR(50) PRIMARY KEY
    )""",
)

# Participants from the supplied revised memo; levels were not specified there.
SEED_STAFF = (
    ("BAGANBIKI Ernest", "Met System Administrator", "HQ"),
    ("BIKORIMANA Christian", "Ag Data Quality Control Officer", "HQ"),
    ("Dr IYAKAREMYE Vedaste", "Division Manager", "HQ"),
    ("GAHIGI Robert", "Volunteer", "HQ"),
    ("KAGABO James", "Observation Supervisor", "HQ"),
    ("MUNYANEZA Eric", "Ag Observation Supervisor", "Kazo"),
    ("MUNYESHYAKA Leonard", "Observation Officer", "Nyagatare"),
    ("NIRERE Anitha", "Observation Officer", "Rubengera"),
    ("NIWAMANYA Angel", "Observation Officer", "Gicumbi"),
    ("NIYIGENA Bernard", "Observation Officer", "Busogo"),
    ("NYIRAMUGISHA Laetitia", "Volunteer", "HQ"),
    ("UWERA Aline", "Observation Supervisor", "HQ"),
)
SEED_KAZO_FARES = {
    "MUNYESHYAKA Leonard": 3664, "NIRERE Anitha": 4535,
    "NIWAMANYA Angel": 2297, "NIYIGENA Bernard": 3821,
}


def ensure_tables(connection):
    cursor = connection.cursor()
    try:
        for statement in SCHEMA:
            cursor.execute(statement)
        for column, definition in (("national_id", "VARCHAR(60) NOT NULL DEFAULT ''"),
                                   ("bank_account", "VARCHAR(120) NOT NULL DEFAULT ''")):
            cursor.execute("SHOW COLUMNS FROM mission_staff LIKE %s", (column,))
            if cursor.fetchone() is None:
                cursor.execute(f"ALTER TABLE mission_staff ADD COLUMN {column} {definition}")
        cursor.execute("SHOW COLUMNS FROM mission_transport_routes LIKE %s", ("is_active",))
        if cursor.fetchone() is None:
            cursor.execute("ALTER TABLE mission_transport_routes ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE")
        cursor.execute("SELECT seed_key FROM mission_seed_state WHERE seed_key=%s", ("staff",))
        if cursor.fetchone() is None:
            cursor.execute("SELECT COUNT(*) FROM mission_staff")
            if cursor.fetchone()[0] == 0:
                cursor.executemany("INSERT INTO mission_staff (name,position,workplace) VALUES (%s,%s,%s)", SEED_STAFF)
                cursor.execute("SELECT staff_id,name FROM mission_staff")
                seeds = [(row[0], "Ngoma", SEED_KAZO_FARES[row[1]]) for row in cursor.fetchall()
                         if row[1] in SEED_KAZO_FARES]
                cursor.executemany("INSERT INTO mission_transport_fares VALUES (%s,%s,%s)", seeds)
            cursor.execute("INSERT INTO mission_seed_state (seed_key) VALUES (%s)", ("staff",))
            connection.commit()
        cursor.execute("SELECT seed_key FROM mission_seed_state WHERE seed_key=%s", ("routes",))
        if cursor.fetchone() is None:
            cursor.execute("""SELECT s.workplace,f.destination_district,f.one_way_rwf
                FROM mission_transport_fares f JOIN mission_staff s ON s.staff_id=f.staff_id
                ORDER BY f.staff_id,f.destination_district""")
            for origin, destination, fare in cursor.fetchall():
                if not origin.strip():
                    continue
                cursor.execute("""INSERT IGNORE INTO mission_transport_routes
                    (origin,destination,one_way_rwf) VALUES (%s,%s,%s)""",
                    ("Kigali" if origin.strip().upper() == "HQ" else origin, destination, fare))
            cursor.execute("INSERT INTO mission_seed_state (seed_key) VALUES (%s)", ("routes",))
            connection.commit()
        cursor.execute("SELECT COUNT(*) FROM mission_allowance_rates")
        if cursor.fetchone()[0] == 0:
            cursor.executemany("""INSERT INTO mission_allowance_rates
                (job_level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf)
                VALUES (%s,%s,%s,%s,%s)""",
                [(level, daily, *((zones or (None, None, None))))
                 for level, (daily, zones) in RATES.items()])
            connection.commit()
        cursor.execute("SELECT seed_key FROM mission_seed_state WHERE seed_key=%s", ("allowances",))
        if cursor.fetchone() is None:
            cursor.execute("INSERT INTO mission_seed_state (seed_key) VALUES (%s)", ("allowances",))
            connection.commit()
        cursor.executemany("INSERT IGNORE INTO mission_catering_rates (meal_type,per_person_rwf) VALUES (%s,%s)",
                           [("breakfast", 0), ("lunch", 0)])
        connection.commit()
    finally:
        cursor.close()


def reference_data(connection):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("""SELECT staff_id,name,position,national_id,bank_account,
            job_level AS level,workplace FROM mission_staff ORDER BY name""")
        staff = cursor.fetchall()
        cursor.execute("SELECT staff_id,destination_district,one_way_rwf FROM mission_transport_fares")
        fares = cursor.fetchall()
        return staff, fares
    finally:
        cursor.close()


def route_data(connection, include_archived=False):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("""SELECT route_id,origin,destination,one_way_rwf,is_active FROM mission_transport_routes
            WHERE is_active=TRUE OR %s=TRUE ORDER BY origin,destination""", (include_archived,))
        rows = cursor.fetchall()
        for row in rows:
            row["is_active"] = bool(row["is_active"])
        return rows
    finally:
        cursor.close()


def allowance_data(connection):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("""SELECT job_level AS level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf
            FROM mission_allowance_rates ORDER BY FIELD(job_level,'D/E','F/G/1.IV','H/2','3','4-7','8-14')""")
        return cursor.fetchall()
    finally:
        cursor.close()


def allowance_mapping(rows):
    return {row["level"]: (row["daily_rwf"], None if row["zone1_rwf"] is None else
                            (row["zone1_rwf"], row["zone2_rwf"], row["zone3_rwf"])) for row in rows}


def car_rate_data(connection):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("""SELECT car_id,car_type,daily_rwf FROM mission_car_rates
            WHERE is_active=TRUE ORDER BY car_type""")
        return cursor.fetchall()
    finally:
        cursor.close()


def catering_rate_data(connection):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SELECT meal_type,per_person_rwf FROM mission_catering_rates ORDER BY meal_type")
        return cursor.fetchall()
    finally:
        cursor.close()


def budget_for(connection, mission):
    staff, fare_rows = reference_data(connection)
    routes = route_data(connection, include_archived=True)
    rates = allowance_mapping(allowance_data(connection))
    try:
        fares = {(row["staff_id"], row["destination_district"]): row["one_way_rwf"] for row in fare_rows}
        fares.update({("route", row["route_id"]): row["one_way_rwf"] for row in routes})
        return calculate_mission(mission, {row["staff_id"]: row for row in staff},
                                 fares, rates=rates)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def record_change(connection, entity_type, entity_id, label, action, before, after, user):
    changes = changed_fields(before, after)
    if not changes:
        return False
    cursor = connection.cursor()
    try:
        cursor.execute("""INSERT INTO mission_change_history
            (entity_type,entity_id,entity_label,action,changes_json,changed_by_user_id,changed_by_name)
            VALUES (%s,%s,%s,%s,%s,%s,%s)""",
            (entity_type, str(entity_id), label, action, json.dumps(changes, ensure_ascii=False),
             user["user_id"], user["full_name"]))
        return True
    finally:
        cursor.close()


RATE_QUERIES = {
    "car": ("SELECT car_type,daily_rwf,is_active FROM mission_car_rates WHERE car_id=%s", "car_id"),
    "route": ("SELECT origin,destination,one_way_rwf,is_active FROM mission_transport_routes WHERE route_id=%s", "route_id"),
    "allowance": ("SELECT job_level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf FROM mission_allowance_rates WHERE job_level=%s", "job_level"),
    "catering": ("SELECT meal_type,per_person_rwf FROM mission_catering_rates WHERE meal_type=%s", "meal_type"),
}


def rate_snapshot(connection, kind, key):
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(RATE_QUERIES[kind][0], (key,))
        row = cursor.fetchone()
        return row or {}
    finally:
        cursor.close()


def record_rate_change(connection, kind, key, label, action, before, user):
    return record_change(connection, kind, key, label, action, before, rate_snapshot(connection, kind, key), user)


def review_saved_mission(connection, mission, budget, team_key="", staff_id=None, mission_id=None):
    staff, _fares = reference_data(connection)
    try:
        current_budget = budget_for(connection, mission)
        calculation_error = None
    except HTTPException as exc:
        current_budget = None
        calculation_error = str(exc.detail)
    result = review_mission(mission, budget, staff, current_budget, team_key, staff_id)
    selected_ids = {person.staff_id for person in mission.participants
                    if not team_key or person.team_key == team_key}
    result["schedule_warnings"] = [warning for warning in schedule_warnings_for(connection, mission, mission_id)
                                   if warning["staff_id"] in selected_ids and
                                   (staff_id is None or warning["staff_id"] == staff_id)]
    if calculation_error:
        result["checks"].append({"label": "Current staff and rates", "ok": False,
                                 "detail": calculation_error, "staff_id": None})
        result["ready"] = False
    return result


def schedule_warnings_for(connection, mission, exclude_mission_id=None):
    latest_end = mission.return_date + timedelta(days=int(any(person.final_night_district
                                                               for person in mission.participants)))
    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("""SELECT mission_id,subject,payload_json FROM mission_plans
            WHERE departure_date<=%s""", (latest_end,))
        rows = cursor.fetchall()
    finally:
        cursor.close()
    staff, _fares = reference_data(connection)
    names = {person["staff_id"]: person["name"] for person in staff}
    return find_schedule_conflicts(mission, rows, names, exclude_mission_id)


def require_mission_review(connection, mission, budget, team_key="", staff_id=None, mission_id=None):
    result = review_saved_mission(connection, mission, budget, team_key, staff_id, mission_id)
    if not result["ready"]:
        blockers = [f'{check["label"]}: {check["detail"]}' for check in result["checks"] if not check["ok"]]
        raise HTTPException(status_code=409, detail="Review before download: " + "; ".join(blockers[:8]))
    return result


def document_response(document, filename):
    output = io.BytesIO()
    document.save(output)
    return Response(output.getvalue(), media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


class ClearanceInput(BaseModel):
    salutation: str = Field(default="", max_length=20)
    national_id: str = Field(default="", max_length=60)
    bank_account: str = Field(default="", max_length=120)


class BulkClearanceInput(BaseModel):
    team_key: str = Field(default="", max_length=40)
    staff_id: int | None = Field(default=None, gt=0)


class CarRateInput(BaseModel):
    car_type: str = Field(min_length=2, max_length=80)
    daily_rwf: int = Field(gt=0, le=10000000)

    @model_validator(mode="after")
    def clean_type(self):
        self.car_type = " ".join(self.car_type.split())
        if len(self.car_type) < 2:
            raise ValueError("Enter a car type")
        return self


class CateringRatesInput(BaseModel):
    breakfast_rwf: int = Field(ge=0, le=1000000)
    lunch_rwf: int = Field(ge=0, le=1000000)


def build_clearance(mission, budget, staff_id, identity):
    line = next((item for item in budget["lines"] if item["staff_id"] == staff_id), None)
    if line is None:
        raise HTTPException(status_code=404, detail="Staff member is not part of this mission")
    if not TEMPLATE.exists():
        raise HTTPException(status_code=503, detail="Travel clearance template is unavailable")
    document = Document(TEMPLATE)
    document.paragraphs[0].text = "TRAVEL CLEARANCE - DRAFT FOR APPROVAL"
    document.paragraphs[4].text = "Prepared on " + str(mission.departure_date)
    person = document.tables[0]
    person.cell(0, 0).text = " ".join(filter(None, (identity.salutation, line["name"])))
    person.cell(1, 1).text = line["position"]
    person.cell(2, 1).text = identity.national_id or "____________________________"
    person.cell(3, 1).text = identity.bank_account or "____________________________"
    fields = document.tables[1]
    destinations = line.get("destination_districts") or [mission.destination_district]
    transport_modes = []
    if mission.vehicle_days:
        transport_modes.append(f"Hired {mission.vehicle_type}")
    if line["transport_trips"]:
        transport_modes.append("Public transport")
    values = [mission.purpose or "________________________________________",
              mission.expected_results or "________________________________________",
              line.get("departure_place") or mission.departure_place or "________________________________________",
              f'{line.get("destination_name") or mission.destination_name}, {", ".join(destinations)}',
              line.get("departure_date") or str(mission.departure_date),
              line.get("return_date") or str(mission.return_date),
              f'{line.get("days", budget["days"])} days / {line.get("nights", budget["nights"])} nights',
              " and ".join(transport_modes) or "To be completed",
              f'{line["transport_rwf"]:,} RWF', f'{line["daily_rwf"]:,} RWF',
              f'{line["night_rwf"] + line["senior_invoice_estimate_rwf"]:,} RWF',
              f'{line["total_rwf"]:,} RWF', mission.authority]
    for row, value in enumerate(values):
        fields.cell(row, 2).text = value
    stayed_districts = [part for part in line.get("night_breakdown", []) if part["nights"] > 0]
    if stayed_districts:
        breakdown = "; ".join(f'{part["district"]}: {part["nights"]} night(s)'
                              for part in stayed_districts)
        fields.cell(6, 2).text += "\n" + breakdown
    document.tables[2].cell(0, 0).text = "Authorized by: ____________________\nSignature: ____________________"
    document.tables[2].cell(0, 1).text = ("Visa of Destination Institution\nSignature and stamp: ____________________\n"
                                           "Arrival date: ____________________\nDeparture date: ____________________")
    return document


def build_clearance_archive(mission, budget, staff, mission_id, team_key=""):
    lines = [line for line in budget["lines"] if not team_key or line.get("team_key") == team_key]
    if not lines:
        raise HTTPException(status_code=422, detail="This team has no staff in the saved TC")
    staff_by_id = {person["staff_id"]: person for person in staff}
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for line in lines:
            staff_id = line["staff_id"]
            person = staff_by_id.get(staff_id)
            if person is None:
                raise HTTPException(status_code=409, detail=f"Staff member {staff_id} is missing from the directory")
            identity = ClearanceInput(national_id=person["national_id"], bank_account=person["bank_account"])
            document = build_clearance(mission, budget, staff_id, identity)
            content = io.BytesIO()
            document.save(content)
            safe_name = re.sub(r"[^A-Za-z0-9_-]+", "_", line["name"]).strip("_")[:60] or "Staff"
            safe_team = re.sub(r"[^A-Za-z0-9_-]+", "_", line.get("team_name") or "Team").strip("_")[:40] or "Team"
            folder = f"{safe_team}/" if line.get("team_key") else ""
            archive.writestr(f"{folder}TC_{staff_id}_{safe_name}.docx", content.getvalue())
    suffix = f"_{re.sub(r'[^A-Za-z0-9_-]+', '_', team_key)}" if team_key else ""
    label = mission_file_label(mission)
    return Response(content=output.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="TCs_{label}_{mission_id}{suffix}.zip"'})


def build_combined_clearances(mission, budget, staff, team_key=""):
    lines = [line for line in budget["lines"] if not team_key or line.get("team_key") == team_key]
    if not lines:
        raise HTTPException(status_code=422, detail="This team has no staff in the saved TC")
    staff_by_id = {person["staff_id"]: person for person in staff}
    combined = None
    for line in lines:
        person = staff_by_id.get(line["staff_id"])
        if person is None:
            raise HTTPException(status_code=409, detail=f"Staff member {line['staff_id']} is missing from the directory")
        identity = ClearanceInput(national_id=person["national_id"], bank_account=person["bank_account"])
        clearance = build_clearance(mission, budget, line["staff_id"], identity)
        if combined is None:
            combined = clearance
            continue
        combined.add_page_break()
        for element in clearance.element.body:
            if element.tag.rsplit("}", 1)[-1] != "sectPr":
                combined.element.body.insert_element_before(deepcopy(element), "w:sectPr")
    return combined


def mission_file_label(mission):
    title = re.sub(r"[^A-Za-z0-9_-]+", "_", mission.subject).strip("_")[:70] or "Mission"
    return f"{title}_{mission.departure_date}_to_{mission.return_date}"


def build_memo(mission, budget):
    document = Document()
    document.add_heading("Internal Memo Draft", 0)
    for label, value in (("To", mission.memo_to), ("Through", mission.memo_through),
                         ("From", mission.memo_from), ("Subject", mission.subject),
                         ("Dates", f"{mission.departure_date} to {mission.return_date}"),
                         ("Destination", f"{mission.destination_name}, {mission.destination_district}")):
        if value:
            paragraph = document.add_paragraph()
            paragraph.add_run(label + ": ").bold = True
            paragraph.add_run(str(value))
    document.add_paragraph("Purpose: " + mission.purpose)
    if mission.expected_results:
        document.add_paragraph("Expected results: " + mission.expected_results)
    document.add_paragraph("This draft requests approval for the following mission budget. "
                           "Rates and eligibility must be verified before authorization.")
    table = document.add_table(rows=1, cols=5)
    table.style = "Table Grid"
    for cell, text in zip(table.rows[0].cells, ("Staff", "Daily", "Overnight / invoice", "Public transport", "Total")):
        cell.text = text
    for line in budget["lines"]:
        cells = table.add_row().cells
        for cell, value in zip(cells, (line["name"], line["daily_rwf"],
                                       line["night_rwf"] + line["senior_invoice_estimate_rwf"],
                                       line["transport_rwf"], line["total_rwf"])):
            cell.text = f"{value:,}" if isinstance(value, int) else value
    for label, amount in (("Mission allowances", budget["mission_allowance_rwf"]),
                          ("Public transport", budget["public_transport_rwf"]),
                          ("Vehicle hire", budget["car_hire_rwf"]),
                          ("Outside catering: breakfast", budget.get("breakfast_rwf", 0)),
                          ("Outside catering: lunch", budget.get("lunch_rwf", 0)),
                          ("Total proposed budget", budget["total_rwf"])):
        document.add_paragraph(f"{label}: {amount:,} RWF")
    if mission.vehicle_days:
        document.add_paragraph(f"Vehicle hire calculation: {mission.vehicle_count:,} cars × "
                               f"{mission.vehicle_days:,} days × {mission.vehicle_rate_rwf:,} RWF per car per day")
    for label, people, days, rate in (("Breakfast", mission.breakfast_people, mission.breakfast_days, mission.breakfast_rate_rwf),
                                      ("Lunch", mission.lunch_people, mission.lunch_days, mission.lunch_rate_rwf)):
        if people:
            document.add_paragraph(f"{label} calculation: {people:,} people × {days:,} days × {rate:,} RWF per person")
    if mission.budget_line:
        document.add_paragraph("Budget line: " + mission.budget_line)
    document.add_paragraph("Rate source: " + SOURCE)
    warnings = [f'{line["name"]}: {warning}' for line in budget["lines"] for warning in line["warnings"]]
    if warnings:
        document.add_heading("Items to confirm", level=2)
        for warning in warnings:
            document.add_paragraph(warning, style="List Bullet")
    document.add_paragraph("Approval: ______________________________")
    return document


def build_budget_csv(budget):
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(("Staff", "Team", "Daily RWF", "Overnight or invoice RWF", "Public transport RWF", "Total RWF"))
    for line in budget["lines"]:
        writer.writerow((line["name"], line.get("team_name", ""), line["daily_rwf"],
                         line["night_rwf"] + line["senior_invoice_estimate_rwf"],
                         line["transport_rwf"], line["total_rwf"]))
    writer.writerow(("Staff allowances and transport", "", "", "", "",
                     sum(line["total_rwf"] for line in budget["lines"])))
    for label, amount in (("Car rental", budget.get("car_hire_rwf", 0)),
                          ("Breakfast", budget.get("breakfast_rwf", 0)),
                          ("Lunch", budget.get("lunch_rwf", 0)),
                          ("Grand total", budget["total_rwf"])):
        writer.writerow((label, "", "", "", "", amount))
    return "\ufeff" + output.getvalue()


def build_mission_package(mission, budget, staff, mission_id):
    label = mission_file_label(mission)
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, document in ((f"Memo_{label}.docx", build_memo(mission, budget)),
                               (f"TCs_{label}.docx", build_combined_clearances(mission, budget, staff))):
            content = io.BytesIO()
            document.save(content)
            archive.writestr(name, content.getvalue())
        archive.writestr(f"Budget_{label}.csv", build_budget_csv(budget))
    return Response(output.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="Mission_{label}_{mission_id}.zip"'})


def install_mission_routes(app):
    from . import main as core

    def require_reference_editor(user):
        if user["department"] != "Admin":
            raise HTTPException(status_code=403, detail="Only Admin can change staff levels and route fares")

    def open_connection():
        connection = core.get_connection()
        try:
            ensure_tables(connection)
            return connection
        except Exception:
            connection.close()
            raise

    def saved_plan(connection, mission_id):
        cursor = connection.cursor(dictionary=True)
        try:
            cursor.execute("SELECT * FROM mission_plans WHERE mission_id=%s", (mission_id,))
            row = cursor.fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Mission not found")
            return row, MissionInput.model_validate(json.loads(row["payload_json"])), json.loads(row["calculation_json"])
        finally:
            cursor.close()

    @app.get("/missions/reference")
    def mission_reference(user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            staff, _legacy_fares = reference_data(connection)
            routes = route_data(connection, include_archived=True)
            allowances = allowance_data(connection)
            car_rates = car_rate_data(connection)
            catering_rates = catering_rate_data(connection)
            if user["department"] != "Admin":
                staff = [{key: value for key, value in row.items()
                          if key not in ("national_id", "bank_account")} for row in staff]
            return {"staff": staff, "routes": routes, "car_rates": car_rates,
                    "catering_rates": catering_rates,
                    "allowances": allowances, "districts": ZONES,
                    "rates": allowance_mapping(allowances), "source": SOURCE}
        finally:
            connection.close()

    @app.put("/missions/catering-rates")
    def update_catering_rates(item: CateringRatesInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            before = {meal: rate_snapshot(connection, "catering", meal) for meal in ("breakfast", "lunch")}
            cursor.executemany("""INSERT INTO mission_catering_rates (meal_type,per_person_rwf)
                VALUES (%s,%s) ON DUPLICATE KEY UPDATE per_person_rwf=VALUES(per_person_rwf)""",
                [("breakfast", item.breakfast_rwf), ("lunch", item.lunch_rwf)])
            for meal in ("breakfast", "lunch"):
                record_rate_change(connection, "catering", meal, meal.title(), "updated", before[meal], user)
            connection.commit()
            return {"catering_rates": catering_rate_data(connection)}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/car-rates", status_code=201)
    def create_car_rate(item: CarRateInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("SELECT car_id,is_active FROM mission_car_rates WHERE car_type=%s", (item.car_type,))
            existing = cursor.fetchone()
            if existing is not None:
                if existing[1]:
                    raise HTTPException(status_code=409, detail="This car type already exists. Edit its daily rent instead.")
                before = rate_snapshot(connection, "car", existing[0])
                cursor.execute("UPDATE mission_car_rates SET daily_rwf=%s,is_active=TRUE WHERE car_id=%s",
                               (item.daily_rwf, existing[0]))
                record_rate_change(connection, "car", existing[0], item.car_type, "restored", before, user)
                connection.commit()
                return {"car_id": existing[0]}
            cursor.execute("INSERT INTO mission_car_rates (car_type,daily_rwf) VALUES (%s,%s)",
                           (item.car_type, item.daily_rwf))
            car_id = cursor.lastrowid
            record_rate_change(connection, "car", car_id, item.car_type, "created", {}, user)
            connection.commit()
            return {"car_id": car_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.put("/missions/car-rates/{car_id}")
    def update_car_rate(car_id: int, item: CarRateInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("SELECT car_id FROM mission_car_rates WHERE car_id=%s AND is_active=TRUE", (car_id,))
            if cursor.fetchone() is None:
                raise HTTPException(status_code=404, detail="Car type not found")
            cursor.execute("SELECT car_id FROM mission_car_rates WHERE car_type=%s AND car_id<>%s",
                           (item.car_type, car_id))
            if cursor.fetchone() is not None:
                raise HTTPException(status_code=409, detail="This car type already exists")
            before = rate_snapshot(connection, "car", car_id)
            cursor.execute("UPDATE mission_car_rates SET car_type=%s,daily_rwf=%s WHERE car_id=%s",
                           (item.car_type, item.daily_rwf, car_id))
            record_rate_change(connection, "car", car_id, item.car_type, "updated", before, user)
            connection.commit()
            return {"car_id": car_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.delete("/missions/car-rates/{car_id}")
    def delete_car_rate(car_id: int, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            before = rate_snapshot(connection, "car", car_id)
            cursor.execute("UPDATE mission_car_rates SET is_active=FALSE WHERE car_id=%s AND is_active=TRUE", (car_id,))
            if not cursor.rowcount:
                raise HTTPException(status_code=404, detail="Car type not found")
            record_rate_change(connection, "car", car_id, before["car_type"], "archived", before, user)
            connection.commit()
            return {"deleted": car_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/staff", status_code=201)
    def create_staff(item: StaffInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("""INSERT INTO mission_staff
                (name,position,national_id,bank_account,job_level,workplace) VALUES (%s,%s,%s,%s,%s,%s)""",
                (item.name, item.position, item.national_id, item.bank_account, item.level, item.workplace))
            staff_id = cursor.lastrowid
            connection.commit()
            return {"staff_id": staff_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.get("/missions/staff/export")
    def export_staff(user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            staff, _fares = reference_data(connection)
            return staff_csv(staff)
        finally:
            connection.close()

    @app.post("/missions/staff/import")
    def import_staff(content: bytes = Body(media_type="text/csv"),
                     user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        entries = parse_staff_csv(content)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            created = updated = 0
            for staff_id, item in entries:
                values = (item.name, item.position, item.national_id, item.bank_account,
                          item.level, item.workplace)
                if staff_id is None:
                    cursor.execute("""INSERT INTO mission_staff
                        (name,position,national_id,bank_account,job_level,workplace)
                        VALUES (%s,%s,%s,%s,%s,%s)""", values)
                    created += 1
                else:
                    cursor.execute("SELECT staff_id FROM mission_staff WHERE staff_id=%s", (staff_id,))
                    if cursor.fetchone() is None:
                        raise HTTPException(status_code=422, detail=f"Staff ID {staff_id} does not exist. Leave the ID blank to add a person.")
                    cursor.execute("""UPDATE mission_staff SET name=%s,position=%s,national_id=%s,
                        bank_account=%s,job_level=%s,workplace=%s WHERE staff_id=%s""", (*values, staff_id))
                    updated += 1
            connection.commit()
            return {"created": created, "updated": updated}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.put("/missions/staff/{staff_id}")
    def update_staff(staff_id: int, item: StaffInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("""UPDATE mission_staff SET name=%s,position=%s,national_id=%s,bank_account=%s,
                job_level=%s,workplace=%s WHERE staff_id=%s""",
                (item.name, item.position, item.national_id, item.bank_account, item.level, item.workplace, staff_id))
            if not cursor.rowcount:
                raise HTTPException(status_code=404, detail="Staff member not found")
            connection.commit()
            return {"staff_id": staff_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.delete("/missions/staff/{staff_id}")
    def delete_staff(staff_id: int, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("SELECT staff_id FROM mission_staff WHERE staff_id=%s FOR UPDATE", (staff_id,))
            if cursor.fetchone() is None:
                raise HTTPException(status_code=404, detail="Staff member not found")
            cursor.execute("SELECT payload_json FROM mission_plans")
            for (payload_json,) in cursor.fetchall():
                if any(participant.get("staff_id") == staff_id
                       for participant in json.loads(payload_json).get("participants", [])):
                    raise HTTPException(status_code=409, detail="This staff member is in a saved TC. Remove them from the saved TC before deleting the staff record.")
            cursor.execute("DELETE FROM mission_staff WHERE staff_id=%s", (staff_id,))
            connection.commit()
            return {"deleted": staff_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.get("/missions/routes/export")
    def export_routes(user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            return route_csv(route_data(connection))
        finally:
            connection.close()

    @app.get("/missions/allowances/export")
    def export_allowances(user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            return allowance_csv(allowance_data(connection))
        finally:
            connection.close()

    @app.put("/missions/allowances")
    def update_allowance(item: AllowanceInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            before = rate_snapshot(connection, "allowance", item.level)
            if not before:
                raise HTTPException(status_code=404, detail="Job level not found")
            cursor.execute("""UPDATE mission_allowance_rates SET daily_rwf=%s,zone1_rwf=%s,
                zone2_rwf=%s,zone3_rwf=%s WHERE job_level=%s""",
                (item.daily_rwf, item.zone1_rwf, item.zone2_rwf, item.zone3_rwf, item.level))
            record_rate_change(connection, "allowance", item.level, item.level, "updated", before, user)
            connection.commit()
            return {"level": item.level}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/allowances/import")
    def import_allowances(content: bytes = Body(media_type="text/csv"),
                          user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        items = parse_allowance_csv(content)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            for item in items:
                before = rate_snapshot(connection, "allowance", item.level)
                if not before:
                    raise HTTPException(status_code=422, detail=f"Job level {item.level} does not exist")
                cursor.execute("""UPDATE mission_allowance_rates SET daily_rwf=%s,zone1_rwf=%s,
                    zone2_rwf=%s,zone3_rwf=%s WHERE job_level=%s""",
                    (item.daily_rwf, item.zone1_rwf, item.zone2_rwf, item.zone3_rwf, item.level))
                record_rate_change(connection, "allowance", item.level, item.level, "updated", before, user)
            connection.commit()
            return {"updated": len(items)}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/routes/import")
    def import_routes(content: bytes = Body(media_type="text/csv"),
                      user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        entries = parse_route_csv(content)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            created = updated = 0
            for route_id, item in entries:
                cursor.execute("""SELECT route_id,is_active FROM mission_transport_routes
                    WHERE origin=%s AND destination=%s AND (%s IS NULL OR route_id<>%s)""",
                    (item.origin, item.destination, route_id, route_id))
                existing = cursor.fetchone()
                if existing is not None:
                    if route_id is None and not existing[1]:
                        before = rate_snapshot(connection, "route", existing[0])
                        cursor.execute("""UPDATE mission_transport_routes SET one_way_rwf=%s,is_active=TRUE
                            WHERE route_id=%s""", (item.one_way_rwf, existing[0]))
                        record_rate_change(connection, "route", existing[0],
                                           f"{item.origin} – {item.destination}", "restored", before, user)
                        updated += 1
                        continue
                    raise HTTPException(status_code=409, detail=f"{item.origin} – {item.destination} already exists. Use its route_id to update it.")
                if route_id is None:
                    cursor.execute("""INSERT INTO mission_transport_routes (origin,destination,one_way_rwf)
                        VALUES (%s,%s,%s)""", (item.origin, item.destination, item.one_way_rwf))
                    record_rate_change(connection, "route", cursor.lastrowid,
                                       f"{item.origin} – {item.destination}", "created", {}, user)
                    created += 1
                else:
                    cursor.execute("SELECT route_id FROM mission_transport_routes WHERE route_id=%s", (route_id,))
                    if cursor.fetchone() is None:
                        raise HTTPException(status_code=422, detail=f"Route ID {route_id} does not exist. Leave the ID blank to add a road.")
                    before = rate_snapshot(connection, "route", route_id)
                    cursor.execute("""UPDATE mission_transport_routes SET origin=%s,destination=%s,one_way_rwf=%s,is_active=TRUE
                        WHERE route_id=%s""", (item.origin, item.destination, item.one_way_rwf, route_id))
                    record_rate_change(connection, "route", route_id,
                                       f"{item.origin} – {item.destination}", "updated", before, user)
                    updated += 1
            connection.commit()
            return {"created": created, "updated": updated}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/routes", status_code=201)
    def create_route(item: RouteInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("SELECT route_id,is_active FROM mission_transport_routes WHERE origin=%s AND destination=%s",
                           (item.origin, item.destination))
            existing = cursor.fetchone()
            if existing is not None:
                if existing[1]:
                    raise HTTPException(status_code=409, detail="This road already exists. Edit its price instead.")
                before = rate_snapshot(connection, "route", existing[0])
                cursor.execute("""UPDATE mission_transport_routes SET one_way_rwf=%s,is_active=TRUE
                    WHERE route_id=%s""", (item.one_way_rwf, existing[0]))
                record_rate_change(connection, "route", existing[0],
                                   f"{item.origin} – {item.destination}", "restored", before, user)
                connection.commit()
                return {"route_id": existing[0]}
            cursor.execute("""INSERT INTO mission_transport_routes (origin,destination,one_way_rwf)
                VALUES (%s,%s,%s)""", (item.origin, item.destination, item.one_way_rwf))
            route_id = cursor.lastrowid
            record_rate_change(connection, "route", route_id,
                               f"{item.origin} – {item.destination}", "created", {}, user)
            connection.commit()
            return {"route_id": route_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.put("/missions/routes/{route_id}")
    def update_route(route_id: int, item: RouteInput, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            cursor.execute("SELECT route_id FROM mission_transport_routes WHERE route_id=%s", (route_id,))
            if cursor.fetchone() is None:
                raise HTTPException(status_code=404, detail="Route not found")
            cursor.execute("""SELECT route_id FROM mission_transport_routes
                WHERE origin=%s AND destination=%s AND route_id<>%s""",
                (item.origin, item.destination, route_id))
            if cursor.fetchone() is not None:
                raise HTTPException(status_code=409, detail="This road already exists. Edit its price instead.")
            before = rate_snapshot(connection, "route", route_id)
            cursor.execute("""UPDATE mission_transport_routes SET origin=%s,destination=%s,one_way_rwf=%s,is_active=TRUE
                WHERE route_id=%s""", (item.origin, item.destination, item.one_way_rwf, route_id))
            record_rate_change(connection, "route", route_id,
                               f"{item.origin} – {item.destination}", "updated", before, user)
            connection.commit()
            return {"route_id": route_id}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.delete("/missions/routes/{route_id}")
    def delete_route(route_id: int, user=Depends(core.require_password_change_complete)):
        require_reference_editor(user)
        connection = open_connection()
        try:
            cursor = connection.cursor()
            before = rate_snapshot(connection, "route", route_id)
            cursor.execute("SELECT route_id FROM mission_transport_routes WHERE route_id=%s AND is_active=TRUE FOR UPDATE", (route_id,))
            if cursor.fetchone() is None:
                raise HTTPException(status_code=404, detail="Route not found")
            cursor.execute("UPDATE mission_transport_routes SET is_active=FALSE WHERE route_id=%s", (route_id,))
            record_rate_change(connection, "route", route_id,
                               f"{before['origin']} – {before['destination']}", "archived", before, user)
            connection.commit()
            return {"deleted": route_id, "archived": True}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.post("/missions/preview")
    def preview_mission(item: MissionInput, exclude_mission_id: int | None = None,
                        user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            budget = budget_for(connection, item)
            budget["schedule_warnings"] = schedule_warnings_for(connection, item, exclude_mission_id)
            return budget
        finally:
            connection.close()

    @app.get("/missions")
    def list_missions(user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT mission_id,subject,departure_date,destination_district,
                payload_json,calculation_json,created_by_name,created_at,updated_at
                FROM mission_plans ORDER BY updated_at DESC LIMIT 200""")
            items = cursor.fetchall()
            for row in items:
                payload = json.loads(row.pop("payload_json"))
                calculation = json.loads(row.pop("calculation_json"))
                row["return_date"] = payload.get("return_date")
                row["budget_total_rwf"] = calculation.get("total_rwf")
                row["destination_districts"] = payload.get("destination_districts") or [row["destination_district"]]
            return {"items": items}
        finally:
            connection.close()

    @app.get("/missions/history")
    def mission_history(mission_id: int | None = None, category: str = "all",
                        user=Depends(core.require_password_change_complete)):
        if category not in ("all", "rates"):
            raise HTTPException(status_code=422, detail="Choose all changes or rate changes")
        connection = open_connection()
        try:
            cursor = connection.cursor(dictionary=True)
            if mission_id is not None:
                cursor.execute("""SELECT change_id,entity_type,entity_id,entity_label,action,changes_json,
                    changed_by_name,changed_at FROM mission_change_history
                    WHERE entity_type='mission' AND entity_id=%s ORDER BY change_id DESC LIMIT 200""",
                    (str(mission_id),))
            elif category == "rates":
                cursor.execute("""SELECT change_id,entity_type,entity_id,entity_label,action,changes_json,
                    changed_by_name,changed_at FROM mission_change_history
                    WHERE entity_type<>'mission' ORDER BY change_id DESC LIMIT 200""")
            else:
                cursor.execute("""SELECT change_id,entity_type,entity_id,entity_label,action,changes_json,
                    changed_by_name,changed_at FROM mission_change_history ORDER BY change_id DESC LIMIT 200""")
            rows = cursor.fetchall()
            for row in rows:
                row["changes"] = json.loads(row.pop("changes_json"))
            return {"items": rows}
        finally:
            connection.close()

    @app.post("/missions", status_code=201)
    def create_mission(item: MissionInput, user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            budget = budget_for(connection, item)
            schedule_warnings = schedule_warnings_for(connection, item)
            cursor = connection.cursor()
            cursor.execute("""INSERT INTO mission_plans (subject,departure_date,destination_district,
                payload_json,calculation_json,created_by_user_id,created_by_name)
                VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                (item.subject, item.departure_date, item.destination_district,
                 item.model_dump_json(), json.dumps(budget), user["user_id"], user["full_name"]))
            mission_id = cursor.lastrowid
            record_change(connection, "mission", mission_id, item.subject, "created", {},
                          mission_summary(item, budget), user)
            connection.commit()
            return {"mission_id": mission_id, "budget": budget, "schedule_warnings": schedule_warnings}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.get("/missions/{mission_id}")
    def get_mission(mission_id: int, user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            row, mission, budget = saved_plan(connection, mission_id)
            return {"mission_id": mission_id, "created_by": row["created_by_name"],
                    "mission": mission.model_dump(mode="json"), "budget": budget,
                    "schedule_warnings": schedule_warnings_for(connection, mission, mission_id)}
        finally:
            connection.close()

    @app.post("/missions/{mission_id}/review")
    def review_mission_draft(mission_id: int, selection: BulkClearanceInput,
                             user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            return review_saved_mission(connection, mission, budget, selection.team_key, selection.staff_id, mission_id)
        finally:
            connection.close()

    @app.put("/missions/{mission_id}")
    def update_mission(mission_id: int, item: MissionInput, user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            row, old_mission, old_budget = saved_plan(connection, mission_id)
            if row["created_by_user_id"] != user["user_id"] and user["department"] != "Admin":
                raise HTTPException(status_code=403, detail="Only the creator or Admin can update this draft")
            budget = budget_for(connection, item)
            schedule_warnings = schedule_warnings_for(connection, item, mission_id)
            cursor = connection.cursor()
            cursor.execute("""UPDATE mission_plans SET subject=%s,departure_date=%s,destination_district=%s,
                payload_json=%s,calculation_json=%s WHERE mission_id=%s""",
                (item.subject, item.departure_date, item.destination_district,
                 item.model_dump_json(), json.dumps(budget), mission_id))
            record_change(connection, "mission", mission_id, item.subject, "updated",
                          mission_summary(old_mission, old_budget), mission_summary(item, budget), user)
            connection.commit()
            return {"mission_id": mission_id, "budget": budget, "schedule_warnings": schedule_warnings}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @app.get("/missions/{mission_id}/memo")
    def download_memo(mission_id: int, user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            require_mission_review(connection, mission, budget, mission_id=mission_id)
            return document_response(build_memo(mission, budget), f"memo_{mission_file_label(mission)}_{mission_id}.docx")
        finally:
            connection.close()

    @app.post("/missions/{mission_id}/travel-clearance/{staff_id}")
    def download_clearance(mission_id: int, staff_id: int, identity: ClearanceInput,
                           user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            require_mission_review(connection, mission, budget, staff_id=staff_id, mission_id=mission_id)
            staff, _fares = reference_data(connection)
            person = next((row for row in staff if row["staff_id"] == staff_id), None)
            if person is None:
                raise HTTPException(status_code=404, detail="Staff member not found")
            saved_identity = ClearanceInput(salutation=identity.salutation,
                                            national_id=person["national_id"],
                                            bank_account=person["bank_account"])
            document = build_clearance(mission, budget, staff_id, saved_identity)
            return document_response(document, f"TC_{mission_file_label(mission)}_{staff_id}.docx")
        finally:
            connection.close()

    @app.post("/missions/{mission_id}/travel-clearances/batch")
    def download_clearances_batch(mission_id: int, selection: BulkClearanceInput,
                                  user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            require_mission_review(connection, mission, budget, team_key=selection.team_key, mission_id=mission_id)
            staff, _fares = reference_data(connection)
            return build_clearance_archive(mission, budget, staff, mission_id, selection.team_key)
        finally:
            connection.close()

    @app.post("/missions/{mission_id}/travel-clearances/combined")
    def download_clearances_combined(mission_id: int, selection: BulkClearanceInput,
                                     user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            require_mission_review(connection, mission, budget, team_key=selection.team_key, mission_id=mission_id)
            staff, _fares = reference_data(connection)
            document = build_combined_clearances(mission, budget, staff, selection.team_key)
            suffix = f"_{re.sub(r'[^A-Za-z0-9_-]+', '_', selection.team_key)}" if selection.team_key else ""
            return document_response(document, f"TCs_{mission_file_label(mission)}_{mission_id}{suffix}.docx")
        finally:
            connection.close()

    @app.post("/missions/{mission_id}/package")
    def download_mission_package(mission_id: int, user=Depends(core.require_password_change_complete)):
        connection = open_connection()
        try:
            _row, mission, budget = saved_plan(connection, mission_id)
            require_mission_review(connection, mission, budget, mission_id=mission_id)
            staff, _fares = reference_data(connection)
            return build_mission_package(mission, budget, staff, mission_id)
        finally:
            connection.close()
