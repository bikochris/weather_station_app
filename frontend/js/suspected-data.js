let suspectedDataRecords = [];
let finalReviewRecords = [];
let qcStations = [];
let qcDistrictCounts = {};
let qcDistrictCountsMessage = "";
let qcMeasurementRequest = 0;
const suspectedDataCollection = createCollectionState("reported_at", "desc");
const qcWorkspace = window.observationWorkspace;

function stationMeasurementsFromInstruments(instruments) {
    const measurements = new Map();
    instruments.forEach(instrument => {
        const names = String(instrument.parameters_taken || "").split("|").map(name => name.trim());
        (instrument.element_ids || []).forEach((elementId, index) => {
            const name = names[index];
            if (name) measurements.set(String(elementId), name);
        });
    });
    return [...measurements].sort(([leftId, leftName], [rightId, rightName]) =>
        leftName.localeCompare(rightName) || leftId.localeCompare(rightId, undefined, {numeric: true}));
}

async function updateQcMeasurements() {
    const stationId = document.getElementById("stationId").value;
    const select = document.getElementById("issue");
    const request = ++qcMeasurementRequest;
    select.disabled = true;
    select.replaceChildren(new Option(stationId ? "Loading measurements..." : "Select a station first", ""));
    if (!stationId) return;
    try {
        const response = await apiFetch(`/station-instruments?station_id=${encodeURIComponent(stationId)}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load station measurements"));
        const instruments = await response.json();
        if (request !== qcMeasurementRequest) return;
        const measurements = stationMeasurementsFromInstruments(instruments);
        select.replaceChildren(new Option(measurements.length ? "Select a measurement" : "No measurements assigned to this station", ""));
        measurements.forEach(([id, name]) => select.append(new Option(`${name} (${id})`, `${id} - ${name}`)));
        select.disabled = !measurements.length;
    } catch (error) {
        if (request !== qcMeasurementRequest) return;
        select.replaceChildren(new Option("Unable to load measurements", ""));
        setMessage(document.getElementById("reportMessage"), error.message, "error");
    }
}

function refreshQcOptions(changed) {
    const district = document.getElementById("districtFilter").value.split("|").filter(Boolean);
    const eligibleDistrict = qcStations.filter(station => !district.length || district.includes(station.district));
    const categorySelect = document.getElementById("categoryFilter");
    if (changed !== "categoryFilter") {
        const previous = categorySelect.value;
        categorySelect.replaceChildren(new Option("All categories", ""), ...[...new Set(eligibleDistrict.map(station => station.station_category).filter(Boolean))]
            .sort().map(category => new Option(category, category)));
        qcWorkspace.validSelection(categorySelect, previous);
    }
    const categories = categorySelect.value.split("|").filter(Boolean);
    const stationSelect = document.getElementById("stationFilter"), previous = stationSelect.value;
    stationSelect.replaceChildren(new Option("All stations", ""), ...eligibleDistrict
        .filter(station => !categories.length || categories.includes(station.station_category))
        .map(station => new Option(`${station.station_code} - ${station.station_name}`, station.station_id)));
    qcWorkspace.validSelection(stationSelect, previous);
}

function captureQcFilters() {
    const selected = document.getElementById("stationFilter").value.split("|");
    return {...qcWorkspace.state(), districts: document.getElementById("districtFilter").value,
        categories: document.getElementById("categoryFilter").value,
        stations: qcStations.filter(station => selected.includes(String(station.station_id))).map(station => station.station_code).join("|"),
        pairs: "", comparisons: "", qcStart: document.getElementById("suspectedDateFrom").value,
        qcEnd: document.getElementById("suspectedDateTo").value, qcStatus: document.getElementById("statusFilter").value};
}

function restoreQcFilters(saved) {
    qcWorkspace.validSelection(document.getElementById("districtFilter"), saved.districts);
    refreshQcOptions("districtFilter");
    qcWorkspace.validSelection(document.getElementById("categoryFilter"), saved.categories);
    refreshQcOptions("categoryFilter");
    const codes = new Set(String(saved.stations || "").split("|").filter(Boolean));
    const ids = qcStations.filter(station => codes.has(station.station_code)).map(station => String(station.station_id)).join("|");
    qcWorkspace.validSelection(document.getElementById("stationFilter"), ids);
    document.getElementById("suspectedDateFrom").value = saved.qcStart || "";
    document.getElementById("suspectedDateTo").value = saved.qcEnd || "";
    qcWorkspace.validSelection(document.getElementById("statusFilter"), saved.qcStatus);
}


function countQcDistricts(records) {
    const counts = {};
    records.forEach(record => {
        const district = record.district || "Unassigned";
        counts[district] = (counts[district] || 0) + 1;
    });
    return counts;
}

async function districtCountsForResult(result, parameters) {
    if (result.summary?.districts && (result.total === 0 || Object.keys(result.summary.districts).length)) {
        return result.summary.districts;
    }
    if (result.total === result.items.length) return countQcDistricts(result.items);
    const allParameters = new URLSearchParams(parameters);
    allParameters.delete("page");
    allParameters.delete("page_size");
    const response = await apiFetch(`/suspected-data?${allParameters}`);
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to count QC records by district"));
    const records = await response.json();
    if (!Array.isArray(records)) throw new Error("Unable to count QC records by district");
    return countQcDistricts(records);
}

function renderSuspectedDataStatistics(summary, districtCounts) {
    setMetric("suspectedReportedMetric", summary.reported || 0);
    setMetric("suspectedOpenMetric", summary.open || 0);
    setMetric("suspectedResolvedMetric", summary.resolved || 0);
    setMetric("suspectedReviewedMetric", summary.reviewed || 0);
    renderBreakdown(
        "suspectedStatusBreakdown",
        Object.entries(summary.statuses || {}),
        "No QC reports in this period"
    );
    renderBreakdown(
        "suspectedMeasurementBreakdown",
        Object.entries(summary.measurements || {}).sort((left, right) =>
            right[1] - left[1] || left[0].localeCompare(right[0])
        ),
        "No measurements reported in this period"
    );
    qcDistrictCounts = districtCounts;
    renderQcDistrictCounts();
}

function renderQcDistrictCounts() {
    const container = document.getElementById("qcDistrictCounts");
    const districtFilter = document.getElementById("districtFilter");
    const selected = new Set((districtFilter?.value || "").split("|").filter(Boolean));
    document.getElementById("qcDistrictClear").hidden = !selected.size;
    const entries = Object.entries(qcDistrictCounts);
    const sort = document.getElementById("qcDistrictSort").value;
    entries.sort(([left, leftCount], [right, rightCount]) => {
        if (sort === "name-asc") return left.localeCompare(right);
        if (sort === "name-desc") return right.localeCompare(left);
        return (sort === "count-asc" ? leftCount - rightCount : rightCount - leftCount)
            || left.localeCompare(right);
    });
    container.replaceChildren();
    if (!entries.length) {
        const row = document.createElement("tr");
        const empty = document.createElement("td");
        empty.colSpan = 2;
        empty.className = "muted";
        empty.textContent = qcDistrictCountsMessage || "No QC records match these filters.";
        row.append(empty);
        container.append(row);
        return;
    }
    entries.forEach(([district, count]) => {
        const row = document.createElement("tr");
        const districtCell = document.createElement("td");
        const countCell = document.createElement("td");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "qc-district-link";
        button.setAttribute("aria-pressed", String(selected.has(district)));
        button.title = `View ${count} QC ${count === 1 ? "record" : "records"} in ${district}`;
        button.textContent = district;
        button.addEventListener("click", () => {
            if (!districtFilter) return;
            districtFilter.value = district;
            districtFilter.dispatchEvent(new Event("change", {bubbles: true}));
        });
        districtCell.append(button);
        countCell.textContent = count;
        row.append(districtCell, countCell);
        container.append(row);
    });
}


async function loadSuspectedDataStationOptions() {
    const response = await apiFetch("/stations");
    if (!response.ok) {
        throw new Error(await getErrorMessage(response, "Unable to load stations"));
    }
    const stations = await response.json(); qcStations = stations;
    const filterBar = document.querySelector(".history-heading .filter-bar");
    const district = setupDistrictFilter(filterBar, stations,
        () => { refreshQcOptions("districtFilter"); suspectedDataCollection.page = 1; loadSuspectedDataRecords(); });
    enhanceMultiFilter(district);
    const formSelect = document.getElementById("stationId");
    const resolutionSelect = document.getElementById("resolutionStationId");
    const filterSelect = document.getElementById("stationFilter");
    formSelect.replaceChildren(new Option(
        stations.length ? "Select a station" : "No stations available",
        ""
    ));
    resolutionSelect.replaceChildren(new Option("Select a station", ""));
    filterSelect.replaceChildren(new Option("All stations", ""));
    stations.forEach((station) => {
        const label = `${station.station_code} - ${station.station_name}`;
        formSelect.appendChild(new Option(label, station.station_id));
        resolutionSelect.appendChild(new Option(label, station.station_id));
        filterSelect.appendChild(new Option(label, station.station_id));
    });
    refreshQcOptions();
    restoreQcFilters(qcWorkspace.state());
    qcWorkspace.mountViews(filterBar, captureQcFilters, saved => { restoreQcFilters(saved); qcWorkspace.saveState(captureQcFilters()); suspectedDataCollection.page = 1; loadSuspectedDataRecords(); });
    filterBar.addEventListener("change", () => qcWorkspace.saveState(captureQcFilters()));
    document.getElementById("categoryFilter").addEventListener("change", () => { refreshQcOptions("categoryFilter"); suspectedDataCollection.page = 1; loadSuspectedDataRecords(); });
}


function closeResolutionForm() {
    document.getElementById("resolutionForm").reset();
    document.getElementById("resolutionId").value = "";
    document.getElementById("resolutionSection").hidden = true;
    updateMaintenanceOutcomeFields();
    setMessage(document.getElementById("resolutionMessage"), "");
}


function updateMaintenanceOutcomeFields() {
    const outcome = document.getElementById("maintenanceOutcome").value;
    const needsWayForward = outcome === "Not Solved" || outcome === "Not Maintained";
    const wayForwardField = document.getElementById("wayForwardField");
    const wayForward = document.getElementById("wayForward");
    const howSolved = document.getElementById("howSolved");
    wayForwardField.hidden = !needsWayForward;
    wayForward.required = needsWayForward;
    howSolved.required = outcome === "Solved";
    if (!needsWayForward && outcome !== "Maintenance Completed") wayForward.value = "";
}


function closeFinalReviewForm() {
    document.getElementById("finalReviewForm").reset();
    document.getElementById("finalReviewSection").hidden = true;
    setFinalReviewControlsDisabled(true);
    setMessage(document.getElementById("finalReviewMessage"), "");
}


function setFinalReviewControlsDisabled(disabled) {
    document.getElementById("finalReviewSolved").disabled = disabled;
    document.getElementById("finalReviewComment").disabled = disabled;
    document.getElementById("saveFinalReview").disabled = disabled;
}


function populateFinalReviewOptions(selectedRecordId = "") {
    const select = document.getElementById("finalReviewRecord");
    select.replaceChildren(new Option(
        finalReviewRecords.length
            ? "Select a resolved issue"
            : "No resolved issues available for review",
        ""
    ));
    finalReviewRecords.forEach((record) => {
        const reviewState = record.final_comment ? "Reviewed" : "Awaiting review";
        select.appendChild(new Option(
            `${record.station_code} - ${record.station_name}: ${record.issue} (${reviewState})`,
            record.suspected_data_id
        ));
    });
    select.disabled = !finalReviewRecords.length;
    if (selectedRecordId) select.value = String(selectedRecordId);
    setFinalReviewControlsDisabled(!select.value);
}


function reviewFinalResult(recordId, scrollToSection = true) {
    const record = finalReviewRecords.find(
        (item) => item.suspected_data_id === Number(recordId)
    );
    if (!record || record.status !== "Resolved") return;
    document.getElementById("finalReviewRecord").value = record.suspected_data_id;
    document.getElementById("finalReviewSolved").value =
        record.final_is_solved === 0 || record.final_is_solved === false
            ? "false"
            : "true";
    document.getElementById("finalReviewComment").value = record.final_comment || "";
    setFinalReviewControlsDisabled(false);
    const section = document.getElementById("finalReviewSection");
    section.hidden = false;
    if (scrollToSection) revealPagePanel(section, {behavior: "smooth"});
}


async function loadFinalReviewRecords() {
    if (!canPerformDataQualityActions()) return;
    const response = await apiFetch("/suspected-data?status=Resolved");
    if (!response.ok) {
        throw new Error(await getErrorMessage(
            response,
            "Unable to load resolved issues for review"
        ));
    }
    finalReviewRecords = await response.json();
    populateFinalReviewOptions();
}


function reviewSuspectedData(recordId) {
    const record = suspectedDataRecords.find(
        (item) => item.suspected_data_id === recordId
    );
    if (!record) return;
    document.getElementById("resolutionId").value = record.suspected_data_id;
    document.getElementById("resolutionStationId").value = record.station_id;
    document.getElementById("resolutionIssue").value = record.issue;
    document.getElementById("resolutionDescription").value = record.description;
    document.getElementById("maintenanceDate").value =
        record.maintenance_date || new Date().toISOString().slice(0, 10);
    document.getElementById("maintenanceIssue").value = record.maintenance_issue || "";
    document.getElementById("howSolved").value = record.how_solved || "";
    document.getElementById("maintenanceOutcome").value =
        record.maintenance_outcome || (record.status === "Resolved" ? "Solved" : "");
    document.getElementById("wayForward").value = record.way_forward || "";
    updateMaintenanceOutcomeFields();
    const section = document.getElementById("resolutionSection");
    section.hidden = false;
    revealPagePanel(section, {behavior: "smooth"});
}


async function deleteSuspectedData(recordId) {
    if (!window.confirm("Delete this QC record?")) return;
    const response = await apiFetch(`/suspected-data/${recordId}`, {method: "DELETE"});
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to delete record"));
        return;
    }
    closeResolutionForm();
    await loadSuspectedDataRecords();
}


function appendSuspectedDataActions(row, record) {
    const cell = appendCell(row, "");
    const group = document.createElement("div");
    group.className = "action-group";
    if (isMaintenanceUser() || isITUser() || canPerformDataQualityActions()) {
        const reviewButton = document.createElement("button");
        reviewButton.type = "button";
        reviewButton.className = "secondary-button";
        reviewButton.textContent = record.maintenance_outcome === "Maintenance Completed"
            ? "Review maintenance"
            : "Resolve";
        reviewButton.addEventListener("click", () => {
            reviewSuspectedData(record.suspected_data_id);
        });
        group.appendChild(reviewButton);
    }
    if (canPerformDataQualityActions() && record.status === "Resolved") {
        const finalReviewButton = document.createElement("button");
        finalReviewButton.type = "button";
        finalReviewButton.className = "secondary-button";
        finalReviewButton.textContent = record.final_comment
            ? "Edit final review"
            : "Final review";
        finalReviewButton.addEventListener("click", () => {
            reviewFinalResult(record.suspected_data_id);
        });
        group.appendChild(finalReviewButton);
    }
    if (isITUser()) {
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "danger-button";
        deleteButton.textContent = "Delete";
        deleteButton.addEventListener("click", () => {
            deleteSuspectedData(record.suspected_data_id);
        });
        group.appendChild(deleteButton);
    }
    cell.appendChild(group);
}


function formatTimestamp(value) {
    if (!value) return "-";
    const timestamp = new Date(value);
    return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString();
}


function appendStatusCell(row, value) {
    const cell = appendCell(row, "");
    const status = document.createElement("span");
    status.className = `status ${value.toLowerCase().replaceAll(" ", "-")}`;
    status.textContent = value;
    cell.appendChild(status);
}


async function loadSuspectedDataRecords() {
    const table = document.getElementById("suspectedDataTable");
    const stationId = document.getElementById("stationFilter").value;
    const status = document.getElementById("statusFilter").value;
    const parameters = collectionParameters(suspectedDataCollection, {
        station_id: stationId,
        district: document.getElementById("districtFilter")?.value || "",
        station_category: document.getElementById("categoryFilter")?.value || "",
        status,
        date_from: document.getElementById("suspectedDateFrom").value,
        date_to: document.getElementById("suspectedDateTo").value
    });
    const endpoint = `/suspected-data?${parameters}`;
    const canAct = isITUser() || isMaintenanceUser() || canPerformDataQualityActions();
    const columnCount = canAct ? 20 : 19;
    showTableMessage(table, columnCount, "Loading QC records...");
    try {
        const response = await apiFetch(endpoint);
        if (!response.ok) {
            throw new Error(await getErrorMessage(
                response,
                "Unable to load QC records"
            ));
        }
        const result = await response.json();
        suspectedDataRecords = result.items;
        let districtCounts = {};
        qcDistrictCountsMessage = "";
        try {
            districtCounts = await districtCountsForResult(result, parameters);
        } catch (error) {
            qcDistrictCountsMessage = error.message;
        }
        renderSuspectedDataStatistics(result.summary || {}, districtCounts);
        renderPagination(
            "suspectedDataPagination",
            result,
            suspectedDataCollection,
            loadSuspectedDataRecords
        );
        await loadFinalReviewRecords();
        table.replaceChildren();
        if (!suspectedDataRecords.length) {
            showTableMessage(table, columnCount, "No QC records found.");
            return;
        }
        suspectedDataRecords.forEach((record) => {
            const row = document.createElement("tr");
            appendCell(row, `${record.station_code} - ${record.station_name}`);
            appendCell(row, record.district || "-");
            appendCell(row, record.issue);
            appendCell(row, record.description);
            appendCell(row, record.reported_by || "Legacy record");
            appendCell(row, formatTimestamp(record.reported_at));
            appendCell(row, record.maintenance_date || "-");
            appendCell(row, record.maintenance_issue || "-");
            appendCell(row, record.how_solved || "-");
            appendCell(row, record.maintenance_outcome || "-");
            appendCell(row, record.maintenance_recommendation || "-");
            appendCell(row, record.way_forward || "-");
            appendCell(row, record.resolved_by || "-");
            appendCell(row, formatTimestamp(record.resolved_at));
            appendStatusCell(row, record.status);
            appendCell(
                row,
                record.final_is_solved === null
                    ? "Pending"
                    : (record.final_is_solved ? "Yes" : "No")
            );
            appendCell(row, record.final_comment || "-");
            appendCell(row, record.final_reviewed_by || "-");
            appendCell(row, formatTimestamp(record.final_reviewed_at));
            if (canAct) appendSuspectedDataActions(row, record);
            table.appendChild(row);
        });
        attachRecordHistoryRows(table, "suspected_data", suspectedDataRecords,
            record => record.suspected_data_id);
    } catch (error) {
        showTableMessage(table, columnCount, error.message);
    }
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    const reportForm = document.getElementById("suspectedDataForm");
    const resolutionForm = document.getElementById("resolutionForm");
    const reportMessage = document.getElementById("reportMessage");
    const resolutionMessage = document.getElementById("resolutionMessage");
    const finalReviewMessage = document.getElementById("finalReviewMessage");
    document.getElementById("reportSection").hidden =
        !canPerformDataQualityActions();
    document.getElementById("suspectedDataActionsHeading").hidden =
        !(isITUser() || isMaintenanceUser() || canPerformDataQualityActions());

    try {
        await loadSuspectedDataStationOptions();
        await loadSuspectedDataRecords();
    } catch (error) {
        setMessage(reportMessage, error.message, "error");
    }

    document.getElementById("stationId").addEventListener("change", updateQcMeasurements);

    reportForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        setMessage(reportMessage, "Saving...");
        try {
            const response = await apiFetch("/suspected-data", {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    station_id: Number(document.getElementById("stationId").value),
                    issue: document.getElementById("issue").value.trim(),
                    description: document.getElementById("description").value.trim()
                })
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to save report"));
            }
            reportForm.reset();
            updateQcMeasurements();
            setMessage(reportMessage, "QC report saved.", "success");
            await loadSuspectedDataRecords();
        } catch (error) {
            setMessage(reportMessage, error.message, "error");
        }
    });

    resolutionForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const recordId = document.getElementById("resolutionId").value;
        const maintenanceOutcome = document.getElementById("maintenanceOutcome").value;
        const resolutionStatus = maintenanceOutcome === "Solved"
            ? "Resolved"
            : "Under Review";
        setMessage(resolutionMessage, "Saving...");
        try {
            const response = await apiFetch(`/suspected-data/${recordId}`, {
                method: "PUT",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    station_id: Number(document.getElementById("resolutionStationId").value),
                    issue: document.getElementById("resolutionIssue").value.trim(),
                    description: document.getElementById("resolutionDescription").value.trim(),
                    maintenance_date: document.getElementById("maintenanceDate").value || null,
                    maintenance_issue: document.getElementById("maintenanceIssue").value.trim() || null,
                    how_solved: document.getElementById("howSolved").value.trim() || null,
                    maintenance_outcome: maintenanceOutcome,
                    way_forward: document.getElementById("wayForward").value.trim() || null,
                    status: resolutionStatus
                })
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to save resolution"));
            }
            closeResolutionForm();
            await loadSuspectedDataRecords();
        } catch (error) {
            setMessage(resolutionMessage, error.message, "error");
        }
    });

    document.getElementById("finalReviewForm").addEventListener(
        "submit",
        async (event) => {
            event.preventDefault();
            const recordId = document.getElementById("finalReviewRecord").value;
            if (!recordId) {
                setMessage(finalReviewMessage, "Select a resolved issue to review.", "error");
                return;
            }
            setMessage(finalReviewMessage, "Saving...");
            try {
                const response = await apiFetch(
                    `/suspected-data/${recordId}/final-review`,
                    {
                        method: "PUT",
                        headers: {"Content-Type": "application/json"},
                        body: JSON.stringify({
                            issue_solved:
                                document.getElementById("finalReviewSolved").value === "true",
                            comment: document.getElementById("finalReviewComment").value.trim()
                        })
                    }
                );
                if (!response.ok) {
                    throw new Error(await getErrorMessage(
                        response,
                        "Unable to save final Data review"
                    ));
                }
                closeFinalReviewForm();
                await loadSuspectedDataRecords();
            } catch (error) {
                setMessage(finalReviewMessage, error.message, "error");
            }
        }
    );

    document.getElementById("cancelResolution").addEventListener("click", closeResolutionForm);
    document.getElementById("maintenanceOutcome").addEventListener(
        "change",
        updateMaintenanceOutcomeFields
    );
    document.getElementById("cancelFinalReview").addEventListener(
        "click",
        closeFinalReviewForm
    );
    document.getElementById("finalReviewRecord").addEventListener(
        "change",
        (event) => {
            setMessage(finalReviewMessage, "");
            if (!event.target.value) {
                document.getElementById("finalReviewForm").reset();
                setFinalReviewControlsDisabled(true);
                return;
            }
            reviewFinalResult(event.target.value, false);
        }
    );
    document.getElementById("refreshSuspectedData").addEventListener(
        "click",
        loadSuspectedDataRecords
    );
    document.getElementById("qcDistrictSort").addEventListener("change", renderQcDistrictCounts);
    document.getElementById("qcDistrictClear").addEventListener("click", () => {
        const districtFilter = document.getElementById("districtFilter");
        districtFilter.value = "";
        districtFilter.dispatchEvent(new Event("change", {bubbles: true}));
    });
    document.getElementById("stationFilter").addEventListener(
        "change",
        () => {
            suspectedDataCollection.page = 1;
            loadSuspectedDataRecords();
        }
    );
    document.getElementById("statusFilter").addEventListener(
        "change",
        () => {
            suspectedDataCollection.page = 1;
            loadSuspectedDataRecords();
        }
    );
    document.getElementById("suspectedDateFrom").addEventListener(
        "change",
        () => {
            suspectedDataCollection.page = 1;
            loadSuspectedDataRecords();
        }
    );
    document.getElementById("suspectedDateTo").addEventListener(
        "change",
        () => {
            suspectedDataCollection.page = 1;
            loadSuspectedDataRecords();
        }
    );
    bindCollectionControls({
        state: suspectedDataCollection,
        reload: loadSuspectedDataRecords,
        searchId: "suspectedDataSearch",
        pageSizeId: "suspectedDataPageSize",
        tableSelector: ".suspected-data-table",
        exportBasePath: "/suspected-data",
        csvButtonId: "suspectedDataExportCsv",
        pdfButtonId: "suspectedDataExportPdf",
        getExtraParameters: () => ({
            station_id: document.getElementById("stationFilter").value,
            district: document.getElementById("districtFilter")?.value || "",
            station_category: document.getElementById("categoryFilter")?.value || "",
            status: document.getElementById("statusFilter").value,
            date_from: document.getElementById("suspectedDateFrom").value,
            date_to: document.getElementById("suspectedDateTo").value
        })
    });
});
