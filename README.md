# Weather Dashboard

Search any city and get today's conditions plus a 5-day forecast, with live city autocomplete and a saved search history.

[![CI](https://github.com/PHTMGatt/09-Weather-App/actions/workflows/ci.yml/badge.svg)](https://github.com/PHTMGatt/09-Weather-App/actions/workflows/ci.yml) [![Live demo](https://img.shields.io/badge/live%20demo-online-2ea44f)](https://zero9-servers-and-apis.onrender.com)

![Weather Dashboard showing today and five days in Howell, Michigan, with sample weather](docs/screenshot.png)

**Live demo:** https://zero9-servers-and-apis.onrender.com
*(Hosted on Render's free tier. If it has been idle, the first load can take up to a minute while the service wakes up.)*

## Features

- Search by city name, with live autocomplete suggestions and keyboard navigation. "Howell MI" works without the comma.
- Today: the temperature first, then the sky in words, how it feels, wind, humidity and the local time there. High, low and chance of rain are for the rest of the day.
- The next five days, starting tomorrow in the city's own time zone: the sky at midday, high, low and chance of rain or snow. The free forecast ends 120 hours from now, so the fifth day is often cut short. That card then shows the last reading and its time instead of guessing a high. Just after midnight there are four days, and the page says so.
- The page opens with the last city you looked at. Recent searches can be opened again, and removed after pressing Edit.
- Clear messages while a search loads, when a city is not found and when there is no connection.
- The OpenWeather API key stays on the server and is never sent to the browser.

## Tech stack

- **Frontend:** TypeScript, Vite, plain DOM (no framework)
- **Backend:** Node.js, Express, TypeScript
- **Data:** [OpenWeather](https://openweathermap.org/api) Geocoding, Current Weather and 5-day Forecast APIs
- **Hosting:** Render (single web service: Express serves the built client)

## Getting started

Requires Node.js 22.12 or newer (the client builds with Vite 8) and a free OpenWeather API key.

```bash
git clone https://github.com/PHTMGatt/09-Weather-App.git
cd 09-Weather-App
npm install                  # installs root, server and client dependencies
cp env.example server/.env   # then put your OpenWeather key in server/.env
npm run build                # builds client + server once
npm start                    # serves the built app on http://localhost:3001
```

For development with auto-reload, run `npm run start:dev` (Vite dev server for the client, API on port 3001).

To run the tests, build first, because they check the built page: `npm run build`, then `npm test --prefix server`. The page test opens Chrome without a window and is skipped if Chrome is not installed.

### Environment variables

| Name | Required | Description |
| --- | --- | --- |
| `API_KEY` | yes | Your OpenWeather API key. Without it the server says so and does not start. |
| `CALLS_PER_MINUTE` | no | The most OpenWeather calls a minute for all visitors together. Defaults to `60`, the free plan's limit. `0` turns the calls off. |
| `CALLS_PER_DAY` | no | The same for one day (UTC). Defaults to `32000`, about a 31st of the free plan's 1,000,000 a month. |
| `PORT` | no | Port for the Express server. Defaults to `3001`; Render sets it automatically. |

City suggestions can use at most half of these calls, and one visitor at most half. When suggestions pause, the page says so and searching still works.

The server counts calls in memory. A restart, or a free Render service waking from sleep, starts the count again, so these limits do not guarantee that a month stays inside the free plan. `.env` files are git-ignored. Never commit a real key.

## Deploying to Render

Create a **Web Service** from this repo and set:

- **Build command:** `npm run render-build`
- **Start command:** `npm start`
- **Environment variable:** `API_KEY` = your OpenWeather key

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/weather/locations?q=<text>` | City autocomplete suggestions |
| `POST` | `/api/weather` | Weather for `{ cityName }` or `{ lat, lon }` |

## Notes

Each browser saves up to 50 searches locally. If browser storage is unavailable, history lasts until the page closes or reloads.

## Credits

Built by [PHTMGatt](https://github.com/PHTMGatt). Weather data from OpenWeather. The weather icons are drawn for this app and are under the same license as the code.

## License

MIT, see [LICENSE](LICENSE).
