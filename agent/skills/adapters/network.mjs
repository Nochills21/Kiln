import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { BlockList } from 'node:net';

const blockedIPv4 = new BlockList();
const blockedIPv6 = new BlockList();
for (const [range, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) blockedIPv4.addSubnet(range, prefix, 'ipv4');
for (const [range, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96],
  ['100::', 64], ['3fff::', 20], ['2001:2::', 48], ['2001:10::', 28], ['2001:20::', 28], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10],
  ['ff00::', 8],
]) blockedIPv6.addSubnet(range, prefix, 'ipv6');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (!family) return false;
  if (family === 4) return !blockedIPv4.check(address, 'ipv4');
  // Only globally-routable IPv6 global-unicast space is accepted.
  return /^[23]/i.test(address) && !blockedIPv6.check(address, 'ipv6');
}

function validateHost(hostname, allowedHosts) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!allowedHosts.has(host)) throw new Error(`network host is not allowlisted: ${host}`);
  return host;
}

function validateRequest(input, allowedHosts, allowedPorts) {
  if (!input || typeof input.url !== 'string' || input.url.length > 4_096) {
    throw new TypeError('network.request requires a URL string of at most 4096 characters');
  }
  const url = new URL(input.url);
  if (url.protocol !== 'https:') throw new Error('network.request only permits HTTPS');
  if (url.username || url.password) throw new Error('URL credentials are not permitted');
  if (url.hash) throw new Error('URL fragments are not permitted');
  const hostname = validateHost(url.hostname, allowedHosts);
  const port = url.port ? Number(url.port) : 443;
  if (!allowedPorts.has(port)) throw new Error(`HTTPS port ${port} is not permitted`);
  const method = input.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') throw new Error('network.request only permits GET and HEAD');
  return { url, hostname, port, method };
}

/**
 * Build an explicit, host-owned, read-only HTTPS handler.
 *
 * Exact host allowlisting, public-address validation and a per-request pinned
 * DNS result reduce SSRF exposure. Redirects are never followed. This is not
 * a substitute for network egress controls at the OS/container boundary.
 */
export function createNetworkCapabilityHandlers({
  allowedHosts = [],
  allowedPorts = [443],
  maxResponseBytes = 256_000,
  maxRunMs = 10_000,
  resolve = dns.promises.lookup,
  request = https.request,
} = {}) {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0
    || allowedHosts.some((host) => typeof host !== 'string' || !host
      || host !== host.toLowerCase() || host.includes('*') || host.includes('/')
      || host.includes(':') || host.endsWith('.'))) {
    throw new TypeError('allowedHosts must be a non-empty array of exact lowercase hostnames');
  }
  if (!Array.isArray(allowedPorts) || allowedPorts.length === 0
    || allowedPorts.some((port) => !Number.isInteger(port) || port < 1 || port > 65_535)) {
    throw new TypeError('allowedPorts must contain valid TCP port numbers');
  }
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 10_000_000) {
    throw new TypeError('maxResponseBytes must be an integer between 1 and 10000000');
  }
  if (!Number.isInteger(maxRunMs) || maxRunMs < 1 || maxRunMs > 120_000) {
    throw new TypeError('maxRunMs must be an integer between 1 and 120000');
  }
  if (typeof resolve !== 'function' || typeof request !== 'function') {
    throw new TypeError('resolve and request must be functions');
  }
  const hosts = new Set(allowedHosts);
  const ports = new Set(allowedPorts);

  function resolveBounded(hostname, signal) {
    return new Promise((resolvePromise, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const onAbort = () => finish(reject,
        signal.reason instanceof Error ? signal.reason : new Error('network request aborted'));
      const timer = setTimeout(() => finish(reject,
        new Error(`network DNS lookup timed out after ${maxRunMs}ms`)), maxRunMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      Promise.resolve().then(() => resolve(hostname, { all: true, verbatim: true }))
        .then((records) => finish(resolvePromise, records), (error) => finish(reject, error));
    });
  }

  async function run({ input, signal }) {
    const startedAt = Date.now();
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('network request aborted');
    const { url, hostname, port, method } = validateRequest(input, hosts, ports);
    const literalFamily = net.isIP(hostname);
    let pinned;
    if (literalFamily) {
      if (!isPublicAddress(hostname)) throw new Error('network destination is not a public IP address');
      pinned = { address: hostname, family: literalFamily };
    } else {
      const records = await resolveBounded(hostname, signal);
      if (!Array.isArray(records) || records.length === 0
        || records.some((record) => !record || !isPublicAddress(record.address))) {
        throw new Error('network host resolved to an unsafe or invalid address');
      }
      pinned = records[0];
    }
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('network request aborted');
    const remainingMs = maxRunMs - (Date.now() - startedAt);
    if (remainingMs <= 0) throw new Error(`network request timed out after ${maxRunMs}ms`);

    return new Promise((resolvePromise, reject) => {
      let settled = false;
      let responseBytes = 0;
      const chunks = [];
      let timer;
      let req;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        req?.destroy();
        reject(error);
      };
      const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error('network request aborted'));

      try {
        const lookup = (_host, options, callback) => {
          if (options?.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        };
        req = request({
          protocol: 'https:',
          hostname,
          port,
          path: `${url.pathname}${url.search}`,
          method,
          headers: { accept: '*/*', 'user-agent': 'Kiln-SkillForge/1.0' },
          agent: false,
          lookup,
          ...(literalFamily ? {} : { servername: hostname }),
        }, (res) => {
          const statusCode = res.statusCode ?? 0;
          const location = typeof res.headers.location === 'string'
            ? res.headers.location.slice(0, 2_048) : undefined;
          const contentType = typeof res.headers['content-type'] === 'string'
            ? res.headers['content-type'].slice(0, 256) : undefined;
          if (statusCode >= 300 && statusCode < 400) {
            settled = true;
            cleanup();
            res.destroy();
            req?.destroy();
            resolvePromise({ statusCode, redirected: false, ...(location ? { location } : {}), body: '' });
            return;
          }
          const declaredLength = Number(res.headers['content-length']);
          if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
            fail(new Error(`network response exceeds the ${maxResponseBytes}-byte limit`));
            return;
          }
          res.on('data', (chunk) => {
            if (settled) return;
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            responseBytes += buffer.length;
            if (responseBytes > maxResponseBytes) {
              fail(new Error(`network response exceeds the ${maxResponseBytes}-byte limit`));
              return;
            }
            chunks.push(buffer);
          });
          res.once('error', fail);
          res.once('end', () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolvePromise({
              statusCode,
              redirected: false,
              ...(contentType ? { contentType } : {}),
              body: method === 'HEAD' ? '' : Buffer.concat(chunks).toString('utf8'),
            });
          });
        });
        req.once('error', fail);
        req.setTimeout(remainingMs, () => fail(new Error(`network request timed out after ${maxRunMs}ms`)));
        timer = setTimeout(() => fail(new Error(`network request timed out after ${maxRunMs}ms`)), remainingMs);
        timer.unref?.();
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) {
          onAbort();
          return;
        }
        req.end();
      } catch (error) {
        fail(error);
      }
    });
  }

  return Object.freeze({ 'network.request': run });
}

export { isPublicAddress };
