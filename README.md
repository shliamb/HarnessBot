# dsh-telegram-bot

**English** | [Русский](README_RU.md)

Package: [`@shliamb/dsh-telegram-bot`](https://www.npmjs.com/package/@shliamb/dsh-telegram-bot)

Telegram bridge for **DeepSeek Harness**. The plugin runs inside the Harness Host as an external bundle: you talk to the agent from a private Telegram chat, choose a workspace and session, follow long turns with a live progress message, and manage the Host remotely.

> **Status:** 0.3.1, early beta. Verified against DeepSeek Harness `0.2.3-alpha.4` (engines `>=0.2.2-alpha.3 <0.3.0`), `web` profile.

## Features

- Text conversation with the agent from Telegram.
- File conversation in both directions: send documents, photos, audio, voice notes and video into the current session; files the agent declares with `present` arrive back as Telegram documents. Delivery is deduplicated and catches up undelivered files when a session is opened.
- Workspace and session (branch) picker. A session is created on the first message when the workspace has none.
- Rich final answers: Markdown with tables, headings, lists and code; falls back to rich HTML and then to plain text.
- One editable progress message per turn (`💭 thinking`, `🔧 tool`, `✍️ writing`, `✅ done`) instead of a stream of bash output.
- Parallel turns: switch to another workspace while an older turn keeps updating. Its final answer still arrives in the same chat.
- Tool approvals and agent questions as inline buttons; typed text answers as custom, including multi-select.
- Questions and approvals follow the active Telegram session: the bot claims them for that session; every other session stays in Web and gets a text notice after 15 seconds.
- Main menu with account balance, workspace, session, context usage and colored buttons.
- Context percentage matches the Web meter, including right after compaction, and refreshes every time you open `/start` or `/menu`.
- Opening a session replays the agent's last answer when it was not delivered to this chat yet. It reads the session log instead of prompting the model, so it costs no tokens, never echoes your own question back, and does not repeat an answer that is already in the chat.
- Draft sessions are hidden and reused, so pressing **New session** twice does not create duplicates; the current session is marked `✅`.
- Sound on/off per chat, history compaction via `/compact`, and a confirmed stop.
- Admin screen with log download and remote Harness restart.
- Russian or English UI automatically, chosen from the Telegram interface language (`ru*` → Russian, any other → English). Menus, buttons, progress, questions, approvals and command descriptions follow it; the Web settings page follows the Web UI locale.

## Screenshots

![Telegram main menu in Russian](https://raw.githubusercontent.com/shliamb/HarnessBot/main/images/telegram-menu-ru.jpg)

The main menu in Russian: balance, active workspace and session, context usage, and action buttons.

## What's new

- **0.3.1 — English README priority.** The npm package now ships the English `README.md` as its only README, so the npm page shows English. The Russian translation stays in the GitHub repository.
- **0.3.0 — files in both directions.** Documents, photos, audio, voice notes, video and albums from Telegram are uploaded into the selected session through DSH attachments; images go to the model's image path, everything else is passed as a read-only file. Files the agent declares with `present` (`deliverables/presented`) are sent to Telegram after the turn; a durable per-file marker prevents duplicates and catches up undelivered files from the latest turn.
- **0.2.10 — balance on Harness 0.2.3.** DSH 0.2.3 renamed the account service to `deepseekAccount`; the bot reads it first and falls back to `accountController` for 0.2.2, so the balance is back in the menu. Verified against DSH `0.2.3-alpha.4`.
- **0.2.9 — last answer on open.** Opening a session sends the agent's last answer once, unless it was already delivered to this chat. The source is the session surface (`readSurface`), so no model call and no tokens are spent; your own question is not replayed. Long answers are split, and a per-chat/per-session delivery marker prevents duplicates.
- **0.2.8 — reload-safe keyboards.** The bot no longer depends on grammY's `InlineKeyboard` export, which is missing from the browser entry; menus, questions and approvals keep working after a plugin reload.
- **0.2.7 — fresh context and calm compaction.** The menu reads the projection view (`projectedTokens`), so the percentage is correct immediately after compaction and on every `/start`; pressing **Compact** replaces the confirmation with a waiting message and removes the buttons.
- **0.2.6 — routing.** Questions and approvals belong to the Session currently open in Telegram. Other Sessions stay in Web, and after 15 seconds the bot sends a text notice with the workspace and Session name.
- **0.2.5 — sessions and context groundwork.** Empty draft Sessions are reused and hidden, and the current Session is marked `✅`; the context-meter fix landed in 0.2.7.
- **Languages.** The whole bot follows Telegram's interface language: `ru*` → Russian, any other → English. The binding locale is refreshed on every update, so a language change applies to progress, answers, questions and approvals immediately.

## Requirements

- DeepSeek Harness with the `web` profile. The bundle declares `engines.dsh >=0.2.2-alpha.3 <0.3.0`, so installation is refused on an incompatible Host.
- Node.js `>= 24.9` and pnpm.
- A Telegram bot token from [@BotFather](https://t.me/BotFather).
- Your numeric Telegram user ID, for example from [@userinfobot](https://t.me/userinfobot).
- A running Host. One bot token can be polled by only one Host process at a time (otherwise Telegram returns `409 Conflict`).

## Stack

- DeepSeek Harness `web` profile, installed as an external Cordis bundle (`cordis.patch.yml`).
- TypeScript on Node.js `>= 24.9`; grammY for long polling.
- React settings page registered through DSH client slots.
- No runtime imports of `@deepseek-ai/dsh-*`: Host services are described by local types.

## Installation

The package is published on npm as **`@shliamb/dsh-telegram-bot`**. The short name `dsh-telegram-bot` is already used by another project, so use the scoped name.

### Option 1 — from npm (recommended)

With the `dsh` CLI on your `PATH`:

```bash
dsh plugin --profile web add @shliamb/dsh-telegram-bot
dsh web
```

From a Harness source checkout:

```bash
cd /path/to/deepseek-harness
pnpm dsh plugin --profile web add @shliamb/dsh-telegram-bot
pnpm dsh web
```

The in-app path is **Plugins → Add plugin**. Enter `@shliamb/dsh-telegram-bot` and confirm the install.

Adding a new bundle requires a Host restart. Chat sessions and bindings survive the restart; the new plugin row and its settings page are loaded on boot.

### Option 2 — prebuilt archive

The repository also contains a ready-to-install archive:

```text
dist/shliamb-dsh-telegram-bot-0.3.1.tgz
```

If the `dsh` CLI is on your `PATH`, run this from the repository root:

```bash
dsh plugin --profile web add ./dist/shliamb-dsh-telegram-bot-0.3.1.tgz
dsh web
```

If you run Harness from a source checkout, use `pnpm dsh` from that checkout and pass an absolute path to the archive:

```bash
cd /path/to/deepseek-harness
pnpm dsh plugin --profile web add /path/to/HarnessBot/dist/shliamb-dsh-telegram-bot-0.3.1.tgz
pnpm dsh web
```

`dsh plugin` forwards its arguments to pnpm inside the profile directory. Relative paths are resolved from the directory where you run the command, so absolute paths are the safest option when in doubt.

### Option 3 — from source

```bash
cd /path/to/HarnessBot
pnpm install
pnpm build

cd /path/to/deepseek-harness
pnpm dsh plugin --profile web add /path/to/HarnessBot
pnpm dsh web
```

A linked checkout keeps its own `node_modules`. After changing the source, run `pnpm build` again and restart the Host. HMR updates the plugin configuration, but it does not reload the host code of a linked bundle or register a new client entry.

### First start

The bot does not start long polling until a token is configured. Open the Web UI, go to **Plugins → @shliamb/dsh-telegram-bot**, and set the token and your Telegram ID as described below.

DeepSeek Harness has no official plugin marketplace. Community directories such as FindHarness index packages published on npm, so publishing the scoped package makes the plugin discoverable without a separate store submission.

## Configuration

### Web UI

1. Open the Harness Web UI.
2. Go to **Plugins → @shliamb/dsh-telegram-bot**.
3. Click **Configure** in the top-right corner of the bundle card, or click the `telegram-bot` row in the row list.
4. Paste the bot token and enter your numeric Telegram user ID.
5. Click **Save**.

The token field is write-only:

- the saved token is never sent back to the browser;
- the page only shows **configured** or **not configured**;
- an empty field keeps the current token, so you can change only the admin ID;
- to replace the token, paste a new one and save.

The admin ID is stored in the plugin configuration. When `allowedUserIds` is empty, the admin is also the only user allowed to talk to the bot. The admin is always added to the allowlist.

Saving the form restarts polling automatically, so a Host restart is not required after configuration.

### Config file (advanced)

The same settings can be provided through the profile's `cordis.patch.yml`:

```yaml
- id: telegram-bot
  config:
    adminUserId: 123456789
    allowedUserIds: [123456789]
    botTokenRef: DSH_TELEGRAM_BOT_TOKEN
    lowBalanceUsd: 1     # warn when the USD balance is <= 1
    rich: true           # false disables rich messages
```

`adminUserId` is the administrator and is always added to the allowlist. `allowedUserIds` is optional; when it is empty, only the admin is allowed. Only private chats are accepted.

The token itself still belongs in `credentials` under the `DSH_TELEGRAM_BOT_TOKEN` ref. The Web settings page is the simplest way to store it. `apiRoot` can point at a self-hosted Telegram Bot API server.

### Getting a token and your Telegram ID

1. Open [@BotFather](https://t.me/BotFather), send `/newbot`, and follow the prompts. Copy the token it returns.
2. Open [@userinfobot](https://t.me/userinfobot), send any message, and copy your numeric ID.
3. Paste both into the plugin settings.

## Using the bot

### Main menu

`/start` and `/menu` open the main menu. It shows:

- the account balance as an H1 heading with two decimal places;
- the active workspace, session and context usage;
- buttons for workspaces, sessions, a new session, compaction, sound and stop.

The buttons use Telegram's `success`, `primary`, `danger` and `link` styles where the client supports them. If no workspace is selected, **New session** opens the workspace picker first.

On a fresh Host start the bot sends the admin a single **“Harness is online”** message with a **Menu** button. A plugin HMR reload does not send it again.

### Commands

Only `/start` is shown in Telegram's command menu. `/admin` is additionally scoped to the admin chat; the other commands are hidden but still work when typed manually.

| Command | Description |
| --- | --- |
| `/start`, `/menu` | Main menu with balance and buttons. |
| `/admin` | Admin only: send logs as a document and restart Harness with confirmation. |
| `/new` | Create a new session in the active workspace. |
| `/compact` | Compact the current session history. |
| `/stop` | Stop the current turn (the menu asks for confirmation). |
| `/status` | Show balance, active workspace/session, agent state, context and sound. |
| `/logs` | Send the log tail as a document (admin only). |

Final answers are sent as separate rich messages. Long text is split into parts that fit Telegram's message limit. If rich formatting fails, the plugin retries with rich HTML and then with plain text, so the answer is not lost.

### Languages

The bot follows Telegram's interface language: a `ru*` code selects Russian, any other code selects English. The binding locale is refreshed on every update, so progress, final answers, questions and approvals switch immediately after you change Telegram's language. Command descriptions use the same rule. The Web settings page follows the Web UI locale. Agent-produced text is left as the agent wrote it.

### Workspaces and sessions

After you choose a workspace:

- if it has one session, that session is selected automatically;
- if it has several, an inline picker appears: `✅` is the current session, `🟢` is running and `⚪` is idle;
- empty draft sessions are hidden and reused by **New session**, so pressing it twice does not create duplicates;
- if it has none, a session is created when you send the first message.

Text sent before a session is selected is not lost: it waits in `pendingPrompt` and is submitted after the selection.

### Progress and parallel turns

Each turn has its own progress message, tracked by `sessionId`. The message is edited in place and shows the current stage:

```text
💭 thinking
🔧 bash: <short command>
✍️ writing
✅ done
```

You can start a turn in one workspace, switch to another, and start a second turn. Both progress messages keep updating, and both final answers arrive in the same chat even after the active workspace has changed. The last progress stage is delayed and applied after 1.5 seconds instead of being dropped by throttling.

Turn tracking lives in Host memory. If the Host is restarted in the middle of a turn, the old progress message may remain at its last stage.

### Approvals and questions

When the agent requests a tool approval, the bot sends an inline **Allow** / **Deny** keyboard. When the agent asks a question with predefined options, the answers are inline buttons as well. In Telegram the card is closed after 10 minutes; an unanswered question is returned as skipped.

Approvals and questions are answered for the bound session. The bot asks one question at a time. For a single-select question, tapping an option answers immediately; for a multi-select question, toggle the options and tap **Done**. Typing text while a question is open sends it as the custom answer (for multi-select it supplements the selected options), and **Skip** leaves the question unanswered. While a question or approval is open, ordinary text is not queued as a new prompt.

Where the prompt appears is decided by the Telegram binding. If the request belongs to the Session currently open in the bot, Telegram claims it and shows the buttons. Any other Session keeps the prompt in Web; if Web has not settled it within 15 seconds, the bot sends a plain text notice naming the workspace and Session. This keeps Web as the primary surface while a deliberately opened Telegram Session takes over its own questions and approvals.

### Compaction, sound and stop

- **Compact** shows the current context percentage and asks for confirmation. Pressing **Compact** replaces the card with a waiting message and removes the buttons, so repeated taps do nothing. The plugin calls the preset-scoped `/compact` command through the `commands` service and reports the localized result and the new percentage. If the agent is busy, compaction is refused.
- **Sound** is stored per chat. When it is off, answers, progress edits and the startup greeting use `disable_notification`.
- **Stop** asks for confirmation, then cancels the current turn with `agent.cancel({ kind: 'user' })`.

### Admin and remote restart

`/admin` is available only to the configured admin. It can:

- send the bot log as a Telegram document;
- restart the Harness Host after confirmation.

The restart runs in the background through `pnpm dsh web --no-open` and writes its output to `$DSH_HOME/logs/harness-restart.log`. The bot reconnects after a few seconds. A restart creates a new Web launch URL, so refresh the page or open the URL printed by the new process. The browser cookie usually survives the restart.

## Data and privacy

- The bot token is stored in DeepSeek Harness `credentials` under `DSH_TELEGRAM_BOT_TOKEN`. It is write-only from the settings page and is never returned to the browser.
- Logs are written to `$DSH_HOME/logs/telegram-bot.log` as JSONL with `0600` permissions and 2 MB × 3 rotation. The token is replaced with `<redacted-token>`; message text is not logged.
- Chat bindings are stored in the `telegram_bridge` storage domain (JSON backend, `$DSH_HOME/storages/telegram_bridge.json`). If storage is unavailable, the plugin keeps bindings in memory and logs a warning.
- Only private chats are accepted. The admin is always allowed; `allowedUserIds` narrows access to the listed accounts.
- The repository contains no real bot token or Telegram ID. The install archive is built without local credentials.

## Troubleshooting

### The bot does not respond

1. Open **Plugins → @shliamb/dsh-telegram-bot → Configure** and check that the token status is **configured** and the admin ID is correct.
2. Make sure you write to the bot in a private chat from the admin account (or from an account in `allowedUserIds`).
3. Check `$DSH_HOME/logs/telegram-bot.log` for `token-missing`, `polling-unauthorized`, `409` or `state-open-failed`.
4. If another Host process is polling the same token, stop it; Telegram allows only one long-polling consumer.

### The Configure button is missing

- Hard-refresh the Web UI (`Ctrl+Shift+R`).
- Make sure the installed package contains `lib/client.js`.
- Restart the Host after installing a new bundle. A new client entry is registered at boot.
- Run `pnpm check` and `pnpm build` in the plugin checkout if you installed from source.

### The Web page does not open after a restart

The restarted Host prints a new launch URL with a fresh token. Open that URL, or refresh the existing page if the Host is already back. The old URL is not reused.

### Rich formatting is missing

The plugin automatically falls back to rich HTML and then to plain text. If a particular table or heading is not supported by your Telegram client, the plain-text version is still delivered.

### The restart failed

Read `$DSH_HOME/logs/harness-restart.log`. If the Host did not come back, start it manually from the Harness checkout with `pnpm dsh web` (or `dsh web` for a global installation).

## Development

```bash
pnpm install
pnpm check   # typecheck host and client
pnpm build   # tsc -> lib/, tsdown -> lib/client.js
node dev/standalone.mjs   # standalone smoke test without the DSH Host
```

`dev/standalone.mjs` needs `TELEGRAM_BOT_TOKEN` in the environment and connects to Telegram directly. It is useful for testing the bot loop without a Harness profile.

After `pnpm build`, restart `pnpm dsh web`: HMR reloads the plugin configuration, but linked host code and the client entry need a fresh Host boot. The settings page appears after that restart.

To rebuild the install archive:

```bash
pnpm build
pnpm pack --pack-destination dist
```

### Project layout

```text
src/index.ts          Host plugin: config, bot runtime, menus, commands
src/client/index.tsx  Web settings page (token + admin ID)
src/client/locales.ts Russian and English UI strings
images/               README screenshots
src/state/index.ts    Chat bindings in the storageDomain
src/logging/index.ts  JSONL file log with rotation
src/*/SPEC.md         Module contracts and data formats
docs/telegram-ux/     Telegram UX contract
dev/standalone.mjs    Smoke test without the Host
lib/                  Built host and client code (committed for the archive)
dist/                 Prebuilt install archive
```

## Current limitations

- No `/history` command and no reply-to-message routing.
- No completion notifications for turns in other sessions or workspaces.
- Web settings expose only the token and the admin ID; `lowBalanceUsd`, `rich` and `apiRoot` are configured through `cordis.patch.yml`.
- File handling follows the standard Telegram Bot API limits: up to 20 MB downloaded from Telegram and 50 MB sent by the bot. HEIC and other unsupported image formats are accepted as ordinary files without conversion; a local Bot API Server for larger files is not supported yet.
- No proxy configuration.
- Questions and approvals for the active Telegram session appear only in Telegram; other sessions stay in Web with a delayed text notice. Telegram supports single-select, multi-select, custom text and skip.
- Progress tracking is in memory, so a Host restart in the middle of a turn can leave a stale progress message.

## Roadmap

- Done in 0.2.5: context meter from `projectedTokens`, draft-session reuse, `✅` current session, English command fallback, locale sync.
- Done in 0.2.6: active-session routing for questions and approvals, 15-second Web-waiting text notice, diagnostics.
- Done in 0.2.7: context from the projection snapshot, forced refresh on menu open, compact waiting state, removed the redundant question-keyboard clear call.
- Done in 0.2.8: local inline-keyboard builder, so plugin reloads no longer break menus, questions and approvals.
- Done in 0.2.9: the agent's last answer is replayed once when a session opens, with a per-chat/per-session delivery marker and no token cost.
- Done in 0.2.10: balance works on DSH 0.2.3 via `deepseekAccount` (with the `accountController` fallback for 0.2.2).
- Done in 0.3.0: inbound Telegram files/photos/albums and outbound `present` files with durable dedupe and catch-up; sequential per-session event handling.
- Done in 0.3.1: the npm tarball contains only the English README, while `README_RU.md` remains in the GitHub repository.
- Next: `/history`; reply routing; completion notifications for other sessions; plugin catalog listing.

## License

MIT. See [LICENSE](LICENSE).
