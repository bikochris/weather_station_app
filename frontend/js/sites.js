const siteCollection = createCollectionState("site_name", "asc");
let siteOrigin = null;
let siteOriginSite = null;
let siteOriginSearchTimer = null;
let siteOriginSearchRequest = 0;

function siteParameters() {
    return {
        district: document.getElementById("districtFilter")?.value || "",
        status: document.getElementById("siteStatusFilter").value,
        ...(siteOrigin || {})
    };
}


function renderSiteSummary(summary) {
    setMetric("totalSitesMetric", summary.total_sites || 0);
    setMetric("siteStationsMetric", summary.stations || 0);
    setMetric("sharedSitesMetric", summary.shared_sites || 0);
    setMetric("singleSitesMetric", summary.single_station_sites || 0);
}


function siteOriginLabel(site) {
    const location = [site.district, site.sector].filter(Boolean).join(", ");
    return [site.site_name, location, site.site_code].filter(Boolean).join(" · ");
}


function validSiteCoordinates(site) {
    return site.latitude !== null && site.latitude !== "" &&
        site.longitude !== null && site.longitude !== "" &&
        Number.isFinite(Number(site.latitude)) && Number.isFinite(Number(site.longitude));
}


function hideSiteOriginSuggestions() {
    const suggestions = document.getElementById("siteOriginSuggestions");
    suggestions.replaceChildren();
    suggestions.hidden = true;
    document.getElementById("siteOriginSearch").setAttribute("aria-expanded", "false");
}


function useSiteAsOrigin(site) {
    const message = document.getElementById("siteLocationMessage");
    if (!validSiteCoordinates(site)) {
        setMessage(message, `${site.site_name} does not have saved latitude and longitude, so nearest sites cannot be calculated.`, "error");
        return;
    }
    siteOrigin = {latitude: Number(site.latitude), longitude: Number(site.longitude)};
    siteOriginSite = site;
    document.getElementById("siteOriginSearch").value = siteOriginLabel(site);
    document.getElementById("originLatitude").value = siteOrigin.latitude;
    document.getElementById("originLongitude").value = siteOrigin.longitude;
    hideSiteOriginSuggestions();
    siteCollection.page = 1;
    siteCollection.sortBy = "distance_km";
    siteCollection.sortOrder = "asc";
    setMessage(
        message,
        `Nearest sites to ${site.site_name}${site.district ? `, ${site.district}` : ""}. The selected site is shown at 0.00 km; distances are straight-line kilometres.`,
        "success"
    );
    loadSites();
}


function renderSiteOriginSuggestions(items, term) {
    const suggestions = document.getElementById("siteOriginSuggestions");
    const search = document.getElementById("siteOriginSearch");
    suggestions.replaceChildren();
    if (!items.length) {
        const empty = document.createElement("p");
        empty.className = "site-origin-empty";
        empty.textContent = `No sites match “${term}”.`;
        suggestions.appendChild(empty);
    } else {
        items.forEach((site) => {
            const choice = document.createElement("button");
            choice.type = "button";
            choice.className = "site-origin-choice";
            choice.setAttribute("role", "option");
            choice.setAttribute("aria-selected", "false");
            choice.disabled = !validSiteCoordinates(site);
            const name = document.createElement("strong");
            name.textContent = site.site_name;
            const details = document.createElement("span");
            const location = [site.district, site.sector].filter(Boolean).join(", ");
            details.textContent = [location, site.station_count ? `${site.station_count} station${site.station_count === 1 ? "" : "s"}` : "", validSiteCoordinates(site) ? "" : "Location unavailable"].filter(Boolean).join(" · ");
            choice.append(name, details);
            choice.addEventListener("mousedown", (event) => event.preventDefault());
            choice.addEventListener("click", () => useSiteAsOrigin(site));
            suggestions.appendChild(choice);
        });
    }
    suggestions.hidden = false;
    search.setAttribute("aria-expanded", "true");
}


async function loadSiteOriginSuggestions(term) {
    const query = term.trim();
    const request = ++siteOriginSearchRequest;
    if (query.length < 2) {
        hideSiteOriginSuggestions();
        return;
    }
    const parameters = buildQuery({
        page: 1,
        page_size: 10,
        search: query,
        sort_by: "site_name",
        sort_order: "asc"
    });
    const response = await apiFetch(`/sites?${parameters}`);
    if (request !== siteOriginSearchRequest) return;
    if (!response.ok) {
        hideSiteOriginSuggestions();
        setMessage(document.getElementById("siteLocationMessage"), await getErrorMessage(response, "Unable to search sites"), "error");
        return;
    }
    const result = await response.json();
    if (request === siteOriginSearchRequest) renderSiteOriginSuggestions(result.items || [], query);
}


function appendSiteStations(row, site) {
    const cell = appendCell(row, "");
    const list = document.createElement("div");
    list.className = "site-station-list";
    site.stations.forEach((station) => {
        const item = document.createElement("div");
        const name = document.createElement("a");
        name.href = `station-profile.html?station_id=${encodeURIComponent(station.station_id)}`;
        name.textContent = `${station.station_code} - ${station.station_name}`;
        const details = document.createElement("small");
        details.textContent = `${station.station_category} · ${station.status}`;
        item.append(name, details);
        list.appendChild(item);
    });
    cell.appendChild(list);
}


async function loadSites() {
    const table = document.getElementById("siteTable");
    locationMap.setLoading(table);
    showTableMessage(table, 12, "Loading sites...");
    const parameters = collectionParameters(siteCollection, siteParameters());
    const response = await apiFetch(`/sites?${parameters}`);
    if (!response.ok) {
        showTableMessage(table, 12, await getErrorMessage(response, "Unable to load sites"));
        return;
    }
    const result = await response.json();
    locationMap.bindResults(table, result.items, "Sites", "/sites", parameters);
    renderSiteSummary(result.summary);
    renderPagination("sitePagination", result, siteCollection, loadSites);
    table.replaceChildren();
    if (!result.items.length) {
        showTableMessage(table, 12, "No sites match the current filters.");
        return;
    }
    result.items.forEach((site) => {
        const row = document.createElement("tr");
        appendCell(row, site.site_code);
        const name = appendCell(row, site.site_name);
        locationMap.appendButton(name, site);
        const distance = appendCell(row, siteOrigin ? (site.distance_km == null ? "Unknown" : site.distance_km.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})) : "-");
        distance.title = "Straight-line distance, not road distance";
        appendCell(row, site.latitude);
        appendCell(row, site.longitude);
        appendCell(row, `${site.altitude} m`);
        appendCell(row, site.province);
        appendCell(row, site.district);
        appendCell(row, site.sector);
        appendCell(row, site.station_count);
        appendCell(row, site.status_summary);
        appendSiteStations(row, site);
        table.appendChild(row);
    });
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    const siteOriginSearch = document.getElementById("siteOriginSearch");
    siteOriginSearch.addEventListener("input", () => {
        if (siteOriginSite && siteOriginSearch.value !== siteOriginLabel(siteOriginSite)) {
            siteOrigin = null;
            siteOriginSite = null;
        }
        window.clearTimeout(siteOriginSearchTimer);
        siteOriginSearchTimer = window.setTimeout(() => loadSiteOriginSuggestions(siteOriginSearch.value), 250);
    });
    siteOriginSearch.addEventListener("keydown", (event) => {
        if (event.key === "Escape") hideSiteOriginSuggestions();
    });
    document.addEventListener("click", (event) => {
        if (!event.target.closest(".site-origin-combobox")) hideSiteOriginSuggestions();
    });
    document.getElementById("siteLocationSearch").addEventListener("submit", event => {
        event.preventDefault();
        siteOrigin = {
            latitude: Number(document.getElementById("originLatitude").value),
            longitude: Number(document.getElementById("originLongitude").value)
        };
        siteOriginSite = null;
        siteOriginSearch.value = "";
        hideSiteOriginSuggestions();
        siteCollection.page = 1;
        siteCollection.sortBy = "distance_km";
        siteCollection.sortOrder = "asc";
        setMessage(document.getElementById("siteLocationMessage"), `Nearest sites to ${siteOrigin.latitude}, ${siteOrigin.longitude}. Distances are straight-line kilometres.`, "success");
        loadSites();
    });
    document.getElementById("clearSiteLocation").addEventListener("click", () => {
        siteOrigin = null;
        siteOriginSite = null;
        document.getElementById("siteLocationSearch").reset();
        hideSiteOriginSuggestions();
        document.getElementById("siteLocationMessage").textContent = "";
        siteCollection.page = 1;
        siteCollection.sortBy = "site_name";
        siteCollection.sortOrder = "asc";
        loadSites();
    });
    const stationsResponse = await apiFetch("/stations");
    if (stationsResponse.ok) setupDistrictFilter(
        document.querySelector(".table-tools"), await stationsResponse.json(),
        () => { siteCollection.page = 1; loadSites(); }
    );
    document.getElementById("refreshSites").addEventListener("click", loadSites);
    document.getElementById("siteStatusFilter").addEventListener("change", () => {
        siteCollection.page = 1;
        loadSites();
    });
    bindCollectionControls({
        state: siteCollection,
        reload: loadSites,
        searchId: "siteSearch",
        pageSizeId: "sitePageSize",
        tableSelector: ".site-table",
        exportBasePath: "/sites",
        csvButtonId: "siteExportCsv",
        pdfButtonId: "siteExportPdf",
        getExtraParameters: siteParameters
    });
    await loadSites();
});
