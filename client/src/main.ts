import './styles/jass.css';
import './styles/autocomplete.css';

interface WeatherRecord {
  city: string;
  date: string;
  icon: string;
  iconDescription: string;
  tempF: number;
  windSpeed: number;
  humidity: number;
}

interface LocationSuggestion {
  name: string;
  state?: string;
  country: string;
  lat: number;
  lon: number;
  label: string;
}

const searchForm = document.getElementById('search-form') as HTMLFormElement;
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const searchButton = document.getElementById('search-button') as HTMLButtonElement;
const feedbackEl = document.getElementById('search-feedback') as HTMLParagraphElement;
const suggestionsContainer = document.getElementById(
  'location-suggestions'
) as HTMLDivElement;
const todayContainer = document.querySelector('#today') as HTMLDivElement;
const forecastContainer = document.querySelector('#forecast') as HTMLDivElement;
const searchHistoryContainer = document.getElementById('history') as HTMLDivElement;
const heading = document.getElementById('search-title') as HTMLHeadingElement;
const weatherIcon = document.getElementById('weather-img') as HTMLImageElement;
const tempEl = document.getElementById('temp') as HTMLParagraphElement;
const windEl = document.getElementById('wind') as HTMLParagraphElement;
const humidityEl = document.getElementById('humidity') as HTMLParagraphElement;

let latestSearch = 0;
// Names removed from recent searches since the latest search began, so its reply can't bring one back.
const removedWhileLoading = new Set<string>();
let suggestions: LocationSuggestion[] = [];
let activeSuggestionIndex = -1;
let suggestionTimer: number | undefined;

// Each request for suggestions can cost one of the weather calls all visitors share, so it waits for a
// pause in typing. Typing on after a request means the pause was too short, so it doubles for that city.
const firstPause = 500;
const longestPause = 4000;
let suggestionPause = firstPause;
const suggestionsPaused = 'City suggestions are paused for now. You can still type a city and press Search.';
let suggestionController: AbortController | null = null;

const setFeedback = (
  message = '',
  state: 'info' | 'error' | 'success' = 'info'
): void => {
  feedbackEl.textContent = message;
  feedbackEl.dataset.state = state;
};

const setLoading = (loading: boolean): void => {
  searchButton.disabled = loading;
  searchButton.textContent = loading ? 'Searching…' : 'Search';
  searchInput.setAttribute('aria-busy', String(loading));
};

const requestJson = async <T>(url: string, options?: RequestInit): Promise<T> => {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      payload && typeof payload.message === 'string'
        ? payload.message
        : 'The weather service could not complete that request.';
    throw new Error(message);
  }

  return payload as T;
};

const fetchWeather = async (
  cityName: string,
  location?: Coordinates
): Promise<WeatherRecord[]> => {
  const weatherData = await requestJson<WeatherRecord[]>('/api/weather/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cityName,
      ...(location ? { lat: location.lat, lon: location.lon } : {}),
    }),
  });

  if (!Array.isArray(weatherData) || weatherData.length === 0) {
    throw new Error('No weather data was returned for that city.');
  }

  return weatherData;
};

const historyKey = 'weather.recentSearches';
const historyLimit = 50;
type Coordinates = Pick<LocationSuggestion, 'lat' | 'lon'>;
interface HistoryEntry {
  cityName: string;
  order: number;
  location?: Coordinates;
}

const parseHistoryEntry = (value: unknown, index: number): HistoryEntry[] => {
  const entry = typeof value === 'string' ? { cityName: value } : value;
  if (!entry || typeof entry !== 'object') return [];
  const { cityName, order, location } = entry as Partial<HistoryEntry>;
  if (typeof cityName !== 'string' || cityName.length > 200 || !cityName.trim()) return [];

  const item = { cityName, order: typeof order === 'number' && Number.isSafeInteger(order) ? order : index };
  const { lat, lon } = location ?? entry as Partial<Coordinates>;
  if (lat === undefined && lon === undefined) return [item];
  if (typeof lat !== 'number' || Math.abs(lat) > 90 || typeof lon !== 'number' || Math.abs(lon) > 180) return [];
  return [{ ...item, location: { lat, lon } }];
};

let sessionHistory: HistoryEntry[] = [];
let storageAvailable = true;

const readHistory = (): HistoryEntry[] => {
  if (!storageAvailable) return sessionHistory;
  let saved: string | null;
  try {
    saved = window.localStorage.getItem(historyKey);
  } catch {
    storageAvailable = false;
    return sessionHistory;
  }
  try {
    const entries: unknown = JSON.parse(saved ?? '[]');
    sessionHistory = Array.isArray(entries) ? entries.slice(-historyLimit).flatMap(parseHistoryEntry) : [];
  } catch {
    sessionHistory = [];
  }
  return sessionHistory;
};

// Returns false when the browser could not store the change, so it lasts only for this page.
const saveHistory = (entries: HistoryEntry[]): boolean => {
  sessionHistory = entries.slice(-historyLimit);
  if (storageAvailable) {
    try {
      window.localStorage.setItem(historyKey, JSON.stringify(sessionHistory));
    } catch {
      storageAvailable = false;
    }
  }
  renderSearchHistory(sessionHistory);
  return storageAvailable;
};

const fetchLocationSuggestions = async (
  query: string,
  signal: AbortSignal
): Promise<LocationSuggestion[]> =>
  requestJson<LocationSuggestion[]>(
    `/api/weather/locations?q=${encodeURIComponent(query)}`,
    { signal }
  );

const renderCurrentWeather = (currentWeather: WeatherRecord): void => {
  const { city, date, icon, iconDescription, tempF, windSpeed, humidity } =
    currentWeather;

  heading.textContent = `Today in ${city} · ${date}`;
  weatherIcon.src = `https://openweathermap.org/img/wn/${icon}@2x.png`;
  weatherIcon.alt = iconDescription;
  weatherIcon.hidden = false;
  heading.append(weatherIcon);

  tempEl.textContent = `Temperature  ${Math.round(tempF)}°F`;
  windEl.textContent = `Wind  ${Math.round(windSpeed)} mph`;
  humidityEl.textContent = `Humidity  ${humidity}%`;

  todayContainer.replaceChildren(heading, tempEl, windEl, humidityEl);
};

const renderForecast = (forecast: WeatherRecord[]): void => {
  forecastContainer.replaceChildren();

  if (!forecast.length) {
    return;
  }

  const headingCol = document.createElement('div');
  const forecastHeading = document.createElement('h4');
  headingCol.className = 'col-12';
  forecastHeading.textContent = '5-Day Forecast';
  headingCol.append(forecastHeading);
  forecastContainer.append(headingCol);

  forecast.forEach(renderForecastCard);
};

const renderForecastCard = (forecast: WeatherRecord): void => {
  const { date, icon, iconDescription, tempF, windSpeed, humidity } = forecast;
  const { col, cardTitle, iconEl, temp, wind, humidityText } =
    createForecastCard();

  cardTitle.textContent = date;
  iconEl.src = `https://openweathermap.org/img/wn/${icon}@2x.png`;
  iconEl.alt = iconDescription;
  temp.textContent = `Temperature  ${Math.round(tempF)}°F`;
  wind.textContent = `Wind  ${Math.round(windSpeed)} mph`;
  humidityText.textContent = `Humidity  ${humidity}%`;

  forecastContainer.append(col);
};

const renderSearchHistory = (historyList: HistoryEntry[]): void => {
  searchHistoryContainer.replaceChildren();

  if (!historyList.length) {
    const emptyState = document.createElement('p');
    emptyState.className = 'text-center';
    emptyState.textContent = 'Your recent searches will appear here.';
    searchHistoryContainer.append(emptyState);
    return;
  }

  // Reopening a search refreshes its lifetime but keeps its row in place.
  [...historyList].sort((a, b) => b.order - a.order).forEach(({ cityName }) => {
    searchHistoryContainer.append(buildHistoryListItem(cityName));
  });
};

const cancelSuggestionRequest = (): void => {
  window.clearTimeout(suggestionTimer);
  suggestionController?.abort();
};

const clearActiveSuggestion = (): void => {
  activeSuggestionIndex = -1;
  searchInput.removeAttribute('aria-activedescendant');
  suggestionsContainer.querySelectorAll('.location-suggestion').forEach((button) => {
    button.classList.remove('is-active');
    button.setAttribute('aria-selected', 'false');
  });
};

// Also drops a list still on its way, so it can't open over the result of a quick search.
const hideSuggestions = (): void => {
  cancelSuggestionRequest();
  suggestionsContainer.hidden = true;
  searchInput.setAttribute('aria-expanded', 'false');
  clearActiveSuggestion();
};

const updateActiveSuggestion = (nextIndex: number): void => {
  const buttons = Array.from(
    suggestionsContainer.querySelectorAll<HTMLButtonElement>('.location-suggestion')
  );

  if (!buttons.length) return;

  activeSuggestionIndex = Math.max(0, Math.min(nextIndex, buttons.length - 1));

  buttons.forEach((button, index) => {
    const isActive = index === activeSuggestionIndex;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-selected', String(isActive));
  });

  const activeButton = buttons[activeSuggestionIndex];
  searchInput.setAttribute('aria-activedescendant', activeButton.id);
  activeButton.scrollIntoView({ block: 'nearest' });
};

const renderLocationSuggestions = (locations: LocationSuggestion[]): void => {
  suggestions = locations;
  suggestionsContainer.replaceChildren();
  activeSuggestionIndex = -1;

  if (!locations.length) {
    hideSuggestions();
    return;
  }

  locations.forEach((location, index) => {
    const button = document.createElement('button');
    const copy = document.createElement('span');
    const name = document.createElement('span');
    const meta = document.createElement('span');

    button.type = 'button';
    button.id = `location-suggestion-${index}`;
    button.className = 'location-suggestion';
    button.dataset.index = String(index);
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');

    copy.className = 'location-suggestion__copy';
    name.className = 'location-suggestion__name';
    meta.className = 'location-suggestion__meta';

    name.textContent = location.name;
    meta.textContent = [location.state, location.country].filter(Boolean).join(', ');

    copy.append(name, meta);
    button.append(copy);
    suggestionsContainer.append(button);
  });

  suggestionsContainer.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
};

const queueLocationSuggestions = (): void => {
  const query = searchInput.value.trim();

  cancelSuggestionRequest();
  // New text was typed, so Enter must search that and not the place highlighted before.
  clearActiveSuggestion();
  // Places from the earlier text that don't match the new text must not stay pickable.
  if (!suggestionsContainer.hidden) {
    const typed = query.toLowerCase();
    renderLocationSuggestions(suggestions.filter(({ name }) => name.toLowerCase().startsWith(typed)));
  }

  if (query.length < 2) {
    suggestionPause = firstPause;
    suggestions = [];
    hideSuggestions();
    return;
  }

  suggestionTimer = window.setTimeout(async () => {
    suggestionPause = Math.min(suggestionPause * 2, longestPause);
    const controller = new AbortController();
    suggestionController = controller;

    try {
      const locations = await fetchLocationSuggestions(
        query,
        controller.signal
      );

      if (!controller.signal.aborted && searchInput.value.trim() === query) {
        renderLocationSuggestions(locations);
        if (feedbackEl.textContent === suggestionsPaused) setFeedback();
      }
    } catch {
      if (controller.signal.aborted) return;
      hideSuggestions();
      setFeedback(suggestionsPaused);
    }
  }, suggestionPause);
};

// On stacked layouts the results sit below the search panel, out of view.
const revealResults = (): void => {
  if (!window.matchMedia('(max-width: 991.98px)').matches) return;

  searchInput.blur();
  todayContainer.scrollIntoView({ block: 'start' });
};

const runWeatherSearch = async (
  cityName: string,
  location?: Coordinates
): Promise<void> => {
  const search = ++latestSearch;
  const cleanCity = cityName.trim();

  if (!cleanCity) {
    setLoading(false);
    setFeedback('Enter a city name to search.', 'error');
    searchInput.focus();
    return;
  }

  hideSuggestions();
  suggestionPause = firstPause;
  removedWhileLoading.clear();
  const submitted = searchInput.value;
  setLoading(true);
  setFeedback(`Loading weather for ${cleanCity}…`);

  try {
    const weatherData = await fetchWeather(cleanCity, location);
    if (search !== latestSearch) return;
    renderCurrentWeather(weatherData[0]);
    renderForecast(weatherData.slice(1, 6));
    const recent = readHistory();
    const previous = recent.find(item => item.cityName === cleanCity);
    const order = previous?.order ?? Math.max(-1, ...recent.map(item => item.order)) + 1;
    const entry = { cityName: cleanCity, order, ...(location && { location: { lat: location.lat, lon: location.lon } }) };
    if (!removedWhileLoading.has(cleanCity)) {
      saveHistory([...recent.filter(item => item.cityName !== cleanCity), entry]);
    }
    setFeedback(`Weather updated for ${cleanCity}.`, 'success');
    // Leave the box alone if something else was typed while the weather loaded.
    if (searchInput.value === submitted) {
      searchInput.value = cleanCity;
      revealResults();
    }
  } catch (error) {
    if (search !== latestSearch) return;
    const message =
      error instanceof Error ? error.message : 'Unable to load weather right now.';
    setFeedback(message, 'error');
  } finally {
    if (search === latestSearch) setLoading(false);
  }
};

const selectLocationSuggestion = async (index: number): Promise<void> => {
  const location = suggestions[index];
  if (!location) return;

  searchInput.value = location.label;
  await runWeatherSearch(location.label, location);
};

const createForecastCard = () => {
  const col = document.createElement('div');
  const card = document.createElement('article');
  const cardBody = document.createElement('div');
  const cardTitle = document.createElement('h5');
  const iconEl = document.createElement('img');
  const temp = document.createElement('p');
  const wind = document.createElement('p');
  const humidityText = document.createElement('p');

  col.className = 'col-auto';
  card.className = 'forecast-card card';
  cardBody.className = 'card-body';
  cardTitle.className = 'card-title';
  temp.className = 'card-text';
  wind.className = 'card-text';
  humidityText.className = 'card-text';

  cardBody.append(cardTitle, iconEl, temp, wind, humidityText);
  card.append(cardBody);
  col.append(card);

  return { col, cardTitle, iconEl, temp, wind, humidityText };
};

const createHistoryButton = (city: string): HTMLButtonElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'history-btn btn col-10';
  button.dataset.cityName = city;
  button.textContent = city;
  return button;
};

const createDeleteButton = (city: string): HTMLButtonElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'fas fa-trash-alt delete-city btn col-2';
  button.dataset.cityName = city;
  button.setAttribute('aria-label', `Remove ${city} from search history`);
  return button;
};

const buildHistoryListItem = (city: string): HTMLDivElement => {
  const historyDiv = document.createElement('div');
  historyDiv.className = 'display-flex gap-2 m-1';
  historyDiv.append(createHistoryButton(city), createDeleteButton(city));
  return historyDiv;
};

const handleSearchFormSubmit = async (event: SubmitEvent): Promise<void> => {
  event.preventDefault();
  await runWeatherSearch(searchInput.value);
};

const handleSearchHistoryClick = async (event: MouseEvent): Promise<void> => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  const historyButton = target.closest<HTMLButtonElement>('.history-btn');
  if (!historyButton) return;

  const city = historyButton.dataset.cityName;
  if (!city) return;

  searchInput.value = city;
  const entry = sessionHistory.find(item => item.cityName === city);
  await runWeatherSearch(city, entry?.location);
};

const handleDeleteHistoryClick = (event: MouseEvent): void => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  const deleteButton = target.closest<HTMLButtonElement>('.delete-city');
  if (!deleteButton) return;

  event.stopPropagation();
  const name = deleteButton.dataset.cityName;
  if (!name) return;
  removedWhileLoading.add(name);
  const removeButtons = () => searchHistoryContainer.querySelectorAll<HTMLButtonElement>('.delete-city');
  const focusIndex = event.detail === 0 ? Array.from(removeButtons()).indexOf(deleteButton) : -1;
  if (saveHistory(readHistory().filter(entry => entry.cityName !== name))) {
    setFeedback('Search removed.', 'success');
  } else {
    setFeedback('Removed for now. This browser could not save the change, so it may come back when you reload.');
  }
  if (focusIndex >= 0) {
    const remaining = removeButtons();
    (remaining[Math.min(focusIndex, remaining.length - 1)] ?? searchInput).focus();
  }
};

searchForm.addEventListener('submit', (event) => {
  void handleSearchFormSubmit(event);
});

searchInput.addEventListener('input', queueLocationSuggestions);

searchInput.addEventListener('keydown', (event) => {
  if (suggestionsContainer.hidden || !suggestions.length) return;

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    updateActiveSuggestion(
      activeSuggestionIndex < 0 ? 0 : activeSuggestionIndex + 1
    );
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    updateActiveSuggestion(
      activeSuggestionIndex < 0
        ? suggestions.length - 1
        : activeSuggestionIndex - 1
    );
  } else if (event.key === 'Enter' && activeSuggestionIndex >= 0) {
    event.preventDefault();
    void selectLocationSuggestion(activeSuggestionIndex);
  } else if (event.key === 'Escape') {
    hideSuggestions();
  }
});

suggestionsContainer.addEventListener('mousedown', (event) => {
  event.preventDefault();
});

suggestionsContainer.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  const button = target.closest<HTMLButtonElement>('.location-suggestion');
  if (!button) return;

  const index = Number(button.dataset.index);
  if (!Number.isInteger(index)) return;

  void selectLocationSuggestion(index);
});

searchHistoryContainer.addEventListener('click', (event) => {
  void handleSearchHistoryClick(event);
  handleDeleteHistoryClick(event);
});

document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Node)) return;

  if (!searchForm.contains(target)) {
    hideSuggestions();
  }
});

renderSearchHistory(readHistory());
