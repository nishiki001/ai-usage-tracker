// Accounts: every tool has a default account (wherever its CLI keeps its
// login by default) and can have extra ones, each with an optional label
// ("Work", "Personal", ...). Pure GJS, shared by the extension and prefs.
//
// Stored in the 'accounts' setting as a JSON array of
//   {id, provider, label, location}
// where an entry whose id equals its provider id just labels the default
// account, and any other entry is an extra account. What "location" means
// depends on the provider (see `accounts` in each provider module): a
// folder (Claude, Codex, Gemini CLI), a GitHub username (Copilot), or
// nothing (API-key tools keep their key in the keyring under the account id).

import GLib from 'gi://GLib';

export function parseAccounts(json) {
    try {
        const list = JSON.parse(json || '[]');
        return Array.isArray(list) ? list.filter(a => a && a.id && a.provider) : [];
    } catch (_e) {
        return [];
    }
}

export function expandHome(p) {
    if (!p)
        return p;
    if (p === '~')
        return GLib.get_home_dir();
    if (p.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), p.slice(2)]);
    return p;
}

/** All accounts to track, in provider order: default first, then extras. */
export function listAccounts(providers, accountsJson, disabledProviders = []) {
    const entries = parseAccounts(accountsJson);
    const out = [];
    for (const p of providers) {
        if (disabledProviders.includes(p.id))
            continue;
        const own = entries.find(e => e.id === p.id);
        out.push({id: p.id, provider: p.id, label: own?.label ?? '', location: '', isDefault: true});
        if (!p.accounts?.kind)
            continue; // this tool supports one account only
        for (const e of entries.filter(x => x.provider === p.id && x.id !== p.id))
            out.push({id: e.id, provider: p.id, label: e.label ?? '', location: e.location ?? '', isDefault: false});
    }
    return out;
}

export function newAccountId(providerId) {
    return `${providerId}-${GLib.uuid_string_random().slice(0, 8)}`;
}

/** "Claude" or "Claude · Work" */
export function displayName(providerName, label) {
    return label ? `${providerName} · ${label}` : providerName;
}
