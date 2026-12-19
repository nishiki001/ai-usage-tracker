// Google Antigravity quotas.
//
// 1. Preferred: the Antigravity CLI, `agy usage --json`. Works with the app
//    closed and reports the official model groups with their 5-hour and
//    weekly limits.
// 2. Fallback: the running Antigravity app's local language server (port and
//    CSRF token from ~/.gemini/antigravity/daemon/hub_*.json). It reports
//    per-model quota without group names, so shared pools are inferred.

import GLib from 'gi://GLib';
import {HOME, path, exists, readJson, listDir, http, runCommandFull, findProgram,
    groupSharedQuotas, clampPct, toDate} from '../common.js';

const DAEMON_DIRS = [
    path(HOME, '.gemini', 'antigravity', 'daemon'),
    path(HOME, '.gemini', 'antigravity-cli', 'daemon'),
];
const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const WINDOW_NAMES = {'5h': '5-hour', 'weekly': 'Weekly', 'daily': 'Daily', 'monthly': 'Monthly'};
const WINDOW_ORDER = {'5h': 0, 'daily': 1, 'weekly': 2, 'monthly': 3};

// --- 1. agy CLI ------------------------------------------------------------

/** Parse `agy usage --json` output into meters. */
export function parseAgy(json, now = new Date()) {
    const groups = json?.command?.data?.groups ?? [];
    const meters = [];
    groups.forEach((g, gi) => {
        // "Gemini Models" -> "Gemini", "Claude and GPT models" -> "Claude & GPT"
        const group = ((g.name ?? 'Models').replace(/\s+models?$/i, '').trim() || g.name).replace(/ and /g, ' & ');
        for (const b of g.buckets ?? []) {
            if (typeof b.remaining_fraction !== 'number')
                continue;
            let reset = toDate(b.reset_time);
            // The CLI uses the epoch (1970) to mean "nothing used, no reset pending".
            if (reset && (reset.getUTCFullYear() < 2000 || reset <= now))
                reset = null;
            meters.push({
                key: b.id ?? `${group}:${b.window}`,
                label: `${group} · ${WINDOW_NAMES[b.window] ?? b.name ?? b.window}`,
                used: clampPct((1 - b.remaining_fraction) * 100),
                resetsAt: reset,
                _order: gi * 10 + (WINDOW_ORDER[b.window] ?? 5),
            });
        }
    });
    meters.sort((a, b) => a._order - b._order);
    meters.forEach(m => delete m._order);
    return meters;
}

async function viaCli() {
    const agy = findProgram('agy');
    if (!agy)
        return null;
    const {ok, out} = await runCommandFull([agy, 'usage', '--json'], 45);
    // The JSON may be preceded by log lines; take from the first "{".
    let json = null;
    try {
        json = JSON.parse(out.slice(out.indexOf('{')));
    } catch (_e) {
        // not JSON: an error message
    }
    if (!json) {
        if (/sign in|log ?in|not (signed|logged) in|unauthenticated/i.test(out)) {
            return {status: 'error', code: 'expired', meters: [],
                message: 'The Antigravity CLI is not signed in. Run `agy` once in a terminal to sign in.'};
        }
        const first = out.split('\n').find(l => l.trim()) ?? '';
        return {status: 'error', meters: [],
            message: `The Antigravity CLI (agy) could not read usage${first ? `: ${first.replace(/^Error:\s*/, '')}` : ok ? '.' : ' (it failed or timed out).'}`};
    }
    if (json.status && json.status !== 'SUCCESS')
        return {status: 'error', meters: [], message: `Antigravity CLI: ${json.response || json.status}`};
    const meters = parseAgy(json);
    if (!meters.length)
        return {status: 'error', meters, message: 'The Antigravity CLI reported no quota groups.'};
    return {status: 'ok', meters};
}

// --- 2. running app --------------------------------------------------------

// "Gemini Neon (High)" -> "Gemini Neon"
const family = label => label.replace(/\s*\([^)]*\)\s*$/, '').trim();

/** Parse the app's GetUserStatus response. */
export function parse(json, now = new Date()) {
    const us = json?.userStatus ?? {};
    const tier = us.planStatus?.planInfo?.teamsTier;
    const items = [];
    for (const c of us.cascadeModelConfigData?.clientModelConfigs ?? []) {
        const q = c.quotaInfo;
        if (!c.label || !q || typeof q.remainingFraction !== 'number')
            continue;
        // Only models the account's plan can actually use.
        if (tier && Array.isArray(c.allowedTiers) && c.allowedTiers.length && !c.allowedTiers.includes(tier))
            continue;
        items.push({model: c.label, family: family(c.label), remaining: q.remainingFraction, resetsAt: toDate(q.resetTime)});
    }
    return {
        plan: us.userTier?.name || us.planStatus?.planInfo?.planName,
        meters: groupSharedQuotas(items, now),
    };
}

const pidAlive = pid => pid > 0 && GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS);

async function liveHubs() {
    const hubs = [];
    for (const dir of DAEMON_DIRS)
        // eslint-disable-next-line no-await-in-loop
        hubs.push(...(await listDir(dir)).filter(f => /^hub_.*\.json$/.test(f.name)));
    hubs.sort((a, b) => b.mtime - a.mtime);
    const out = [];
    for (const hub of hubs) {
        try {
            // eslint-disable-next-line no-await-in-loop
            const info = await readJson(hub.path);
            if (pidAlive(info.pid) && info.csrfToken)
                out.push(info);
        } catch (_e) {
            // stale or unreadable
        }
    }
    return out;
}

/** Returns {status:'ok', plan, meters} from the running app, an error result, or null if it isn't running. */
async function viaApp(session) {
    const hubs = await liveHubs();
    if (!hubs.length)
        return null;
    let lastErr = null;
    for (const info of hubs) {
        const urls = [];
        if (info.httpPort)
            urls.push(`http://127.0.0.1:${info.httpPort}${STATUS_PATH}`);
        if (info.httpsPort)
            urls.push(`https://127.0.0.1:${info.httpsPort}${STATUS_PATH}`);
        for (const url of urls) {
            try {
                // eslint-disable-next-line no-await-in-loop
                const res = await http(session, 'POST', url, {
                    'Connect-Protocol-Version': '1',
                    'X-Codeium-Csrf-Token': info.csrfToken,
                }, {metadata: {ideName: 'antigravity', extensionName: 'antigravity', locale: 'en'}});
                if (res.status === 200 && res.json?.userStatus) {
                    const {plan, meters} = parse(res.json);
                    if (!meters.length)
                        return {status: 'error', plan, meters, message: 'Antigravity reported no model quotas.'};
                    return {status: 'ok', plan, meters};
                }
                lastErr = `HTTP ${res.status}`;
            } catch (e) {
                lastErr = e.message;
            }
        }
    }
    return {status: 'error', meters: [], message: `Could not read quota from the Antigravity app (${lastErr}).`};
}

export default {
    id: 'antigravity',
    name: 'Antigravity',
    glyph: '✦',
    color: '#6ea8fe',
    icons: ['antigravity', 'google-antigravity'],
    apps: {ids: ['antigravity.desktop', 'antigravity-app.desktop', 'google-antigravity.desktop'], name: /^(Google )?Antigravity$/},
    minInterval: 120,
    setup: 'Install the Antigravity CLI (`agy`) and sign in, or open the Antigravity app.',
    // One account only: agy and the app keep their login in the system keyring.
    accounts: null,

    async fetch(session) {
        const [cli, app] = await Promise.all([viaCli(), viaApp(session)]);
        // The CLI has the better data (official groups, 5-hour and weekly);
        // the app, when running, still knows the plan name.
        const plan = app?.plan;
        if (cli?.status === 'ok')
            return {...cli, plan};
        if (app?.status === 'ok')
            return app;
        if (cli || app)
            return {...(cli ?? app), plan};
        if (exists(path(HOME, '.gemini', 'antigravity')) || exists(path(HOME, '.gemini', 'antigravity-cli'))) {
            return {status: 'error', code: 'not_running', meters: [],
                message: 'Install the Antigravity CLI (`agy`), or open the Antigravity app, to see quota.'};
        }
        return {status: 'unavailable', meters: [], message: 'Antigravity is not installed.'};
    },
};
