let reportingRecords = [];
let canManageReporting = false;
let reportingHistoryPage = 1;
let reportingHistorySortBy = "changed_at";
let reportingHistorySortOrder = "desc";
let openReportingMonth = null;
let uploadedReportingByMonth = new Map();

function renderReportingChange(item, cell, expanded = false) {
    const before = item.before_data || {};
    const after = item.after_data || {};
    const keys = historyVisibleKeys(before, after);
    const changed = keys.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    const details = document.createElement("details");
    details.open = expanded;
    const summary = document.createElement("summary");
    summary.textContent = `${changed.length} changed field${changed.length === 1 ? "" : "s"} · full saved row`;
    details.append(summary);
    const mainTable = document.getElementById("reportingTable").closest("table");
    const sample = mainTable.querySelector(".reporting-record-row");
    const columns = historyColumnsForTable(mainTable, "reporting_status",
        sample?.cells.length || (canManageReporting ? 13 : 12));
    renderRecordHistoryTable(details, [item], "reporting_status", columns);
    cell.append(details);
}

async function downloadReportingHistory(month = "") {
    const params = new URLSearchParams();
    if (month) params.set("report_month", month);
    const response = await apiFetch(`/reporting-status/history/export?${params}`);
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to export reporting history"));
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = `reporting-edit-history${month ? `-${month}` : ""}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadInlineReportingHistory(detailRow, month, page = 1) {
    const content = detailRow.querySelector(".reporting-history-content");
    if (page === 1) content.textContent = "Loading changes...";
    try {
        const params = new URLSearchParams({
            report_month: month, page: String(page), page_size: "100",
            sort_by: "changed_at", sort_order: "desc"
        });
        const response = await apiFetch(`/reporting-status/history?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load change history"));
        const result = await response.json();
        if (!detailRow.isConnected || detailRow.hidden) return;
        if (page === 1) content.replaceChildren();
        const previousMore = content.querySelector(".reporting-history-more");
        if (previousMore) previousMore.remove();
        if (!result.items.length && page === 1) {
            content.textContent = "No changes recorded for this month yet.";
            return;
        }
        if (page === 1) {
            const count = document.createElement("p");
            count.className = "reporting-history-count";
            count.textContent = `${result.total} recorded change${result.total === 1 ? "" : "s"}`;
            const download = document.createElement("button");
            download.type = "button";
            download.className = "secondary-button record-history-download";
            download.textContent = "Download history CSV";
            download.onclick = async () => {
                try { await downloadReportingHistory(month); }
                catch (error) { window.alert(error.message); }
            };
            content.append(count, download);
        }
        const mainTable = document.getElementById("reportingTable").closest("table");
        const sample = mainTable.querySelector(".reporting-record-row");
        const columns = historyColumnsForTable(mainTable, "reporting_status",
            sample?.cells.length || (canManageReporting ? 13 : 12));
        renderRecordHistoryTable(content, result.items, "reporting_status", columns);
        if (page * result.page_size < result.total) {
            const more = document.createElement("button");
            more.type = "button";
            more.className = "secondary-button reporting-history-more";
            more.textContent = "Show more changes";
            more.addEventListener("click", () => loadInlineReportingHistory(detailRow, month, page + 1));
            content.append(more);
        }
    } catch (error) {
        if (detailRow.isConnected) content.textContent = error.message;
    }
}

function toggleReportingHistory(row, detailRow, month, button) {
    const opening = detailRow.hidden;
    document.querySelectorAll("#reportingTable .reporting-history-detail:not([hidden])").forEach(other => {
        other.hidden = true;
        other.previousElementSibling?.querySelector(".reporting-row-toggle")?.setAttribute("aria-expanded", "false");
    });
    detailRow.hidden = !opening;
    button.setAttribute("aria-expanded", String(opening));
    openReportingMonth = opening ? month : null;
    if (opening) loadInlineReportingHistory(detailRow, month);
}

async function loadReportingHistory() {
    const body = document.getElementById("reportingHistoryRows");
    const params = new URLSearchParams({
        page: String(reportingHistoryPage), page_size: "25",
        sort_by: reportingHistorySortBy, sort_order: reportingHistorySortOrder
    });
    const month = document.getElementById("reportingHistoryMonth").value;
    if (month) params.set("report_month", month);
    try {
        const response = await apiFetch(`/reporting-status/history?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load change history"));
        const result = await response.json();
        body.replaceChildren();
        if (!result.items.length) showTableMessage(body, 5, "No reporting changes found.");
        result.items.forEach(item => {
            const row = body.insertRow();
            appendCell(row, new Date(item.changed_at).toLocaleString());
            appendCell(row, item.report_month);
            appendCell(row, item.action);
            appendCell(row, item.changed_by_username);
            renderReportingChange(item, row.insertCell());
        });
        const start = result.total ? (result.page - 1) * result.page_size + 1 : 0;
        const end = Math.min(result.page * result.page_size, result.total);
        document.getElementById("reportingHistoryCount").textContent = `${start}-${end} of ${result.total}`;
        document.getElementById("reportingHistoryPage").textContent = `Page ${result.page}`;
        document.getElementById("reportingHistoryPrevious").disabled = result.page <= 1;
        document.getElementById("reportingHistoryNext").disabled = end >= result.total;
    } catch (error) {
        showTableMessage(body, 5, error.message);
    }
}

function renderReportingChart(items) {
    const chart = document.getElementById("reportingChart");
    chart.replaceChildren();
    const entries = items.slice(0, 12).reverse()
        .filter(item => item.reporting_percent != null)
        .map(item => ({month: item.report_month, value: item.reporting_percent}));
    if (!entries.length) {
        chart.textContent = "No reporting percentage is available yet.";
        return;
    }
    const chartType = document.getElementById("reportingChartType")?.value || "columns";
    const maximum = 100;
    chart.className = `reporting-chart reporting-chart-${chartType}`;
    if (chartType === "horizontal") {
        chart.classList.add("horizontal-chart");
        entries.forEach(({month, value}) => {
            const row = document.createElement("div"); row.className = "horizontal-bar-row";
            const label = document.createElement("span"); label.textContent = month;
            const track = document.createElement("div"); track.className = "horizontal-bar-track";
            const bar = document.createElement("div"); bar.className = "horizontal-bar-fill";
            bar.style.width = `${value}%`; bar.title = `${month}: ${value}%`;
            track.append(bar);
            const percentage = document.createElement("strong"); percentage.textContent = `${value}%`;
            row.append(label, track, percentage); chart.append(row);
        });
        return;
    }
    if (chartType === "columns") {
        const columns = document.createElement("div"); columns.className = "data-column-chart";
        entries.forEach(({month, value}) => {
            const column = document.createElement("div"); column.className = "data-column";
            const percentage = document.createElement("strong"); percentage.textContent = `${value}%`;
            const track = document.createElement("div"); track.className = "data-column-track";
            const bar = document.createElement("div"); bar.className = "data-column-fill";
            bar.style.height = `${Math.max(2, value * 100 / maximum)}%`;
            bar.title = `${month}: ${value}%`; track.append(bar);
            const label = document.createElement("span"); label.textContent = month;
            column.append(percentage, track, label); columns.append(column);
        });
        chart.append(columns);
        return;
    }
    renderReportingTrendChart(chart, entries, chartType);
}

function renderReportingTrendChart(chart, entries, chartType) {
    const width = Math.max(480, entries.length * 125);
    const height = 260;
    const padding = {top: 22, right: 20, bottom: 28, left: 20};
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    const points = entries.map((entry, index) => ({
        ...entry,
        x: padding.left + (entries.length === 1 ? plotWidth / 2 : index * plotWidth / (entries.length - 1)),
        y: padding.top + plotHeight - entry.value / 100 * plotHeight,
    }));
    const trend = document.createElement("div"); trend.className = "data-trend-chart";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "data-trend-svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${chartType === "area" ? "Area" : "Line"} chart of reporting percentages`);
    [25, 50, 75, 100].forEach(value => {
        const grid = document.createElementNS("http://www.w3.org/2000/svg", "line");
        const y = padding.top + plotHeight - value / 100 * plotHeight;
        grid.setAttribute("x1", padding.left); grid.setAttribute("x2", width - padding.right);
        grid.setAttribute("y1", y); grid.setAttribute("y2", y); grid.setAttribute("class", "data-trend-grid");
        svg.append(grid);
    });
    const pointList = points.map(point => `${point.x},${point.y}`).join(" ");
    if (chartType === "area") {
        const area = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
        area.setAttribute("points", `${padding.left},${padding.top + plotHeight} ${pointList} ${width - padding.right},${padding.top + plotHeight}`);
        area.setAttribute("class", "data-trend-area"); svg.append(area);
    }
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("points", pointList); line.setAttribute("class", "data-trend-line"); svg.append(line);
    points.forEach(point => {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", point.x); circle.setAttribute("cy", point.y); circle.setAttribute("r", "4");
        circle.setAttribute("class", "data-trend-point");
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = `${point.month}: ${point.value}%`;
        circle.append(title); svg.append(circle);
    });
    const labels = document.createElement("div"); labels.className = "data-trend-labels";
    points.forEach(point => {
        const label = document.createElement("span"); label.textContent = `${point.month} · ${point.value}%`;
        labels.append(label);
    });
    trend.append(svg, labels); chart.append(trend);
}

function resetReportingForm() {
    document.getElementById("reportingForm").reset();
    document.getElementById("reportingMonth").value = new Date().toISOString().slice(0, 7);
    updateReportedStationsPreview();
    document.getElementById("saveReporting").textContent = "Save monthly status";
    document.getElementById("cancelReportingEdit").hidden = true;
}

function updateReportedStationsPreview() {
    const month = document.getElementById("reportingMonth").value;
    const uploaded = uploadedReportingByMonth.get(month);
    document.getElementById("reportedStations").textContent = String(uploaded?.reported_stations || 0);
    document.getElementById("reportedStationHelp").textContent = uploaded
        ? "Unique stations with at least one uploaded reading"
        : "No uploaded observations for this month yet";
}

function editReportingRecord(reportMonth) {
    const item = reportingRecords.find((record) => record.report_month === reportMonth);
    if (!item) return;
    document.getElementById("reportingMonth").value = item.report_month;
    updateReportedStationsPreview();
    document.getElementById("reportingNotes").value = item.notes || "";
    document.getElementById("nonReportedFile").value = "";
    document.getElementById("saveReporting").textContent = "Save changes";
    document.getElementById("cancelReportingEdit").hidden = false;
    revealPagePanel(document.getElementById("reportingEditor"), {behavior: "smooth"});
}

async function deleteReportingRecord(id) {
    if (!window.confirm("Delete this reporting record and its uploaded station list?")) return;
    const response = await apiFetch(`/reporting-status/${id}`, {method: "DELETE"});
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to delete reporting status"));
        return;
    }
    resetReportingForm();
    await loadReportingStatus();
}

async function downloadNonReportedFile(file) {
    const response = await apiFetch(`/reporting-status/non-reported-file/${file.file_id}`);
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to download station list"));
        return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = file.original_filename;
    link.click();
    URL.revokeObjectURL(link.href);
}

function refreshReportingDetailMonths() {
    const select = document.getElementById("reportingDetailMonth");
    const selectedMonth = select.value;
    const months = [...new Set([
        ...reportingRecords.map(item => item.report_month),
        ...uploadedReportingByMonth.keys(),
    ])].sort().reverse();
    select.replaceChildren();
    if (!months.length) {
        const option = new Option("No uploaded reporting months", "");
        option.disabled = true;
        option.selected = true;
        select.append(option);
        return;
    }
    months.forEach(month => select.append(new Option(month, month)));
    select.value = months.includes(selectedMonth) ? selectedMonth : months[0];
}

function refreshReportingDetailCategories(categories) {
    const select = document.getElementById("reportingDetailCategory");
    const selectedCategory = select.value;
    select.replaceChildren(new Option("All categories", ""));
    categories.forEach(category => select.append(new Option(category, category)));
    select.value = categories.includes(selectedCategory) ? selectedCategory : "";
}

function renderReportingStationDetails(result) {
    setMetric("reportingDetailReported", result.summary.reported);
    setMetric("reportingDetailNonReported", result.summary.non_reported);
    setMetric("reportingDetailMaintenance", result.summary.under_maintenance);
    setMetric("reportingDetailSuspended", result.summary.suspended);
    refreshReportingDetailCategories(result.categories || []);
    const table = document.getElementById("reportingDetailTable");
    table.replaceChildren();
    if (!result.items.length) {
        showTableMessage(table, 6, "No stations match these filters.");
        return;
    }
    result.items.forEach(item => {
        const row = table.insertRow();
        appendCell(row, `${item.station_code} - ${item.station_name}`);
        appendCell(row, item.district || "-");
        appendCell(row, item.station_category);
        appendCell(row, item.reporting_status);
        appendCell(row, item.status);
        appendCell(row, item.uploaded_readings ? "Yes" : "No");
    });
}

async function loadReportingStationDetails() {
    const month = document.getElementById("reportingDetailMonth").value;
    const table = document.getElementById("reportingDetailTable");
    const message = document.getElementById("reportingDetailMessage");
    if (!month) {
        showTableMessage(table, 6, "No reporting month is available from uploaded data.");
        return;
    }
    const params = new URLSearchParams({report_month: month,
        reporting_state: document.getElementById("reportingDetailState").value});
    const category = document.getElementById("reportingDetailCategory").value;
    if (category) params.set("station_category", category);
    try {
        const response = await apiFetch(`/reporting-status/stations?${params}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load station reporting details"));
        const result = await response.json();
        renderReportingStationDetails(result);
        setMessage(message, (result.warnings || []).join(" "), result.warnings?.length ? "error" : "");
    } catch (error) {
        showTableMessage(table, 6, error.message);
        setMessage(message, error.message, "error");
    }
}

async function loadReportingStatus() {
    const response = await apiFetch("/reporting-status");
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load reporting status"));
    const result = await response.json();
    reportingRecords = result.items;
    canManageReporting = result.can_manage;
    const table = document.getElementById("reportingTable");
    document.getElementById("reportingActionsHeading").hidden = !canManageReporting;
    table.replaceChildren();
    setMetric("expectedStationCount", result.expected_stations);
    setMetric("operationalStationCount", result.operational_stations || 0);
    setMetric("underMaintenanceStationCount", result.under_maintenance_stations || 0);
    setMetric("suspendedStationCount", result.suspended_stations || 0);
    setMetric("currentTotal", result.total_stations);
    setMetric("currentOperational", result.operational_stations);
    setMetric("currentMaintenance", result.under_maintenance_stations);
    setMetric("currentSuspended", result.suspended_stations);
    setMetric("currentClosed", result.closed_stations);
    setMetric("currentExpected", result.expected_stations);
    setMetric("currentPercentage", `${result.current_reporting_percent}%`);
    uploadedReportingByMonth = new Map((result.uploaded_reporting || [])
        .map(item => [item.report_month, item]));
    updateReportedStationsPreview();
    refreshReportingDetailMonths();
    document.getElementById("reportingLegacyNote").hidden = !reportingRecords.some(item => item.reporting_percent == null);
    if (!reportingRecords.length) showTableMessage(table, canManageReporting ? 13 : 12, "No monthly reporting status recorded.");
    reportingRecords.forEach((item) => {
        const row = document.createElement("tr");
        row.className = "reporting-record-row";
        row.dataset.rowId = item.report_month;
        const monthCell = row.insertCell();
        const toggleButton = document.createElement("button");
        toggleButton.type = "button";
        toggleButton.className = "reporting-row-toggle";
        toggleButton.textContent = item.report_month;
        toggleButton.setAttribute("aria-label", `Show change history for ${item.report_month}`);
        toggleButton.setAttribute("aria-expanded", "false");
        monthCell.append(toggleButton);
        [item.operational_stations ?? "-", item.under_maintenance_stations ?? "-",
            item.suspended_stations ?? "-",
            item.expected_stations ?? "-", item.reported_stations]
            .forEach((value) => appendCell(row, value));
        appendCell(row, item.reporting_source || "Manual historical count");
        [item.pending_stations ?? "-",
            item.reporting_percent == null ? "-" : `${item.reporting_percent}%`]
            .forEach((value) => appendCell(row, value));
        const fileCell = document.createElement("td");
        if (item.non_reported_file) {
            const download = document.createElement("button");
            download.type = "button";
            download.className = "text-button";
            download.textContent = item.non_reported_file.original_filename;
            download.addEventListener("click", () => downloadNonReportedFile(item.non_reported_file));
            fileCell.appendChild(download);
        } else {
            fileCell.textContent = "-";
        }
        row.appendChild(fileCell);
        [item.recorded_by_username || "-", item.notes || "-"].forEach((value) => appendCell(row, value));
        if (canManageReporting) {
            const actions = document.createElement("td");
            actions.className = "table-actions";
            const edit = document.createElement("button");
            edit.type = "button";
            edit.className = "secondary-button compact-button";
            edit.textContent = item.reporting_status_id == null ? "Add note" : "Edit";
            edit.addEventListener("click", () => editReportingRecord(item.report_month));
            actions.append(edit);
            if (item.reporting_status_id != null) {
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "danger-button compact-button";
                remove.textContent = "Delete";
                remove.addEventListener("click", () => deleteReportingRecord(item.reporting_status_id));
                actions.append(remove);
            }
            row.appendChild(actions);
        }
        table.appendChild(row);
        const detailRow = document.createElement("tr");
        detailRow.className = "reporting-history-detail";
        detailRow.dataset.detailFor = item.report_month;
        detailRow.id = `reporting-history-${item.report_month}`;
        toggleButton.setAttribute("aria-controls", detailRow.id);
        detailRow.hidden = true;
        const detailCell = detailRow.insertCell();
        detailCell.colSpan = canManageReporting ? 13 : 12;
        const content = document.createElement("div");
        content.className = "reporting-history-content";
        detailCell.append(content);
        table.appendChild(detailRow);
        toggleButton.addEventListener("click", event => {
            event.stopPropagation();
            toggleReportingHistory(row, detailRow, item.report_month, toggleButton);
        });
        row.addEventListener("click", event => {
            if (event.target.closest("button, a, input, select, textarea, summary")) return;
            toggleReportingHistory(row, detailRow, item.report_month, toggleButton);
        });
    });
    if (openReportingMonth) {
        const row = [...table.querySelectorAll(".reporting-record-row")]
            .find(candidate => candidate.dataset.rowId === openReportingMonth);
        if (row) toggleReportingHistory(row, row.nextElementSibling, openReportingMonth,
            row.querySelector(".reporting-row-toggle"));
        else openReportingMonth = null;
    }
    renderReportingChart(reportingRecords);
    await loadReportingStationDetails();
    if (document.getElementById("reportingAuditOverview").open) await loadReportingHistory();
}

document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    if (!canViewMonthlyReporting()) {
        window.location.href = "index.html";
        return;
    }
    document.getElementById("reportingEditor").hidden = !canWriteDataOperations();
    const historyHeadings = [...document.querySelectorAll("#reportingHistoryTable th[data-sort]")];
    const updateHistorySort = () => historyHeadings.forEach(heading => {
        const active = heading.dataset.sort === reportingHistorySortBy;
        heading.setAttribute("aria-sort", active
            ? (reportingHistorySortOrder === "asc" ? "ascending" : "descending") : "none");
        heading.title = active && reportingHistorySortOrder === "asc"
            ? "Sort descending" : "Sort ascending";
    });
    historyHeadings.forEach(heading => {
        heading.classList.add("sortable-heading");
        heading.tabIndex = 0;
        const sort = () => {
            reportingHistorySortOrder = reportingHistorySortBy === heading.dataset.sort
                && reportingHistorySortOrder === "asc" ? "desc" : "asc";
            reportingHistorySortBy = heading.dataset.sort;
            reportingHistoryPage = 1;
            updateHistorySort();
            loadReportingHistory();
        };
        heading.addEventListener("click", sort);
        heading.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                sort();
            }
        });
    });
    updateHistorySort();
    resetReportingForm();
    document.getElementById("cancelReportingEdit").addEventListener("click", resetReportingForm);
    document.getElementById("reportingMonth").addEventListener("change", updateReportedStationsPreview);
    document.getElementById("reportingDetailMonth").addEventListener("change", loadReportingStationDetails);
    document.getElementById("reportingDetailCategory").addEventListener("change", loadReportingStationDetails);
    document.getElementById("reportingDetailState").addEventListener("change", loadReportingStationDetails);
    document.querySelectorAll("[data-reporting-state]").forEach(button => button.addEventListener("click", () => {
        document.getElementById("reportingDetailState").value = button.dataset.reportingState;
        loadReportingStationDetails();
    }));
    document.getElementById("reportingChartType").addEventListener("change", () => {
        renderReportingChart(reportingRecords);
    });
    document.getElementById("reportingForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("reportingMessage");
        const month = document.getElementById("reportingMonth").value;
        const file = document.getElementById("nonReportedFile").files[0];
        setMessage(message, "Saving...");
        const response = await apiFetch("/reporting-status", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({
                report_month: month,
                notes: document.getElementById("reportingNotes").value.trim() || null
            })
        });
        if (!response.ok) {
            setMessage(message, await getErrorMessage(response, "Unable to save status"), "error");
            return;
        }
        if (file) {
            const upload = await apiFetch(`/reporting-status/non-reported-file?report_month=${encodeURIComponent(month)}&filename=${encodeURIComponent(file.name)}`, {
                method: "POST",
                headers: {"Content-Type": file.type || "application/octet-stream"},
                body: file
            });
            if (!upload.ok) {
                setMessage(message, await getErrorMessage(upload, "Status saved, but the station list could not be uploaded"), "error");
                await loadReportingStatus();
                return;
            }
        }
        resetReportingForm();
        setMessage(message, "Monthly reporting status saved.", "success");
        await loadReportingStatus();
    });
    document.getElementById("refreshReporting").addEventListener("click", loadReportingStatus);
    document.getElementById("reportingAuditOverview").addEventListener("toggle", event => {
        if (event.target.open) loadReportingHistory();
    });
    document.getElementById("reportingHistoryMonth").addEventListener("change", () => {
        reportingHistoryPage = 1;
        loadReportingHistory();
    });
    const historyExport = document.createElement("button");
    historyExport.type = "button";
    historyExport.className = "secondary-button";
    historyExport.textContent = "Download history CSV";
    document.getElementById("clearReportingHistoryMonth").after(historyExport);
    historyExport.addEventListener("click", async () => {
        try { await downloadReportingHistory(document.getElementById("reportingHistoryMonth").value); }
        catch (error) { window.alert(error.message); }
    });
    document.getElementById("clearReportingHistoryMonth").addEventListener("click", () => {
        document.getElementById("reportingHistoryMonth").value = "";
        reportingHistoryPage = 1;
        loadReportingHistory();
    });
    document.getElementById("reportingHistoryPrevious").addEventListener("click", () => {
        reportingHistoryPage -= 1;
        loadReportingHistory();
    });
    document.getElementById("reportingHistoryNext").addEventListener("click", () => {
        reportingHistoryPage += 1;
        loadReportingHistory();
    });
    try {
        await loadReportingStatus();
    } catch (error) {
        showTableMessage(document.getElementById("reportingTable"), 12, error.message);
    }
});
