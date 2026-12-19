// API key storage for providers that need one (Z.AI, OpenRouter).
//
// Uses the GNOME keyring via libsecret when it is installed
// (Debian/Ubuntu package: gir1.2-secret-1). Otherwise falls back to
// ~/.config/ai-usage-tracker/secrets.json, created readable only by you.
// Environment variables (e.g. OPENROUTER_API_KEY) are also honoured, which
// is mostly useful for tools/cli.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SCHEMA_NAME = 'org.gnome.shell.extensions.ai-usage-tracker.ApiKey';
const FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'ai-usage-tracker', 'secrets.json']);

let _secret; // undefined = not tried, null = unavailable
async function libsecret() {
    if (_secret === undefined) {
        try {
            _secret = (await import('gi://Secret?version=1')).default;
            Gio._promisify(_secret, 'password_lookup', 'password_lookup_finish');
            Gio._promisify(_secret, 'password_store', 'password_store_finish');
            Gio._promisify(_secret, 'password_clear', 'password_clear_finish');
        } catch (_e) {
            _secret = null;
        }
    }
    return _secret;
}

function schema(Secret) {
    return new Secret.Schema(SCHEMA_NAME, Secret.SchemaFlags.NONE,
        {provider: Secret.SchemaAttributeType.STRING});
}

function readFile() {
    try {
        const [, bytes] = GLib.file_get_contents(FILE);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch (_e) {
        return {};
    }
}

function writeFile(data) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(FILE), 0o700);
    const tmp = `${FILE}.tmp`;
    GLib.file_set_contents_full(tmp, JSON.stringify(data, null, 2),
        GLib.FileSetContentsFlags.CONSISTENT, 0o600);
    Gio.File.new_for_path(tmp).move(Gio.File.new_for_path(FILE),
        Gio.FileCopyFlags.OVERWRITE, null, null);
}

export async function storageKind() {
    return (await libsecret()) ? 'keyring' : 'file';
}

export async function getSecret(provider, envVars = []) {
    for (const v of envVars) {
        const val = GLib.getenv(v);
        if (val)
            return val;
    }
    const Secret = await libsecret();
    if (Secret) {
        try {
            const val = await Secret.password_lookup(schema(Secret), {provider}, null);
            if (val)
                return val;
        } catch (_e) {
            // keyring locked/unavailable: fall through to the file
        }
    }
    return readFile()[provider] || null;
}

export async function setSecret(provider, value) {
    const Secret = await libsecret();
    if (Secret) {
        if (value) {
            await Secret.password_store(schema(Secret), {provider}, Secret.COLLECTION_DEFAULT,
                `AI Usage Tracker: ${provider} API key`, value, null);
        } else {
            await Secret.password_clear(schema(Secret), {provider}, null);
        }
        return;
    }
    const data = readFile();
    if (value)
        data[provider] = value;
    else
        delete data[provider];
    writeFile(data);
}
