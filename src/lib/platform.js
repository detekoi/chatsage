// src/lib/platform.js
//
// Which streaming platform a channel, Firestore key or chatter belongs to.
//
// The bot started on Twitch only, and every identifier in it is a bare Twitch
// value: channel logins ('foo', '#foo'), broadcaster and chatter IDs ('12345'),
// and Firestore keys built from those IDs. Those stay exactly as they are, so
// no existing document moves. Every other platform qualifies its values with a
// prefix, which keeps them from ever colliding with a Twitch value:
//
//   value                 Twitch      AltStream
//   in-memory channel     foo         as:foo        ('#as:foo' in chat targets)
//   channel doc key       12345       as:usr_10492819
//   chatter id            67890       as:<author id>
//
// The TTS bot and both dashboards implement the same scheme, so a change here
// has to land in those repos too.

export const PLATFORM_TWITCH = 'twitch';
export const PLATFORM_ALTSTREAM = 'altstream';
export const PLATFORMS = Object.freeze([PLATFORM_TWITCH, PLATFORM_ALTSTREAM]);

export const ALTSTREAM_PREFIX = 'as:';

const PREFIXES = Object.freeze({
    [PLATFORM_TWITCH]: '',
    [PLATFORM_ALTSTREAM]: ALTSTREAM_PREFIX,
});

const DISPLAY_NAMES = Object.freeze({
    [PLATFORM_TWITCH]: 'Twitch',
    [PLATFORM_ALTSTREAM]: 'AltStream',
});

/**
 * Longest login per platform. The AltStream limit is not confirmed by AltStream
 * yet; this is the only place to change it.
 */
export const LOGIN_MAX_LENGTHS = Object.freeze({
    [PLATFORM_TWITCH]: 25,
    [PLATFORM_ALTSTREAM]: 40,
});

/** Login (handle) shape per platform, lowercase. */
export const LOGIN_PATTERNS = Object.freeze({
    [PLATFORM_TWITCH]: new RegExp(`^[a-z0-9_]{1,${LOGIN_MAX_LENGTHS[PLATFORM_TWITCH]}}$`),
    [PLATFORM_ALTSTREAM]: new RegExp(`^[a-z0-9_]{1,${LOGIN_MAX_LENGTHS[PLATFORM_ALTSTREAM]}}$`),
});

/**
 * Bare (unprefixed) user ID shape per platform. AltStream IDs are opaque
 * strings such as 'usr_10492819'; they never contain ':'.
 */
export const USER_ID_PATTERNS = Object.freeze({
    [PLATFORM_TWITCH]: /^\d+$/,
    [PLATFORM_ALTSTREAM]: /^[A-Za-z0-9_-]+$/,
});

/** Capability keys every platform answers. */
export const CAPABILITIES = Object.freeze([
    'cheers',
    'follows',
    'vip',
    'announcements',
    'ads',
    'followage',
    'rewardCreate',
    'sharedChat',
    'emoteFragments',
    'streamThumbnail',
    'externalPronouns',
]);

function _allCapabilities(value) {
    return Object.freeze(Object.fromEntries(CAPABILITIES.map(key => [key, value])));
}

const CAPABILITY_TABLE = Object.freeze({
    [PLATFORM_TWITCH]: _allCapabilities(true),
    [PLATFORM_ALTSTREAM]: _allCapabilities(false),
});

const NO_CAPABILITIES = _allCapabilities(false);

function _split(value) {
    const text = value === null || value === undefined ? '' : String(value).trim();
    const hash = text.startsWith('#') ? '#' : '';
    return { hash, body: hash ? text.slice(1) : text };
}

/**
 * The platform a value belongs to. Accepts a channel name with or without a
 * leading '#', a channel doc key, a chatter ID or a qualified login. A value
 * without a known prefix (including an empty one) is Twitch.
 * @param {*} value
 * @returns {'twitch'|'altstream'}
 */
export function platformOf(value) {
    const { body } = _split(value);
    return body.startsWith(ALTSTREAM_PREFIX) ? PLATFORM_ALTSTREAM : PLATFORM_TWITCH;
}

/**
 * Whether a value belongs to Twitch. Shorthand for the guards in Twitch-only code.
 * @param {*} value
 * @returns {boolean}
 */
export function isTwitch(value) {
    return platformOf(value) === PLATFORM_TWITCH;
}

/**
 * Removes the platform prefix. A leading '#' is kept, so '#as:foo' becomes
 * '#foo'. The result is trimmed; null and undefined become ''.
 * @param {*} value
 * @returns {string}
 */
export function stripPlatform(value) {
    const { hash, body } = _split(value);
    return hash + (body.startsWith(ALTSTREAM_PREFIX) ? body.slice(ALTSTREAM_PREFIX.length) : body);
}

/**
 * Qualifies a bare value for a platform. Idempotent: a value that already
 * carries a prefix is stripped first, so it is never prefixed twice. A leading
 * '#' stays in front ('#foo' becomes '#as:foo'). An empty value stays empty.
 * @param {string} platform
 * @param {*} raw
 * @returns {string}
 * @throws {TypeError} For an unknown platform.
 */
export function withPlatform(platform, raw) {
    if (!Object.prototype.hasOwnProperty.call(PREFIXES, platform)) {
        throw new TypeError(`Unknown platform "${platform}"`);
    }
    const bare = stripPlatform(raw);
    const hash = bare.startsWith('#') ? '#' : '';
    const body = hash ? bare.slice(1) : bare;
    return body ? `${hash}${PREFIXES[platform]}${body}` : bare;
}

/**
 * Qualifies a value for the platform of a channel. Returns `raw` untouched
 * (same value, same type) for a Twitch channel, so Twitch code paths that
 * pass through here see exactly what they saw before.
 *
 * The value is often text that a viewer typed. In a Twitch channel, a value
 * that carries the prefix of another platform ('as:bob', '@AS:bob') becomes
 * '', so a viewer cannot send a lookup to another platform.
 * @param {string} channelName - Channel name, with or without '#'.
 * @param {*} raw
 * @returns {*}
 */
export function qualifyFor(channelName, raw) {
    if (typeof raw !== 'string') return raw;
    const platform = platformOf(channelName);
    if (platform === PLATFORM_TWITCH) {
        const typed = raw.trim().replace(/^[@#]+/, '').toLowerCase();
        return platformOf(typed) === PLATFORM_TWITCH ? raw : '';
    }
    return withPlatform(platform, raw);
}

/**
 * @param {string} platform
 * @returns {string} 'Twitch', 'AltStream', or the platform key itself if unknown.
 */
export function platformDisplayName(platform) {
    return DISPLAY_NAMES[platform] || String(platform || '');
}

// Public channel page per platform. The AltStream address is assumed from the
// site's layout and not confirmed by AltStream.
const CHANNEL_URLS = Object.freeze({
    [PLATFORM_TWITCH]: (login) => `https://twitch.tv/${login}`,
    [PLATFORM_ALTSTREAM]: (login) => `https://altstream.online/${login}`,
});

/**
 * The public channel page for a login.
 * @param {string} platform
 * @param {string} login - Bare login.
 * @returns {string}
 */
export function channelUrl(platform, login) {
    const build = CHANNEL_URLS[platform];
    if (!build) throw new TypeError(`Unknown platform: ${platform}`);
    return build(stripPlatform(String(login || '')).toLowerCase());
}

/**
 * Whether a bare (unprefixed) lowercase login is valid on a platform.
 * @param {string} platform
 * @param {string} login
 * @returns {boolean}
 */
export function isValidLogin(platform, login) {
    const pattern = LOGIN_PATTERNS[platform];
    return !!pattern && typeof login === 'string' && pattern.test(login);
}

/**
 * Whether a value is a valid in-memory channel name: a lowercase login, qualified for its
 * platform ('foo', 'as:foo'). No leading '#' and no surrounding whitespace.
 * @param {*} value
 * @returns {boolean}
 */
export function isValidChannelName(value) {
    if (typeof value !== 'string' || value.startsWith('#') || value !== value.trim()) return false;
    return isValidLogin(platformOf(value), stripPlatform(value));
}

/**
 * Whether a bare (unprefixed) user ID is valid on a platform.
 * @param {string} platform
 * @param {string} id
 * @returns {boolean}
 */
export function isValidUserId(platform, id) {
    const pattern = USER_ID_PATTERNS[platform];
    return !!pattern && typeof id === 'string' && pattern.test(id);
}

/**
 * Whether a value is a platform-qualified user ID: a bare numeric Twitch ID,
 * or 'as:' followed by an AltStream ID. Channel doc keys have this shape too.
 * @param {*} value
 * @returns {boolean}
 */
export function isQualifiedUserId(value) {
    if (typeof value !== 'string' || value !== value.trim() || value.startsWith('#')) return false;
    return isValidUserId(platformOf(value), stripPlatform(value));
}

/**
 * What a platform supports. Unknown platforms support nothing.
 * @param {string} platform
 * @returns {Readonly<Record<string, boolean>>}
 */
export function platformCapabilities(platform) {
    return CAPABILITY_TABLE[platform] || NO_CAPABILITIES;
}

/**
 * Whether a channel's platform supports a capability.
 * @param {string} channelName - Channel name, with or without '#'.
 * @param {string} capability - One of CAPABILITIES.
 * @returns {boolean}
 * @throws {TypeError} For a capability key that does not exist (a typo).
 */
export function channelSupports(channelName, capability) {
    if (!CAPABILITIES.includes(capability)) {
        throw new TypeError(`Unknown platform capability "${capability}"`);
    }
    return platformCapabilities(platformOf(channelName))[capability] === true;
}
