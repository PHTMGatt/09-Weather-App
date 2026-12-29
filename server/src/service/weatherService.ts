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
  city: {
    name: string;
    timezone?: number;
  };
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

/** What it is like there now. */
interface CurrentWeather extends Weather {
  /** The place that was searched, such as "Tokyo, JP". The provider's own `city` can be a district of it. */
  place?: string;
  time: string;
  feelsLikeF?: number;
}

/** One day: the sky, wind and humidity at midday. The rest is left out when the forecast ends before that day's afternoon. */
interface ForecastDay extends Weather {
  highF?: number;
  lowF?: number;
  rainChance?: number;
}

type CityWeather = [CurrentWeather, ...ForecastDay[]];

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

    // The forecast covers 120 hours in steps of three, so a whole one always has five middays in the city's own time.
    const timezoneOffset = forecastData.city?.timezone ?? currentData.timezone;
    const middays = forecastData.list?.filter((item) => this.isLocalMidday(item?.dt_txt, timezoneOffset)).slice(0, 5);
    if (!forecastData.city?.name || middays?.length !== 5 || !middays.every(hasConditions)) {
      throw new Error('Weather provider returned incomplete forecast data.');
    }

    const now = this.parseCurrentWeather(currentData);
    return [now, ...middays.map((midday) => this.parseDay(now, midday, forecastData.list, timezoneOffset))];
  }

  // The provider's dt_txt is UTC, without saying so.
  private toTimestamp(value: string): number {
    return Date.parse(value.replace(' ', 'T') + 'Z') / 1000;
  }

  private localHour(value: string, timezoneOffset: number): number {
    return ((((this.toTimestamp(value) + timezoneOffset) % 86400) + 86400) % 86400) / 3600;
  }

  // Steps are three hours apart, so exactly one a day falls within 90 minutes of local noon.
  private isLocalMidday(value: string | undefined, timezoneOffset: number): boolean {
    if (!value) return false;
    const hour = this.localHour(value, timezoneOffset);
    return hour >= 10.5 && hour < 13.5;
  }

  private formatDate(value: string, timezoneOffset: number): string {
    const timestamp = this.toTimestamp(value);
    return Number.isNaN(timestamp) ? value : this.formatLocalDate(timestamp, timezoneOffset);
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

  private parseCurrentWeather(response: OpenWeatherCurrentResponse): CurrentWeather {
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
    };
  }

  private parseDay(
    now: CurrentWeather,
    midday: OpenWeatherForecastItem,
    list: OpenWeatherForecastItem[],
    timezoneOffset: number
  ): ForecastDay {
    const date = this.formatDate(midday.dt_txt, timezoneOffset);
    const steps = list.filter((item) => item?.dt_txt && this.formatDate(item.dt_txt, timezoneOffset) === date);
    // Without the afternoon the warmest hours are missing, and a day's high would be a guess.
    const wholeDay = steps.some((item) => this.localHour(item.dt_txt, timezoneOffset) >= 13.5);
    const temps = steps.map((item) => item.main?.temp).filter(isNumber);
    if (now.date === date) temps.push(now.tempF);
    const chances = steps.map((item) => item.pop).filter(isNumber);

    return {
      city: now.city,
      date,
      icon: midday.weather[0]?.icon || '01d',
      iconDescription: midday.weather[0]?.description || 'Weather conditions',
      tempF: midday.main.temp,
      windSpeed: midday.wind.speed,
      humidity: midday.main.humidity,
      ...(wholeDay && { highF: Math.max(...temps), lowF: Math.min(...temps) }),
      ...(wholeDay && chances.length > 0 && { rainChance: Math.round(Math.max(...chances) * 100) }),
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
