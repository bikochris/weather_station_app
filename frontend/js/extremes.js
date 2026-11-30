let extremeRows = [];

function setExtremeMetric(id, value) {
    document.getElementById(id).textContent = Number(value || 0).toLocaleString();
}

function fillExtremeSelect(id, values, selected, labelFor = value => value) {
    const select = document.getElementById(id);
    select.replaceChildren(new Option(id === "extremeStation" ? "All stations" : id === "extremeElement" ? "All elements" : "All categories", ""));
    values.forEach(value => select.append(new Option(labelFor(value), typeof value === "string" ? value : value.value)));
    const choices = values.map(value => typeof value === "string" ? value : value.value);
    select.value = choices.includes(selected) ? selected : "";
}

function cell(row, value) {
    const target = row.insertCell();
    target.textContent = value == null || value === "" ? "-" : value;
    return target;
}

function formatValue(value) {
    return Number(value).toLocaleString(undefined, {maximumFractionDigits: 4});
}

function downloadExtremeCsv() {
    const header = ["Station code", "Station name", "District", "Station category", "Element ID", "Element", "Minimum", "Minimum recorded on", "Maximum", "Maximum recorded on", "Readings", "Data from", "Data to"];
    const escape = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const rows = extremeRows.map(item => [item.station_code, item.station_name, item.district, item.station_category,
        item.element_id, item.element_name, item.minimum, item.minimum_at, item.maximum, item.maximum_at,
        item.readings, item.first_at, item.last_at]
        .map(escape).join(","));
    const file = new Blob(["\ufeff" + [header.map(escape).join(","), ...rows].join("\r\n")], {type: "text/csv;charset=utf-8"});
    const link = document.createElement("a"); link.href = URL.createObjectURL(file);
    link.download = "station-extremes.csv"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function renderOverallExtremes(items) {
    const body = document.getElementById("overallExtremeRows");
    body.replaceChildren();
    if (!items.length) {
        const row = body.insertRow();
        cell(row, "No uploaded numeric observations match these filters.").colSpan = 9;
        return;
    }
    items.forEach(item => {
        const row = body.insertRow();
        cell(row, `${item.element_id} - ${item.element_name}`);
        cell(row, formatValue(item.minimum));
        cell(row, `${item.minimum_station_code} - ${item.minimum_station_name}`);
        cell(row, item.minimum_at);
        cell(row, formatValue(item.maximum));
        cell(row, `${item.maximum_station_code} - ${item.maximum_station_name}`);
        cell(row, item.maximum_at);
        cell(row, Number(item.stations).toLocaleString());
        cell(row, Number(item.readings).toLocaleString());
    });
}

function renderExtremes(result, previous = {}) {
    fillExtremeSelect("extremeCategory", result.station_categories || [], previous.category);
    fillExtremeSelect("extremeStation", (result.stations || []).map(station => ({
        value: station.station_code, label: `${station.station_code} - ${station.station_name}`,
    })), previous.station, item => item.label);
    fillExtremeSelect("extremeElement", (result.elements || []).map(element => ({
        value: element.element_id, label: `${element.element_id} - ${element.element_name}`,
    })), previous.element, item => item.label);
    setExtremeMetric("extremeStationMetric", result.summary.stations);
    setExtremeMetric("extremeElementMetric", result.summary.elements);
    setExtremeMetric("extremeEntryMetric", result.summary.entries);
    setExtremeMetric("extremeReadingMetric", result.summary.readings);
    renderOverallExtremes(result.overall_extremes || []);
    const body = document.getElementById("extremeRows"); body.replaceChildren();
    extremeRows = result.items;
    if (!extremeRows.length) {
        const row = body.insertRow(); cell(row, "No uploaded numeric observations match these filters.").colSpan = 11;
        return;
    }
    extremeRows.forEach(item => {
        const row = body.insertRow();
        cell(row, `${item.station_code} - ${item.station_name}`); cell(row, item.district);
        cell(row, item.station_category); cell(row, `${item.element_id} - ${item.element_name}`);
        cell(row, formatValue(item.minimum)); cell(row, item.minimum_at);
        cell(row, formatValue(item.maximum)); cell(row, item.maximum_at);
        cell(row, Number(item.readings).toLocaleString()); cell(row, item.first_at); cell(row, item.last_at);
    });
}

async function loadExtremes() {
    const previous = {
        category: document.getElementById("extremeCategory").value,
        station: document.getElementById("extremeStation").value,
        element: document.getElementById("extremeElement").value,
    };
    const params = new URLSearchParams();
    if (previous.category) params.set("station_categories", previous.category);
    if (previous.station) params.set("station_code", previous.station);
    if (previous.element) params.set("element_id", previous.element);
    const start = document.getElementById("extremeStart").value;
    const end = document.getElementById("extremeEnd").value;
    if (start) params.set("start", start); if (end) params.set("end", end);
    const message = document.getElementById("extremeMessage");
    try {
        const response = await apiFetch(`/observation-analysis/extremes?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load station extremes"));
        const result = await response.json();
        renderExtremes(result, previous);
        setMessage(message, (result.warnings || []).join(" "), result.warnings?.length ? "error" : "");
    } catch (error) {
        const overall = document.getElementById("overallExtremeRows"); overall.replaceChildren();
        const overallRow = overall.insertRow(); cell(overallRow, error.message).colSpan = 9;
        const body = document.getElementById("extremeRows"); body.replaceChildren();
        const row = body.insertRow(); cell(row, error.message).colSpan = 11;
        setMessage(message, error.message, "error");
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    document.getElementById("applyExtremeFilters").addEventListener("click", loadExtremes);
    document.getElementById("downloadExtremes").addEventListener("click", downloadExtremeCsv);
    document.getElementById("extremeCategory").addEventListener("change", () => {
        document.getElementById("extremeStation").value = "";
        loadExtremes();
    });
    document.getElementById("extremeStation").addEventListener("change", loadExtremes);
    document.getElementById("extremeElement").addEventListener("change", loadExtremes);
    await loadExtremes();
});
