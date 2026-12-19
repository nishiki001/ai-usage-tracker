# AI Usage Tracker

[![CI](https://github.com/nishiki001/ai-usage-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/nishiki001/ai-usage-tracker/actions/workflows/ci.yml)

A GNOME Shell extension that shows how much of your AI subscription limits you've
used, right in the top bar, for **Claude, Antigravity, Codex, GitHub Copilot,
Gemini CLI, Z.AI and OpenRouter**.

```
✳ 34%  ✦ 12%  ⬢ 95%     <- one number per tool: its most-used limit (yellow ≥70%, red ≥90%)
```

Click it for the details: every limit as a bar with a "resets in …" countdown.
You get a desktop notification when a limit reaches 90% (configurable).

It needs **no setup** for tools you already use: it reads the logins those
tools saved on your computer and hides any tool you don't have. It only ever
*reads* those logins and never refreshes or rewrites another app's credentials.

## Supported tools

| Tool | Shows | Reads | Status |
|---|---|---|---|
| ✳ **Claude** (Claude Code, Pro/Max) | 5-hour session, weekly, per-model weekly, extra usage | `~/.claude/.credentials.json` | Works |
| ✦ **Antigravity** | Model quotas, grouped by shared pool, only models your plan includes | The running Antigravity app (`~/.gemini/antigravity/daemon/`) | Works |
| ⬢ **GitHub Copilot** | Premium requests, chat, completions (monthly) | `gh auth token` or `~/.config/github-copilot/` | Works |
| ◎ **Codex** (ChatGPT plan) | 5-hour and weekly windows | `~/.codex/auth.json` | Experimental |
| ◆ **Gemini CLI** | Per-model daily quota | `~/.gemini/oauth_creds.json` | Experimental |
| Z **Z.AI** (GLM Coding Plan) | Prompt and tool quotas | API key (Settings) | Experimental |
| ⇄ **OpenRouter** | Credits used / left | API key (Settings) | Experimental |

*Experimental* means it's built from how other open-source trackers read that
service and passes offline tests, but hasn't been confirmed against a live
account yet. Reports (working or not) are very welcome.

**About quota groups (Antigravity, Gemini CLI):** these services report a quota
for every model but don't say which models share one. Models in the same pool
always report identical numbers, so the tracker merges identical ones into a
single bar ("All models", or e.g. "Gemini Neon + Gemini Helium"). If they ever
diverge, they're shown separately.

## Install

Requires GNOME Shell 48 or newer.

```bash
git clone https://github.com/nishiki001/ai-usage-tracker.git
cd ai-usage-tracker
./install.sh
```

Log out and back in (GNOME on Wayland can't load a new extension live).
Settings: click the indicator → **Settings**.

API keys (Z.AI, OpenRouter) are stored in the GNOME keyring when libsecret's
GObject bindings are installed (`gir1.2-secret-1` on Debian/Ubuntu,
`libsecret` on Fedora/Arch), and otherwise in
`~/.config/ai-usage-tracker/secrets.json`, readable only by you.

## Troubleshooting

- **A tool shows "–" with "login has expired".** Its saved access token is
  short-lived and gets renewed when you use that tool's CLI. Run it once
  (`claude`, `codex`, `gemini`) and the tracker picks up the new token on its
  next refresh.
- **Antigravity shows "–".** Open the Antigravity app: its quota is read from the running app.
- **A tool you use is missing.** Open Settings: it lists what each tool needs.
- **Logs:** `journalctl --user -f -o cat /usr/bin/gnome-shell | grep -i "ai usage"`

## How it works / privacy

Everything runs locally in GNOME Shell. Each tool's numbers come straight from
that vendor's own servers (or, for Antigravity, from the app on your computer),
using the login you already have. Nothing is sent anywhere else, and there is
no telemetry. None of these usage endpoints are official public APIs, so a
vendor update can break one. When that happens the others keep working.

## Development

```
ai-usage-tracker@nishiki001.github.io/
  extension.js        top-bar indicator and menu (GNOME Shell only)
  prefs.js            settings window
  lib/common.js       HTTP, files, quota grouping, formatting (plain GJS)
  lib/secrets.js      API key storage
  lib/registry.js     list of providers
  lib/providers/*.js  one file per tool
tools/
  cli.js              live fetch from every provider, printed to the terminal
  test-parsers.js     offline tests for every provider's parser
```

```bash
gjs -m tools/test-parsers.js      # offline tests
gjs -m tools/cli.js               # live check of all providers
gjs -m tools/cli.js codex         # ...or just some
```

**Adding a tool:** copy `lib/providers/claude.js`, implement `fetch(session)`
returning `{status, plan, meters: [{key, label, used, resetsAt, detail}]}`,
add it to `lib/registry.js`, and add a parser test. `lib/` has no GNOME Shell
imports, so all of it can be run and tested with plain `gjs`.

To try changes without logging out, run a throwaway headless shell:
`dbus-run-session -- gnome-shell --headless --virtual-monitor 1280x800`.

**Packaging for extensions.gnome.org:**
`gnome-extensions pack ai-usage-tracker@nishiki001.github.io --extra-source=lib`

## License

MIT. See [LICENSE](LICENSE). Not affiliated with Anthropic, Google, OpenAI,
GitHub, Z.AI or OpenRouter.
