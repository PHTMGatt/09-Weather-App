import dotenv from 'dotenv';
import express, { type ErrorRequestHandler } from 'express';
import { securityHeaders } from './securityHeaders.js';
dotenv.config({ quiet: true });

import routes from './routes/index.js';

const app = express();

const PORT = process.env.PORT || 3001;

if (app.get('env') === 'production') app.set('trust proxy', 1);
app.use(securityHeaders);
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
