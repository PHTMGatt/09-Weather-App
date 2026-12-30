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

interface CurrentWeather extends WeatherRecord {
  place?: string;
  time: string;
  feelsLikeF?: number;
  highF?: number;
  lowF?: number;
  rainChance?: number;
}

interface ForecastDay extends WeatherRecord {
  highF?: number;
  lowF?: number;
  rainChance?: number;
  /** The forecast ends on this day, at this time. */
  until?: string;
}

type CityWeather = [CurrentWeather, ...ForecastDay[]];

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
const results = document.getElementById('results') as HTMLDivElement;
const todayCard = document.getElementById('today') as HTMLElement;
const heading = document.getElementById('search-title') as HTMLHeadingElement;
const whenEl = document.getElementById('today-when') as HTMLParagraphElement;
const examples = document.getElementById('examples') as HTMLDivElement;
const todayWeather = document.getElementById('today-weather') as HTMLDivElement;
const weatherIcon = document.getElementById('weather-img') as HTMLImageElement;
const tempEl = document.getElementById('temp') as HTMLParagraphElement;
const skyEl = document.getElementById('sky') as HTMLParagraphElement;
const feelsLikeEl = document.getElementById('feels-like') as HTMLParagraphElement;
const todayNote = document.getElementById('today-note') as HTMLParagraphElement;
const todayDetails = document.getElementById('today-details') as HTMLDListElement;
const loadingNote = document.getElementById('loading-note') as HTMLParagraphElement;
const forecastContainer = document.getElementById('forecast') as HTMLElement;
const searchHistoryContainer = document.getElementById('history') as HTMLDivElement;
const historyEdit = document.getElementById('history-edit') as HTMLButtonElement;
const historyMore = document.getElementById('history-more') as HTMLButtonElement;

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

const setSearching = (searching: boolean): void => {
  searchButton.disabled = searching;
  searchButton.textContent = searching ? 'Searching…' : 'Search';
};

// The old weather stays in place, dimmed, so it can't be taken for the new city's.
let slowTimer: number | undefined;
const showLoading = (city?: string): void => {
  window.clearTimeout(slowTimer);
  loadingNote.hidden = !city;
  results.setAttribute('aria-busy', String(Boolean(city)));
  if (!city) return;

  loadingNote.textContent = `Loading ${city}…`;
  // The free server sleeps when nobody visits, and takes up to a minute to wake.
  slowTimer = window.setTimeout(() => {
    loadingNote.textContent = 'Still loading. The server may be waking up, which can take a minute.';
    setFeedback(loadingNote.textContent);
  }, 6000);
};

const requestJson = async <T>(url: string, options?: RequestInit): Promise<T> => {
  const response = await fetch(url, options).catch((error) => {
    throw new Error(error?.name === 'TimeoutError'
      ? 'This took too long. Try again.'
      : 'Could not reach the weather server. Check your internet connection and try again.');
  });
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
): Promise<CityWeather> => {
  const weatherData = await requestJson<CityWeather>('/api/weather/', {
    method: 'POST',
    signal: AbortSignal.timeout(90_000),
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

// "howell" and "Howell" are one search, kept as it was first written.
const sameCity = (name: string) => ({ cityName }: HistoryEntry): boolean => cityName.toLowerCase() === name.toLowerCase();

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

const createText = (tag: string, className: string, text: string): HTMLElement => {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
};

// The provider's icon codes: a number for the sky, then d for day or n for night.
const icons: Record<string, string> = {
  '01d': 'clear-day', '01n': 'clear-night', '02d': 'partly-day', '02n': 'partly-night',
  '03': 'cloud', '04': 'overcast', '09': 'shower', '10': 'rain', '11': 'storm', '13': 'snow', '50': 'fog',
};
const iconPath = (code = ''): string => `/icons/${icons[code] ?? icons[code.slice(0, 2)] ?? 'cloud'}.svg`;
const degrees = (temp: number): string => `${Math.round(temp) || 0}°`; // "|| 0" turns -0 into 0
const rainOrSnow = (icon = ''): string => (icon.startsWith('13') ? 'Snow' : 'Rain');
// The provider says things like "light intensity shower rain".
const inWords = (sky = ''): string => (sky.charAt(0).toUpperCase() + sky.slice(1)).replace(' intensity', '');

const renderCurrentWeather = (now: CurrentWeather, label: string): void => {
  const [name, ...region] = label.split(', ');
  const temp = `${degrees(now.tempF)}F`;

  heading.textContent = `Today in ${name}`;
  whenEl.textContent = [region.join(', '), `${now.date}, ${now.time} local time`].filter(Boolean).join(' · ');
  weatherIcon.src = iconPath(now.icon);
  tempEl.textContent = temp;
  skyEl.textContent = inWords(now.iconDescription);

  feelsLikeEl.textContent = now.feelsLikeF === undefined ? '' : `Feels like ${degrees(now.feelsLikeF)}`;

  const details = [['Wind', `${Math.round(now.windSpeed)} mph`], ['Humidity', `${now.humidity}%`]];
  if (now.rainChance !== undefined) details.unshift([rainOrSnow(now.icon), `${now.rainChance}%`]);
  if (now.highF !== undefined && now.lowF !== undefined) {
    details.unshift(['High', degrees(now.highF)], ['Low', degrees(now.lowF)]);
  }
  todayNote.hidden = now.highF === undefined;
  todayDetails.replaceChildren(...details.map(([term = '', value = '']) => {
    const detail = document.createElement('div');
    detail.append(createText('dt', '', term), createText('dd', '', value));
    return detail;
  }));

  examples.hidden = true;
  todayWeather.hidden = false;
  results.dataset.state = 'ready';
  document.title = `${temp} in ${name} · Weather Dashboard`;
};

const renderForecast = (forecast: ForecastDay[]): void => {
  if (!forecast.length) {
    forecastContainer.replaceChildren();
    return;
  }

  forecastContainer.replaceChildren(
    createText('h3', 'section-label', `Next ${forecast.length} days`),
    ...forecast.map(createForecastCard),
    ...(forecast.length < 5 ? [createText('p', 'note', 'The free forecast reaches four days right now. The fifth comes later in the day.')] : [])
  );
};

const shortHistory = 5;
let allHistoryShown = false;
let editingHistory = false;

const renderSearchHistory = (historyList: HistoryEntry[]): void => {
  searchHistoryContainer.replaceChildren();
  // The remove buttons stay out of the way until they are asked for.
  editingHistory = editingHistory && historyList.length > 0;
  historyEdit.hidden = !historyList.length;
  historyEdit.textContent = editingHistory ? 'Done' : 'Edit';
  searchHistoryContainer.dataset.editing = String(editingHistory);
  historyMore.hidden = historyList.length <= shortHistory;
  historyMore.textContent = allHistoryShown ? 'Show fewer' : `Show all ${historyList.length}`;
  historyMore.setAttribute('aria-expanded', String(allHistoryShown));

  if (!historyList.length) {
    searchHistoryContainer.append(createText('p', 'history-empty', 'Your recent searches will appear here.'));
    return;
  }

  // Reopening a search refreshes its lifetime but keeps its row in place.
  [...historyList].sort((a, b) => b.order - a.order).forEach(({ cityName }, index) => {
    const row = buildHistoryListItem(cityName);
    row.hidden = !allHistoryShown && index >= shortHistory; // On a phone they are one row to swipe, and all show.
    searchHistoryContainer.append(row);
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
    button.tabIndex = -1; // The arrow keys choose, and Tab goes on to the Search button.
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
  todayCard.scrollIntoView({ block: 'start' });
};

// `reopening` shows the last city again when the page opens. The visitor didn't ask for it, so it leaves
// the search box, the recent searches and the place on the page alone.
const runWeatherSearch = async (
  cityName: string,
  location?: Coordinates,
  reopening = false
): Promise<void> => {
  const search = ++latestSearch;
  const cleanCity = cityName.trim();

  if (!cleanCity) {
    setSearching(false);
    showLoading();
    setFeedback('Enter a city name to search.', 'error');
    searchInput.focus();
    return;
  }

  if (!reopening) {
    hideSuggestions();
    setSearching(true);
    setFeedback(`Loading weather for ${cleanCity}…`);
  }
  suggestionPause = firstPause;
  removedWhileLoading.clear();
  const submitted = searchInput.value;
  showLoading(cleanCity);

  try {
    const [now, ...days] = await fetchWeather(cleanCity, location);
    if (search !== latestSearch) return;
    renderCurrentWeather(now, location ? cleanCity : now.place ?? now.city);
    renderForecast(days);
    if (reopening) {
      setFeedback();
      return;
    }
    const recent = readHistory();
    const previous = recent.find(sameCity(cleanCity));
    const order = previous?.order ?? Math.max(-1, ...recent.map(item => item.order)) + 1;
    const entry = { cityName: previous?.cityName ?? cleanCity, order, ...(location && { location: { lat: location.lat, lon: location.lon } }) };
    if (!removedWhileLoading.has(cleanCity.toLowerCase())) {
      saveHistory([...recent.filter(item => !sameCity(cleanCity)(item)), entry]);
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
    // After a tap on a recent search, the message can be out of view on a phone.
    if (!reopening) feedbackEl.scrollIntoView({ block: 'nearest' });
  } finally {
    if (search === latestSearch) {
      setSearching(false);
      showLoading();
    }
  }
};

const selectLocationSuggestion = async (index: number): Promise<void> => {
  const location = suggestions[index];
  if (!location) return;

  searchInput.value = location.label;
  await runWeatherSearch(location.label, location);
};

const createForecastCard = (day: ForecastDay): HTMLElement => {
  const card = createText('article', 'forecast-card', '');
  const icon = document.createElement('img');
  const temps = createText('p', 'forecast-card__temps', '');

  icon.src = iconPath(day.icon);
  icon.alt = '';
  icon.width = 56;
  icon.height = 56;

  if (day.highF !== undefined && day.lowF !== undefined) {
    temps.append(
      createText('span', 'visually-hidden', 'High '),
      createText('strong', '', degrees(day.highF)),
      createText('span', 'forecast-card__low', ` low ${degrees(day.lowF)}`)
    );
  } else {
    temps.append(createText('strong', '', degrees(day.tempF)));
  }

  card.append(
    createText('h4', 'forecast-card__date', day.date),
    icon,
    createText('p', 'forecast-card__sky', inWords(day.iconDescription)),
    temps
  );
  if (day.rainChance !== undefined) {
    card.append(createText('p', 'forecast-card__rain', `${rainOrSnow(day.icon)} ${day.rainChance}%`));
  } else if (day.until) {
    card.append(createText('p', 'forecast-card__until', `At ${day.until}, where the forecast ends`));
  }
  return card;
};

const createHistoryButton = (city: string): HTMLButtonElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'history-btn btn';
  button.dataset.cityName = city;
  button.textContent = city;
  return button;
};

const createDeleteButton = (city: string): HTMLButtonElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'delete-city btn';
  button.dataset.cityName = city;
  button.setAttribute('aria-label', `Remove ${city} from search history`);
  return button;
};

const buildHistoryListItem = (city: string): HTMLDivElement => {
  const historyDiv = document.createElement('div');
  historyDiv.className = 'history-row';
  historyDiv.append(createHistoryButton(city), createDeleteButton(city));
  return historyDiv;
};

const handleSearchFormSubmit = async (event: SubmitEvent): Promise<void> => {
  event.preventDefault();
  // A place picked before is named in full in the box, so go to that same spot again.
  const city = searchInput.value.trim();
  const saved = readHistory().find(sameCity(city));
  await runWeatherSearch(saved?.cityName ?? city, saved?.location);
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
  removedWhileLoading.add(name.toLowerCase());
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

searchInput.addEventListener('blur', hideSuggestions);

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

historyEdit.addEventListener('click', () => {
  editingHistory = !editingHistory;
  renderSearchHistory(sessionHistory);
});

historyMore.addEventListener('click', () => {
  allHistoryShown = !allHistoryShown;
  renderSearchHistory(sessionHistory);
});

examples.addEventListener('click', (event) => {
  const target = event.target;
  if (target instanceof HTMLElement && target.closest('.example-city')) {
    void runWeatherSearch(target.textContent ?? '');
  }
});

document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Node)) return;

  if (!searchForm.contains(target)) {
    hideSuggestions();
  }
});

renderSearchHistory(readHistory());

document.addEventListener('DOMContentLoaded', () => {
  const [last] = sessionHistory.slice(-1);
  if (last) void runWeatherSearch(last.cityName, last.location, true);
});
