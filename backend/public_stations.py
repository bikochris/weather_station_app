"""Read-only station views for QR labels, without account access."""

import sqlite3
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from reportlab.graphics import renderPDF, renderSVG
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing, Group
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from .observation_storage import STORAGE_ROOT


class StationIdInput(BaseModel):
    station_code: str = Field(min_length=1, max_length=50)


def station_qr_url(base_url, station_id):
    parsed = urlsplit(base_url.strip())
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname or
            parsed.username or parsed.password or parsed.query or parsed.fragment or
            parsed.path not in {"", "/"}):
        raise HTTPException(status_code=422, detail="Enter a server address such as https://weather.example.org")
    return f"{parsed.scheme}://{parsed.netloc}/app/public-station.html?station={station_id}"


def qr_drawing(url, size):
    widget = QrCodeWidget(url)
    left, bottom, right, top = widget.getBounds()
    inner = size - 20
    scale = inner / max(right - left, top - bottom)
    drawing = Drawing(size, size)
    group = Group()
    group.transform = [scale, 0, 0, scale, 10 - left * scale, 10 - bottom * scale]
    group.add(widget)
    drawing.add(group)
    return drawing


def observation_elements(station_code):
    path = Path(STORAGE_ROOT) / "analysis-cache.sqlite"
    if not path.is_file():
        return []
    try:
        with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2) as index:
            rows = index.execute("""SELECT element, COUNT(*), MIN(stamp), MAX(stamp)
                FROM observations WHERE station = ? GROUP BY element ORDER BY element""",
                (station_code,)).fetchall()
            return [dict(element_id=element, readings=count, first_at=first_at,
                         latest_at=latest_at,
                         latest_value=index.execute("""SELECT value FROM observations
                             WHERE station = ? AND element = ? AND stamp = ?""",
                             (station_code, element, latest_at)).fetchone()[0])
                    for element, count, first_at, latest_at in rows]
    except (sqlite3.Error, OSError):
        return []


def install_public_station_routes(app, core):
    @app.post("/public/stations/{station_id}/profile")
    def public_station_profile(station_id: int, item: StationIdInput):
        connection = core.get_connection()
        try:
            core.ensure_application_tables(connection)
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT station_id, station_code, station_name, station_category,
                status, province, district, sector, latitude, longitude, altitude
                FROM stations WHERE station_id = %s AND station_code = %s""",
                (station_id, item.station_code.strip()))
            station = cursor.fetchone()
            if station is None:
                raise HTTPException(status_code=404, detail="Station ID does not match this QR code")

            def rows(query, *params):
                cursor.execute(query, params)
                return cursor.fetchall()

            coordinates = (station["latitude"], station["longitude"], station["altitude"])
            colocated = rows("""SELECT station_name, station_category, status FROM stations
                WHERE latitude = %s AND longitude = %s AND altitude = %s AND station_id <> %s
                ORDER BY station_name""", *coordinates, station_id)
            photos = rows("""SELECT photo_view, uploaded_at FROM station_profile_photos
                WHERE station_id = %s ORDER BY photo_view""", station_id)
            instruments = rows("""SELECT i.instrument_name, si.model, si.status,
                si.installation_date, si.recommended_calibration_date,
                si.recommended_replacement_date FROM station_instruments si
                JOIN instruments i ON i.instrument_id = si.instrument_id
                WHERE si.station_id = %s ORDER BY i.instrument_name""", station_id)
            maintenance = rows("""SELECT maintenance_date, issue, activity_done, recommendations
                FROM maintenance_records WHERE station_id = %s
                ORDER BY maintenance_date DESC, maintenance_id DESC LIMIT 50""", station_id)
            inspections = rows("""SELECT inspection_date, finding, workflow_stage, status
                FROM station_inspections WHERE station_id = %s
                ORDER BY inspection_date DESC, inspection_id DESC LIMIT 50""", station_id)
            quality = rows("""SELECT created_at AS reported_at, issue, status,
                COALESCE(final_comment, how_solved) AS resolution
                FROM suspected_data_records WHERE station_id = %s
                ORDER BY created_at DESC, suspected_data_id DESC LIMIT 50""", station_id)
            performance = rows("""SELECT report_month, score FROM station_performance
                WHERE station_id = %s ORDER BY report_month DESC, performance_id DESC LIMIT 24""", station_id)
            availability = rows("""SELECT report_month, daily_available, daily_expected,
                hourly_available, hourly_expected, overall_percent FROM data_upload_results
                WHERE station_id = %s ORDER BY report_month DESC, result_id DESC LIMIT 24""", station_id)
            visits = rows("""SELECT COUNT(*) AS visits, COALESCE(SUM(visitor_count), 0) AS visitors
                FROM station_visitors WHERE station_id = %s""", station_id)[0]
            volunteers = rows("""SELECT COUNT(*) AS total FROM station_volunteers
                WHERE station_id = %s""", station_id)[0]["total"]
            site_contacts = rows("""SELECT COUNT(*) AS total FROM station_site_contacts
                WHERE latitude = %s AND longitude = %s AND altitude = %s""", *coordinates)[0]["total"]
            return dict(station=station, colocated=colocated, photos=photos,
                        observations=observation_elements(station["station_code"]),
                        availability=availability, performance=performance,
                        instruments=instruments, maintenance=maintenance, inspections=inspections,
                        quality=quality, people=dict(visits=visits["visits"],
                        visitors=visits["visitors"], volunteers=volunteers, site_contacts=site_contacts))
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.post("/public/stations/{station_id}/photos/{photo_view}")
    def public_station_photo(station_id: int, photo_view: str, item: StationIdInput):
        if photo_view not in {"station", "inside_box"}:
            raise HTTPException(status_code=404, detail="Photo not found")
        connection = core.get_connection()
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""SELECT p.file_data, p.content_type FROM station_profile_photos p
                JOIN stations s ON s.station_id = p.station_id
                WHERE p.station_id = %s AND p.photo_view = %s AND s.station_code = %s""",
                (station_id, photo_view, item.station_code.strip()))
            photo = cursor.fetchone()
            if photo is None:
                raise HTTPException(status_code=404, detail="Photo not found")
            return Response(content=photo["file_data"], media_type=photo["content_type"],
                            headers={"Cache-Control": "no-store"})
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()

    @app.get("/public/stations/{station_id}/qr.svg")
    def public_station_qr(station_id: int, base_url: str = Query(max_length=300)):
        url = station_qr_url(base_url, station_id)
        return Response(content=renderSVG.drawToString(qr_drawing(url, 240)),
                        media_type="image/svg+xml", headers={"Cache-Control": "no-store"})

    @app.get("/stations/qr-codes.pdf")
    def station_qr_labels(base_url: str = Query(max_length=300),
                          _user=Depends(core.require_password_change_complete)):
        station_qr_url(base_url, 1)
        connection = core.get_connection()
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("SELECT station_id, station_code, station_name FROM stations ORDER BY station_name")
            stations = cursor.fetchall()
        finally:
            if "cursor" in locals():
                cursor.close()
            connection.close()
        output = BytesIO()
        pdf = canvas.Canvas(output, pagesize=A4)
        width, height = A4
        for index, station in enumerate(stations):
            if index and index % 12 == 0:
                pdf.showPage()
            column, row = (index % 12) % 3, (index % 12) // 3
            x, y = 32 + column * 188, height - 202 - row * 202
            renderPDF.draw(qr_drawing(station_qr_url(base_url, station["station_id"]), 132), pdf, x + 22, y + 44)
            pdf.setFont("Helvetica-Bold", 9)
            pdf.drawCentredString(x + 88, y + 31, str(station["station_code"])[:24])
            pdf.setFont("Helvetica", 8)
            pdf.drawCentredString(x + 88, y + 17, str(station["station_name"])[:30])
        pdf.save()
        return Response(content=output.getvalue(), media_type="application/pdf",
                        headers={"Content-Disposition": 'attachment; filename="station-qr-codes.pdf"'})
