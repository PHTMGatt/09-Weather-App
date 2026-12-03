import dotenv from 'dotenv';
dotenv.config({ quiet: true });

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
  dt: number;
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

export class NotFoundError extends Error {}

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
  private apiKey: string;

  constructor() {
    this.apiKey = process.env.API_KEY || '';
  }

  private ensureConfigured(): void {
    if (!this.apiKey) {
      throw new Error('Weather API key is not configured.');
    }
  }

  private async fetchJson<T>(query: string): Promise<T> {
    const response = await fetch(query);
    const payload = await response.json().catch(() => null);

    if (!response.ok) {
      const providerMessage =
        payload && typeof payload.message === 'string'
          ? payload.message
          : `HTTP ${response.status}`;

      throw new Error(
        `Weather provider request failed (${response.status}): ${providerMessage}`
      );
    }

    return payload as T;
  }

  private normalizeGeocodeLocation(cityName: string): string {
    const parts = cityName
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 2) {
      const stateCode = parts[1].toUpperCase();
      if (this.usStateCodes.has(stateCode)) {
        return `${parts[0]},${stateCode},US`;
      }
    }

    return cityName;
  }

  private buildGeocodeQuery(cityName: string, limit = 1): string {
    const location = this.normalizeGeocodeLocation(cityName);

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

  // The service is a shared singleton, so the city travels as an argument;
  // a field would let concurrent requests overwrite each other's city.
  private async fetchLocationData(cityName: string): Promise<GeocodeLocation> {
    const data = await this.fetchJson<GeocodeLocation[]>(
      this.buildGeocodeQuery(cityName)
    );

    if (!Array.isArray(data) || data.length === 0) {
      throw new NotFoundError(`No location found for \"${cityName}\".`);
    }

    return data[0];
  }

  private async fetchAndDestructureLocationData(
    cityName: string
  ): Promise<Coordinates> {
    const locationData = await this.fetchLocationData(cityName);
    return {
      lat: locationData.lat,
      lon: locationData.lon,
    };
  }

  private async fetchWeatherData(
    coordinates: Coordinates
  ): Promise<Weather[]> {
    const [currentData, forecastData] = await Promise.all([
      this.fetchJson<OpenWeatherCurrentResponse>(
        this.buildCurrentWeatherQuery(coordinates)
      ),
      this.fetchJson<OpenWeatherForecastResponse>(
        this.buildForecastQuery(coordinates)
      ),
    ]);

    if (!currentData.name || !currentData.main || !currentData.weather?.length) {
      throw new Error('Weather provider returned incomplete current conditions.');
    }

    if (!forecastData.list?.length || !forecastData.city?.name) {
      throw new Error('Weather provider returned incomplete forecast data.');
    }

    const currentWeather = this.parseCurrentWeather(currentData);
    const timezoneOffset = forecastData.city.timezone ?? currentData.timezone ?? 0;
    return this.buildForecastArray(
      currentWeather,
      forecastData.list,
      timezoneOffset,
      currentData.dt
    );
  }

  private formatLocalCurrentDate(timestamp: number, timezoneOffset: number): string {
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
      this.formatLocalCurrentDate(response.dt, response.timezone),
      response.weather[0]?.icon || '01d',
      response.weather[0]?.description || 'Weather conditions',
      response.main.temp,
      response.wind.speed,
      response.main.humidity
    );
  }

  // OpenWeather's forecast comes in 3-hour UTC slots. Pick one slot per
  // *local* calendar day after today, the one closest to local noon, so a
  // city far from UTC doesn't get midnight readings or today twice.
  private buildForecastArray(
    currentWeather: Weather,
    weatherData: OpenWeatherForecastItem[],
    timezoneOffset: number,
    nowUnix: number
  ): Weather[] {
    const forecastArray = [currentWeather];
    const localDay = (unix: number) =>
      new Date((unix + timezoneOffset) * 1000).toISOString().slice(0, 10);
    const localHour = (unix: number) =>
      new Date((unix + timezoneOffset) * 1000).getUTCHours();
    const today = localDay(nowUnix);
    const bestByDay = new Map<string, OpenWeatherForecastItem>();

    for (const item of weatherData) {
      if (!Number.isFinite(item.dt)) continue;
      const day = localDay(item.dt);
      if (day <= today) continue;
      const best = bestByDay.get(day);
      if (
        !best ||
        Math.abs(localHour(item.dt) - 12) < Math.abs(localHour(best.dt) - 12)
      ) {
        bestByDay.set(day, item);
      }
    }

    [...bestByDay.keys()]
      .sort()
      .slice(0, 5)
      .forEach((day) => {
        const data = bestByDay.get(day)!;
        forecastArray.push(
          new Weather(
            currentWeather.city,
            this.formatLocalCurrentDate(data.dt, timezoneOffset),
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

  async searchLocations(query: string): Promise<LocationSuggestion[]> {
    this.ensureConfigured();

    const cleanQuery = query?.trim();
    if (!cleanQuery || cleanQuery.length < 2) {
      return [];
    }

    const locations = await this.fetchJson<GeocodeLocation[]>(
      this.buildGeocodeQuery(cleanQuery, 5)
    );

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
    lon: number
  ): Promise<Weather[]> {
    this.ensureConfigured();

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('Valid coordinates are required.');
    }

    return this.fetchWeatherData({ lat, lon });
  }

  async getWeatherForCity(city: string): Promise<Weather[]> {
    this.ensureConfigured();

    const cleanCity = city?.trim();
    if (!cleanCity) {
      throw new Error('City name is required.');
    }

    const coordinates = await this.fetchAndDestructureLocationData(cleanCity);
    return this.fetchWeatherData(coordinates);
  }
}

export default new WeatherService();
