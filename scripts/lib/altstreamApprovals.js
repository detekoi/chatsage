// scripts/lib/altstreamApprovals.js
// The logic behind scripts/approve-altstream-channel.js, kept apart so tests can load it.
// The dashboard reads the same collection (ALTSTREAM_APPROVALS_COLLECTION in
// chatsage-web-ui/functions/src/config/constants.ts).

import { FieldValue } from '@google-cloud/firestore';
import { PLATFORM_ALTSTREAM, isValidLogin } from '../../src/lib/platform.js';

export const APPROVALS_COLLECTION = 'altstreamApprovals';
const DEFAULT_PROJECT = 'streamsage-bot';
export const USAGE = 'Usage: node scripts/approve-altstream-channel.js <login> [--revoke] | --list  [--project <id>]';

/**
 * Reads the command line.
 * @param {string[]} args
 * @returns {{mode: 'approve'|'revoke'|'list', login: string|null, projectId: string}|{error: string}}
 */
export function parseArgs(args, env = process.env) {
    const projectIdx = args.indexOf('--project');
    const projectValue = projectIdx !== -1 ? args[projectIdx + 1] : undefined;
    if (projectIdx !== -1 && (!projectValue || projectValue.startsWith('-'))) {
        return { error: '--project requires a project ID' };
    }
    const projectId = projectValue || env.GOOGLE_CLOUD_PROJECT || DEFAULT_PROJECT;
    const positional = args.filter((arg, i) => !arg.startsWith('-') && (projectIdx === -1 || i !== projectIdx + 1));
    const unknown = args.filter(arg => arg.startsWith('-') && !['--revoke', '--list', '--project'].includes(arg));
    if (unknown.length) return { error: `Unknown option: ${unknown[0]}` };

    if (args.includes('--list')) {
        if (positional.length || args.includes('--revoke')) return { error: '--list takes no login and no --revoke' };
        return { mode: 'list', login: null, projectId };
    }
    if (positional.length !== 1) return { error: 'Give exactly one AltStream login' };

    // A pasted link or "@name" is accepted; the stored key is the bare lowercase login.
    const login = positional[0].trim().replace(/^https?:\/\/[^/]+\//i, '').replace(/^@/, '').replace(/\/+$/, '').toLowerCase();
    if (!isValidLogin(PLATFORM_ALTSTREAM, login)) return { error: `Not a valid AltStream login: ${positional[0]}` };
    return { mode: args.includes('--revoke') ? 'revoke' : 'approve', login, projectId };
}

/**
 * Runs one command against a Firestore client.
 * @param {import('@google-cloud/firestore').Firestore} db
 * @param {{mode: string, login: string|null}} command
 * @param {(line: string) => void} [print]
 */
export async function run(db, { mode, login }, print = console.log) {
    const collection = db.collection(APPROVALS_COLLECTION);

    if (mode === 'list') {
        const snap = await collection.get();
        if (snap.empty) {
            print('No AltStream approvals.');
            return [];
        }
        const rows = snap.docs.map(doc => {
            const approvedAt = doc.data()?.approvedAt;
            const when = typeof approvedAt?.toDate === 'function' ? approvedAt.toDate().toISOString() : 'unknown time';
            return { login: doc.id, approvedAt: when };
        }).sort((a, b) => a.login.localeCompare(b.login));
        for (const row of rows) print(`${row.login}  (approved ${row.approvedAt})`);
        return rows;
    }

    const ref = collection.doc(login);
    const existing = await ref.get();

    if (mode === 'revoke') {
        if (!existing.exists) {
            print(`${login} has no approval. Nothing to do.`);
            return false;
        }
        await ref.delete();
        print(`Removed the approval for ${login}. If the channel already signed in, it stays in managedChannels.`);
        return true;
    }

    if (existing.exists) {
        print(`${login} is already approved. Nothing changed.`);
        return false;
    }
    await ref.set({ approvedAt: FieldValue.serverTimestamp() });
    print(`Approved ${login}. The owner can now sign in to the dashboard with AltStream.`);
    return true;
}
