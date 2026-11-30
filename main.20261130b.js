"use strict";

// ⚡ Catalyst serverless function URL (live Movie-Alert project)
const SERVER_URL = "https://movie-alert-60047185658.development.catalystserverless.in/server/movie_alert/datastore";

const SIGN_IN_PAGE = "/Auth/index.html";
const FALLBACK_THEATRES = ["Sangam Cinemas 4K RGB Laser Dolby Atmos, Chennai"];
const REQUEST_TIMEOUT_MS = 20000;
const SUBMIT_LABEL = "Submit";
const SAVING_LABEL = "Saving…";
const MSG_UNREACHABLE = "Server not reachable";
const MSG_GENERIC = "Something went wrong, please try again";
const MSG_NO_THEATRES = "No theatres found";

let userEmail = "";

// "Load saved preference" lookup that runs when the movie input loses focus.
const lookupState = {
  lastMovie: "", // trimmed name of the most recent lookup that was started
  seq: 0, // sequence number of the most recent lookup
  networkErrorShown: false, // "Server not reachable" already shown for a lookup
};

// Saving (POST).
const saveState = {
  inProgress: false,
  started: 0, // saves started so far: a lookup that began before a save is stale
};

// Bumped whenever the user changes the theatre type or ticks/unticks a theatre.
let selectionEdits = 0;

// Resolves once the theatre options are in the DOM.
let theatresReady = Promise.resolve();

function byId(id) {
  return document.getElementById(id);
}

/* =========================================================
   🔐 AUTH + INITIAL LOAD
   ========================================================= */
document.addEventListener("DOMContentLoaded", init);

function init() {
  checkAuthentication();
  setUpForm();
  setUpTheatreDropdown();
  toggleMultiselect();

  theatresReady = loadTheatreList()
    .then(renderTheatreOptions)
    .catch((err) => console.error("Could not render theatres:", err));
}

function checkAuthentication() {
  try {
    catalyst.auth
      .isUserAuthenticated()
      .then((result) => {
        userEmail = result.content.email_id;
        showWelcome(userEmail);
      })
      .catch(redirectToSignIn);
  } catch (err) {
    console.error("Catalyst SDK not available:", err);
    redirectToSignIn();
  }
}

function showWelcome(email) {
  const container = byId("email-container");
  const strong = document.createElement("b");
  strong.textContent = email;
  container.textContent = "Welcome 👋 ";
  container.appendChild(strong);
}

function redirectToSignIn() {
  window.location.href = SIGN_IN_PAGE;
}

/* =========================================================
   📝 FORM WIRING
   ========================================================= */
function setUpForm() {
  byId("movie-alert-form").addEventListener("submit", (event) => {
    event.preventDefault(); // no page reload; Enter in the movie input submits too
    submitMovieAlert();
  });

  byId("movie-name-input").addEventListener("blur", onMovieNameBlur);
  byId("logout-btn").addEventListener("click", logout);

  document.querySelectorAll('input[name="theatreType"]').forEach((radio) =>
    radio.addEventListener("change", () => {
      selectionEdits++;
      toggleMultiselect();
    })
  );
}

/* =========================================================
   🔽 DROPDOWN HANDLING
   ========================================================= */
function setUpTheatreDropdown() {
  const wrapper = document.querySelector(".theatre-dropdown-wrapper");
  const button = byId("theatre-dropdown-button");
  const panel = byId("theatre-dropdown-panel");
  const search = byId("theatre-search");
  const options = byId("theatre-options");

  button.addEventListener("click", () => {
    const open = !isDropdownOpen();
    setDropdownOpen(open);
    if (open) search.focus();
  });

  // Close when clicking anywhere outside the dropdown.
  document.addEventListener("click", (event) => {
    if (!wrapper.contains(event.target)) setDropdownOpen(false);
  });

  // Esc closes the dropdown and returns focus to its button.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isDropdownOpen()) return;
    const focusWasInside = wrapper.contains(document.activeElement);
    setDropdownOpen(false);
    if (focusWasInside) button.focus();
  });

  // Enter in the search box or on a checkbox must not submit the form.
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
  });

  /* 🔍 SEARCH FILTER */
  search.addEventListener("input", () => applyTheatreFilter(search.value));

  options.addEventListener("change", (event) => {
    if (!event.target.classList.contains("theatre-option")) return;
    selectionEdits++;
    updateDropdownLabel();
  });
}

function isDropdownOpen() {
  return byId("theatre-dropdown-panel").classList.contains("show");
}

function setDropdownOpen(open) {
  byId("theatre-dropdown-panel").classList.toggle("show", open);
  byId("theatre-dropdown-button").setAttribute("aria-expanded", String(open));
  // Always show the first option when the dropdown opens
  if (open) scrollTheatreListToTop();
}

// The element that actually scrolls is .options-scroll, not #theatre-options.
function scrollTheatreListToTop() {
  const scroller = document.querySelector("#theatre-dropdown-panel .options-scroll");
  if (scroller) scroller.scrollTop = 0;
}

function applyTheatreFilter(query) {
  const q = query.trim().toLowerCase();
  let visible = 0;

  document.querySelectorAll("#theatre-options .list-group-item").forEach((item) => {
    const match = item.textContent.toLowerCase().includes(q);
    item.style.display = match ? "" : "none";
    if (match) visible++;
  });

  const empty = byId("theatre-no-results");
  empty.hidden = visible > 0;
  empty.textContent = visible > 0 ? "" : MSG_NO_THEATRES;
}

/* =========================================================
   🎭 LOAD + RENDER THEATRES
   ========================================================= */
async function loadTheatreList() {
  try {
    const res = await fetch("./theatres.json", { cache: "no-store" });
    if (res.ok) {
      const list = uniqueTheatreNames(await res.json());
      if (list.length) return list;
    }
  } catch (err) {
    console.warn("Error loading theatres.json:", err);
  }
  return FALLBACK_THEATRES.slice();
}

// Keeps the first occurrence of each name (trimmed, case-insensitive); drops non-strings and blanks.
function uniqueTheatreNames(list) {
  const seen = new Set();
  const names = [];
  (Array.isArray(list) ? list : []).forEach((raw) => {
    if (typeof raw !== "string") return;
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    names.push(name);
  });
  return names;
}

function renderTheatreOptions(theatreList) {
  const container = byId("theatre-options");
  const template = byId("theatre-item-template");
  if (!container || !template) return;

  const fragment = document.createDocumentFragment();
  uniqueTheatreNames(theatreList).forEach((name, idx) => {
    const clone = template.content.cloneNode(true);
    const item = clone.querySelector(".list-group-item");
    const input = clone.querySelector("input.theatre-option");
    const label = clone.querySelector(".theatre-label");

    item.dataset.order = String(idx);
    input.value = name;
    input.id = `theatre_${idx}`;
    label.textContent = name;

    fragment.appendChild(clone);
  });

  container.textContent = "";
  container.appendChild(fragment);

  applyTheatreFilter(byId("theatre-search").value);
  updateDropdownLabel();
}

/* =========================================================
   🔘 RADIO → MULTISELECT TOGGLE
   ========================================================= */
function isPreferredTheatreSelected() {
  return document.querySelector('input[name="theatreType"]:checked')?.value === "true";
}

function setTheatreType(isPreferred) {
  const radio = document.querySelector(`input[name="theatreType"][value="${isPreferred}"]`);
  if (radio) radio.checked = true;
  toggleMultiselect();
}

function toggleMultiselect() {
  const isPreferred = isPreferredTheatreSelected();
  byId("theatre-multiselect").style.display = isPreferred ? "block" : "none";
  if (!isPreferred) setDropdownOpen(false);
}

/* =========================================================
   🏷️ UPDATE DROPDOWN LABEL
   ========================================================= */
function getSelectedTheatreNames() {
  return Array.from(document.querySelectorAll(".theatre-option:checked"), (el) => el.value);
}

function updateDropdownLabel() {
  const selected = getSelectedTheatreNames();
  const button = byId("theatre-dropdown-button");

  if (selected.length === 0) button.textContent = "Choose theatres";
  else if (selected.length === 1) button.textContent = selected[0];
  else button.textContent = `${selected[0]} +${selected.length - 1}`;
}

/* =========================================================
   ♻️ RESET UI
   ========================================================= */
function resetTheatreSelectionToDefault() {
  setTheatreType(true);

  document.querySelectorAll(".theatre-option").forEach((cb) => (cb.checked = false));
  byId("theatre-search").value = "";
  applyTheatreFilter("");
  setDropdownOpen(false);
  updateDropdownLabel();
}

/* =========================================================
   🔄 AUTO-FETCH EXISTING MOVIE PREFERENCE
   ========================================================= */
function currentMovieName() {
  return byId("movie-name-input").value.trim();
}

function onMovieNameBlur() {
  const movie = currentMovieName();
  if (!movie || !userEmail || saveState.inProgress) return;
  if (movie === lookupState.lastMovie) return; // unchanged name: no request, no popup
  fetchExistingMoviePreference(movie);
}

// A lookup response is ignored when anything has happened since it was sent.
function isLookupStale(ticket) {
  return (
    ticket.seq !== lookupState.seq || // a newer lookup has started
    currentMovieName() !== ticket.movie || // the input changed since
    saveState.inProgress || // a save is running...
    saveState.started !== ticket.savesStarted || // ...or ran after this lookup began
    selectionEdits !== ticket.selectionEdits // the user is already picking theatres
  );
}

async function fetchExistingMoviePreference(movie) {
  const ticket = {
    seq: ++lookupState.seq,
    movie,
    savesStarted: saveState.started,
    selectionEdits,
  };
  lookupState.lastMovie = movie;

  // The API works out who you are from the sign-in token (see requestJson), not from the page.
  const url = new URL(SERVER_URL);
  url.searchParams.set("Movie_name", movie);

  let result;
  try {
    result = await requestJson(url.toString(), { method: "GET" });
  } catch (err) {
    console.warn("Preference lookup failed:", err);
    // Show "Server not reachable" once, not on every blur, until the server answers again.
    if (!isLookupStale(ticket) && !lookupState.networkErrorShown) {
      lookupState.networkErrorShown = true;
      showError(MSG_UNREACHABLE);
    }
    return;
  }
  lookupState.networkErrorShown = false;

  if (result.status === 401) {
    redirectToSignIn();
    return;
  }
  if (isLookupStale(ticket)) return;
  if (!result.ok) {
    showError(describeHttpError(result));
    return;
  }

  const body = result.body;
  if (!body || body.status !== "exists" || !body.data) return;

  await theatresReady; // the checkboxes must exist before they can be ticked
  if (isLookupStale(ticket)) return;

  populatePreviousSelection(body.data);
  showPopup("info", "Info", "Previously saved preference loaded");
}

/* =========================================================
   ✅ POPULATE FUNCTION WITH TOP OPTIONS + SCROLL
   ========================================================= */

// Splits a "|"-joined theatre list. A "|" inside parentheses is part of the name,
// e.g. "EGA Cinemas (RGB LASER | Dolby Audio | Couple Sofa), Kilpauk, Chennai".
function splitTheatreList(value) {
  if (typeof value !== "string" || value === "") return [];

  const parts = [];
  let current = "";
  let depth = 0;

  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;

    if (ch === "|" && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);

  return parts.map((part) => part.trim()).filter(Boolean);
}

function toBoolean(value) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

function populatePreviousSelection(data) {
  // Reset UI first
  resetTheatreSelectionToDefault();

  const isPreferred = toBoolean(data.isPreferredTheatre);
  if (isPreferred !== null) setTheatreType(isPreferred);

  if (isPreferred === true && data.preferredTheatres) {
    const saved = new Set(
      splitTheatreList(String(data.preferredTheatres)).map((name) => name.toLowerCase())
    );

    const optionsContainer = byId("theatre-options");
    const items = Array.from(optionsContainer.querySelectorAll(".list-group-item")).sort(
      (a, b) => Number(a.dataset.order) - Number(b.dataset.order)
    );

    const savedItems = [];
    const otherItems = [];
    items.forEach((item) => {
      const checkbox = item.querySelector(".theatre-option");
      const isSaved = saved.has(checkbox.value.trim().toLowerCase());
      checkbox.checked = isSaved;
      (isSaved ? savedItems : otherItems).push(item);
    });

    // Reorder: saved at top, the rest in their original order
    savedItems.concat(otherItems).forEach((item) => optionsContainer.appendChild(item));

    // Scroll to top so first option is visible
    scrollTheatreListToTop();
  }

  updateDropdownLabel();
}

/* =========================================================
   📤 SUBMIT MOVIE ALERT
   ========================================================= */
async function submitMovieAlert() {
  if (saveState.inProgress) return; // ignore double submits

  const movie = currentMovieName();
  if (!movie) {
    showPopup("warning", "Warning", "Please enter a movie name");
    return;
  }
  if (!userEmail) {
    showPopup("warning", "Warning", "Still checking your sign-in, please try again in a moment");
    return;
  }

  const isPreferred = isPreferredTheatreSelected();
  const selectedTheatres = isPreferred ? getSelectedTheatreNames() : [];
  if (isPreferred && selectedTheatres.length === 0) {
    showPopup("warning", "Warning", "Please select at least one theatre");
    return;
  }

  setSaving(true);
  let result;
  try {
    result = await requestJson(SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Movie_name: movie,
        isPreferredTheatre: isPreferred,
        preferredTheatres: isPreferred ? selectedTheatres.join("|") : "",
      }),
    });
  } catch (err) {
    console.warn("Save failed:", err);
    showError(MSG_UNREACHABLE);
    return;
  } finally {
    setSaving(false);
  }
  lookupState.networkErrorShown = false; // the server answered

  if (result.status === 401) {
    redirectToSignIn();
    return;
  }

  const body = result.body || {};
  if (!result.ok || body.status === "error") {
    showError(describeHttpError(result));
    return;
  }

  showPopup("success", "Success", body.message || "Saved successfully");
  byId("movie-name-input").value = "";
  lookupState.lastMovie = "";
  resetTheatreSelectionToDefault();
}

function setSaving(saving) {
  if (saving) saveState.started++;
  saveState.inProgress = saving;

  const button = byId("submit-btn");
  button.disabled = saving;
  button.textContent = saving ? SAVING_LABEL : SUBMIT_LABEL;
}

/* =========================================================
   🌐 HTTP + POPUP HELPERS
   ========================================================= */

// Sign-in token for the API. The page (Slate) and the API are on different domains, so the
// sign-in cookie doesn't reach the API; Catalyst checks this token instead and the API reads
// the user from it. generateAuthToken() already returns "Zoho-oauthtoken <token>" — send as is.
// It was seen to hang once on a fresh page load, so it gets a time limit: a hang must not leave
// Submit stuck on "Saving…".
const SIGN_IN_TIMEOUT_MS = 10000;
const SIGN_IN_TIMEOUT = "SIGN_IN_TIMEOUT";

async function getAuthorizationHeader() {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(SIGN_IN_TIMEOUT)), SIGN_IN_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([catalyst.auth.generateAuthToken(), timeout]);
    const value = result && result.access_token;
    if (typeof value !== "string" || !value) throw new Error("No sign-in token");
    return value;
  } finally {
    clearTimeout(timer);
  }
}

// Resolves with { ok, status, body } for any HTTP response (body is parsed JSON or null).
// Rejects on network failure or timeout (including a stalled sign-in step), so callers show
// "Server not reachable". No sign-in token at all is treated as a 401.
async function requestJson(url, options) {
  let authorization;
  try {
    authorization = await getAuthorizationHeader();
  } catch (err) {
    if (err && err.message === SIGN_IN_TIMEOUT) throw err;
    console.warn("Not signed in:", err);
    return { ok: false, status: 401, body: null };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: authorization },
      signal: controller.signal,
    });
    let body = null;
    try {
      const text = await response.text();
      body = text ? JSON.parse(text) : null;
    } catch (err) {
      body = null; // not JSON: callers fall back to generic messages
    }
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function describeHttpError(result) {
  if (result.status >= 500) return MSG_GENERIC;
  const message =
    result.body && typeof result.body.message === "string" ? result.body.message.trim() : "";
  return message || MSG_GENERIC;
}

// Messages go in `text` (plain text). Swal.fire(title, html, icon) would render
// the second argument as HTML, which is unsafe for server-provided messages.
function showPopup(icon, title, text) {
  Swal.fire({ icon, title, text });
}

function showError(text) {
  showPopup("error", "Error", text);
}

/* =========================================================
   🚪 LOGOUT
   ========================================================= */
function logout() {
  catalyst.auth.signOut(SIGN_IN_PAGE);
}
