// OpenRouter credit balance. Needs an OpenRouter API key (Settings, or OPENROUTER_API_KEY).

import {http, httpProblem, clampPct, toDate} from '../common.js';
import {getSecret} from '../secrets.js';

const usd = n => `$${Number(n).toFixed(2)}`;

export function parseCredits(json) {
    const d = json?.data;
    if (!d || typeof d.total_credits !== 'number' || typeof d.total_usage !== 'number')
        return null;
    const used = d.total_credits > 0 ? (d.total_usage / d.total_credits) * 100 : 100;
    return {
        key: 'credits', label: 'Credits', used: clampPct(used),
        detail: `${usd(d.total_usage)} of ${usd(d.total_credits)} used · ${usd(Math.max(0, d.total_credits - d.total_usage))} left`,
    };
}

export function parseKey(json) {
    const d = json?.data;
    if (!d || typeof d.limit !== 'number' || d.limit <= 0)
        return null;
    return {
        key: 'key-limit', label: 'This key\'s limit', used: clampPct((d.usage / d.limit) * 100),
        resetsAt: toDate(d.limit_reset_at ?? null),
        detail: `${usd(d.usage)} of ${usd(d.limit)} used`,
    };
}

export default {
    id: 'openrouter',
    name: 'OpenRouter',
    glyph: '⇄',
    color: '#8b8fa3',
    icons: ['openrouter'],
    minInterval: 300,
    apiKey: {env: ['OPENROUTER_API_KEY'], hint: 'API key from openrouter.ai/keys'},
    accounts: {kind: 'key', hint: 'API key', howto: 'Paste the key in Settings'},
    setup: 'Paste an OpenRouter API key in Settings.',

    async fetch(session, account = {}) {
        const id = account.id ?? 'openrouter';
        const key = await getSecret(id, account.isDefault === false ? [] : this.apiKey.env);
        if (!key)
            return {status: 'unavailable', meters: [], message: 'No OpenRouter API key set.'};
        const headers = {'Authorization': `Bearer ${key}`, 'Accept': 'application/json'};
        const [credits, keyInfo] = await Promise.all([
            http(session, 'GET', 'https://openrouter.ai/api/v1/credits', headers),
            http(session, 'GET', 'https://openrouter.ai/api/v1/key', headers),
        ]);
        const meters = [];
        if (credits.status === 200) {
            const m = parseCredits(credits.json);
            if (m)
                meters.push(m);
        }
        if (keyInfo.status === 200) {
            const m = parseKey(keyInfo.json);
            if (m)
                meters.push(m);
        }
        if (meters.length)
            return {status: 'ok', meters, plan: keyInfo.json?.data?.is_free_tier ? 'Free tier' : undefined};
        return httpProblem(credits.status !== 200 ? credits : keyInfo, 'OpenRouter', 'Check the API key in Settings.') ??
            {status: 'error', meters: [], message: 'OpenRouter returned no credit data.'};
    },
};
