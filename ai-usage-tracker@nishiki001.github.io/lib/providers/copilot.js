// GitHub Copilot monthly quotas. Uses the token of a Copilot editor plugin
// (~/.config/github-copilot/*.json) or, failing that, the GitHub CLI (`gh auth token`).

import GLib from 'gi://GLib';
import {path, readFirstJson, runCommand, findProgram, http, httpProblem, clampPct, capitalize, toDate} from '../common.js';

const CONFIG = GLib.get_user_config_dir();
const LABELS = {premium_interactions: 'Premium requests', chat: 'Chat', completions: 'Code completions'};

async function findToken(user) {
    const gh = findProgram('gh');
    if (user) // a specific account: only gh can pick between logins
        return gh ? runCommand([gh, 'auth', 'token', '--hostname', 'github.com', '--user', user], 15) : null;
    const [json] = await readFirstJson([
        path(CONFIG, 'github-copilot', 'apps.json'),
        path(CONFIG, 'github-copilot', 'hosts.json'),
    ]);
    for (const [host, v] of Object.entries(json ?? {})) {
        if (host.startsWith('github.com') && v?.oauth_token)
            return v.oauth_token;
    }
    return gh ? runCommand([gh, 'auth', 'token'], 15) : null;
}

export function parse(json) {
    const meters = [];
    const resetsAt = toDate(json?.quota_reset_date_utc ?? json?.quota_reset_date);
    let unlimited = 0;
    for (const [key, q] of Object.entries(json?.quota_snapshots ?? {})) {
        if (!q || typeof q !== 'object')
            continue;
        if (q.unlimited) {
            unlimited++;
            continue;
        }
        if (typeof q.percent_remaining !== 'number')
            continue;
        const detail = typeof q.entitlement === 'number' && typeof q.remaining === 'number'
            ? `${Math.max(0, q.entitlement - q.remaining)} of ${q.entitlement} used`
            : undefined;
        meters.push({key, label: LABELS[key] ?? key.replace(/_/g, ' '), used: clampPct(100 - q.percent_remaining), resetsAt, detail});
    }
    return {plan: capitalize(json?.copilot_plan), meters, unlimited};
}

export default {
    id: 'copilot',
    name: 'Copilot',
    glyph: '⬢',
    color: '#a371f7',
    icons: ['github-copilot', 'copilot-github'],
    minInterval: 300,
    setup: 'Sign in with the GitHub CLI (`gh auth login`) or a Copilot editor plugin, on an account with Copilot.',
    cli: {cmd: 'copilot'},
    accounts: {kind: 'username', hint: 'GitHub username', example: 'octocat',
        howto: 'Add the login with gh auth login (gh keeps several)'},

    async fetch(session, account = {}) {
        const user = account.location?.trim();
        const token = await findToken(user);
        if (!token) {
            return {status: 'unavailable', meters: [], message: user
                ? `The GitHub CLI has no login for ${user}.`
                : 'No GitHub login found (gh CLI or Copilot plugin).'};
        }
        const res = await http(session, 'GET', 'https://api.github.com/copilot_internal/user', {
            'Authorization': `token ${token}`,
            'Accept': 'application/json',
            'Editor-Version': 'vscode/1.96.2',
            'Editor-Plugin-Version': 'copilot-chat/0.26.7',
            'User-Agent': 'GitHubCopilotChat/0.26.7',
            'X-Github-Api-Version': '2025-04-01',
        });
        const problem = httpProblem(res, 'GitHub', 'Sign in again with `gh auth login`.');
        if (problem)
            return problem;
        if (res.json?.access_type_sku === 'no_access' || !res.json?.quota_snapshots)
            return {status: 'unavailable', meters: [], message: 'This GitHub account has no Copilot plan.'};
        const {plan, meters, unlimited} = parse(res.json);
        if (!meters.length && unlimited)
            return {status: 'ok', plan, meters, message: 'All Copilot quotas on this plan are unlimited.'};
        return {status: 'ok', plan, meters};
    },
};
