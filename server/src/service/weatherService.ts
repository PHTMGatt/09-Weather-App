import { spendCall } from './callBudget.js';
import { LookupCache } from './lookupCache.js';

export class CityNotFoundError extends Error {}

interface Coordinates {
  lat: number;
  lon: number;
}

interface GeocodeLocation extends Coordinates {
  name: string;
  country: string;
  state?: string;
}

export interface LocationSuggestion extends Coordinates {
  name: string;
  country: string;
  state?: string;
  label: string;
}

interface OpenWeatherForecastItem {
  dt_txt: string;
  pop?: number;
  main: {
    temp: number;
    humidity: number;
  };
  weather: Array<{
    icon: string;
    description: string;
  }>;
  wind: {
    speed: number;
  };
}

interface OpenWeatherForecastResponse {
  list: OpenWeatherForecastItem[];
}

interface OpenWeatherCurrentResponse {
  name: string;
  dt: number;
  timezone: number;
  main: {
    temp: number;
    feels_like?: number;
    humidity: number;
  };
  weather: Array<{
    icon: string;
    description: string;
  }>;
  wind: {
    speed: number;
  };
}

const isNumber = (value: unknown): value is number => Number.isFinite(value);
const numbers = (...values: unknown[]): boolean => values.every(isNumber);

// An incomplete answer must fail the lookup. Returned as if it were fine, it would also be cached.
const isLocation = (place?: Partial<GeocodeLocation>): boolean =>
  Boolean(place?.name) && numbers(place?.lat, place?.lon);

const hasConditions = (item?: OpenWeatherForecastItem | OpenWeatherCurrentResponse): boolean =>
  Boolean(item?.weather?.[0]) && numbers(item?.main?.temp, item?.main?.humidity, item?.wind?.speed);

interface Weather {
  city: string;
  date: string;
  icon: string;
  iconDescription: string;
  tempF: number;
  windSpeed: number;
  humidity: number;
}

/** What it is like there now. High, low and rain are for the rest of today, and left out when little is left of it. */
interface CurrentWeather extends Weather {
  /** The place that was searched, such as "Tokyo, JP". The provider's own `city` can be a district of it. */
  place?: string;
  time: string;
  feelsLikeF?: number;
  highF?: number;
  lowF?: number;
  rainChance?: number;
}

/**
 * A day after today. The sky, temperature, wind and humidity are for midday, with the day's high, low and chance of rain.
 * When the forecast ends before that day's afternoon, they are its last reading, taken at `until`, and the rest is left out.
 */
interface ForecastDay extends Weather {
  highF?: number;
  lowF?: number;
  rainChance?: number;
  until?: string;
}

type CityWeather = [CurrentWeather, ...ForecastDay[]];

const DAY = 86400;

class WeatherService {
  private readonly baseURL = 'https://api.openweathermap.org';
  private readonly usStateCodes = new Set([
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
    'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
    'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
    'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
    'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
    'DC',
  ]);
  private weather = new LookupCache<CityWeather>();
  private suggestions = new LookupCache<LocationSuggestion[]>();

  private get apiKey(): string {
    return process.env.API_KEY?.trim() || '';
  }

  private ensureConfigured(): void {
    if (!this.apiKey) {
      throw new Error('Weather API key is not configured.');
    }
  }

  private async fetchJson<T>(query: string, visitor: string, purpose: 'forecast' | 'suggestion' = 'forecast'): Promise<T> {
    spendCall(purpose, visitor);
    const response = await fetch(query, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Weather service unavailable.');
    }
    return await response.json() as T;
  }

  private normalizeGeocodeLocation(cityName: string): string {
    const parts = cityName
      .split(',')
      .map((part) => part.trim().replace(/\s+/g, ' '))
      .filter(Boolean);

    if (parts.length === 2) {
      const stateCode = parts[1].toUpperCase();
      if (this.usStateCodes.has(stateCode)) {
        return `${parts[0]},${stateCode},US`;
      }
    }

    return parts.join(',');
  }

  private buildGeocodeQuery(location: string, limit = 1): string {
    return `${this.baseURL}/geo/1.0/direct?q=${encodeURIComponent(
      location
    )}&limit=${limit}&appid=${this.apiKey}`;
  }

  private buildForecastQuery(coordinates: Coordinates): string {
    return `${this.baseURL}/data/2.5/forecast?lat=${coordinates.lat}&lon=${coordinates.lon}&units=imperial&appid=${this.apiKey}`;
  }

  private buildCurrentWeatherQuery(coordinates: Coordinates): string {
    return `${this.baseURL}/data/2.5/weather?lat=${coordinates.lat}&lon=${coordinates.lon}&units=imperial&appid=${this.apiKey}`;
  }

  private async fetchLocations(
    query: string,
    visitor: string,
    purpose: 'forecast' | 'suggestion' = 'forecast'
  ): Promise<GeocodeLocation[]> {
    const data = await this.fetchJson<GeocodeLocation[]>(query, visitor, purpose);
    if (!Array.isArray(data) || !data.every(isLocation)) throw new Error('Invalid location data.');
    return data;
  }

  private async findCity(location: string, visitor: string): Promise<GeocodeLocation> {
    const [found] = await this.fetchLocations(this.buildGeocodeQuery(location), visitor);
    if (found) return found;

    // "Howell MI", typed without the comma.
    const [, city, state] = location.match(/^([^,]+) ([a-z]{2})$/i) ?? [];
    if (!city || !state || !this.usStateCodes.has(state.toUpperCase())) throw new CityNotFoundError();
    return this.findCity(this.normalizeGeocodeLocation(`${city},${state}`), visitor);
  }

  private placeLabel({ name, state, country }: GeocodeLocation): string {
    return [name, state, country].filter(Boolean).join(', ');
  }

  private async fetchWeatherData(
    coordinates: Coordinates,
    visitor: string
  ): Promise<CityWeather> {
    const [currentData, forecastData] = await Promise.all([
      this.fetchJson<OpenWeatherCurrentResponse>(
        this.buildCurrentWeatherQuery(coordinates), visitor
      ),
      this.fetchJson<OpenWeatherForecastResponse>(
        this.buildForecastQuery(coordinates), visitor
      ),
    ]);

    if (!currentData.name || !numbers(currentData.dt, currentData.timezone) || !hasConditions(currentData)) {
      throw new Error('Weather provider returned incomplete current conditions.');
    }

    const timezoneOffset = currentData.timezone;
    const localDay = (timestamp: number) => Math.floor((timestamp + timezoneOffset) / DAY);
    const steps = forecastData.list;
    if (!Array.isArray(steps) || !steps.every((step) => hasConditions(step) && isNumber(this.toTimestamp(step.dt_txt)))) {
      throw new Error('Weather provider returned incomplete forecast data.');
    }

    // One rule for every city, in its own time: what is left of today belongs to today, then come the next five days.
    const today = localDay(currentData.dt);
    const stepsOf = (day: number) => steps.filter((step) => localDay(this.toTimestamp(step.dt_txt)) === day);
    // The forecast ends 120 hours from now, so the fifth day is often cut short. A lone reading around midnight is not a day.
    const days = [1, 2, 3, 4, 5].map((ahead) => stepsOf(today + ahead))
      .filter((day) => day.some((step) => this.localHour(step, timezoneOffset) >= 3));
    if (days.length < 4) throw new Error('Weather provider returned too few days.');

    const now = this.parseCurrentWeather(currentData, stepsOf(today));
    return [now, ...days.map((day) => this.parseDay(now.city, day, timezoneOffset))];
  }

  // The provider's dt_txt is UTC, without saying so.
  private toTimestamp(value?: string): number {
    return Date.parse(`${value?.replace(' ', 'T')}Z`) / 1000;
  }

  private localHour(step: OpenWeatherForecastItem, timezoneOffset: number): number {
    return ((((this.toTimestamp(step.dt_txt) + timezoneOffset) % DAY) + DAY) % DAY) / 3600;
  }

  private formatLocalDate(timestamp: number, timezoneOffset: number): string {
    const localDate = new Date((timestamp + timezoneOffset) * 1000);

    return localDate.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  }

  private formatLocalTime(timestamp: number, timezoneOffset: number): string {
    return new Date((timestamp + timezoneOffset) * 1000)
      .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  }

  private range(steps: OpenWeatherForecastItem[], ...more: number[]) {
    const temps = [...steps.map((step) => step.main.temp), ...more];
    const chances = steps.map((step) => step.pop).filter(isNumber);
    return {
      highF: Math.max(...temps),
      lowF: Math.min(...temps),
      ...(chances.length > 0 && { rainChance: Math.round(Math.max(...chances) * 100) }),
    };
  }

  private parseCurrentWeather(response: OpenWeatherCurrentResponse, restOfToday: OpenWeatherForecastItem[]): CurrentWeather {
    const { temp, feels_like: feelsLikeF, humidity } = response.main;
    return {
      city: response.name,
      date: this.formatLocalDate(response.dt, response.timezone),
      time: this.formatLocalTime(response.dt, response.timezone),
      icon: response.weather[0]?.icon || '01d',
      iconDescription: response.weather[0]?.description || 'Weather conditions',
      tempF: temp,
      ...(isNumber(feelsLikeF) && { feelsLikeF }),
      windSpeed: response.wind.speed,
      humidity,
      ...(restOfToday.length > 0 && this.range(restOfToday, temp)),
    };
  }

  private parseDay(city: string, steps: OpenWeatherForecastItem[], timezoneOffset: number): ForecastDay {
    // Without the afternoon the warmest hours are missing, and a day's high would be a guess.
    const whole = steps.some((step) => this.localHour(step, timezoneOffset) >= 13.5);
    // Steps are three hours apart, so exactly one a day falls within 90 minutes of local noon.
    const shown = whole
      ? steps.find((step) => {
        const hour = this.localHour(step, timezoneOffset);
        return hour >= 10.5 && hour < 13.5;
      })
      : steps.at(-1);
    if (!shown) throw new Error('Weather provider returned a day without its midday.');

    const timestamp = this.toTimestamp(shown.dt_txt);
    return {
      city,
      date: this.formatLocalDate(timestamp, timezoneOffset),
      icon: shown.weather[0]?.icon || '01d',
      iconDescription: shown.weather[0]?.description || 'Weather conditions',
      tempF: shown.main.temp,
      windSpeed: shown.wind.speed,
      humidity: shown.main.humidity,
      ...(whole ? this.range(steps) : { until: this.formatLocalTime(timestamp, timezoneOffset).replace(':00', '') }),
    };
  }

  // `visitor` pays for the calls a lookup really makes (see callBudget.ts).
  async searchLocations(query: string, visitor: string): Promise<LocationSuggestion[]> {
    this.ensureConfigured();

    const cleanQuery = query?.trim();
    if (!cleanQuery || cleanQuery.length < 2) {
      return [];
    }

    const location = this.normalizeGeocodeLocation(cleanQuery);
    return this.suggestions.get(location.toLowerCase(), visitor, () =>
      this.fetchSuggestions(location, visitor)
    );
  }

  private async fetchSuggestions(query: string, visitor: string): Promise<LocationSuggestion[]> {
    const locations = await this.fetchLocations(this.buildGeocodeQuery(query, 5), visitor, 'suggestion');

    const seen = new Set<string>();

    return locations
      .map((location) => {
        const label = this.placeLabel(location);

        const suggestion: LocationSuggestion = {
          name: location.name,
          country: location.country,
          lat: location.lat,
          lon: location.lon,
          label,
        };

        if (location.state) {
          suggestion.state = location.state;
        }

        return suggestion;
      })
      .filter((location) => {
        // The provider can list one city twice, a few streets apart. Nobody could tell the two lines apart.
        if (seen.has(location.label)) return false;
        seen.add(location.label);
        return true;
      });
  }

  async getWeatherForCoordinates(
    lat: number,
    lon: number,
    visitor: string
  ): Promise<CityWeather> {
    this.ensureConfigured();

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('Valid coordinates are required.');
    }

    return this.weather.get(`coords:${lat},${lon}`, visitor, () => this.fetchWeatherData({ lat, lon }, visitor));
  }

  async getWeatherForCity(city: string, visitor: string): Promise<CityWeather> {
    this.ensureConfigured();

    const cleanCity = city?.trim();
    if (!cleanCity) {
      throw new Error('City name is required.');
    }

    const location = this.normalizeGeocodeLocation(cleanCity);
    return this.weather.get(`city:${location.toLowerCase()}`, visitor, async () => {
      const found = await this.findCity(location, visitor);
      const [now, ...days] = await this.fetchWeatherData(found, visitor);
      return [{ ...now, place: this.placeLabel(found) }, ...days];
    });
  }
}

export default new WeatherService();
