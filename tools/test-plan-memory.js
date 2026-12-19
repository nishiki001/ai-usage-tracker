// Plan-name memory: run with a throwaway cache dir, e.g.
//   XDG_CACHE_HOME=$(mktemp -d) gjs -m tools/test-plan-memory.js
import {fetchProvider} from '../ai-usage-tracker@nishiki001.github.io/lib/registry.js';

const fake = (plan, status = 'ok') => ({id: 'fake', name: 'Fake', fetch: async () => ({status, plan, meters: []})});
const results = [
    ['fresh plan is shown', (await fetchProvider(fake('Google AI Pro'), null)).plan, 'Google AI Pro'],
    ['missing plan filled from memory', (await fetchProvider(fake(undefined), null)).plan, 'Google AI Pro'],
    ['new plan replaces memory', (await fetchProvider(fake('Google AI Ultra'), null)).plan, 'Google AI Ultra'],
    ['memory updated', (await fetchProvider(fake(undefined), null)).plan, 'Google AI Ultra'],
    ['not filled for tools that are not set up', (await fetchProvider(fake(undefined, 'unavailable'), null)).plan, undefined],
];
let failed = 0;
for (const [name, got, want] of results) {
    const ok = got === want;
    failed += ok ? 0 : 1;
    print(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${got} want ${want}`}`);
}
if (failed)
    imports.system.exit(1);
print('all passed');
