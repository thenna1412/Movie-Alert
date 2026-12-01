"use strict";

// ⚡ Catalyst serverless API (live Movie-Alert project)
const API_BASE = "https://movie-alert-60047185658.development.catalystserverless.in/server/movie_alert";
const SERVER_URL = `${API_BASE}/datastore`; // save one alert / look one up by name
const ALERTS_URL = `${API_BASE}/alerts`; // list your alerts / delete one
const MOVIES_URL = `${API_BASE}/movies`; // movie name suggestions (District + TicketNew)

const SIGN_IN_PAGE = "/Auth/index.html";
const FALLBACK_THEATRES = ["Sangam Cinemas 4K RGB Laser Dolby Atmos, Chennai"];
const REQUEST_TIMEOUT_MS = 20000;
const SAVE_LABEL = "Save alert";
const UPDATE_LABEL = "Update alert";
const SAVING_LABEL = "Saving…";
const MSG_UNREACHABLE = "Server not reachable";
const MSG_GENERIC = "Something went wrong, please try again";
const MSG_NO_THEATRES = "No theatres found";
const BRAND = "#6444E4";
const DANGER = "#C62828";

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

// The alert being edited from "Your alerts" (null when adding a new one).
let editing = null;

// Your alerts, as last loaded from the server.
let alerts = [];
let alertsLoadSeq = 0;

// Movie name suggestions, loaded once after sign-in: [{ name, status, languages, releaseDate, poster }]
let movieSuggestions = [];
const suggestState = { items: [], active: -1 };
// The suggestion a finger/mouse went down on (to tell a tap from a scroll).
let suggestionPointer = null;
const SUGGESTION_LIMIT = 8;
const SUGGESTION_MIN_CHARS = 2;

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
  setUpAlertsList();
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
        showSignedIn(userEmail);
        loadAlerts();
        loadMovieSuggestions();
      })
      .catch(redirectToSignIn);
  } catch (err) {
    console.error("Catalyst SDK not available:", err);
    redirectToSignIn();
  }
}

function showSignedIn(email) {
  byId("user-email").textContent = email;
  byId("signed-in").hidden = false;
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

  const movieInput = byId("movie-name-input");
  movieInput.addEventListener("blur", () => {
    // On phones a tap on a suggestion can take focus from the box first; close a moment
    // later so the tap still lands on the list.
    setTimeout(() => {
      if (!suggestionPointer && document.activeElement !== movieInput) closeSuggestions();
    }, 250);
    onMovieNameBlur();
  });
  movieInput.addEventListener("input", updateSuggestions);
  movieInput.addEventListener("focus", updateSuggestions);
  movieInput.addEventListener("keydown", onMovieInputKeydown);

  // Pick a suggestion when the finger or mouse button lifts on it. Not on "click": iPhone
  // Safari drops the click of a tap whose finger-down was cancelled, and keeping focus in the
  // box needs that cancel — but only for a mouse, so touches are left alone entirely.
  const box = byId("movie-suggestions-box");
  box.addEventListener("pointerdown", (event) => {
    const option = event.target.closest("[data-index]");
    suggestionPointer = option
      ? { index: Number(option.dataset.index), x: event.clientX, y: event.clientY }
      : { index: -1, x: event.clientX, y: event.clientY };
    if (event.pointerType === "mouse") event.preventDefault(); // laptop: keep the cursor in the box
  });
  box.addEventListener("pointerup", (event) => {
    const start = suggestionPointer;
    suggestionPointer = null;
    if (!start || start.index < 0) return;
    const option = event.target.closest("[data-index]");
    const moved = Math.abs(event.clientX - start.x) > 10 || Math.abs(event.clientY - start.y) > 10;
    if (option && Number(option.dataset.index) === start.index && !moved) chooseSuggestion(start.index);
  });
  // The browser took the gesture over (the finger is scrolling the list): not a tap.
  box.addEventListener("pointercancel", () => {
    suggestionPointer = null;
  });
  // A touch or click anywhere outside the movie box closes the list (iPhone doesn't always
  // take focus from the box when you tap elsewhere).
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".movie-field")) closeSuggestions();
  });
  // Fallback for browsers without pointer events; after a pick the list is empty, so a
  // following click does nothing.
  box.addEventListener("click", (event) => {
    const option = event.target.closest("[data-index]");
    if (option) chooseSuggestion(Number(option.dataset.index));
  });
  byId("logout-btn").addEventListener("click", logout);
  byId("cancel-edit-btn").addEventListener("click", () => exitEditMode(true));

  document.querySelectorAll('input[name="theatreType"]').forEach((radio) =>
    radio.addEventListener("change", () => {
      selectionEdits++;
      toggleMultiselect();
    })
  );

  // Chip "×" unticks that theatre.
  byId("theatre-chips").addEventListener("click", (event) => {
    const button = event.target.closest(".chip-remove");
    if (!button) return;
    const checkbox = findTheatreCheckbox(button.dataset.name);
    if (checkbox) {
      checkbox.checked = false;
      selectionEdits++;
      updateDropdownLabel();
    }
  });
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

  document.querySelectorAll("#theatre-options .option-item").forEach((item) => {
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
    const item = clone.querySelector(".option-item");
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

  rememberSharedShortNames(uniqueTheatreNames(theatreList));
  applyTheatreFilter(byId("theatre-search").value);
  updateDropdownLabel();
  if (alerts.length) renderAlerts(); // now with the clearer short names
}

function findTheatreCheckbox(name) {
  const key = String(name || "").trim().toLowerCase();
  return Array.from(document.querySelectorAll(".theatre-option")).find(
    (cb) => cb.value.trim().toLowerCase() === key
  );
}

/* =========================================================
   🔘 MY THEATRES / ALL THEATRES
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
  byId("theatre-multiselect").hidden = !isPreferred;
  byId("all-theatres-note").hidden = isPreferred;
  if (!isPreferred) setDropdownOpen(false);
}

/* =========================================================
   🏷️ PICKER LABEL + CHIPS
   ========================================================= */
function getSelectedTheatreNames() {
  return Array.from(document.querySelectorAll(".theatre-option:checked"), (el) => el.value);
}

// Short theatre name for chips and the alerts list (the full name shows on hover):
// "PVR Sathyam, Royapettah, Chennai" → "PVR Sathyam"
// "EGA Cinemas (RGB LASER | Dolby Audio | Couple Sofa), Kilpauk, Chennai" → "EGA Cinemas"
// "Kamala Cinemas 4K RGB Laser Dolby, Vadapalani, Chennai" → "Kamala Cinemas"
const SCREEN_DETAILS = /\s+(?:4K|2K|3D|RGB|Laser|Dolby|Atmos|IMAX|A\/C|Audi)\b.*$/i;

// "A (x, y), B, C" → ["A (x, y)", "B", "C"]: commas inside brackets don't split.
function topLevelCommaParts(text) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function shortTheatreName(name) {
  const full = String(name || "").trim();
  const head = topLevelCommaParts(full)[0] || full;
  const short = head
    .replace(/\([^)]*\)/g, " ") // bracketed screen notes
    .replace(SCREEN_DETAILS, "") // "4K RGB Laser Dolby Atmos" and the like
    .replace(/\s+/g, " ")
    .trim();
  return short || head.trim() || full;
}

// Short names that more than one theatre shares (e.g. three "AGS Cinemas"): those also
// show their area, "AGS Cinemas, Villivakkam". Filled once the theatre list has loaded.
let sharedShortNames = new Set();

function rememberSharedShortNames(names) {
  const counts = new Map();
  names.forEach((name) => {
    const key = shortTheatreName(name).toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  sharedShortNames = new Set([...counts].filter(([, n]) => n > 1).map(([key]) => key));
}

function displayTheatreName(name) {
  const short = shortTheatreName(name);
  if (!sharedShortNames.has(short.toLowerCase())) return short;
  const area = topLevelCommaParts(String(name || ""))[1];
  return area && area.toLowerCase() !== "chennai" ? `${short}, ${area}` : short;
}

function updateDropdownLabel() {
  const selected = getSelectedTheatreNames();
  const button = byId("theatre-dropdown-button");

  if (selected.length === 0) button.textContent = "Choose theatres";
  else if (selected.length === 1) button.textContent = "1 theatre selected";
  else button.textContent = `${selected.length} theatres selected`;

  renderChips(selected);
}

function renderChips(selected) {
  const container = byId("theatre-chips");
  container.textContent = "";
  selected.forEach((name) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.title = name;

    const text = document.createElement("span");
    text.className = "chip-text";
    text.textContent = displayTheatreName(name);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-remove";
    remove.dataset.name = name;
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.textContent = "×";

    chip.append(text, remove);
    container.appendChild(chip);
  });
}

/* =========================================================
   ♻️ RESET UI
   ========================================================= */
function resetTheatreSelectionToDefault() {
  setTheatreType(true);

  // Drop extra options added for saved theatres that aren't in today's list.
  document.querySelectorAll("#theatre-options .option-item.is-extra").forEach((item) => item.remove());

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
  if (editing) return; // already loaded from "Your alerts"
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
    selectionEdits !== ticket.selectionEdits || // the user is already picking theatres
    editing !== null // the user started editing an alert from the list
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
  showToast("info", "Loaded your saved choices for this movie");
}

/* =========================================================
   🎬 MOVIE NAME SUGGESTIONS
   ========================================================= */
async function loadMovieSuggestions() {
  try {
    const result = await requestJson(MOVIES_URL, { method: "GET" });
    if (result.ok && result.body && Array.isArray(result.body.movies)) {
      movieSuggestions = result.body.movies
        .filter((m) => m && typeof m.name === "string" && m.name.trim())
        .map((m) => ({ ...m, lower: m.name.toLowerCase() }));
      if (document.activeElement === byId("movie-name-input")) updateSuggestions();
    }
  } catch (err) {
    console.warn("Movie suggestions not available:", err); // typing any name still works
  }
}

const LANGUAGE_ORDER = ["tamil", "english"];

function languageRank(movie) {
  const langs = (movie.languages || []).map((l) => String(l).toLowerCase());
  const i = LANGUAGE_ORDER.findIndex((l) => langs.includes(l));
  return i === -1 ? LANGUAGE_ORDER.length : i;
}

// Best matches first: name starts with the text, then a word starts with it, then anywhere;
// booking open before upcoming; Tamil and English first; soonest release first.
function rankSuggestions(query) {
  const q = query.trim().toLowerCase();
  if (q.length < SUGGESTION_MIN_CHARS) return [];
  const wordStart = new RegExp(`(^|[^a-z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  const scored = [];
  movieSuggestions.forEach((m) => {
    const at = m.lower.indexOf(q);
    if (at === -1) return;
    const matchScore = at === 0 ? 0 : wordStart.test(m.lower) ? 1 : 2;
    scored.push({ m, key: [matchScore, m.status === "booking" ? 0 : 1, languageRank(m), m.releaseDate || "9999"] });
  });
  scored.sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) {
      if (a.key[i] < b.key[i]) return -1;
      if (a.key[i] > b.key[i]) return 1;
    }
    return a.m.name.localeCompare(b.m.name);
  });
  return scored.slice(0, SUGGESTION_LIMIT).map((s) => s.m);
}

function updateSuggestions() {
  const input = byId("movie-name-input");
  if (editing || input.readOnly || !movieSuggestions.length) return closeSuggestions();
  const items = rankSuggestions(input.value);
  // Nothing to suggest, or the only match is exactly what's typed already.
  if (!items.length || (items.length === 1 && items[0].lower === input.value.trim().toLowerCase())) {
    return closeSuggestions();
  }
  suggestState.items = items;
  suggestState.active = -1;
  renderSuggestions(input.value.trim());
}

function closeSuggestions() {
  suggestState.items = [];
  suggestState.active = -1;
  byId("movie-suggestions-box").hidden = true;
  const input = byId("movie-name-input");
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}

function formatShortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return "";
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const text = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return Number(m[1]) === new Date().getFullYear() ? text : `${text} ${m[1]}`;
}

// Name with the typed part highlighted, built from text nodes (never HTML).
function highlightedName(name, query) {
  const span = document.createElement("span");
  span.className = "suggestion-name";
  const at = name.toLowerCase().indexOf(query.toLowerCase());
  if (at === -1 || !query) {
    span.textContent = name;
    return span;
  }
  const mark = document.createElement("mark");
  mark.textContent = name.slice(at, at + query.length);
  span.append(name.slice(0, at), mark, name.slice(at + query.length));
  return span;
}

function renderSuggestions(query) {
  const list = byId("movie-suggestions");
  list.textContent = "";
  suggestState.items.forEach((movie, i) => {
    const li = document.createElement("li");
    li.className = "suggestion";
    li.id = `movie-suggestion-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    li.dataset.index = String(i);

    if (movie.poster) {
      const img = document.createElement("img");
      img.src = movie.poster;
      img.alt = "";
      img.loading = "lazy";
      img.width = 34;
      img.height = 48;
      img.className = "suggestion-poster";
      img.addEventListener("error", () => img.replaceWith(posterPlaceholder()));
      li.appendChild(img);
    } else {
      li.appendChild(posterPlaceholder());
    }

    const text = document.createElement("div");
    text.className = "suggestion-text";
    const meta = document.createElement("div");
    meta.className = "suggestion-meta";
    const badge = document.createElement("span");
    const upcoming = movie.status !== "booking";
    badge.className = upcoming ? "badge badge-upcoming" : "badge badge-booking";
    const date = upcoming ? formatShortDate(movie.releaseDate) : "";
    badge.textContent = upcoming ? (date ? `Upcoming · ${date}` : "Upcoming") : "Booking open";
    const langs = movie.languages || [];
    meta.append(badge, langs.length ? ` ${langs.slice(0, 2).join(", ")}${langs.length > 2 ? ` +${langs.length - 2}` : ""}` : "");
    text.append(highlightedName(movie.name, query), meta);
    li.appendChild(text);
    list.appendChild(li);
  });

  byId("movie-suggestions-box").hidden = false;
  byId("movie-name-input").setAttribute("aria-expanded", "true");
}

function posterPlaceholder() {
  const div = document.createElement("div");
  div.className = "suggestion-poster placeholder";
  div.textContent = "🎬";
  return div;
}

function setActiveSuggestion(index) {
  const options = byId("movie-suggestions").querySelectorAll(".suggestion");
  if (!options.length) return;
  suggestState.active = (index + options.length) % options.length;
  options.forEach((li, i) => {
    const on = i === suggestState.active;
    li.classList.toggle("is-active", on);
    li.setAttribute("aria-selected", String(on));
    if (on) li.scrollIntoView({ block: "nearest" });
  });
  byId("movie-name-input").setAttribute("aria-activedescendant", `movie-suggestion-${suggestState.active}`);
}

function onMovieInputKeydown(event) {
  const open = !byId("movie-suggestions-box").hidden;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!open) updateSuggestions();
    if (byId("movie-suggestions-box").hidden) return;
    event.preventDefault();
    setActiveSuggestion(suggestState.active + (event.key === "ArrowDown" ? 1 : -1));
  } else if (event.key === "Enter" && open && suggestState.active >= 0) {
    event.preventDefault(); // pick the movie instead of saving the form
    chooseSuggestion(suggestState.active);
  } else if (event.key === "Escape" && open) {
    event.preventDefault();
    closeSuggestions();
  }
}

function chooseSuggestion(index) {
  const movie = suggestState.items[index];
  if (!movie) return;
  const input = byId("movie-name-input");
  input.value = movie.name;
  closeSuggestions();
  // Same as leaving the box: load saved theatres if you already watch this movie.
  if (movie.name !== lookupState.lastMovie && userEmail && !saveState.inProgress) {
    fetchExistingMoviePreference(movie.name);
  }
}

/* =========================================================
   ✅ FILL THE FORM FROM A SAVED ALERT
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
    const savedNames = splitTheatreList(String(data.preferredTheatres));
    const saved = new Set(savedNames.map((name) => name.toLowerCase()));

    const optionsContainer = byId("theatre-options");

    // A saved theatre that isn't in today's list (e.g. District renamed it) still gets a
    // ticked option, so saving again keeps it instead of silently dropping it.
    const listed = new Set(
      Array.from(optionsContainer.querySelectorAll(".theatre-option"), (cb) => cb.value.trim().toLowerCase())
    );
    savedNames
      .filter((name) => !listed.has(name.toLowerCase()))
      .forEach((name, i) => optionsContainer.appendChild(makeExtraOption(name, i)));

    const items = Array.from(optionsContainer.querySelectorAll(".option-item")).sort(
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

function makeExtraOption(name, index) {
  const clone = byId("theatre-item-template").content.cloneNode(true);
  const item = clone.querySelector(".option-item");
  const input = clone.querySelector("input.theatre-option");
  item.classList.add("is-extra");
  item.dataset.order = String(-1000 + index); // sorts before the normal list
  input.value = name;
  input.id = `theatre_extra_${index}`;
  clone.querySelector(".theatre-label").textContent = name;
  return item;
}

/* =========================================================
   ✏️ EDIT MODE (from "Your alerts")
   ========================================================= */
async function enterEditMode(alert) {
  closeSuggestions();
  editing = { id: alert.id, name: alert.Movie_name };
  lookupState.seq++; // any lookup still running is now stale
  lookupState.lastMovie = alert.Movie_name;

  const input = byId("movie-name-input");
  input.value = alert.Movie_name;
  input.readOnly = true; // the name is the alert's key; to rename, delete and add again

  byId("form-title").textContent = "Edit alert";
  byId("form-sub").textContent = "Change the theatres for this movie, then update.";
  byId("cancel-edit-btn").hidden = false;
  setSaving(false);
  renderAlerts(); // marks the row as "Editing"

  await theatresReady;
  if (!editing || editing.id !== alert.id) return;
  populatePreviousSelection(alert);

  byId("movie-alert-form").closest(".card").scrollIntoView({ behavior: "smooth", block: "start" });
  byId(toBoolean(alert.isPreferredTheatre) ? "theatre-dropdown-button" : "type-all").focus({ preventScroll: true });
}

function exitEditMode(clearForm) {
  const wasEditing = editing !== null;
  editing = null;

  const input = byId("movie-name-input");
  input.readOnly = false;
  byId("form-title").textContent = "Add a movie alert";
  byId("form-sub").textContent = "We'll email you as soon as it's playing at your theatres.";
  byId("cancel-edit-btn").hidden = true;
  setSaving(saveState.inProgress);

  if (clearForm) {
    input.value = "";
    lookupState.lastMovie = "";
    resetTheatreSelectionToDefault();
  }
  if (wasEditing) renderAlerts();
}

/* =========================================================
   📤 SAVE
   ========================================================= */
async function submitMovieAlert() {
  if (saveState.inProgress) return; // ignore double submits

  const movie = currentMovieName();
  if (!movie) {
    showPopup("warning", "Movie name needed", "Please enter a movie name");
    return;
  }
  if (!userEmail) {
    showPopup("warning", "One moment", "Still checking your sign-in, please try again in a moment");
    return;
  }

  const isPreferred = isPreferredTheatreSelected();
  const selectedTheatres = isPreferred ? getSelectedTheatreNames() : [];
  if (isPreferred && selectedTheatres.length === 0) {
    showPopup("warning", "Choose a theatre", "Pick at least one theatre, or choose All theatres");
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

  showToast("success", body.status === "updated" ? `Alert updated for ${movie}` : `Alert added for ${movie}`);
  exitEditMode(true);
  loadAlerts();
}

function setSaving(saving) {
  if (saving) saveState.started++;
  saveState.inProgress = saving;

  const button = byId("submit-btn");
  button.disabled = saving;
  button.textContent = saving ? SAVING_LABEL : editing ? UPDATE_LABEL : SAVE_LABEL;
}

/* =========================================================
   📋 YOUR ALERTS
   ========================================================= */
function setUpAlertsList() {
  byId("alerts-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const alert = alerts.find((a) => a.id === button.dataset.id);
    if (!alert) return;
    if (button.dataset.action === "edit") enterEditMode(alert);
    if (button.dataset.action === "delete") confirmDelete(alert);
  });

  byId("alerts-status").addEventListener("click", (event) => {
    if (event.target.closest("[data-retry]")) loadAlerts();
  });
}

function setAlertsStatus(text, withRetry) {
  const status = byId("alerts-status");
  status.textContent = text;
  if (withRetry) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "link-btn";
    retry.dataset.retry = "1";
    retry.textContent = "Try again";
    status.append(" ", retry);
  }
}

async function loadAlerts() {
  const seq = ++alertsLoadSeq;
  if (!alerts.length) setAlertsStatus("Loading your alerts…");

  let result;
  try {
    result = await requestJson(ALERTS_URL, { method: "GET" });
  } catch (err) {
    console.warn("Could not load alerts:", err);
    if (seq === alertsLoadSeq) setAlertsStatus("Couldn't load your alerts.", true);
    return;
  }
  if (seq !== alertsLoadSeq) return; // a newer load is running

  if (result.status === 401) {
    redirectToSignIn();
    return;
  }
  if (!result.ok || !result.body || !Array.isArray(result.body.alerts)) {
    setAlertsStatus("Couldn't load your alerts.", true);
    return;
  }

  alerts = result.body.alerts;
  setAlertsStatus("");
  renderAlerts();
}

function describeTheatres(alert) {
  if (!toBoolean(alert.isPreferredTheatre)) return { tag: "All theatres", text: "Every theatre in Chennai", full: "" };
  const names = splitTheatreList(String(alert.preferredTheatres || ""));
  const short = names.map(displayTheatreName);
  const shown = short.slice(0, 2).join(", ");
  const more = short.length > 2 ? ` +${short.length - 2} more` : "";
  return {
    tag: names.length === 1 ? "1 theatre" : `${names.length} theatres`,
    text: shown + more,
    full: names.join("\n"),
  };
}

function renderAlerts() {
  const list = byId("alerts-list");
  const count = byId("alerts-count");
  list.textContent = "";
  count.textContent = alerts.length ? `(${alerts.length})` : "";

  if (!alerts.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    const strong = document.createElement("b");
    strong.textContent = "No alerts yet";
    empty.append(strong, "Add a movie above and we'll email you when it's playing.");
    list.appendChild(empty);
    return;
  }

  alerts.forEach((alert) => {
    const info = describeTheatres(alert);

    const item = document.createElement("li");
    item.className = "alert-item";
    if (editing && editing.id === alert.id) item.classList.add("is-editing");

    const main = document.createElement("div");
    main.className = "alert-main";

    const title = document.createElement("p");
    title.className = "alert-title";
    title.textContent = alert.Movie_name;

    const sub = document.createElement("p");
    sub.className = "alert-sub";
    if (info.full) sub.title = info.full;
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = info.tag;
    sub.append(tag, info.text);

    main.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "alert-actions";
    actions.append(
      actionButton("edit", alert, "Edit", `Edit alert for ${alert.Movie_name}`),
      actionButton("delete", alert, "Delete", `Delete alert for ${alert.Movie_name}`)
    );

    item.append(main, actions);
    list.appendChild(item);
  });
}

function actionButton(action, alert, label, ariaLabel) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = action === "delete" ? "btn-small danger" : "btn-small";
  button.dataset.action = action;
  button.dataset.id = alert.id;
  button.setAttribute("aria-label", ariaLabel);
  button.textContent = label;
  return button;
}

async function confirmDelete(alert) {
  const answer = await Swal.fire({
    icon: "warning",
    title: "Delete this alert?",
    text: `You'll stop getting emails for ${alert.Movie_name}.`,
    showCancelButton: true,
    confirmButtonText: "Delete",
    cancelButtonText: "Keep",
    confirmButtonColor: DANGER,
    reverseButtons: true,
    focusCancel: true,
  });
  if (!answer.isConfirmed) return;

  let result;
  try {
    result = await requestJson(`${ALERTS_URL}/${encodeURIComponent(alert.id)}`, { method: "DELETE" });
  } catch (err) {
    console.warn("Delete failed:", err);
    showError(MSG_UNREACHABLE);
    return;
  }

  if (result.status === 401) {
    redirectToSignIn();
    return;
  }
  // 404: already gone (maybe deleted in another tab) — just refresh the list.
  if (!result.ok && result.status !== 404) {
    showError(describeHttpError(result));
    return;
  }

  if (editing && editing.id === alert.id) exitEditMode(true);
  showToast("success", `Alert deleted for ${alert.Movie_name}`);
  loadAlerts();
}

/* =========================================================
   🌐 HTTP + POPUP HELPERS
   ========================================================= */

// Sign-in token for the API. The page (Slate) and the API are on different domains, so the
// sign-in cookie doesn't reach the API; Catalyst checks this token instead and the API reads
// the user from it. generateAuthToken() already returns "Zoho-oauthtoken <token>" — send as is.
// It was seen to hang once on a fresh page load, so it gets a time limit: a hang must not leave
// Save stuck on "Saving…".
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
  Swal.fire({ icon, title, text, confirmButtonColor: BRAND });
}

function showError(text) {
  showPopup("error", "Error", text);
}

// Small message at the top that disappears by itself. titleText, not title: SweetAlert2
// reads `title` as HTML, and these messages contain movie names typed by the user.
function showToast(icon, text) {
  Swal.fire({
    toast: true,
    position: "top",
    icon,
    titleText: text,
    showConfirmButton: false,
    timer: 2600,
    timerProgressBar: true,
  });
}

/* =========================================================
   🚪 LOGOUT
   ========================================================= */
function logout() {
  catalyst.auth.signOut(SIGN_IN_PAGE);
}
