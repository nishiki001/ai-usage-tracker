// Stepped usage alerts (e.g. at 50, 70, 80 and 90% used), shown once per
// threshold per limit window and remembered across logins.
// Pure GJS (no Shell imports) so the logic is testable with plain gjs.

import GLib from 'gi://GLib';

const STATE_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'ai-usage-tracker', 'notified.json']);
const MONTH_MS = 31 * 86400 * 1000;

/** "50, 70 80;90" -> [50, 70, 80, 90] (sorted, de-duplicated, 1..100) */
export function parseThresholds(text) {
    const nums = String(text).split(/[^0-9]+/).filter(Boolean).map(Number)
        .filter(n => n >= 1 && n <= 100);
    return [...new Set(nums)].sort((a, b) => a - b);
}

/**
 * The threshold to alert for now, or null. Only the highest newly crossed
 * one, so jumping from 40% to 85% gives a single "80%" alert, not three.
 */
export function thresholdToNotify(used, thresholds, alreadyNotified = 0) {
    let hit = null;
    for (const t of thresholds) {
        if (used >= t && t > alreadyNotified)
            hit = t;
    }
    return hit;
}

/** Identifies one limit in one window: a new window (new reset time) starts fresh. */
export function windowKey(providerId, meter) {
    return `${providerId}|${meter.key}|${meter.resetsAt ? meter.resetsAt.toISOString() : ''}`;
}

export class NotifyState {
    constructor(file = STATE_FILE) {
        this._file = file;
        this._data = {};
        try {
            const [, bytes] = GLib.file_get_contents(file);
            this._data = JSON.parse(new TextDecoder().decode(bytes)) ?? {};
        } catch (_e) {
            // first run
        }
        this._prune();
    }

    get(key) {
        return this._data[key]?.t ?? 0;
    }

    set(key, threshold, resetsAt) {
        this._data[key] = {t: threshold, until: resetsAt ? resetsAt.getTime() : Date.now() + MONTH_MS};
        this._save();
    }

    _prune() {
        const now = Date.now();
        for (const [k, v] of Object.entries(this._data)) {
            if (!v || typeof v.until !== 'number' || v.until < now)
                delete this._data[k];
        }
    }

    _save() {
        try {
            this._prune();
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._file), 0o700);
            GLib.file_set_contents(this._file, JSON.stringify(this._data));
        } catch (e) {
            console.error(`AI Usage Tracker: could not save alert state: ${e}`);
        }
    }
}
