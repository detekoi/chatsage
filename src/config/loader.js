import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs'; // Import fs to check if file exists

// Assume the process runs from the project root (where package.json is)
const projectRoot = process.cwd();
const envPath = path.resolve(projectRoot, '.env');

// Check if the .env file actually exists at that path before trying to load it
// Absent (CI, Cloud Run), the process relies on system environment variables.
if (fs.existsSync(envPath)) {
    console.log(`[ConfigLoader] Loading .env file from: ${envPath}`); // Optional: for debugging
    dotenv.config({ path: envPath });
}

/**
 * Loads, validates, and exports application configuration.
 */
/**
 * Reads a secret given as an env var that holds either a path to a mounted
 * secret file (Cloud Run) or the value itself (local development).
 * @param {string|undefined} source
 * @returns {string|null}
 */
function readSecretSource(source) {
    if (!source) return null;
    const value = fs.existsSync(source) ? fs.readFileSync(source, 'utf8').trim() : source.trim();
    return value || null;
}

function loadConfig() {
    const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();

    const requiredEnvVars = [
        'TWITCH_BOT_USERNAME',
        'TWITCH_CLIENT_ID',
        'TWITCH_CLIENT_SECRET',
        'GEMINI_API_KEY',
        'OPENAI_API_KEY',
    ];


    const missingEnvVars = requiredEnvVars.filter(key => !(key in process.env) || process.env[key] === '');

    if (missingEnvVars.length > 0) {
        throw new Error(
            `Missing required environment variables: ${missingEnvVars.join(', ')}`
        );
    }
    // Channel list is now loaded from Firestore in src/bot.js. Env-based channel
    // configuration is optional and no longer enforced here.


    const config = {
        // LLM Engine Selection
        llm: {
            provider,
        },

        // OpenAI API
        openai: {
            apiKey: process.env.OPENAI_API_KEY,
            modelId: process.env.OPENAI_MODEL_ID || 'gpt-6-luna',
            liteModelId: process.env.OPENAI_LITE_MODEL_ID || 'gpt-6-luna',
            reasoningEffort: process.env.OPENAI_REASONING_EFFORT || 'low',
            liteReasoningEffort: process.env.OPENAI_LITE_REASONING_EFFORT || 'none',
        },

        // Twitch Bot Account
        twitch: {
            username: process.env.TWITCH_BOT_USERNAME,
            // Channels list: can be provided via TWITCH_CHANNELS env for local dev
            channels: process.env.TWITCH_CHANNELS
                ? process.env.TWITCH_CHANNELS.split(',').map(ch => ch.trim()).filter(ch => ch)
                : [],
            clientId: process.env.TWITCH_CLIENT_ID,
            // Local development only: skip EventSub signature verification.
            eventSubBypass: process.env.EVENTSUB_BYPASS === '1' || process.env.EVENTSUB_BYPASS === 'true',
            clientSecret: process.env.TWITCH_CLIENT_SECRET,
            // Bot account's user refresh token (announcements need a user token)
            // Trimmed: secrets added with a shell here-string (<<<) end in a newline
            botRefreshToken: process.env.TWITCH_BOT_REFRESH_TOKEN?.trim() || null,
            publicUrl: process.env.PUBLIC_URL,
        },

        // Google Gemini API
        gemini: {
            apiKey: process.env.GEMINI_API_KEY,
            modelId: process.env.GEMINI_MODEL_ID || 'gemini-3-flash-preview',
            liteModelId: process.env.GEMINI_LITE_MODEL_ID || 'gemini-flash-lite-latest',
        },

        // Application Behavior
        app: {
            streamInfoFetchIntervalMs: (parseInt(process.env.STREAM_INFO_FETCH_INTERVAL_SECONDS, 10) || 120) * 1000,
            logLevel: process.env.LOG_LEVEL || 'info',
            prettyLog: process.env.PINO_PRETTY_LOGGING === 'true',
            nodeEnv: process.env.NODE_ENV || 'development',
            // Cloud Run sets these on every revision; nothing else does.
            isCloudRun: !!(process.env.K_SERVICE || process.env.K_REVISION || process.env.K_CONFIGURATION),
            revision: process.env.K_REVISION || null,
        },

        // Multi-instance coordination. Each channel is leased to one instance,
        // which runs its timers, auto-chat, games and chat context; webhooks
        // landing elsewhere are forwarded through a Firestore inbox. On by
        // default on Cloud Run, off locally so a dev process sharing the
        // production Firestore never takes channels away from production.
        cluster: {
            channelOwnershipEnabled: process.env.CHANNEL_OWNERSHIP_ENABLED
                ? process.env.CHANNEL_OWNERSHIP_ENABLED === 'true'
                : !!(process.env.K_SERVICE || process.env.K_REVISION || process.env.K_CONFIGURATION),
        },


        // Web UI Configuration (for ad schedule polling)
        webui: {
            baseUrl: process.env.WEBUI_BASE_URL || 'https://us-central1-streamsage-bot.cloudfunctions.net',
            internalToken: process.env.WEBUI_INTERNAL_TOKEN || null,
        },

        // Cloud Tasks (durable scheduling that survives scale-to-zero).
        // When targetUrl is unset (local dev), schedulers fall back to in-process timers.
        cloudTasks: {
            projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT || null,
            location: process.env.CLOUD_TASKS_LOCATION || 'us-central1',
            queue: process.env.CLOUD_TASKS_QUEUE || 'scheduled-messages',
            targetUrl: process.env.CLOUD_TASKS_TARGET_URL || null,
            invokerServiceAccount: process.env.CLOUD_TASKS_INVOKER_SA || null,
        },

        // AltStream (second chat platform). Every key is optional: with no
        // webhookSecret the /altstream/event route answers 503, and with no
        // proxyUrl/proxyAdminSecret the subscription reconcile is skipped.
        altstream: {
            apiBaseUrl: (process.env.ALTSTREAM_API_BASE || process.env.ALTSTREAM_API_BASE_URL || 'https://altstream.online').replace(/\/+$/, ''),
            webhookSecret: null, // set below from ALTSTREAM_WEBHOOK_SECRET
            proxyUrl: process.env.ALTSTREAM_PROXY_URL ? process.env.ALTSTREAM_PROXY_URL.replace(/\/+$/, '') : null,
            proxyAdminSecret: null, // set below from ALTSTREAM_PROXY_ADMIN_SECRET
            // Local development only: AltStream logins to switch on in this process.
            // Their managedChannels documents stay isActive:false, like TWITCH_CHANNELS.
            devChannels: process.env.ALTSTREAM_CHANNELS
                ? process.env.ALTSTREAM_CHANNELS.split(',').map(ch => ch.trim().toLowerCase()).filter(ch => ch)
                : [],
        },

        // Long-term channel memory (lore, in-jokes, regulars). Kill switch only.
        memory: {
            enabled: process.env.MEMORY_ENABLED !== 'false',
        },

        // Emote Description (Vision)
        emote: {
            geminiModel: process.env.EMOTE_GEMINI_MODEL || 'gemini-flash-lite-latest',
            cdnUrl: 'https://static-cdn.jtvnw.net/emoticons/v2',
            timeoutMs: 8000,
            animatedTimeoutMs: 12000,
        },
    };

    // Validate interval is a positive number
    if (isNaN(config.app.streamInfoFetchIntervalMs) || config.app.streamInfoFetchIntervalMs <= 0) {
        console.warn(`Invalid STREAM_INFO_FETCH_INTERVAL_SECONDS. Using default 120 seconds.`);
        config.app.streamInfoFetchIntervalMs = 120 * 1000;
    }

    const eventSubSecretSource = process.env.TWITCH_EVENTSUB_SECRET;
    if (eventSubSecretSource && fs.existsSync(eventSubSecretSource)) {
        // In Cloud Run, the env var is a path to a file. Read it.
        config.twitch.eventSubSecret = fs.readFileSync(eventSubSecretSource, 'utf8').trim();
    } else {
        // For local dev, the env var holds the secret value directly.
        config.twitch.eventSubSecret = eventSubSecretSource;
    }

    // Same pattern for the AltStream secrets: a mounted file path in Cloud Run,
    // the value itself locally. Unset stays null.
    config.altstream.webhookSecret = readSecretSource(process.env.ALTSTREAM_WEBHOOK_SECRET);
    config.altstream.proxyAdminSecret = readSecretSource(process.env.ALTSTREAM_PROXY_ADMIN_SECRET);


    return config;
}

// Export the result of the function, not the function itself
export default loadConfig();