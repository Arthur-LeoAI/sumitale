"use strict";
const element = (id) => document.getElementById(id);
const form = element("credentials");
const title = element("account-title");
const intro = element("intro");
const status = element("status");
let register = false;
let offset = 0;

function message(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

async function request(route, method = "GET", data) {
  const response = await fetch(`/api/auth/${route}`, {
    method,
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message || "暂时无法完成操作，请重试。");
  return body;
}

function setMode(next) {
  register = next;
  title.textContent = register ? "创建 Sumitale 账号" : "登录 Sumitale";
  intro.textContent = register ? "用邮箱创建账号，开始搭建自己的故事。" : "登录后，在自己的工作台里整理故事、写作和保存作品。";
  element("login-option").setAttribute("aria-pressed", String(!register));
  element("register-option").setAttribute("aria-pressed", String(register));
  element("password").autocomplete = register ? "new-password" : "current-password";
  element("password").minLength = register ? 8 : 0;
  element("submit").textContent = register ? "注册" : "登录";
  message("");
}

async function loadAccounts() {
  const { accounts, hasMore } = await request(`admin/accounts?offset=${offset}`);
  const rows = accounts.map((account) => {
    const row = document.createElement("tr");
    row.insertCell().textContent = account.email;
    row.insertCell().textContent = account.admin ? "管理员" : account.suspended ? "已停用" : "正常";
    const actions = row.insertCell();
    if (!account.admin) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = account.suspended ? "恢复" : "停用";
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
  const { account } = await request("status");
  if (!account) return;
  title.textContent = "你的 Sumitale 账号";
  intro.hidden = true;
  form.hidden = true;
  element("signed-in").hidden = false;
  element("account-email").textContent = account.email;
  element("admin").hidden = !account.admin;
  if (account.admin) await loadAccounts();
}

element("login-option").addEventListener("click", () => setMode(false));
element("register-option").addEventListener("click", () => setMode(true));
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = element("submit");
  button.disabled = true;
  try {
    await request(register ? "register" : "login", "POST", Object.fromEntries(new FormData(form)));
    form.reset();
    if (register) {
      setMode(false);
      message("请打开邮箱中的确认链接，然后用该邮箱登录。");
    } else {
      window.location.assign("/app/");
    }
  } catch (error) {
    message(error.message, true);
  } finally {
    button.disabled = false;
  }
});

element("sign-out").addEventListener("click", () => request("logout", "POST")
  .then(() => window.location.assign("/account/"))
  .catch((error) => message(error.message, true)));
element("previous-accounts").addEventListener("click", () => { offset -= 50; loadAccounts().catch((error) => message(error.message, true)); });
element("next-accounts").addEventListener("click", () => { offset += 50; loadAccounts().catch((error) => message(error.message, true)); });

const query = new URLSearchParams(window.location.search);
if (query.has("verified")) message("邮箱已确认，可以登录了。");
if (query.has("confirmation")) message("确认链接已失效，请确认邮箱或重新注册。", true);
loadAccount().catch((error) => message(error.message, true));
