import type { RequestHandler } from 'express';

const policy = [
  "default-src 'self'",
  "style-src 'self' https://fonts.googleapis.com https://use.fontawesome.com",
  "font-src 'self' https://fonts.gstatic.com https://use.fontawesome.com",
  "img-src 'self' https://openweathermap.org",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export const securityHeaders: RequestHandler = (req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': policy,
  });
  if (req.app.get('env') === 'production') {
    res.set('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
};
