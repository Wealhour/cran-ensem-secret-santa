import { appsScriptUrl, firebaseConfig } from "./config.mjs";

const byId = id => document.getElementById(id);
const account = byId("account");
const title = byId("account-title");
const description = byId("account-description");
const content = byId("account-content");
const feedback = byId("feedback");
const headerAction = byId("header-action");
const heroAction = byId("hero-action");
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const parisFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Europe/Paris" });

let auth;
let sdk;
let user;
let accountMode = "signin";
let status;
let loadError;
let working = false;
let signInState = appsScriptUrl ? "loading" : "preview";

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, handler, style = "secondary") {
  const element = node("button", label, "button " + style);
  element.type = handler ? "button" : "submit";
  if (handler) element.addEventListener("click", handler);
  return element;
}

function field(label, name, type = "text", options = {}) {
  const wrapper = node("label", label);
  const input = document.createElement("input");
  Object.assign(input, { name, type, required: true, ...options });
  wrapper.append(input);
  return wrapper;
}

function wishField(value = "") {
  const field = node("div");
  const label = node("label", "Gift wish (optional)");
  const input = node("textarea");
  Object.assign(input, { name: "wish", value, maxLength: 300, rows: 3 });
  input.setAttribute("aria-describedby", "wish-hint");
  const hint = node("span", "Share a gift idea or a few things you like. Only your Secret Santa will see it after the draw.", "field-hint");
  hint.id = "wish-hint";
  label.append(input);
  field.append(label, hint);
  return field;
}

function form(handler, ...children) {
  const element = node("form");
  element.append(...children);
  element.addEventListener("submit", event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(element));
    perform(() => handler(values));
  });
  return element;
}

function say(message = "", error = false) {
  feedback.textContent = message;
  feedback.classList.toggle("error", error);
}

function errorMessage(error) {
  const messages = {
    "auth/invalid-credential": "Check your email and password.",
    "auth/email-already-in-use": "An account already uses this email. Sign in or reset your password.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/weak-password": "Choose a password of at least six characters.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "auth/network-request-failed": "Could not reach sign-in. Check your connection and try again."
  };
  return messages[error.code] || error.message || "Something went wrong. Please try again.";
}

function disabled(value) {
  for (const control of document.querySelectorAll("button, #account input, #account textarea")) control.disabled = value;
}

async function perform(action) {
  if (working) return;
  working = true;
  disabled(true);
  say();
  try {
    const message = await action();
    if (message) say(message);
  } catch (error) {
    say(errorMessage(error), true);
  } finally {
    working = false;
    disabled(false);
  }
}

function openAccount(mode) {
  if (!user && mode) accountMode = mode;
  account.hidden = false;
  say();
  render();
  title.focus();
}

function renderAuth() {
  const mode = accountMode;
  title.textContent = { signin: "Sign in", join: "Create an account", reset: "Reset your password" }[mode];
  description.textContent = mode === "join" ?
    "Create an account with the email address where you want your assignment. Verify that address, then enter the lab’s invite code to join." : "";
  const fields = [field("Email address", "email", "email", { autocomplete: "email", maxLength: 254 })];
  if (mode !== "reset") {
    fields.push(field("Password", "password", "password", {
      autocomplete: mode === "signin" ? "current-password" : "new-password",
      minLength: mode === "join" ? 6 : 1
    }));
  }
  const label = { signin: "Sign in", join: "Create account", reset: "Send reset email" }[mode];
  const links = node("div", "", "actions");
  links.append(button(label, null, "primary"));
  if (mode !== "signin") links.append(button("Back to sign in", () => openAccount("signin")));
  if (mode === "signin") {
    links.append(
      button("Create account", () => openAccount("join")),
      button("Forgot password?", () => openAccount("reset"))
    );
  }
  content.append(form(async ({ email, password }) => {
    email = email.trim();
    if (mode === "join") {
      const credential = await sdk.createUserWithEmailAndPassword(auth, email, password);
      await sdk.sendEmailVerification(credential.user);
      return "Verification email sent. Check your inbox.";
    }
    if (mode === "reset") {
      try {
        await sdk.sendPasswordResetEmail(auth, email);
      } catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
      }
      return "If this address has an account, a reset email will arrive shortly.";
    }
    await sdk.signInWithEmailAndPassword(auth, email, password);
  }, ...fields, links));
}

function renderVerification() {
  title.textContent = "Verify your email";
  description.textContent = "Open the verification link sent to " + user.email +
    ", then return here to join. If you don’t see the email, check your spam folder.";
  const actions = node("div", "", "actions");
  actions.append(button("I’ve verified my email", () => perform(async () => {
    await sdk.reload(user);
    if (!user.emailVerified) return "Verification is still pending. Check your inbox.";
    await user.getIdToken(true);
    await refresh();
  }), "primary"), button("Resend verification email", () => perform(async () => {
    await sdk.sendEmailVerification(user);
    return "Verification email sent.";
  })));
  content.append(actions);
}

async function refresh() {
  const currentUser = user;
  if (!currentUser?.emailVerified) return;
  try {
    const result = await call({ action: "status" });
    if (user !== currentUser) return;
    status = result.data;
    loadError = null;
  } catch (error) {
    if (user !== currentUser) return;
    loadError = errorMessage(error);
  }
  render();
}

async function call(data) {
  const token = await user.getIdToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let result;
  try {
    const response = await fetch(appsScriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({ ...data, token }),
      signal: controller.signal
    });
    if (response.ok) result = await response.json();
  } catch {
    // Network errors and non-JSON provider responses use the same recovery message.
  } finally {
    clearTimeout(timeout);
  }
  if (!result || (!result.data && !result.error)) {
    throw new Error("The exchange service is unavailable. Check your connection and try again.");
  }
  if (result.error) throw new Error(result.error);
  return result;
}

async function change(action, values, message) {
  await call({ action, ...values });
  await refresh();
  return message;
}

function renderDashboard() {
  title.textContent = "Your exchange";
  description.textContent = "Signed in as " + user.email;
  if (loadError || !status) {
    content.append(node("p", loadError ?? "Loading your exchange…"));
    if (loadError) content.append(button("Try again", () => perform(refresh)));
    return;
  }
  if (status.recipient) {
    content.append(node("h3", "You’re giving to"), node("p", status.recipient, "recipient"));
    if (status.recipientWish) {
      content.append(node("h3", "Their gift wish"), node("p", status.recipientWish, "gift-wish"));
    }
    content.append(node("p", "Maximum gift price €20."));
  } else if (status.drawn) {
    content.append(node("p", "The draw is complete and sign-ups are closed."));
  } else if (status.joined) {
    content.append(node("p", status.drawClosed ?
      "You’re in. The draw can run once a new exchange date is set." :
      "You’re in. You’ll receive an email after the draw and can also sign in to see your recipient."));
    const actions = node("div", "", "actions");
    actions.append(button("Refresh status", () => perform(refresh)));
    if (status.canJoin) {
      content.append(form(values => change("saveWish", values, "Gift wish saved."),
        wishField(status.wish), button("Save gift wish", null)));
      actions.append(button("Leave exchange", () => {
        if (window.confirm("Leave the Secret Santa exchange?")) {
          perform(() => change("leave", {}, "You left the exchange."));
        }
      }));
    }
    content.append(actions);
  } else if (status.canJoin) {
    content.append(form(values => change("join", values, "You joined the exchange."),
      field("Full name", "name", "text", { autocomplete: "name", maxLength: 80 }),
      field("Invite code", "code", "text", { autocapitalize: "characters", autocomplete: "off", maxLength: 40 }),
      wishField(),
      button("Join exchange", null, "primary")));
  } else {
    content.append(node("p", "Sign-ups are currently closed."));
    if (!status.drawClosed) content.append(button("Refresh status", () => perform(refresh)));
  }
}

function render() {
  byId("exchange-date").textContent = status?.date ?
    dateFormat.format(new Date(status.date + "T00:00:00Z")) + (status.time ? " · " + status.time + " (Paris time)" : "") :
    status ? "Date to be announced" : "Sign in for details";
  byId("venue-row").hidden = !status?.location;
  byId("exchange-venue").textContent = status?.location ?? "";
  byId("reminder-date").textContent = status?.reminderAt ?
    parisFormat.format(status.reminderAt) : "One week before";
  let notification = "At least 14 days before";
  if (status?.drawn) notification = "Assignments ready in your account";
  else if (status?.drawClosed) notification = "Awaiting a new exchange date";
  else if (status?.drawAt) {
    notification = Date.now() < status.drawAt ?
      "Planned for " + parisFormat.format(status.drawAt) : "Waiting for the draw";
  }
  byId("notification-date").textContent = notification;
  headerAction.textContent = user ? "Sign out" : "Sign in";
  heroAction.textContent = user ? "View your exchange" : "Join the exchange";
  if (account.hidden) return;
  content.replaceChildren();
  description.textContent = "";
  if (signInState === "preview") {
    title.textContent = "Exchange preview";
    description.textContent = "Sign-in and automatic assignment emails will be available when setup is complete.";
  } else if (signInState === "loading") {
    title.textContent = "Loading sign-in…";
  } else if (signInState === "failed") {
    title.textContent = "Sign-in is temporarily unavailable";
    description.textContent = "Reload this page to try again.";
  } else if (!user) {
    renderAuth();
  } else if (!user.emailVerified) {
    renderVerification();
  } else {
    renderDashboard();
  }
  if (working) disabled(true);
}

headerAction.addEventListener("click", () => {
  if (!user) {
    openAccount("signin");
    return;
  }
  perform(async () => {
    await sdk.signOut(auth);
    account.hidden = true;
    heroAction.focus();
  });
});
heroAction.addEventListener("click", () => openAccount("join"));

async function hostingConfig() {
  try {
    const response = await fetch("/__/firebase/init.json", { cache: "no-store" });
    if (response.ok && response.headers.get("content-type")?.includes("json")) return await response.json();
  } catch {
    // A standalone preview can still display the public event information.
  }
  return null;
}

async function start() {
  if (!appsScriptUrl) return;
  const config = firebaseConfig ?? await hostingConfig();
  try {
    if (!config?.apiKey) throw new Error("Firebase configuration is missing.");
    const cdn = "https://www.gstatic.com/firebasejs/12.5.0/";
    const [appSdk, authSdk] = await Promise.all([
      import(cdn + "firebase-app.js"), import(cdn + "firebase-auth.js")
    ]);
    sdk = authSdk;
    const app = appSdk.initializeApp(config);
    auth = sdk.getAuth(app);
    sdk.onAuthStateChanged(auth, currentUser => {
      signInState = "ready";
      user = currentUser;
      status = null;
      loadError = null;
      if (user) account.hidden = false;
      render();
      if (user?.emailVerified) refresh();
    });
  } catch {
    signInState = "failed";
    render();
  }
}

start();
