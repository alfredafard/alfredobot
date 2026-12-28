<p align="center">
  <img src="assets/logo.jpg" alt="Alfredo Bot Logo" width="220" style="border-radius: 16px;" />
</p>

<h1 align="center">Alfredo Bot</h1>

<p align="center">
  A serverless Telegram group &amp; channel management bot powered by <strong>Cloudflare Workers</strong>, <strong>D1 (SQLite)</strong>, and <strong>Google Gemini AI</strong>.
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#project-structure">Structure</a> •
  <a href="#configuration">Configuration</a> •
  <a href="#deployment">Deployment</a> •
  <a href="#commands">Commands</a> •
  <a href="#license">License</a>
</p>

---

## Features

### Group & Channel Management
- **Allowlist-only operation:** The bot only runs in chats explicitly authorized by the bot owner (`/allowgroup` or sending `AT MY COMMAND, ALLOW THIS GROUP` inside the group).
- **Inline Management Panel:** Manage settings, locks, timed locks, warnings, anti-flood, anti-treason, admins, and AI settings directly via inline buttons (`/settings`, `/panel`, and owner private panel `/manage`).
- **One-click Leave & Close:** Every panel includes a `✖️ Close` button, and the owner's private panel includes a `🚪 Leave Group / Channel` button with confirmation.
- **Role-based Access Control:** Supports Bot Owner, delegated bot admins (`/setadmin`), and Telegram group creators (`status === 'creator'`).

### Moderation & Security
- **Moderation Actions:** `/mute`, `/unmute`, `/mutelist`, `/ban`, `/tban`, `/unban`, `/kick`, `/purge`, `/del`, `/pin`, `/unpin`, `/unpinall`.
- **Interactive Admin Permission Picker:** Configure exact Telegram admin rights or demote admins via checkboxes (`/promote`, `/chadmin`, or the Admins menu).
- **Anti-Treason Guard:** Monitors excessive bans/kicks and unauthorized admin promote/demote changes in real time (including manual actions taken via Telegram UI via `chat_member` updates), plus rapid post-edit alerts in channels.
- **Warnings & Anti-Flood:** Configurable warn limit, punish action (`mute` / `kick` / `ban`), mute duration, flood detection, and duplicate message detection.
- **Locks & Night Mode:** Lock/unlock `all`, `media`, `text`, `photo`, `video`, `document`, `sticker`, `gif`, `voice`, `audio`, `poll`, `link`, `forward`. Supports permanent locks, timed locks (`/lock all 30m`), and daily scheduled night mode (`/nightmode HH:MM HH:MM`).
- **Filters & Auto-Replies:** Banned word filters (`/filter`) and keyword auto-replies (`/setreply`).
- **Welcome / Goodbye & Service Cleanup:** Customizable templates with `{name}`, `{mention}`, `{chat}`, and `{count}`.

### AI Features (Google Gemini)
- **`/chat <message>`:** Chat with Gemini directly in groups or private chat (supports replying to **text or photos**). Uses `gemini-3.5-flash` by default (configurable via `GEMINI_CHAT_MODEL`).
  - Dual persona: respectful and loyal to the bot owner, dry/blunt/sarcastic to everyone else (while never disrespecting the owner).
  - When replying to another user's message, the bot replies directly to that target message.
- **`/stt` / `/voice` (and optional Auto-STT):** Transcribe voice messages, audio files, and video notes (up to 8 MB) using `gemini-3.5-flash`.
- **`/summary [count]`:** Summarize a replied message or the last *N* group messages using the fast, lightweight `gemini-3.5-flash-lite` model (configurable via `GEMINI_MODEL`).
- **Per-group AI Output Language:** Choose `fa` (Persian), `en` (English), or `auto` for STT and summaries directly from `/settings → AI Settings`.
- **AI Allowlist:** Control who can use AI features (`allowlist`, `admins`, or `off`). Allowlisted users can also use `/chat`, `/stt`, and `/summary` in private chat with the bot.

### Utilities & Scheduling
- `/id`, `/info`, `/stats`, `/logs`, `/report`, `/rules`, `/poll`.
- `/remind <duration> <text>`, `/repeat <interval> <text>`, `/schedules`, `/delschedule <id>` (powered by Cloudflare Cron Triggers running every minute).
- Clean `@username` display across lists and logs (while `/id` and `/info` show numeric IDs when needed).

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | [Cloudflare Workers](https://workers.cloudflare.com/) |
| Language | TypeScript |
| Database | [Cloudflare D1](https://developers.cloudflare.com/d1/) (Serverless SQLite) |
| Scheduling | Cloudflare Workers Cron Triggers (`* * * * *`) |
| Messaging API | Telegram Bot API (Webhook mode) |
| AI Provider | Google Gemini API (`gemini-3.5-flash` & `gemini-3.5-flash-lite`) |
| CLI & Tooling | Wrangler v4, `tsc` |

---

## Project Structure

```text
alfredobot/
├── assets/
│   └── logo.jpg                 # Project logo
├── migrations/
│   ├── 0002_v2.sql              # Schema updates
│   ├── 0003_v3.sql
│   └── 0004_v4.sql              # AI language & feature columns
├── src/
│   ├── commands/
│   │   ├── admin.ts             # Ban, mute, kick, pin, purge, bot admins
│   │   ├── ai.ts                # /chat, /stt, /summary, AI allowlist
│   │   ├── moderation.ts        # Filters, auto-replies, locks, nightmode
│   │   ├── owner.ts             # /allowgroup, /disallowgroup, /allowedgroups
│   │   ├── panel.ts             # Inline settings, locks, admin picker, leave/close
│   │   ├── settings.ts          # /set, /welcome, /goodbye, /setrules
│   │   ├── tools.ts             # /help, /id, /info, /stats, /poll, /remind
│   │   └── warns.ts             # /warn, /warns, /unwarn, /clearwarns
│   ├── db/
│   │   ├── d1.ts                # D1 query helpers
│   │   └── queries.ts           # All SQL queries & lightweight TTL caches
│   ├── services/
│   │   ├── actions.ts           # Ban/mute/unmute executors + logging
│   │   ├── antitreason.ts       # Anti-treason guard for groups & channels
│   │   ├── cache.ts             # In-memory TTL cache
│   │   ├── filters.ts           # Word filter & auto-reply matching
│   │   ├── gemini.ts            # Gemini API client (chat, image, STT, summary)
│   │   ├── greeting.ts          # Welcome/goodbye templates
│   │   ├── locks.ts             # Lock definitions & timed lock enforcement
│   │   ├── permissions.ts       # Owner, bot_admins & group creator checks
│   │   └── warns.ts             # Warning counter & punishment trigger
│   ├── telegram/
│   │   ├── api.ts               # Telegram Bot API wrapper
│   │   ├── parse.ts             # Command & entity parsing
│   │   └── types.ts             # Telegram update/message types
│   ├── utils/
│   │   ├── texts.ts             # Shared English UI strings & HTML escaping
│   │   └── time.ts              # Duration parsing & formatting
│   ├── config.ts                # Single-file defaults & Env bindings
│   ├── context.ts               # Command context & target resolution
│   ├── cron.ts                  # Scheduled reminders, timed unlocks, night mode
│   ├── index.ts                 # Worker fetch & scheduled entrypoints
│   └── router.ts                # Update router (PV, groups, channels, callbacks)
├── .dev.vars.example            # Example environment variables (no secrets)
├── .gitignore
├── LICENSE                      # GPLv3
├── package.json
├── schema.sql                   # Full D1 database schema
├── tsconfig.json
└── wrangler.toml                # Cloudflare Workers configuration
```

---

## Configuration

All owner/bot identity defaults and model names are centralized in **[`src/config.ts`](src/config.ts)** so you never have to edit hardcoded names across the codebase.

You can override them with Wrangler secrets / environment variables:

| Variable | Required | Default | Description |
|---|---|---|---|
| `BOT_TOKEN` | Yes | — | Telegram bot token from `@BotFather` |
| `WEBHOOK_SECRET` | Yes | — | Random secret string for verifying Telegram webhooks |
| `OWNER_ID` | Recommended | — | Your numeric Telegram user ID |
| `OWNER_USERNAME` | Optional | `''` | Fallback owner username (without `@`) |
| `OWNER_NAME` | Optional | `Owner` | Display name used in owner greetings and AI prompts |
| `BOT_NAME` | Optional | `Group Manager Bot` | Bot display name used in `/help`, PV messages, and AI prompts |
| `BOT_USERNAME` | Optional | `''` | Bot username (without `@`) used in AI prompts |
| `GEMINI_API_KEY` | For AI | — | Google AI Studio API key |
| `GEMINI_MODEL` | Optional | `gemini-3.5-flash-lite` | Model used for `/summary` |
| `GEMINI_CHAT_MODEL` | Optional | `gemini-3.5-flash` | Model used for `/chat` and `/stt` |

---

## Deployment

### 1. Clone & Install

```bash
git clone https://github.com/alfredafard/alfredobot.git
cd alfredobot
npm install
```

### 2. Create & Bind D1 Database

```bash
npx wrangler d1 create alfredobot-db
```

Copy the returned `database_id` into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "alfredobot-db"
database_id = "<YOUR_DATABASE_ID>"
```

### 3. Initialize the Database

```bash
# Production (remote)
npm run db:init:remote

# Local dev (optional)
npm run db:init:local
```

### 4. Set Secrets

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put OWNER_ID
npx wrangler secret put OWNER_USERNAME
npx wrangler secret put OWNER_NAME
npx wrangler secret put BOT_NAME
npx wrangler secret put BOT_USERNAME
npx wrangler secret put GEMINI_API_KEY
```

### 5. Deploy to Cloudflare Workers

```bash
npm run typecheck
npm run deploy
```

Note the deployed Worker URL, e.g. `https://alfredobot.<your-subdomain>.workers.dev`.

### 6. Register the Telegram Webhook

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -d "url=https://alfredobot.<your-subdomain>.workers.dev/webhook" \
  -d "secret_token=<WEBHOOK_SECRET>" \
  -d 'allowed_updates=["message","edited_message","callback_query","my_chat_member","chat_member","channel_post","edited_channel_post"]'
```

*(Including `chat_member` is required for real-time anti-treason on manual bans/admin changes.)*

### 7. Authorize Your First Group

Add the bot to a group, promote it to admin, and either:
- Run `/allowgroup` inside the group, **or**
- Send `AT MY COMMAND, ALLOW THIS GROUP` inside the group.

---

## Local Development

```bash
cp .dev.vars.example .dev.vars
# Fill in your test values inside .dev.vars (already gitignored)
npm run dev
```

---

## Commands

| Category | Commands |
|---|---|
| **Panels** | `/settings`, `/panel`, `/manage` (owner PV) |
| **Owner** | `/allowgroup`, `/disallowgroup`, `/allowedgroups`, `/chadmin`, `/post`, `/setadmin`, `/deladmin`, `/botadmins` |
| **Moderation** | `/mute`, `/unmute`, `/mutelist`, `/ban`, `/tban`, `/unban`, `/kick`, `/promote`, `/demote`, `/purge`, `/del`, `/pin`, `/unpin`, `/unpinall` |
| **Warnings** | `/warn`, `/warns`, `/unwarn`, `/clearwarns` |
| **Locks & Filters** | `/lock`, `/unlock`, `/locks`, `/nightmode`, `/filter`, `/unfilter`, `/filters`, `/setreply`, `/delreply`, `/replies` |
| **AI (Gemini)** | `/chat`, `/stt` (`/voice`), `/summary` (`/sum`), `/aiallow`, `/aideny`, `/aiusers` |
| **Utilities** | `/help`, `/id`, `/info`, `/stats`, `/logs`, `/report`, `/rules`, `/poll`, `/remind`, `/repeat`, `/schedules`, `/delschedule`, `/set`, `/welcome`, `/goodbye`, `/setrules` |

---

## Security Notes

- Never commit `.env`, `.dev.vars`, or `.wrangler/` — they are already listed in `.gitignore`.
- Store all tokens and API keys using `wrangler secret put`.
- `wrangler.toml` contains your D1 `database_id` (not a secret token, but replace it with your own when self-hosting).

---

## License

This project is licensed under the **GNU General Public License v3.0** — see the [LICENSE](LICENSE) file for details.
