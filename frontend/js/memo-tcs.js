const mission = id => document.getElementById(id);
const money = value => `${Number(value || 0).toLocaleString()} RWF`;
const safe = value => String(value ?? "").replace(/[&<>"']/g, character =>
    ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[character]);
const missionLabel = item => `${item.subject} _ ${item.departure_date} to ${item.return_date || "date pending"}`;

let reference = {staff: [], routes: [], allowances: [], car_rates: [], catering_rates: [], districts: {}, rates: {}};
let selected = new Map();
let teams = new Map([["team-1", {key: "team-1", name: "Team 1", districts: [], stops: []}]]);
let nextTeamNumber = 2;
let activeMissionId = null;
let activeBudget = null;
let mayEditReference = false;
let allowancesEditable = false;
let dirty = true;
let reviewedScope = null;
const OFFICIAL_MISSION_RATES = {
    "D/E": [18000, null], "F/G/1.IV": [15000, null],
    "H/2": [12000, [52000, 46000, 41000]], "3": [12000, [50000, 44000, 39000]],
    "4-7": [10000, [40000, 38000, 32000]], "8-14": [10000, [25000, 24000, 24000]]
};

function message(text, error = false) {
    mission("missionMessage").textContent = text;
    mission("missionMessage").classList.toggle("error", error);
}

function markDirty() {
    dirty = true;
    reviewedScope = null;
    mission("missionReviewPanel").hidden = true;
    mission("missionScheduleWarnings").hidden = true;
    mission("missionBudgetNote").textContent = activeBudget ? "Inputs changed. Calculate again before using these amounts." : "";
}

function tab(name) {
    for (const button of document.querySelectorAll("[data-mission-tab]")) {
        const active = button.dataset.missionTab === name;
        button.setAttribute("aria-selected", String(active));
        mission(button.dataset.missionTab).hidden = !active;
    }
}

async function request(path, options) {
    const response = await apiFetch(path, options);
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const detail = body.detail;
        throw new Error(typeof detail === "string" ? detail : detail?.[0]?.msg || "Request could not be completed");
    }
    return response;
}

function duration() {
    const start = mission("missionForm").elements.namedItem("departure_date").value;
    const end = mission("missionForm").elements.namedItem("return_date").value;
    if (!start || !end) return null;
    const days = Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) + 1;
    return days > 0 ? {days, nights: days - 1} : null;
}

function updateDuration() {
    const span = duration();
    mission("missionDuration").textContent = span ? `${span.days} days · ${span.nights} nights` : "Select dates";
}

function selectedDistricts() {
    return [...new Set([...teams.values()].flatMap(team => team.districts || []))];
}

function updateDestinationPicker() {
    mission("missionDistrict").value = selectedDistricts()[0] || "";
}

function filterDestinationOptions(editor) {
    const query = editor.querySelector('[data-team-search]').value.trim().toLocaleLowerCase();
    let matches = 0;
    for (const option of editor.querySelectorAll(".missions-district-options label")) {
        option.hidden = !option.textContent.toLocaleLowerCase().includes(query);
        if (!option.hidden) matches++;
    }
    editor.querySelector(".missions-district-empty").hidden = matches > 0;
}

function fillReferenceControls() {
    mission("missionStaffLevel").innerHTML = `<option value="">Unconfirmed</option>${Object.keys(reference.rates)
        .map(level => `<option value="${safe(level)}">${safe(level)}</option>`).join("")}`;
}

function staffById(id) {
    return reference.staff.find(person => person.staff_id === Number(id));
}

function routeFor(routeId) {
    return reference.routes.find(route => route.route_id === Number(routeId));
}

function routeOptions(selectedId) {
    return `<option value="">Choose road</option>${reference.routes.filter(route => route.is_active !== false ||
        Number(selectedId) === route.route_id).map(route =>
        `<option value="${route.route_id}" ${Number(selectedId) === route.route_id ? "selected" : ""}>${safe(route.origin)} – ${safe(route.destination)}${route.is_active === false ? " (archived)" : ""}</option>`).join("")}`;
}

function drawStaff() {
    mission("missionStaffRows").innerHTML = reference.staff.map(person => `<tr>
        <td><strong>${safe(person.name)}</strong></td><td>${safe(person.national_id || "--")}</td>
        <td>${safe(person.position)}</td><td>${safe(person.bank_account || "--")}</td>
        <td>${safe(person.level || "Unconfirmed")}</td><td>${safe(person.workplace || "--")}</td>
        <td>${mayEditReference ? `<div class="missions-row-actions"><button type="button" class="secondary-button" data-edit-staff="${person.staff_id}" aria-label="Edit ${safe(person.name)}">Edit</button><button type="button" class="secondary-button missions-delete-button" data-delete-staff="${person.staff_id}" aria-label="Delete ${safe(person.name)}">Delete</button></div>` : ""}</td>
    </tr>`).join("") || `<tr><td colspan="7" class="missions-empty">No staff saved.</td></tr>`;
    mission("missionFareRows").innerHTML = reference.routes.filter(route => route.is_active !== false).map(route => `<tr>
        <td><strong>${safe(route.origin)} – ${safe(route.destination)}</strong></td><td>${money(route.one_way_rwf)}</td>
        <td>${mayEditReference ? `<div class="missions-row-actions"><button type="button" class="secondary-button" data-edit-route="${route.route_id}">Edit</button><button type="button" class="secondary-button missions-delete-button" data-delete-route="${route.route_id}">Delete</button></div>` : ""}</td>
    </tr>`).join("") || `<tr><td colspan="3" class="missions-empty">No transport routes saved.</td></tr>`;
    mission("missionAllowanceLevel").innerHTML = `<option value="">Choose level</option>${reference.allowances.map(rate =>
        `<option value="${safe(rate.level)}">${safe(rate.level)}</option>`).join("")}`;
    mission("missionAllowanceRows").innerHTML = reference.allowances.map(rate => `<tr>
        <td><strong>${safe(rate.level)}</strong></td><td>${money(rate.daily_rwf)}</td>
        <td>${rate.zone1_rwf === null ? "Invoice" : money(rate.zone1_rwf)}</td>
        <td>${rate.zone2_rwf === null ? "Invoice" : money(rate.zone2_rwf)}</td>
        <td>${rate.zone3_rwf === null ? "Invoice" : money(rate.zone3_rwf)}</td>
        <td>${mayEditReference ? `<button type="button" class="secondary-button" data-edit-allowance="${safe(rate.level)}">Edit</button>` : ""}</td>
    </tr>`).join("");
    mission("missionAllowanceDistricts").innerHTML = [1, 2, 3].map(zone =>
        `<p><strong>Zone ${zone}:</strong> ${Object.entries(reference.districts).filter(([, value]) => value === zone)
            .map(([district]) => safe(district)).sort().join(", ")}</p>`).join("");
    mission("missionCarRateRows").innerHTML = reference.car_rates.map(car => `<tr>
        <td><strong>${safe(car.car_type)}</strong></td><td>${money(car.daily_rwf)}</td>
        <td>${mayEditReference ? `<div class="missions-row-actions"><button type="button" class="secondary-button" data-edit-car="${car.car_id}">Edit</button><button type="button" class="secondary-button missions-delete-button" data-delete-car="${car.car_id}">Delete</button></div>` : ""}</td>
    </tr>`).join("") || `<tr><td colspan="3" class="missions-empty">No car types saved. Add one to calculate car rental.</td></tr>`;
    mission("missionCateringRateRows").innerHTML = ["breakfast", "lunch"].map(meal => {
        const rate = reference.catering_rates.find(item => item.meal_type === meal)?.per_person_rwf ?? 0;
        return `<tr><td><strong>${meal[0].toUpperCase() + meal.slice(1)}</strong></td><td>${rate ? money(rate) : "Not set"}</td></tr>`;
    }).join("");
}

function fillCarChoices(type = mission("missionCarType").value, savedRate = null) {
    const cars = reference.car_rates;
    const known = cars.find(car => car.car_type === type);
    mission("missionCarType").innerHTML = `<option value="">No rental car</option>${cars.map(car =>
        `<option value="${safe(car.car_type)}">${safe(car.car_type)}</option>`).join("")}${type && !known ?
        `<option value="${safe(type)}">${safe(type)} (saved mission)</option>` : ""}`;
    mission("missionCarType").value = type && (known || savedRate !== null) ? type : "";
    mission("missionCarDaily").value = type ? (savedRate ?? known?.daily_rwf ?? "") : "";
    updateCarEstimate();
}

function updateCarEstimate() {
    const count = Number(mission("missionCarCount").value || 0);
    const days = Number(mission("missionCarDays").value || 0);
    const daily = Number(mission("missionCarDaily").value || 0);
    mission("missionCarTotal").textContent = money(count * days * daily);
}

function updateCateringEstimate() {
    let total = 0;
    for (const meal of ["Breakfast", "Lunch"]) {
        const people = Number(mission(`mission${meal}People`).value || 0);
        const days = Number(mission(`mission${meal}Days`).value || 0);
        const rate = Number(mission(`mission${meal}Rate`).value || 0);
        const amount = people * days * rate;
        mission(`mission${meal}Total`).textContent = money(amount);
        total += amount;
    }
    mission("missionCateringTotal").textContent = money(total);
}

function fillCateringPrices(saved = null) {
    for (const meal of ["Breakfast", "Lunch"]) {
        const rate = reference.catering_rates.find(item => item.meal_type === meal.toLowerCase())?.per_person_rwf || 0;
        mission(`mission${meal}Price`).value = rate || "";
        mission(`mission${meal}Rate`).value = saved?.[meal.toLowerCase()] ?? (rate || "");
    }
    updateCateringEstimate();
}

function stopMarkup(district, nights, teamKey) {
    return `<div class="missions-stop" data-stop-district="${safe(district)}">
        <span class="missions-stop-district">${safe(district)} · Zone ${reference.districts[district]}</span>
        <label>Nights <input data-stop-field="nights" type="number" min="0" max="89" value="${nights}" required aria-label="Nights in ${safe(district)} for ${safe(teams.get(teamKey)?.name)}"></label>
    </div>`;
}

function captureTeams() {
    for (const editor of mission("missionTeamEditors").querySelectorAll("[data-team-key]")) {
        const team = teams.get(editor.dataset.teamKey);
        if (!team) continue;
        team.name = editor.querySelector('[data-team-field="name"]').value.trim();
        team.destination_name = editor.querySelector('[data-team-field="destination_name"]').value.trim();
        const checked = [...editor.querySelectorAll('[data-team-district]:checked')].map(input => input.value);
        team.districts = [...(team.districts || []).filter(district => checked.includes(district)),
            ...checked.filter(district => !(team.districts || []).includes(district))];
        team.stops = [...editor.querySelectorAll(".missions-stop")].map(stop => ({
            district: stop.dataset.stopDistrict,
            nights: Number(stop.querySelector('[data-stop-field="nights"]').value)
        }));
    }
}

function teamPickerMarkup(team) {
    const districts = team.districts || [];
    const summary = districts.length > 2 ? `${districts.slice(0, 2).join(", ")} +${districts.length - 2} more` :
        districts.join(", ") || "Choose districts";
    return `<div class="missions-district-field"><span>Destination districts</span>
        <details class="missions-multiselect" data-team-picker><summary>${safe(summary)}</summary>
            <div class="missions-district-menu"><input type="search" data-team-search placeholder="Search districts or zones"
                aria-label="Search districts for ${safe(team.name)}" autocomplete="off">
                <div class="missions-district-options">${Object.entries(reference.districts)
                    .sort(([a], [b]) => a.localeCompare(b)).map(([district, zone]) =>
                        `<label><input type="checkbox" data-team-district value="${safe(district)}" ${districts.includes(district) ? "checked" : ""}><span>${safe(district)} · Zone ${zone}</span></label>`).join("")}</div>
                <p class="missions-district-empty" hidden>No matching districts</p></div></details></div>`;
}

function renderTeams() {
    const span = duration();
    const openPickers = new Map([...mission("missionTeamEditors").querySelectorAll("[data-team-key]")]
        .filter(editor => editor.querySelector("[data-team-picker]")?.open)
        .map(editor => [editor.dataset.teamKey, editor.querySelector("[data-team-search]").value]));
    mission("missionTeamEditors").innerHTML = [...teams.values()].map(team => {
        const districts = team.districts || [];
        const members = [...selected.values()].filter(person => person.team_key === team.key).length;
        return `<section class="missions-night-editor" data-team-key="${safe(team.key)}">
            <div class="missions-night-heading"><label>Team name <input data-team-field="name" maxlength="100" required value="${safe(team.name)}"></label>
            <label>Destination / site <input data-team-field="destination_name" maxlength="150" value="${safe(team.destination_name || "")}" placeholder="${safe(mission("missionForm").elements.namedItem("destination_name").value || "Mission location")}"></label>
            <span class="missions-muted">${members} staff · ${span?.nights ?? "--"} mission nights</span>
            ${teams.size > 1 ? `<button type="button" class="secondary-button" data-remove-team="${safe(team.key)}">Remove team</button>` : ""}</div>
            ${teamPickerMarkup(team)}
            ${districts.length ? `<div class="missions-stops">${districts.map(district => stopMarkup(district,
                team.stops.find(stop => stop.district === district)?.nights ?? (districts.length === 1 ? span?.nights ?? 0 : 0), team.key)).join("")}</div>` : ""}
        </section>`;
    }).join("");
    for (const [key, query] of openPickers) {
        const editor = [...mission("missionTeamEditors").querySelectorAll("[data-team-key]")]
            .find(item => item.dataset.teamKey === key);
        if (!editor) continue;
        editor.querySelector("[data-team-picker]").open = true;
        editor.querySelector("[data-team-search]").value = query;
        filterDestinationOptions(editor);
        editor.querySelector("[data-team-search]").focus();
    }
    updateDestinationPicker();
}

function teamOptions(selectedKey = "") {
    return [...teams.values()].map(team => `<option value="${safe(team.key)}" ${team.key === selectedKey ? "selected" : ""}>${safe(team.name)}</option>`).join("");
}

function teamDistricts(key) {
    return teams.get(key)?.districts || [];
}

function captureSelected() {
    for (const row of mission("missionParticipantRows").querySelectorAll("tr[data-staff-id]")) {
        const id = Number(row.dataset.staffId);
        const current = selected.get(id);
        if (!current) continue;
        const field = name => row.querySelector(`[data-field="${name}"]`).value;
        current.team_key = field("team_key");
        current.departure_place = field("departure_place").trim();
        current.extra_night_district = field("extra_night_district");
        current.extra_nyarugenge_night = current.extra_night_district === "Nyarugenge";
        current.daily_days = null;
        current.distance_km = field("distance_km") === "" ? null : Number(field("distance_km"));
        current.transport_legs = [...row.querySelectorAll("[data-transport-leg]")].map(leg => ({
            route_id: Number(leg.querySelector('[data-leg-field="route_id"]').value) || null,
            trips: Number(leg.querySelector('[data-leg-field="trips"]').value)
        }));
        current.transport_route_id = null;
        const matchedDistrict = teamDistricts(current.team_key).find(district =>
            current.transport_legs.some(leg => {
                const route = routeFor(leg.route_id);
                return [route?.origin, route?.destination].some(place =>
                    place?.toLocaleLowerCase() === district.toLocaleLowerCase());
            }));
        if (matchedDistrict) current.transport_district = matchedDistrict;
        current.transport_trips = current.transport_legs.reduce((sum, leg) => sum + leg.trips, 0);
        current.overnight_stops = [];
    }
}

function updatePickers() {
    const available = reference.staff.filter(person => !selected.has(person.staff_id));
    const previousStaff = mission("missionPickStaff").value;
    mission("missionPickStaff").innerHTML = `<option value="">Choose staff</option>${available.map(person =>
        `<option value="${person.staff_id}">${safe(person.name)} · ${safe(person.workplace || "No location")}</option>`).join("")}`;
    if (available.some(person => String(person.staff_id) === previousStaff)) mission("missionPickStaff").value = previousStaff;
    const previous = mission("missionTcStaff").value;
    mission("missionTcStaff").innerHTML = `<option value="">Choose staff</option>${[...selected.keys()].map(id =>
        `<option value="${id}">${safe(staffById(id)?.name || "Unknown")}</option>`).join("")}`;
    mission("missionTcStaff").value = selected.has(Number(previous)) ? previous : "";
    const previousScope = mission("missionTcBatchScope").value;
    const activeTeams = [...teams.values()].filter(team => [...selected.values()].some(person => person.team_key === team.key));
    mission("missionTcBatchScope").innerHTML = `<option value="">All staff (${selected.size})</option>${activeTeams.map(team =>
        `<option value="${safe(team.key)}">${safe(team.name)} (${[...selected.values()].filter(person => person.team_key === team.key).length})</option>`).join("")}`;
    mission("missionTcBatchScope").value = activeTeams.some(team => team.key === previousScope) ? previousScope : "";
    const previousTeam = mission("missionPickTeam").value;
    mission("missionPickTeam").innerHTML = teamOptions(previousTeam);
    if (teams.has(previousTeam)) mission("missionPickTeam").value = previousTeam;
    mission("missionSelectionCount").textContent = `${selected.size} selected`;
}

function renderSelected() {
    const span = duration();
    mission("missionParticipantRows").innerHTML = [...selected].map(([id, person]) => {
        const staff = staffById(id);
        if (!staff) return "";
        const availableDistricts = teamDistricts(person.team_key);
        const transportDistrict = availableDistricts.includes(person.transport_district) ? person.transport_district : availableDistricts[0] || "";
        person.transport_district = transportDistrict;
        const legs = person.transport_legs?.length ? person.transport_legs : person.transport_legs ? [] :
            [{route_id: person.transport_route_id || null, trips: person.transport_trips ?? 2}];
        const transportTotal = legs.reduce((sum, leg) => sum + (routeFor(leg.route_id)?.one_way_rwf || 0) * Number(leg.trips || 0), 0);
        const legMarkup = legs.map((leg, index) => `<div class="missions-transport-leg" data-transport-leg>
            <select data-leg-field="route_id" aria-label="Road ${index + 1} for ${safe(staff.name)}">${routeOptions(leg.route_id)}</select>
            <input data-leg-field="trips" type="number" min="1" max="2" value="${leg.trips}" aria-label="Trips on road ${index + 1} for ${safe(staff.name)}">
            <button type="button" class="secondary-button" data-remove-leg="${index}" aria-label="Remove road ${index + 1} for ${safe(staff.name)}">×</button>
        </div>`).join("");
        const teamNights = (teams.get(person.team_key)?.stops || []).reduce((sum, stop) => sum + Number(stop.nights || 0), 0);
        const extraDistrict = person.extra_night_district || (person.extra_nyarugenge_night ? "Nyarugenge" : "");
        const nightLabel = `${teamNights + Number(Boolean(extraDistrict))} nights${extraDistrict ? ` (+1 ${extraDistrict})` : ""}`;
        const extraDistrictOptions = Object.entries(reference.districts).sort(([a], [b]) => a.localeCompare(b))
            .map(([district, zone]) => `<option value="${safe(district)}" ${district === extraDistrict ? "selected" : ""}>${safe(district)} · Zone ${zone}</option>`).join("");
        return `<tr data-staff-id="${id}">
            <td><strong>${safe(staff.name)}</strong>${mayEditReference ? `<small>${staff.national_id ? "ID saved" : "ID missing"}</small>` : ""}</td>
            <td>${safe(staff.position)}<small>${safe(staff.level || "Level missing")}</small></td>
            <td><select data-field="team_key" aria-label="Team for ${safe(staff.name)}">${teamOptions(person.team_key)}</select></td>
            <td><input data-field="departure_place" aria-label="Departure place for ${safe(staff.name)}" maxlength="150" required value="${safe(person.departure_place || staff.workplace || mission("missionForm").elements.namedItem("departure_place").value)}" placeholder="Departure place"></td>
            <td><input data-field="distance_km" aria-label="Distance for ${safe(staff.name)}" type="number" min="0" max="1000" step="0.1" value="${person.distance_km ?? ""}"></td>
            <td><div class="missions-transport-legs">${legMarkup}<button type="button" class="secondary-button" data-add-leg>Add road</button><small>${legs.some(leg => !routeFor(leg.route_id)) ? `<span class="missions-missing">Choose each road</span>` : `Transport: ${money(transportTotal)}`}</small></div></td>
            <td>${legs.reduce((sum, leg) => sum + Number(leg.trips || 0), 0)}</td>
            <td><select data-field="extra_night_district" aria-label="Extra final night district for ${safe(staff.name)}"><option value="">No extra night</option>${extraDistrictOptions}</select></td>
            <td>${nightLabel}</td><td><button type="button" class="secondary-button" data-action="remove-staff">Remove</button></td>
        </tr>`;
    }).join("") || `<tr><td colspan="10" class="missions-empty">No staff selected.</td></tr>`;
    updatePickers();
}

function readForm() {
    if (!mission("missionForm").reportValidity()) throw new Error("Complete the mission details and correct invalid numbers.");
    captureSelected();
    captureTeams();
    if (!selected.size) throw new Error("Add at least one staff member.");
    const data = Object.fromEntries(new FormData(mission("missionForm")));
    const districts = selectedDistricts();
    if (!districts.length) throw new Error("Choose at least one destination district.");
    const span = duration();
    if (!span) throw new Error("Return date must not precede departure date.");
    const vehicleType = mission("missionCarType").value;
    const vehicleCount = Number(mission("missionCarCount").value);
    const vehicleDays = Number(mission("missionCarDays").value || 0);
    const vehicleRate = Number(mission("missionCarDaily").value || 0);
    if (!Number.isInteger(vehicleDays) || vehicleDays < 0 || vehicleDays > span.days)
        throw new Error(`Car rental days must be between 0 and ${span.days}.`);
    if (vehicleDays && (!vehicleType || !vehicleRate))
        throw new Error("Choose a car type with a daily rent before entering rental days.");
    if (vehicleDays && (!Number.isInteger(vehicleCount) || vehicleCount < 1 || vehicleCount > 100))
        throw new Error("Number of cars must be between 1 and 100.");
    const catering = {};
    for (const meal of ["breakfast", "lunch"]) {
        const label = meal[0].toUpperCase() + meal.slice(1);
        const people = Number(mission(`mission${label}People`).value || 0);
        const days = Number(mission(`mission${label}Days`).value || 0);
        const rate = Number(mission(`mission${label}Rate`).value || 0);
        if (!Number.isInteger(people) || people < 0 || people > 10000 ||
            !Number.isInteger(days) || days < 0 || days > span.days)
            throw new Error(`${label} people must be 0–10,000 and serving days 0–${span.days}.`);
        if (people && (!days || !rate)) throw new Error(`Set ${meal} serving days and its price per person in the Outside catering tab.`);
        catering[`${meal}_people`] = people;
        catering[`${meal}_days`] = people ? days : 0;
        catering[`${meal}_rate_rwf`] = people ? rate : 0;
    }
    for (const team of teams.values()) {
        const count = [...selected.values()].filter(person => person.team_key === team.key).length;
        if (count < 2) throw new Error(`${team.name || "Each team"} needs at least two staff members.`);
        if (!team.name) throw new Error("Name each team.");
        if (!team.districts?.length) throw new Error(`Choose destination districts for ${team.name}.`);
        if (team.stops.length !== team.districts.length) throw new Error(`Enter nights for every district in ${team.name}.`);
        if (team.stops.reduce((sum, stop) => sum + stop.nights, 0) !== span.nights) {
            throw new Error(`${team.name}: assign exactly ${span.nights} nights across districts.`);
        }
    }
    const participants = [...selected.values()].map(person => {
        if (!teams.has(person.team_key)) throw new Error("Assign every staff member to a team.");
        if (!person.departure_place) throw new Error("Enter a departure place for every team member.");
        if (!teamDistricts(person.team_key).includes(person.transport_district)) {
            throw new Error("Choose a district in the staff member's team for transport.");
        }
        if (person.transport_legs.some(leg => !routeFor(leg.route_id) || leg.trips < 1 || leg.trips > 2))
            throw new Error(`Choose every road and trip count for ${staffById(person.staff_id)?.name || "each staff member"}.`);
        if (new Set(person.transport_legs.map(leg => leg.route_id)).size !== person.transport_legs.length)
            throw new Error(`List each road once for ${staffById(person.staff_id)?.name || "each staff member"}.`);
        return {...person, daily_days: null, overnight_stops: [], one_way_rwf: null};
    });
    return {subject: data.subject.trim(), purpose: data.purpose.trim(), expected_results: data.expected_results.trim(),
        departure_place: data.departure_place.trim(), destination_name: data.destination_name.trim(),
        destination_district: districts[0], destination_districts: districts, departure_date: data.departure_date,
        return_date: data.return_date, authority: data.authority.trim(), team_mode: true,
        vehicle_type: vehicleDays ? vehicleType : "", vehicle_days: vehicleDays,
        vehicle_count: vehicleDays ? vehicleCount : 0,
        vehicle_rate_rwf: vehicleDays ? vehicleRate : 0,
        ...catering,
        teams: [...teams.values()].map(team => ({key: team.key, name: team.name,
            destination_districts: team.districts, stops: team.stops, departure_place: data.departure_place.trim(),
            destination_name: team.destination_name || data.destination_name.trim()})), participants};
}

function formula(amount, rate, count, label = "") {
    return `<strong>${money(amount)}</strong><small>${amount && rate ? `${money(rate)} × ${count}${label ? ` ${safe(label)}` : ""}` : "--"}</small>`;
}

function showBudget(budget) {
    activeBudget = budget;
    const lineMarkup = line => {
        const overnight = line.night_rwf && line.night_breakdown?.length ? line.night_breakdown.filter(stop => stop.nights > 0).map(stop =>
            `${safe(stop.district)}: ${money(stop.rate_rwf)} × ${stop.nights}`).join("; ") :
            line.senior_invoice_estimate_rwf ? "Invoice estimate" : "--";
        return `<tr><td><strong>${safe(line.name)}</strong></td><td>${safe(line.position)}</td>
            <td>${safe(line.departure_place || line.workplace || "--")}</td>
            <td>${line.transport_breakdown?.length ? `<strong>${money(line.transport_rwf)}</strong><small>${line.transport_breakdown.map(leg => {
                const route = routeFor(leg.route_id);
                return `${safe(route ? `${route.origin} – ${route.destination}` : `Route #${leg.route_id}`)}: ${money(leg.one_way_rwf)} × ${leg.trips}`;
            }).join("; ")}</small>` : formula(line.transport_rwf, line.one_way_rwf, line.transport_trips)}</td>
            <td>${formula(line.daily_rwf, line.daily_rate_rwf, line.days)}</td>
            <td><strong>${money(line.night_rwf + line.senior_invoice_estimate_rwf)}</strong><small>${overnight}</small></td>
            <td><strong>${money(line.total_rwf)}</strong></td></tr>
            ${line.warnings?.length ? `<tr class="missions-warning"><td colspan="7">${safe(line.name)}: ${safe(line.warnings.join(" "))}</td></tr>` : ""}`;
    };
    const grouped = new Map();
    for (const line of budget.lines) {
        const key = line.team_key || "";
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(line);
    }
    mission("missionBudgetRows").innerHTML = [...grouped].map(([key, lines]) => {
        const heading = key ? `<tr class="missions-team-heading"><td colspan="7">${safe(lines[0].team_name || teams.get(key)?.name || key)}</td></tr>` : "";
        const subtotal = key ? `<tr class="missions-team-total"><td colspan="6">Team subtotal</td><td>${money(lines.reduce((sum, line) => sum + line.total_rwf, 0))}</td></tr>` : "";
        return heading + lines.map(lineMarkup).join("") + subtotal;
    }).join("");
    const staffTotal = budget.lines.reduce((sum, line) => sum + line.total_rwf, 0);
    mission("missionStaffTotal").textContent = money(staffTotal);
    mission("missionCarBudget").textContent = money(budget.car_hire_rwf || 0);
    mission("missionCateringBudget").textContent = money(budget.catering_rwf || 0);
    mission("missionGrandTotal").textContent = money(budget.total_rwf ?? staffTotal + (budget.car_hire_rwf || 0) + (budget.catering_rwf || 0));
    mission("missionBudgetNote").textContent = budget.complete ? "Review rates, fares and approval before payment." :
        "Some amounts are unresolved. Review the warnings in the table before approval.";
}

function showScheduleWarnings(warnings) {
    const panel = mission("missionScheduleWarnings");
    panel.hidden = !warnings?.length;
    if (!warnings?.length) { panel.innerHTML = ""; return; }
    panel.innerHTML = `<strong>Scheduling warning${warnings.length === 1 ? "" : "s"}: staff assigned to overlapping missions</strong>
        <ul>${warnings.map(warning => `<li><strong>${safe(warning.staff_name)}</strong> is also on
            <strong>${safe(warning.mission_title)} (#${warning.mission_id})</strong>
            from ${safe(warning.mission_start)} to ${safe(warning.mission_end)}.
            Overlap: ${safe(warning.overlap_start)} to ${safe(warning.overlap_end)}.</li>`).join("")}</ul>
        <p>This is a warning. Review the assignments before finalizing the mission.</p>`;
}

async function preview() {
    const data = readForm();
    const path = activeMissionId ? `/missions/preview?exclude_mission_id=${activeMissionId}` : "/missions/preview";
    const budget = await (await request(path, {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify(data)})).json();
    showBudget(budget);
    showScheduleWarnings(budget.schedule_warnings);
    message(budget.schedule_warnings?.length ? "Allowances calculated. Check the scheduling warnings." : "Allowances calculated.");
}

async function save() {
    const data = readForm();
    const response = await request(activeMissionId ? `/missions/${activeMissionId}` : "/missions", {
        method: activeMissionId ? "PUT" : "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)
    });
    const result = await response.json();
    activeMissionId = result.mission_id;
    dirty = false;
    reviewedScope = null;
    mission("missionFormHeading").textContent = missionLabel(data);
    showBudget(result.budget);
    showScheduleWarnings(result.schedule_warnings);
    message(result.schedule_warnings?.length ? "TC draft saved with scheduling warnings." : "TC draft saved.");
    await loadSaved();
}

function newDraft() {
    activeMissionId = null;
    activeBudget = null;
    dirty = true;
    reviewedScope = null;
    selected.clear();
    teams = new Map([["team-1", {key: "team-1", name: "Team 1", districts: [], stops: []}]]);
    nextTeamNumber = 2;
    mission("missionForm").reset();
    mission("missionCarDays").value = "0";
    mission("missionCarCount").value = "1";
    fillCarChoices("", null);
    for (const meal of ["Breakfast", "Lunch"]) {
        mission(`mission${meal}People`).value = "0";
        mission(`mission${meal}Days`).value = "1";
    }
    fillCateringPrices();
    updateDestinationPicker();
    mission("missionFormHeading").textContent = "New travel clearances";
    mission("missionBudgetRows").innerHTML = `<tr><td colspan="7" class="missions-empty">No calculations yet.</td></tr>`;
    mission("missionGrandTotal").textContent = "--";
    mission("missionStaffTotal").textContent = "--";
    mission("missionCarBudget").textContent = "--";
    mission("missionCateringBudget").textContent = "--";
    mission("missionBudgetNote").textContent = "";
    mission("missionReviewPanel").hidden = true;
    mission("missionScheduleWarnings").hidden = true;
    updateDuration();
    renderTeams();
    renderSelected();
    message("");
}

async function loadSaved() {
    const result = await (await request("/missions")).json();
    mission("missionSavedRows").innerHTML = result.items.map(item => `<tr><td><strong>${safe(missionLabel(item))}</strong><small>Draft #${item.mission_id}</small></td>
        <td>${safe((item.destination_districts?.length ? item.destination_districts : [item.destination_district]).join(", "))}</td>
        <td>${item.budget_total_rwf == null ? "--" : money(item.budget_total_rwf)}</td>
        <td>${safe(item.created_by_name)}</td><td>${safe(item.updated_at)}</td>
        <td><div class="missions-row-actions"><button type="button" class="secondary-button" data-open-mission="${item.mission_id}">Review / edit</button><button type="button" class="secondary-button" data-history-mission="${item.mission_id}">History</button></div></td></tr>`)
        .join("") || `<tr><td colspan="6" class="missions-empty">No saved TC drafts.</td></tr>`;
    const previous = mission("missionHistoryScope").value;
    mission("missionHistoryScope").innerHTML = `<option value="all">All changes</option><option value="rates">Rates and fares</option>${result.items.map(item =>
        `<option value="mission:${item.mission_id}">${safe(missionLabel(item))}</option>`).join("")}`;
    mission("missionHistoryScope").value = [...mission("missionHistoryScope").options].some(option => option.value === previous) ? previous : "all";
}

async function openSaved(id) {
    const result = await (await request(`/missions/${id}`)).json();
    newDraft();
    activeMissionId = id;
    const data = result.mission;
    for (const [name, value] of Object.entries(data)) {
        const field = mission("missionForm").elements.namedItem(name);
        if (field && name !== "participants") field.value = value ?? "";
    }
    mission("missionCarDays").value = data.vehicle_days || 0;
    mission("missionCarCount").value = data.vehicle_count || 1;
    fillCarChoices(data.vehicle_type || "", data.vehicle_rate_rwf ?? null);
    for (const meal of ["Breakfast", "Lunch"]) {
        mission(`mission${meal}People`).value = data[`${meal.toLowerCase()}_people`] || 0;
        mission(`mission${meal}Days`).value = data[`${meal.toLowerCase()}_days`] || 1;
    }
    fillCateringPrices({breakfast: data.breakfast_rate_rwf ?? 0, lunch: data.lunch_rate_rwf ?? 0});
    if (data.teams?.length) {
        teams = new Map(data.teams.map(team => {
            const visited = team.stops.filter(stop => stop.nights > 0).map(stop => stop.district);
            const districts = team.destination_districts?.length ? team.destination_districts :
                visited.length ? visited : team.stops.map(stop => stop.district);
            return [team.key, {...team, districts, stops: team.stops.filter(stop => districts.includes(stop.district))}];
        }));
        selected = new Map(data.participants.map(person => [person.staff_id,
            {...person, departure_place: person.departure_place || teams.get(person.team_key)?.departure_place || "",
                daily_days: null, overnight_stops: []}]));
    } else {
        teams = new Map();
        const groups = new Map();
        selected = new Map(data.participants.map(person => {
            const stops = person.overnight_stops?.length ? person.overnight_stops :
                [{district: data.destination_district, nights: duration()?.nights || 0}];
            const signature = JSON.stringify(stops);
            if (!groups.has(signature)) {
                const key = `team-${groups.size + 1}`;
                groups.set(signature, key);
                teams.set(key, {key, name: `Team ${groups.size}`, districts: stops.map(stop => stop.district), stops});
            }
            return [person.staff_id, {...person, team_key: groups.get(signature), daily_days: null,
                overnight_stops: []}];
        }));
    }
    nextTeamNumber = 1;
    while (teams.has(`team-${nextTeamNumber}`)) nextTeamNumber++;
    updateDuration();
    renderTeams();
    renderSelected();
    showBudget(result.budget);
    showScheduleWarnings(result.schedule_warnings);
    dirty = false;
    reviewedScope = null;
    mission("missionFormHeading").textContent = missionLabel(data);
    tab("missionPlan");
    message("Saved TC draft opened.");
}

async function download(response, fallback = "travel_clearance.docx") {
    const blob = await response.blob();
    const filename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] || fallback;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function reviewKey(teamKey = "", staffId = null) {
    return `${activeMissionId}:${staffId ? `staff:${staffId}` : teamKey ? `team:${teamKey}` : "all"}`;
}

function renderReview(result) {
    const failures = result.checks.filter(check => !check.ok);
    const panel = mission("missionReviewPanel");
    panel.hidden = false;
    panel.classList.toggle("has-errors", failures.length > 0);
    panel.innerHTML = `<strong>${result.ready ? "Ready to download" : `${failures.length} item${failures.length === 1 ? "" : "s"} to correct`}</strong>
        <p>${result.checked_staff} staff checked · Total budget ${money(result.total_rwf)}</p>
        ${failures.length ? `<ul>${failures.map(check => `<li><strong>${safe(check.label)}</strong> — ${safe(check.detail)}</li>`).join("")}</ul>` :
            `<p>Mission details, staff details, transport fares and budget totals passed the checks.</p>`}
        <details><summary>Show all ${result.checks.length} checks</summary><ul>${result.checks.map(check =>
            `<li>${check.ok ? "✓" : "!"} ${safe(check.label)}${check.ok ? "" : ` — ${safe(check.detail)}`}</li>`).join("")}</ul></details>`;
    panel.scrollIntoView({behavior: "smooth", block: "nearest"});
}

async function runReview(teamKey = "", staffId = null) {
    if (dirty || !activeMissionId) await save();
    const result = await (await request(`/missions/${activeMissionId}/review`, {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({team_key: teamKey, staff_id: staffId})
    })).json();
    renderReview(result);
    showScheduleWarnings(result.schedule_warnings);
    reviewedScope = result.ready ? reviewKey(teamKey, staffId) : null;
    return result;
}

async function ensureReviewed(teamKey = "", staffId = null) {
    if (dirty || !activeMissionId || reviewedScope !== reviewKey(teamKey, staffId)) {
        const result = await runReview(teamKey, staffId);
        message(result.ready ? "Review passed. Check the list, then click Download again." :
            "Correct the highlighted items, save the mission and review again.", !result.ready);
        return false;
    }
    return true;
}

const historyValue = value => value == null || value === "" ? "—" :
    typeof value === "object" ? JSON.stringify(value) : String(value);

async function loadHistory() {
    const filter = mission("missionHistoryScope").value;
    const query = filter.startsWith("mission:") ? `?mission_id=${encodeURIComponent(filter.slice(8))}` :
        filter === "rates" ? "?category=rates" : "";
    const result = await (await request(`/missions/history${query}`)).json();
    mission("missionHistoryRows").innerHTML = result.items.map(item => `<article class="missions-history-entry">
        <div><strong>${safe(item.entity_label)}</strong><span>${safe(item.entity_type)} · ${safe(item.action)}</span></div>
        <small>${safe(item.changed_by_name)} · ${safe(item.changed_at)}</small>
        <ul>${item.changes.map(change => `<li><strong>${safe(change.field)}</strong>: ${safe(historyValue(change.before))} → ${safe(historyValue(change.after))}</li>`).join("")}</ul>
    </article>`).join("") || `<p class="missions-hint">No recorded changes for this selection.</p>`;
}

async function downloadTc() {
    const staffId = Number(mission("missionTcStaff").value);
    if (!staffId) throw new Error("Choose a staff member for the TC.");
    if (!await ensureReviewed("", staffId)) return;
    const response = await request(`/missions/${activeMissionId}/travel-clearance/${staffId}`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"
    });
    await download(response);
    message("Individual travel clearance downloaded.");
}

async function downloadTcsBatch() {
    if (!selected.size) throw new Error("Add staff before downloading travel clearances.");
    const teamKey = mission("missionTcBatchScope").value;
    if (!await ensureReviewed(teamKey)) return;
    const response = await request(`/missions/${activeMissionId}/travel-clearances/batch`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({team_key: teamKey})
    });
    await download(response, `TCs_${activeMissionId}.zip`);
    const count = [...selected.values()].filter(person => !teamKey || person.team_key === teamKey).length;
    message(`${count} individual travel clearances downloaded in one ZIP.`);
}

async function downloadTcsCombined() {
    if (!selected.size) throw new Error("Add staff before downloading travel clearances.");
    const teamKey = mission("missionTcBatchScope").value;
    if (!await ensureReviewed(teamKey)) return;
    const response = await request(`/missions/${activeMissionId}/travel-clearances/combined`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({team_key: teamKey})
    });
    await download(response, `TCs_${activeMissionId}.docx`);
    const count = [...selected.values()].filter(person => !teamKey || person.team_key === teamKey).length;
    message(`${count} travel clearances downloaded in one Word document.`);
}

async function downloadMissionPackage() {
    if (!selected.size) throw new Error("Add staff before downloading the mission package.");
    if (!await ensureReviewed()) return;
    const response = await request(`/missions/${activeMissionId}/package`, {method: "POST"});
    await download(response, `Mission_${activeMissionId}.zip`);
    message("Mission package downloaded with the memo, all TCs and budget summary.");
}

async function reloadReference() {
    if (mission("missionParticipantRows").querySelector("tr[data-staff-id]")) captureSelected();
    captureTeams();
    const chosenCar = mission("missionCarType").value;
    const chosenRent = mission("missionCarDaily").value === "" ? null : Number(mission("missionCarDaily").value);
    const chosenMealRates = activeMissionId ? {
        breakfast: Number(mission("missionBreakfastRate").value || 0),
        lunch: Number(mission("missionLunchRate").value || 0)} : null;
    reference = await (await request("/missions/reference")).json();
    reference.routes ||= [];
    reference.car_rates ||= [];
    reference.catering_rates ||= [];
    allowancesEditable = Array.isArray(reference.allowances) && reference.allowances.length > 0;
    if (!allowancesEditable) {
        reference.rates = Object.keys(reference.rates || {}).length ? reference.rates : OFFICIAL_MISSION_RATES;
        reference.allowances = Object.entries(reference.rates).map(([level, values]) => ({
            level, daily_rwf: values[0], zone1_rwf: values[1]?.[0] ?? null,
            zone2_rwf: values[1]?.[1] ?? null, zone3_rwf: values[1]?.[2] ?? null
        }));
    }
    mission("missionAllowanceStatus").hidden = allowancesEditable;
    mission("missionAllowanceStatus").textContent = allowancesEditable ? "" :
        "Showing the published Annex I rates. This server has not loaded the editable allowance table yet; restart the backend to enable updates and CSV export.";
    mission("missionAllowanceForm").hidden = !mayEditReference || !allowancesEditable;
    mission("missionAllowanceTools").hidden = !mayEditReference || !allowancesEditable;
    fillReferenceControls();
    drawStaff();
    fillCarChoices(chosenCar, chosenRent);
    fillCateringPrices(chosenMealRates);
    renderTeams();
    renderSelected();
    mission("missionRateSource").textContent = reference.source;
}

document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    const user = await requireSession();
    if (!user) return;
    mayEditReference = user.department === "Admin";
    mission("missionCateringRatesLink").textContent = mayEditReference ? "Set meal prices" : "View meal prices";
    mission("missionStaffForm").hidden = !mayEditReference;
    mission("missionStaffTools").hidden = !mayEditReference;
    mission("missionStaffHelp").hidden = !mayEditReference;
    mission("missionFareForm").hidden = !mayEditReference;
    mission("missionRouteTools").hidden = !mayEditReference;
    mission("missionAllowanceForm").hidden = true;
    mission("missionAllowanceTools").hidden = true;
    mission("missionCarRateForm").hidden = !mayEditReference;
    mission("missionCateringRateForm").hidden = !mayEditReference;
    document.querySelectorAll("[data-mission-tab]").forEach(button => button.addEventListener("click", () => {
        tab(button.dataset.missionTab);
        if (button.dataset.missionTab === "missionHistory") loadHistory().catch(error => message(error.message, true));
    }));
    mission("missionForm").addEventListener("input", markDirty);
    mission("missionForm").addEventListener("change", markDirty);
    mission("missionCarType").addEventListener("change", () => {
        const car = reference.car_rates.find(item => item.car_type === mission("missionCarType").value);
        mission("missionCarDaily").value = car?.daily_rwf ?? "";
        if (!car) mission("missionCarDays").value = "0";
        updateCarEstimate(); markDirty();
    });
    mission("missionCarDays").addEventListener("input", () => { updateCarEstimate(); markDirty(); });
    mission("missionCarCount").addEventListener("input", () => { updateCarEstimate(); markDirty(); });
    mission("missionCarRecalculate").addEventListener("click", () => preview().catch(error => message(error.message, true)));
    mission("missionCateringRatesLink").addEventListener("click", event => {
        event.preventDefault(); tab("missionCatering"); mission("missionCatering").scrollIntoView({behavior: "smooth"});
    });
    mission("missionCateringUseCurrent").addEventListener("click", () => {
        fillCateringPrices(); markDirty(); message("Current catering prices applied to this mission.");
    });
    for (const meal of ["Breakfast", "Lunch"]) {
        for (const field of ["People", "Days"]) mission(`mission${meal}${field}`).addEventListener("input", () => {
            updateCateringEstimate(); markDirty();
        });
    }
    mission("missionCateringRecalculate").addEventListener("click", () => preview().catch(error => message(error.message, true)));
    for (const name of ["departure_date", "return_date"]) {
        mission("missionForm").elements.namedItem(name).addEventListener("change", () => {
            captureSelected(); captureTeams(); updateDuration(); renderTeams(); renderSelected();
        });
    }
    document.addEventListener("click", event => {
        for (const picker of mission("missionTeamEditors").querySelectorAll("[data-team-picker][open]")) {
            if (!picker.contains(event.target)) picker.open = false;
        }
    });
    mission("missionAddTeam").addEventListener("click", () => {
        captureSelected(); captureTeams();
        while (teams.has(`team-${nextTeamNumber}`)) nextTeamNumber++;
        const key = `team-${nextTeamNumber}`;
        teams.set(key, {key, name: `Team ${nextTeamNumber}`, destination_name: "", districts: [], stops: []});
        nextTeamNumber++;
        renderTeams(); renderSelected(); markDirty();
    });
    mission("missionTeamEditors").addEventListener("input", event => {
        if (event.target.matches("[data-team-search]")) {
            filterDestinationOptions(event.target.closest("[data-team-key]"));
            return;
        }
        markDirty();
        const editor = event.target.closest("[data-team-key]");
        if (!editor) return;
        const assigned = [...editor.querySelectorAll('[data-stop-field="nights"]')]
            .reduce((sum, input) => sum + (Number(input.value) || 0), 0);
        for (const row of mission("missionParticipantRows").querySelectorAll("tr[data-staff-id]")) {
            if (row.querySelector('[data-field="team_key"]').value === editor.dataset.teamKey) {
                const extra = row.querySelector('[data-field="extra_night_district"]').value;
                row.cells[8].textContent = `${assigned + Number(Boolean(extra))} nights${extra ? ` (+1 ${extra})` : ""}`;
            }
        }
    });
    mission("missionTeamEditors").addEventListener("change", event => {
        captureSelected(); captureTeams();
        if (event.target.matches("[data-team-district]")) renderTeams();
        renderSelected();
    });
    mission("missionTeamEditors").addEventListener("toggle", event => {
        if (!event.target.matches("[data-team-picker]")) return;
        const editor = event.target.closest("[data-team-key]");
        const search = editor.querySelector("[data-team-search]");
        if (event.target.open) search.focus();
        else {
            search.value = "";
            filterDestinationOptions(editor);
        }
    }, true);
    mission("missionTeamEditors").addEventListener("keydown", event => {
        const picker = event.target.closest("[data-team-picker]");
        if (picker && event.key === "Escape") {
            picker.open = false;
            picker.querySelector("summary").focus();
        }
    });
    mission("missionTeamEditors").addEventListener("click", event => {
        const key = event.target.closest("[data-remove-team]")?.dataset.removeTeam;
        if (!key) return;
        captureSelected(); captureTeams();
        if ([...selected.values()].some(person => person.team_key === key)) {
            return message("Move this team's staff before removing it.", true);
        }
        teams.delete(key);
        renderTeams(); renderSelected(); markDirty(); message("");
    });
    mission("missionAddStaff").addEventListener("click", () => {
        captureSelected();
        const id = Number(mission("missionPickStaff").value);
        const staff = staffById(id);
        if (!staff) return message("Choose a staff member.", true);
        const teamKey = mission("missionPickTeam").value;
        if (!teams.has(teamKey)) return message("Choose a team.", true);
        selected.set(id, {staff_id: id, team_key: teamKey, departure_place: staff.workplace ||
            mission("missionForm").elements.namedItem("departure_place").value || "", daily_days: null,
            extra_nyarugenge_night: false, extra_night_district: "", overnight_stops: [], distance_km: null,
            transport_trips: 2, transport_district: teamDistricts(teamKey)[0] || "",
            transport_route_id: null, transport_legs: [{route_id: null, trips: 2}]});
        renderTeams(); renderSelected(); markDirty(); message(`${staff.name} added.`);
    });
    mission("missionParticipantRows").addEventListener("input", markDirty);
    mission("missionParticipantRows").addEventListener("change", markDirty);
    mission("missionParticipantRows").addEventListener("change", event => {
        if (event.target.dataset.legField || ["team_key", "extra_night_district"].includes(event.target.dataset.field)) {
            captureSelected(); renderTeams(); renderSelected();
        }
    });
    mission("missionParticipantRows").addEventListener("click", event => {
        const id = Number(event.target.closest("tr[data-staff-id]")?.dataset.staffId);
        if (!id) return;
        if (event.target.closest("[data-add-leg]")) {
            captureSelected();
            if (selected.get(id).transport_legs.length >= 12) return message("Use at most 12 roads per staff member.", true);
            selected.get(id).transport_legs.push({route_id: null, trips: 1});
            renderSelected(); markDirty(); return;
        }
        const removeLeg = event.target.closest("[data-remove-leg]");
        if (removeLeg) {
            captureSelected(); selected.get(id).transport_legs.splice(Number(removeLeg.dataset.removeLeg), 1);
            renderSelected(); markDirty(); return;
        }
        if (event.target.closest("[data-action]")?.dataset.action !== "remove-staff") return;
        captureSelected();
        selected.delete(id);
        renderTeams(); renderSelected(); markDirty();
    });
    mission("missionPreview").addEventListener("click", () => preview().catch(error => message(error.message, true)));
    mission("missionForm").addEventListener("submit", event => { event.preventDefault(); save().catch(error => message(error.message, true)); });
    mission("missionTcDownload").addEventListener("click", () => downloadTc().catch(error => message(error.message, true)));
    mission("missionTcBatchDownload").addEventListener("click", () => downloadTcsBatch().catch(error => message(error.message, true)));
    mission("missionTcCombinedDownload").addEventListener("click", () => downloadTcsCombined().catch(error => message(error.message, true)));
    mission("missionPackageDownload").addEventListener("click", () => downloadMissionPackage().catch(error => message(error.message, true)));
    mission("missionReviewButton").addEventListener("click", () => runReview(mission("missionTcBatchScope").value)
        .then(result => message(result.ready ? "Review passed. Downloads are ready for this selection." :
            "Correct the highlighted items and review again.", !result.ready))
        .catch(error => message(error.message, true)));
    mission("missionTcBatchScope").addEventListener("change", () => { reviewedScope = null; mission("missionReviewPanel").hidden = true; });
    mission("missionTcStaff").addEventListener("change", () => { reviewedScope = null; mission("missionReviewPanel").hidden = true; });
    mission("missionNew").addEventListener("click", newDraft);
    mission("missionRefresh").addEventListener("click", () => loadSaved().catch(error => message(error.message, true)));
    mission("missionHistoryScope").addEventListener("change", () => loadHistory().catch(error => message(error.message, true)));
    mission("missionHistoryRefresh").addEventListener("click", () => loadHistory().catch(error => message(error.message, true)));
    mission("missionSavedRows").addEventListener("click", event => {
        const id = Number(event.target.closest("[data-open-mission]")?.dataset.openMission);
        if (id) openSaved(id).catch(error => message(error.message, true));
        const historyId = Number(event.target.closest("[data-history-mission]")?.dataset.historyMission);
        if (historyId) {
            mission("missionHistoryScope").value = `mission:${historyId}`;
            tab("missionHistory"); loadHistory().catch(error => message(error.message, true));
        }
    });
    mission("missionStaffRows").addEventListener("click", event => {
        const deleteButton = event.target.closest("[data-delete-staff]");
        if (deleteButton) {
            const person = staffById(deleteButton.dataset.deleteStaff);
            if (!person) return;
            if (selected.has(person.staff_id)) { message("Remove this person from the current TC before deleting their staff record.", true); return; }
            if (!confirm(`Delete ${person.name} from the staff directory? Their saved transport fares will also be removed.`)) return;
            request(`/missions/staff/${person.staff_id}`, {method: "DELETE"})
                .then(async () => { await reloadReference(); message(`${person.name} deleted.`); })
                .catch(error => message(error.message, true));
            return;
        }
        const person = staffById(event.target.closest("[data-edit-staff]")?.dataset.editStaff);
        if (!person) return;
        mission("missionStaffId").value = person.staff_id;
        mission("missionStaffName").value = person.name;
        mission("missionStaffNationalId").value = person.national_id || "";
        mission("missionStaffPosition").value = person.position;
        mission("missionStaffBank").value = person.bank_account || "";
        mission("missionStaffLevel").value = person.level || "";
        mission("missionStaffWorkplace").value = person.workplace || "";
        mission("missionStaffForm").scrollIntoView({behavior: "smooth", block: "center"});
    });
    mission("missionStaffClear").addEventListener("click", () => { mission("missionStaffForm").reset(); mission("missionStaffId").value = ""; });
    mission("missionStaffExport").addEventListener("click", () => {
        request("/missions/staff/export").then(response => download(response, "mission_staff.csv"))
            .catch(error => message(error.message, true));
    });
    mission("missionStaffTemplate").addEventListener("click", () => {
        const content = "\ufeffstaff_id,name,national_id,position,bank_account,level,workplace\r\n";
        const url = URL.createObjectURL(new Blob([content], {type: "text/csv;charset=utf-8"}));
        const link = document.createElement("a");
        link.href = url; link.download = "mission_staff_template.csv"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    mission("missionStaffImport").addEventListener("click", async () => {
        const file = mission("missionStaffFile").files[0];
        if (!file) { message("Choose a staff CSV file to upload.", true); return; }
        if (file.size > 1_000_000) { message("Staff CSV must be smaller than 1 MB.", true); return; }
        try {
            const response = await request("/missions/staff/import", {method: "POST",
                headers: {"Content-Type": "text/csv; charset=utf-8"}, body: await file.arrayBuffer()});
            const result = await response.json();
            mission("missionStaffFile").value = "";
            await reloadReference(); markDirty();
            message(`Staff CSV uploaded: ${result.created} added, ${result.updated} updated.`);
        } catch (error) { message(error.message, true); }
    });
    mission("missionStaffForm").addEventListener("submit", async event => {
        event.preventDefault();
        try {
            const id = mission("missionStaffId").value;
            await request(id ? `/missions/staff/${id}` : "/missions/staff", {method: id ? "PUT" : "POST",
                headers: {"Content-Type": "application/json"}, body: JSON.stringify({name: mission("missionStaffName").value,
                    national_id: mission("missionStaffNationalId").value, position: mission("missionStaffPosition").value,
                    bank_account: mission("missionStaffBank").value, level: mission("missionStaffLevel").value || null,
                    workplace: mission("missionStaffWorkplace").value})});
            mission("missionStaffForm").reset(); mission("missionStaffId").value = "";
            await reloadReference(); markDirty(); message("Staff details saved.");
        } catch (error) { message(error.message, true); }
    });
    mission("missionFareRows").addEventListener("click", event => {
        const deleteButton = event.target.closest("[data-delete-route]");
        if (deleteButton) {
            const route = routeFor(deleteButton.dataset.deleteRoute);
            if (!route) return;
            if (!confirm(`Remove ${route.origin} – ${route.destination} from new TC selections? Saved TCs will keep their fare.`)) return;
            request(`/missions/routes/${route.route_id}`, {method: "DELETE"})
                .then(async () => { await reloadReference(); message("Transport route removed from new selections."); })
                .catch(error => message(error.message, true));
            return;
        }
        const route = routeFor(event.target.closest("[data-edit-route]")?.dataset.editRoute);
        if (!route) return;
        mission("missionRouteId").value = route.route_id;
        mission("missionRouteOrigin").value = route.origin;
        mission("missionRouteDestination").value = route.destination;
        mission("missionFareAmount").value = route.one_way_rwf;
        mission("missionFareForm").scrollIntoView({behavior: "smooth", block: "center"});
    });
    mission("missionRouteClear").addEventListener("click", () => {
        mission("missionFareForm").reset(); mission("missionRouteId").value = "";
    });
    mission("missionFareForm").addEventListener("submit", async event => {
        event.preventDefault();
        try {
            const id = mission("missionRouteId").value;
            await request(id ? `/missions/routes/${id}` : "/missions/routes", {method: id ? "PUT" : "POST",
                headers: {"Content-Type": "application/json"}, body: JSON.stringify({
                    origin: mission("missionRouteOrigin").value,
                    destination: mission("missionRouteDestination").value,
                    one_way_rwf: Number(mission("missionFareAmount").value)})});
            mission("missionFareForm").reset(); mission("missionRouteId").value = "";
            await reloadReference(); markDirty(); message("Transport route saved.");
        } catch (error) { message(error.message, true); }
    });
    mission("missionRouteExport").addEventListener("click", () => {
        request("/missions/routes/export").then(response => download(response, "mission_transport_routes.csv"))
            .catch(error => message(error.message, true));
    });
    mission("missionRouteTemplate").addEventListener("click", () => {
        const url = URL.createObjectURL(new Blob(["\ufeffroute_id,origin,destination,one_way_rwf\r\n"],
            {type: "text/csv;charset=utf-8"}));
        const link = document.createElement("a");
        link.href = url; link.download = "mission_transport_routes_template.csv"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    mission("missionRouteImport").addEventListener("click", async () => {
        const file = mission("missionRouteFile").files[0];
        if (!file) { message("Choose a routes CSV file to upload.", true); return; }
        if (file.size > 1_000_000) { message("Routes CSV must be smaller than 1 MB.", true); return; }
        try {
            const response = await request("/missions/routes/import", {method: "POST",
                headers: {"Content-Type": "text/csv; charset=utf-8"}, body: await file.arrayBuffer()});
            const result = await response.json();
            mission("missionRouteFile").value = "";
            await reloadReference(); markDirty();
            message(`Routes CSV uploaded: ${result.created} added, ${result.updated} updated.`);
        } catch (error) { message(error.message, true); }
    });
    function loadAllowance(level) {
        const rate = reference.allowances.find(item => item.level === level);
        if (!rate) return;
        mission("missionAllowanceLevel").value = rate.level;
        mission("missionAllowanceDaily").value = rate.daily_rwf;
        for (const zone of [1, 2, 3]) {
            const input = mission(`missionAllowanceZone${zone}`);
            input.value = rate[`zone${zone}_rwf`] ?? "";
            input.disabled = rate.zone1_rwf === null;
        }
    }
    mission("missionAllowanceLevel").addEventListener("change", event => loadAllowance(event.target.value));
    mission("missionAllowanceRows").addEventListener("click", event => {
        const level = event.target.closest("[data-edit-allowance]")?.dataset.editAllowance;
        if (!level) return;
        loadAllowance(level);
        mission("missionAllowanceForm").scrollIntoView({behavior: "smooth", block: "center"});
    });
    mission("missionAllowanceForm").addEventListener("submit", async event => {
        event.preventDefault();
        const level = mission("missionAllowanceLevel").value;
        if (!level) return message("Choose a job level.", true);
        try {
            const zone = number => mission(`missionAllowanceZone${number}`).disabled ? null :
                Number(mission(`missionAllowanceZone${number}`).value);
            await request("/missions/allowances", {method: "PUT", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({level, daily_rwf: Number(mission("missionAllowanceDaily").value),
                    zone1_rwf: zone(1), zone2_rwf: zone(2), zone3_rwf: zone(3)})});
            await reloadReference(); loadAllowance(level); markDirty(); message(`Allowance rate for ${level} updated.`);
        } catch (error) { message(error.message, true); }
    });
    mission("missionAllowanceExport").addEventListener("click", () => {
        request("/missions/allowances/export").then(response => download(response, "mission_allowances.csv"))
            .catch(error => message(error.message, true));
    });
    mission("missionAllowanceImport").addEventListener("click", async () => {
        const file = mission("missionAllowanceFile").files[0];
        if (!file) return message("Choose an allowance CSV file to upload.", true);
        if (file.size > 100_000) return message("Allowance CSV must be smaller than 100 KB.", true);
        try {
            const response = await request("/missions/allowances/import", {method: "POST",
                headers: {"Content-Type": "text/csv; charset=utf-8"}, body: await file.arrayBuffer()});
            const result = await response.json();
            mission("missionAllowanceFile").value = "";
            await reloadReference(); markDirty(); message(`${result.updated} allowance rate(s) updated.`);
        } catch (error) { message(error.message, true); }
    });
    mission("missionCarRateRows").addEventListener("click", event => {
        const deleteButton = event.target.closest("[data-delete-car]");
        if (deleteButton) {
            const car = reference.car_rates.find(item => item.car_id === Number(deleteButton.dataset.deleteCar));
            if (!car || !confirm(`Remove ${car.car_type} from new mission selections? Saved missions keep their rent.`)) return;
            request(`/missions/car-rates/${car.car_id}`, {method: "DELETE"})
                .then(async () => {
                    await reloadReference();
                    if (!activeMissionId && mission("missionCarType").value === car.car_type) {
                        mission("missionCarDays").value = "0"; fillCarChoices("", null); markDirty();
                    }
                    message(`${car.car_type} removed from new selections.`);
                }).catch(error => message(error.message, true));
            return;
        }
        const car = reference.car_rates.find(item => item.car_id === Number(event.target.closest("[data-edit-car]")?.dataset.editCar));
        if (!car) return;
        mission("missionCarRateId").value = car.car_id;
        mission("missionCarRateType").value = car.car_type;
        mission("missionCarRateAmount").value = car.daily_rwf;
        mission("missionCarRateForm").scrollIntoView({behavior: "smooth", block: "center"});
    });
    mission("missionCarRateClear").addEventListener("click", () => {
        mission("missionCarRateForm").reset(); mission("missionCarRateId").value = "";
    });
    mission("missionCarRateForm").addEventListener("submit", async event => {
        event.preventDefault();
        try {
            const id = mission("missionCarRateId").value;
            const carType = mission("missionCarRateType").value.trim();
            const dailyRent = Number(mission("missionCarRateAmount").value);
            await request(id ? `/missions/car-rates/${id}` : "/missions/car-rates", {method: id ? "PUT" : "POST",
                headers: {"Content-Type": "application/json"}, body: JSON.stringify({car_type: carType, daily_rwf: dailyRent})});
            mission("missionCarRateForm").reset(); mission("missionCarRateId").value = "";
            await reloadReference();
            if (!activeMissionId && mission("missionCarType").value === carType) {
                mission("missionCarDaily").value = dailyRent; updateCarEstimate(); markDirty();
            }
            message(`${carType} daily rent saved.`);
        } catch (error) { message(error.message, true); }
    });
    mission("missionCateringRateForm").addEventListener("submit", async event => {
        event.preventDefault();
        try {
            const prices = {
                breakfast_rwf: Number(mission("missionBreakfastPrice").value),
                lunch_rwf: Number(mission("missionLunchPrice").value)
            };
            await request("/missions/catering-rates", {method: "PUT",
                headers: {"Content-Type": "application/json"}, body: JSON.stringify(prices)});
            await reloadReference();
            if (!activeMissionId) { fillCateringPrices(); markDirty(); }
            message("Outside catering prices saved.");
        } catch (error) { message(error.message, true); }
    });
    try { await reloadReference(); await loadSaved(); }
    catch (error) { message(error.message, true); }
});
