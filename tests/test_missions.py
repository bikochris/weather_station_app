import io
import unittest
import zipfile
from datetime import date

from docx import Document
from fastapi import HTTPException

from backend.mission_budget import MissionInput, StaffInput, calculate_mission
from backend.missions import (CarRateInput, CateringRatesInput, ClearanceInput, SEED_STAFF, allowance_csv, build_clearance, build_clearance_archive, build_combined_clearances, build_memo, build_mission_package,
                              parse_allowance_csv, parse_route_csv, parse_staff_csv, route_csv, route_data, staff_csv)
from backend.mission_review import changed_fields, mission_summary, review_mission
from backend.mission_schedule import find_schedule_conflicts


class StaffCsvTests(unittest.TestCase):
    def test_car_rate_validation(self):
        self.assertEqual(CarRateInput(car_type="  Mini bus  ", daily_rwf=50000).car_type, "Mini bus")
        with self.assertRaises(ValueError):
            CarRateInput(car_type="SUV", daily_rwf=0)

    def test_catering_rate_validation(self):
        self.assertEqual(CateringRatesInput(breakfast_rwf=4500, lunch_rwf=8000).lunch_rwf, 8000)
        with self.assertRaises(ValueError):
            CateringRatesInput(breakfast_rwf=-1, lunch_rwf=8000)

    def test_export_import_round_trip_and_new_row(self):
        response = staff_csv([{"staff_id": 7, "name": "Example Staff", "national_id": "123",
                               "position": "Observer", "bank_account": "Account, Bank",
                               "level": "4-7", "workplace": "Kigali"}])
        rows = parse_staff_csv(response.body + b",New Staff,,Technician,,4-7,Huye\r\n")
        self.assertEqual(rows[0][0], 7)
        self.assertEqual(rows[0][1].bank_account, "Account, Bank")
        self.assertIsNone(rows[1][0])

    def test_invalid_csv_cannot_be_imported(self):
        heading = b"staff_id,name,national_id,position,bank_account,level,workplace\n"
        for content in (heading + b"7,A B,,Observer,,4-7,Huye\n7,C D,,Observer,,4-7,Huye\n",
                        heading + b"7,A B,,Observer,,Unknown,Huye\n",
                        b"name,position\nA B,Observer\n"):
            with self.assertRaises(HTTPException) as context:
                parse_staff_csv(content)
            self.assertEqual(context.exception.status_code, 422)

    def test_route_csv_round_trip_and_duplicate_rejection(self):
        response = route_csv([{"route_id": 5, "origin": "Ngoma", "destination": "Kigali", "one_way_rwf": 3070}])
        parsed = parse_route_csv(response.body)
        self.assertEqual(parsed[0][0], 5)
        self.assertEqual(parsed[0][1].one_way_rwf, 3070)
        self.assertEqual(parse_route_csv(route_csv([{"route_id": 6, "origin": "Huye",
                                                    "destination": "Kigali", "one_way_rwf": 0}]).body)
                         [0][1].one_way_rwf, 0)
        with self.assertRaises(HTTPException) as context:
            parse_route_csv(response.body + b"5,Ngoma,Kigali,4000\n")
        self.assertEqual(context.exception.status_code, 422)

    def test_allowance_csv_round_trip_and_invalid_senior_nights(self):
        response = allowance_csv([{"level": "4-7", "daily_rwf": 10000,
                                   "zone1_rwf": 40000, "zone2_rwf": 38000, "zone3_rwf": 32000}])
        self.assertEqual(parse_allowance_csv(response.body)[0].zone3_rwf, 32000)
        with self.assertRaises(HTTPException):
            parse_allowance_csv(b"level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf\nD/E,18000,100,,\n")

    def test_archived_route_flag_from_database_is_boolean(self):
        class Cursor:
            def execute(self, *_args):
                pass
            def fetchall(self):
                return [{"route_id": 1, "is_active": 0}, {"route_id": 2, "is_active": 1}]
            def close(self):
                pass
        class Connection:
            def cursor(self, **_kwargs):
                return Cursor()
        self.assertEqual([row["is_active"] for row in route_data(Connection(), include_archived=True)],
                         [False, True])


class MissionBudgetTests(unittest.TestCase):
    def setUp(self):
        self.staff = {number: {"name": name, "position": position, "workplace": workplace,
                               "level": "H/2" if name == "Dr IYAKAREMYE Vedaste" else "4-7"}
                      for number, (name, position, workplace) in enumerate(SEED_STAFF, start=1)}
        self.fares = {(next(key for key, value in self.staff.items() if value["name"] == name), "Ngoma"): fare
                      for name, fare in (("MUNYESHYAKA Leonard", 3664), ("NIRERE Anitha", 4535),
                                         ("NIWAMANYA Angel", 2297), ("NIYIGENA Bernard", 3821))}

    def mission(self, participants=None, **changes):
        data = dict(subject="Climsoft Web refresher training", purpose="Train data managers",
                    destination_name="Kazo Meteorological Station", destination_district="Ngoma",
                    departure_date="2026-08-30", return_date="2026-09-05",
                    vehicle_type="Minibus", vehicle_days=2, vehicle_rate_rwf=177132,
                    participants=participants or [{"staff_id": key, "distance_km": 100,
                        "transport_trips": 2 if (key, "Ngoma") in self.fares else 0}
                        for key in self.staff])
        data.update(changes)
        return MissionInput.model_validate(data)

    def test_revised_memo_totals_reconcile(self):
        participants = self.mission().model_dump()["participants"]
        participants[5]["distance_km"] = 0  # Kazo staff member is on site.
        budget = calculate_mission(self.mission(participants), self.staff, self.fares)
        self.assertEqual(budget["days"], 7)
        self.assertEqual(budget["nights"], 6)
        self.assertEqual(budget["mission_allowance_rwf"], 2950000)
        self.assertEqual(budget["public_transport_rwf"], 28634)
        self.assertEqual(budget["car_hire_rwf"], 354264)
        self.assertEqual(budget["total_rwf"], 3332898)

    def test_car_count_multiplies_rent_and_old_drafts_default_to_one_car(self):
        one_car = self.mission([{"staff_id": 1, "distance_km": 100}])
        self.assertEqual(one_car.vehicle_count, 1)
        two_cars = self.mission([{"staff_id": 1, "distance_km": 100}], vehicle_count=2)
        budget = calculate_mission(two_cars, self.staff, self.fares)
        self.assertEqual(budget["car_hire_rwf"], 708528)
        self.assertIn("Vehicle hire calculation: 2 cars × 2 days × 177,132 RWF per car per day",
                      [p.text for p in build_memo(two_cars, budget).paragraphs])
        with self.assertRaises(ValueError):
            self.mission([{"staff_id": 1}], vehicle_count=0)

    def test_review_blocks_missing_details_and_stale_budget(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100, "transport_trips": 0}],
                            expected_results="Complete the training")
        budget = calculate_mission(item, self.staff, self.fares)
        directory = [{"staff_id": key, **person, "national_id": "ID-1", "bank_account": "BK-1"}
                     for key, person in self.staff.items()]
        ready = review_mission(item, budget, directory, budget)
        self.assertTrue(ready["ready"])
        directory[0]["bank_account"] = ""
        missing = review_mission(item, budget, directory, budget)
        self.assertFalse(missing["ready"])
        self.assertIn("bank account", " ".join(check["label"] for check in missing["checks"] if not check["ok"]))
        directory[0]["bank_account"] = "BK-1"
        stale = {**budget, "total_rwf": budget["total_rwf"] + 1}
        self.assertFalse(review_mission(item, stale, directory, budget)["ready"])
        self.assertFalse(review_mission(item, budget, directory, budget, team_key="other")["ready"])

    def test_history_summary_excludes_sensitive_identity(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100}])
        budget = calculate_mission(item, self.staff, self.fares)
        summary = mission_summary(item, budget)
        self.assertNotIn("bank", str(summary).lower())
        self.assertNotIn("national", str(summary).lower())
        changed = changed_fields({"Daily rate": 1000}, {"Daily rate": 1200})
        self.assertEqual(changed, [{"field": "Daily rate", "before": 1000, "after": 1200}])

    def test_schedule_conflicts_include_extra_night_and_exclude_same_draft(self):
        item = self.mission([{"staff_id": 1, "extra_night_district": "Gicumbi", "distance_km": 100},
                             {"staff_id": 2, "distance_km": 100}])
        other = item.model_dump(mode="json")
        other["departure_date"] = "2026-09-06"
        other["return_date"] = "2026-09-07"
        other["participants"] = [{"staff_id": 1}, {"staff_id": 3}]
        rows = [{"mission_id": 4, "subject": "Second mission", "payload_json": other},
                {"mission_id": 5, "subject": "Different staff", "payload_json":
                 {**other, "participants": [{"staff_id": 3}]}},
                {"mission_id": 6, "subject": "Old record", "payload_json": "invalid json"}]
        warnings = find_schedule_conflicts(item, rows, {1: "BAGANBIKI Ernest", 2: "BIKORIMANA Christian"})
        self.assertEqual(len(warnings), 1)
        self.assertEqual(warnings[0]["staff_name"], "BAGANBIKI Ernest")
        self.assertEqual(warnings[0]["overlap_start"], "2026-09-06")
        self.assertEqual(warnings[0]["overlap_end"], "2026-09-06")
        self.assertEqual(find_schedule_conflicts(item, rows, exclude_mission_id=4), [])

    def test_outside_catering_added_to_mission_budget_and_memo(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100}], breakfast_people=4,
                            breakfast_days=2, breakfast_rate_rwf=5000,
                            lunch_people=6, lunch_days=3, lunch_rate_rwf=8000)
        budget = calculate_mission(item, self.staff, self.fares)
        self.assertEqual(budget["breakfast_rwf"], 40000)
        self.assertEqual(budget["lunch_rwf"], 144000)
        self.assertEqual(budget["catering_rwf"], 184000)
        self.assertEqual(budget["total_rwf"], budget["lines"][0]["total_rwf"] + budget["car_hire_rwf"] + 184000)
        memo = build_memo(item, budget)
        self.assertIn("Outside catering: breakfast: 40,000 RWF", [p.text for p in memo.paragraphs])
        self.assertIn("Outside catering: lunch: 144,000 RWF", [p.text for p in memo.paragraphs])
        with self.assertRaises(ValueError):
            self.mission([{"staff_id": 1}], breakfast_people=2, breakfast_days=1)

    def test_missing_distance_and_level_do_not_get_silent_allowance(self):
        self.staff[1]["level"] = None
        budget = calculate_mission(self.mission([{"staff_id": 1}]), self.staff, {})
        self.assertFalse(budget["complete"])
        self.assertEqual(budget["lines"][0]["daily_rwf"], 0)
        self.assertGreaterEqual(len(budget["lines"][0]["warnings"]), 2)

    def test_selected_route_uses_shared_fare_over_old_staff_fare(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100, "transport_trips": 2,
                              "transport_route_id": 5}])
        budget = calculate_mission(item, self.staff, {(1, "Ngoma"): 900, ("route", 5): 3070})
        self.assertEqual(budget["lines"][0]["transport_rwf"], 6140)
        self.assertEqual(budget["lines"][0]["transport_route_id"], 5)
        item.participants[0].one_way_rwf = 1
        self.assertEqual(calculate_mission(item, self.staff, {(1, "Ngoma"): 900, ("route", 5): 3070})
                         ["lines"][0]["transport_rwf"], 6140)

    def test_multiple_roads_and_editable_allowance_rates(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100,
                              "transport_legs": [{"route_id": 5, "trips": 2}, {"route_id": 6, "trips": 1}],
                              "transport_trips": 3}])
        rates = {"4-7": (11000, (41000, 39000, 33000))}
        budget = calculate_mission(item, self.staff, {("route", 5): 3070, ("route", 6): 1200}, rates=rates)
        line = budget["lines"][0]
        self.assertEqual(line["transport_rwf"], 7340)
        self.assertEqual(line["daily_rwf"], 77000)
        self.assertEqual(len(line["transport_breakdown"]), 2)
        self.assertEqual(line["transport_trips"], 3)

    def test_tc_lists_hired_car_and_public_transport_when_both_apply(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100, "transport_trips": 2,
                              "transport_route_id": 5}])
        budget = calculate_mission(item, self.staff, {("route", 5): 3070})
        document = build_clearance(item, budget, 1, ClearanceInput())
        self.assertEqual(document.tables[1].cell(7, 2).text, "Hired Minibus and Public transport")

    def test_dinner_covered_uses_85_percent_and_partner_per_diem_zeroes_mission(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100, "dinner_covered": True}])
        budget = calculate_mission(item, self.staff, {})
        self.assertEqual(budget["lines"][0]["night_rwf"], 32000 * 6 * 85 // 100)
        item = self.mission([{"staff_id": 1, "distance_km": 100,
                              "partner_covers_all": True, "partner_pays_per_diem": True}])
        self.assertEqual(calculate_mission(item, self.staff, {})["lines"][0]["total_rwf"], 0)

    def test_export_uses_template_without_sample_identity_or_signature(self):
        item = self.mission([{"staff_id": 1, "distance_km": 100}])
        budget = calculate_mission(item, self.staff, {})
        document = build_clearance(item, budget, 1, ClearanceInput())
        buffer = io.BytesIO()
        document.save(buffer)
        buffer.seek(0)
        rendered = Document(buffer)
        all_text = "\n".join(p.text for p in rendered.paragraphs) + "\n" + "\n".join(
            cell.text for table in rendered.tables for row in table.rows for cell in row.cells)
        self.assertIn("DRAFT FOR APPROVAL", all_text)
        self.assertIn("BAGANBIKI Ernest", all_text)
        self.assertNotIn("BAGWIRE Pauline", all_text)
        self.assertNotIn("GAHIGI Aimable", all_text)
        self.assertIn("____________________________", all_text)
        memo = build_memo(item, budget)
        self.assertIn("Climsoft Web refresher training", "\n".join(p.text for p in memo.paragraphs))

    def test_bulk_tc_zip_contains_individual_documents_and_team_filter(self):
        teams = [
            {"key": "west", "name": "Western team", "destination_name": "Field sites",
             "stops": [{"district": "Rubavu", "nights": 6}]},
            {"key": "east", "name": "Eastern team", "destination_name": "Kazo",
             "stops": [{"district": "Ngoma", "nights": 6}]},
        ]
        people = [{"staff_id": key, "team_key": team, "distance_km": 100}
                  for key, team in [(1, "west"), (2, "west"), (3, "east"), (4, "east")]]
        item = self.mission(people, teams=teams)
        budget = calculate_mission(item, self.staff, {})
        directory = [{"staff_id": key, **person, "national_id": f"ID-{key}", "bank_account": f"BK-{key}"}
                     for key, person in self.staff.items()]
        response = build_clearance_archive(item, budget, directory, 9)
        self.assertIn("TCs_Climsoft_Web_refresher_training_2026-08-30_to_2026-09-05_9.zip",
                      response.headers["content-disposition"])
        with zipfile.ZipFile(io.BytesIO(response.body)) as archive:
            self.assertEqual(len(archive.namelist()), 4)
            self.assertEqual(len(set(archive.namelist())), 4)
            self.assertTrue(all(name.endswith(".docx") for name in archive.namelist()))
            first = Document(io.BytesIO(archive.read(next(name for name in archive.namelist() if "TC_1_" in name))))
            self.assertEqual(first.tables[0].cell(2, 1).text, "ID-1")
        western = build_clearance_archive(item, budget, directory, 9, "west")
        with zipfile.ZipFile(io.BytesIO(western.body)) as archive:
            self.assertEqual(len(archive.namelist()), 2)
            self.assertTrue(all(name.startswith("Western_team/") for name in archive.namelist()))
        with self.assertRaises(HTTPException) as context:
            build_clearance_archive(item, budget, directory, 9, "unknown")
        self.assertEqual(context.exception.status_code, 422)

        combined = build_combined_clearances(item, budget, directory)
        combined_bytes = io.BytesIO()
        combined.save(combined_bytes)
        combined_bytes.seek(0)
        combined = Document(combined_bytes)
        self.assertEqual(len(combined.tables), 12)
        self.assertEqual(len(combined.element.body.xpath('.//w:br[@w:type="page"]')), 3)
        self.assertIn("MET/DG/06", combined.sections[0].header.paragraphs[0].text)
        self.assertEqual(combined.tables[0].cell(0, 0).text, self.staff[1]["name"])
        self.assertEqual(combined.tables[3].cell(0, 0).text, self.staff[2]["name"])
        selected_team = build_combined_clearances(item, budget, directory, "west")
        self.assertEqual(len(selected_team.tables), 6)
        self.assertEqual(len(selected_team.element.body.xpath('.//w:br[@w:type="page"]')), 1)
        with self.assertRaises(HTTPException) as combined_error:
            build_combined_clearances(item, budget, directory, "unknown")
        self.assertEqual(combined_error.exception.status_code, 422)
        package = build_mission_package(item, budget, directory, 9)
        with zipfile.ZipFile(io.BytesIO(package.body)) as archive:
            self.assertEqual(len(archive.namelist()), 3)
            self.assertTrue(any(name.startswith("Memo_") and name.endswith(".docx") for name in archive.namelist()))
            tc_name = next(name for name in archive.namelist() if name.startswith("TCs_"))
            self.assertEqual(len(Document(io.BytesIO(archive.read(tc_name))).tables), 12)
            budget_name = next(name for name in archive.namelist() if name.startswith("Budget_"))
            self.assertIn(b"Grand total", archive.read(budget_name))

    def test_two_teams_with_different_overnight_zones(self):
        teams = [
            {"key": "west", "name": "Western team", "departure_place": "Kigali",
             "destination_name": "Field sites", "stops": [{"district": "Rubavu", "nights": 2},
                                                   {"district": "Huye", "nights": 4}]},
            {"key": "east", "name": "Eastern team", "departure_place": "Kigali",
             "destination_name": "Kazo", "stops": [{"district": "Ngoma", "nights": 6}]},
        ]
        item = self.mission([{"staff_id": 1, "distance_km": 100, "team_key": "west"},
                             {"staff_id": 2, "distance_km": 100, "team_key": "east"}], teams=teams)
        budget = calculate_mission(item, self.staff, {})
        self.assertEqual(budget["lines"][0]["night_rwf"], 40000 * 2 + 38000 * 4)
        self.assertEqual(budget["lines"][1]["night_rwf"], 32000 * 6)
        self.assertEqual([part["district"] for part in budget["lines"][0]["night_breakdown"]], ["Rubavu", "Huye"])
        document = build_clearance(item, budget, 1, ClearanceInput(national_id="12345", bank_account="BK 789"))
        self.assertIn("Rubavu: 2 night(s); Huye: 4 night(s)", document.tables[1].cell(6, 2).text)
        self.assertIn("Rubavu, Huye", document.tables[1].cell(3, 2).text)
        self.assertEqual(document.tables[0].cell(2, 1).text, "12345")
        self.assertEqual(document.tables[0].cell(3, 1).text, "BK 789")

    def test_team_managed_mission_shares_itinerary_and_requires_two_members(self):
        teams = [
            {"key": "west", "name": "Western team", "destination_name": "Field sites",
             "destination_districts": ["Rubavu", "Huye"],
             "stops": [{"district": "Rubavu", "nights": 2}, {"district": "Huye", "nights": 4}]},
            {"key": "east", "name": "Eastern team", "destination_name": "Eastern field office",
             "destination_districts": ["Ngoma"],
             "stops": [{"district": "Ngoma", "nights": 6}]},
        ]
        people = [{"staff_id": key, "team_key": team, "distance_km": 100}
                  for key, team in [(1, "west"), (2, "west"), (3, "east"), (4, "east")]]
        item = self.mission(people, teams=teams, team_mode=True, destination_district="Rubavu",
                            destination_districts=["Rubavu", "Huye", "Ngoma"])
        budget = calculate_mission(item, self.staff, {})
        self.assertEqual(budget["lines"][0]["night_rwf"], budget["lines"][1]["night_rwf"])
        self.assertEqual(budget["lines"][0]["destination_districts"], ["Rubavu", "Huye"])
        self.assertEqual(budget["lines"][2]["destination_districts"], ["Ngoma"])
        eastern_clearance = build_clearance(item, budget, 3, ClearanceInput())
        self.assertIn("Eastern field office, Ngoma", eastern_clearance.tables[1].cell(3, 2).text)
        with self.assertRaisesRegex(ValueError, "at least two staff"):
            self.mission(people[:-1], teams=teams, team_mode=True, destination_district="Rubavu",
                         destination_districts=["Rubavu", "Huye", "Ngoma"])
        people[0]["overnight_stops"] = [{"district": "Ngoma", "nights": 6}]
        with self.assertRaisesRegex(ValueError, "must share"):
            self.mission(people, teams=teams, team_mode=True, destination_district="Rubavu",
                         destination_districts=["Rubavu", "Huye", "Ngoma"])
        with self.assertRaisesRegex(ValueError, "must match the teams"):
            self.mission([{**person, "overnight_stops": []} for person in people], teams=teams, team_mode=True,
                         destination_district="Rubavu", destination_districts=["Rubavu", "Ngoma", "Huye"])

    def test_member_extra_nyarugenge_day_night_keeps_team_itinerary_unchanged(self):
        teams = [{"key": "west", "name": "Western team", "destination_name": "Field sites",
                  "destination_districts": ["Rubavu", "Huye"],
                  "stops": [{"district": "Rubavu", "nights": 2}, {"district": "Huye", "nights": 4}]}]
        people = [{"staff_id": 1, "team_key": "west", "distance_km": 100,
                   "departure_place": "Byimana", "extra_nyarugenge_night": True},
                  {"staff_id": 2, "team_key": "west", "distance_km": 100,
                   "departure_place": "Kigali"}]
        item = self.mission(people, teams=teams, team_mode=True, destination_district="Rubavu",
                            destination_districts=["Rubavu", "Huye"])
        budget = calculate_mission(item, self.staff, {})
        extra, regular = budget["lines"]
        self.assertEqual((extra["days"], extra["nights"], extra["return_date"]), (8, 7, "2026-09-06"))
        self.assertEqual((regular["days"], regular["nights"], regular["return_date"]), (7, 6, "2026-09-05"))
        self.assertEqual(extra["daily_rwf"] - regular["daily_rwf"], extra["daily_rate_rwf"])
        self.assertEqual(extra["night_rwf"] - regular["night_rwf"], extra["night_breakdown"][-1]["rate_rwf"])
        self.assertEqual(extra["night_breakdown"][-1]["district"], "Nyarugenge")
        self.assertEqual(extra["night_breakdown"][-1]["zone"], 1)
        self.assertEqual(extra["destination_districts"], ["Rubavu", "Huye", "Nyarugenge"])
        self.assertEqual(extra["departure_place"], "Byimana")
        self.assertEqual(item.teams[0].stops[0].nights, 2)
        clearance = build_clearance(item, budget, 1, ClearanceInput())
        self.assertEqual(clearance.tables[1].cell(2, 2).text, "Byimana")
        self.assertEqual(clearance.tables[1].cell(5, 2).text, "2026-09-06")
        self.assertIn("8 days / 7 nights", clearance.tables[1].cell(6, 2).text)
        self.assertIn("Nyarugenge: 1 night(s)", clearance.tables[1].cell(6, 2).text)

    def test_extra_nyarugenge_night_combines_with_existing_team_nights(self):
        team = {"key": "capital", "name": "Capital team", "destination_name": "Kigali",
                "destination_districts": ["Nyarugenge"],
                "stops": [{"district": "Nyarugenge", "nights": 6}]}
        item = self.mission([{"staff_id": 1, "team_key": "capital", "distance_km": 100,
                             "extra_nyarugenge_night": True},
                             {"staff_id": 2, "team_key": "capital", "distance_km": 100}],
                            teams=[team], team_mode=True, destination_district="Nyarugenge",
                            destination_districts=["Nyarugenge"])
        budget = calculate_mission(item, self.staff, {})
        self.assertEqual(len(budget["lines"][0]["night_breakdown"]), 1)
        self.assertEqual(budget["lines"][0]["night_breakdown"][0]["nights"], 7)
        self.assertEqual(budget["lines"][1]["night_breakdown"][0]["nights"], 6)
        self.assertEqual(item.teams[0].stops[0].nights, 6)

    def test_member_can_choose_another_extra_final_night_district(self):
        team = {"key": "west", "name": "Western team", "destination_name": "Field sites",
                "destination_districts": ["Rubavu", "Huye"],
                "stops": [{"district": "Rubavu", "nights": 2}, {"district": "Huye", "nights": 4}]}
        item = self.mission([{"staff_id": 1, "team_key": "west", "distance_km": 100,
                              "extra_night_district": "Gicumbi"},
                             {"staff_id": 2, "team_key": "west", "distance_km": 100}],
                            teams=[team], team_mode=True, destination_district="Rubavu",
                            destination_districts=["Rubavu", "Huye"])
        budget = calculate_mission(item, self.staff, {})
        extra, regular = budget["lines"]
        self.assertEqual((extra["days"], extra["nights"], extra["return_date"]), (8, 7, "2026-09-06"))
        self.assertEqual(extra["night_breakdown"][-1]["district"], "Gicumbi")
        self.assertEqual(extra["night_breakdown"][-1]["zone"], 3)
        self.assertEqual(extra["night_rwf"] - regular["night_rwf"], extra["night_breakdown"][-1]["rate_rwf"])
        self.assertEqual(extra["destination_districts"], ["Rubavu", "Huye", "Gicumbi"])
        self.assertEqual(item.teams[0].stops[0].nights, 2)
        self.assertIn("Gicumbi: 1 night(s)", build_clearance(item, budget, 1, ClearanceInput()).tables[1].cell(6, 2).text)

    def test_extra_final_night_rejects_unknown_district(self):
        with self.assertRaisesRegex(ValueError, "extra final night"):
            self.mission([{"staff_id": 1, "extra_night_district": "Unknown"}])

    def test_team_nights_must_match_dates_and_staff_must_have_team(self):
        teams = [{"key": "east", "name": "Eastern team", "destination_name": "Kazo",
                  "stops": [{"district": "Ngoma", "nights": 5}]}]
        with self.assertRaisesRegex(ValueError, "exactly 6 nights"):
            self.mission([{"staff_id": 1, "team_key": "east"}], teams=teams)
        teams[0]["stops"][0]["nights"] = 6
        with self.assertRaisesRegex(ValueError, "Assign every selected staff"):
            self.mission([{"staff_id": 1}], teams=teams)

    def test_staff_identity_is_preserved(self):
        staff = StaffInput(name=" Person  One ", position="  Observer ", national_id="123 456",
                           bank_account="BK 123", level="4-7")
        self.assertEqual(staff.name, "Person One")
        self.assertEqual(staff.national_id, "123 456")

    def test_blank_tc_fields_and_unresolved_rate_keep_route(self):
        self.staff[1]["level"] = None
        item = self.mission([{"staff_id": 1, "distance_km": 100}], purpose="")
        budget = calculate_mission(item, self.staff, {})
        self.assertEqual(budget["lines"][0]["night_rwf"], 0)
        self.assertEqual(budget["lines"][0]["night_breakdown"][0]["nights"], 6)
        document = build_clearance(item, budget, 1, ClearanceInput())
        self.assertIn("_______", document.tables[1].cell(0, 2).text)
        self.assertIn("Ngoma: 6 night(s)", document.tables[1].cell(6, 2).text)

    def test_individual_days_nights_and_saved_transport_fare(self):
        item = self.mission([{"staff_id": 7, "distance_km": 100, "daily_days": 2,
                             "transport_trips": 2, "departure_place": "Nyagatare",
                             "overnight_stops": [{"district": "Rubavu", "nights": 2},
                                                 {"district": "Ngoma", "nights": 4}]}])
        budget = calculate_mission(item, self.staff, self.fares)
        line = budget["lines"][0]
        self.assertEqual(line["days"], 2)
        self.assertEqual(line["nights"], 6)
        self.assertEqual(line["daily_rwf"], 20000)
        self.assertEqual(line["night_rwf"], 40000 * 2 + 32000 * 4)
        self.assertEqual(line["transport_rwf"], 3664 * 2)
        self.assertEqual(line["departure_place"], "Nyagatare")
        clearance = build_clearance(item, budget, 7, ClearanceInput())
        self.assertIn("2 days / 6 nights", clearance.tables[1].cell(6, 2).text)
        self.assertEqual(clearance.tables[1].cell(2, 2).text, "Nyagatare")

    def test_multiple_destinations_use_selected_transport_route_and_night_zones(self):
        person = {"staff_id": 1, "distance_km": 100, "daily_days": 2,
                  "transport_district": "Rubavu", "transport_trips": 2,
                  "overnight_stops": [{"district": "Ngoma", "nights": 0},
                                      {"district": "Rubavu", "nights": 2},
                                      {"district": "Huye", "nights": 4}]}
        item = self.mission([person], destination_districts=["Ngoma", "Rubavu", "Huye"])
        budget = calculate_mission(item, self.staff, {(1, "Rubavu"): 5000})
        line = budget["lines"][0]
        self.assertEqual(line["transport_rwf"], 10000)
        self.assertEqual(line["night_rwf"], 40000 * 2 + 38000 * 4)
        self.assertEqual(line["destination_districts"], ["Ngoma", "Rubavu", "Huye"])
        self.assertEqual(line["transport_district"], "Rubavu")
        clearance = build_clearance(item, budget, 1, ClearanceInput())
        self.assertIn("Rubavu: 2 night(s)", clearance.tables[1].cell(6, 2).text)
        self.assertNotIn("Ngoma: 0 night(s)", clearance.tables[1].cell(6, 2).text)

    def test_multiple_destinations_require_selected_overnight_and_transport_districts(self):
        with self.assertRaisesRegex(ValueError, "Assign overnight districts"):
            self.mission([{"staff_id": 1}], destination_districts=["Ngoma", "Rubavu"])
        with self.assertRaisesRegex(ValueError, "selected destination district for transport"):
            self.mission([{"staff_id": 1, "transport_district": "Huye",
                           "overnight_stops": [{"district": "Ngoma", "nights": 6}]}],
                         destination_districts=["Ngoma", "Rubavu"])
        with self.assertRaisesRegex(ValueError, "Overnight districts must be selected"):
            self.mission([{"staff_id": 1, "overnight_stops": [{"district": "Huye", "nights": 6}]}],
                         destination_districts=["Ngoma", "Rubavu"])

    def test_staff_allowance_counts_cannot_exceed_mission_dates(self):
        with self.assertRaisesRegex(ValueError, "daily days"):
            self.mission([{"staff_id": 1, "daily_days": 8}])
        with self.assertRaisesRegex(ValueError, "overnight stays"):
            self.mission([{"staff_id": 1, "overnight_stops": [{"district": "Ngoma", "nights": 7}]}])


if __name__ == "__main__":
    unittest.main()
