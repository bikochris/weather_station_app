from fastapi import HTTPException

from backend.main import validate_report_site_stations


STATIONS = [
    (1, "Automatic Weather station", -1.0, 30.0, 1600),
    (2, "Rainfall Station", -1.0, 30.0, 1600),
    (3, "Climatic Station", -1.0, 30.0, 1600),
    (4, "Principal Station", -1.0, 30.0, 1600),
    (5, "Automatic Rain Gauge", -1.0, 30.0, 1600),
    (6, "Rainfall Station", -1.1, 30.1, 1700),
    (7, "Automatic Weather station", -1.2, 30.2, 1800),
]


def test_automatic_station_and_same_site_manual_are_independent_choices():
    validate_report_site_stations(STATIONS, [1], "aws_site")
    validate_report_site_stations(STATIONS, [2], "aws_site")
    validate_report_site_stations(STATIONS, [1, 2, 3, 4], "aws_site")
    validate_report_site_stations(STATIONS, [1, 7], "aws_site")


def test_aws_site_scope_rejects_other_sites_and_categories():
    for ids in ([1, 6], [1, 5], [99]):
        try:
            validate_report_site_stations(STATIONS, ids, "aws_site")
        except HTTPException as exc:
            assert exc.status_code == 400
        else:
            raise AssertionError(f"Selection should be rejected: {ids}")


def test_all_stations_scope_preserves_original_selection():
    validate_report_site_stations(STATIONS, [5, 6], "all")
    validate_report_site_stations(STATIONS, [5, 6])
