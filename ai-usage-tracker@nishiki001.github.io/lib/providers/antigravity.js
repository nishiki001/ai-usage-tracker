// Google Antigravity model quotas, read from the running Antigravity app's
// local language server (port and CSRF token from its daemon/hub_*.json).

import GLib from 'gi://GLib';
import {HOME, path, exists, readJson, listDir, http, groupSharedQuotas, toDate} from '../common.js';

const DAEMON_DIRS = [
    path(HOME, '.gemini', 'antigravity', 'daemon'),
    path(HOME, '.gemini', 'antigravity-cli', 'daemon'),
];
const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';

// "Gemini Neon (High)" -> "Gemini Neon"
const family = label => label.replace(/\s*\([^)]*\)\s*$/, '').trim();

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

export default {
    id: 'antigravity',
    name: 'Antigravity',
    glyph: '✦',
    color: '#6ea8fe',
    apps: {ids: ['antigravity.desktop', 'antigravity-app.desktop', 'google-antigravity.desktop'], name: /^(Google )?Antigravity$/},
    minInterval: 0,
    setup: 'Open the Antigravity app; quota is read from it while it runs.',

    async fetch(session) {
        const hubs = [];
        for (const dir of DAEMON_DIRS)
            // eslint-disable-next-line no-await-in-loop
            hubs.push(...(await listDir(dir)).filter(f => /^hub_.*\.json$/.test(f.name)));
        hubs.sort((a, b) => b.mtime - a.mtime);

        let lastErr = null;
        for (const hub of hubs) {
            let info;
            try {
                // eslint-disable-next-line no-await-in-loop
                info = await readJson(hub.path);
            } catch (_e) {
                continue;
            }
            if (!pidAlive(info.pid) || !info.csrfToken)
                continue;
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
        if (lastErr)
            return {status: 'error', meters: [], message: `Could not read quota from Antigravity (${lastErr}).`};
        // Installed but not running: worth showing, with a hint.
        if (hubs.length || exists(path(HOME, '.gemini', 'antigravity')))
            return {status: 'error', code: 'not_running', meters: [], message: 'Open Antigravity to see its quota (it is read from the running app).'};
        return {status: 'unavailable', meters: [], message: 'Antigravity is not installed.'};
    },
};
