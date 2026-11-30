import unittest
import asyncio
import json
from datetime import date
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from backend.main import (
    MonthlyReportingStatus, get_reporting_history, get_reporting_status,
    get_reporting_stations, reporting_percentage, save_reporting_status, delete_reporting_status,
    upload_non_reported_station_file,
)


class ReportingStatusTests(unittest.TestCase):
    def test_percentage_calculates_a_share_of_expected_stations(self):
        self.assertEqual(reporting_percentage(8, 13), 61.5)
        self.assertIsNone(reporting_percentage(None, 10))
        self.assertEqual(reporting_percentage(0, 0), 0)

    @patch("backend.main.uploaded_reporting_counts", return_value=([
        {"report_month": "2026-09", "reported_stations": 9},
    ], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_save_includes_operational_maintenance_and_suspended_in_expected(self, get_connection, _ensure, _uploaded):
        connection = get_connection.return_value
        connection.cursor.return_value.fetchone.side_effect = [
            {"operational_stations": 8, "under_maintenance_stations": 2, "suspended_stations": 3},
            None,
            {"reporting_status_id": 4, "report_month": "2026-09", "expected_stations": 13,
             "reported_stations": 9, "notes": None},
        ]
        item = MonthlyReportingStatus(report_month="2026-09", reported_stations=9)
        save_reporting_status(item, {"user_id": 1, "username": "tester"})
        calls = connection.cursor.return_value.execute.call_args_list
        values = next(call.args[1] for call in calls if "INSERT INTO monthly_reporting_status" in call.args[0])
        self.assertEqual(values[1:6], (13, 8, 2, 3, 9))
        audit = next(call.args[1] for call in calls if "INSERT INTO monthly_reporting_changes" in call.args[0])
        self.assertEqual(audit[2], "Created")
        self.assertEqual(json.loads(audit[4])["reported_stations"], 9)
        connection.commit.assert_called_once()

    @patch("backend.main.uploaded_reporting_counts", return_value=([
        {"report_month": "2026-09", "reported_stations": 9},
    ], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_save_uses_uploaded_total_instead_of_a_client_value(self, get_connection, _ensure, _uploaded):
        connection = get_connection.return_value
        connection.cursor.return_value.fetchone.side_effect = [
            {"operational_stations": 8, "under_maintenance_stations": 2, "suspended_stations": 3},
            None,
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 9, "notes": None},
        ]
        item = MonthlyReportingStatus(report_month="2026-09", reported_stations=14)
        save_reporting_status(item, {"user_id": 1, "username": "tester"})
        values = next(call.args[1] for call in connection.cursor.return_value.execute.call_args_list
                      if "INSERT INTO monthly_reporting_status" in call.args[0])
        self.assertEqual(values[5], 9)

    @patch("backend.main.uploaded_reporting_counts", return_value=([], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_read_keeps_legacy_percentage_unavailable(self, get_connection, _ensure, _uploaded):
        cursor = get_connection.return_value.cursor.return_value
        cursor.fetchone.return_value = {"total_stations": 15, "operational_stations": 8,
                                        "under_maintenance_stations": 2, "suspended_stations": 3,
                                        "closed_stations": 2}
        cursor.fetchall.side_effect = [[], [
            {"report_month": "2026-09", "expected_stations": 8, "operational_stations": None,
             "under_maintenance_stations": None, "suspended_stations": None, "reported_stations": 7},
            {"report_month": "2026-10", "expected_stations": 10, "operational_stations": 8,
             "under_maintenance_stations": 2, "suspended_stations": None, "reported_stations": 9},
            {"report_month": "2026-11", "expected_stations": 13, "operational_stations": 8,
             "under_maintenance_stations": 2, "suspended_stations": 3, "reported_stations": 9},
        ], []]
        result = get_reporting_status({"department": "Admin"})
        self.assertEqual(result["total_stations"], 15)
        self.assertEqual(result["closed_stations"], 2)
        self.assertEqual(result["expected_stations"], 13)
        self.assertEqual(result["current_reporting_percent"], 69.2)
        items = {item["report_month"]: item for item in result["items"]}
        self.assertIsNone(items["2026-09"]["reporting_percent"])
        self.assertIsNone(items["2026-09"]["expected_stations"])
        self.assertIsNone(items["2026-10"]["reporting_percent"])
        self.assertEqual(items["2026-11"]["reporting_percent"], 69.2)
        self.assertEqual(items["2026-11"]["pending_stations"], 4)

    @patch("backend.main.uploaded_reporting_counts", return_value=([], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_current_panel_does_not_depend_on_monthly_records(self, get_connection, _ensure, _uploaded):
        cursor = get_connection.return_value.cursor.return_value
        cursor.fetchone.return_value = {"total_stations": 4, "operational_stations": 2,
                                        "under_maintenance_stations": 1, "suspended_stations": 1,
                                        "closed_stations": 0}
        cursor.fetchall.side_effect = [[], [], []]
        result = get_reporting_status({"department": "Admin"})
        self.assertEqual(result["items"], [])
        self.assertEqual(result["expected_stations"], 4)
        self.assertEqual(result["current_reporting_percent"], 0)

    @patch("backend.main.uploaded_reporting_counts", return_value=([
        {"report_month": "2026-09", "reported_stations": 2, "station_codes": ["A", "C"]},
    ], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_station_details_filter_by_category_and_reporting_state(self, get_connection, _ensure, _uploaded):
        cursor = get_connection.return_value.cursor.return_value
        cursor.fetchall.return_value = [
            {"station_id": 1, "station_code": "A", "station_name": "Automatic", "district": "Gasabo",
             "station_category": "Automatic Weather station", "status": "Operational"},
            {"station_id": 2, "station_code": "B", "station_name": "Manual", "district": "Bugesera",
             "station_category": "Rainfall Station", "status": "Under maintenance"},
            {"station_id": 3, "station_code": "C", "station_name": "Rain", "district": "Bugesera",
             "station_category": "Rainfall Station", "status": "Suspended"},
        ]
        result = get_reporting_stations(
            report_month="2026-09", station_category="Rainfall Station", reporting_state="non_reported", _user={}
        )
        self.assertEqual([item["station_code"] for item in result["items"]], ["B"])
        self.assertEqual(result["items"][0]["reporting_status"], "Non-reported")
        self.assertEqual(result["summary"], {
            "reported": 1, "non_reported": 1, "under_maintenance": 1, "suspended": 1,
        })

    @patch("backend.main.uploaded_reporting_counts", return_value=([
        {"report_month": "2026-09", "reported_stations": 9},
    ], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_edit_records_previous_and_new_values(self, get_connection, _ensure, _uploaded):
        connection = get_connection.return_value
        connection.cursor.return_value.fetchone.side_effect = [
            {"operational_stations": 8, "under_maintenance_stations": 2, "suspended_stations": 3},
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 6},
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 9},
        ]
        save_reporting_status(MonthlyReportingStatus(report_month="2026-09", reported_stations=9),
                              {"user_id": 1, "username": "tester", "edit_reason": "Corrected monthly total"})
        calls = connection.cursor.return_value.execute.call_args_list
        audit = next(call.args[1] for call in calls if "INSERT INTO monthly_reporting_changes" in call.args[0])
        self.assertEqual(audit[2], "Updated")
        self.assertEqual(json.loads(audit[3])["reported_stations"], 6)
        self.assertEqual(json.loads(audit[4])["reported_stations"], 9)
        self.assertEqual(audit[7], "Corrected monthly total")

    @patch("backend.main.uploaded_reporting_counts", return_value=([
        {"report_month": "2026-09", "reported_stations": 9},
    ], []))
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_edit_requires_reason(self, get_connection, _ensure, _uploaded):
        connection = get_connection.return_value
        connection.cursor.return_value.fetchone.side_effect = [
            {"operational_stations": 8, "under_maintenance_stations": 2, "suspended_stations": 3},
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 6},
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 9},
        ]
        with self.assertRaises(HTTPException) as error:
            save_reporting_status(MonthlyReportingStatus(report_month="2026-09", reported_stations=9),
                                  {"user_id": 1, "username": "tester"})
        self.assertEqual(error.exception.status_code, 422)
        connection.rollback.assert_called_once()

    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_history_returns_structured_changes(self, get_connection, _ensure):
        cursor = get_connection.return_value.cursor.return_value
        cursor.fetchone.return_value = {"total": 1}
        cursor.fetchall.return_value = [{"change_id": 1, "before_data": '{"reported_stations": 6}',
                                         "after_data": '{"reported_stations": 9}'}]
        result = get_reporting_history(page=1, page_size=25, report_month=None,
                                       sort_by="action", sort_order="asc", _user={})
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["items"][0]["before_data"]["reported_stations"], 6)
        self.assertIn("ORDER BY action ASC", cursor.execute.call_args_list[-1].args[0])

    @patch("backend.main.archive_deleted_item")
    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_delete_keeps_an_audit_snapshot(self, get_connection, _ensure, archive):
        connection = get_connection.return_value
        cursor = connection.cursor.return_value
        cursor.fetchone.side_effect = [
            {"report_month": date(2026, 9, 1)},
            {"reporting_status_id": 4, "report_month": "2026-09", "reported_stations": 9},
            None,
        ]
        delete_reporting_status(4, {"user_id": 1, "username": "tester"})
        archive.assert_called_once_with(connection, "reporting_status", 4,
                                        {"user_id": 1, "username": "tester"})
        audit = next(call.args[1] for call in cursor.execute.call_args_list
                     if "INSERT INTO monthly_reporting_changes" in call.args[0])
        self.assertEqual(audit[2], "Deleted")
        self.assertEqual(json.loads(audit[3])["reported_stations"], 9)
        connection.commit.assert_called_once()

    @patch("backend.main.ensure_application_tables")
    @patch("backend.main.get_connection")
    def test_file_replacement_is_recorded(self, get_connection, _ensure):
        connection = get_connection.return_value
        cursor = connection.cursor.return_value
        cursor.fetchone.side_effect = [(4,), ("old.csv", 100, "first-user")]
        request = AsyncMock()
        request.body.return_value = b"station_id\n1\n"
        request.headers = {"content-type": "text/csv"}
        asyncio.run(upload_non_reported_station_file(
            request, report_month="2026-09", filename="new.csv",
            user={"user_id": 1, "username": "tester", "edit_reason": "Revised station list"},
        ))
        audit = next(call.args[1] for call in cursor.execute.call_args_list
                     if "INSERT INTO monthly_reporting_changes" in call.args[0])
        self.assertEqual(audit[2], "File uploaded")
        self.assertEqual(json.loads(audit[3])["filename"], "old.csv")
        self.assertEqual(json.loads(audit[4])["filename"], "new.csv")
        connection.commit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
