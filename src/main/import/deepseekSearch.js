'use strict';

// Official raw APIs: https://api-docs.deepseek.com/guides/search/
// This transport does not rank, interpret, truncate, or rewrite web evidence.
const BASE_URL = 'https://api.deepseek.com/v1/tools';

function createDeepSeekSearchClient({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 30_000 } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('DeepSeek API key is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new TypeError('timeoutMs must be a positive integer');

  async function request(operation, body, { abortSignal } = {}) {
    abortSignal?.throwIfAborted();
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(abortSignal ? [abortSignal] : [])]);
    const response = await fetchImpl(`${BASE_URL}/${operation}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      // Never forward the credential to a redirected endpoint.
      redirect: 'error',
    });
    const raw = await response.text();
    signal.throwIfAborted();
    let data;
    try { data = JSON.parse(raw); } catch {
      const error = new Error(`DeepSeek ${operation} returned non-JSON (HTTP ${response.status})`);
      Object.assign(error, { status: response.status, responseBody: raw });
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`DeepSeek ${operation} failed (HTTP ${response.status})`);
      Object.assign(error, { status: response.status, responseBody: data });
      throw error;
    }
    return data;
  }

  return {
    async search(body, options) {
      if (!body || typeof body.query !== 'string' || !body.query.trim() || [...body.query].length > 128) {
        throw new TypeError('query must contain 1–128 Unicode characters');
      }
      if (body.count !== undefined && (!Number.isInteger(body.count) || body.count < 1 || body.count > 50)) {
        throw new TypeError('count must be an integer from 1 to 50');
      }
      return request('search', body, options);
    },
    async fetchPage(url, options) {
      let parsed;
      try { parsed = new URL(url); } catch { throw new TypeError('url must be an HTTP(S) URL'); }
      if (typeof url !== 'string' || [...url].length > 8192 || !['http:', 'https:'].includes(parsed.protocol)
        || !parsed.hostname || parsed.username || parsed.password) {
        throw new TypeError('url must be HTTP(S), at most 8192 characters, without credentials');
      }
      // Fetch does not return a URL. Keep its exact requested URL beside the
      // complete API response so consumers can attribute the fetched evidence.
      return { ...await request('fetch', { url }, options), url };
    },
  };
}

module.exports = { createDeepSeekSearchClient };
