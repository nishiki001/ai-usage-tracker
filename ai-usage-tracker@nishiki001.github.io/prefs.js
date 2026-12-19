import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PROVIDERS} from './lib/registry.js';
import {parseAccounts, newAccountId} from './lib/accounts.js';
import {getSecret, setSecret, storageKind} from './lib/secrets.js';
import {parseThresholds} from './lib/notify.js';

export default class AiUsageTrackerPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        // --- Tools and accounts -------------------------------------------
        const tools = new Adw.PreferencesGroup({
            title: 'Tools and accounts',
            description: 'Tools that aren\'t set up on this computer are hidden automatically. ' +
                'Expand a tool to label its account or add more accounts. Logins are only read, never changed.',
        });
        storageKind().then(kind => {
            if (kind !== 'keyring') {
                tools.description += '\n\nAPI keys are stored in ~/.config/ai-usage-tracker/secrets.json, readable only by you. ' +
                    'Install libsecret\'s GObject bindings (e.g. gir1.2-secret-1) to keep them in the GNOME keyring instead.';
            }
        });
        for (const p of PROVIDERS)
            tools.add(this._toolRow(settings, p));
        page.add(tools);

        // --- Behaviour -------------------------------------------------------
        const behaviour = new Adw.PreferencesGroup({title: 'Behaviour'});

        const styles = ['cycle', 'single', 'each'];
        const style = new Adw.ComboRow({
            title: 'Top bar shows',
            model: Gtk.StringList.new([
                'Each tool in turn (flips between them)',
                'One icon: the limit closest to running out',
                'All tools side by side',
            ]),
            selected: Math.max(0, styles.indexOf(settings.get_string('panel-style'))),
        });
        behaviour.add(style);

        const cycle = new Adw.SpinRow({
            title: 'Flip to the next tool every (seconds)',
            adjustment: new Gtk.Adjustment({lower: 2, upper: 60, step_increment: 1, page_increment: 5}),
        });
        settings.bind('cycle-interval', cycle, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(cycle);

        const syncStyle = () => {
            cycle.sensitive = styles[style.selected] === 'cycle';
        };
        style.connect('notify::selected', () => {
            settings.set_string('panel-style', styles[style.selected]);
            syncStyle();
        });
        syncStyle();

        const remaining = new Adw.SwitchRow({
            title: 'Show usage left instead of used',
            subtitle: 'Off (default) shows "% used", the same as Claude and the other tools',
        });
        settings.bind('show-remaining', remaining, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(remaining);

        const interval = new Adw.SpinRow({
            title: 'Refresh every (seconds)',
            subtitle: 'Online providers are never checked more often than every 2–5 minutes',
            adjustment: new Gtk.Adjustment({lower: 30, upper: 3600, step_increment: 30, page_increment: 300}),
        });
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(interval);

        const current = () => [...settings.get_value('notify-thresholds').deepUnpack()].join(', ');
        const notify = new Adw.EntryRow({
            title: 'Notify at (% used, e.g. 50, 70, 80, 90; empty turns alerts off)',
            text: current(),
            show_apply_button: true,
        });
        notify.connect('apply', () => {
            settings.set_value('notify-thresholds', new GLib.Variant('ai', parseThresholds(notify.text)));
            notify.text = current();
        });
        behaviour.add(notify);
        page.add(behaviour);

        window.add(page);
    }

    // One expandable row per tool: on/off switch, account labels, extra accounts.
    _toolRow(settings, p) {
        const row = new Adw.ExpanderRow({
            title: `${p.name}${p.experimental ? '  (experimental)' : ''}`,
            show_enable_switch: true,
            enable_expansion: !settings.get_strv('disabled-providers').includes(p.id),
        });
        row.connect('notify::enable-expansion', () => {
            const off = new Set(settings.get_strv('disabled-providers'));
            if (row.enable_expansion)
                off.delete(p.id);
            else
                off.add(p.id);
            settings.set_strv('disabled-providers', [...off]);
        });

        const load = () => parseAccounts(settings.get_string('accounts'));
        const save = list => settings.set_string('accounts', JSON.stringify(list));
        const update = (id, patch) => {
            const list = load();
            let e = list.find(x => x.id === id);
            if (!e) {
                e = {id, provider: p.id, label: '', location: ''};
                list.push(e);
            }
            Object.assign(e, patch);
            // A default account entry with no label carries no information.
            save(list.filter(x => !(x.id === x.provider && !x.label)));
        };
        const keyRow = (id, title) => {
            const r = new Adw.PasswordEntryRow({title, show_apply_button: true});
            getSecret(id).then(v => {
                if (v)
                    r.text = v;
            }).catch(() => {});
            r.connect('apply', () => setSecret(id, r.text.trim())
                .catch(e => console.error(`AI Usage Tracker: saving key failed: ${e}`)));
            return r;
        };

        let children = [];
        const add = child => {
            row.add_row(child);
            children.push(child);
        };
        const rebuild = () => {
            for (const c of children)
                row.remove(c);
            children = [];
            const extras = load().filter(x => x.provider === p.id && x.id !== p.id);
            const multi = !!p.accounts?.kind;
            row.subtitle = extras.length ? `${extras.length + 1} accounts` : p.setup;

            // Default account
            const own = load().find(x => x.id === p.id);
            const label = new Adw.EntryRow({
                title: multi ? 'Label for the default account (optional, e.g. Main)' : 'Label (optional)',
                text: own?.label ?? '', show_apply_button: true,
            });
            label.connect('apply', () => update(p.id, {label: label.text.trim()}));
            add(label);
            if (p.apiKey)
                add(keyRow(p.id, `API key (${p.apiKey.hint})`));

            // Extra accounts
            extras.forEach((e, i) => {
                const head = new Adw.ActionRow({
                    title: `Account ${i + 2}`,
                    subtitle: p.accounts.howto ?? '',
                    css_classes: ['property'],
                });
                const remove = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
                    tooltip_text: 'Remove this account', css_classes: ['flat', 'destructive-action']});
                remove.connect('clicked', () => {
                    save(load().filter(x => x.id !== e.id));
                    if (p.accounts.kind === 'key')
                        setSecret(e.id, '').catch(() => {});
                    rebuild();
                });
                head.add_suffix(remove);
                add(head);

                const elabel = new Adw.EntryRow({title: 'Label (e.g. Work, Personal)', text: e.label ?? '', show_apply_button: true});
                elabel.connect('apply', () => update(e.id, {label: elabel.text.trim()}));
                add(elabel);

                if (p.accounts.kind === 'key') {
                    add(keyRow(e.id, 'API key'));
                } else {
                    const loc = new Adw.EntryRow({
                        title: `${p.accounts.hint}${p.accounts.example ? ` (e.g. ${p.accounts.example})` : ''}`,
                        text: e.location ?? '', show_apply_button: true,
                    });
                    loc.connect('apply', () => update(e.id, {location: loc.text.trim()}));
                    add(loc);
                }
            });

            if (multi) {
                const more = new Adw.ButtonRow({title: 'Add another account', start_icon_name: 'list-add-symbolic'});
                more.connect('activated', () => {
                    const list = load();
                    list.push({id: newAccountId(p.id), provider: p.id, label: '', location: ''});
                    save(list);
                    rebuild();
                });
                add(more);
            } else {
                add(new Adw.ActionRow({
                    title: 'One account per computer',
                    subtitle: 'Antigravity keeps its login in the system keyring, so only the signed-in account can be tracked.',
                }));
            }
        };
        rebuild();
        return row;
    }
}
