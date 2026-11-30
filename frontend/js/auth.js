function showAuthSection(sectionId) {
    document.getElementById("loginSection").hidden = sectionId !== "loginSection";
    document.getElementById("setupSection").hidden = sectionId !== "setupSection";
    document.getElementById("passwordChangeSection").hidden =
        sectionId !== "passwordChangeSection";
}


async function loadAuthState() {
    if (getAccessToken()) {
        const response = await apiFetch("/auth/me");
        if (response.ok) {
            const user = await response.json();
            if (user.must_change_password) {
                showAuthSection("passwordChangeSection");
                return;
            }
            window.location.href = "index.html";
            return;
        }
    }

    try {
        const response = await fetch(`${API_URL}/auth/status`);
        if (!response.ok) {
            throw new Error(await getErrorMessage(response, "Unable to check setup status"));
        }
        const status = await response.json();
        showAuthSection(status.needs_setup ? "setupSection" : "loginSection");
    } catch (error) {
        showAuthSection("loginSection");
        setMessage(document.getElementById("loginMessage"), error.message, "error");
    }
}


document.addEventListener("DOMContentLoaded", () => {
    const loginPassword = document.getElementById("loginPassword");
    const togglePassword = document.getElementById("toggleLoginPassword");
    togglePassword.addEventListener("click", () => {
        const visible = loginPassword.type === "password";
        loginPassword.type = visible ? "text" : "password";
        togglePassword.textContent = visible ? "Hide" : "Show";
        togglePassword.setAttribute("aria-label", visible ? "Hide password" : "Show password");
        togglePassword.setAttribute("aria-pressed", String(visible));
        loginPassword.focus();
    });
    loginPassword.addEventListener("keyup", event => {
        document.getElementById("capsLockNotice").hidden = !event.getModifierState("CapsLock");
    });
    loginPassword.addEventListener("blur", () => {
        document.getElementById("capsLockNotice").hidden = true;
    });
    document.getElementById("loginForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("loginMessage");
        const submit = document.getElementById("loginSubmit");
        if (submit.disabled) return;
        submit.disabled = true;
        submit.classList.add("is-loading");
        submit.querySelector(".auth-submit-label").textContent = "Signing in";
        setMessage(message, "");

        try {
            const response = await fetch(`${API_URL}/auth/login`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    username: document.getElementById("loginUsername").value.trim(),
                    password: document.getElementById("loginPassword").value
                })
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to sign in"));
            }
            const result = await response.json();
            saveAccessToken(result.access_token);
            if (result.user.must_change_password) {
                document.getElementById("loginForm").reset();
                showAuthSection("passwordChangeSection");
                return;
            }
            window.location.href = "index.html";
        } catch (error) {
            setMessage(message, error.message, "error");
        } finally {
            submit.disabled = false;
            submit.classList.remove("is-loading");
            submit.querySelector(".auth-submit-label").textContent = "Sign in";
        }
    });

    document.getElementById("setupForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("setupMessage");
        const password = document.getElementById("setupPassword").value;
        const confirmation = document.getElementById("setupPasswordConfirm").value;

        if (password !== confirmation) {
            setMessage(message, "Passwords do not match.", "error");
            return;
        }

        setMessage(message, "Creating administrator...");
        try {
            const response = await fetch(`${API_URL}/auth/bootstrap`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    full_name: document.getElementById("setupFullName").value.trim(),
                    username: document.getElementById("setupUsername").value.trim(),
                    email: document.getElementById("setupEmail").value.trim() || null,
                    password
                })
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to create administrator"));
            }
            document.getElementById("loginUsername").value =
                document.getElementById("setupUsername").value.trim();
            showAuthSection("loginSection");
            setMessage(
                document.getElementById("loginMessage"),
                "Administrator created. Sign in to continue.",
                "success"
            );
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    document.getElementById("passwordChangeForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("passwordChangeMessage");
        const password = document.getElementById("newPassword").value;
        const confirmation = document.getElementById("newPasswordConfirm").value;

        if (password !== confirmation) {
            setMessage(message, "Passwords do not match.", "error");
            return;
        }

        setMessage(message, "Updating password...");
        try {
            const response = await apiFetch("/auth/password", {
                method: "PUT",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({new_password: password})
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to change password"));
            }
            window.location.href = "index.html";
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    loadAuthState();
});
