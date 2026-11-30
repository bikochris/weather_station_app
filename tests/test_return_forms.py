from datetime import date

import pytest
from pydantic import ValidationError

from backend.return_forms import (
    ReturnFormCreate,
    RETURN_FORM_STAGES,
    can_advance_stage,
    next_stage,
)


def test_return_form_moves_only_through_the_defined_channel():
    assert RETURN_FORM_STAGES == (
        "Station", "Observation Supervisor at HQ", "Data Processing", "Archive",
    )
    assert next_stage("Station") == "Observation Supervisor at HQ"
    assert next_stage("Observation Supervisor at HQ") == "Data Processing"
    assert next_stage("Data Processing") == "Archive"
    assert next_stage("Archive") is None


def test_only_the_responsible_office_can_advance_each_stage():
    assert can_advance_stage({"department": "Observation Officer"}, "Station")
    assert can_advance_stage({"department": "Observation Supervisor at HQ"}, "Station")
    assert can_advance_stage({"department": "Observation Supervisor at HQ"}, "Observation Supervisor at HQ")
    assert can_advance_stage({"department": "Observation Processing Officer"}, "Data Processing")
    assert not can_advance_stage({"department": "Observation Officer"}, "Data Processing")
    assert not can_advance_stage({"department": "Observation Processing Officer"}, "Archive")


def test_return_form_period_is_ordered_and_text_is_normalized():
    record = ReturnFormCreate(
        station_id=1,
        form_type="  Daily observation form  ",
        form_reference="  R-001  ",
        period_start=date(2026, 11, 1),
        period_end=date(2026, 11, 30),
        station_dispatch_date=date(2026, 12, 1),
        notes="  Sent with monthly courier  ",
    )
    assert record.form_type == "Daily observation form"
    assert record.form_reference == "R-001"
    assert record.notes == "Sent with monthly courier"
    with pytest.raises(ValidationError):
        ReturnFormCreate(
            station_id=1,
            form_type="Monthly return",
            period_start=date(2026, 12, 1),
            period_end=date(2026, 11, 30),
            station_dispatch_date=date(2026, 12, 1),
        )
