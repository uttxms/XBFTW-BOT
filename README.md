# XBFTW Bot

A Discord bot for moderation, logging, activity analytics and onboarding. It is built for a few servers that you control.

- TypeScript (strict), discord.js 14, PostgreSQL, Prisma 7
- Runs with Docker Compose, or directly on Node.js 22.12 or newer

## Install

You need [Docker](https://docs.docker.com/get-docker/) with Compose, Git, and a Discord account that manages the servers.

### 1. Create the Discord application

1. Open the [Developer Portal](https://discord.com/developers/applications) and choose **New Application**.
2. Copy the **Application ID** from **General Information**.
3. Under **Bot**, choose **Reset Token** and copy the token. Treat it like a password.
4. On the same page, turn on all three **Privileged Gateway Intents**: Presence, Server Members and Message Content. Without them Discord refuses the connection.
5. Turn off **Public Bot**, so that nobody else can add it. If Discord refuses, set **Installation > Install Link** to **None** first.

### 2. Invite the bot

Put your application id into this link and open it once for each server:

```
https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&permissions=2253278091013366&scope=bot+applications.commands
```

Then open **Server Settings > Roles** and drag the bot's role above every role it should manage. Discord does not let a bot moderate members or give out roles that are above its own.

### 3. Configure

```bash
git clone https://github.com/uttxms/XBFTW-BOT.git
cd XBFTW-BOT
cp .env.example .env
```

Fill in `.env`:

| Variable               | Value                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`        | The bot token                                                                                                    |
| `DISCORD_CLIENT_ID`    | The application id                                                                                               |
| `AUTHORIZED_GUILD_IDS` | The ids of your servers, separated by commas                                                                     |
| `OWNER_IDS`            | Your own user id. These people can use `/owner`                                                                  |
| `POSTGRES_PASSWORD`    | A long password of letters and digits, for example from `openssl rand -hex 24`. Choose it before the first start |

To copy ids, turn on **Developer Mode** in Discord under **Settings > Advanced**, then right-click a server or a person.

### 4. Start

```bash
docker compose up -d --build
docker compose run --rm bot npm run deploy:prod   # registers the slash commands
docker compose logs -f bot                        # look for "Connected to Discord"
```

Database migrations run by themselves at every start. Register the commands again only after commands changed. Registering replaces every command this application had before, including global ones from an older bot.

### 5. Set up each server

1. `/settings log-channel channel:#bot-logs` chooses where events are posted. Only people in `OWNER_IDS` can do this. Make it private, because it shows edited and deleted messages.
2. `/settings timezone zone:America/Toronto` sets when a day starts for statistics.
3. `/data post-notice channel:#rules` posts and pins what the bot records.
4. `/owner config` shows whether a permission is missing.

### Update

```bash
git pull && docker compose up -d --build
docker compose run --rm bot npm run deploy:prod   # only when commands changed
```

### Backups

The `backup` container writes a dump of the database to `./backups` every 6 hours, checks that it can be read back, and keeps the newest 12. Set `BACKUP_DIR` in `.env` to use another folder.

These files are on the same computer as the database, so let a backup tool copy the folder somewhere else, for example [Backrest](https://github.com/garethgeorge/backrest) with Backblaze B2. The dumps contain message text and are not encrypted, so use a tool that encrypts. They are not compressed either, because restic then stores only what changed.

```bash
docker compose run --rm backup once               # make a backup now
docker compose ps backup                          # "healthy" means the newest one is recent
```

To restore, stop the bot first. This replaces everything in the database:

```bash
docker compose stop bot backup
docker compose exec -T db pg_restore -U xbftw -d xbftw --clean --if-exists --single-transaction < backups/xbftw-DATE.dump
docker compose up -d
```

## Connect your own services

Each of these is optional. Set the variables in `.env`, then run `docker compose up -d`. The addresses must be reachable from inside the containers, and `localhost` there means the container itself.

### Gatus

`GATUS_URL` turns on `/status`, which shows the services and their uptime but no link to the page. Service names become visible to everyone who can use the command. `GATUS_GROUPS=Media,Games` limits it to those groups. If Gatus asks for a login, `/status` cannot read it.

Gatus itself should send the alerts, with its [Discord alerting](https://github.com/TwiN/gatus#configuring-discord-alerts). It can also notice when the bot or its backups stop. Add this to its configuration, and put the same token in `GATUS_TOKEN`:

```yaml
external-endpoints:
  - name: bot
    group: xbftw-bot
    token: 'a long random token'
    heartbeat:
      interval: 15m # the bot checks in every 5 minutes
    alerts:
      - type: discord
  - name: backup
    group: xbftw-bot
    token: 'a long random token'
    heartbeat:
      interval: 13h # a backup is made every 6 hours
    alerts:
      - type: discord
```

Keep both names and the group as they are, because the bot uses them.

### Jellyfin and Jellystat

- `JELLYFIN_URL` and `JELLYFIN_API_KEY` turn on `/nowplaying`, `/jellyfin link` and new arrivals. Choose the channel for arrivals with `/settings jellyfin-arrivals`. They are checked every 10 minutes, and what is in the library at the first check is not announced.
- `JELLYSTAT_URL` and `JELLYSTAT_API_KEY` add watch time to `/leaderboard`, `/profile` and `/wrapped`. It is read every 15 minutes.

Members link their account with `/jellyfin link` and approve it in Jellyfin with Quick Connect, so nobody can link an account that is not theirs. Quick Connect must be turned on in Jellyfin. The bot copies the watch history of linked members only, and `/jellyfin unlink` deletes it. People who are not linked appear in `/nowplaying` without a name.

## Intents and permissions

The bot connects with these required intents: **Guilds, GuildMembers, GuildMessages, MessageContent, GuildVoiceStates, GuildPresences**. GuildMembers, MessageContent and GuildPresences are the privileged ones.

To log everything else that happens in a server it adds intents that need no approval: GuildModeration (bans and the audit log), GuildExpressions, GuildIntegrations, GuildWebhooks, GuildInvites, GuildMessageReactions, GuildMessagePolls, GuildScheduledEvents, AutoModerationConfiguration and AutoModerationExecution.

| Permission                                                                   | Used for                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| View Channels, Read Message History                                          | Logging, and recovering messages after downtime              |
| Send Messages, Send Messages in Threads, Embed Links, Attach Files           | Replies, log posts, welcome messages, CSV files              |
| View Audit Log                                                               | Who did what, and bans made by hand                          |
| Manage Roles                                                                 | Role menus, default roles, verification, channel permissions |
| Manage Channels                                                              | Slowmode, locks, recovery                                    |
| Kick, Ban and Timeout Members                                                | Moderation                                                   |
| Manage Messages, Pin Messages                                                | Purge, anti-spam, pinning the privacy notice                 |
| Manage Webhooks, Manage Server                                               | Discord sends webhook and invite events only with these      |
| Add Reactions, Create Public Threads, Create Private Threads, Connect, Speak | A bot can only lock what it is allowed to do itself          |

Administrator is not required. The bot cannot see private channels unless you give it access, and recovery can only restore permissions that the bot has itself. If you want both to cover everything, give it Administrator.

## Commands

`/help` lists the commands that you are allowed to use. Some examples:

```
/warn member:@sam reason:Spamming links
/timeout member:@sam duration:2h reason:Kept going
/ban user:123456789012345678 duration:7d reason:Raid account
/case list user:@sam
/case edit number:12 reason:Wrong person, see case 13
/escalation set warnings:3 action:Timeout duration:1d within-days:30
/automod spam enabled:True action:Timeout max-messages:7 window:6
/purge count:50 from:@sam reason:Spam

/profile member:@sam period:Last 30 days
/leaderboard by:Voice time period:Last 7 days
/trends period:Last 30 days
/export data:Daily activity per member period:Last 30 days

/snapshot create
/lockdown start reason:Raid
/recover snapshot:4 recreate-missing:True

/onboarding channels welcome:#hello goodbye:#hello
/rolemenu create title:Games style:Dropdown list
/birthday set month:March day:14
/birthday set month:March day:14 member:@sam
/birthday list
/weather place:Toronto
/status uptime:Last 30 days
/nowplaying
/jellyfin link
/wrapped member:@sam year:2026
/owner health
/owner set-status text:over the server activity:Watching state:Idle
/owner clear-status
```

`/owner set-status` changes the bot's own status, which is the same in every server and stays after a restart. `/status` is something else: it shows your services.

Members can also be warned by right-clicking them or their message.

Every command checks its permission in one place, even when a server's own settings show the command to more people. Commands that act on another channel also need the permission there. Bans, purges, lockdowns, recoveries and data deletion ask for confirmation and are recorded.

### Birthdays

Choose the channel with `/settings birthdays`. On the day, the bot congratulates people there at 9:00 in the server's time zone, or as soon as it is running again that day. Members save their own birthday with `/birthday set`. People with Manage Server can do it for someone else with the `member` option, and `/birthday remove` works the same way. Each server has its own list, and the year is not asked. A birthday on February 29 is celebrated on February 28 when there is no leap year.

### Lockdown and recovery

- **Lockdown** takes away only the permissions to write, react, open threads, connect and speak. It saves the previous permissions first, and `/lockdown lift` puts exactly those back. Roles with staff permissions can keep talking.
- **Snapshots** of all channel settings and permissions are made every 6 hours, before every lockdown and recovery, and with `/snapshot create`.
- **Recovery** shows what would change. An administrator must approve it. It edits channels in place and never deletes one. Deleted channels are created again only if you ask for it, at most 25 at a time.

## What is recorded

| Category                                    | Examples                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Messages                                    | Text, edits, deletions, pins, poll votes, names and sizes of attachments                                                        |
| Reactions                                   | Added and removed                                                                                                               |
| Voice                                       | Joins, moves, leaves, time in call, streaming, camera, mute. Never audio                                                        |
| Presence                                    | Status and activities, with sessions per game                                                                                   |
| Members                                     | Joins, leaves, nicknames, roles, timeouts, boosts                                                                               |
| Server                                      | Channels, threads, roles, permissions, emoji, stickers, sounds, invites, webhooks, events, stages, AutoMod, and server settings |
| Jellyfin, only for members who linked it    | Titles they watched, when and for how long                                                                                      |
| Birthdays                                   | Day and month, if the member or an admin saved it                                                                               |
| Moderation, commands, onboarding, audit log | Cases, command usage, completion, and every audit log entry                                                                     |

Direct messages, typing indicators, and servers outside `AUTHORIZED_GUILD_IDS` are never recorded.

**How exact it is.** The bot reports what it observed, and never fills in what it did not see:

- A session that was running when the bot connected is marked as "start not observed", and only the observed part counts.
- When the bot was away, the sessions end at the last moment it saw them. The gap is stored, and reports show how much time they cover.
- After a gap, the bot fetches missed messages, up to 1,000 per channel, and marks them as recovered. Discord keeps no history of voice and presence, so those stay missing.
- Discord can deliver an event twice. Every message is counted once.

### Privacy

- Message text is stored for 90 days and events for 365 days. Change this with `/settings retention`. Daily totals stay until deleted.
- `/settings content` turns text storage off, or excludes channels. `/settings recording` turns off whole categories.
- Watch history from Jellyfin stays until the member uses `/jellyfin unlink` or an admin deletes it.
- Admins delete data with `/data delete-member` and `/data delete-content`. Moderation cases stay.
- Posts in a log channel are ordinary Discord messages. Retention and deletion do not reach them. `/settings content show-in-log-channel:False` keeps message text out of them. Only people in `OWNER_IDS` can choose log channels or turn quoting on.

> [!IMPORTANT]
> Discord's [Developer Policy](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy) forbids using its data to profile users. Activity profiles, above all the ones built from presence and games, come close to that line. Make sure every member knows what is recorded, and turn the `presence` category off if you do not need it. Privacy law may also apply to you as the person who stores this data.

## Limits set by Discord

- Messages older than 14 days cannot be deleted in bulk, so `/purge` skips them. Timeouts last at most 28 days.
- Messages of a deleted channel cannot be recovered. A recreated channel gets a new id, and forum tags are not restored.
- Discord hides the names and settings of channels the bot cannot view. Those are left out of snapshots, locks and recovery.
- The text of an old message that was edited or deleted is only known if the bot saw it before.
- The audit log merges some repeated actions into one entry, such as deleting several messages of one person.
- Members can hide their activity in Discord. Then no game time is seen.
- Bots learn that someone left, but not whether they were kicked. That comes from the audit log.

## Development

```bash
npm ci
cp .env.example .env            # set DATABASE_URL to use the same password as POSTGRES_PASSWORD
docker compose up -d db
npm run db:deploy               # reads DATABASE_URL from the environment, see below
npm run deploy                  # registers commands
npm run dev                     # restarts on every change
```

Prisma does not read `.env` by itself. Load it into your shell first with `set -a; source .env; set +a`.

| Command                               | Purpose                                           |
| ------------------------------------- | ------------------------------------------------- |
| `npm run typecheck`, `lint`, `format` | Check types, check style, fix formatting          |
| `npm run build`, `npm start`          | Compile to `dist`, run the result                 |
| `npm test`, `npm run test:coverage`   | Run all tests, also show which code they reach    |
| `npm run db:migrate -- --name <name>` | Create a migration after changing `schema.prisma` |

Small tests of single functions are in `tests/unit`. The tests in `tests/scenarios` start the real bot against a simulated Discord and use it the way people do: they run commands, press buttons, fill in forms, and read the answers. `tests/support/world.ts` has the helpers for writing more.

The scenarios are skipped without a database. Its name must contain `test`, because the tests empty it. They also create copies of it, named `xbftw_test_1` to `xbftw_test_4`, to run side by side:

```bash
docker compose exec db createdb -U xbftw xbftw_test
TEST_DATABASE_URL=postgresql://xbftw:PASSWORD@localhost:5432/xbftw_test npm test
```

### Structure

```
src/
  app.ts                  Creates every service once and connects them
  config/                 Environment variables and the settings of each server
  core/                   Commands, permissions, cooldowns, errors, embeds, database, write queues
  events/                 Discord events, translated into one internal event type
  pipeline/               Sends each event once to every handler
  features/<name>/        commands/ and components/ are loaded automatically
  services/integrations/  Clients for external APIs
prisma/                   Schema and migrations
tests/
  unit/                   Single functions, no database
  scenarios/              The whole bot, as members, moderators and admins use it
  support/                The simulated Discord, and people who use it
```

Discord events go through `EventPipeline`. Handlers for the message archive, event log, analytics, log channels, moderation and onboarding work independently, and an error in one does not stop the others. Handlers that record data are skipped for categories that are turned off. Writes are queued, sent in batches, and retried after a database outage without counting anything twice.

### Add a command

Create a file in `src/features/<feature>/commands/`, then register it with `npm run deploy`:

```ts
import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { success } from '../../../core/ui.js';

export default slashCommand({
  category: 'general',
  permissions: ['ManageMessages'],
  cooldown: 5,
  data: new SlashCommandBuilder().setName('ping').setDescription('Check that the bot answers'),
  async execute({ client }, interaction) {
    await interaction.reply({ embeds: [success('Pong', `${client.ws.ping} ms`)] });
  },
});
```

Buttons, menus and forms work the same way with `component` and `modal`, in `components/`.

### Add an event

Export a `gatewayEvent` from a file in `src/events/`. To log it, add its type to `src/pipeline/events.ts` and publish it to the pipeline.

### Add an external API

Copy `src/services/integrations/weather.ts` and add the class to `index.ts` next to it. The shared `HttpClient` handles timeouts, retries, rate limits and response validation, and `TtlCache` keeps results. Add an API key to `src/config/env.ts` and `.env.example`, and read it only there.
