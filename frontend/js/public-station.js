const publicStationId = Number(new URLSearchParams(location.search).get("station"));
const publicApi = window.WEATHER_API_URL || location.origin;
const stationForm = document.getElementById("stationGateForm");
const stationInput = document.getElementById("stationCode");
const stationMessage = document.getElementById("gateMessage");

function stationText(value) {
    return value === null || value === undefined || value === "" ? "-" : String(value);
}

function stationDate(value) {
    return value ? String(value).replace("T", " ").slice(0, 16) : "-";
}

function addFact(parent, label, value) {
    const group = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = stationText(value);
    group.append(term, description);
    parent.append(group);
}

function renderTable(id, items, columns, emptyMessage) {
    const target = document.getElementById(id);
    target.replaceChildren();
    if (!items.length) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = emptyMessage;
        target.append(empty);
        return;
    }
    const scroll = document.createElement("div");
    scroll.className = "table-scroll";
    const table = document.createElement("table");
    table.className = "report-table";
    const header = document.createElement("thead");
    const headerRow = document.createElement("tr");
    columns.forEach(([label]) => {
        const cell = document.createElement("th");
        cell.textContent = label;
        headerRow.append(cell);
    });
    header.append(headerRow);
    const body = document.createElement("tbody");
    items.forEach(item => {
        const row = document.createElement("tr");
        columns.forEach(([, read]) => {
            const cell = document.createElement("td");
            cell.textContent = stationText(read(item));
            row.append(cell);
        });
        body.append(row);
    });
    table.append(header, body);
    scroll.append(table);
    target.append(scroll);
}

async function loadPublicPhotos(stationCode, photos) {
    const target = document.getElementById("stationPhotoGrid");
    target.replaceChildren();
    if (!photos.length) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = "No station photos recorded.";
        target.append(empty);
        return;
    }
    for (const photo of photos) {
        const response = await fetch(`${publicApi}/public/stations/${publicStationId}/photos/${encodeURIComponent(photo.photo_view)}`, {
            method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({station_code: stationCode}), cache: "no-store"
        });
        if (!response.ok) continue;
        const url = URL.createObjectURL(await response.blob());
        const figure = document.createElement("figure");
        const image = document.createElement("img");
        const label = photo.photo_view === "inside_box" ? "Inside box" : "Station";
        image.src = url;
        image.alt = `${label} view of the station`;
        image.addEventListener("load", () => URL.revokeObjectURL(url), {once: true});
        const caption = document.createElement("figcaption");
        caption.textContent = label;
        figure.append(image, caption);
        target.append(figure);
    }
}

function renderStationMap(station) {
    const latitude = Number(station.latitude);
    const longitude = Number(station.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const map = L.map("stationMap", {scrollWheelZoom: false}).setView([latitude, longitude], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);
    L.circleMarker([latitude, longitude], {radius: 9, color: "#fff", weight: 3,
        fillColor: "#117e79", fillOpacity: 1}).addTo(map).bindPopup(station.station_name);
    requestAnimationFrame(() => map.invalidateSize());
}

function renderStationReport(data) {
    const station = data.station;
    document.title = `${station.station_name} | Weather Stations Management System`;
    document.getElementById("stationName").textContent = station.station_name;
    document.getElementById("stationSubtitle").textContent = `${station.station_code} · ${station.station_category || "Unclassified"}`;
    document.getElementById("stationStatus").textContent = station.status || "Status not recorded";
    const latest = data.availability[0];
    const highlights = document.getElementById("stationHighlights");
    addFact(highlights, "District", station.district);
    addFact(highlights, "Elevation", station.altitude == null ? null : `${station.altitude} m`);
    addFact(highlights, "Uploaded readings", data.observations.reduce((sum, row) => sum + row.readings, 0).toLocaleString());
    addFact(highlights, "Latest availability", latest?.overall_percent == null ? null : `${latest.overall_percent}%`);
    const facts = document.getElementById("stationFacts");
    [["Station ID", station.station_code], ["Category", station.station_category],
        ["Status", station.status], ["Province", station.province], ["District", station.district],
        ["Sector", station.sector], ["Latitude", station.latitude], ["Longitude", station.longitude],
        ["Altitude (m)", station.altitude]].forEach(([label, value]) => addFact(facts, label, value));
    if (data.colocated.length) {
        document.getElementById("colocatedStations").textContent = `Other stations at this site: ${data.colocated.map(row => row.station_name).join(", ")}`;
    }
    renderStationMap(station);
    loadPublicPhotos(station.station_code, data.photos).catch(() => {
        document.getElementById("stationPhotoGrid").textContent = "Station photos are temporarily unavailable.";
    });
    renderTable("stationObservations", data.observations, [
        ["Element", row => row.element_id], ["Readings", row => row.readings],
        ["First", row => stationDate(row.first_at)], ["Latest", row => stationDate(row.latest_at)],
        ["Latest value", row => row.latest_value]
    ], "No indexed observations recorded.");
    renderTable("stationAvailability", data.availability, [
        ["Month", row => stationDate(row.report_month).slice(0, 7)],
        ["Available", row => Number(row.daily_available || 0) + Number(row.hourly_available || 0)],
        ["Expected", row => Number(row.daily_expected || 0) + Number(row.hourly_expected || 0)],
        ["Availability", row => `${row.overall_percent}%`]
    ], "No data availability results recorded.");
    renderTable("stationPerformance", data.performance, [
        ["Month", row => stationDate(row.report_month).slice(0, 7)], ["Score (%)", row => row.score]
    ], "No monthly performance records.");
    renderTable("stationInstruments", data.instruments, [
        ["Instrument", row => row.instrument_name], ["Model", row => row.model], ["Status", row => row.status],
        ["Installed", row => stationDate(row.installation_date)],
        ["Calibration due", row => stationDate(row.recommended_calibration_date)],
        ["Replacement due", row => stationDate(row.recommended_replacement_date)]
    ], "No installed instruments recorded.");
    renderTable("stationMaintenance", data.maintenance, [
        ["Date", row => stationDate(row.maintenance_date)], ["Issue", row => row.issue],
        ["Work done", row => row.activity_done], ["Recommendations", row => row.recommendations]
    ], "No maintenance records recorded.");
    renderTable("stationInspections", data.inspections, [
        ["Date", row => stationDate(row.inspection_date)], ["Finding", row => row.finding],
        ["Stage", row => row.workflow_stage], ["Status", row => row.status]
    ], "No inspections recorded.");
    renderTable("stationQuality", data.quality, [
        ["Reported", row => stationDate(row.reported_at)], ["Issue", row => row.issue],
        ["Status", row => row.status], ["Resolution", row => row.resolution]
    ], "No data quality issues recorded.");
    const people = document.getElementById("stationPeopleSummary");
    addFact(people, "Site contacts", data.people.site_contacts);
    addFact(people, "Station volunteers", data.people.volunteers);
    addFact(people, "Visits", data.people.visits);
    addFact(people, "Visitors", data.people.visitors);
    document.getElementById("stationGate").hidden = true;
    document.getElementById("stationReport").hidden = false;
    scrollTo(0, 0);
}

stationForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!Number.isInteger(publicStationId) || publicStationId <= 0) {
        stationMessage.textContent = "This station QR code is invalid.";
        return;
    }
    const button = stationForm.querySelector("button");
    button.disabled = true;
    stationMessage.textContent = "";
    try {
        const response = await fetch(`${publicApi}/public/stations/${publicStationId}/profile`, {
            method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({station_code: stationInput.value.trim()}), cache: "no-store"
        });
        if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            throw new Error(result.detail || "Unable to open this station.");
        }
        renderStationReport(await response.json());
    } catch (error) {
        stationMessage.textContent = error.message;
    } finally {
        button.disabled = false;
    }
});
