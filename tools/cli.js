// Live fetch from every provider, printed to the terminal: gjs -m tools/cli.js [provider-id ...]
import {makeSession, formatReset, headline} from '../ai-usage-tracker@nishiki001.github.io/lib/common.js';
import {PROVIDERS, fetchProvider} from '../ai-usage-tracker@nishiki001.github.io/lib/registry.js';

const wanted = ARGV.length ? PROVIDERS.filter(p => ARGV.includes(p.id)) : PROVIDERS;
const session = makeSession();
const results = await Promise.all(wanted.map(p => fetchProvider(p, session)));
for (const r of results) {
    const h = headline(r);
    print(`\n== ${r.name}${r.plan ? ` (${r.plan})` : ''}: ${r.status}${h !== null ? `  panel=${Math.round(h)}%` : ''}`);
    if (r.message)
        print(`   ${r.message}`);
    for (const m of r.meters) {
        const sub = [m.detail, formatReset(m.resetsAt)].filter(Boolean).join(' · ');
        print(`   ${m.label.padEnd(26)} ${m.used.toFixed(0).padStart(3)}% used  ${sub}`);
    }
}
