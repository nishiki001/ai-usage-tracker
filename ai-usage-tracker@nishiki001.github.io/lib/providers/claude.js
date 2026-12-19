// Claude subscription limits (Claude Code / claude.ai Pro & Max).
// Reads the OAuth login Claude Code saved; never refreshes or rewrites it.

import GLib from 'gi://GLib';
import {expandHome} from '../accounts.js';
import {HOME, path, readJson, http, httpProblem, clampPct, capitalize, toDate} from '../common.js';

const RENEW = 'Use Claude Code in a terminal (`claude`) and it will renew it.';

function label(key) {
    if (key === 'five_hour')
        return 'Session';
    if (key === 'seven_day')
        return 'Weekly';
    const m = key.match(/^seven_day_(.+)$/);
    if (m) {
        const name = m[1].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        return name === 'Oauth Apps' ? 'Weekly · Apps' : `Weekly · ${name}`;
    }
    return key.replace(/_/g, ' ');
}

const order = key => (key === 'five_hour' ? 0 : key === 'seven_day' ? 1 : 2);

export function parse(json) {
    const meters = [];
    for (const [key, val] of Object.entries(json ?? {})) {
        if (key === 'extra_usage' || !val || typeof val !== 'object' || typeof val.utilization !== 'number')
            continue;
        meters.push({key, label: label(key), used: clampPct(val.utilization), resetsAt: toDate(val.resets_at),
            windowMs: key === 'five_hour' ? 5 * 3600e3 : key.startsWith('seven_day') ? 7 * 86400e3 : undefined});
    }
    meters.sort((a, b) => order(a.key) - order(b.key) || a.label.localeCompare(b.label));
    const extra = json?.extra_usage;
    if (extra?.is_enabled && typeof extra.utilization === 'number') {
        meters.push({key: 'extra_usage', label: 'Extra usage (monthly)', used: clampPct(extra.utilization), informational: true});
    }
    return meters;
}

export default {
    id: 'claude',
    name: 'Claude',
    glyph: '✳',
    color: '#d97757',
    icons: ['claude', 'claude-desktop', 'claude-ai', 'anthropic'],
    apps: {ids: ['com.anthropic.Claude.desktop', 'claude-desktop.desktop', 'claude.desktop'], name: /^Claude$/},
    minInterval: 120,
    setup: 'Sign in to Claude Code (`claude`) with a Pro or Max subscription.',
    cli: {cmd: 'claude', env: dir => ({CLAUDE_CONFIG_DIR: dir})},
    accounts: {kind: 'folder', hint: 'Claude config folder', example: '~/.claude-work',
        howto: 'Sign in with CLAUDE_CONFIG_DIR=<folder> claude'},

    async fetch(session, account = {}) {
        const dir = expandHome(account.location) || GLib.getenv('CLAUDE_CONFIG_DIR') || path(HOME, '.claude');
        let oauth;
        try {
            oauth = (await readJson(path(dir, '.credentials.json'))).claudeAiOauth;
        } catch (_e) {
            return {status: 'unavailable', meters: [], message: account.location
                ? `No Claude login found in ${account.location}.`
                : 'Claude Code is not signed in on this computer.'};
        }
        if (!oauth?.accessToken)
            return {status: 'unavailable', meters: [], message: 'Claude Code is not signed in with a Claude subscription.'};

        const plan = capitalize(oauth.subscriptionType);
        if (oauth.expiresAt && oauth.expiresAt < Date.now())
            return {status: 'error', code: 'expired', plan, meters: [], message: `Saved Claude login has expired. ${RENEW}`};

        const res = await http(session, 'GET', 'https://api.anthropic.com/api/oauth/usage', {
            'Authorization': `Bearer ${oauth.accessToken}`,
            'anthropic-beta': 'oauth-2025-04-20',
            'Accept': 'application/json',
        });
        const problem = httpProblem(res, 'Claude', RENEW);
        if (problem)
            return {...problem, plan};
        const meters = parse(res.json);
        if (!meters.length)
            return {status: 'error', plan, meters, message: 'Claude returned no usage data.'};
        return {status: 'ok', plan, meters};
    },
};
