import unittest

from fastapi import HTTPException

from backend.main import Station, station_modem_sim


class StationModemSimTests(unittest.TestCase):
    def station(self, category, sim):
        return Station(station_code="001", station_name="Test", latitude=-1.9, longitude=30.1,
                       altitude=1400, province="Kigali", district="Gasabo", sector="Test",
                       station_category=category, modem_sim_number=sim, status="Operational")

    def test_automatic_station_preserves_leading_zeroes(self):
        self.assertEqual(station_modem_sim(self.station("Automatic Weather station", "0781234567")),
                         "0781234567")
        self.assertEqual(station_modem_sim(self.station("Automatic Rain Gauge", " 0781234567 ")),
                         "0781234567")

    def test_manual_station_rejects_modem_sim(self):
        with self.assertRaises(HTTPException) as error:
            station_modem_sim(self.station("Rainfall Station", "0781234567"))
        self.assertEqual(error.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
