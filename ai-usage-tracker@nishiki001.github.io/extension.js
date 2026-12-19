// AI Usage Tracker: GNOME top-bar indicator for AI subscription usage limits
// (Claude, Antigravity, Codex, Copilot, Gemini CLI, Z.AI, OpenRouter).

import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {makeSession, formatReset, headline, findProgram} from './lib/common.js';
import {expandHome} from './lib/accounts.js';
import {PROVIDERS, getProvider, fetchProvider} from './lib/registry.js';
import {listAccounts, displayName} from './lib/accounts.js';
import {NotifyState, thresholdToNotify, windowKey} from './lib/notify.js';

const MENU_WIDTH = 320; // content width of the dropdown, in pixels
const LABEL_W = 92;     // meter name column
const PCT_W = 38;       // "100%" column
const RESET_W = 56;     // "6d 23h" column
const GAP = 8;
const BAR_W = MENU_WIDTH - LABEL_W - PCT_W - RESET_W - 3 * GAP;
const FLIP_MS = 170; // each half of the card-flip between tools

// A provider's logo, looked up in this order (no vendor artwork is shipped):
//   1. its installed desktop app's icon (the real logo),
//   2. an icon with its name in the user's icon theme (Papirus etc. have many),
//   3. a user-supplied file: ~/.local/share/ai-usage-tracker/icons/<id>.svg|png,
//   4. a bundled symbolic logo (icons/providers/, from Simple Icons, CC0) for
//      tools whose logos themes rarely include (Copilot, Z.AI, OpenRouter),
// else null, and the coloured glyph is shown instead.
const USER_ICON_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'ai-usage-tracker', 'icons']);

function providerLogo(provider, extDir) {
    const sys = Shell.AppSystem.get_default();
    for (const id of provider.apps?.ids ?? []) {
        const icon = sys.lookup_app(id)?.get_icon();
        if (icon)
            return icon;
    }
    if (provider.apps?.name) {
        const info = sys.get_installed().find(a => {
            try {
                return provider.apps.name.test(a.get_name()) && a.get_icon();
            } catch (_e) {
                return false;
            }
        });
        if (info)
            return info.get_icon();
    }
    const theme = new St.IconTheme();
    for (const name of provider.icons ?? []) {
        if (theme.has_icon(name))
            return new Gio.ThemedIcon({name});
    }
    for (const ext of ['svg', 'png']) {
        const file = GLib.build_filenamev([USER_ICON_DIR, `${provider.id}.${ext}`]);
        if (GLib.file_test(file, GLib.FileTest.EXISTS))
            return Gio.icon_new_for_string(file);
    }
    const bundled = GLib.build_filenamev([extDir, 'icons', 'providers', `${provider.id}-symbolic.svg`]);
    if (GLib.file_test(bundled, GLib.FileTest.EXISTS))
        return Gio.icon_new_for_string(bundled);
    return null;
}

function levelClass(pct) {
    if (pct === null || pct === undefined)
        return 'aiu-level-none';
    if (pct >= 90)
        return 'aiu-level-crit';
    if (pct >= 70)
        return 'aiu-level-warn';
    return 'aiu-level-ok';
}

// "4h 15m", "6d 23h", "12m" (for the compact menu)
function shortReset(date) {
    const r = formatReset(date);
    return r.startsWith('resets in ') ? r.slice('resets in '.length) : r;
}

function ago(date) {
    if (!date)
        return 'never';
    const s = Math.round((Date.now() - date) / 1000);
    if (s < 60)
        return 'just now';
    if (s < 3600)
        return `${Math.floor(s / 60)}m ago`;
    return `${Math.floor(s / 3600)}h ago`;
}

// Where an even pace would put usage now: the share of the window gone by.
// Null when the window's length or reset time is unknown.
function paceFraction(meter, now = Date.now()) {
    let len = meter.windowMs;
    if (!len) {
        const k = `${meter.key} ${meter.label}`.toLowerCase();
        len = /five_hour|\b5h\b|session/.test(k) ? 5 * 3600e3
            : /seven_day|weekly|7-day/.test(k) ? 7 * 86400e3
                : /daily|\bday\b/.test(k) ? 86400e3 : null;
    }
    if (!len || !meter.resetsAt)
        return null;
    const left = meter.resetsAt - now;
    if (left <= 0 || left > len)
        return null;
    return 1 - left / len;
}

const fixed = (text, width, cls, align = Clutter.ActorAlign.START) => {
    const l = new St.Label({text, width, style_class: cls, y_align: Clutter.ActorAlign.CENTER});
    l.clutter_text.x_align = align === Clutter.ActorAlign.END ? 2 /* Pango.Alignment.RIGHT */ : 0;
    l.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
    return l;
};

// One limit on one line: "Weekly  [====|-----]  34%  4d 23h".
// The tick marks where usage would be at an even pace through the window.
const MeterItem = GObject.registerClass(
class MeterItem extends PopupMenu.PopupBaseMenuItem {
    _init(meter, showLeft) {
        super._init({reactive: false, can_focus: false, style_class: 'aiu-meter-item'});
        const shown = showLeft ? 100 - meter.used : meter.used;
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, width: MENU_WIDTH});
        const row = new St.BoxLayout({style_class: 'aiu-meter-row', width: MENU_WIDTH});

        row.add_child(fixed(meter.label, LABEL_W, 'aiu-meter-label'));

        const track = new St.Widget({style_class: 'aiu-bar-track', width: BAR_W, y_align: Clutter.ActorAlign.CENTER});
        track.add_child(new St.Widget({
            style_class: `aiu-bar-fill ${levelClass(meter.used)}`,
            width: Math.max(shown > 0 ? 3 : 0, Math.round(BAR_W * shown / 100)),
        }));
        const pace = paceFraction(meter);
        if (pace !== null) {
            const at = showLeft ? 1 - pace : pace;
            const ahead = meter.used > pace * 100 + 5; // burning faster than the window allows
            track.add_child(new St.Widget({
                style_class: `aiu-pace${ahead ? ' aiu-pace-ahead' : ''}`,
                x: Math.min(BAR_W - 2, Math.max(0, Math.round(BAR_W * at) - 1)),
                y: -3,
            }));
        }
        row.add_child(new St.Bin({child: track, y_align: Clutter.ActorAlign.CENTER, style_class: 'aiu-bar-bin'}));

        row.add_child(fixed(`${Math.round(shown)}%`, PCT_W, `aiu-meter-pct ${levelClass(meter.used)}`, Clutter.ActorAlign.END));
        row.add_child(fixed(shortReset(meter.resetsAt), RESET_W, 'aiu-meter-reset', Clutter.ActorAlign.END));
        box.add_child(row);

        if (meter.detail) {
            const detail = new St.Label({text: meter.detail, style_class: 'aiu-meter-sub', width: MENU_WIDTH});
            detail.clutter_text.ellipsize = 3;
            box.add_child(detail);
        }
        this.add_child(box);
    }
});

// A terminal to run a tool's CLI in: the desktop's default, then common ones.
const TERMINALS = [
    ['xdg-terminal-exec'], ['ptyxis', '--'], ['kgx', '--'], ['gnome-terminal', '--'], ['kitty'],
    ['ghostty', '-e'], ['alacritty', '-e'], ['foot'], ['wezterm', 'start', '--'], ['konsole', '-e'], ['xterm', '-e'],
];

function terminalArgv() {
    for (const [cmd, ...rest] of TERMINALS) {
        const found = GLib.find_program_in_path(cmd);
        if (found)
            return [found, ...rest];
    }
    return null;
}

/** argv that opens a terminal running the tool's CLI as this account, or null. */
function cliArgv(p) {
    const cli = p.provider?.cli;
    const bin = cli && findProgram(cli.cmd);
    const term = bin && terminalArgv();
    if (!term)
        return null;
    const loc = p.account?.location ? expandHome(p.account.location) : '';
    const env = loc && cli.env ? cli.env(loc) : {};
    // Through env(1): single-instance terminals ignore the caller's environment.
    return [...term, 'env', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), bin];
}

function iconButton(iconName, tooltip, onClick) {
    const button = new St.Button({
        style_class: 'aiu-icon-button', can_focus: true, accessible_name: tooltip,
        child: new St.Icon({icon_name: iconName, style_class: 'aiu-icon-button-icon'}),
        y_align: Clutter.ActorAlign.CENTER,
    });
    button.connect('clicked', onClick);
    return button;
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, 'AI Usage Tracker');
        this._ext = ext;
        this._settings = ext.getSettings();
        this._session = makeSession();
        this._results = new Map();   // id -> latest result shown
        this._lastFetch = new Map(); // id -> ms timestamp of last attempt
        this._notified = new Set();  // "provider:meter:resetsAt" already alerted
        this._busy = false;
        this._notifyState = new NotifyState();
        this._gicon = Gio.icon_new_for_string(`${ext.path}/icons/ai-usage-symbolic.svg`);
        this._logos = new Map(PROVIDERS.map(p => [p.id, providerLogo(p, ext.path)]));
        this._cycleId = null; // account currently shown in "cycle" mode

        this._panelBox = new St.BoxLayout({style_class: 'panel-status-menu-box aiu-panel'});
        this.add_child(this._panelBox);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._rebuildMenu();
                this.refresh(false);
            }
        });

        this._settingsIds = ['disabled-providers', 'accounts', 'panel-style', 'show-remaining', 'refresh-interval', 'cycle-interval']
            .map(k => this._settings.connect(`changed::${k}`, () => {
                this._restartTimer();
                this._redraw();
                this.refresh(true);
            }));

        // The menu must never be empty: PopupMenu refuses to open an empty one.
        this._redraw();
        this._restartTimer();
        this.refresh(true);
    }

    // Every account to track. Each entry: {id (account id), provider (module),
    // account, name, label, glyph, color, minInterval}.
    _enabled() {
        const accounts = listAccounts(PROVIDERS, this._settings.get_string('accounts'),
            this._settings.get_strv('disabled-providers'));
        return accounts.map(account => {
            const provider = getProvider(account.provider);
            return {
                id: account.id, provider, account, label: account.label,
                name: provider.name, glyph: provider.glyph, color: provider.color, minInterval: provider.minInterval,
            };
        });
    }

    // Enabled accounts that are actually set up on this computer.
    _visible() {
        return this._enabled().filter(p => {
            const r = this._results.get(p.id);
            return r && r.status !== 'unavailable';
        });
    }

    _restartTimer() {
        if (this._cycleTimerId)
            GLib.source_remove(this._cycleTimerId);
        this._cycleTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            Math.max(2, this._settings.get_int('cycle-interval')), () => {
                this._cycleNext();
                return GLib.SOURCE_CONTINUE;
            });
        if (this._timerId)
            GLib.source_remove(this._timerId);
        const interval = Math.max(30, this._settings.get_int('refresh-interval'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this.refresh(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    refresh(force) {
        this._refresh(force).catch(e => console.error(`AI Usage Tracker: refresh failed: ${e}\n${e.stack}`));
    }

    async _refresh(force) {
        if (this._busy)
            return;
        this._busy = true;
        try {
            const now = Date.now();
            await Promise.all(this._enabled().map(async p => {
                const last = this._lastFetch.get(p.id);
                if (!force && last && (now - last) / 1000 < (p.minInterval ?? 0))
                    return;
                this._lastFetch.set(p.id, now);
                this._store(p.id, await fetchProvider(p.provider, this._session, p.account));
            }));
        } finally {
            this._busy = false;
        }
        if (!this._destroyed) {
            this._redraw();
            this._maybeNotify();
        }
    }

    _store(id, res) {
        const prev = this._results.get(id);
        // On a temporary failure, keep showing the last good numbers.
        if (res.status === 'error' && res.code !== 'expired' && prev?.meters?.length) {
            this._results.set(id, {...prev, stale: true, message: res.message});
            return;
        }
        this._results.set(id, res);
    }

    _redraw() {
        this._renderPanel();
        this._rebuildMenu();
    }

    _showLeft() {
        return this._settings.get_boolean('show-remaining');
    }

    // pct = percentage *used*; shown as used or left depending on settings.
    _pctLabel(pct, stale) {
        const shown = pct === null ? null : this._showLeft() ? 100 - pct : pct;
        const label = new St.Label({
            text: shown === null ? '–' : `${Math.round(shown)}%`,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: `aiu-panel-pct ${levelClass(pct)}${stale ? ' aiu-stale' : ''}`,
        });
        label.clutter_text.ellipsize = 0; // never squeeze to "…"
        return label;
    }

    // Logo for a provider: its app icon, or its coloured glyph as a fallback.
    _logo(p, size = null) {
        const gicon = this._logos.get(p.provider?.id ?? p.id);
        if (gicon) {
            return new St.Icon({
                gicon, y_align: Clutter.ActorAlign.CENTER,
                style_class: size ? 'aiu-logo' : 'system-status-icon aiu-logo',
                ...(size ? {icon_size: size} : {}),
            });
        }
        return new St.Label({
            text: p.glyph, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'aiu-glyph', style: `color: ${p.color};`,
        });
    }

    _providerItem(p) {
        const res = this._results.get(p.id);
        const item = new St.BoxLayout({style_class: 'aiu-panel-item'});
        item.add_child(this._logo(p));
        if (p.label) { // tells two accounts of the same tool apart
            const l = new St.Label({text: p.label, y_align: Clutter.ActorAlign.CENTER, style_class: 'aiu-panel-label'});
            l.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE: never squeeze to "…"
            item.add_child(l);
        }
        item.add_child(this._pctLabel(headline(res), res?.stale));
        return item;
    }

    _renderPanel() {
        this._panelBox.destroy_all_children();
        this._cycleSlot = null;
        const visible = this._visible();
        const style = this._settings.get_string('panel-style');

        if (style === 'each' && visible.length) {
            for (const p of visible)
                this._panelBox.add_child(this._providerItem(p));
            return;
        }

        if (style === 'cycle' && visible.length) {
            // One slot that flips between tools; see _cycleNext().
            let cur = visible.find(p => p.id === this._cycleId);
            if (!cur) {
                cur = visible[0];
                this._cycleId = cur.id;
            }
            this._cycleSlot = new St.Bin({child: this._providerItem(cur), y_align: Clutter.ActorAlign.CENTER});
            this._cycleSlot.set_pivot_point(0.5, 0.5);
            this._panelBox.add_child(this._cycleSlot);
            return;
        }

        // Single item: icon + the limit closest to running out, across all tools.
        this._panelBox.add_child(new St.Icon({gicon: this._gicon, style_class: 'system-status-icon aiu-icon'}));
        const pcts = visible.map(p => headline(this._results.get(p.id))).filter(v => v !== null);
        if (visible.length)
            this._panelBox.add_child(this._pctLabel(pcts.length ? Math.max(...pcts) : null, false));
    }

    // Flip the cycling slot over to the next connected tool.
    _cycleNext() {
        const slot = this._cycleSlot;
        if (!slot || this._flipping)
            return;
        const visible = this._visible();
        if (visible.length < 2)
            return;
        const i = visible.findIndex(p => p.id === this._cycleId);
        const next = visible[(i + 1) % visible.length];
        this._flipping = true;
        slot.ease({
            scale_y: 0,
            duration: FLIP_MS,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                if (this._destroyed || slot !== this._cycleSlot) {
                    this._flipping = false;
                    return;
                }
                this._cycleId = next.id;
                slot.child = this._providerItem(next);
                slot.ease({
                    scale_y: 1,
                    duration: FLIP_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: () => {
                        this._flipping = false;
                    },
                });
            },
        });
    }

    _rebuildMenu() {
        this.menu.removeAll();
        const visible = this._visible();

        // Title row: gauge, "AI Usage", when it was updated; refresh and settings.
        const top = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'aiu-top-item'});
        const tbox = new St.BoxLayout({style_class: 'aiu-top-box', width: MENU_WIDTH});
        tbox.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(GLib.build_filenamev([this._ext.path, 'icons', 'ai-usage-symbolic.svg'])),
            style_class: 'aiu-top-icon', y_align: Clutter.ActorAlign.CENTER,
        }));
        const titles = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        titles.add_child(new St.Label({text: 'AI Usage', style_class: 'aiu-title'}));
        const times = visible.map(p => this._results.get(p.id)?.fetchedAt).filter(Boolean);
        titles.add_child(new St.Label({
            text: times.length ? `Updated ${ago(new Date(Math.min(...times)))}` : 'Checking…',
            style_class: 'aiu-subtitle',
        }));
        tbox.add_child(titles);
        tbox.add_child(iconButton('view-refresh-symbolic', 'Refresh now', () => this.refresh(true)));
        tbox.add_child(iconButton('emblem-system-symbolic', 'Settings', () => {
            this.menu.close();
            this._ext.openPreferences();
        }));
        top.add_child(tbox);
        this.menu.addMenuItem(top);

        for (const p of visible) {
            const res = this._results.get(p.id);

            // Account row: logo, name, "Label · Plan", button to open its CLI.
            const header = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'aiu-header-item'});
            const hbox = new St.BoxLayout({style_class: 'aiu-header-box', width: MENU_WIDTH});
            hbox.add_child(this._logo(p, 16));
            hbox.add_child(new St.Label({text: p.name, y_align: Clutter.ActorAlign.CENTER, style_class: 'aiu-header'}));
            const meta = [p.label, res?.plan].filter(Boolean).join(' · ');
            const metaLabel = new St.Label({text: meta, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'aiu-header-meta'});
            metaLabel.clutter_text.ellipsize = 3;
            hbox.add_child(metaLabel);
            const argv = cliArgv(p);
            if (argv) {
                hbox.add_child(iconButton('utilities-terminal-symbolic', `Open ${p.provider.cli.cmd}`, () => {
                    this.menu.close();
                    try {
                        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
                    } catch (e) {
                        Main.notifyError('AI Usage Tracker', `Could not open a terminal: ${e.message}`);
                    }
                }));
            }
            header.add_child(hbox);
            this.menu.addMenuItem(header);

            let group;
            for (const m of res.meters) {
                if (m.group && m.group !== group)
                    this._addNote(m.group.toUpperCase(), 'aiu-group');
                group = m.group;
                this.menu.addMenuItem(new MeterItem(m, this._showLeft()));
            }
            if (res.message)
                this._addNote(res.stale ? `Last known values. ${res.message}` : res.message);
        }

        if (!visible.length) {
            this._addNote(this._results.size
                ? 'None of the supported AI tools are set up on this computer. See Settings for what each one needs.'
                : 'Loading…');
        }
    }

    _addNote(text, cls = 'aiu-note') {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'aiu-note-item'});
        const label = new St.Label({text, style_class: cls, width: MENU_WIDTH});
        label.clutter_text.line_wrap = true;
        item.add_child(label);
        this.menu.addMenuItem(item);
    }

    _maybeNotify() {
        const thresholds = [...this._settings.get_value('notify-thresholds').deepUnpack()]
            .filter(t => t >= 1 && t <= 100).sort((a, b) => a - b);
        if (!thresholds.length)
            return;
        for (const [id, res] of this._results) {
            if (res.status !== 'ok' || res.stale)
                continue;
            for (const m of res.meters) {
                if (m.informational)
                    continue;
                const key = windowKey(id, m);
                const t = thresholdToNotify(m.used, thresholds, this._notifyState.get(key));
                if (t === null)
                    continue;
                this._notifyState.set(key, t, m.resetsAt);
                const reset = formatReset(m.resetsAt);
                this._notify(
                    `${displayName(res.name, res.label)}: ${m.group ? `${m.group} ` : ''}${m.label} ${Math.round(m.used)}% used`,
                    reset ? `${reset.charAt(0).toUpperCase()}${reset.slice(1)}.` : 'Approaching the limit.',
                    t >= 90);
            }
        }
    }

    _notify(title, body, urgent) {
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'AI Usage Tracker', icon: this._gicon});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const n = new MessageTray.Notification({source: this._source, title, body, gicon: this._gicon});
        if (urgent)
            n.urgency = MessageTray.Urgency.HIGH;
        this._source.addNotification(n);
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._cycleTimerId) {
            GLib.source_remove(this._cycleTimerId);
            this._cycleTimerId = 0;
        }
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = [];
        this._session?.abort();
        this._session = null;
        this._source?.destroy();
        this._source = null;
        super.destroy();
    }
});

export default class AiUsageTrackerExtension extends Extension {
    enable() {
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
