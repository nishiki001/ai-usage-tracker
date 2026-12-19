// Shared helpers for provider modules. Pure GJS: no GNOME Shell imports,
// so everything under lib/ also runs from the command line (tools/cli.js).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

export const HOME = GLib.get_home_dir();
const decoder = new TextDecoder();

/*
 * Every provider's fetch() resolves to a result like:
 * {
 *   status: 'ok'           numbers available
 *         | 'error'        set up, but something went wrong (message says what)
 *         | 'unavailable', not set up on this computer (hidden from the panel)
 *   code?: 'expired' | 'rate_limited',
 *   message?: string,
 *   plan?: string,
 *   meters: [{key, label, used: 0..100, resetsAt?: Date, detail?: string}],
 * }
 * The registry adds id, name and fetchedAt.
 */

export function makeSession() {
    return new Soup.Session({timeout: 15, user_agent: 'ai-usage-tracker-gnome/1.1'});
}

export function path(...parts) {
    return GLib.build_filenamev(parts);
}

export function exists(p) {
    return GLib.file_test(p, GLib.FileTest.EXISTS);
}

export async function readText(p) {
    const [bytes] = await Gio.File.new_for_path(p).load_contents_async(null);
    return decoder.decode(bytes);
}

export async function readJson(p) {
    return JSON.parse(await readText(p));
}

/** Read the first JSON file that exists; returns [json, path] or [null, null]. */
export async function readFirstJson(paths) {
    for (const p of paths) {
        if (!exists(p))
            continue;
        try {
            // eslint-disable-next-line no-await-in-loop
            return [await readJson(p), p];
        } catch (_e) {
            // unreadable or invalid: try the next one
        }
    }
    return [null, null];
}

export async function listDir(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    const out = [];
    let en;
    try {
        en = await dir.enumerate_children_async('standard::name,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    } catch (_e) {
        return out;
    }
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const infos = await en.next_files_async(32, GLib.PRIORITY_DEFAULT, null);
        if (!infos.length)
            break;
        for (const info of infos) {
            out.push({
                name: info.get_name(),
                path: dir.get_child(info.get_name()).get_path(),
                mtime: info.get_modification_date_time()?.to_unix() ?? 0,
            });
        }
    }
    return out;
}

/**
 * Run a command. Resolves to {ok, out}: ok is true if it exited successfully,
 * out is its combined stdout+stderr, trimmed. Missing programs and runs
 * longer than timeoutSec (which are killed) give {ok: false, out: ''}.
 */
export async function runCommandFull(argv, timeoutSec = 30, env = null) {
    let proc;
    try {
        // stdin is an empty pipe, so a command that would wait for typed
        // input (e.g. a sign-in prompt) reads end-of-file instead.
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        for (const [k, v] of Object.entries(env ?? {}))
            launcher.setenv(k, v, true);
        proc = launcher.spawnv(argv);
    } catch (_e) {
        return {ok: false, out: ''};
    }
    const cancellable = new Gio.Cancellable();
    const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSec, () => {
        cancellable.cancel();
        proc.force_exit();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const [stdout] = await proc.communicate_utf8_async(null, cancellable);
        return {ok: proc.get_successful(), out: (stdout ?? '').trim()};
    } catch (_e) {
        return {ok: false, out: ''};
    } finally {
        if (!cancellable.is_cancelled())
            GLib.source_remove(timer);
    }
}

/** Run a command and return trimmed output, or null if it didn't succeed. */
export async function runCommand(argv, timeoutSec = 30, env = null) {
    const {ok, out} = await runCommandFull(argv, timeoutSec, env);
    return ok ? out : null;
}

/**
 * Find an executable. GNOME Shell's PATH often lacks ~/.local/bin, where
 * CLI installers usually put things, so look there too.
 */
export function findProgram(name, extraDirs = []) {
    const inPath = GLib.find_program_in_path(name);
    if (inPath)
        return inPath;
    for (const dir of [path(HOME, '.local', 'bin'), path(HOME, 'bin'), ...extraDirs]) {
        const p = path(dir, name);
        if (GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE))
            return p;
    }
    return null;
}

/**
 * HTTP request returning {status, json, text}. body may be an object (sent as
 * JSON) or null. Self-signed certificates are accepted for 127.0.0.1 only.
 */
export async function http(session, method, url, headers = {}, body = null) {
    const msg = Soup.Message.new(method, url);
    if (url.startsWith('https://127.0.0.1:'))
        msg.connect('accept-certificate', () => true);
    for (const [k, v] of Object.entries(headers))
        msg.request_headers.append(k, v);
    if (body !== null) {
        msg.set_request_body_from_bytes('application/json',
            new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
    }
    const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    const text = decoder.decode(bytes.get_data() ?? new Uint8Array());
    let json = null;
    try {
        json = JSON.parse(text);
    } catch (_e) {
        // not JSON
    }
    return {status: msg.get_status(), json, text};
}

/** Standard handling of non-200 responses. Returns a result, or null if res is OK. */
export function httpProblem(res, vendor, renewHint) {
    if (res.status === 200)
        return null;
    if (res.status === 401 || res.status === 403)
        return {status: 'error', code: 'expired', meters: [], message: `${vendor} rejected the saved login. ${renewHint}`};
    if (res.status === 429)
        return {status: 'error', code: 'rate_limited', meters: [], message: `${vendor} is rate-limiting; will retry later.`};
    return {status: 'error', meters: [], message: `${vendor} request failed (HTTP ${res.status}).`};
}

/** The claims (payload) of a JWT, or null. Not verified: only for display. */
export function jwtClaims(token) {
    try {
        let payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        payload += '='.repeat((4 - payload.length % 4) % 4);
        return JSON.parse(decoder.decode(GLib.base64_decode(payload)));
    } catch (_e) {
        return null;
    }
}

/** Seconds-since-epoch expiry from a JWT, or null. */
export function jwtExpiry(token) {
    const exp = jwtClaims(token)?.exp;
    return typeof exp === 'number' ? exp : null;
}

export function clampPct(n) {
    return Math.max(0, Math.min(100, Number(n) || 0));
}

/** Parse an ISO string, epoch seconds or epoch milliseconds into a Date (or null). */
export function toDate(v) {
    if (v === null || v === undefined || v === '')
        return null;
    if (typeof v === 'number')
        return new Date(v < 1e12 ? v * 1000 : v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(v))
        return new Date(`${v}T00:00:00Z`);
    const d = new Date(v);
    return isNaN(d) ? null : d;
}

export function capitalize(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** "Session (5h)" / "Weekly" / "30-day" style label from a window length. */
export function windowLabel(seconds) {
    if (!seconds)
        return 'Usage';
    const h = Math.round(seconds / 3600);
    if (h === 5)
        return 'Session (5h)';
    if (h === 24 * 7)
        return 'Weekly';
    if (h % 24 === 0)
        return `${h / 24}-day window`;
    return `${h}h window`;
}

/**
 * Merge models that report exactly the same quota state into one meter.
 *
 * Vendors don't say which models share a quota pool, but models in the same
 * pool always report identical numbers. So identical numbers become one bar,
 * and if they ever diverge they show up separately.
 *
 * items: [{model: string, family: string, remaining: 0..1, resetsAt: Date|null}]
 */
export function groupSharedQuotas(items, now = new Date()) {
    const allFamilies = new Set(items.map(i => i.family));
    const groups = new Map();
    for (const it of items) {
        const reset = it.resetsAt && it.resetsAt > now ? it.resetsAt : null;
        // Round to avoid float noise splitting what is really one pool.
        const key = `${Math.round(it.remaining * 1000)}|${reset?.toISOString() ?? ''}`;
        if (!groups.has(key))
            groups.set(key, {remaining: it.remaining, resetsAt: reset, families: new Set(), models: []});
        const g = groups.get(key);
        g.families.add(it.family);
        g.models.push(it.model);
    }
    const meters = [...groups.values()].map(g => {
        const fams = [...g.families];
        let label;
        if (groups.size === 1 || fams.length === allFamilies.size)
            label = 'All models';
        else if (fams.length === 1)
            label = fams[0];
        else
            label = poolName(fams);
        return {
            key: `pool:${fams.join(',')}`,
            label,
            used: clampPct((1 - g.remaining) * 100),
            resetsAt: g.resetsAt,
        };
    });
    meters.sort((a, b) => b.used - a.used || a.label.localeCompare(b.label));
    return meters;
}

// ["Gemini Neon", "Gemini Helium", "Orchestrator"] -> "Gemini models"
function poolName(families) {
    const counts = new Map();
    for (const f of families) {
        const w = f.split(/\s+/)[0];
        counts.set(w, (counts.get(w) ?? 0) + 1);
    }
    const [word, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (n * 2 > families.length)
        return `${word} models`;
    return families.length <= 2 ? families.join(' + ') : `${families.slice(0, 2).join(', ')} +${families.length - 2} more`;
}

export function formatReset(date, now = new Date()) {
    if (!date)
        return '';
    let s = Math.round((date - now) / 1000);
    if (s <= 0)
        return 'resetting now';
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    if (d > 0)
        return `resets in ${d}d ${h}h`;
    if (h > 0)
        return `resets in ${h}h ${m}m`;
    return `resets in ${Math.max(m, 1)}m`;
}

/** Highest "used" percentage among a result's meters (what the panel shows). */
export function headline(result) {
    const meters = (result?.status === 'ok' ? result.meters : []).filter(m => !m.informational);
    if (!meters.length)
        return null;
    return Math.max(...meters.map(m => m.used));
}
