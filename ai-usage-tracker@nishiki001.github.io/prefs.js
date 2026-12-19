import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PROVIDERS} from './lib/registry.js';
import {getSecret, setSecret, storageKind} from './lib/secrets.js';
import {parseThresholds} from './lib/notify.js';

export default class AiUsageTrackerPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        // --- Providers -------------------------------------------------------
        const providers = new Adw.PreferencesGroup({
            title: 'Providers',
            description: 'Tools that aren\'t set up on this computer are hidden from the top bar automatically. ' +
                'Logins are only read, never changed.',
        });
        for (const p of PROVIDERS) {
            const row = new Adw.SwitchRow({
                title: `${p.glyph}  ${p.name}${p.experimental ? '  (experimental)' : ''}`,
                subtitle: p.setup,
                active: !settings.get_strv('disabled-providers').includes(p.id),
            });
            row.connect('notify::active', () => {
                const off = new Set(settings.get_strv('disabled-providers'));
                if (row.active)
                    off.delete(p.id);
                else
                    off.add(p.id);
                settings.set_strv('disabled-providers', [...off]);
            });
            providers.add(row);
        }
        page.add(providers);

        // --- API keys --------------------------------------------------------
        const keys = new Adw.PreferencesGroup({title: 'API keys'});
        storageKind().then(kind => {
            keys.description = kind === 'keyring'
                ? 'Stored in your GNOME keyring.'
                : 'Stored in ~/.config/ai-usage-tracker/secrets.json, readable only by you. ' +
                  'Install libsecret\'s GObject bindings (e.g. gir1.2-secret-1) to use the GNOME keyring instead.';
        });
        for (const p of PROVIDERS.filter(x => x.apiKey)) {
            const row = new Adw.PasswordEntryRow({title: `${p.name}: ${p.apiKey.hint}`, show_apply_button: true});
            getSecret(p.id).then(v => {
                if (v)
                    row.text = v;
            }).catch(() => {});
            row.connect('apply', () => {
                setSecret(p.id, row.text.trim()).catch(e => console.error(`AI Usage Tracker: saving key failed: ${e}`));
            });
            keys.add(row);
        }
        page.add(keys);

        // --- Behaviour -------------------------------------------------------
        const behaviour = new Adw.PreferencesGroup({title: 'Behaviour'});

        const styles = ['single', 'each'];
        const style = new Adw.ComboRow({
            title: 'Top bar shows',
            subtitle: 'The single number is the limit closest to running out',
            model: Gtk.StringList.new(['One icon and number', 'One number per tool']),
            selected: Math.max(0, styles.indexOf(settings.get_string('panel-style'))),
        });
        style.connect('notify::selected', () => settings.set_string('panel-style', styles[style.selected]));
        behaviour.add(style);

        const remaining = new Adw.SwitchRow({
            title: 'Show usage left',
            subtitle: 'Off shows how much is used instead',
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
}
