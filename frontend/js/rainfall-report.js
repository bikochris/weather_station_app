const rainfall = id => document.getElementById(id);
let rainfallReports = [];
let appliedRainfallParams = null;
let rainfallFilterOptions = [];

function rainfallMessage(id, message, error = false) {
    const target = rainfall(id);
    target.textContent = message;
    target.dataset.error = String(error);
}

function localToday() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function rainfallCell(row, value) {
    const cell = document.createElement("td");
    cell.textContent = value == null ? "" : String(value);
    row.append(cell);
}

function setRainfallOptions(id, label, options, valueForOption, textForOption) {
    const select = rainfall(id);
    const previous = select.value;
    select.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = label;
    select.append(all);
    options.forEach(item => {
        const option = document.createElement("option");
        option.value = valueForOption(item);
        option.textContent = textForOption(item);
        select.append(option);
    });
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

async function loadRainfallFilterOptions() {
    const response = await apiFetch("/rainfall-reports/filter-options");
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load rainfall filter options"));
    rainfallFilterOptions = (await response.json()).items || [];
    const unique = (items, key) => [...new Set(items.map(key).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    setRainfallOptions("rainfallStationFilter", "All stations", rainfallFilterOptions,
        item => item.station_key, item => `${item.station_name} — ${item.district} (${item.station_category})`);
    setRainfallOptions("rainfallDistrictFilter", "All districts", unique(rainfallFilterOptions, item => item.district),
        item => item, item => item);
    setRainfallOptions("rainfallStationCategoryFilter", "All categories", unique(rainfallFilterOptions, item => item.station_category),
        item => item, item => item);
}

function clearRainfallHeatmap(message) {
    window.clearAccumulatedRainfallMap?.();
    rainfall("rainfallHeatmapMeta").textContent = message;
    const container = rainfall("rainfallHeatmap");
    container.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "rainfall-heatmap-empty";
    empty.textContent = message;
    container.append(empty);
}

function rainfallNumber(value) {
    return Number(value).toLocaleString(undefined, {maximumFractionDigits: 2});
}

async function renderRainfallHeatmap(items, fromDate, toDate, districts = []) {
    const points = items.filter(item => Number.isFinite(Number(item.latitude)) && Number.isFinite(Number(item.longitude)) && Number.isFinite(Number(item.rainfall_mm)));
    if (!points.length) {
        clearRainfallHeatmap(items.length ? "The selected stations do not have coordinates for the heatmap." : "No station totals match the applied filters.");
        return;
    }
    const values = points.map(item => Number(item.rainfall_mm));
    const lowest = Math.min(...values);
    const highest = Math.max(...values);
    rainfall("rainfallHeatmapMeta").textContent = `${points.length} filtered station${points.length === 1 ? "" : "s"} · accumulated rainfall from ${rainfallNumber(lowest)} mm to ${rainfallNumber(highest)} mm. Select a station marker to see its details.`;
    const container = rainfall("rainfallHeatmap");
    if (typeof window.renderAccumulatedRainfallMap !== "function") {
        clearRainfallHeatmap("The Rwanda map is unavailable. Refresh the page and try again.");
        return;
    }
    await window.renderAccumulatedRainfallMap(container, points, `${fromDate} to ${toDate}`, districts);
}

async function loadRainfallReports() {
    const response = await apiFetch("/rainfall-reports");
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load rainfall reports"));
    rainfallReports = (await response.json()).items || [];
    const body = rainfall("rainfallUploadRows");
    body.replaceChildren();
    if (!rainfallReports.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 5;
        cell.textContent = "No reports uploaded.";
        row.append(cell);
        body.append(row);
        return;
    }
    rainfallReports.forEach(report => {
        const row = document.createElement("tr");
        [report.report_date, report.filename, report.station_count,
            report.uploaded_by_username || "", report.uploaded_at || ""].forEach(value => rainfallCell(row, value));
        body.append(row);
    });
    if (!rainfall("rainfallFrom").value) rainfall("rainfallFrom").value = rainfallReports.at(-1).report_date;
    if (!rainfall("rainfallTo").value) rainfall("rainfallTo").value = rainfallReports[0].report_date;
}

function buildRainfallParams() {
    const start = rainfall("rainfallFrom").value;
    const end = rainfall("rainfallTo").value;
    if (!start || !end || start > end) throw new Error("Choose a valid date range.");
    const comparison = rainfall("rainfallComparison").value;
    const threshold = rainfall("rainfallThreshold").value;
    if (comparison !== "all" && (threshold === "" || Number(threshold) < 0)) {
        throw new Error("Enter a non-negative rainfall threshold.");
    }
    const params = new URLSearchParams({from_date: start, to_date: end, comparison,
        station_keys: rainfall("rainfallStationFilter").value,
        districts: rainfall("rainfallDistrictFilter").value,
        station_categories: rainfall("rainfallStationCategoryFilter").value});
    if (comparison !== "all") params.set("threshold_mm", threshold);
    return params;
}

async function applyRainfallFilters() {
    appliedRainfallParams = null;
    rainfall("rainfallDownloadXlsx").disabled = true;
    rainfall("rainfallDownloadCsv").disabled = true;
    rainfallMessage("rainfallResultMessage", "Loading station totals...");
    clearRainfallHeatmap("Loading the rainfall heatmap for the applied filters...");
    try {
        const params = buildRainfallParams();
        const response = await apiFetch(`/rainfall-reports/accumulation?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to calculate rainfall"));
        const data = await response.json();
        const body = rainfall("rainfallResultRows");
        body.replaceChildren();
        if (!data.items.length) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 6;
            cell.textContent = "No stations match this range and filter.";
            row.append(cell);
            body.append(row);
        }
        data.items.forEach(item => {
            const row = document.createElement("tr");
            [item.station_name, item.district, item.station_category, item.rainfall_mm, item.days_reported,
                item.days_in_range].forEach(value => rainfallCell(row, value));
            body.append(row);
        });
        rainfall("rainfallStationCount").textContent = `${data.items.length} station${data.items.length === 1 ? "" : "s"}`;
        rainfall("rainfallReportDays").textContent = `${data.report_days} report day${data.report_days === 1 ? "" : "s"}`;
        rainfall("rainfallRangeLabel").textContent = `${data.from_date} to ${data.to_date}`;
        const selectedDistricts = rainfall("rainfallDistrictFilter").value.split(",").filter(Boolean);
        await renderRainfallHeatmap(data.items, data.from_date, data.to_date, selectedDistricts);
        rainfallMessage("rainfallResultMessage", "");
        appliedRainfallParams = params;
        rainfall("rainfallDownloadXlsx").disabled = false;
        rainfall("rainfallDownloadCsv").disabled = false;
    } catch (error) {
        rainfallMessage("rainfallResultMessage", error.message, true);
    }
}

async function downloadRainfall(fileFormat) {
    if (!appliedRainfallParams) return;
    const params = new URLSearchParams(appliedRainfallParams);
    params.set("file_format", fileFormat);
    try {
        const response = await apiFetch(`/rainfall-reports/export?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to download rainfall"));
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = `rainfall_${params.get("from_date")}_${params.get("to_date")}.${fileFormat}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
        rainfallMessage("rainfallResultMessage", error.message, true);
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    rainfall("rainfallUploadSection").hidden = READ_ONLY_ALL_ROLES.has(currentUser?.department);
    rainfall("rainfallReportDate").value = localToday();
    rainfall("rainfallComparison").addEventListener("change", () => {
        rainfall("rainfallThreshold").disabled = rainfall("rainfallComparison").value === "all";
    });
    const markRainfallFiltersChanged = () => {
        rainfall("rainfallDownloadXlsx").disabled = true;
        rainfall("rainfallDownloadCsv").disabled = true;
        appliedRainfallParams = null;
        clearRainfallHeatmap("Filters changed. Apply filters to update the heatmap.");
    };
    rainfall("rainfallFilters").addEventListener("input", markRainfallFiltersChanged);
    rainfall("rainfallFilters").addEventListener("change", markRainfallFiltersChanged);
    rainfall("rainfallFilters").addEventListener("submit", event => {
        event.preventDefault();
        applyRainfallFilters();
    });
    rainfall("rainfallDownloadXlsx").addEventListener("click", () => downloadRainfall("xlsx"));
    rainfall("rainfallDownloadCsv").addEventListener("click", () => downloadRainfall("csv"));
    rainfall("rainfallUploadForm").addEventListener("submit", async event => {
        event.preventDefault();
        const file = rainfall("rainfallReportFile").files[0];
        const reportDate = rainfall("rainfallReportDate").value;
        if (!file || !reportDate) return;
        if (file.size > 5 * 1024 * 1024) {
            rainfallMessage("rainfallUploadMessage", "Choose an XLSX workbook up to 5 MB.", true);
            return;
        }
        const existing = rainfallReports.some(report => report.report_date === reportDate);
        if (existing && !confirm(`Replace the rainfall report for ${reportDate}?`)) return;
        const button = rainfall("rainfallUploadButton");
        button.disabled = true;
        rainfallMessage("rainfallUploadMessage", "Uploading report...");
        try {
            const params = new URLSearchParams({report_date: reportDate, filename: file.name});
            const response = await apiFetch(`/rainfall-reports?${params}`, {
                method: "POST", body: file, requiresEditReason: existing
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to upload rainfall report"));
            const result = await response.json();
            rainfallMessage("rainfallUploadMessage", `${result.stations} station readings saved for ${result.report_date}.`);
            rainfall("rainfallReportFile").value = "";
            await loadRainfallReports();
            await loadRainfallFilterOptions();
            if (reportDate < rainfall("rainfallFrom").value) rainfall("rainfallFrom").value = reportDate;
            if (reportDate > rainfall("rainfallTo").value) rainfall("rainfallTo").value = reportDate;
            await applyRainfallFilters();
        } catch (error) {
            rainfallMessage("rainfallUploadMessage", error.message, true);
        } finally {
            button.disabled = false;
        }
    });
    try {
        await loadRainfallReports();
        await loadRainfallFilterOptions();
        if (rainfallReports.length) await applyRainfallFilters();
    } catch (error) {
        rainfallMessage("rainfallResultMessage", error.message, true);
    }
});
