import { isIP, isIPv6 } from 'node:net';
import type { Request } from 'express';

// On Render, public requests come through Cloudflare, which names the visitor in CF-Connecting-IP
// and refuses requests that bring their own. req.ip can be an address many visitors share there.
// Anywhere else a visitor could write that header, so it is ignored.
function address(req: Request): string {
  const visitor = req.headers['cf-connecting-ip'];
  if (process.env.RENDER === 'true' && typeof visitor === 'string' && isIP(visitor)) return visitor;
  return req.ip ?? 'unknown';
}

/**
 * One visitor's key for the limits. A home or phone holds a whole IPv6 /64 network, so its
 * addresses count together. IPv4 stays exact, also when written as IPv6 (::ffff:203.0.113.1).
 */
export function visitorKey(req: Request): string {
  const ip = address(req).split('%')[0];
  if (!isIPv6(ip)) return ip;

  // URL always picks the same spelling of an IPv6 address.
  const [start, end = []] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::')
    .map((half) => half.split(':').filter(Boolean).map((part) => parseInt(part, 16)));
  const parts = [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end];
  if (parts[5] === 0xffff && parts.slice(0, 5).every((part) => part === 0)) {
    return [parts[6] >> 8, parts[6] & 255, parts[7] >> 8, parts[7] & 255].join('.');
  }
  return parts.slice(0, 4).map((part) => part.toString(16)).join(':') + '::/64';
}
