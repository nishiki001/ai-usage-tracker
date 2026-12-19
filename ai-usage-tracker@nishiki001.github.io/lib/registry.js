// The list of providers and a wrapper that makes fetching uniform and safe.
// To add a vendor: write lib/providers/<id>.js (see claude.js) and list it here.

import GLib from 'gi://GLib';

import claude from './providers/claude.js';
import antigravity from './providers/antigravity.js';
import codex from './providers/codex.js';
import copilot from './providers/copilot.js';
import geminiCli from './providers/gemini-cli.js';
import zai from './providers/zai.js';
import openrouter from './providers/openrouter.js';
import muse from './providers/muse.js';

export const PROVIDERS = [claude, antigravity, codex, copilot, geminiCli, muse, zai, openrouter];

export function getProvider(id) {
    return PROVIDERS.find(p => p.id === id);
}

// Plan names ("Pro", "Google AI Pro", ...) are remembered across sessions,
// because some sources don't report one (e.g. Antigravity's CLI: only the
// running app does). A freshly reported plan always replaces the memory.
const PLANS_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'ai-usage-tracker', 'plans.json']);
let _plans = null;

function plans() {
    if (_plans === null) {
        try {
            const [, bytes] = GLib.file_get_contents(PLANS_FILE);
            _plans = JSON.parse(new TextDecoder().decode(bytes)) ?? {};
        } catch (_e) {
            _plans = {};
        }
    }
    return _plans;
}

function rememberPlan(id, plan) {
    if (!plan || plans()[id] === plan)
        return;
    plans()[id] = plan;
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(PLANS_FILE), 0o700);
        GLib.file_set_contents(PLANS_FILE, JSON.stringify(plans()));
    } catch (e) {
        console.error(`AI Usage Tracker: could not save plan names: ${e}`);
    }
}

/**
 * Fetch one account of a provider. `account` comes from listAccounts();
 * without it, the provider's default account is used.
 */
export async function fetchProvider(provider, session, account = null) {
    account ??= {id: provider.id, provider: provider.id, label: '', location: '', isDefault: true};
    let res;
    try {
        res = await provider.fetch(session, account);
    } catch (e) {
        res = {status: 'error', meters: [], message: `${provider.name}: ${e.message}`};
    }
    // An extra account was added on purpose: if it isn't set up, say so rather than hide it.
    if (!account.isDefault && res.status === 'unavailable') {
        const howto = provider.accounts?.howto ? ` ${provider.accounts.howto}.` : '';
        res = {...res, status: 'error', message: `${res.message ?? 'Not set up.'}${howto}`};
    }
    if (res.plan)
        rememberPlan(account.id, res.plan);
    else if (res.status !== 'unavailable' && plans()[account.id])
        res = {...res, plan: plans()[account.id]};
    return {
        meters: [], ...res,
        id: account.id, providerId: provider.id, name: provider.name, label: account.label,
        fetchedAt: new Date(),
    };
}
