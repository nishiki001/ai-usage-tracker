// AI Usage Tracker: GNOME top-bar indicator for AI subscription usage limits
// (Claude, Antigravity, Codex, Copilot, Gemini CLI, Z.AI, OpenRouter).

import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {makeSession, formatReset, headline} from './lib/common.js';
import {PROVIDERS, fetchProvider} from './lib/registry.js';

const BAR_WIDTH = 240;

function levelClass(pct) {
    if (pct === null || pct === undefined)
        return 'aiu-level-none';
    if (pct >= 90)
        return 'aiu-level-crit';
    if (pct >= 70)
        return 'aiu-level-warn';
    return 'aiu-level-ok';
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

const MeterItem = GObject.registerClass(
class MeterItem extends PopupMenu.PopupBaseMenuItem {
    _init(meter) {
        super._init({reactive: false, can_focus: false, style_class: 'aiu-meter-item'});
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, style_class: 'aiu-meter'});

        const row = new St.BoxLayout({x_expand: true});
        row.add_child(new St.Label({text: meter.label, x_expand: true, style_class: 'aiu-meter-label'}));
        row.add_child(new St.Label({
            text: `${Math.round(meter.used)}%`,
            style_class: `aiu-meter-pct ${levelClass(meter.used)}`,
        }));
        box.add_child(row);

        const track = new St.Widget({style_class: 'aiu-bar-track', width: BAR_WIDTH, x_align: Clutter.ActorAlign.START});
        track.add_child(new St.Widget({
            style_class: `aiu-bar-fill ${levelClass(meter.used)}`,
            width: Math.max(meter.used > 0 ? 3 : 0, Math.round(BAR_WIDTH * meter.used / 100)),
        }));
        box.add_child(track);

        const sub = [meter.detail, formatReset(meter.resetsAt)].filter(Boolean).join(' · ');
        if (sub) {
            const label = new St.Label({text: sub, style_class: 'aiu-meter-sub'});
            label.clutter_text.line_wrap = true;
            box.add_child(label);
        }
        this.add_child(box);
    }
});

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

        this._panelBox = new St.BoxLayout({style_class: 'panel-status-menu-box aiu-panel'});
        this.add_child(this._panelBox);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._rebuildMenu();
                this.refresh(false);
            }
        });

        this._settingsIds = ['disabled-providers', 'panel-style', 'refresh-interval']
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

    _enabled() {
        const off = this._settings.get_strv('disabled-providers');
        return PROVIDERS.filter(p => !off.includes(p.id));
    }

    // Enabled providers that are actually set up on this computer.
    _visible() {
        return this._enabled().filter(p => {
            const r = this._results.get(p.id);
            return r && r.status !== 'unavailable';
        });
    }

    _restartTimer() {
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
                this._store(p.id, await fetchProvider(p, this._session));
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

    _panelItem(glyph, color, pct, stale) {
        const item = new St.BoxLayout({style_class: 'aiu-panel-item'});
        item.add_child(new St.Label({
            text: glyph, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'aiu-glyph', style: color ? `color: ${color};` : null,
        }));
        item.add_child(new St.Label({
            text: pct === null ? '–' : `${Math.round(pct)}%`,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: `aiu-panel-pct ${levelClass(pct)}${stale ? ' aiu-stale' : ''}`,
        }));
        return item;
    }

    _renderPanel() {
        this._panelBox.destroy_all_children();
        const visible = this._visible();
        if (!visible.length) {
            this._panelBox.add_child(new St.Label({text: 'AI', y_align: Clutter.ActorAlign.CENTER}));
            return;
        }
        if (this._settings.get_string('panel-style') === 'max') {
            const pcts = visible.map(p => headline(this._results.get(p.id))).filter(v => v !== null);
            this._panelBox.add_child(this._panelItem('AI', null, pcts.length ? Math.max(...pcts) : null, false));
            return;
        }
        for (const p of visible) {
            const res = this._results.get(p.id);
            this._panelBox.add_child(this._panelItem(p.glyph, p.color, headline(res), res?.stale));
        }
    }

    _rebuildMenu() {
        this.menu.removeAll();
        const visible = this._visible();

        visible.forEach((p, i) => {
            if (i > 0)
                this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const res = this._results.get(p.id);

            const header = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            const hbox = new St.BoxLayout({x_expand: true});
            hbox.add_child(new St.Label({text: `${p.glyph}  ${p.name}`, x_expand: true, style_class: 'aiu-header', style: `color: ${p.color};`}));
            if (res?.plan)
                hbox.add_child(new St.Label({text: res.plan, style_class: 'aiu-plan'}));
            header.add_child(hbox);
            this.menu.addMenuItem(header);

            for (const m of res.meters)
                this.menu.addMenuItem(new MeterItem(m));
            if (res.message)
                this._addNote(res.stale ? `Showing last known values. ${res.message}` : res.message);
            this._addNote(`Updated ${ago(res.fetchedAt)}`, 'aiu-updated');
        });

        if (!visible.length) {
            this._addNote(this._results.size
                ? 'None of the supported AI tools are set up on this computer. See Settings for what each one needs.'
                : 'Loading…');
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const refresh = new PopupMenu.PopupMenuItem('Refresh now');
        refresh.connect('activate', () => this.refresh(true));
        this.menu.addMenuItem(refresh);
        const prefs = new PopupMenu.PopupMenuItem('Settings');
        prefs.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefs);
    }

    _addNote(text, cls = 'aiu-note') {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const label = new St.Label({text, style_class: cls, x_expand: true});
        label.clutter_text.line_wrap = true;
        item.add_child(label);
        this.menu.addMenuItem(item);
    }

    _maybeNotify() {
        const threshold = this._settings.get_int('notify-threshold');
        if (threshold <= 0)
            return;
        for (const [id, res] of this._results) {
            if (res.status !== 'ok' || res.stale)
                continue;
            for (const m of res.meters) {
                if (m.informational || m.used < threshold)
                    continue;
                const key = `${id}:${m.key}:${m.resetsAt?.toISOString() ?? ''}`;
                if (this._notified.has(key))
                    continue;
                this._notified.add(key);
                const reset = formatReset(m.resetsAt);
                Main.notify(`${res.name}: ${m.label} at ${Math.round(m.used)}%`,
                    reset ? `Limit ${reset}.` : 'Approaching the limit.');
            }
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = [];
        this._session?.abort();
        this._session = null;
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
