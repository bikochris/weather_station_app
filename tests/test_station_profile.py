import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from backend import main
from backend.deleted_items import archive_deleted_item


class StationProfileTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.connection = MagicMock()
        self.cursor = self.connection.cursor.return_value
        self.station = dict(station_id=7, station_code="S7", station_name="Station 7",
                            latitude=-1.9, longitude=30.1, altitude=1500,
                            station_category="Principal Station")
        self.connection_patch = patch.object(main, "get_connection", return_value=self.connection)
        self.tables_patch = patch.object(main, "ensure_application_tables")
        self.access_patch = patch.object(main, "ensure_user_can_access_station")
        self.connection_patch.start()
        self.tables_patch.start()
        self.access = self.access_patch.start()
        self.addCleanup(self.connection_patch.stop)
        self.addCleanup(self.tables_patch.stop)
        self.addCleanup(self.access_patch.stop)

    def test_profile_includes_registry_and_only_assigned_colocated_stations(self):
        self.cursor.fetchone.return_value = self.station
        self.cursor.fetchall.side_effect = [
            [dict(station_id=8, station_name="Visible"), dict(station_id=9, station_name="Private")],
            [dict(station_id=8)],
        ]
        result = main.get_station_profile(7, user=dict(user_id=11, department="Observation Officer"))
        self.assertEqual(result["station"]["station_code"], "S7")
        self.assertEqual([row["station_id"] for row in result["colocated"]], [8])
        self.access.assert_called_once_with(self.cursor, dict(user_id=11, department="Observation Officer"), 7)
        self.connection.close.assert_called_once()

    def test_unknown_station_returns_404(self):
        self.cursor.fetchone.return_value = None
        with self.assertRaises(HTTPException) as raised:
            main.get_station_profile(99, user=dict(user_id=11, department="Admin"))
        self.assertEqual(raised.exception.status_code, 404)
        self.access.assert_not_called()
        self.connection.close.assert_called_once()

    def test_photo_metadata_and_image_are_scoped_to_station(self):
        self.cursor.fetchone.side_effect = [self.station, dict(file_data=b"image", content_type="image/png")]
        response = main.get_station_profile_photo(7, "front", user=dict(user_id=11, department="Observation Officer"))
        self.assertEqual(response.body, b"image")
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.access.assert_called_once()
        self.cursor.execute.assert_any_call(
            """SELECT file_data, content_type FROM station_profile_photos
            WHERE station_id = %s AND photo_view = %s""", (7, "front"))

    def test_photo_list_excludes_binary_data(self):
        self.cursor.fetchone.return_value = self.station
        self.cursor.fetchall.return_value = [dict(photo_view="left", original_filename="left.png")]
        result = main.get_station_profile_photos(7, user=dict(user_id=11, department="Admin"))
        self.assertEqual(result["items"], [dict(photo_view="left", original_filename="left.png")])

    def test_inside_box_photo_is_only_available_for_automatic_stations(self):
        self.cursor.fetchone.return_value = self.station
        with self.assertRaises(HTTPException) as forbidden:
            main.get_station_profile_photo(7, "inside_box", user=dict(user_id=11, department="Admin"))
        self.assertEqual(forbidden.exception.status_code, 422)
        self.cursor.fetchone.side_effect = [dict(self.station, station_category="Automatic Rain Gauge"),
                                            dict(file_data=b"image", content_type="image/png")]
        response = main.get_station_profile_photo(7, "inside_box", user=dict(user_id=11, department="Admin"))
        self.assertEqual(response.body, b"image")

    async def test_upload_replaces_only_selected_view(self):
        class Request:
            headers = {"content-type": "image/png"}

            async def body(self):
                return b"\x89PNG\r\n\x1a\nimage"

        metadata = dict(photo_view="right", original_filename="right.png")
        self.cursor.fetchone.side_effect = [self.station, metadata]
        user = dict(user_id=11, username="tester", department="Observation Officer")
        result = await main.upload_station_profile_photo(7, "right", Request(), filename="right.png", user=user)
        self.assertEqual(result, metadata)
        insert = next(call for call in self.cursor.execute.call_args_list if "INSERT INTO station_profile_photos" in call.args[0])
        self.assertEqual(insert.args[1][:2], (7, "right"))
        self.connection.commit.assert_called_once()

    async def test_upload_rejects_bad_content_and_read_only_roles(self):
        class Request:
            headers = {"content-type": "image/png"}

            async def body(self):
                return b"not an image"

        with self.assertRaises(HTTPException) as invalid:
            await main.upload_station_profile_photo(7, "front", Request(), filename="front.png",
                                                    user=dict(user_id=11, department="Admin"))
        self.assertEqual(invalid.exception.status_code, 415)
        with self.assertRaises(HTTPException) as forbidden:
            await main.upload_station_profile_photo(7, "front", Request(), filename="front.png",
                                                    user=dict(user_id=11, department="Division Manager"))
        self.assertEqual(forbidden.exception.status_code, 403)
        self.connection.cursor.assert_not_called()

    def test_delete_requires_station_access(self):
        self.cursor.fetchone.return_value = self.station
        self.cursor.rowcount = 1
        user = dict(user_id=11, username="tester", department="Observation Officer")
        with patch.object(main, "archive_deleted_item") as archive:
            main.delete_station_profile_photo(7, "back", user=user)
        archive.assert_called_once_with(self.connection, "station_profile_photos", "7|back", user)
        self.access.assert_called_once_with(self.cursor, user, 7)
        self.connection.commit.assert_called_once()

    def test_photo_archive_keeps_image_bytes(self):
        self.cursor.fetchall.return_value = [dict(station_id=7, photo_view="front",
                                                  original_filename="front.png", file_data=b"image",
                                                  uploaded_by_username="tester")]
        self.cursor.fetchone.side_effect = [None, dict(district="Kigali")]
        archive_deleted_item(self.connection, "station_profile_photos", "7|front",
                             dict(username="tester"))
        insert = next(call for call in self.cursor.execute.call_args_list
                      if "INSERT INTO deleted_items" in call.args[0])
        import json
        import zlib
        blocks = json.loads(zlib.decompress(insert.args[1][-1]))
        self.assertEqual(blocks[0]["rows"][0]["file_data"], {"__binary__": "aW1hZ2U="})

    def test_site_contact_uses_shared_site_coordinates(self):
        coordinates = dict(latitude=-1.58, longitude=30.06, altitude=2200)
        contacts = [dict(contact_id=1, function="Site observer", name="Alice", contact_number="+250 700 000 000"),
                    dict(contact_id=2, function="Technician", name="Bob", contact_number="788498013")]
        self.cursor.fetchone.return_value = coordinates
        self.cursor.fetchall.return_value = contacts
        user = dict(user_id=11, department="Observation Officer")
        result = main.get_station_site_contact(7, user=user)
        self.assertEqual(result["contacts"], contacts)
        self.assertEqual(result["contact"], contacts[0])
        query = next(call for call in self.cursor.execute.call_args_list
                     if "ORDER BY contact_name, contact_id" in call.args[0])
        self.assertEqual(query.args[1], (-1.58, 30.06, 2200))
        self.access.assert_called_once_with(self.cursor, user, 7)

    def test_site_contact_add_edit_and_permissions(self):
        coordinates = dict(latitude=-1.58, longitude=30.06, altitude=2200)
        contact = dict(contact_id=42, function="Site observer", name="Alice", contact_number="+250 700 000 000")
        self.cursor.fetchone.side_effect = [coordinates, contact]
        self.cursor.lastrowid = 42
        user = dict(user_id=11, username="tester", department="Observation Officer")
        item = main.SiteContactInput(function=" Site observer ", name=" Alice ",
                                     contact_number=" +250 700 000 000 ")
        result = main.add_station_site_contact(7, item, user=user)
        self.assertEqual(result["contact"], contact)
        insert = next(call for call in self.cursor.execute.call_args_list
                      if "INSERT INTO station_site_contacts" in call.args[0])
        self.assertEqual(insert.args[1], (-1.58, 30.06, 2200, "Site observer", "Alice",
                                          "+250 700 000 000", "tester", "tester"))
        self.connection.commit.assert_called_once()

        self.cursor.fetchone.side_effect = [coordinates]
        with self.assertRaises(HTTPException) as forbidden:
            main.add_station_site_contact(7, item, user=dict(user_id=12, department="Division Manager"))
        self.assertEqual(forbidden.exception.status_code, 403)

        self.cursor.fetchone.side_effect = [coordinates, {"contact_id": 42},
                                            {**contact, "created_by_username": "tester"}, contact, contact]
        updated = main.update_station_site_contact(7, 42, item,
                                                   user={**user, "edit_reason": "Corrected phone"})
        self.assertEqual(updated["contact"]["contact_id"], 42)
        update = next(call for call in self.cursor.execute.call_args_list
                      if "UPDATE station_site_contacts SET" in call.args[0])
        self.assertEqual(update.args[1][-1], 42)

    def test_site_contact_delete_archives_only_contact_at_this_site(self):
        coordinates = dict(latitude=-1.58, longitude=30.06, altitude=2200)
        user = dict(user_id=11, username="tester", department="Observation Officer")
        self.cursor.fetchone.side_effect = [coordinates, {"contact_id": 42}]
        self.cursor.rowcount = 1
        with patch.object(main, "archive_deleted_item") as archive:
            main.delete_station_site_contact(7, 42, user=user)
        archive.assert_called_once_with(self.connection, "site_contacts", 42, user)
        deletion = next(call for call in self.cursor.execute.call_args_list
                        if "DELETE FROM station_site_contacts" in call.args[0])
        self.assertEqual(deletion.args[1], (42, -1.58, 30.06, 2200))
        self.connection.commit.assert_called_once()

    def test_contact_upload_allows_multiple_people_and_collapses_exact_duplicates(self):
        source = ("Station Name\tFunction\tVolunteer Name\tVolunteer Phone\n"
                  "Nyakabuye\tVolunteer\t Alice \t788498013\n"
                  "Nyakabuye\tVolunteer\tAlice\t788498013\n"
                  "Nyakabuye\tTechnician\tBob\t788498014\n")
        contacts, duplicates = main.parse_site_contact_upload(source.encode())
        self.assertEqual(contacts, [("Nyakabuye", ("Volunteer", "Alice", "788498013")),
                                    ("Nyakabuye", ("Technician", "Bob", "788498014"))])
        self.assertEqual(duplicates, 1)

    async def test_contact_upload_preview_then_upsert(self):
        class Request:
            async def body(self):
                return b"station_name,contact_function,contact_name,contact_number\nStation 7,Observer,Alice,788498013\nStation 7,Technician,Bob,788498014\n"

        registry = [dict(station_name="Station 7", latitude=-1.58, longitude=30.06, altitude=2200)]
        self.cursor.fetchall.side_effect = [registry, [], registry, []]
        user = dict(username="tester", department="Admin")
        preview = await main.import_site_contacts(Request(), mode="preview", user=user)
        self.assertEqual(preview["stations"], 1)
        self.assertEqual(preview["sites"], 1)
        self.assertEqual(preview["contacts"], 2)
        self.assertEqual(preview["new_contacts"], 2)
        self.connection.commit.assert_not_called()
        result = await main.import_site_contacts(Request(), mode="upsert", user=user)
        self.assertEqual(result["unknown_stations"], [])
        self.cursor.executemany.assert_called_once()
        self.assertEqual(set(self.cursor.executemany.call_args.args[1]), {
            (-1.58, 30.06, 2200, "Observer", "Alice", "788498013", "tester", "tester"),
            (-1.58, 30.06, 2200, "Technician", "Bob", "788498014", "tester", "tester")})
        self.connection.commit.assert_called_once()

    async def test_contact_upload_does_not_partially_import_unknown_stations(self):
        class Request:
            async def body(self):
                return b"station_name,function,name,phone\nUNKNOWN,Observer,Alice,788498013\n"

        self.cursor.fetchall.return_value = []
        with self.assertRaises(HTTPException) as unknown:
            await main.import_site_contacts(Request(), mode="upsert",
                                            user=dict(username="tester", department="Admin"))
        self.assertEqual(unknown.exception.status_code, 400)
        self.cursor.executemany.assert_not_called()
        self.connection.commit.assert_not_called()

    async def test_contact_upload_rejects_ambiguous_station_names(self):
        class Request:
            async def body(self):
                return b"station_name,function,name,phone\nShared,Observer,Alice,788498013\n"

        self.cursor.fetchall.side_effect = [[
            dict(station_name="Shared", latitude=-1.58, longitude=30.06, altitude=2200),
            dict(station_name="Shared", latitude=-1.59, longitude=30.07, altitude=2300)], []]
        preview = await main.import_site_contacts(Request(), mode="preview",
                                                  user=dict(username="tester", department="Admin"))
        self.assertEqual(preview["ambiguous_stations"], ["Shared"])

    async def test_contact_upload_skips_people_already_present(self):
        class Request:
            async def body(self):
                return b"station_name,function,name,phone\nStation 7,Observer,Alice,788498013\n"

        self.cursor.fetchall.side_effect = [[
            dict(station_name="Station 7", latitude=-1.58, longitude=30.06, altitude=2200)], [
            dict(latitude=-1.58, longitude=30.06, altitude=2200, contact_function="Observer",
                 contact_name="Alice", contact_number="788498013")]]
        result = await main.import_site_contacts(Request(), mode="upsert",
                                                 user=dict(username="tester", department="Admin"))
        self.assertEqual(result["new_contacts"], 0)
        self.assertEqual(result["already_present"], 1)
        self.cursor.executemany.assert_not_called()


if __name__ == "__main__":
    unittest.main()
