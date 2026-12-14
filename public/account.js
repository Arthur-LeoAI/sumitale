"use strict";
const element = (id) => document.getElementById(id);
const form = element("credentials");
const status = element("status");
const query = new URLSearchParams(window.location.search);
const next = query.get("next");
const email = element("email");
const password = element("password");
const confirmation = element("password-confirmation");
let mode = "login";
let offset = 0;
let translations;

const validLocale = (locale) => ["en", "zh-CN"].includes(locale) ? locale : null;
let savedLocale;
try {
  savedLocale = localStorage.getItem("novel-studio:ui-locale");
  if (localStorage.getItem("novel-studio:theme") === "candle") document.documentElement.dataset.theme = "candle";
} catch { /* The browser language and paper theme still work. */ }
const locale = validLocale(query.get("locale")) || validLocale(savedLocale) ||
  ((navigator.languages || [navigator.language]).some((tag) => tag?.toLowerCase().startsWith("zh")) ? "zh-CN" : "en");

function label(key) { return translations.account[key]; }

function message(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

async function request(route, method = "GET", data) {
  let response;
  try {
    response = await fetch(`/api/auth/${route}`, {
      method,
      ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
    });
  } catch {
    throw new Error(translations.errors.NETWORK_UNREACHABLE);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(translations.errors[body.error?.code] || body.error?.message || label("retry"));
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

function showPassword(show) {
  const toggle = element("password-toggle");
  password.type = confirmation.type = show ? "text" : "password";
  toggle.textContent = label(show ? "hide" : "show");
  toggle.setAttribute("aria-pressed", String(show));
  toggle.setAttribute("aria-label", label(show ? "hidePassword" : "showPassword"));
}

function setMode(nextMode) {
  mode = nextMode;
  const signingIn = mode === "login";
  const resetting = mode === "reset";
  element("account-title").textContent = label(`${mode}Title`);
  element("intro").textContent = label(`${mode}Intro`);
  element("email-field").hidden = email.disabled = resetting;
  element("password-field").hidden = password.disabled = mode === "recover";
  element("confirmation-field").hidden = confirmation.disabled = !resetting;
  element("mode-prompt").textContent = signingIn ? label("noAccount") : mode === "register" ? label("existingAccount") : "";
  element("mode-switch").textContent = label(signingIn ? "register" : "backToLogin");
  element("forgot-password").parentElement.hidden = !signingIn;
  password.autocomplete = signingIn ? "current-password" : "new-password";
  password.minLength = signingIn ? 0 : 8;
  password.value = confirmation.value = "";
  showPassword(false);
  element("submit").textContent = label(mode);
  message("");
}

async function loadAccounts() {
  const { accounts, hasMore } = await request(`admin/accounts?offset=${offset}`);
  const rows = accounts.map((account) => {
    const row = document.createElement("tr");
    row.insertCell().textContent = account.email;
    row.insertCell().textContent = label(account.admin ? "administrator" : account.suspended ? "suspended" : "active");
    const actions = row.insertCell();
    if (!account.admin) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = label(account.suspended ? "reinstate" : "suspend");
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await request(`admin/accounts/${account.id}`, "PATCH", { suspended: !account.suspended });
          await loadAccounts();
        } catch (error) {
          message(error.message, true);
          button.disabled = false;
        }
      });
      actions.append(button);
    }
    return row;
  });
  element("accounts").replaceChildren(...rows);
  element("account-pages").hidden = !offset && !hasMore;
  element("previous-accounts").disabled = offset === 0;
  element("next-accounts").disabled = !hasMore;
}

async function loadAccount() {
  const { account, canReset, redirectTo } = await request(`status?${new URLSearchParams(next ? { next } : {})}`);
  if (mode === "reset") {
    if (!canReset) {
      setMode("recover");
      message(translations.errors.ACCOUNT_RECOVERY_EXPIRED, true);
    }
    return;
  }
  if (!account) return;
  element("account-title").textContent = label("signedInTitle");
  element("intro").hidden = true;
  form.hidden = true;
  element("signed-in").hidden = false;
  element("account-email").textContent = account.email;
  element("continue-workspace").href = redirectTo || "/app/";
  element("admin").hidden = !account.admin;
  if (account.admin) await loadAccounts();
}

async function submit(event) {
  event.preventDefault();
  if (mode === "reset" && password.value !== confirmation.value) {
    message(label("passwordMismatch"), true);
    return;
  }
  const controls = [element("submit"), element("mode-switch"), element("forgot-password")];
  controls.forEach((control) => { control.disabled = true; });
  try {
    const data = Object.fromEntries(new FormData(form));
    if (next) data.next = next;
    data.locale = locale;
    const { redirectTo } = await request(mode, "POST", data);
    if (redirectTo) {
      window.location.assign(redirectTo);
    } else if (mode === "register") {
      setMode("login");
      message(label("registrationSent"));
    } else if (mode === "recover") {
      message(label("recoverySent"));
    } else if (mode === "reset") {
      setMode("login");
      message(label("resetDone"));
    }
  } catch (error) {
    if (mode === "reset" && ["ACCOUNT_RECOVERY_EXPIRED", "ACCOUNT_RESET_FAILED", "ACCOUNT_SERVICE_UNAVAILABLE"].includes(error.code)) setMode("recover");
    message(error.message, true);
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

async function start() {
  const response = await fetch(`/locales/${locale}.json`);
  if (!response.ok) throw new Error("Unable to load account translations");
  translations = await response.json();
  document.documentElement.lang = locale;
  document.title = label("documentTitle");
  for (const node of document.querySelectorAll("[data-account-text]")) node.textContent = label(node.dataset.accountText);
  try { localStorage.setItem("novel-studio:ui-locale", locale); } catch { /* Keep the browser default. */ }

  setMode(query.has("reset") ? "reset" : query.has("recovery") ? "recover" : "login");
  if (query.has("verified")) message(label("confirmationReady"));
  if (query.has("confirmation")) message(label("confirmationFailed"), true);
  if (query.has("recovery")) message(translations.errors.ACCOUNT_RECOVERY_EXPIRED, true);

  element("mode-switch").addEventListener("click", () => setMode(mode === "login" ? "register" : "login"));
  element("forgot-password").addEventListener("click", () => { setMode("recover"); email.focus(); });
  element("password-toggle").addEventListener("click", () => showPassword(password.type === "password"));
  form.addEventListener("submit", submit);
  element("sign-out").addEventListener("click", () => request("logout", "POST")
    .then(() => window.location.assign("/"))
    .catch((error) => message(error.message, true)));
  element("previous-accounts").addEventListener("click", () => { offset -= 50; loadAccounts().catch((error) => message(error.message, true)); });
  element("next-accounts").addEventListener("click", () => { offset += 50; loadAccounts().catch((error) => message(error.message, true)); });

  try { await loadAccount(); } finally { element("submit").disabled = false; }
}

start().catch((error) => message(translations ? error.message : "Unable to load the account page. / 暂时无法加载账号页面。", true));
