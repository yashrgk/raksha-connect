let HELPLINES = [];

const STATES_AND_UTS = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
];

const elements = {
  helplineList: document.querySelector("#helpline-list"),
  helplineSearch: document.querySelector("#helpline-search"),
  categoryFilter: document.querySelector("#category-filter"),
  stateSelect: document.querySelector("#state-select"),
  stateNote: document.querySelector("#state-note"),
  locateButton: document.querySelector("#locate-button"),
  heroLocate: document.querySelector("#hero-locate"),
  placeSearchForm: document.querySelector("#place-search-form"),
  placeQuery: document.querySelector("#place-query"),
  radiusSelect: document.querySelector("#radius-select"),
  locationLabel: document.querySelector("#location-label"),
  locationSubtitle: document.querySelector("#location-subtitle"),
  placeResults: document.querySelector("#place-results"),
  hospitalCount: document.querySelector("#hospital-count"),
  policeCount: document.querySelector("#police-count"),
  openMapLink: document.querySelector("#open-map-link"),
  resultTabs: [...document.querySelectorAll(".result-tab")],
};

let activeLocation = null;
let nearbyPlaces = { hospital: [], police: [] };
let activePlaceKind = "hospital";
let requestSequence = 0;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function renderHelplines() {
  const search = elements.helplineSearch.value.trim().toLocaleLowerCase("en");
  const category = elements.categoryFilter.value;
  const selected = HELPLINES.filter((item) => {
    const matchesCategory = category === "all" || item.category === category;
    const searchable = `${item.name} ${item.number} ${item.categoryLabel} ${item.availability} ${item.coverage} ${item.keywords}`
      .toLocaleLowerCase("en");
    return matchesCategory && searchable.includes(search);
  });

  if (selected.length === 0) {
    elements.helplineList.innerHTML = '<div class="no-results">No helplines match your search.</div>';
    return;
  }

  elements.helplineList.innerHTML = selected.map((item) => `
    <article class="helpline-card">
      <div class="helpline-card-top">
        <div class="helpline-card-title">
          <span class="service-icon ${escapeHtml(item.category)}" aria-hidden="true">${escapeHtml(item.icon)}</span>
          <div>
            <h3>${escapeHtml(item.name)}</h3>
            <span class="availability">${escapeHtml(item.availability)}</span>
          </div>
        </div>
        ${item.verified ? '<span class="verified-tag">Source listed</span>' : ""}
      </div>
      <div class="helpline-card-bottom">
        <a class="helpline-number" href="${telHref(item.number)}" aria-label="Call ${escapeHtml(item.name)} at ${escapeHtml(item.number)}">${escapeHtml(item.number)}</a>
        <a class="call-button" href="${telHref(item.number)}"><span aria-hidden="true">☎</span> Call</a>
      </div>
      <span class="availability">${escapeHtml(item.coverage)}</span>
      <a class="source-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.source)} ↗</a>
    </article>
  `).join("");
}

async function readApiJson(response) {
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  let payload;

  try {
    payload = JSON.parse(body);
  } catch {
    if (contentType.includes("text/html") || /^\s*(?:<!doctype html|<html)/i.test(body)) {
      throw new Error(
        "The site returned an HTML page instead of API data. On localhost, run `npm start` from the project folder and open `http://localhost:3000` (not Live Server or a static preview). For a public site, deploy it as a Node.js Web Service. Confirm `/api/health` returns JSON with status `ok`.",
      );
    }
    throw new Error(`The server returned an invalid response (HTTP ${response.status}). Please try again later.`);
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("The server returned an invalid API response. Please try again later.");
  }
  return payload;
}

async function loadHelplines() {
  try {
    const response = await fetch("/api/helplines");
    const payload = await readApiJson(response);
    if (!response.ok) throw new Error(payload.error || "Helpline directory could not be loaded.");
    if (!Array.isArray(payload.helplines)) throw new Error("Helpline directory returned invalid data.");
    HELPLINES = payload.helplines;
    renderHelplines();
  } catch (error) {
    elements.helplineList.innerHTML = `<div class="no-results">The helpline directory could not be loaded: ${escapeHtml(error.message)} Please refresh the page.</div>`;
  }
}

function renderStateOptions() {
  const options = STATES_AND_UTS
    .map((state) => `<option value="${escapeHtml(state)}">${escapeHtml(state)}</option>`)
    .join("");
  elements.stateSelect.insertAdjacentHTML("beforeend", options);
}

function telHref(number) {
  return `tel:${String(number).replace(/[^\d+*#,;]/g, "")}`;
}

function updateStateNote() {
  const state = elements.stateSelect.value;
  if (!state) {
    elements.stateNote.hidden = true;
    elements.stateNote.textContent = "";
    return;
  }

  elements.stateNote.textContent = `National helplines are shown for ${state}; a complete state-specific directory is not available yet. Check with your state service for local availability and routing of 108, 102, 181, and 1091. In an emergency, dial 112.`;
  elements.stateNote.hidden = false;
}

function setLoading(message) {
  elements.placeResults.innerHTML = `
    <div class="nearby-message" role="status">
      <strong>${escapeHtml(message)}</strong>
      <span>Nearby places are being requested from OpenStreetMap. This may take a few seconds.</span>
    </div>
  `;
}

function setNearbyError(title, detail) {
  elements.placeResults.innerHTML = `
    <div class="nearby-message is-error" role="alert">
      <strong>${escapeHtml(title)}</strong>
      <span>${escapeHtml(detail)}</span>
    </div>
  `;
}

function mapLinkForLocation(location) {
  const params = new URLSearchParams({
    mlat: String(location.lat),
    mlon: String(location.lon),
    zoom: "15",
  });
  return `https://www.openstreetmap.org/?${params.toString()}`;
}

function renderPlaceResults() {
  const places = nearbyPlaces[activePlaceKind];
  elements.placeResults.setAttribute("aria-labelledby", activePlaceKind === "hospital" ? "tab-hospitals" : "tab-police");

  if (!places.length) {
    elements.placeResults.innerHTML = `
      <div class="nearby-message">
        <strong>No listed ${activePlaceKind === "hospital" ? "hospitals" : "police stations"} found within this radius.</strong>
        <span>Try a wider search radius or check the map. Results may be incomplete—in an emergency, call 112.</span>
      </div>
    `;
    return;
  }

  const items = places.map((place) => {
    const title = place.name || (activePlaceKind === "hospital" ? "Unnamed hospital" : "Police station");
    const address = place.address || "Address not listed";
    const phone = place.phone || "";
    const phoneLink = phone
      ? `<a href="${telHref(phone)}">Call ${escapeHtml(phone)}</a>`
      : "";
    const directionUrl = `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lon}`;
    return `
      <article class="place-card">
        <span class="place-card-icon ${activePlaceKind === "police" ? "police" : ""}" aria-hidden="true">${activePlaceKind === "hospital" ? "✚" : "♢"}</span>
        <div class="place-card-content">
          <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
          <span class="place-card-address" title="${escapeHtml(address)}">${escapeHtml(address)}</span>
          <div class="place-card-meta">
            <span class="place-distance">${place.distanceKm.toFixed(1)} km</span>
            <span class="place-card-actions">
              ${phoneLink}
              <a href="${directionUrl}" target="_blank" rel="noopener noreferrer">Directions ↗</a>
            </span>
          </div>
        </div>
      </article>
    `;
  }).join("");

  elements.placeResults.innerHTML = `<div class="place-list">${items}</div>`;
}

function setActiveTab(kind) {
  activePlaceKind = kind;
  elements.resultTabs.forEach((tab) => {
    const isActive = tab.dataset.kind === kind;
    tab.classList.toggle("is-active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
  });
  renderPlaceResults();
}

async function findNearby(location, label, subtitle) {
  activeLocation = location;
  elements.locationLabel.textContent = label;
  elements.locationSubtitle.textContent = subtitle;
  elements.openMapLink.href = mapLinkForLocation(location);
  elements.openMapLink.hidden = false;
  const radius = Number(elements.radiusSelect.value);
  const sequence = ++requestSequence;
  nearbyPlaces = { hospital: [], police: [] };
  elements.hospitalCount.textContent = "…";
  elements.policeCount.textContent = "…";
  setLoading("Searching nearby places");

  try {
    nearbyPlaces.hospital = await loadNearbyPlaces(location, "hospital", radius);
    if (sequence !== requestSequence) return;
    nearbyPlaces.police = await loadNearbyPlaces(location, "police", radius);
    if (sequence !== requestSequence) return;
    elements.hospitalCount.textContent = String(nearbyPlaces.hospital.length);
    elements.policeCount.textContent = String(nearbyPlaces.police.length);
    renderPlaceResults();
  } catch (error) {
    if (sequence !== requestSequence) return;
    elements.hospitalCount.textContent = "—";
    elements.policeCount.textContent = "—";
    setNearbyError(
      "Nearby information is temporarily unavailable.",
      `${error.message} Check your internet connection, try again shortly, or call 112 directly.`,
    );
  }
}

async function loadNearbyPlaces(location, kind, radius) {
  const params = new URLSearchParams({
    lat: String(location.lat),
    lon: String(location.lon),
    radius: String(radius),
    kind,
  });
  const response = await fetch(`/api/places?${params.toString()}`);
  const payload = await readApiJson(response);
  if (!response.ok) throw new Error(payload.error || "Nearby information is unavailable.");
  if (!Array.isArray(payload.places)) throw new Error("The places response was invalid.");
  return payload.places;
}

function locateUser() {
  if (!navigator.geolocation) {
    setNearbyError("This browser does not support location access.", "Search by city, area, or PIN code instead.");
    return;
  }

  elements.locationLabel.textContent = "Getting your location…";
  elements.locationSubtitle.textContent = "Your browser will ask for permission";
  elements.hospitalCount.textContent = "—";
  elements.policeCount.textContent = "—";
  setLoading("Waiting for location permission");

  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      const location = { lat: coords.latitude, lon: coords.longitude };
      findNearby(location, "Your current location", "Your location is not stored by this website");
    },
    (error) => {
      const messages = {
        1: "Location permission was denied. Allow it in your browser settings or search for an area.",
        2: "Your location could not be determined. Turn on GPS or search for an area.",
        3: "Getting your location took too long. Try again or search for an area.",
      };
      elements.hospitalCount.textContent = "—";
      elements.policeCount.textContent = "—";
      setNearbyError("Could not use your location.", messages[error.code] || "Try searching for an area instead.");
      elements.locationLabel.textContent = "Choose a location";
      elements.locationSubtitle.textContent = "Your precise location is not stored";
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
}

async function searchPlace(event) {
  event.preventDefault();
  const query = elements.placeQuery.value.trim();
  if (query.length < 2) {
    setNearbyError("Enter a more specific area.", "Try searching for a city, neighbourhood, or PIN code.");
    return;
  }

  elements.locationLabel.textContent = "Searching for this area…";
  elements.locationSubtitle.textContent = "The search is sent to OpenStreetMap";
  elements.hospitalCount.textContent = "—";
  elements.policeCount.textContent = "—";
  setLoading("Finding the location you entered");

  try {
    const params = new URLSearchParams({ q: query });
    const response = await fetch(`/api/geocode?${params.toString()}`);
    const payload = await readApiJson(response);
    if (!response.ok) throw new Error(payload.error || "The area search service is currently unavailable.");
    const results = payload.results;
    if (!results.length) {
      elements.hospitalCount.textContent = "—";
      elements.policeCount.textContent = "—";
      setNearbyError("Area not found.", "Check the name or PIN code. You do not need to enter a full address.");
      elements.locationLabel.textContent = "Choose a location";
      elements.locationSubtitle.textContent = "Your precise location is not stored";
      return;
    }

    const result = results[0];
    const location = { lat: Number(result.lat), lon: Number(result.lon) };
    const address = result.address || {};
    const label = address.suburb || address.neighbourhood || address.city || address.town || address.village || query;
    const subtitle = [address.state, address.postcode].filter(Boolean).join(" · ") || "Approximate location";
    await findNearby(location, label, subtitle);
  } catch (error) {
    elements.hospitalCount.textContent = "—";
    elements.policeCount.textContent = "—";
    setNearbyError("Area search could not be completed.", `${error.message} Try again later or allow location access.`);
    elements.locationLabel.textContent = "Choose a location";
    elements.locationSubtitle.textContent = "Your precise location is not stored";
  }
}

function initialize() {
  renderStateOptions();
  loadHelplines();

  elements.helplineSearch.addEventListener("input", renderHelplines);
  elements.categoryFilter.addEventListener("change", renderHelplines);
  elements.stateSelect.addEventListener("change", updateStateNote);
  elements.locateButton.addEventListener("click", locateUser);
  elements.heroLocate.addEventListener("click", () => {
    document.querySelector("#nearby").scrollIntoView({ behavior: "smooth" });
    locateUser();
  });
  elements.placeSearchForm.addEventListener("submit", searchPlace);
  elements.radiusSelect.addEventListener("change", () => {
    if (activeLocation) {
      findNearby(activeLocation, elements.locationLabel.textContent, elements.locationSubtitle.textContent);
    }
  });
  elements.resultTabs.forEach((tab) => {
    tab.addEventListener("click", () => setActiveTab(tab.dataset.kind));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      elements.helplineSearch.focus();
    }
  });
}

initialize();
