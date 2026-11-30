import asyncio
import io
import unittest
from datetime import date
from decimal import Decimal
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from openpyxl import Workbook, load_workbook

from backend import main, rainfall_reports


def report_file(rows):
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["Station_Name", "District", "Latitude", "Longitude", "Rainfall (mm)"])
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


class RainfallReportTests(unittest.IsolatedAsyncioTestCase):
    def test_parse_trims_names_and_keeps_zero(self):
        readings = rainfall_reports.parse_rainfall_workbook(report_file([
            (" Butaro ", " Burera ", -1.41, 29.83, 0),
            (" Ruli ", " Gakenke ", -1.81, 29.81, 2.4),
        ]))
        self.assertEqual(readings[0][:3], ("butaro|burera", "Butaro", "Burera"))
        self.assertEqual(readings[0][-1], Decimal("0"))
        self.assertEqual(rainfall_reports.station_key("Nemba_Paroisse", "Gakenke"),
                         rainfall_reports.station_key("Nemba-Paroisse", "Gakenke"))

    def test_parse_rejects_duplicates_and_invalid_values(self):
        with self.assertRaises(HTTPException) as duplicate:
            rainfall_reports.parse_rainfall_workbook(report_file([
                ("Butaro", "Burera", -1.41, 29.83, 2),
                (" butaro ", "burera", -1.41, 29.83, 3),
            ]))
        self.assertEqual(duplicate.exception.status_code, 400)
        with self.assertRaises(HTTPException) as negative:
            rainfall_reports.parse_rainfall_workbook(report_file([
                ("Butaro", "Burera", -1.41, 29.83, -1),
            ]))
        self.assertEqual(negative.exception.status_code, 400)

    def test_accumulation_filters_on_period_total_and_preserves_coverage(self):
        rows = [dict(station_name="Butaro", district="Burera", latitude=Decimal("-1.41"),
                     longitude=Decimal("29.83"), rainfall_mm=Decimal("22.4"), days_reported=2),
                dict(station_name="Ruli", district="Gakenke", latitude=Decimal("-1.81"),
                     longitude=Decimal("29.81"), rainfall_mm=Decimal("4.2"), days_reported=1)]
        result = rainfall_reports.accumulate_rows(rows, date(2026, 10, 1), date(2026, 10, 3), "gt", 20)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["rainfall_mm"], 22.4)
        self.assertEqual(result[0]["days_reported"], 2)
        self.assertEqual(result[0]["days_in_range"], 3)
        self.assertEqual(result[0]["station_category"], "Not classified")
        self.assertEqual(rainfall_reports.accumulate_rows(rows, date(2026, 10, 1),
                         date(2026, 10, 3), "lte", 20, district="Gakenke")[0]["station_name"], "Ruli")
        categorized = [dict(rows[0], station_key="butaro|burera", station_category="Automatic Weather station")]
        self.assertEqual(rainfall_reports.accumulate_rows(categorized, date(2026, 10, 1), date(2026, 10, 3),
                         station_key_filter="butaro|burera", station_category="Automatic Weather station")[0]["station_name"], "Butaro")

    def test_xlsx_export_contains_filtered_totals(self):
        rows = [dict(station_name="Butaro", district="Burera", latitude=-1.41,
                     longitude=29.83, rainfall_mm=22.4, days_reported=2, days_in_range=3)]
        response = rainfall_reports.export_accumulation(rows, date(2026, 10, 1), date(2026, 10, 3), "xlsx")
        sheet = load_workbook(io.BytesIO(response.body), read_only=True, data_only=True).active
        self.assertEqual(sheet["F2"].value, 22.4)
        self.assertEqual(sheet["H2"].value, 3)

    async def test_reupload_replaces_only_the_selected_date(self):
        endpoint = next(route.endpoint for route in main.app.routes
                        if getattr(route, "path", None) == "/rainfall-reports" and "POST" in route.methods)
        payload = report_file([("Butaro", "Burera", -1.41, 29.83, 2.4)])

        class Request:
            async def body(self):
                return payload

        connection = MagicMock()
        cursor = connection.cursor.return_value
        cursor.fetchone.return_value = {"report_id": 9}
        with patch.object(main, "get_connection", return_value=connection), \
                patch.object(rainfall_reports, "ensure_rainfall_tables"):
            result = await endpoint(Request(), report_date=date(2026, 10, 1),
                                    filename="daily.xlsx", user=dict(department="Admin", username="tester"))
        self.assertEqual(result["stations"], 1)
        cursor.execute.assert_any_call("DELETE FROM rainfall_report_readings WHERE report_id=%s", (9,))
        self.assertEqual(cursor.executemany.call_args.args[1][0][0], 9)
        connection.commit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
