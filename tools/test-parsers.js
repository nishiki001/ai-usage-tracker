// Offline checks of the response parsers: gjs -m tools/test-parsers.js
import {groupSharedQuotas, headline, windowLabel, toDate} from '../ai-usage-tracker@nishiki001.github.io/lib/common.js';
import {parse as claude} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/claude.js';
import {parse as antigravity, parseAgy} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/antigravity.js';
import {parse as codex, planFromTokens} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/codex.js';
import {parse as copilot} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/copilot.js';
import {parse as geminiCli} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/gemini-cli.js';
import {parse as zai} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/zai.js';
import {parse as muse} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/muse.js';
import {planFromLogin} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/antigravity.js';
import {listAccounts, parseAccounts, displayName, expandHome} from '../ai-usage-tracker@nishiki001.github.io/lib/accounts.js';
import {parseThresholds, thresholdToNotify, windowKey, NotifyState} from '../ai-usage-tracker@nishiki001.github.io/lib/notify.js';
import {parseCredits, parseKey} from '../ai-usage-tracker@nishiki001.github.io/lib/providers/openrouter.js';

let failed = 0;
const eq = (name, a, b) => {
    const ok = JSON.stringify(a) === JSON.stringify(b);
    if (!ok)
        failed++;
    print(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`}`);
};
const NOW = new Date('2029-12-31T23:00:00Z');
const R1 = '2030-01-01T01:00:00Z', R2 = '2030-01-01T05:00:00Z';

// --- common
eq('windowLabel', [18000, 604800, 2592000, 7200].map(windowLabel), ['Session (5h)', 'Weekly', '30-day window', '2h window']);
eq('toDate epoch s/ms/date-only', [toDate(1893456000).toISOString(), toDate(1893456000000).toISOString(), toDate('2030-01-01').toISOString()],
    ['2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z']);
eq('identical quotas merge into "All models"',
    groupSharedQuotas([
        {model: 'Neon (High)', family: 'Neon', remaining: 1, resetsAt: new Date(R1)},
        {model: 'Helium (Low)', family: 'Helium', remaining: 1, resetsAt: new Date(R1)},
    ], NOW).map(m => [m.label, m.used]),
    [['All models', 0]]);
eq('diverging quotas split, busiest first',
    groupSharedQuotas([
        {model: 'Neon (High)', family: 'Neon', remaining: 0.4, resetsAt: new Date(R1)},
        {model: 'Neon (Low)', family: 'Neon', remaining: 0.4, resetsAt: new Date(R1)},
        {model: 'Helium (Low)', family: 'Helium', remaining: 0.4, resetsAt: new Date(R1)},
        {model: 'Opus (Low)', family: 'Opus', remaining: 0.9, resetsAt: new Date(R2)},
    ], NOW).map(m => [m.label, Math.round(m.used)]),
    [['Neon + Helium', 60], ['Opus', 10]]);
eq('pool named after its main family word', groupSharedQuotas([
        {model: 'a', family: 'Gemini Neon', remaining: 0.99, resetsAt: new Date(R1)},
        {model: 'b', family: 'Gemini Carbon', remaining: 0.99, resetsAt: new Date(R1)},
        {model: 'c', family: 'Orchestrator', remaining: 0.99, resetsAt: new Date(R1)},
        {model: 'd', family: 'Claude Opus 5.5', remaining: 1, resetsAt: new Date(R2)},
        {model: 'e', family: 'Claude Sonnet 5.5', remaining: 1, resetsAt: new Date(R2)},
    ], NOW).map(m => m.label), ['Gemini models', 'Claude models']);

// --- claude
const c = claude({
    five_hour: {utilization: 42, resets_at: R1}, seven_day: {utilization: 18.5, resets_at: R2},
    seven_day_opus: {utilization: 60, resets_at: R2}, seven_day_oauth_apps: null,
    extra_usage: {is_enabled: true, utilization: 100},
});
eq('claude labels', c.map(m => m.label), ['Session (5h)', 'Weekly (all models)', 'Weekly (Opus)', 'Extra usage (monthly)']);
eq('claude headline ignores extra usage', headline({status: 'ok', meters: c}), 60);

// --- antigravity
const ag = antigravity({userStatus: {
    userTier: {name: 'Google AI Pro'},
    planStatus: {planInfo: {teamsTier: 'TEAMS_TIER_PRO'}},
    cascadeModelConfigData: {clientModelConfigs: [
        {label: 'Gemini Neon (High)', allowedTiers: ['TEAMS_TIER_PRO'], quotaInfo: {remainingFraction: 0.25, resetTime: R1}},
        {label: 'Gemini Helium (Low)', allowedTiers: ['TEAMS_TIER_PRO'], quotaInfo: {remainingFraction: 0.25, resetTime: R1}},
        {label: 'Gemini Argon (High)', allowedTiers: ['TEAMS_TIER_PRO_ULTIMATE'], quotaInfo: {remainingFraction: 1, resetTime: R1}},
        {label: 'Claude Opus 5.5 (High)', quotaInfo: {remainingFraction: 1, resetTime: '2000-01-01T00:00:00Z'}},
        {label: 'No quota model'},
    ]},
}}, NOW);
eq('ag plan', ag.plan, 'Google AI Pro');
eq('ag: shared pool merged, other-tier model hidden', ag.meters.map(m => [m.label, m.used, m.resetsAt?.toISOString() ?? null]),
    [['Gemini models', 75, '2030-01-01T01:00:00.000Z'], ['Claude Opus 5.5', 0, null]]);

// --- antigravity CLI (agy usage --json)
const agy = parseAgy({status: 'SUCCESS', command: {data: {groups: [
    {name: 'Gemini Models', description: 'Models within this group: Gemini Neon, Gemini Carbon', buckets: [
        {id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9, reset_time: R2},
        {id: 'gemini-5h', window: '5h', remaining_fraction: 0.4, reset_time: R1},
    ]},
    {name: 'Claude and GPT models', buckets: [
        {id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z'},
    ]},
]}}}, NOW);
eq('agy: groups, 5-hour before weekly, epoch reset dropped', agy.map(m => [m.key, m.label, Math.round(m.used), m.resetsAt?.toISOString() ?? null]), [
    ['gemini-5h', 'Gemini · 5-hour', 60, '2030-01-01T01:00:00.000Z'],
    ['gemini-weekly', 'Gemini · Weekly', 10, '2030-01-01T05:00:00.000Z'],
    ['3p-5h', 'Claude & GPT · 5-hour', 0, null],
]);
eq('agy: no model list clutter', agy.every(m => m.detail === undefined), true);

// --- codex
const cx = codex({plan_type: 'plus', rate_limit: {
    primary_window: {used_percent: 12, limit_window_seconds: 18000, reset_at: 1893456000},
    secondary_window: {used_percent: 40, limit_window_seconds: 604800, reset_after_seconds: 3600},
}});
eq('codex', [cx.plan, ...cx.meters.map(m => [m.label, m.used])], ['Plus', ['Session (5h)', 12], ['Weekly', 40]]);

const fakeJwt = claims => `x.${imports.gi.GLib.base64_encode(new TextEncoder().encode(JSON.stringify(claims))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.y`;
eq('codex plan from login token', planFromTokens({id_token: fakeJwt({'https://api.openai.com/auth': {chatgpt_plan_type: 'pro'}})}), 'Pro');
eq('codex plan missing from token', planFromTokens({id_token: fakeJwt({sub: 'x'})}), undefined);

// --- copilot
const cp = copilot({copilot_plan: 'individual', quota_reset_date: '2030-02-01', quota_snapshots: {
    premium_interactions: {entitlement: 300, remaining: 240, percent_remaining: 80, unlimited: false},
    chat: {unlimited: true}, completions: {unlimited: true},
}});
eq('copilot', [cp.plan, cp.unlimited, ...cp.meters.map(m => [m.label, m.used, m.detail, m.resetsAt.toISOString()])],
    ['Individual', 2, ['Premium requests', 20, '60 of 300 used', '2030-02-01T00:00:00.000Z']]);

// --- gemini cli
eq('gemini-cli merges _vertex twin', geminiCli({buckets: [
    {modelId: 'gemini-2.5-pro', remainingFraction: 0.5, resetTime: '2099-01-01T00:00:00Z'},
    {modelId: 'gemini-2.5-pro_vertex', remainingFraction: 0.5, resetTime: '2099-01-01T00:00:00Z'},
]}).map(m => [m.label, m.used]), [['All models', 50]]);

// --- z.ai
const z = zai({data: {planName: 'GLM Coding Pro', limits: [{type: 'TOKENS_LIMIT', percentage: 33, nextResetTime: 1893456000000}]}});
eq('zai', [z.plan, ...z.meters.map(m => [m.label, m.used])], ['GLM Coding Pro', ['Prompts / tokens', 33]]);

// --- openrouter
eq('openrouter credits', parseCredits({data: {total_credits: 10, total_usage: 2.5}}),
    {key: 'credits', label: 'Credits', used: 25, detail: '$2.50 of $10.00 used · $7.50 left'});
eq('openrouter key without limit', parseKey({data: {limit: null, usage: 3}}), null);

// --- muse
{
    const r = muse({is_subs_active: true, subs_tier_name: 'Muse Pro', subs_usage: {
        window: {used_percent: 12.5, window_duration_mins: 300, resets_at: 1798000000},
        weekly: {used_percent: 40, resets_at: '2026-12-27T00:00:00Z'}}});
    eq('muse: plan and windows', [r.plan, r.meters.map(m => [m.label, m.used])], ['Muse Pro', [['Session (5h)', 12.5], ['Weekly', 40]]]);
    eq('muse: epoch-seconds reset', r.meters[0].resetsAt.getTime(), 1798000000000);
    eq('muse: pay as you go', [muse({is_subs_active: false, subs_tier_name: null}).payg, muse({is_subs_active: false}).meters.length], [true, 0]);
}
eq('agy plan from login', [planFromLogin({user_tier: 'Google AI Ultra'}), planFromLogin({token: {}})], ['Google AI Ultra', undefined]);

// --- accounts
{
    const P = [{id: 'claude', accounts: {kind: 'folder'}}, {id: 'antigravity', accounts: null}, {id: 'zai', accounts: {kind: 'key'}}];
    const json = JSON.stringify([
        {id: 'claude', provider: 'claude', label: 'Main'},
        {id: 'claude-ab12', provider: 'claude', label: 'Work', location: '~/.claude-work'},
        {id: 'antigravity-x', provider: 'antigravity', label: 'Second'},   // not supported: ignored
        {id: 'zai-k1', provider: 'zai', label: 'Team'},
    ]);
    eq('accounts: default first, labels, extras; unsupported extras ignored',
        listAccounts(P, json).map(a => [a.id, a.label, a.isDefault]),
        [['claude', 'Main', true], ['claude-ab12', 'Work', false], ['antigravity', '', true], ['zai', '', true], ['zai-k1', 'Team', false]]);
    eq('accounts: disabled tool drops all its accounts', listAccounts(P, json, ['claude']).map(a => a.id), ['antigravity', 'zai', 'zai-k1']);
    eq('accounts: bad JSON is ignored', parseAccounts('{nope'), []);
    eq('accounts: display name', [displayName('Claude', ''), displayName('Claude', 'Work')], ['Claude', 'Claude · Work']);
    eq('accounts: ~ expands', expandHome('~/.claude-work'), `${imports.gi.GLib.get_home_dir()}/.claude-work`);
}

// --- notifications
const T = [50, 70, 80, 90];
eq('parseThresholds', parseThresholds(' 90, 50;70 80 80 0 150'), T);
eq('below first step', thresholdToNotify(49, T, 0), null);
eq('first step', thresholdToNotify(55, T, 0), 50);
eq('jump past several steps gives one alert', thresholdToNotify(85, T, 0), 80);
eq('no repeat for same step', thresholdToNotify(75, T, 70), null);
eq('next step after earlier one', thresholdToNotify(91, T, 70), 90);
eq('new window means new key',
    windowKey('claude', {key: 'five_hour', resetsAt: new Date(R1)}) !== windowKey('claude', {key: 'five_hour', resetsAt: new Date(R2)}), true);
{
    const f = `${imports.gi.GLib.get_tmp_dir()}/aiu-test-${Date.now()}.json`;
    const future = new Date(Date.now() + 3600e3), past = new Date(Date.now() - 1000);
    const st = new NotifyState(f);
    st.set('a', 70, future);
    st.set('old', 90, past);
    const st2 = new NotifyState(f);
    eq('alert state persists across restarts', st2.get('a'), 70);
    eq('expired windows are pruned', st2.get('old'), 0);
    imports.gi.GLib.unlink(f);
}

if (failed) {
    print(`\n${failed} failed`);
    imports.system.exit(1);
}
print('\nall passed');
