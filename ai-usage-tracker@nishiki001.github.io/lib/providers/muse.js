// Muse (Meta's Muse Spark coding CLI) subscription limits.
//
// Reads the login `muse login` saves (MUSE_AUTH_PATH, else
// ~/.config/muse/auth.json; never changed) and asks Meta's key endpoint,
// which the CLI's own /usage screen uses: it answers with the plan name and
// the 5-hour and weekly windows. Pay-as-you-go accounts have no windows.
//
// Status: EXPERIMENTAL. Endpoint as used by Omarchy's agents panel; untested here.

import GLib from 'gi://GLib';
import {path, readFirstJson, http, httpProblem, clampPct, toDate} from '../common.js';
import {expandHome} from '../accounts.js';

const ENDPOINT = 'https://api.meta.ai/muse-code/key';
const RENEW = 'Run `muse login` again.';

function resetDate(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean')
        return null;
    const n = Number(v);
    if (Number.isFinite(n))
        return n > 0 ? new Date(n >= 1e12 ? n : n * 1000) : null;
    return toDate(v);
}

/** Parse the key endpoint's answer into {plan, meters, payg}. */
export function parse(json) {
    const plan = json?.subs_tier_name || undefined;
    const usage = json?.subs_usage;
    const meters = [];
    const w = usage?.window;
    if (w && w.used_percent !== null && w.used_percent !== undefined) {
        const mins = Number(w.window_duration_mins) || 0;
        const span = mins >= 60 && mins % 60 === 0 ? `${mins / 60}h` : mins > 0 ? `${mins}m` : '';
        meters.push({key: 'session', label: span && span !== '5h' ? `Session (${span})` : 'Session',
            used: clampPct(Number(w.used_percent)), resetsAt: resetDate(w.resets_at),
            windowMs: mins > 0 ? mins * 60e3 : undefined});
    }
    const wk = usage?.weekly;
    if (wk && wk.used_percent !== null && wk.used_percent !== undefined) {
        meters.push({key: 'weekly', label: 'Weekly',
            used: clampPct(Number(wk.used_percent)), resetsAt: resetDate(wk.resets_at), windowMs: 7 * 86400e3});
    }
    return {plan, meters, payg: json?.is_subs_active === false};
}

function authFile(location) {
    if (location) {
        const p = expandHome(location);
        return p.endsWith('.json') ? p : path(p, 'auth.json');
    }
    return expandHome(GLib.getenv('MUSE_AUTH_PATH')?.trim()) ||
        path(GLib.get_user_config_dir(), 'muse', 'auth.json');
}

export default {
    id: 'muse',
    name: 'Muse',
    glyph: 'M',
    color: '#0866ff',
    icons: ['muse', 'meta-muse', 'muse-code'],
    minInterval: 300,
    experimental: true,
    cli: {cmd: 'muse', env: dir => ({MUSE_AUTH_PATH: dir.endsWith('.json') ? dir : `${dir}/auth.json`})},
    accounts: {kind: 'folder', hint: 'Folder with its auth.json', example: '~/.config/muse-work',
        howto: 'Sign in with MUSE_AUTH_PATH=<folder>/auth.json muse login'},
    setup: 'Sign in to the Muse CLI (`muse login`) with a Muse subscription.',

    async fetch(session, account = {}) {
        const file = authFile(account.location);
        const [auth] = await readFirstJson([file]);
        const token = auth?.providers?.meta?.access_token;
        if (!token) {
            return {status: 'unavailable', meters: [], message: account.location
                ? `No Muse login found in ${account.location}.`
                : 'The Muse CLI is not signed in on this computer.'};
        }
        const res = await http(session, 'POST', ENDPOINT,
            {'Authorization': `Bearer ${token}`, 'Accept': 'application/json'}, {});
        const problem = httpProblem(res, 'Meta', RENEW);
        if (problem)
            return problem;
        const {plan, meters, payg} = parse(res.json);
        if (payg)
            return {status: 'ok', plan: 'Pay as you go', meters: [], message: 'Pay-as-you-go: no subscription limits.'};
        if (!meters.length)
            return {status: 'ok', plan, meters: [], message: 'This plan has no session or weekly limits.'};
        return {status: 'ok', plan, meters};
    },
};
