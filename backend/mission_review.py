"""Pre-download checks and safe summaries for mission change history."""


def mission_summary(mission, budget):
    """Keep financial and planning changes visible without copying identity or bank details."""
    summary = {
        "Mission title": mission.subject,
        "Purpose": mission.purpose,
        "Expected results": mission.expected_results,
        "Departure date": str(mission.departure_date),
        "Return date": str(mission.return_date),
        "Departure place": mission.departure_place,
        "Destination": mission.destination_name,
        "Districts": ", ".join(mission.destination_districts or [mission.destination_district]),
        "Teams": ", ".join(f"{team.name}: {', '.join(f'{stop.district} ({stop.nights} nights)' for stop in team.stops)}"
                             for team in mission.teams),
        "Staff IDs": ", ".join(str(person.staff_id) for person in mission.participants),
        "Cars": f"{mission.vehicle_count} {mission.vehicle_type} × {mission.vehicle_days} days × {mission.vehicle_rate_rwf} RWF",
        "Breakfast": f"{mission.breakfast_people} people × {mission.breakfast_days} days × {mission.breakfast_rate_rwf} RWF",
        "Lunch": f"{mission.lunch_people} people × {mission.lunch_days} days × {mission.lunch_rate_rwf} RWF",
        "Total budget (RWF)": budget["total_rwf"],
    }
    for person in mission.participants:
        summary[f"Staff {person.staff_id} assignment"] = person.model_dump(mode="json")
    return summary


def changed_fields(before, after):
    return [{"field": key, "before": before.get(key), "after": after.get(key)}
            for key in sorted(set(before) | set(after)) if before.get(key) != after.get(key)]


def review_mission(mission, saved_budget, staff, current_budget=None, team_key="", staff_id=None):
    """Return actionable checks for exactly the people being downloaded."""
    checks = []

    def add(label, ok, detail="", staff_member=None):
        checks.append({"label": label, "ok": bool(ok), "detail": detail,
                       "staff_id": staff_member})

    add("Purpose of mission", bool(mission.purpose.strip()), "Enter the mission purpose.")
    add("Expected results", bool(mission.expected_results.strip()), "Enter the expected results.")
    selected = [line for line in saved_budget["lines"]
                if (not team_key or line.get("team_key") == team_key) and
                (staff_id is None or line["staff_id"] == staff_id)]
    if not selected:
        add("Selected staff", False, "Choose a team or person included in this mission.")
    staff_by_id = {person["staff_id"]: person for person in staff}
    for line in selected:
        person = staff_by_id.get(line["staff_id"])
        name = line["name"]
        key = line["staff_id"]
        add(f"{name}: staff record", person is not None, "Restore this staff record.", key)
        if person is None:
            continue
        add(f"{name}: national ID", bool(str(person.get("national_id") or "").strip()),
            "Add the national ID in the Staff tab.", key)
        add(f"{name}: bank account", bool(str(person.get("bank_account") or "").strip()),
            "Add the bank account in the Staff tab.", key)
        add(f"{name}: job level", bool(person.get("level")), "Set the job level in the Staff tab.", key)
        add(f"{name}: departure place", bool(str(line.get("departure_place") or "").strip()),
            "Enter this person's departure place.", key)
        add(f"{name}: distance", line.get("distance_km") is not None,
            "Enter the distance from the workplace to the mission destination.", key)
        unresolved_fare = any("fare" in warning.lower() for warning in line.get("warnings", []))
        add(f"{name}: transport fare", not unresolved_fare,
            "Set a fare for each selected public transport road.", key)
        add(f"{name}: allowance arithmetic",
            line["total_rwf"] == line["daily_rwf"] + line["night_rwf"] +
            line["senior_invoice_estimate_rwf"] + line["transport_rwf"],
            "Recalculate this mission.", key)
    expected_total = (sum(line["total_rwf"] for line in saved_budget["lines"]) +
                      saved_budget.get("car_hire_rwf", 0) + saved_budget.get("catering_rwf", 0))
    add("Mission budget total", expected_total == saved_budget["total_rwf"],
        "Recalculate and save the mission budget.")
    if current_budget is not None:
        saved_lines = {line["staff_id"]: line["total_rwf"] for line in saved_budget["lines"]}
        current_lines = {line["staff_id"]: line["total_rwf"] for line in current_budget["lines"]}
        add("Current rates and fares", saved_budget["total_rwf"] == current_budget["total_rwf"] and
            saved_lines == current_lines,
            "Rates or fares changed after this draft was saved. Open and save the mission again.")
    return {"ready": all(check["ok"] for check in checks), "checks": checks,
            "checked_staff": len(selected), "total_rwf": saved_budget["total_rwf"]}
