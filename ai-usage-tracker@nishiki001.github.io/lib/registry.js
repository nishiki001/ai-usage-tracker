// The list of providers and a wrapper that makes fetching uniform and safe.
// To add a vendor: write lib/providers/<id>.js (see claude.js) and list it here.

import claude from './providers/claude.js';
import antigravity from './providers/antigravity.js';
import codex from './providers/codex.js';
import copilot from './providers/copilot.js';
import geminiCli from './providers/gemini-cli.js';
import zai from './providers/zai.js';
import openrouter from './providers/openrouter.js';

export const PROVIDERS = [claude, antigravity, codex, copilot, geminiCli, zai, openrouter];

export function getProvider(id) {
    return PROVIDERS.find(p => p.id === id);
}

export async function fetchProvider(provider, session) {
    let res;
    try {
        res = await provider.fetch(session);
    } catch (e) {
        res = {status: 'error', meters: [], message: `${provider.name}: ${e.message}`};
    }
    return {meters: [], ...res, id: provider.id, name: provider.name, fetchedAt: new Date()};
}
