"""Find staff assigned to overlapping saved missions."""

import json
from datetime import date, timedelta


def find_schedule_conflicts(mission, saved_rows, staff_names=None, exclude_mission_id=None):
    staff_names = staff_names or {}
    requested = {person.staff_id: (mission.departure_date,
                                   mission.return_date + timedelta(days=int(bool(person.final_night_district))))
                 for person in mission.participants}
    conflicts = []
    for row in saved_rows:
        if row["mission_id"] == exclude_mission_id:
            continue
        try:
            payload = row["payload_json"]
            if isinstance(payload, str):
                payload = json.loads(payload)
            other_start = date.fromisoformat(payload["departure_date"])
            other_end = date.fromisoformat(payload["return_date"])
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            continue
        for person in payload.get("participants", []):
            try:
                staff_id = int(person["staff_id"])
            except (KeyError, TypeError, ValueError):
                continue
            if staff_id not in requested:
                continue
            start, end = requested[staff_id]
            person_end = other_end + timedelta(days=int(bool(person.get("extra_night_district") or
                                                             person.get("extra_nyarugenge_night"))))
            overlap_start = max(start, other_start)
            overlap_end = min(end, person_end)
            if overlap_start <= overlap_end:
                conflicts.append({
                    "staff_id": staff_id,
                    "staff_name": staff_names.get(staff_id) or f"Staff #{staff_id}",
                    "mission_id": row["mission_id"],
                    "mission_title": row.get("subject") or payload.get("subject") or "Saved mission",
                    "mission_start": str(other_start),
                    "mission_end": str(person_end),
                    "overlap_start": str(overlap_start),
                    "overlap_end": str(overlap_end),
                })
    return sorted(conflicts, key=lambda item: (item["overlap_start"], item["staff_name"], item["mission_id"]))
