# AI Usage Tracker

[![CI](https://github.com/nishiki001/ai-usage-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/nishiki001/ai-usage-tracker/actions/workflows/ci.yml)

A GNOME Shell extension that shows how much of your AI subscription limits you've
used, right in the top bar, for **Claude, Antigravity, Codex, GitHub Copilot,
Gemini CLI, Muse, Z.AI and OpenRouter**.

```
[Claude logo] 34%   →  flips to  →  [Antigravity logo] 1%   →  …
```

One item in the corner that flips between the tools you use every few seconds,
each with its logo and how much of that tool's tightest limit is **used** (the
same "% used" the tools themselves show). The number
turns yellow when a limit is 70% used and red at 90%. Click it for a dropdown
with every limit of every tool as a bar, with a "resets in …" countdown.

**No apps needed:** everything works for people who only use the command-line
tools (`claude`, `agy`, `codex`, `gh`, `gemini`); desktop apps are optional.

**Logos** come from, in order: the tool's desktop app if installed, an icon of
that name in your icon theme (Papirus and many others include Claude,
Antigravity, OpenAI and Gemini), or a file you drop in
`~/.local/share/ai-usage-tracker/icons/<tool>.svg` (or `.png`; tool ids:
`claude`, `antigravity`, `codex`, `copilot`, `gemini-cli`, `zai`,
`openrouter`). For Copilot, Z.AI and OpenRouter, whose logos themes rarely
include, a monochrome logo is bundled as the last resort; anything else falls
back to a coloured symbol.

**Alerts:** you get a notification when any limit (5-hour, weekly, per-model,
…) reaches **50, 70, 80 and 90%** used. Each step fires once per limit window,
and if usage jumps past several steps at once you get a single alert. It
remembers what it already told you, so logging in again doesn't repeat alerts.
The steps are configurable.

**Settings** let you add more accounts per tool (see below), change the flip interval, show just the single tightest
limit across all tools, show every tool side by side, or show usage left
instead of used.

It needs **no setup** for tools you already use: it reads the logins those
tools saved on your computer and hides any tool you don't have. It only ever
*reads* those logins and never refreshes or rewrites another app's credentials.

## Supported tools

| Tool | Shows | Reads | Status |
|---|---|---|---|
| ✳ **Claude** (Claude Code, Pro/Max) | 5-hour session, weekly, per-model weekly, extra usage | `~/.claude/.credentials.json` | Works |
| ✦ **Antigravity** | 5-hour and weekly limits per model group (Gemini; Claude and GPT) | The Antigravity CLI (`agy usage --json`), no app needed; or the running Antigravity app | Works |
| ⬢ **GitHub Copilot** | Premium requests, chat, completions (monthly) | `gh auth token` or `~/.config/github-copilot/` | Works |
| ◎ **Codex** (ChatGPT plan) | 5-hour and weekly windows | `~/.codex/auth.json` | Experimental |
| ◆ **Gemini CLI** | Per-model daily quota | `~/.gemini/oauth_creds.json` | Experimental |
| M **Muse** (Meta's Muse Spark CLI) | 5-hour session and weekly windows | `~/.config/muse/auth.json` (`muse login`) | Experimental |
| Z **Z.AI** (GLM Coding Plan) | Prompt and tool quotas | API key (Settings) | Experimental |
| ⇄ **OpenRouter** | Credits used / left | API key (Settings) | Experimental |

*Experimental* means it's built from how other open-source trackers read that
service and passes offline tests, but hasn't been confirmed against a live
account yet. Reports (working or not) are very welcome.

**About quota groups:** the Antigravity CLI reports its official model groups.
The Antigravity app and the Gemini CLI report a quota for every model but don't
say which models share one. Models in the same pool
always report identical numbers, so the tracker merges identical ones into a
single bar (e.g. "Gemini models" and "Claude models" in Antigravity). If they ever
diverge, they're shown separately.

## Reading the dropdown

Each account gets a block: its logo, name, label and plan, and a terminal
button that opens its CLI (as that account). Every limit is one line: the
bar, % used, and time until it resets. The small tick on a bar is where you
would be at an even pace through that window; it turns red when you're
using it up faster than that.

## Several accounts per tool

Have two Claude subscriptions, or a work and a personal Codex? Open Settings,
expand the tool and choose **Add another account**. Give each account a label
("Main", "Work", ...); labels show next to the number in the top bar and as a
tag in the menu.

| Tool | An extra account is | How to sign it in |
|---|---|---|
| Claude | its config folder, e.g. `~/.claude-work` | `CLAUDE_CONFIG_DIR=~/.claude-work claude` |
| Codex | its home folder, e.g. `~/.codex-work` | `CODEX_HOME=~/.codex-work codex login` |
| Gemini CLI | the folder with its `oauth_creds.json` | `HOME=~/gemini-work gemini` (folder `~/gemini-work/.gemini`) |
| Copilot | a GitHub username | `gh auth login` (the GitHub CLI keeps several logins) |
| Z.AI, OpenRouter | another API key | paste it in Settings |
| Antigravity | its own home folder, e.g. `~/.agy-work` | `HOME=~/.agy-work DBUS_SESSION_BUS_ADDRESS=disabled: agy login` |
| Muse | the folder with its `auth.json` | `MUSE_AUTH_PATH=~/.config/muse-work/auth.json muse login` |

For an extra Antigravity account, `agy` is run with HOME pointed at that
folder and the keyring out of reach, so it signs in and reads usage as that
account (the same approach Omarchy uses).

Plan names are shown per account (Pro, Max, Google AI Pro, Plus, ...). Codex
reads the plan from its usage data, or from the login token Codex saved.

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
- **Antigravity shows "–".** Sign in to the Antigravity CLI once by running
  `agy` in a terminal (after that, no app is needed), or open the Antigravity app.
- **A tool you use is missing.** Open Settings: it lists what each tool needs.
- **No plan name next to Antigravity.** The Antigravity CLI doesn't report the
  subscription; only the app does. Open the Antigravity app once and the
  tracker remembers the plan from then on.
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
  lib/notify.js       stepped alert logic and remembered state
  icons/              top-bar icon; providers/ has bundled logos (Simple Icons)
  lib/providers/*.js  one file per tool
tools/
  cli.js              live fetch from every provider, printed to the terminal
  test-parsers.js     offline tests for every provider's parser
```

```bash
gjs -m tools/test-parsers.js      # offline tests
XDG_CACHE_HOME=$(mktemp -d) gjs -m tools/test-plan-memory.js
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

The bundled logos in `icons/providers/` (GitHub Copilot, Z.ai, OpenRouter) are
from [Simple Icons](https://simpleicons.org) under
[CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md).
They are trademarks of their respective owners and are used only to identify
each service.
