'use strict';

/**
 * Proxy-aware HTTP fetch for enrichment search (Wikipedia, BWiki, etc.).
 * Reads HTTPS_PROXY / HTTP_PROXY / ALL_PROXY in that order, including lowercase variants.
 */

const { setTimeout: delay } = require('node:timers/promises');
const http = require('http');
const https = require('https');
const { HttpsProxyAgent } = require('https-proxy-agent');

function _getProxyUrl() {
  return String(
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    ''
  ).trim();
}

function _requestWithAgent(url, options, agent) {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;
  const method = (options.method || 'GET').toUpperCase();
  const headers = options.headers || {};
  const body = options.body;
  const signal = options.signal;

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  // Until CONNECT completes, the socket belongs to the proxy agent, not req.
  // v5 forwards proxy options directly to net.connect / tls.connect.
  if (signal) agent.proxy.signal = signal;

  let onAbort;
  return new Promise((resolve, reject) => {
    const reqOpts = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      agent,
    };

    const req = lib.request(reqOpts, (res) => {
      const chunks = [];
      const interrupted = () => reject(new Error('Proxy response ended prematurely'));
      res.on('error', reject);
      res.once('aborted', interrupted);
      res.once('close', interrupted);
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        res.removeListener('close', interrupted);
        const buf = Buffer.concat(chunks);
        const textBody = buf.toString('utf8');
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          statusText: res.statusMessage || '',
          headers: {
            get: (name) => {
              const key = String(name || '').toLowerCase();
              const val = res.headers[key];
              return Array.isArray(val) ? val[0] : (val || null);
            },
          },
          text: async () => textBody,
          json: async () => JSON.parse(textBody),
        });
      });
    });

    req.on('error', reject);
    if (signal) {
      onAbort = () => {
        reject(new DOMException('Aborted', 'AbortError'));
        req.destroy();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (body) req.write(body);
    req.end();
  }).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

/**
 * @param {string} url
 * @param {RequestInit & { timeout?: number }} [options]
 */
async function networkFetch(url, options = {}) {
  const proxy = _getProxyUrl();
  const { timeout, ...rest } = options;
  if (timeout) {
    const deadline = AbortSignal.timeout(timeout);
    rest.signal = rest.signal ? AbortSignal.any([rest.signal, deadline]) : deadline;
  }

  if (!proxy) {
    return fetch(url, rest);
  }

  return _requestWithAgent(url, rest, new HttpsProxyAgent(proxy));
}

/**
 * Fetch with retries (for Wikipedia etc.).
 */
async function networkFetchWithRetry(url, options = {}, retries = 2) {
  // Only caller cancellation stops retries. Each attempt gets its own deadline.
  const signal = options.signal ?? undefined;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    signal?.throwIfAborted();
    try {
      return await networkFetch(url, options);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt < retries) {
        await delay(400 * (attempt + 1), undefined, { signal });
      }
    }
  }
  throw lastErr;
}

async function networkFetchJson(url, options = {}) {
  const res = await networkFetchWithRetry(url, options, options.retries ?? 2);
  const raw = await res.text();
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    throw new Error(`non-json response (${trimmed.slice(0, 40)}...)`);
  }
  return JSON.parse(trimmed);
}

function hasProxyConfigured() {
  return !!_getProxyUrl();
}

module.exports = {
  networkFetch,
  networkFetchWithRetry,
  networkFetchJson,
  hasProxyConfigured,
  getProxyUrl: _getProxyUrl,
};
