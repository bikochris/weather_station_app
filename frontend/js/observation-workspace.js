(() => {
    "use strict";
    const key = name => `station-operations.${name}.v1.${typeof currentUser !== "undefined" && currentUser?.user_id || "guest"}`;
    const read = key => { try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; } };
    const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Local filters still work without storage. */ } };
    const state = () => read(key("observation-filters"));
    const saveState = change => write(key("observation-filters"), {...state(), ...change});
    const clearState = () => write(key("observation-filters"), {});
    const selections = value => String(value || "").split("|").filter(Boolean);
    const validSelection = (select, value) => {
        const available = new Set([...select.options].map(option => option.value));
        select.value = selections(value).filter(item => available.has(item)).join("|");
    };
    function mountViews(form, capture, apply) {
        const field = document.createElement("div"); field.className = "field observation-saved-views";
        const label = document.createElement("label"); label.textContent = "Saved view";
        const select = document.createElement("select"); select.setAttribute("aria-label", "Saved observation view");
        const name = document.createElement("input"); name.placeholder = "View name"; name.maxLength = 60;
        name.setAttribute("aria-label", "New view name");
        const save = document.createElement("button"); save.type = "button"; save.className = "secondary-button"; save.textContent = "Save view";
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary-button"; remove.textContent = "Delete view";
        const controls = document.createElement("div"); controls.className = "observation-view-controls";
        controls.append(name, save, remove); field.append(label, select, controls); form.append(field);
        const refresh = chosen => {
            const views = read(key("observation-views"));
            select.replaceChildren(new Option("Choose a view", ""),
                ...Object.keys(views).sort((a, b) => a.localeCompare(b)).map(value => new Option(value, value)));
            select.value = chosen || ""; remove.disabled = !select.value;
        };
        select.addEventListener("change", () => {
            remove.disabled = !select.value;
            if (select.value) { const view = read(key("observation-views"))[select.value]; if (view) apply(view); }
        });
        save.addEventListener("click", () => {
            const title = name.value.trim(); if (!title) { name.focus(); return; }
            const views = read(key("observation-views")); views[title] = capture(); write(key("observation-views"), views); refresh(title); name.value = "";
        });
        remove.addEventListener("click", () => {
            if (!select.value) return;
            const views = read(key("observation-views")); delete views[select.value]; write(key("observation-views"), views); refresh();
        });
        refresh();
    }
    window.observationWorkspace = {state, saveState, clearState, validSelection, mountViews};
})();
