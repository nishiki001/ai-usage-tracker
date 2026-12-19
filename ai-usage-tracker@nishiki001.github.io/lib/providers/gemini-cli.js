// Gemini CLI (Gemini Code Assist) quotas, using ~/.gemini/oauth_creds.json.
// Read-only: an expired token is left for the CLI to renew.
//
// Status: EXPERIMENTAL. Note Google ended Gemini CLI OAuth for individual
// AI Pro / Ultra accounts in June 2026; Standard, Enterprise and Workspace
// accounts still work. Antigravity users should use the Antigravity provider.

import GLib from 'gi://GLib';
import {expandHome} from '../accounts.js';
import {HOME, path, readFirstJson, http, httpProblem, groupSharedQuotas, toDate, capitalize} from '../common.js';

const BASE = 'https://cloudcode-pa.googleapis.com/v1internal';
const RENEW = 'Run `gemini` in a terminal to renew it.';

// "gemini-2.5-pro_vertex" -> "gemini-2.5-pro"
const family = id => id.replace(/_vertex$/, '');

export function parse(json) {
    const items = (json?.buckets ?? [])
        .filter(b => b.modelId && typeof b.remainingFraction === 'number')
        .map(b => ({model: b.modelId, family: family(b.modelId), remaining: b.remainingFraction, resetsAt: toDate(b.resetTime)}));
    return groupSharedQuotas(items);
}

export default {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    glyph: '◆',
    color: '#4285f4',
    icons: ['gemini', 'google-gemini', 'gemini-cli'],
    minInterval: 120,
    experimental: true,
    setup: 'Sign in to the Gemini CLI (`gemini`) with a Google account it supports.',
    cli: {cmd: 'gemini', env: dir => ({HOME: GLib.path_get_dirname(dir)})},
    accounts: {kind: 'folder', hint: 'Folder containing oauth_creds.json', example: '~/.gemini-work/.gemini',
        howto: 'Sign in with HOME=<parent folder> gemini'},

    async fetch(session, account = {}) {
        const dir = expandHome(account.location) || path(HOME, '.gemini');
        const [creds] = await readFirstJson([path(dir, 'oauth_creds.json')]);
        if (!creds?.access_token)
            return {status: 'unavailable', meters: [], message: account.location
                ? `No Gemini CLI login found in ${account.location}.`
                : 'Gemini CLI is not signed in on this computer.'};
        if (creds.expiry_date && creds.expiry_date < Date.now())
            return {status: 'error', code: 'expired', meters: [], message: `Saved Gemini CLI login has expired. ${RENEW}`};

        const headers = {'Authorization': `Bearer ${creds.access_token}`, 'Accept': 'application/json'};
        const load = await http(session, 'POST', `${BASE}:loadCodeAssist`, headers,
            {metadata: {ideType: 'GEMINI_CLI', pluginType: 'GEMINI'}});
        let problem = httpProblem(load, 'Google', RENEW);
        if (problem)
            return problem;
        const proj = load.json?.cloudaicompanionProject;
        const project = typeof proj === 'string' ? proj : proj?.id;
        const plan = load.json?.paidTier?.name || load.json?.currentTier?.name || capitalize(load.json?.currentTier?.id);

        const quota = await http(session, 'POST', `${BASE}:retrieveUserQuota`, headers, project ? {project} : {});
        problem = httpProblem(quota, 'Google', RENEW);
        if (problem)
            return {...problem, plan};
        const meters = parse(quota.json);
        if (!meters.length)
            return {status: 'error', plan, meters, message: 'Google returned no quota buckets.'};
        return {status: 'ok', plan, meters};
    },
};
