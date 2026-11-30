import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from reportlab.graphics import renderSVG

from backend import main
from backend.public_stations import StationIdInput, qr_drawing, station_qr_url


def endpoint(path):
    return next(route.endpoint for route in main.app.routes if getattr(route, "path", None) == path)


class PublicStationsTests(unittest.TestCase):
    def test_station_qr_uses_server_address_and_scannable_vector(self):
        url = station_qr_url("https://weather.example.org/", 42)
        self.assertEqual(url, "https://weather.example.org/app/public-station.html?station=42")
        self.assertIn("<svg", renderSVG.drawToString(qr_drawing(url, 240)))
        for invalid in ("", "file:///tmp", "https://weather.example.org/other",
                        "https://user:pass@weather.example.org", "https://weather.example.org/?x=1"):
            with self.assertRaises(HTTPException):
                station_qr_url(invalid, 42)

    def test_public_profile_requires_matching_station_code(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value
        cursor.fetchone.return_value = None
        with patch.object(main, "get_connection", return_value=connection), \
             patch.object(main, "ensure_application_tables"):
            with self.assertRaises(HTTPException) as error:
                endpoint("/public/stations/{station_id}/profile")(
                    7, StationIdInput(station_code="WRONG"))
        self.assertEqual(error.exception.status_code, 404)
        connection.close.assert_called_once()

    def test_public_profile_omits_personal_contact_details(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value
        cursor.fetchone.return_value = dict(station_id=7, station_code="S7", station_name="Station 7",
            latitude=-1.9, longitude=30.1, altitude=1500, district="Kigali")
        cursor.fetchall.side_effect = [[], [], [], [], [], [], [], [],
            [dict(visits=2, visitors=5)], [dict(total=3)], [dict(total=2)]]
        with patch.object(main, "get_connection", return_value=connection), \
             patch.object(main, "ensure_application_tables"), \
             patch("backend.public_stations.observation_elements", return_value=[]):
            result = endpoint("/public/stations/{station_id}/profile")(
                7, StationIdInput(station_code="S7"))
        self.assertEqual(result["people"], dict(visits=2, visitors=5, volunteers=3, site_contacts=2))
        self.assertNotIn("contact_number", str(result))
        self.assertNotIn("volunteer_name", str(result))

    def test_all_station_labels_are_pdf(self):
        connection = MagicMock()
        connection.cursor.return_value.fetchall.return_value = [
            dict(station_id=7, station_code="S7", station_name="Station 7")]
        with patch.object(main, "get_connection", return_value=connection):
            response = endpoint("/stations/qr-codes.pdf")(
                base_url="https://weather.example.org", _user={"username": "tester"})
        self.assertEqual(response.media_type, "application/pdf")
        self.assertTrue(response.body.startswith(b"%PDF"))


if __name__ == "__main__":
    unittest.main()
