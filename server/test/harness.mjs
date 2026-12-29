import http from 'node:http';
import { duplexPair } from 'node:stream';
import { after, mock } from 'node:test';
import dotenv from 'dotenv';
import express from 'express';

// Run the application on an in-memory HTTP connection.
process.env.NODE_ENV = 'production';
process.env.API_KEY = 'fixture';
mock.method(dotenv, 'config', () => ({}));
let app;
mock.method(express.application, 'listen', function () { app = this; });
await import('../dist/server.js');
export const server = http.createServer(app);
after(() => mock.restoreAll());

// Promise.withResolvers, which Node 20 does not have.
export function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

let address = 0;
export const nextAddress = () => `2001:db8:0:${(++address).toString(16)}::1`;
export function request(path, { method = 'GET', body, raw, ip = nextAddress(), type = 'application/json', headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      path, method, headers: { 'x-forwarded-for': ip, 'content-type': type, connection: 'close', ...headers },
      createConnection() {
        const [client, peer] = duplexPair();
        peer.remoteAddress = '127.0.0.1';
        server.emit('connection', peer);
        return client;
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(raw ?? JSON.stringify(body));
  });
}
export const weather = (body, options) => request('/api/weather/', { method: 'POST', body, ...options });
export const locations = (q, options) => request('/api/weather/locations?q=' + encodeURIComponent(q), options);

const current = {
  name: 'Howell', dt: Date.UTC(2026, 11, 11, 12) / 1000, timezone: 0, main: { temp: 50, humidity: 62 },
  wind: { speed: 3 }, weather: [{ icon: '01d', description: 'Clear' }],
};
export function provider(url) {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/direct')) return Response.json([{ name: 'Howell', country: 'US', lat: 42, lon: -83 }]);
  if (pathname.endsWith('/forecast')) {
    const list = [12, 13, 14, 15, 16].map((day) => ({ ...current, dt_txt: `2026-12-${day} 12:00:00` }));
    return Response.json({ city: current, list });
  }
  return Response.json(current);
}
mock.method(globalThis, 'fetch', provider);
