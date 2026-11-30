"""Domestic mission estimates based on the supplied 02/12/2025 instructions."""

from datetime import date, timedelta
from pydantic import BaseModel, Field, model_validator

SOURCE = "Ministerial Instructions No. 02 of 02/12/2025, Article 3 and Annex I"
ZONES = {
    "Gasabo": 1, "Kicukiro": 1, "Nyarugenge": 1, "Rubavu": 1,
    "Karongi": 1, "Nyabihu": 1, "Musanze": 1, "Gakenke": 1, "Rulindo": 1,
    "Huye": 2, "Rusizi": 2, "Nyamasheke": 2, "Muhanga": 2,
    "Bugesera": 2, "Nyagatare": 2, "Rwamagana": 2, "Gisagara": 2,
    "Kayonza": 3, "Gicumbi": 3, "Nyanza": 3, "Nyamagabe": 3,
    "Kirehe": 3, "Burera": 3, "Rutsiro": 3, "Ngororero": 3,
    "Gatsibo": 3, "Kamonyi": 3, "Ngoma": 3, "Nyaruguru": 3,
    "Ruhango": 3,
}
RATES = {
    "D/E": (18000, None), "F/G/1.IV": (15000, None),
    "H/2": (12000, (52000, 46000, 41000)),
    "3": (12000, (50000, 44000, 39000)),
    "4-7": (10000, (40000, 38000, 32000)),
    "8-14": (10000, (25000, 24000, 24000)),
}


class StaffInput(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    position: str = Field(min_length=2, max_length=120)
    national_id: str = Field(default="", max_length=60)
    bank_account: str = Field(default="", max_length=120)
    level: str | None = None
    workplace: str = Field(default="", max_length=120)

    @model_validator(mode="after")
    def valid_level(self):
        if self.level not in (None, "", *RATES):
            raise ValueError("Choose a listed job level")
        self.name = " ".join(self.name.split())
        self.position = " ".join(self.position.split())
        self.workplace = " ".join(self.workplace.split())
        self.national_id = " ".join(self.national_id.split())
        self.bank_account = " ".join(self.bank_account.split())
        if len(self.name) < 2 or len(self.position) < 2:
            raise ValueError("Enter a name and position")
        self.level = self.level or None
        return self


class RouteInput(BaseModel):
    origin: str = Field(min_length=2, max_length=120)
    destination: str = Field(min_length=2, max_length=120)
    one_way_rwf: int = Field(ge=0, le=1000000)

    @model_validator(mode="after")
    def tidy_route(self):
        self.origin = " ".join(self.origin.split())
        self.destination = " ".join(self.destination.split())
        if len(self.origin) < 2 or len(self.destination) < 2:
            raise ValueError("Enter both route endpoints")
        if self.origin.casefold() == self.destination.casefold():
            raise ValueError("Route endpoints must differ")
        return self


class AllowanceInput(BaseModel):
    level: str
    daily_rwf: int = Field(ge=0, le=1000000)
    zone1_rwf: int | None = Field(default=None, ge=0, le=1000000)
    zone2_rwf: int | None = Field(default=None, ge=0, le=1000000)
    zone3_rwf: int | None = Field(default=None, ge=0, le=1000000)

    @model_validator(mode="after")
    def valid_band(self):
        if self.level not in RATES:
            raise ValueError("Choose a listed job level from Annex I")
        zones = (self.zone1_rwf, self.zone2_rwf, self.zone3_rwf)
        if (self.level in ("D/E", "F/G/1.IV") and any(value is not None for value in zones)) or (
                self.level not in ("D/E", "F/G/1.IV") and any(value is None for value in zones)):
            raise ValueError("Enter three overnight rates for levels H/2 through 14; senior levels use invoices")
        return self


class FareInput(BaseModel):
    destination_district: str
    one_way_rwf: int = Field(ge=0, le=1000000)

    @model_validator(mode="after")
    def valid_district(self):
        if self.destination_district not in ZONES:
            raise ValueError("Choose a destination district")
        return self


class TransportLeg(BaseModel):
    route_id: int = Field(gt=0)
    trips: int = Field(ge=1, le=2)


class ParticipantInput(BaseModel):
    staff_id: int = Field(gt=0)
    transport_route_id: int | None = Field(default=None, gt=0)
    transport_legs: list[TransportLeg] = Field(default_factory=list, max_length=12)
    team_key: str = Field(default="", max_length=40)
    transport_district: str = Field(default="", max_length=60)
    departure_place: str = Field(default="", max_length=150)
    extra_nyarugenge_night: bool = False
    extra_night_district: str = Field(default="", max_length=60)
    daily_days: int | None = Field(default=None, ge=0, le=90)
    overnight_stops: list["OvernightStop"] = Field(default_factory=list, max_length=30)
    distance_km: float | None = Field(default=None, ge=0, le=1000)
    transport_trips: int = Field(default=0, ge=0, le=24)
    one_way_rwf: int | None = Field(default=None, ge=0, le=1000000)
    dinner_covered: bool = False
    partner_covers_all: bool = False
    partner_pays_per_diem: bool = False
    senior_invoice_estimate_rwf: int = Field(default=0, ge=0, le=10000000)

    @model_validator(mode="after")
    def valid_transport(self):
        if self.extra_night_district and self.extra_night_district not in ZONES:
            raise ValueError("Choose a district for the extra final night")
        if self.extra_nyarugenge_night and self.extra_night_district not in ("", "Nyarugenge"):
            raise ValueError("The extra final night district conflicts with Nyarugenge")
        if not self.transport_legs and self.transport_trips > 2:
            raise ValueError("A single road can have at most two trips")
        if self.transport_legs and len({leg.route_id for leg in self.transport_legs}) != len(self.transport_legs):
            raise ValueError("List each road only once per staff member")
        return self

    @property
    def final_night_district(self):
        return self.extra_night_district or ("Nyarugenge" if self.extra_nyarugenge_night else "")


class OvernightStop(BaseModel):
    district: str
    nights: int = Field(ge=0, le=89)

    @model_validator(mode="after")
    def valid_district(self):
        if self.district not in ZONES:
            raise ValueError("Choose a district for every overnight stop")
        return self


class MissionTeam(BaseModel):
    key: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=2, max_length=100)
    departure_place: str = Field(default="", max_length=150)
    destination_name: str = Field(min_length=2, max_length=150)
    destination_districts: list[str] = Field(default_factory=list, max_length=30)
    stops: list[OvernightStop] = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def unique_districts(self):
        districts = [stop.district for stop in self.stops]
        if len(districts) != len(set(districts)):
            raise ValueError("List each district only once per team")
        if self.destination_districts and (len(self.destination_districts) != len(set(self.destination_districts)) or
                                           set(self.destination_districts) != set(districts)):
            raise ValueError("Team destinations must match its overnight districts")
        return self


class MissionInput(BaseModel):
    subject: str = Field(min_length=3, max_length=250)
    purpose: str = Field(default="", max_length=2000)
    expected_results: str = Field(default="", max_length=2000)
    departure_place: str = Field(default="", max_length=150)
    destination_name: str = Field(min_length=2, max_length=150)
    destination_district: str
    destination_districts: list[str] = Field(default_factory=list, max_length=30)
    departure_date: date
    return_date: date
    budget_line: str = Field(default="", max_length=120)
    memo_to: str = Field(default="Director General", max_length=120)
    memo_through: str = Field(default="", max_length=200)
    memo_from: str = Field(default="", max_length=120)
    authority: str = Field(default="Director General / METEO RWANDA", max_length=120)
    vehicle_type: str = Field(default="", max_length=80)
    vehicle_days: int = Field(default=0, ge=0, le=90)
    vehicle_count: int = Field(default=1, ge=0, le=100)
    vehicle_rate_rwf: int = Field(default=0, ge=0, le=10000000)
    breakfast_people: int = Field(default=0, ge=0, le=10000)
    breakfast_days: int = Field(default=0, ge=0, le=90)
    breakfast_rate_rwf: int = Field(default=0, ge=0, le=1000000)
    lunch_people: int = Field(default=0, ge=0, le=10000)
    lunch_days: int = Field(default=0, ge=0, le=90)
    lunch_rate_rwf: int = Field(default=0, ge=0, le=1000000)
    teams: list[MissionTeam] = Field(default_factory=list, max_length=30)
    team_mode: bool = False
    participants: list[ParticipantInput] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def valid_mission(self):
        if self.destination_district not in ZONES:
            raise ValueError("Choose a destination district")
        if self.destination_districts:
            if len(self.destination_districts) != len(set(self.destination_districts)):
                raise ValueError("Choose each destination district only once")
            if any(district not in ZONES for district in self.destination_districts):
                raise ValueError("Choose listed destination districts")
            if self.destination_district != self.destination_districts[0]:
                raise ValueError("The primary district must be the first selected destination")
        duration = (self.return_date - self.departure_date).days
        if duration < 0 or duration > 89:
            raise ValueError("Mission dates must run from 1 to 90 calendar days")
        if duration == 89 and any(row.final_night_district for row in self.participants):
            raise ValueError("An extra day would exceed the 90-day mission limit")
        ids = [row.staff_id for row in self.participants]
        if len(ids) != len(set(ids)):
            raise ValueError("Each staff member can appear once per mission")
        for row in self.participants:
            if row.transport_district and row.transport_district not in (self.destination_districts or [self.destination_district]):
                raise ValueError("Choose a selected destination district for transport")
            if row.daily_days is not None and row.daily_days > duration + 1:
                raise ValueError("A staff member's daily days cannot exceed the mission calendar days")
            if row.overnight_stops:
                if sum(stop.nights for stop in row.overnight_stops) > duration:
                    raise ValueError("A staff member's overnight stays cannot exceed the mission nights")
                districts = [stop.district for stop in row.overnight_stops]
                if len(districts) != len(set(districts)):
                    raise ValueError("List each overnight district only once per staff member")
                if self.destination_districts and any(district not in self.destination_districts for district in districts):
                    raise ValueError("Overnight districts must be selected destinations")
            elif len(self.destination_districts) > 1 and duration and not self.teams:
                raise ValueError("Assign overnight districts for each staff member on a multi-district mission")
        if self.teams:
            team_keys = [team.key for team in self.teams]
            if len(team_keys) != len(set(team_keys)):
                raise ValueError("Team identifiers must be unique")
            for team in self.teams:
                if sum(stop.nights for stop in team.stops) != duration:
                    raise ValueError(f"{team.name}: assign exactly {duration} nights across districts")
            if any(row.team_key not in team_keys for row in self.participants):
                raise ValueError("Assign every selected staff member to a team")
        if self.team_mode:
            if not self.teams:
                raise ValueError("Add at least one team")
            for team in self.teams:
                if sum(row.team_key == team.key for row in self.participants) < 2:
                    raise ValueError(f"{team.name}: add at least two staff members")
                if self.destination_districts and any(stop.district not in self.destination_districts for stop in team.stops):
                    raise ValueError("Team overnight districts must be selected destinations")
                if team.destination_districts and any(row.transport_district and
                       row.transport_district not in team.destination_districts
                       for row in self.participants if row.team_key == team.key):
                    raise ValueError("Transport district must belong to the staff member's team")
            if any(team.destination_districts for team in self.teams):
                union = list(dict.fromkeys(district for team in self.teams for district in team.destination_districts))
                if union != self.destination_districts:
                    raise ValueError("Mission destinations must match the teams' selected districts")
            if any(row.overnight_stops or row.daily_days is not None for row in self.participants):
                raise ValueError("Team members must share the team's dates and overnight stays")
        if self.vehicle_days and (not self.vehicle_type.strip() or not self.vehicle_rate_rwf or not self.vehicle_count):
            raise ValueError("Enter vehicle type, number of cars and daily rate when hiring a vehicle")
        if self.vehicle_days > duration + 1:
            raise ValueError("Vehicle hire days cannot exceed mission calendar days")
        for meal in ("breakfast", "lunch"):
            people = getattr(self, f"{meal}_people")
            days = getattr(self, f"{meal}_days")
            rate = getattr(self, f"{meal}_rate_rwf")
            if days > duration + 1:
                raise ValueError(f"{meal.title()} serving days cannot exceed mission calendar days")
            if people and (not days or not rate):
                raise ValueError(f"Set {meal} serving days and a price per person")
        return self


def calculate_mission(mission: MissionInput, staff_by_id, fares, rates=None):
    """Calculate a draft; unresolved eligibility or rates remain visible as warnings."""
    rates = rates or RATES
    days = (mission.return_date - mission.departure_date).days + 1
    nights = days - 1
    zone = ZONES[mission.destination_district]
    teams = {team.key: team for team in mission.teams}
    lines = []
    for participant in mission.participants:
        staff = staff_by_id.get(participant.staff_id)
        if not staff:
            raise ValueError(f"Unknown staff member {participant.staff_id}")
        team = teams.get(participant.team_key)
        stops = (team.stops if mission.team_mode and team else participant.overnight_stops or (team.stops if team else
            [OvernightStop(district=mission.destination_district, nights=nights)]))
        extra_district = participant.final_night_district
        if extra_district:
            stops = [stop.model_copy() for stop in stops]
            existing_stop = next((stop for stop in stops if stop.district == extra_district), None)
            if existing_stop:
                existing_stop.nights += 1
            else:
                stops.append(OvernightStop(district=extra_district, nights=1))
        person_nights = sum(stop.nights for stop in stops)
        person_days = (participant.daily_days if participant.daily_days is not None else days) + int(bool(extra_district))
        destination_district = stops[0].district
        fare_district = participant.transport_district or (destination_district if team else mission.destination_district)
        warnings = []
        level = staff.get("level")
        distance = participant.distance_km
        eligible = distance is not None and distance > 30
        if distance is None:
            warnings.append("Enter the distance from this person's workplace to the destination.")
        elif not eligible:
            warnings.append("Distance is 30 km or less; no mission allowance calculated.")
        if not level:
            warnings.append("Set the staff member's confirmed job level.")
        daily_rate, night_rates = rates.get(level, (0, None))
        daily = daily_rate * person_days if eligible and level else 0
        night = 0
        invoice = 0
        night_breakdown = []
        for stop in stops:
            rate = night_rates[ZONES[stop.district] - 1] if night_rates else 0
            amount = rate * stop.nights if eligible and not participant.partner_covers_all else 0
            if participant.dinner_covered:
                amount = amount * 85 // 100
            night_breakdown.append({"district": stop.district, "zone": ZONES[stop.district],
                                    "nights": stop.nights, "rate_rwf": rate, "amount_rwf": amount})
        if eligible and level and person_nights:
            if night_rates is None:
                invoice = participant.senior_invoice_estimate_rwf
                warnings.append("Senior official accommodation and meals require approved invoices; the amount is an estimate.")
            else:
                night = sum(stop["amount_rwf"] for stop in night_breakdown)
        if participant.partner_covers_all:
            night = 0
            invoice = 0
            if participant.partner_pays_per_diem:
                daily = 0
        transport_breakdown = []
        if participant.transport_legs:
            for leg in participant.transport_legs:
                price = fares.get(("route", leg.route_id))
                if price is None and not participant.partner_covers_all:
                    warnings.append(f"Set a fare for transport route {leg.route_id}.")
                transport_breakdown.append({"route_id": leg.route_id, "trips": leg.trips,
                                            "one_way_rwf": price, "amount_rwf": (price or 0) * leg.trips})
            fare = None
            trip_count = sum(leg.trips for leg in participant.transport_legs)
            transport = 0 if participant.partner_covers_all else sum(leg["amount_rwf"] for leg in transport_breakdown)
        else:
            if participant.transport_route_id is not None:
                fare = fares.get(("route", participant.transport_route_id))
            else:
                fare = participant.one_way_rwf
                if fare is None:
                    fare = fares.get((participant.staff_id, fare_district))
            if participant.transport_trips and fare is None and not participant.partner_covers_all:
                warnings.append("Enter a public-transport fare for this route.")
            trip_count = participant.transport_trips
            transport = 0 if participant.partner_covers_all else trip_count * (fare or 0)
        line_destinations = (team.destination_districts or [stop.district for stop in stops if stop.nights > 0] or
                             [stop.district for stop in stops]) if mission.team_mode else (
                             mission.destination_districts or [stop.district for stop in stops])
        line_destinations = list(line_destinations)
        if extra_district and extra_district not in line_destinations:
            line_destinations.append(extra_district)
        lines.append({
            "staff_id": participant.staff_id, "name": staff["name"],
            "position": staff["position"], "level": level,
            "workplace": staff.get("workplace") or "", "distance_km": distance,
            "team_key": participant.team_key, "team_name": team.name if team else "",
            "extra_nyarugenge_night": participant.extra_nyarugenge_night,
            "extra_night_district": extra_district,
            "departure_date": str(mission.departure_date),
            "return_date": str(mission.return_date + timedelta(days=int(bool(extra_district)))),
            "departure_place": participant.departure_place or (team.departure_place if team else
                               mission.departure_place or staff.get("workplace") or ""),
            "destination_name": team.destination_name if team else mission.destination_name,
            "destination_districts": line_destinations,
            "transport_district": fare_district,
            "transport_route_id": participant.transport_route_id,
            "night_breakdown": night_breakdown,
            "daily_rate_rwf": daily_rate if eligible and level else 0,
            "night_rate_rwf": night_rates[ZONES[destination_district] - 1] if eligible and night_rates else 0,
            "days": person_days, "nights": person_nights, "daily_rwf": daily,
            "night_rwf": night, "senior_invoice_estimate_rwf": invoice,
            "one_way_rwf": fare, "transport_trips": trip_count,
            "transport_breakdown": transport_breakdown,
            "transport_rwf": transport, "total_rwf": daily + night + invoice + transport,
            "warnings": warnings,
        })
    mission_allowance = sum(line["daily_rwf"] + line["night_rwf"] + line["senior_invoice_estimate_rwf"] for line in lines)
    public_transport = sum(line["transport_rwf"] for line in lines)
    car_hire = mission.vehicle_count * mission.vehicle_days * mission.vehicle_rate_rwf
    breakfast = mission.breakfast_people * mission.breakfast_days * mission.breakfast_rate_rwf
    lunch = mission.lunch_people * mission.lunch_days * mission.lunch_rate_rwf
    catering = breakfast + lunch
    return {"source": SOURCE, "zone": zone, "days": days, "nights": nights,
            "lines": lines, "mission_allowance_rwf": mission_allowance,
            "public_transport_rwf": public_transport, "car_hire_rwf": car_hire,
            "breakfast_rwf": breakfast, "lunch_rwf": lunch, "catering_rwf": catering,
            "total_rwf": mission_allowance + public_transport + car_hire + catering,
            "complete": all(not line["warnings"] for line in lines)}
