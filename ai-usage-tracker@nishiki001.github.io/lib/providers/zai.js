// Z.AI GLM Coding Plan quotas. Needs your Z.AI API key (Settings, or ZAI_API_KEY).
//
// Status: EXPERIMENTAL. Reverse-engineered endpoint, per other open-source trackers.

import {http, httpProblem, clampPct, toDate} from '../common.js';
import {getSecret} from '../secrets.js';

const LABELS = {TOKENS_LIMIT: 'Prompts / tokens', TIME_LIMIT: 'Tool calls (MCP)', CREDIT_LIMIT: 'Credits'};

export function parse(json) {
    const data = json?.data ?? json ?? {};
    const meters = (data.limits ?? [])
        .filter(l => typeof l.percentage === 'number')
        .map((l, i) => ({
            key: `${l.type ?? 'limit'}:${i}`,
            label: LABELS[l.type] ?? (l.type ?? 'Limit').toLowerCase().replace(/_/g, ' '),
            used: clampPct(l.percentage),
            resetsAt: toDate(l.nextResetTime),
        }));
    return {plan: data.planName ?? data.plan ?? data.packageName, meters};
}

export default {
    id: 'zai',
    name: 'Z.AI',
    glyph: 'Z',
    color: '#5b8def',
    icons: ['zai', 'z-ai', 'zhipu'],
    minInterval: 120,
    experimental: true,
    apiKey: {env: ['ZAI_API_KEY', 'Z_AI_API_KEY'], hint: 'API key from z.ai → API Keys'},
    accounts: {kind: 'key', hint: 'API key', howto: 'Paste the key in Settings'},
    setup: 'Paste your Z.AI API key in Settings.',

    async fetch(session, account = {}) {
        const id = account.id ?? 'zai';
        const key = await getSecret(id, account.isDefault === false ? [] : this.apiKey.env);
        if (!key)
            return {status: 'unavailable', meters: [], message: 'No Z.AI API key set.'};
        const res = await http(session, 'GET', 'https://api.z.ai/api/monitor/usage/quota/limit',
            {'Authorization': `Bearer ${key}`, 'Accept': 'application/json'});
        const problem = httpProblem(res, 'Z.AI', 'Check the API key in Settings.');
        if (problem)
            return problem;
        const {plan, meters} = parse(res.json);
        if (!meters.length)
            return {status: 'error', plan, meters, message: 'Z.AI returned no quota limits (is this a Coding Plan key?).'};
        return {status: 'ok', plan, meters};
    },
};
