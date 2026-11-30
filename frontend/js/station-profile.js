const profileId = Number(new URLSearchParams(location.search).get("station_id"));
const stationPhotoViews = [["station", "Station"]];
const stationPhotoSlots = new Map();
const stationPhotoUrls = new Map();

function updatePhotoCount() {
    const count = [...stationPhotoSlots.values()].filter(slot => slot.hasPhoto).length;
    document.getElementById("profilePhotoCount").textContent = `${count} / ${stationPhotoSlots.size} photos`;
}

function photoMessage(message, error = false) {
    const element = document.getElementById("profilePhotoMessage");
    element.textContent = message;
    element.classList.toggle("profile-photo-error", error);
}

function updatePhotoSlot(view, metadata = null, url = null) {
    const slot = stationPhotoSlots.get(view);
    const oldUrl = stationPhotoUrls.get(view);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    stationPhotoUrls.delete(view);
    slot.image.removeAttribute("src");
    slot.image.hidden = true;
    slot.placeholder.hidden = false;
    slot.placeholder.textContent = metadata ? "Photo unavailable" : "No photo uploaded";
    slot.meta.textContent = metadata
        ? `${metadata.original_filename} | ${metadata.uploaded_by_username || "Former user"} | ${profileDate(metadata.uploaded_at)}`
        : "";
    slot.upload.textContent = metadata ? "Replace" : "Upload";
    slot.remove.hidden = !metadata || slot.readOnly;
    slot.viewButton.hidden = !url;
    slot.hasPhoto = Boolean(metadata);
    updatePhotoCount();
    if (url) {
        stationPhotoUrls.set(view, url);
        slot.image.src = url;
        slot.image.hidden = false;
        slot.placeholder.hidden = true;
    }
}

async function showStationPhoto(view, metadata) {
    const response = await apiFetch(`/stations/${profileId}/photos/${view}`);
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load station photo"));
    updatePhotoSlot(view, metadata, URL.createObjectURL(await response.blob()));
}

function createPhotoSlot(view, label, stationName) {
    const readOnly = isReadOnlyAllUser();
    const item = document.createElement("article");
    item.className = "profile-photo-item";
    const frame = document.createElement("div");
    frame.className = "profile-photo-frame";
    const image = document.createElement("img");
    image.alt = `${label} of ${stationName}`;
    image.hidden = true;
    const placeholder = document.createElement("span");
    placeholder.className = "profile-photo-placeholder";
    placeholder.textContent = "No photo uploaded";
    frame.append(image, placeholder);
    const details = document.createElement("div");
    details.className = "profile-photo-details";
    const title = document.createElement("h4");
    title.textContent = label;
    const meta = document.createElement("small");
    meta.className = "profile-photo-meta";
    details.append(title, meta);
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "secondary-button profile-photo-view";
    viewButton.textContent = "View full size";
    viewButton.hidden = true;
    details.append(viewButton);
    const actions = document.createElement("div");
    actions.className = "profile-photo-actions";
    actions.hidden = readOnly;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
    input.hidden = true;
    input.setAttribute("aria-label", `${label} photo file`);
    const upload = document.createElement("button");
    upload.type = "button";
    upload.className = "secondary-button compact-button";
    upload.textContent = "Upload";
    upload.hidden = readOnly;
    upload.addEventListener("click", () => input.click());
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-button compact-button";
    remove.textContent = "Remove";
    remove.hidden = true;
    actions.append(input, upload, remove);
    details.append(actions);
    item.append(frame, details);
    stationPhotoSlots.set(view, {image, placeholder, meta, upload, remove, viewButton, readOnly, hasPhoto: false});
    viewButton.addEventListener("click", () => {
        if (!stationPhotoUrls.has(view)) return;
        const dialog = document.createElement("dialog");
        dialog.className = "profile-photo-dialog";
        const header = document.createElement("div");
        header.className = "profile-photo-dialog-header";
        const heading = document.createElement("strong");
        heading.textContent = `${label} · ${stationName}`;
        const close = document.createElement("button");
        close.type = "button";
        close.className = "secondary-button";
        close.textContent = "Close";
        close.addEventListener("click", () => dialog.close());
        header.append(heading, close);
        const fullImage = document.createElement("img");
        fullImage.alt = image.alt;
        fullImage.src = stationPhotoUrls.get(view);
        dialog.append(header, fullImage);
        dialog.addEventListener("close", () => dialog.remove(), {once: true});
        document.body.append(dialog);
        dialog.showModal();
        close.focus();
    });
    input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) return;
        input.value = "";
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
            photoMessage("Choose a JPG, PNG, or WebP image up to 10 MB.", true);
            return;
        }
        upload.disabled = true;
        photoMessage(`Uploading ${label.toLowerCase()}...`);
        try {
            const query = new URLSearchParams({filename: file.name});
            const response = await apiFetch(`/stations/${profileId}/photos/${view}?${query}`, {
                method: "POST", headers: {"Content-Type": file.type}, body: file
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to upload photo"));
            const metadata = await response.json();
            updatePhotoSlot(view, metadata);
            await showStationPhoto(view, metadata);
            photoMessage(`${label} saved.`);
        } catch (error) {
            photoMessage(error.message, true);
        } finally {
            upload.disabled = false;
        }
    });
    remove.addEventListener("click", async () => {
        if (!confirm(`Remove the ${label.toLowerCase()} photo?`)) return;
        remove.disabled = true;
        try {
            const response = await apiFetch(`/stations/${profileId}/photos/${view}`, {method: "DELETE"});
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to remove photo"));
            updatePhotoSlot(view);
            photoMessage(`${label} removed.`);
        } catch (error) {
            photoMessage(error.message, true);
        } finally {
            remove.disabled = false;
        }
    });
    return item;
}

async function loadStationPhotos(station) {
    const grid = document.getElementById("profilePhotoGrid");
    grid.replaceChildren();
    stationPhotoSlots.clear();
    const views = station.station_category === "Automatic Weather station" || station.station_category === "Automatic Rain Gauge"
        ? [...stationPhotoViews, ["inside_box", "Inside box"]] : stationPhotoViews;
    views.forEach(([view, label]) => grid.append(createPhotoSlot(view, label, station.station_name)));
    updatePhotoCount();
    try {
        const data = await profileGet(`/stations/${profileId}/photos`);
        await Promise.all((data.items || []).map(async metadata => {
            if (!stationPhotoSlots.has(metadata.photo_view)) return;
            try {
                await showStationPhoto(metadata.photo_view, metadata);
            } catch (_error) {
                updatePhotoSlot(metadata.photo_view, metadata);
            }
        }));
    } catch (error) {
        photoMessage(error.message, true);
    }
}

window.addEventListener("pagehide", () => {
    stationPhotoUrls.forEach(url => URL.revokeObjectURL(url));
    stationPhotoUrls.clear();
});

function profileText(value) {
    return value === null || value === undefined || value === "" ? "-" : String(value);
}

function profileDate(value) {
    return value ? String(value).replace("T", " ").slice(0, 16) : "-";
}

function profileEmpty(target, message) {
    target.replaceChildren();
    const note = document.createElement("p");
    note.className = "profile-note profile-empty";
    note.textContent = message;
    target.append(note);
}

function profileTable(target, rows, columns, total, emptyMessage) {
    target.replaceChildren();
    if (!rows.length) return profileEmpty(target, emptyMessage);
    if (total !== undefined) {
        const count = document.createElement("p");
        count.className = "profile-note";
        count.textContent = `${total} record${total === 1 ? "" : "s"}${total > 25 ? ", showing 25 initially" : ""}`;
        target.append(count);
    }
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    const table = document.createElement("table");
    table.style.minWidth = `${Math.max(460, columns.length * 125)}px`;
    const head = document.createElement("thead");
    const header = document.createElement("tr");
    columns.forEach(([label]) => {
        const th = document.createElement("th");
        th.textContent = label;
        header.append(th);
    });
    head.append(header);
    const body = document.createElement("tbody");
    function appendRow(row) {
        const tr = document.createElement("tr");
        columns.forEach(([, value]) => {
            const cell = document.createElement("td");
            cell.textContent = profileText(value(row));
            tr.append(cell);
        });
        body.append(tr);
    }
    rows.slice(0, 25).forEach(appendRow);
    table.append(head, body);
    wrap.append(table);
    target.append(wrap);
    if (rows.length > 25) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "secondary-button compact-button profile-more";
        let shown = 25;
        more.textContent = `Show more (${rows.length - shown} remaining)`;
        more.addEventListener("click", () => {
            rows.slice(shown, shown + 25).forEach(appendRow);
            shown = Math.min(shown + 25, rows.length);
            if (shown === rows.length) more.remove();
            else more.textContent = `Show more (${rows.length - shown} remaining)`;
        });
        target.append(more);
    }
}

async function profileGet(path) {
    const response = await apiFetch(path);
    if (!response.ok) throw new Error(await getErrorMessage(response, `Unable to load ${path}`));
    return response.json();
}

async function profileSection(targetId, path, render) {
    const target = document.getElementById(targetId);
    profileEmpty(target, "Loading...");
    try {
        const data = await profileGet(path);
        if (data.pages > 1 && Array.isArray(data.items)) {
            for (let page = 2; page <= data.pages; page++) {
                const next = new URL(path, location.origin);
                next.searchParams.set("page", String(page));
                const result = await profileGet(next.pathname + next.search);
                data.items.push(...result.items);
            }
        }
        render(target, Array.isArray(data) ? {items: data, total: data.length} : data);
    } catch (error) {
        profileEmpty(target, error.message);
        if (targetId === "profileObservationsContent") {
            document.getElementById("profileObservationsSummary").textContent = "Observations unavailable";
        }
    }
}

let currentSiteContacts = [];
let editingSiteContactId = null;

function renderSiteContacts(contacts) {
    currentSiteContacts = contacts;
    const list = document.getElementById("profileContactList");
    const empty = document.getElementById("profileContactEmpty");
    list.replaceChildren();
    empty.hidden = contacts.length > 0;
    empty.textContent = "No site contacts recorded.";
    document.getElementById("profileContactAdd").hidden = isReadOnlyAllUser();
    document.getElementById("profileContactForm").hidden = true;
    contacts.forEach((contact) => {
        const row = document.createElement("div");
        row.className = "profile-contact-row";
        const details = document.createElement("dl");
        details.className = "profile-contact-details";
        [["Function", contact.function], ["Name", contact.name], ["Contact number", contact.contact_number]]
            .forEach(([label, value]) => {
                const field = document.createElement("div");
                const term = document.createElement("dt");
                term.textContent = label;
                const description = document.createElement("dd");
                if (label === "Contact number") {
                    const phone = document.createElement("a");
                    phone.href = `tel:${value.replace(/[^+\d]/g, "")}`;
                    phone.textContent = value;
                    description.append(phone);
                } else description.textContent = value;
                field.append(term, description);
                details.append(field);
            });
        row.append(details);
        if (!isReadOnlyAllUser()) {
            const actions = document.createElement("div");
            actions.className = "profile-contact-row-actions";
            const edit = document.createElement("button");
            edit.type = "button";
            edit.className = "secondary-button compact-button";
            edit.textContent = "Edit";
            edit.setAttribute("aria-label", `Edit ${contact.name}`);
            edit.addEventListener("click", () => openSiteContactForm(contact));
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "danger-button compact-button";
            remove.textContent = "Remove";
            remove.setAttribute("aria-label", `Remove ${contact.name}`);
            remove.addEventListener("click", () => removeSiteContact(contact));
            actions.append(edit, remove);
            row.append(actions);
        }
        list.append(row);
    });
}

function openSiteContactForm(contact = null) {
    editingSiteContactId = contact?.contact_id ?? null;
    document.getElementById("profileContactFunctionInput").value = contact?.function || "";
    document.getElementById("profileContactNameInput").value = contact?.name || "";
    document.getElementById("profileContactNumberInput").value = contact?.contact_number || "";
    document.getElementById("profileContactSave").textContent = contact ? "Save changes" : "Add contact";
    document.getElementById("profileContactForm").hidden = false;
    document.getElementById("profileContactMessage").textContent = "";
    document.getElementById("profileContactFunctionInput").focus();
}

async function refreshSiteContacts() {
    const data = await profileGet(`/stations/${profileId}/site-contact`);
    renderSiteContacts(data.contacts || (data.contact ? [data.contact] : []));
}

async function removeSiteContact(contact) {
    if (!window.confirm(`Remove ${contact.name} from this site?`)) return;
    const message = document.getElementById("profileContactMessage");
    try {
        const response = await apiFetch(`/stations/${profileId}/site-contacts/${contact.contact_id}`, {
            method: "DELETE", requiresEditReason: true
        });
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to remove site contact"));
        await refreshSiteContacts();
        message.textContent = "Site contact removed.";
    } catch (error) {
        message.textContent = error.message;
        message.classList.add("profile-photo-error");
    }
}

async function loadSiteContact() {
    const add = document.getElementById("profileContactAdd");
    const form = document.getElementById("profileContactForm");
    const message = document.getElementById("profileContactMessage");
    const functionInput = document.getElementById("profileContactFunctionInput");
    const nameInput = document.getElementById("profileContactNameInput");
    const numberInput = document.getElementById("profileContactNumberInput");
    add.addEventListener("click", () => openSiteContactForm());
    document.getElementById("profileContactCancel").addEventListener("click", () => {
        form.hidden = true;
        editingSiteContactId = null;
        message.textContent = "";
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const save = document.getElementById("profileContactSave");
        save.disabled = true;
        message.textContent = "Saving contact...";
        message.classList.remove("profile-photo-error");
        try {
            const editing = editingSiteContactId !== null;
            const path = editing
                ? `/stations/${profileId}/site-contacts/${editingSiteContactId}`
                : `/stations/${profileId}/site-contacts`;
            const response = await apiFetch(path, {
                method: editing ? "PUT" : "POST", requiresEditReason: editing,
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({function: functionInput.value.trim(), name: nameInput.value.trim(),
                    contact_number: numberInput.value.trim()})
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to save site contact"));
            await refreshSiteContacts();
            editingSiteContactId = null;
            message.textContent = "Site contact saved.";
        } catch (error) {
            message.textContent = error.message;
            message.classList.add("profile-photo-error");
        } finally {
            save.disabled = false;
        }
    });
    try {
        await refreshSiteContacts();
    } catch (error) {
        document.getElementById("profileContactEmpty").textContent = error.message;
        message.textContent = "";
    }
}

function profileDetails(station, colocated) {
    document.title = `${station.station_name} | Station profile`;
    document.getElementById("profileTitle").textContent = station.station_name;
    const qrButton = document.getElementById("profileQrButton");
    qrButton.hidden = false;
    qrButton.onclick = () => openStationQrDialog(station);
    document.getElementById("profileSubtitle").textContent = `${station.station_code} · ${station.station_category || "Unclassified"}`;
    document.getElementById("profileDistrict").textContent = profileText(station.district);
    document.getElementById("profileElevation").textContent = station.altitude == null ? "-" : `${station.altitude} m`;
    const status = document.getElementById("profileStatus");
    status.textContent = station.status;
    status.dataset.status = station.status;
    const facts = document.getElementById("profileFacts");
    for (const [label, value] of [
        ["Station ID", station.station_code], ["Category", station.station_category],
        ["Province", station.province], ["District", station.district], ["Sector", station.sector],
        ["Latitude", station.latitude], ["Longitude", station.longitude], ["Altitude (m)", station.altitude],
        ["Radio modem SIM", station.modem_sim_number],
        ["Registered", profileDate(station.created_at)], ["Recorded by", station.recorded_by],
        ["Comment", station.comment], ["Planned action", station.action]
    ]) {
        if (["Comment", "Planned action", "Recorded by", "Radio modem SIM"].includes(label) && !value) continue;
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        dd.textContent = profileText(value);
        facts.append(dt, dd);
    }
    const site = document.getElementById("profileColocated");
    if (colocated.length) {
        const label = document.createElement("h4");
        label.textContent = "Other stations at this site";
        site.append(label);
        const list = document.createElement("div");
        list.className = "profile-site-list";
        colocated.forEach(row => {
            const link = document.createElement("a");
            link.href = `station-profile.html?station_id=${encodeURIComponent(row.station_id)}`;
            link.textContent = `${row.station_name} (${row.station_category})`;
            list.append(link);
        });
        site.append(list);
    }
    const lat = Number(station.latitude), lng = Number(station.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && window.L) {
        document.getElementById("profileMapMeta").textContent = `${lat.toFixed(4)}, ${lng.toFixed(4)} | ${profileText(station.altitude)} m`;
        const map = L.map("profileMap", {scrollWheelZoom: false}).setView([lat, lng], 11);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution: '&copy; OpenStreetMap contributors', maxZoom: 18
        }).addTo(map);
        const popup = document.createElement("span");
        popup.textContent = station.station_name;
        L.circleMarker([lat, lng], {radius: 8, color: "#0a5e79", fillColor: "#26b6a5", fillOpacity: 0.9})
            .addTo(map).bindPopup(popup);
    } else {
        profileEmpty(document.getElementById("profileMap"), "No map coordinates recorded.");
        document.getElementById("profileMapMeta").hidden = true;
    }
}

function initializeProfileNavigation() {
    const links = [...document.querySelectorAll(".profile-jump a")];
    const sections = links.map(link => document.querySelector(link.getAttribute("href")));
    let pending = false;
    function update() {
        pending = false;
        let current = 0;
        sections.forEach((section, index) => {
            if (section.getBoundingClientRect().top <= 180) current = index;
        });
        links.forEach((link, index) => {
            link.classList.toggle("active", index === current);
            if (index === current) link.setAttribute("aria-current", "location");
            else link.removeAttribute("aria-current");
        });
    }
    window.addEventListener("scroll", () => {
        if (!pending) {
            pending = true;
            requestAnimationFrame(update);
        }
    }, {passive: true});
    update();
}

async function loadStationProfile() {
    initializeShell();
    initializeProfileNavigation();
    if (!await requireSession()) return;
    if (!Number.isInteger(profileId) || profileId <= 0) {
        document.getElementById("profileTitle").textContent = "Station not selected";
        document.getElementById("profileError").textContent = "Open a station from the Stations list.";
        return;
    }
    let station;
    try {
        const result = await profileGet(`/stations/${profileId}/profile`);
        station = result.station;
        profileDetails(station, result.colocated);
    } catch (error) {
        document.getElementById("profileTitle").textContent = "Station unavailable";
        document.getElementById("profileError").textContent = error.message;
        return;
    }
    const id = encodeURIComponent(profileId);
    const code = encodeURIComponent(station.station_code);
    const jobs = [
        loadSiteContact(),
        loadStationPhotos(station),
        profileSection("profileObservationsContent", `/observation-analysis/station-summary/${code}`, (target, data) => {
            document.getElementById("profileObservationsSummary").textContent = `${data.total_readings.toLocaleString()} numeric readings from uploaded files`;
            document.getElementById("profileReadingCount").textContent = data.total_readings.toLocaleString();
            profileTable(target, data.elements, [
                ["Element", row => row.element_id], ["Readings", row => row.readings.toLocaleString()],
                ["First", row => profileDate(row.first_at)], ["Latest", row => profileDate(row.latest_at)],
                ["Latest value", row => row.latest_value]
            ], undefined, "No uploaded numeric observations for this station.");
            if (data.warnings?.length) {
                const note = document.createElement("p");
                note.className = "profile-note";
                note.textContent = data.warnings.join(" ");
                target.append(note);
            }
        }),
        profileSection("profileInstrumentsContent", `/station-instruments?station_id=${id}`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Instrument", row => row.instrument_name], ["Model", row => row.model],
                ["Serial number", row => row.serial_number], ["Status", row => row.status],
                ["Installed", row => profileDate(row.installation_date)],
                ["Calibration due", row => profileDate(row.recommended_calibration_date)],
                ["Replacement due", row => profileDate(row.recommended_replacement_date)]
            ], data.total, "No installed instruments recorded.")),
        profileSection("profileMaintenanceContent", `/maintenance?station_id=${id}`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Date", row => profileDate(row.maintenance_date)], ["Issue", row => row.issue],
                ["Work done", row => row.activity_done], ["Recommendations", row => row.recommendations],
                ["Technicians", row => row.technicians]
            ], data.total, "No maintenance records for this station.")),
        profileSection("profileInspectionsContent", `/station-inspections?station_id=${id}`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Date", row => profileDate(row.inspection_date)], ["Finding", row => row.finding],
                ["Stage", row => row.workflow_stage], ["Status", row => row.status],
                ["Reason", row => row.not_solved_reason]
            ], data.total, "No inspections recorded for this station.")),
        profileSection("profileQualityContent", `/suspected-data?station_id=${id}`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Reported", row => profileDate(row.reported_at)], ["Issue", row => row.issue],
                ["Description", row => row.description], ["Status", row => row.status],
                ["Resolution", row => row.how_solved || row.final_comment]
            ], data.total, "No suspected-data issues recorded.")),
        profileSection("profileInternalAudits", `/audit-findings?audit_type=Internal&station_id=${id}&page=1&page_size=25`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Reported", row => profileDate(row.reported_at)], ["Finding", row => row.identified_issue],
                ["Category", row => row.non_conformity], ["Auditee team", row => row.auditee_team],
                ["Status", row => row.resolution_status],
                ["Resolution / review", row => row.auditor_review_comment || row.resolution_taken]
            ], data.total, "No internal audit findings for this station.")),
        profileSection("profileExternalAudits", `/audit-findings?audit_type=External&station_id=${id}&page=1&page_size=25`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Reported", row => profileDate(row.reported_at)], ["Finding", row => row.identified_issue],
                ["Category", row => row.non_conformity], ["Auditee team", row => row.auditee_team],
                ["Status", row => row.resolution_status],
                ["Resolution / review", row => row.auditor_review_comment || row.resolution_taken]
            ], data.total, "No external audit findings for this station.")),
        profileSection("profilePerformanceContent", `/station-performance?station_id=${id}`, (target, data) => {
            profileTable(target, data.items || [], [
                ["Month", row => profileDate(row.report_month).slice(0, 7)],
                ["Score (%)", row => row.score], ["Notes", row => row.notes]
            ], data.total, "No monthly performance records.");
        }),
        profileSection("profileVisitors", `/station-visitors?station_id=${id}`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Date", row => profileDate(row.visit_date)], ["Visitor", row => row.institution],
                ["Purpose", row => row.mission], ["People", row => row.visitor_count]
            ], data.items?.length, "No visitor records."))
    ];
    jobs.push(profileSection("profileUploadPerformance", `/performance-upload/results?station_code=${code}`, (target, data) => {
        const latest = data.items?.[0];
        document.getElementById("profileAvailability").textContent = latest?.overall_percent == null
            ? "-" : `${latest.overall_percent}%`;
        profileTable(target, data.items || [], [
            ["Month", row => row.report_month], ["Available", row => row.daily_available + row.hourly_available],
            ["Expected", row => row.daily_expected + row.hourly_expected],
            ["Availability (%)", row => row.overall_percent],
            ["Passed (%)", row => row.qc_passed_percent],
            ["None (%)", row => row.qc_none_percent],
            ["Failed (%)", row => row.qc_failed_percent]
        ], data.items?.length, "No uploaded availability results.");
        const relevant = new Set((data.items || []).map(row => row.run_id));
        const runs = (data.runs || []).filter(run => relevant.has(run.run_id));
        if (runs.length) {
            const heading = document.createElement("h5");
            heading.textContent = "Source uploads";
            target.append(heading);
            const block = document.createElement("div");
            target.append(block);
            profileTable(block, runs, [
                ["File", row => row.filename], ["Uploaded", row => profileDate(row.created_at)],
                ["By", row => row.created_by_username]
            ], runs.length, "No source uploads.");
        }
    }));
    if (canAccessVolunteerData()) {
        document.getElementById("profileVolunteerBlock").hidden = false;
        jobs.push(profileSection("profileVolunteers", `/station-volunteers?station_id=${id}&page=1&page_size=100`, (target, data) =>
            profileTable(target, data.items || [], [
                ["Name", row => row.volunteer_name], ["Account type", row => row.account_type],
                ["Phone", row => row.mobile_phone]
            ], data.total, "No station volunteers recorded.")));
    }
    await Promise.allSettled(jobs);
}

document.addEventListener("DOMContentLoaded", loadStationProfile);
