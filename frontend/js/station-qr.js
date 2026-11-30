function openStationQrDialog(station = null) {
    const old = document.getElementById("stationQrDialog");
    if (old) old.remove();
    const dialog = document.createElement("dialog");
    dialog.id = "stationQrDialog";
    dialog.className = "station-qr-dialog";
    const heading = document.createElement("h2");
    heading.textContent = station ? `QR code · ${station.station_name}` : "Station QR labels";
    const description = document.createElement("p");
    description.textContent = station ? `${station.station_code} · Scan the code, then enter this Station ID.` : "Printable QR codes for all stations.";
    const field = document.createElement("label");
    field.textContent = "Server address";
    field.htmlFor = "stationQrBaseUrl";
    const input = document.createElement("input");
    input.id = "stationQrBaseUrl";
    input.type = "url";
    input.required = true;
    input.value = localStorage.getItem("station_qr_base_url") || API_URL;
    const warning = document.createElement("p");
    warning.className = "station-qr-warning";
    warning.setAttribute("role", "status");
    const image = document.createElement("img");
    image.className = "station-qr-image";
    image.alt = station ? `QR code for ${station.station_name}` : "";
    image.hidden = !station;
    const address = document.createElement("a");
    address.className = "station-qr-address";
    address.target = "_blank";
    address.rel = "noopener";
    address.hidden = !station;
    const actions = document.createElement("div");
    actions.className = "station-qr-actions";
    const download = document.createElement("button");
    download.type = "button";
    download.textContent = station ? "Download QR" : "Download all labels (PDF)";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "secondary-button";
    close.textContent = "Close";
    close.addEventListener("click", () => dialog.close());
    actions.append(download, close);
    dialog.append(heading, description, field, input, warning, image, address, actions);
    dialog.addEventListener("close", () => dialog.remove(), {once: true});
    document.body.append(dialog);

    function update() {
        let base;
        try {
            const url = new URL(input.value.trim());
            if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.pathname !== "/" || url.search || url.hash || url.username || url.password) throw new Error();
            base = url.origin;
        } catch (_error) {
            warning.textContent = "Enter a valid server address, for example https://weather.example.org";
            download.disabled = true;
            image.removeAttribute("src");
            address.hidden = true;
            return null;
        }
        localStorage.setItem("station_qr_base_url", base);
        warning.textContent = ["localhost", "127.0.0.1", "::1"].includes(new URL(base).hostname)
            ? "This address works only on this computer. Use a network address or public domain for phone scanning."
            : "";
        download.disabled = false;
        if (station) {
            const params = new URLSearchParams({base_url: base});
            image.src = `${API_URL}/public/stations/${station.station_id}/qr.svg?${params}`;
            address.href = `${base}/app/public-station.html?station=${encodeURIComponent(station.station_id)}`;
            address.textContent = address.href;
            address.hidden = false;
        }
        return base;
    }

    input.addEventListener("input", update);
    download.addEventListener("click", async () => {
        const base = update();
        if (!base) return;
        download.disabled = true;
        try {
            const params = new URLSearchParams({base_url: base});
            const path = station
                ? `/public/stations/${station.station_id}/qr.svg?${params}`
                : `/stations/qr-codes.pdf?${params}`;
            const response = station ? await fetch(`${API_URL}${path}`) : await apiFetch(path);
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to generate QR codes"));
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement("a");
            link.href = url;
            link.download = station ? `station-${station.station_code}-qr.svg` : "station-qr-codes.pdf";
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            warning.textContent = "";
        } catch (error) {
            warning.textContent = error.message;
        } finally {
            download.disabled = false;
        }
    });
    update();
    dialog.showModal();
    input.focus();
}
