// OpenAI Codex / ChatGPT plan limits, using the login the Codex CLI saved in
// ~/.codex/auth.json. Read-only: an expired token is left for the CLI to renew.
//
// Status: EXPERIMENTAL. Endpoint and fields follow other open-source trackers
// (CodexBar, ai-usagebar); not yet verified by this project's author.

import GLib from 'gi://GLib';
import {HOME, path, readFirstJson, http, httpProblem, clampPct, capitalize, toDate, jwtExpiry, windowLabel} from '../common.js';

const RENEW = 'Run `codex` in a terminal to renew it.';

function windowMeter(win, keyPrefix, fallbackLabel) {
    if (!win || typeof win.used_percent !== 'number')
        return null;
    const resetsAt = toDate(win.reset_at) ??
        (typeof win.reset_after_seconds === 'number' ? new Date(Date.now() + win.reset_after_seconds * 1000) : null);
    return {
        key: `${keyPrefix}:${win.limit_window_seconds ?? fallbackLabel}`,
        label: win.limit_window_seconds ? windowLabel(win.limit_window_seconds) : fallbackLabel,
        used: clampPct(win.used_percent),
        resetsAt,
    };
}

export function parse(json) {
    const meters = [];
    const rl = json?.rate_limit ?? {};
    for (const [w, fb] of [[rl.primary_window, 'Session'], [rl.secondary_window, 'Weekly']]) {
        const m = windowMeter(w, 'main', fb);
        if (m)
            meters.push(m);
    }
    for (const extra of json?.additional_rate_limits ?? []) {
        const name = extra.limit_name || extra.metered_feature || 'Extra';
        for (const w of [extra.rate_limit?.primary_window, extra.rate_limit?.secondary_window]) {
            const m = windowMeter(w, name, name);
            if (m)
                meters.push({...m, label: `${m.label} (${name})`});
        }
    }
    return {plan: capitalize(json?.plan_type), meters};
}

export default {
    id: 'codex',
    name: 'Codex',
    glyph: '◎',
    color: '#10a37f',
    icons: ['openai', 'chatgpt', 'codex'],
    apps: {ids: ['codex.desktop', 'chatgpt.desktop'], name: /^(Codex|ChatGPT)$/},
    minInterval: 120,
    experimental: true,
    setup: 'Sign in to the Codex CLI (`codex login`) with a ChatGPT plan.',

    async fetch(session) {
        const home = GLib.getenv('CODEX_HOME') || path(HOME, '.codex');
        const [auth] = await readFirstJson([path(home, 'auth.json')]);
        const tok = auth?.tokens;
        if (!tok?.access_token) {
            const message = auth?.OPENAI_API_KEY
                ? 'Codex is signed in with an API key, which has no plan limits to show.'
                : 'Codex CLI is not signed in on this computer.';
            return {status: 'unavailable', meters: [], message};
        }
        const exp = jwtExpiry(tok.access_token);
        if (exp && exp * 1000 < Date.now())
            return {status: 'error', code: 'expired', meters: [], message: `Saved Codex login has expired. ${RENEW}`};

        const headers = {'Authorization': `Bearer ${tok.access_token}`, 'Accept': 'application/json'};
        if (tok.account_id)
            headers['ChatGPT-Account-Id'] = tok.account_id;
        const res = await http(session, 'GET', 'https://chatgpt.com/backend-api/wham/usage', headers);
        const problem = httpProblem(res, 'ChatGPT', RENEW);
        if (problem)
            return problem;
        const {plan, meters} = parse(res.json);
        if (!meters.length)
            return {status: 'error', plan, meters, message: 'ChatGPT returned no rate-limit data.'};
        return {status: 'ok', plan, meters};
    },
};
