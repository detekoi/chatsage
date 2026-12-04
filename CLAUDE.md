# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands
- Run: `npm start` or `npm run dev` (watch mode)
- Lint: `npm run lint`
- Test: `npm test` (all) or `npx jest tests/unit/components/twitch/helixClient.test.js` (one file)

## Code Style
- **Language**: ES Modules with explicit `.js` extensions in imports
- **Naming**: camelCase for variables/functions, descriptive names
- **Format**: Indent with 4 spaces
- **Promises**: Prefer async/await over Promise chains
- **Logging**: Use logger.{level} with object context where appropriate

## Architecture Guidelines
- Command pattern for Twitch chat commands
- Component-based architecture with clean separation of concerns
- Use context manager for stream information
- Explicit error handling for external API calls

## Development Rules
- All Twitch API calls must use `helixClient.js` (never direct axios)
- All bot messages must use `enqueueMessage()` from `ircSender.js` (never `ircClient.say()`)
- All logging must use centralized `logger` from `src/lib/logger.js`
- Access configuration only via `src/config/index.js` (never `process.env`)
- Channel-scoped Firestore documents (memories, quotes, timers, custom commands, command settings, auto-chat, language, game configs, personas) are keyed by the broadcaster's ID, never by login name. The ID is the Twitch user ID, or `as:<AltStream user ID>` for an AltStream channel. Resolve the key with `channelDocKey(channelName)` from `src/lib/channelKey.js` (throws for a channel with no known ID rather than falling back to the name) and map a document back to a login with `channelNameForDocKey(docId, data)`. Store the login on the parent doc as `channelName` for readability only. The web UI (`chatsage-web-ui/functions/src/utils/channelKey.ts`) writes the same keys, so a change to the scheme lands in both repos together; `scripts/migrate-channel-keys.js` copies legacy login-keyed docs
- Chatter-scoped data (memory subjects and opt-outs, game player stats, translation settings, check-in counters) is identified by the chatter's ID, never by login. The ID is the Twitch user ID, or `as:<author id>` on AltStream: `tags['user-id']` on chat messages and commands (`user.id` there is the *message* ID), `event.user_id` on EventSub events. Resolve a login typed in chat ("!hug @bob") with `resolveUserIds()` from `src/lib/userIdentity.js` (chat-learned cache, then Helix; unresolved logins are simply absent) and handle the not-found case rather than falling back to the login. Store the login only as a display/alias field (`login`, memory `subjects`). Per-channel keys inside such docs use the broadcaster ID (`channelDocKey`). `scripts/migrate-user-ids.js` moves legacy login-keyed data
- Several Cloud Run instances can run at once, and each channel is leased to one of them (`src/lib/channelOwnership.js`); webhooks for a channel another instance owns are forwarded through `src/lib/channelInbox.js`. Any loop or scheduler that acts in a channel on its own (timers, auto-chat, ad polling, anything new of that kind) must skip channels where `ownsChannel(channelName)` is false, and a post that must happen once per occurrence should also claim it in Firestore (`claimTimerRun`, `isDuplicateEvent`) to cover the brief overlap while a channel changes hands. Ownership is off outside Cloud Run (`CHANNEL_OWNERSHIP_ENABLED` overrides), where `ownsChannel()` is always true
- The bot serves two platforms: `twitch` and `altstream`. Helpers are in `src/lib/platform.js`. Twitch values stay bare. An AltStream channel is `as:<login>` in memory, its Firestore key is `as:<AltStream user ID>`, and its chatter ID is `as:<author id>`. A `managedChannels` document carries `platform` and `platformUserId`, and `channelName` stays the bare login. Use `platformOf`, `withPlatform`, `stripPlatform`, and `channelSupports` (a capability map). Do not assume that an ID is numeric or that a login is a Twitch login. A loop that calls Twitch must skip non-Twitch channels. `getActiveManagedChannels()` returns Twitch channels by default, and `{ platform: null }` returns all
- Every AltStream API call goes through `src/components/altstream/altstreamClient.js`. Chat and events arrive as signed webhooks on `POST /altstream/event` from the event proxy (`yt-chat-proxy`). The envelope `id` is opaque, and the bot drops an `id` that it has seen. The bot ignores event types that it does not know. Live state comes from `stream.online`, `stream.update`, and `stream.offline` events that carry an `isLive` flag. The bot token of each channel is in `users/{as:<id>}/private/altstream`. Never log it. AltStream messages use their own queue in `ircSender.js`, so keep using `enqueueMessage()`. At startup and on each `managedChannels` change, `proxySubscriptions.js` subscribes the proxy to the active channels. `node scripts/approve-altstream-channel.js <login>` approves a channel by writing `altstreamApprovals/{login}`, `--revoke` removes the approval, and `--list` lists them. The first sign-in deletes the approval. To remove a channel that signed in, delete its `managedChannels` document
- For AltStream in chat code: use `botLoginFor(channelName)` and `isBotUser(channelName, login)` from `src/lib/botIdentity.js`, not `config.twitch.username`. Call `qualifyFor(channelName, login)` before `resolveUserIds`, `resolveSubjects`, and `getUserPronouns`. New LLM prompt text takes the platform name from the prompt builders in `prompts.js`, so never write "Twitch" in it. AltStream check-in uses the reward in `altstreamRewardId`. If the check-in works, the bot fulfills the redemption. If it fails, the bot refunds the redemption. A command that needs a Twitch-only feature tests `channelSupports` and replies that it is not available
- Use `getContextManager()` for stream/chat context and user state. Focused modules within `context/` (channelActivity, liveStatus) may manage their own state when they expose a clean API. Component managers (timers, auto-chat, trivia, geo) may maintain their own operational state (caches, scheduling, game progress)
- LLM responses to user messages should go through `sendBotResponse()` from `botResponseHandler.js`. Unsolicited bot-initiated messages (auto-chat, timers, game announcements) use `enqueueMessage()` directly
- Long-term channel memory (lore, in-jokes, regulars) lives in `src/components/memory/`. Go through `memoryManager.js` (`retrieveMemories`, `saveMemory`, `forgetByQuery`, `forgetUser`) rather than touching `memoryStorage.js` directly, so the per-channel cache stays in sync. Memory is on by default; honour the channel opt-out (`isMemoryEnabled`) and per-user opt-out (`isUserOptedOut(channel, userId)`) in any new capture path, and hand retrieved memories to the LLM as `ephemeralContext`, never via the system instruction or session history. A memory's identity is its `subjectIds` (user ID → login at save time); `subjects` are only names to recognise in text
- De-Slop is a per-channel switch (`!deslop`, dashboard Bot tab) that makes LLM-written chat text plainer. It is off by default. The setting is in `channelResponseStyles/{broadcasterId}` (`src/components/context/responseStyleStorage.js`), and the web UI writes the same document. A new LLM call that writes chat text must build its system instruction with a builder from `src/components/llm/gemini/prompts.js`. The builders add the rules. The call must also pass its output through `applyDeslop(channelName, text)` from `src/lib/deslop.js`. A `summarizeText()` call for a channel must pass `summaryStyleOptions(channelName)`. Do not use `applyDeslop` on text that a person typed (quotes, static custom commands). The rules are adapted from Humanizer (MIT). Keep the credit in `THIRD_PARTY_NOTICES.md`
- Fixed user-facing chat strings belong in `src/locales/en.js`. Command handlers send them with `sendLocalized(channel, key, params, englishFallback, options)` from `src/lib/localizedMessage.js` (a thin wrapper over `enqueueMessage()`), or `sendLocalizedResult(channel, result, options)` for a manager result carrying `messageKey`/`messageParams`; game formatters take a trailing `lang` and use `t()` from `src/lib/i18n.js` directly. Both return the English fallback for an uncatalogued language, so it still reaches the runtime translator. After editing `en.js`, run `npm run i18n:translate` (`npm run i18n:translate:webui` for the dashboard catalogs). Dynamic text (LLM replies, generated game content, user-authored quotes) keeps using `translationUtils.js` as before

## Written Documentation

All written documentation must pass through the Simple English skill: https://github.com/AminBlg/SimpleEnglish. Documentation includes docs pages, READMEs, `CLAUDE.md` files, help text in the UI, and commit messages.

1. Before you write documentation, read `skills/simple-english/SKILL.md` in that repository. If the skill is not installed, clone the repository first.
2. Write the English text, then translate it. A translation follows the English text and does not get its own rewrite.
3. Before you commit, lint the English text with `python3 evals/ste_lint.py --type descriptive <file>` from the skill repository. For steps, use `--type procedural`.
4. If the linter reports a violation, correct the text and lint it again.

The rules do not apply to code, identifiers, or the chat messages that the bot writes in its own voice. The skill does not cover brand writing, and those messages are brand writing.
