const auditType = document.body.dataset.auditType;
const auditTypeLabel = `${auditType} audit`;
const auditFindingCollection = createCollectionState("reported_at", "desc");
const AUDIT_REPORTER_ROLES = new Set([
    "Admin", "Observation Supervisor at HQ", "Data Quality Control Officer",
    "Observation Processing Officer", "Data Quality Control Specialist",
    "Division Manager"
]);
const AUDITEE_TEAMS = [
    "Observation Officer", "Observation Supervisor", "Observation Supervisor at HQ",
    "Data Quality Control Officer", "Observation Processing Officer",
    "Big Data Specialist", "Data Quality Control Specialist", "Division Manager",
    "Instrument Maintenance and Calibration Officer"
];

let auditStations = [];
let auditFindings = [];


function canReportAuditFinding() {
    return AUDIT_REPORTER_ROLES.has(currentUser?.department);
}


function canRecordAuditResolution(record) {
    return isITUser() || isObservationOfficer() ||
        currentUser?.department === record.auditee_team;
}


function statusElement(value) {
    const status = document.createElement("span");
    status.className = `status ${String(value || "Open").toLowerCase().replaceAll(" ", "-")}`;
    status.textContent = value || "Open";
    return status;
}


function severityElement(value) {
    const severity = document.createElement("span");
    severity.className = `audit-severity audit-severity-${String(value).toLowerCase()}`;
    severity.textContent = value;
    return severity;
}


function formatTimestamp(value) {
    if (!value) return "-";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}


function setAuditMessage(element, message, kind = "") {
    setMessage(element, message, kind);
}


function populateAuditTeams() {
    ["auditAuditeeTeam", "auditTeamFilter"].forEach((id) => {
        const select = document.getElementById(id);
        const placeholder = id === "auditAuditeeTeam"
            ? "Select the responsible team"
            : "All teams";
        select.replaceChildren(new Option(placeholder, ""));
        AUDITEE_TEAMS.forEach((team) => select.appendChild(new Option(team, team)));
    });
}


async function loadAuditStations() {
    const response = await apiFetch("/stations");
    if (!response.ok) {
        throw new Error(await getErrorMessage(response, "Unable to load stations"));
    }
    auditStations = await response.json();
    const formSelect = document.getElementById("auditStation");
    const filterSelect = document.getElementById("auditStationFilter");
    formSelect.replaceChildren(new Option(
        auditStations.length ? "Select a station" : "No stations available", ""
    ));
    filterSelect.replaceChildren(new Option("All stations", ""));
    auditStations.forEach((station) => {
        const label = `${station.station_code} - ${station.station_name} (${station.district})`;
        formSelect.appendChild(new Option(label, station.station_id));
        filterSelect.appendChild(new Option(label, station.station_id));
    });
}


function auditParameters() {
    return collectionParameters(auditFindingCollection, {
        audit_type: auditType,
        station_id: document.getElementById("auditStationFilter").value,
        auditee_team: document.getElementById("auditTeamFilter").value,
        non_conformity: document.getElementById("auditSeverityFilter").value,
        resolution_status: document.getElementById("auditStatusFilter").value,
        date_from: document.getElementById("auditDateFrom").value,
        date_to: document.getElementById("auditDateTo").value
    });
}


function renderAuditSummary(summary) {
    setMetric("auditTotalMetric", summary.total || 0);
    setMetric("auditOpenMetric", summary.open || 0);
    setMetric("auditResolvedMetric", summary.resolved || 0);
    setMetric("auditClosedMetric", summary.closed || 0);
    renderBreakdown(
        "auditSeverityBreakdown",
        Object.entries(summary.severities || {}).sort((left, right) =>
            right[1] - left[1] || left[0].localeCompare(right[0])
        ),
        "No findings in this view"
    );
    renderBreakdown(
        "auditTeamBreakdown",
        Object.entries(summary.teams || {}).sort((left, right) =>
            right[1] - left[1] || left[0].localeCompare(right[0])
        ),
        "No auditee teams in this view"
    );
}


function closeAuditResolution() {
    document.getElementById("auditResolutionForm").reset();
    document.getElementById("auditResolutionId").value = "";
    document.getElementById("auditResolutionSection").hidden = true;
    setAuditMessage(document.getElementById("auditResolutionMessage"), "");
}


function closeAuditReview() {
    document.getElementById("auditReviewForm").reset();
    document.getElementById("auditReviewId").value = "";
    document.getElementById("auditReviewSection").hidden = true;
    setAuditMessage(document.getElementById("auditReviewMessage"), "");
}


function openAuditResolution(record) {
    document.getElementById("auditResolutionId").value = record.audit_finding_id;
    document.getElementById("auditResolutionTaken").value = record.resolution_taken || "";
    document.getElementById("auditResolutionStatus").value =
        record.resolution_status === "Resolved" ? "Resolved" : "Under Resolution";
    document.getElementById("auditResolutionContext").textContent =
        `${record.station_code} - ${record.station_name} · ${record.non_conformity} non-conformity · ${record.auditee_team}`;
    document.getElementById("auditResolutionSection").hidden = false;
    revealPagePanel(document.getElementById("auditResolutionSection"), {behavior: "smooth"});
}


function openAuditReview(record) {
    document.getElementById("auditReviewId").value = record.audit_finding_id;
    document.getElementById("auditReviewSolved").value = "true";
    document.getElementById("auditReviewComment").value = record.auditor_review_comment || "";
    document.getElementById("auditReviewContext").textContent =
        `${record.station_code} - ${record.station_name} · resolution recorded by ${record.resolved_by || "the auditee team"}`;
    document.getElementById("auditReviewSection").hidden = false;
    revealPagePanel(document.getElementById("auditReviewSection"), {behavior: "smooth"});
}


function appendAuditActions(row, record) {
    const cell = appendCell(row, "");
    const group = document.createElement("div");
    group.className = "action-group";
    if (record.resolution_status !== "Closed" && canRecordAuditResolution(record)) {
        const resolve = document.createElement("button");
        resolve.type = "button";
        resolve.className = "secondary-button";
        resolve.textContent = record.resolution_taken ? "Update resolution" : "Record resolution";
        resolve.addEventListener("click", () => openAuditResolution(record));
        group.appendChild(resolve);
    }
    if (record.resolution_status === "Resolved" && canReportAuditFinding()) {
        const review = document.createElement("button");
        review.type = "button";
        review.className = "secondary-button";
        review.textContent = "Auditor review";
        review.addEventListener("click", () => openAuditReview(record));
        group.appendChild(review);
    }
    if (!group.children.length) group.textContent = "—";
    cell.appendChild(group);
}


async function loadAuditFindings() {
    const table = document.getElementById("auditFindingsTable");
    showTableMessage(table, 14, "Loading audit findings...");
    try {
        const response = await apiFetch(`/audit-findings?${auditParameters()}`);
        if (!response.ok) {
            throw new Error(await getErrorMessage(response, "Unable to load audit findings"));
        }
        const result = await response.json();
        auditFindings = result.items;
        renderAuditSummary(result.summary || {});
        renderPagination("auditFindingPagination", result, auditFindingCollection, loadAuditFindings);
        table.replaceChildren();
        if (!auditFindings.length) {
            showTableMessage(table, 14, "No audit findings match these filters.");
            return;
        }
        auditFindings.forEach((record) => {
            const row = document.createElement("tr");
            appendCell(row, `${record.station_code} - ${record.station_name}`);
            appendCell(row, record.district || "-");
            appendCell(row, record.identified_issue);
            const severity = appendCell(row, "");
            severity.appendChild(severityElement(record.non_conformity));
            appendCell(row, record.is_first_occurrence ? "Yes" : "No — recurring");
            appendCell(row, record.auditee_team);
            appendCell(row, record.reported_by || "Legacy record");
            appendCell(row, formatTimestamp(record.reported_at));
            appendCell(row, record.resolution_taken || "—");
            const status = appendCell(row, "");
            status.appendChild(statusElement(record.resolution_status));
            appendCell(row, record.resolved_by || "—");
            const review = appendCell(row, "");
            review.appendChild(statusElement(record.auditor_review_status));
            appendCell(row, record.auditor_review_comment || "—");
            appendAuditActions(row, record);
            table.appendChild(row);
        });
        attachRecordHistoryRows(table, "audit_findings", auditFindings,
            (record) => record.audit_finding_id);
        const requestedId = Number(new URLSearchParams(window.location.search).get("record"));
        const requested = auditFindings.find((record) => record.audit_finding_id === requestedId);
        if (requested && !document.getElementById("auditResolutionId").value && !document.getElementById("auditReviewId").value) {
            if (requested.resolution_status === "Resolved" && canReportAuditFinding()) openAuditReview(requested);
            else if (canRecordAuditResolution(requested)) openAuditResolution(requested);
        }
    } catch (error) {
        showTableMessage(table, 14, error.message);
    }
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    populateAuditTeams();
    document.getElementById("auditReportSection").hidden = !canReportAuditFinding();
    try {
        await loadAuditStations();
        await loadAuditFindings();
    } catch (error) {
        setAuditMessage(document.getElementById("auditReportMessage"), error.message, "error");
    }

    document.getElementById("auditFindingForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("auditReportMessage");
        setAuditMessage(message, "Submitting...");
        try {
            const response = await apiFetch("/audit-findings", {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    audit_type: auditType,
                    station_id: Number(document.getElementById("auditStation").value),
                    auditee_team: document.getElementById("auditAuditeeTeam").value,
                    non_conformity: document.getElementById("auditSeverity").value,
                    is_first_occurrence: document.getElementById("auditFirstOccurrence").value === "true",
                    identified_issue: document.getElementById("auditIssue").value.trim()
                })
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to submit audit finding"));
            document.getElementById("auditFindingForm").reset();
            setAuditMessage(message, "Audit finding submitted and notifications sent.", "success");
            auditFindingCollection.page = 1;
            await loadAuditFindings();
        } catch (error) {
            setAuditMessage(message, error.message, "error");
        }
    });

    document.getElementById("auditResolutionForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("auditResolutionMessage");
        const findingId = document.getElementById("auditResolutionId").value;
        setAuditMessage(message, "Saving...");
        try {
            const response = await apiFetch(`/audit-findings/${findingId}/resolution`, {
                method: "PUT",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    resolution_taken: document.getElementById("auditResolutionTaken").value.trim(),
                    status: document.getElementById("auditResolutionStatus").value
                })
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to save audit resolution"));
            closeAuditResolution();
            await loadAuditFindings();
        } catch (error) {
            setAuditMessage(message, error.message, "error");
        }
    });

    document.getElementById("auditReviewForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("auditReviewMessage");
        const findingId = document.getElementById("auditReviewId").value;
        setAuditMessage(message, "Saving...");
        try {
            const response = await apiFetch(`/audit-findings/${findingId}/auditor-review`, {
                method: "PUT",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    issue_solved: document.getElementById("auditReviewSolved").value === "true",
                    comment: document.getElementById("auditReviewComment").value.trim()
                })
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to save auditor review"));
            closeAuditReview();
            await loadAuditFindings();
        } catch (error) {
            setAuditMessage(message, error.message, "error");
        }
    });

    document.getElementById("cancelAuditResolution").addEventListener("click", closeAuditResolution);
    document.getElementById("cancelAuditReview").addEventListener("click", closeAuditReview);
    document.getElementById("refreshAuditFindings").addEventListener("click", loadAuditFindings);
    ["auditStationFilter", "auditTeamFilter", "auditSeverityFilter", "auditStatusFilter", "auditDateFrom", "auditDateTo"].forEach((id) => {
        document.getElementById(id).addEventListener("change", () => {
            auditFindingCollection.page = 1;
            loadAuditFindings();
        });
    });
    bindCollectionControls({
        state: auditFindingCollection,
        reload: loadAuditFindings,
        searchId: "auditFindingSearch",
        pageSizeId: "auditFindingPageSize",
        tableSelector: ".audit-findings-table",
        exportBasePath: "/audit-findings",
        csvButtonId: "auditExportCsv",
        pdfButtonId: "auditExportPdf",
        getExtraParameters: () => ({
            audit_type: auditType,
            station_id: document.getElementById("auditStationFilter").value,
            auditee_team: document.getElementById("auditTeamFilter").value,
            non_conformity: document.getElementById("auditSeverityFilter").value,
            resolution_status: document.getElementById("auditStatusFilter").value,
            date_from: document.getElementById("auditDateFrom").value,
            date_to: document.getElementById("auditDateTo").value
        })
    });
});
