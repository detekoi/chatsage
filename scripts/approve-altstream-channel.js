#!/usr/bin/env node

/**
 * scripts/approve-altstream-channel.js
 *
 * Approves an AltStream channel for ChatSage. The dashboard checks
 * altstreamApprovals/{login} when the channel's owner signs in for the first
 * time; the document existing is the approval. That first sign-in creates
 * managedChannels/as:<id> and deletes the approval. To remove a channel that
 * signed in, delete its managedChannels document. --list shows only the
 * approvals that are not used yet.
 *
 * Usage:
 *   node scripts/approve-altstream-channel.js <login>            Approve a channel
 *   node scripts/approve-altstream-channel.js <login> --revoke   Remove an approval
 *   node scripts/approve-altstream-channel.js --list             List approvals
 *
 * Options:
 *   --project <id>   Firestore project. Default: GOOGLE_CLOUD_PROJECT, else streamsage-bot.
 *
 * Revoking only removes the approval. A channel that already signed in stays in
 * managedChannels; switch it off or delete that document separately.
 */

import { Firestore } from '@google-cloud/firestore';
import { USAGE, parseArgs, run } from './lib/altstreamApprovals.js';

async function main() {
    const command = parseArgs(process.argv.slice(2));
    if (command.error) {
        console.error(command.error);
        console.error(USAGE);
        process.exit(1);
    }
    const db = new Firestore({ projectId: command.projectId });
    console.log(`Project: ${command.projectId}`);
    await run(db, command);
}

main().catch((err) => {
    console.error('Fatal error:', err.message);
    process.exit(1);
});
