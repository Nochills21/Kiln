import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createNetworkCapabilityHandlers, isPublicAddress } from '../agent/skills/adapters/network.mjs';

const publicResolve = async () => [{ address: '93.184.216.34', family: 4 }];

function fakeTransport({ statusCode = 200, headers = {}, body = 'ok', timeout = false } = {}) {
  let seenOptions;
  const request = (options, callback) => {
    seenOptions = options;
    const req = new EventEmitter();
    req.setTimeout = (_ms, handler) => { req.timeoutHandler = handler; };
    req.destroy = () => {};
    req.end = () => {
      if (timeout) {
        queueMicrotask(() => req.timeoutHandler?.());
        return;
      }
      options.lookup(options.hostname, {}, (error, address, family) => {
        if (error) {
          req.emit('error', error);
          return;
        }
        req.pinnedAddress = { address, family };
        const response = new PassThrough();
        response.statusCode = statusCode;
        response.headers = headers;
        callback(response);
        response.end(body);
      });
    };
    return req;
  };
  return { request, get options() { return seenOptions; } };
}

test('network adapter accepts only exact allowlisted HTTPS hosts and safe methods', async () => {
  const transport = fakeTransport();
  const handlers = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'],
    resolve: publicResolve,
    request: transport.request,
  });
  const result = await handlers['network.request']({ input: { url: 'https://example.com/docs?q=1' } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body, 'ok');
  assert.equal(transport.options.hostname, 'example.com');
  assert.equal(transport.options.path, '/docs?q=1');
  assert.equal(transport.options.method, 'GET');
  assert.equal(transport.options.agent, false);
  await assert.rejects(handlers['network.request']({ input: { url: 'http://example.com/' } }), /only permits HTTPS/);
  await assert.rejects(handlers['network.request']({ input: { url: 'https://sub.example.com/' } }), /not allowlisted/);
  await assert.rejects(handlers['network.request']({ input: { url: 'https://user:pass@example.com/' } }), /credentials/);
  await assert.rejects(handlers['network.request']({ input: { url: 'https://example.com/', method: 'POST' } }), /only permits GET and HEAD/);
});

test('network adapter pins a validated public DNS result into the TLS request', async () => {
  const transport = fakeTransport();
  const resolve = async (host, options) => {
    assert.equal(host, 'example.com');
    assert.deepEqual(options, { all: true, verbatim: true });
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const handlers = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'], resolve, request: transport.request,
  });
  await handlers['network.request']({ input: { url: 'https://example.com/' } });
  let pinned;
  transport.options.lookup('example.com', {}, (_error, address, family) => { pinned = { address, family }; });
  assert.deepEqual(pinned, { address: '93.184.216.34', family: 4 });
  let allPinned;
  transport.options.lookup('example.com', { all: true }, (_error, addresses) => { allPinned = addresses; });
  assert.deepEqual(allPinned, [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(transport.options.servername, 'example.com');
});

test('private, loopback, link-local, reserved and mixed DNS answers are rejected', async () => {
  for (const address of ['127.0.0.1', '10.0.0.2', '169.254.1.1', '192.168.1.1', '100.64.0.1', '::1', 'fe80::1', 'fc00::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('93.184.216.34'), true);
  const handlers = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'],
    resolve: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
    request: fakeTransport().request,
  });
  await assert.rejects(handlers['network.request']({ input: { url: 'https://example.com/' } }), /unsafe or invalid address/);
});

test('redirect responses are surfaced but never followed', async () => {
  const transport = fakeTransport({ statusCode: 302, headers: { location: 'https://other.example/path' }, body: '' });
  const handlers = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'], resolve: publicResolve, request: transport.request,
  });
  const result = await handlers['network.request']({ input: { url: 'https://example.com/' } });
  assert.equal(result.statusCode, 302);
  assert.equal(result.redirected, false);
  assert.equal(result.location, 'https://other.example/path');
});

test('response byte limit and request timeout are enforced', async () => {
  const oversized = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'], maxResponseBytes: 2, resolve: publicResolve,
    request: fakeTransport({ body: 'too long' }).request,
  });
  await assert.rejects(oversized['network.request']({ input: { url: 'https://example.com/' } }), /byte limit/);
  const slow = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'], maxRunMs: 50, resolve: publicResolve,
    request: fakeTransport({ timeout: true }).request,
  });
  await assert.rejects(slow['network.request']({ input: { url: 'https://example.com/' } }), /timed out/);
});

test('constructor rejects wildcard hosts, invalid ports and unsafe limits', () => {
  assert.throws(() => createNetworkCapabilityHandlers({ allowedHosts: ['*.example.com'] }), /exact lowercase hostnames/);
  assert.throws(() => createNetworkCapabilityHandlers({ allowedHosts: ['Example.com'] }), /exact lowercase hostnames/);
  assert.throws(() => createNetworkCapabilityHandlers({ allowedHosts: ['example.com'], allowedPorts: [0] }), /valid TCP port/);
  assert.throws(() => createNetworkCapabilityHandlers({ allowedHosts: ['example.com'], maxResponseBytes: 20_000_000 }), /maxResponseBytes/);
});


test('DNS resolution is time-bounded and observes abort signals', async () => {
  const handlers = createNetworkCapabilityHandlers({
    allowedHosts: ['example.com'],
    maxRunMs: 20,
    resolve: () => new Promise(() => {}),
    request: fakeTransport().request,
  });
  await assert.rejects(
    handlers['network.request']({ input: { url: 'https://example.com/' } }),
    /DNS lookup timed out/,
  );

  const controller = new AbortController();
  const pending = handlers['network.request']({
    input: { url: 'https://example.com/' },
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error('DNS cancelled')), 5);
  await assert.rejects(pending, /DNS cancelled/);
});
