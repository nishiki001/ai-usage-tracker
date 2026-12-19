import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PROVIDERS} from './lib/registry.js';
import {getSecret, setSecret, storageKind} from './lib/secrets.js';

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

        const styles = ['each', 'max'];
        const style = new Adw.ComboRow({
            title: 'Top bar shows',
            model: Gtk.StringList.new(['One number per provider', 'Only the highest number']),
            selected: Math.max(0, styles.indexOf(settings.get_string('panel-style'))),
        });
        style.connect('notify::selected', () => settings.set_string('panel-style', styles[style.selected]));
        behaviour.add(style);

        const interval = new Adw.SpinRow({
            title: 'Refresh every (seconds)',
            subtitle: 'Online providers are never checked more often than every 2–5 minutes',
            adjustment: new Gtk.Adjustment({lower: 30, upper: 3600, step_increment: 30, page_increment: 300}),
        });
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(interval);

        const notify = new Adw.SpinRow({
            title: 'Notify at (% used)',
            subtitle: 'Desktop notification when a limit reaches this level. 0 turns it off.',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5, page_increment: 10}),
        });
        settings.bind('notify-threshold', notify, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(notify);
        page.add(behaviour);

        window.add(page);
    }
}
