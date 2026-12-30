import dotenv from 'dotenv';
import express, { type ErrorRequestHandler } from 'express';
import { securityHeaders } from './securityHeaders.js';
dotenv.config({ quiet: true });

// Without the key every search would fail while the page still looked fine.
if (!process.env.API_KEY?.trim()) {
  console.error('API_KEY is not set. Add the OpenWeather key to the server settings and start again.');
  process.exit(1);
}

import routes from './routes/index.js';

const app = express();

const PORT = process.env.PORT || 3001;

if (app.get('env') === 'production') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders);
// The build puts a new name on these files whenever they change, so a browser can keep them.
app.use('/assets', express.static('../client/dist/assets', { immutable: true, maxAge: '1y' }));
app.use('/icons', express.static('../client/dist/icons', { maxAge: '1d' }));
app.use(express.static('../client/dist'));
app.use(express.urlencoded({ extended: true, limit: '4kb' }));
app.use(express.json({ limit: '4kb' }));
app.use(routes);

const requestError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (error.status === 404) {
    res.status(404).json({ message: 'Page not found.' });
  } else if (error.status >= 400 && error.status < 500) {
    res.status(400).json({ message: 'Invalid request.' });
  } else {
    res.status(500).json({ message: 'The request could not be completed.' });
  }
};
app.use(requestError);

app.listen(PORT, () => console.log(`Listening on PORT: ${PORT}`));
