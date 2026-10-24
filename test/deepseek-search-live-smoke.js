'use strict';

// Explicit API-only smoke: no Codex process, subscription auth, or LLM call.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createDeepSeekSearchClient } = require('../src/main/import/deepseekSearch');

async function main() {
  const root = process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT || path.join(os.homedir(), 'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const config = JSON.parse(await fs.readFile(path.join(root, 'model-config.json'), 'utf8'));
  const connection = config.connections.find(item => item.kind === 'api' && new URL(item.baseUrl).origin === 'https://api.deepseek.com');
  if (!connection) throw new Error('No existing official DeepSeek API connection');
  const credential = config.credentials.find(item => item.id === connection.credentialId);
  const secrets = JSON.parse(await fs.readFile(path.join(root, 'secrets.json'), 'utf8'));
  const record = secrets.records?.[credential?.secretRef];
  if (!record?.plain || !record.value) throw new Error('Existing DeepSeek API credential unavailable');
  const client = createDeepSeekSearchClient({ apiKey: record.value });
  const receipt = { at: new Date().toISOString(), endpoints: 'https://api.deepseek.com/v1/tools/{search,fetch}', llmCalls: 0 };
  receipt.search = await client.search({ query: 'DeepSeek Search Fetch API site:api-docs.deepseek.com', count: 2, need_content: false });
  receipt.page = await client.fetchPage('https://api-docs.deepseek.com/guides/search/');
  if (!receipt.search.results?.length || !receipt.page.content?.length) throw new Error('Empty live API result');
  const output = path.resolve(__dirname, '../artifacts/data-import-safety-audit/deepseek-search-2026-10-23/live-smoke.json');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, searchResults: receipt.search.results.length, pageChars: receipt.page.content.length, output, llmCalls: 0 }));
}

main().catch(error => { console.error(JSON.stringify({ ok: false, message: error.message, status: error.status })); process.exitCode = 1; });
