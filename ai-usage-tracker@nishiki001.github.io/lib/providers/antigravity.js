// Google Antigravity quotas.
//
// 1. Preferred: the Antigravity CLI, `agy usage --json`. Works with the app
//    closed and reports the official model groups with their 5-hour and
//    weekly limits.
// 2. Fallback: the running Antigravity app's local language server (port and
//    CSRF token from ~/.gemini/antigravity/daemon/hub_*.json). It reports
//    per-model quota without group names, so shared pools are inferred.
//
// Extra accounts: agy keeps its login in the system keyring, or, when the
// keyring can't be reached, in ~/.gemini/antigravity-cli/antigravity-oauth-token.
// An extra account is a separate home folder holding that file; agy is run
// with HOME pointed at it and the keyring out of reach, so it reads that
// login. agy itself handles the token; the tracker never touches it.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HOME, path, exists, readJson, readFirstJson, listDir, http, runCommandFull, findProgram,
    groupSharedQuotas, clampPct, toDate} from '../common.js';
import {expandHome} from '../accounts.js';

const DAEMON_DIRS = [
    path(HOME, '.gemini', 'antigravity', 'daemon'),
    path(HOME, '.gemini', 'antigravity-cli', 'daemon'),
];
const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const WINDOW_NAMES = {'5h': 'Session', 'weekly': 'Weekly', 'daily': 'Daily', 'monthly': 'Monthly'};
const WINDOW_MS = {'5h': 5 * 3600e3, 'weekly': 7 * 86400e3, 'daily': 86400e3};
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
                group,
                label: WINDOW_NAMES[b.window] ?? b.name ?? b.window,
                windowMs: WINDOW_MS[b.window],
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

const LOGIN_FILES = ['antigravity-oauth-token', 'antigravity-oauth-token-unified'];
const loginFiles = home => LOGIN_FILES.map(f => path(home, '.gemini', 'antigravity-cli', f));

/** Plan name some agy versions save with the login ("Google AI Ultra"), if any. */
export function planFromLogin(login) {
    const tier = String(login?.user_tier || login?.tier_display_name || '').trim();
    return tier || undefined;
}

// A folder whose only content is an `xdg-open` that does nothing: put first
// on PATH, it stops agy opening a browser if an account needs signing in.
function noBrowserDir() {
    const dir = path(GLib.get_user_cache_dir(), 'ai-usage-tracker', 'no-browser');
    const link = path(dir, 'xdg-open');
    const truth = GLib.find_program_in_path('true');
    if (truth && !GLib.file_test(link, GLib.FileTest.EXISTS)) {
        try {
            GLib.mkdir_with_parents(dir, 0o700);
            Gio.File.new_for_path(link).make_symbolic_link(truth, null);
        } catch (_e) {
            // without it agy may open a browser tab; still works
        }
    }
    return dir;
}

async function viaCli(home = null) {
    const agy = findProgram('agy');
    if (!agy)
        return null;
    let argv = [agy, 'usage', '--json'];
    let env = null;
    if (home) {
        // This account's own home, the keyring unreachable, its own
        // embedded server (the shared one runs as the main account).
        argv = [agy, '-p', '/usage', '--output-format', 'json', '--no-server', '--log-file', '/dev/null'];
        env = {
            HOME: home,
            DBUS_SESSION_BUS_ADDRESS: 'disabled:',
            PATH: `${noBrowserDir()}:${GLib.getenv('PATH') ?? '/usr/bin:/bin'}`,
        };
    }
    const {ok, out} = await runCommandFull(argv, 45, env);
    // The JSON may be preceded by log lines; take from the first "{".
    let json = null;
    try {
        json = JSON.parse(out.slice(out.indexOf('{')));
    } catch (_e) {
        // not JSON: an error message
    }
    if (!json) {
        if (/sign in|log ?in|not (signed|logged) in|unauthenticated|authenticat/i.test(out)) {
            return {status: 'error', code: 'expired', meters: [],
                message: 'The Antigravity CLI is not signed in. Run `agy` once in a terminal to sign in.'};
        }
        const first = out.split('\n').find(l => l.trim()) ?? '';
        return {status: 'error', meters: [],
            message: `The Antigravity CLI (agy) could not read usage${first ? `: ${first.replace(/^Error:\s*/, '')}` : ok ? '.' : ' (it failed or timed out).'}`};
    }
    if (json.status && json.status !== 'SUCCESS') {
        const why = json.error || json.response || json.status;
        if (/authenticat|sign.?in|log.?in/i.test(why)) {
            return {status: 'error', code: 'expired', meters: [],
                message: 'Google wants this Antigravity account signed in again.'};
        }
        return {status: 'error', meters: [], message: `Antigravity CLI: ${why}`};
    }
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
    cli: {cmd: 'agy', env: dir => ({HOME: dir, DBUS_SESSION_BUS_ADDRESS: 'disabled:'})},
    accounts: {kind: 'folder', hint: 'Home folder for this account', example: '~/.agy-work',
        howto: 'Sign in with HOME=<folder> DBUS_SESSION_BUS_ADDRESS=disabled: agy login'},

    async fetch(session, account = {}) {
        if (account.location) {
            const home = expandHome(account.location);
            const [login] = await readFirstJson(loginFiles(home));
            if (!login) {
                return {status: 'unavailable', meters: [],
                    message: `No Antigravity login found in ${account.location}.`};
            }
            const cli = await viaCli(home);
            if (!cli)
                return {status: 'error', meters: [], message: 'Extra Antigravity accounts need the Antigravity CLI (`agy`).'};
            return {...cli, plan: planFromLogin(login)};
        }
        const [[login], cli, app] = await Promise.all([
            readFirstJson(loginFiles(HOME)).catch(() => [null]), viaCli(), viaApp(session)]);
        // The CLI has the better data (official groups, 5-hour and weekly);
        // the plan comes from the running app or, in newer agy, the login.
        const plan = app?.plan || planFromLogin(login);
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
