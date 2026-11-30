import unittest
from datetime import date
from unittest.mock import MagicMock

from fastapi import HTTPException

from backend.main import (MaintenanceRecord, MaintenanceTeam, arg_download_file_details, ensure_maintenance_instruments_installed,
                          maintenance_team_for_record, maintenance_team_payload,
                          maintenance_checklist_payload, maintenance_instrument_payload,
                          maintenance_qc_link_payload, maintenance_qc_matches,
                          station_maintenance_checks, update_maintenance_instrument_statuses)


class MaintenanceInstrumentTests(unittest.TestCase):
    def test_distinct_details_are_kept_per_instrument(self):
        record = MaintenanceRecord(
            station_id=1, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_ids=[3, 4], instrument_details=[
                {"instrument_id": 3, "issue": "Faulty battery", "action_done": "Replaced",
                 "recommendation": "Check voltage"},
                {"instrument_id": 4, "issue": "Loose cable", "action_done": "Reconnected",
                 "recommendation": None},
            ],
        )
        ids, details, issues, actions, recommendations = maintenance_instrument_payload(record)
        self.assertEqual(ids, [3, 4])
        self.assertEqual(details[0], (3, "Faulty battery", "Replaced", "Check voltage", "other"))
        self.assertEqual(details[1], (4, "Loose cable", "Reconnected", None, "none"))
        self.assertIn("Loose cable", issues)
        self.assertIn("Replaced", actions)
        self.assertEqual(recommendations, "Check voltage")

    def test_recommendation_types_update_the_matching_installed_instrument_status(self):
        record = MaintenanceRecord(
            station_id=7, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_details=[
                {"instrument_id": 3, "issue": "Sensor drift", "action_done": "Recorded",
                 "recommendation_type": "calibration"},
                {"instrument_id": 4, "issue": "Housing damaged", "action_done": "Secured",
                 "recommendation_type": "replacement"},
            ],
        )
        _, details, _, _, recommendations = maintenance_instrument_payload(record)
        self.assertEqual(details[0][3:], ("Calibration required", "calibration"))
        self.assertEqual(details[1][3:], ("Replacement required", "replacement"))
        self.assertEqual(recommendations, "Calibration required; Replacement required")

        cursor = MagicMock()
        cursor.fetchall.return_value = [(31, 3), (32, 4)]
        update_maintenance_instrument_statuses(
            cursor, 7, details, {"user_id": 9, "username": "technician"})
        updates = [call.args[1] for call in cursor.execute.call_args_list
                   if "UPDATE station_instruments" in call.args[0]]
        self.assertEqual(updates, [
            ("Needs Calibration", 9, "technician", 31),
            ("Needs Replacement", 9, "technician", 32),
        ])

    def test_other_recommendation_requires_a_description(self):
        record = MaintenanceRecord(
            station_id=7, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_details=[
                {"instrument_id": 3, "issue": "Fault", "action_done": "Recorded",
                 "recommendation_type": "other"},
            ],
        )
        with self.assertRaises(HTTPException) as error:
            maintenance_instrument_payload(record)
        self.assertEqual(error.exception.status_code, 400)

    def test_legacy_shared_fields_remain_usable(self):
        record = MaintenanceRecord(
            station_id=1, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_ids=[3, 4], issue="Routine check", activity_done="Cleaned",
        )
        _, details, *_ = maintenance_instrument_payload(record)
        self.assertEqual([item[1] for item in details], ["Routine check", "Routine check"])

    def test_selected_ids_must_match_details(self):
        record = MaintenanceRecord(
            station_id=1, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_ids=[3, 4], instrument_details=[
                {"instrument_id": 3, "issue": "Fault", "action_done": "Fixed"},
            ],
        )
        with self.assertRaises(HTTPException) as error:
            maintenance_instrument_payload(record)
        self.assertEqual(error.exception.status_code, 400)

    def test_maintenance_instruments_must_be_installed_at_the_selected_station(self):
        cursor = MagicMock()
        cursor.fetchall.return_value = [(3,), (4,)]
        ensure_maintenance_instruments_installed(cursor, 7, [3, 4])
        self.assertIn("FROM station_instruments", cursor.execute.call_args.args[0])
        self.assertEqual(cursor.execute.call_args.args[1], (7, 3, 4))

        cursor.fetchall.return_value = [(3,)]
        with self.assertRaises(HTTPException) as error:
            ensure_maintenance_instruments_installed(cursor, 7, [3, 4])
        self.assertEqual(error.exception.status_code, 400)

    def test_qc_candidates_match_an_installed_instrument_measurement_only(self):
        cursor = MagicMock()
        cursor.fetchall.return_value = [
            (3, "Air temperature|Relative humidity", '["183", "184"]'),
            (4, "Rainfall", '["5"]'),
        ]

        matches = maintenance_qc_matches(cursor, 7, [
            (21, "183 - Air temperature", "Open"),
            (22, "Rainfall", "Open"),
            (23, "Wind speed", "Open"),
        ])

        self.assertEqual(matches, {21: [3], 22: [4], 23: []})

    def test_qc_link_requires_the_selected_matching_instrument(self):
        cursor = MagicMock()
        # First query returns the selected QC issue, and the second returns
        # the installed instruments used for the measurement match.
        cursor.fetchall.side_effect = [
            [(21, "183 - Air temperature", "Open")],
            [(3, "Air temperature", '["183"]')],
        ]
        record = MaintenanceRecord(
            station_id=7, maintenance_date=date(2026, 9, 30), technicians="Team",
            instrument_details=[
                {"instrument_id": 3, "issue": "Sensor drift", "action_done": "Cleaned"},
            ],
            qc_resolution_links=[{"suspected_data_id": 21, "instrument_id": 3}],
        )

        links = maintenance_qc_link_payload(cursor, 7, [3], record.qc_resolution_links)
        self.assertEqual([(link.suspected_data_id, link.instrument_id) for link in links], [(21, 3)])
        self.assertEqual(links[0].maintenance_outcome, "Maintenance Completed")

    def test_qc_issue_cannot_be_linked_to_two_instruments_in_one_visit(self):
        cursor = MagicMock()
        record = MaintenanceRecord(
            station_id=7, maintenance_date=date(2026, 9, 30), technicians="Team",
            qc_resolution_links=[
                {"suspected_data_id": 21, "instrument_id": 3},
                {"suspected_data_id": 21, "instrument_id": 4},
            ],
        )

        with self.assertRaises(HTTPException) as error:
            maintenance_qc_link_payload(cursor, 7, [3, 4], record.qc_resolution_links)
        self.assertEqual(error.exception.status_code, 400)

    def test_automatic_weather_station_includes_water_collector_check(self):
        record = MaintenanceRecord(
            station_id=1, maintenance_date=date(2026, 9, 30), technicians="Team",
            checklist_details=[
                {"check_code": "station_environment", "issue": "Fence damaged", "action_done": "Secured", "recommendation": "Replace panel"},
                {"check_code": "water_collector", "issue": "Leaves present", "action_done": "Cleaned"},
                {"check_code": "other", "issue": "Sign faded", "action_done": "Recorded"},
            ],
        )
        details, findings, activities, recommendations = maintenance_checklist_payload(
            record, "Automatic Weather station")
        instrument_ids, instrument_details, *_ = maintenance_instrument_payload(record)
        self.assertEqual(instrument_ids, [])
        self.assertEqual(instrument_details, [])
        self.assertEqual([item[0] for item in details], ["station_environment", "water_collector", "other"])
        self.assertIn("Water collector: Leaves present", findings)
        self.assertIn("Station environment: Secured", activities)
        self.assertEqual(recommendations, "Station environment: Replace panel")
        self.assertEqual([code for code, _ in station_maintenance_checks("Principal Station")],
                         ["station_environment", "other"])

    def test_water_collector_cannot_be_saved_for_non_aws_station(self):
        record = MaintenanceRecord(
            station_id=1, maintenance_date=date(2026, 9, 30), technicians="Team",
            checklist_details=[{"check_code": "water_collector", "issue": "Blocked", "action_done": "Cleaned"}],
        )
        with self.assertRaises(HTTPException) as error:
            maintenance_checklist_payload(record, "Principal Station")
        self.assertEqual(error.exception.status_code, 400)

    def test_arg_download_accepts_logger_data_files_and_rejects_other_files(self):
        self.assertEqual(arg_download_file_details("station-7.DAT", b"raw logger data"),
                         "station-7.DAT")
        with self.assertRaises(HTTPException) as invalid_type:
            arg_download_file_details("station-7.pdf", b"not logger data")
        self.assertEqual(invalid_type.exception.status_code, 415)
        with self.assertRaises(HTTPException) as empty_file:
            arg_download_file_details("station-7.csv", b"")
        self.assertEqual(empty_file.exception.status_code, 400)

    def test_maintenance_team_must_match_the_station_district_and_date(self):
        cursor = MagicMock()
        team = MaintenanceTeam(
            team_name="Eastern team", district="Kayonza",
            period_start=date(2026, 9, 1), period_end=date(2026, 9, 30),
            member_user_ids=[4, 8],
        )
        cursor.fetchall.return_value = [(4, "Alice Tech", "alice"), (8, "Bob Tech", "bob")]
        districts, member_ids, _members = maintenance_team_payload(cursor, team)
        self.assertEqual(districts, ["Kayonza"])
        self.assertEqual(member_ids, [4, 8])

        cursor.fetchone.return_value = (12, "Eastern team", "Kayonza",
                                        date(2026, 9, 1), date(2026, 9, 30))
        cursor.fetchall.return_value = [
            (12, 4, "Alice Tech", "alice"), (12, 8, "Bob Tech", "bob"),
        ]
        selected = maintenance_team_for_record(cursor, 12, "Kayonza", date(2026, 9, 15))
        self.assertEqual(selected["maintenance_team_id"], 12)
        self.assertEqual(selected["technicians"], "Alice Tech, Bob Tech")

        cursor.fetchone.return_value = None
        with self.assertRaises(HTTPException) as mismatch:
            maintenance_team_for_record(cursor, 12, "Nyagatare", date(2026, 9, 15))
        self.assertEqual(mismatch.exception.status_code, 400)

    def test_maintenance_team_accepts_multiple_districts_without_duplicates(self):
        cursor = MagicMock()
        cursor.fetchall.return_value = [(4, "Alice Tech", "alice")]
        team = MaintenanceTeam(
            team_name="Southern circuit", districts=["Huye", "Nyanza", "Huye"],
            period_start=date(2026, 11, 19), period_end=date(2026, 11, 21),
            member_user_ids=[4],
        )

        districts, member_ids, _members = maintenance_team_payload(cursor, team)

        self.assertEqual(districts, ["Huye", "Nyanza"])
        self.assertEqual(member_ids, [4])


if __name__ == "__main__":
    unittest.main()
