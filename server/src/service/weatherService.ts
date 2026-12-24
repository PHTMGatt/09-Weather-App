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

const numbers = (...values: unknown[]): boolean => values.every(Number.isFinite);

// An incomplete answer must fail the lookup. Returned as if it were fine, it would also be cached.
const isLocation = (place?: Partial<GeocodeLocation>): boolean =>
  Boolean(place?.name) && numbers(place?.lat, place?.lon);

const hasConditions = (item?: OpenWeatherForecastItem | OpenWeatherCurrentResponse): boolean =>
  Boolean(item?.weather?.[0]) && numbers(item?.main?.temp, item?.main?.humidity, item?.wind?.speed);

class Weather {
  city: string;
  date: string;
  icon: string;
  iconDescription: string;
  tempF: number;
  windSpeed: number;
  humidity: number;

  constructor(
    city: string,
    date: string,
    icon: string,
    iconDescription: string,
    tempF: number,
    windSpeed: number,
    humidity: number
  ) {
    this.city = city;
    this.date = date;
    this.icon = icon;
    this.iconDescription = iconDescription;
    this.tempF = tempF;
    this.windSpeed = windSpeed;
    this.humidity = humidity;
  }
}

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
  private weather = new LookupCache<Weather[]>();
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

  private async fetchLocationData(query: string, visitor: string): Promise<GeocodeLocation> {
    const data = await this.fetchLocations(query, visitor);
    if (data.length === 0) throw new CityNotFoundError();

    return data[0];
  }

  private async fetchWeatherData(
    coordinates: Coordinates,
    visitor: string
  ): Promise<Weather[]> {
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

    const currentWeather = this.parseCurrentWeather(currentData);
    return this.buildForecastArray(currentWeather, middays, timezoneOffset);
  }

  // The provider's dt_txt is UTC, without saying so.
  private toTimestamp(value: string): number {
    return Date.parse(value.replace(' ', 'T') + 'Z') / 1000;
  }

  // Steps are three hours apart, so exactly one a day falls within 90 minutes of local noon.
  private isLocalMidday(value: string | undefined, timezoneOffset: number): boolean {
    if (!value) return false;
    const secondsIntoDay = (((this.toTimestamp(value) + timezoneOffset) % 86400) + 86400) % 86400;
    return secondsIntoDay >= 10.5 * 3600 && secondsIntoDay < 13.5 * 3600;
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

  private parseCurrentWeather(response: OpenWeatherCurrentResponse): Weather {
    return new Weather(
      response.name,
      this.formatLocalDate(response.dt, response.timezone),
      response.weather[0]?.icon || '01d',
      response.weather[0]?.description || 'Weather conditions',
      response.main.temp,
      response.wind.speed,
      response.main.humidity
    );
  }

  private buildForecastArray(
    currentWeather: Weather,
    weatherData: OpenWeatherForecastItem[],
    timezoneOffset: number
  ): Weather[] {
    const forecastArray = [currentWeather];

    weatherData.forEach((data) => {
      forecastArray.push(
        new Weather(
          currentWeather.city,
          this.formatDate(data.dt_txt, timezoneOffset),
          data.weather[0]?.icon || '01d',
          data.weather[0]?.description || 'Weather conditions',
          data.main.temp,
          data.wind.speed,
          data.main.humidity
        )
      );
    });

    return forecastArray;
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
        const details = [location.name, location.state, location.country].filter(
          Boolean
        ) as string[];
        const label = details.join(', ');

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
        const key = `${location.label}|${location.lat.toFixed(3)}|${location.lon.toFixed(3)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  async getWeatherForCoordinates(
    lat: number,
    lon: number,
    visitor: string
  ): Promise<Weather[]> {
    this.ensureConfigured();

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('Valid coordinates are required.');
    }

    return this.weather.get(`coords:${lat},${lon}`, visitor, () => this.fetchWeatherData({ lat, lon }, visitor));
  }

  async getWeatherForCity(city: string, visitor: string): Promise<Weather[]> {
    this.ensureConfigured();

    const cleanCity = city?.trim();
    if (!cleanCity) {
      throw new Error('City name is required.');
    }

    const location = this.normalizeGeocodeLocation(cleanCity);
    return this.weather.get(`city:${location.toLowerCase()}`, visitor, async () => {
      const coordinates = await this.fetchLocationData(this.buildGeocodeQuery(location), visitor);
      return this.fetchWeatherData(coordinates, visitor);
    });
  }
}

export default new WeatherService();
