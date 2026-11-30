"""Return-form handover register: Station -> HQ supervisor -> Data Processing -> Archive."""

from datetime import date, datetime
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator, model_validator


RETURN_FORM_STAGES = (
    "Station",
    "Observation Supervisor at HQ",
    "Data Processing",
    "Archive",
)

NEXT_STAGE = dict(zip(RETURN_FORM_STAGES, RETURN_FORM_STAGES[1:]))

RETURN_FORM_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS return_forms (
        return_form_id INT AUTO_INCREMENT PRIMARY KEY,
        station_id INT NOT NULL,
        form_type VARCHAR(120) NOT NULL,
        form_reference VARCHAR(120) NULL,
        period_start DATE NULL,
        period_end DATE NULL,
        item_count INT NOT NULL DEFAULT 1,
        current_stage VARCHAR(60) NOT NULL DEFAULT 'Station',
        current_stage_date DATE NOT NULL,
        notes TEXT NULL,
        created_by_user_id INT NULL,
        created_by_username VARCHAR(50) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT fk_return_form_station FOREIGN KEY (station_id)
            REFERENCES stations(station_id) ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT fk_return_form_creator FOREIGN KEY (created_by_user_id)
            REFERENCES users(user_id) ON DELETE SET NULL,
        INDEX idx_return_form_station_stage (station_id, current_stage, current_stage_date),
        INDEX idx_return_form_stage_date (current_stage, current_stage_date)
    )""",
    """CREATE TABLE IF NOT EXISTS return_form_handoffs (
        handoff_id INT AUTO_INCREMENT PRIMARY KEY,
        return_form_id INT NOT NULL,
        from_stage VARCHAR(60) NULL,
        to_stage VARCHAR(60) NOT NULL,
        handover_date DATE NOT NULL,
        note TEXT NULL,
        recorded_by_user_id INT NULL,
        recorded_by_username VARCHAR(50) NULL,
        recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_return_form_handoff_form FOREIGN KEY (return_form_id)
            REFERENCES return_forms(return_form_id) ON DELETE CASCADE,
        CONSTRAINT fk_return_form_handoff_user FOREIGN KEY (recorded_by_user_id)
            REFERENCES users(user_id) ON DELETE SET NULL,
        INDEX idx_return_form_handoff_form_date (return_form_id, handover_date, handoff_id)
    )""",
)


class ReturnFormCreate(BaseModel):
    station_id: int = Field(gt=0)
    form_type: str = Field(min_length=1, max_length=120)
    form_reference: str | None = Field(default=None, max_length=120)
    period_start: date | None = None
    period_end: date | None = None
    station_dispatch_date: date
    item_count: int = Field(default=1, ge=1, le=10000)
    notes: str | None = Field(default=None, max_length=3000)

    @field_validator("form_type")
    @classmethod
    def clean_form_type(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Enter a form type")
        return value

    @field_validator("form_reference", "notes")
    @classmethod
    def clean_optional_text(cls, value):
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def validate_period(self):
        if self.period_start and self.period_end and self.period_end < self.period_start:
            raise ValueError("Covered-to date must be on or after covered-from date")
        return self


class ReturnFormHandover(BaseModel):
    handover_date: date
    note: str | None = Field(default=None, max_length=3000)

    @field_validator("note")
    @classmethod
    def clean_note(cls, value):
        if value is None:
            return None
        return value.strip() or None


def ensure_return_form_tables(connection):
    cursor = connection.cursor()
    try:
        for statement in RETURN_FORM_SCHEMA:
            cursor.execute(statement)
    finally:
        cursor.close()


def next_stage(stage):
    return NEXT_STAGE.get(stage)


def roles_allowed_to_advance(stage):
    return {
        "Station": {"Admin", "Observation Officer", "Observation Supervisor", "Observation Supervisor at HQ"},
        "Observation Supervisor at HQ": {"Admin", "Observation Supervisor at HQ"},
        "Data Processing": {"Admin", "Observation Processing Officer"},
    }.get(stage, set())


def can_advance_stage(user, stage):
    return user["department"] in roles_allowed_to_advance(stage)


def return_form_register_roles():
    return {"Admin", "Observation Officer", "Observation Supervisor", "Observation Supervisor at HQ"}


def serialize_return_form(item, user):
    stage_date = item.get("current_stage_date")
    if isinstance(stage_date, datetime):
        stage_date = stage_date.date()
    age = max(0, (date.today() - stage_date).days) if isinstance(stage_date, date) else None
    item["stage_age_days"] = age
    item["pending_seven_days"] = bool(item.get("current_stage") != "Archive" and age is not None and age >= 7)
    item["next_stage"] = next_stage(item.get("current_stage"))
    item["can_advance"] = bool(item["next_stage"] and can_advance_stage(user, item["current_stage"]))
    return item


def can_access_station(cursor, core, user, station_id):
    if user["department"] not in core.ASSIGNED_STATION_ROLES:
        return
    cursor.execute("""SELECT 1 FROM user_station_assignments
        WHERE user_id = %s AND station_id = %s""", (user["user_id"], station_id))
    if cursor.fetchone() is None:
        raise HTTPException(status_code=403, detail="This return form is outside your assigned stations")


def return_form_query(cursor, core, user, return_form_id=None):
    query = """
        SELECT f.return_form_id, f.station_id, s.station_code, s.station_name, s.district,
            s.station_category, f.form_type, f.form_reference, f.period_start, f.period_end,
            f.item_count, f.current_stage, f.current_stage_date, f.notes,
            f.created_by_user_id, f.created_by_username, f.created_at, f.updated_at,
            COUNT(h.handoff_id) AS handoff_count
        FROM return_forms AS f
        INNER JOIN stations AS s ON s.station_id = f.station_id
        LEFT JOIN return_form_handoffs AS h ON h.return_form_id = f.return_form_id
    """
    parameters = []
    if user["department"] in core.ASSIGNED_STATION_ROLES:
        query += """ INNER JOIN user_station_assignments AS assignments
            ON assignments.station_id = f.station_id AND assignments.user_id = %s """
        parameters.append(user["user_id"])
    if return_form_id is not None:
        query += " WHERE f.return_form_id = %s "
        parameters.append(return_form_id)
    query += """ GROUP BY f.return_form_id, f.station_id, s.station_code, s.station_name, s.district,
        s.station_category, f.form_type, f.form_reference, f.period_start, f.period_end, f.item_count,
        f.current_stage, f.current_stage_date, f.notes, f.created_by_user_id, f.created_by_username,
        f.created_at, f.updated_at ORDER BY f.current_stage_date ASC, f.return_form_id DESC """
    cursor.execute(query, tuple(parameters))
    return cursor.fetchall()


def return_form_for_user(cursor, core, user, return_form_id, lock=False):
    if lock:
        cursor.execute("SELECT return_form_id FROM return_forms WHERE return_form_id = %s FOR UPDATE", (return_form_id,))
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail="Return form not found")
    rows = return_form_query(cursor, core, user, return_form_id)
    if not rows:
        raise HTTPException(status_code=404, detail="Return form not found")
    return rows[0]


def stage_notification_departments(stage):
    return {
        "Observation Supervisor at HQ": ("Observation Supervisor at HQ",),
        "Data Processing": ("Observation Processing Officer",),
        "Archive": ("Admin",),
    }.get(stage, ())


def create_stage_notifications(cursor, form, actor, stage, pending=False):
    departments = stage_notification_departments(stage)
    recipients = set()
    if form.get("created_by_user_id"):
        recipients.add(form["created_by_user_id"])
    if departments:
        placeholders = ", ".join(["%s"] * len(departments))
        cursor.execute(f"SELECT user_id FROM users WHERE is_active = TRUE AND department IN ({placeholders})", departments)
        recipients.update(row["user_id"] for row in cursor.fetchall())
    recipients.discard(actor["user_id"])
    if not recipients:
        return
    title = f"Return form {'awaiting' if pending else 'at'} {stage}"
    message = (f"{form['station_code']} - {form['station_name']}: {form['form_type']} "
               f"is {'awaiting handover to' if pending else 'now at'} {stage}.")
    cursor.executemany("""INSERT INTO notifications
        (user_id, notification_type, title, message, related_record_type, related_record_id)
        VALUES (%s, 'return_form', %s, %s, 'return_form', %s)""",
        [(recipient, title, message, form["return_form_id"]) for recipient in recipients])


def install_return_form_routes(app):
    from . import main as core

    @app.get("/return-forms")
    def list_return_forms(
        station_id: int | None = Query(default=None, gt=0),
        stage: str | None = Query(default=None, max_length=60),
        date_from: date | None = None,
        date_to: date | None = None,
        page: int | None = Query(default=1, ge=1),
        page_size: int = Query(default=25, ge=10, le=100),
        search: str | None = Query(default=None, max_length=100),
        sort_by: str = "current_stage_date",
        sort_order: Literal["asc", "desc"] = "desc",
        user=Depends(core.require_password_change_complete),
    ):
        connection = core.get_connection()
        try:
            core.ensure_application_tables(connection)
            ensure_return_form_tables(connection)
            cursor = connection.cursor(dictionary=True)
            forms = return_form_query(cursor, core, user)
            if station_id:
                forms = [item for item in forms if item["station_id"] == station_id]
            if stage:
                forms = [item for item in forms if item["current_stage"] == stage]
            if date_from:
                forms = [item for item in forms if item["current_stage_date"] >= date_from]
            if date_to:
                forms = [item for item in forms if item["current_stage_date"] <= date_to]
            forms = [serialize_return_form(item, user) for item in forms]
            forms = core.filter_sort_collection(
                forms, search,
                ("station_code", "station_name", "district", "station_category", "form_type",
                 "form_reference", "current_stage", "created_by_username", "notes"),
                sort_by, sort_order,
                {
                    "station": "station_name", "district": "district", "form_type": "form_type",
                    "reference": "form_reference", "current_stage": "current_stage",
                    "current_stage_date": "current_stage_date", "items": "item_count",
                    "created_by": "created_by_username", "created_at": "created_at",
                },
            )
            summary = {
                "total": len(forms),
                "station": sum(item["current_stage"] == "Station" for item in forms),
                "supervisor": sum(item["current_stage"] == "Observation Supervisor at HQ" for item in forms),
                "processing": sum(item["current_stage"] == "Data Processing" for item in forms),
                "archive": sum(item["current_stage"] == "Archive" for item in forms),
                "pending_seven_days": sum(item["pending_seven_days"] for item in forms),
            }
            return core.paginate_collection(forms, page, page_size, summary)
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.get("/return-forms/{return_form_id}/handoffs")
    def get_return_form_handoffs(return_form_id: int, user=Depends(core.require_password_change_complete)):
        connection = core.get_connection()
        try:
            core.ensure_application_tables(connection)
            ensure_return_form_tables(connection)
            cursor = connection.cursor(dictionary=True)
            form = serialize_return_form(return_form_for_user(cursor, core, user, return_form_id), user)
            cursor.execute("""SELECT handoff_id, from_stage, to_stage, handover_date, note,
                recorded_by_username, recorded_at FROM return_form_handoffs
                WHERE return_form_id = %s ORDER BY handover_date ASC, handoff_id ASC""", (return_form_id,))
            return {"form": form, "items": cursor.fetchall()}
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.post("/return-forms", status_code=201)
    def create_return_form(item: ReturnFormCreate, user=Depends(core.require_password_change_complete)):
        if user["department"] not in return_form_register_roles():
            raise HTTPException(status_code=403, detail="Only station staff, the HQ observation supervisor, or Admin can register a return form")
        connection = core.get_connection()
        try:
            core.ensure_application_tables(connection)
            ensure_return_form_tables(connection)
            cursor = connection.cursor(dictionary=True)
            can_access_station(cursor, core, user, item.station_id)
            cursor.execute("SELECT station_code, station_name FROM stations WHERE station_id = %s", (item.station_id,))
            station = cursor.fetchone()
            if station is None:
                raise HTTPException(status_code=404, detail="Station not found")
            cursor.execute("""INSERT INTO return_forms
                (station_id, form_type, form_reference, period_start, period_end, item_count,
                 current_stage, current_stage_date, notes, created_by_user_id, created_by_username)
                VALUES (%s, %s, %s, %s, %s, %s, 'Station', %s, %s, %s, %s)""",
                (item.station_id, item.form_type, item.form_reference, item.period_start, item.period_end,
                 item.item_count, item.station_dispatch_date, item.notes, user["user_id"], user["username"]))
            return_form_id = cursor.lastrowid
            cursor.execute("""INSERT INTO return_form_handoffs
                (return_form_id, from_stage, to_stage, handover_date, note,
                 recorded_by_user_id, recorded_by_username)
                VALUES (%s, NULL, 'Station', %s, %s, %s, %s)""",
                (return_form_id, item.station_dispatch_date, item.notes, user["user_id"], user["username"]))
            form = {
                "return_form_id": return_form_id, "station_code": station["station_code"],
                "station_name": station["station_name"], "form_type": item.form_type,
                "created_by_user_id": user["user_id"],
            }
            create_stage_notifications(cursor, form, user, "Observation Supervisor at HQ", pending=True)
            connection.commit()
            return {"return_form_id": return_form_id, "message": "Return form registered at Station and sent to the Observation Supervisor at HQ queue"}
        except Exception:
            connection.rollback()
            raise
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.put("/return-forms/{return_form_id}/advance")
    def advance_return_form(return_form_id: int, item: ReturnFormHandover,
                            user=Depends(core.require_password_change_complete)):
        connection = core.get_connection()
        try:
            core.ensure_application_tables(connection)
            ensure_return_form_tables(connection)
            cursor = connection.cursor(dictionary=True)
            form = return_form_for_user(cursor, core, user, return_form_id, lock=True)
            current_stage = form["current_stage"]
            next_value = next_stage(current_stage)
            if not next_value:
                raise HTTPException(status_code=409, detail="This return form is already archived")
            if not can_advance_stage(user, current_stage):
                raise HTTPException(status_code=403, detail=f"Only the responsible office can move a form from {current_stage}")
            current_date = form.get("current_stage_date")
            if isinstance(current_date, datetime):
                current_date = current_date.date()
            if item.handover_date < current_date:
                raise HTTPException(status_code=422, detail="Handover date cannot be earlier than the current-stage date")
            cursor.execute("""UPDATE return_forms SET current_stage = %s, current_stage_date = %s
                WHERE return_form_id = %s""", (next_value, item.handover_date, return_form_id))
            cursor.execute("""INSERT INTO return_form_handoffs
                (return_form_id, from_stage, to_stage, handover_date, note,
                 recorded_by_user_id, recorded_by_username)
                VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                (return_form_id, current_stage, next_value, item.handover_date, item.note,
                 user["user_id"], user["username"]))
            form["return_form_id"] = return_form_id
            create_stage_notifications(cursor, form, user, next_value)
            connection.commit()
            return {"return_form_id": return_form_id, "current_stage": next_value,
                    "message": f"Return form moved to {next_value}"}
        except Exception:
            connection.rollback()
            raise
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.get("/return-forms/export")
    def export_return_forms(
        format: Literal["csv", "pdf"],
        station_id: int | None = Query(default=None, gt=0),
        stage: str | None = Query(default=None, max_length=60),
        date_from: date | None = None,
        date_to: date | None = None,
        search: str | None = Query(default=None, max_length=100),
        sort_by: str = "current_stage_date",
        sort_order: Literal["asc", "desc"] = "desc",
        user=Depends(core.require_password_change_complete),
    ):
        result = list_return_forms(
            station_id=station_id, stage=stage, date_from=date_from, date_to=date_to,
            page=None, page_size=100, search=search, sort_by=sort_by, sort_order=sort_order, user=user,
        )
        forms = result if isinstance(result, list) else result["items"]
        headers = ["Station", "District", "Form type", "Reference", "Covered period", "Items",
                   "Current office", "Current-stage date", "Days at stage", "Registered by", "Registered at"]
        rows = [[
            f"{item['station_code']} - {item['station_name']}", item["district"], item["form_type"],
            item["form_reference"] or "", " to ".join(str(value) for value in (item["period_start"], item["period_end"]) if value) or "",
            item["item_count"], item["current_stage"], item["current_stage_date"], item["stage_age_days"],
            item["created_by_username"] or "", item["created_at"],
        ] for item in forms]
        if format == "csv":
            return core.csv_download("return-forms.csv", headers, rows)
        return core.pdf_download("return-forms.pdf", "Return Forms Register", headers, rows, user["username"])
