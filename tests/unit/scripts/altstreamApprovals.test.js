// tests/unit/scripts/altstreamApprovals.test.js
import { APPROVALS_COLLECTION, parseArgs, run } from '../../../scripts/lib/altstreamApprovals.js';

function fakeDb(initial = {}) {
    const docs = new Map(Object.entries(initial));
    const db = {
        docs,
        collection: jest.fn((name) => ({
            get: async () => {
                const list = [...docs.entries()].map(([id, data]) => ({ id, data: () => data }));
                return { empty: list.length === 0, docs: list };
            },
            doc: (id) => ({
                get: async () => ({ exists: docs.has(id), data: () => docs.get(id) }),
                set: async (data) => { docs.set(id, data); },
                delete: async () => { docs.delete(id); },
            }),
            name,
        })),
    };
    return db;
}

describe('parseArgs', () => {
    it('reads approve, revoke and list', () => {
        expect(parseArgs(['ParfaitFair'], {})).toEqual({ mode: 'approve', login: 'parfaitfair', projectId: 'streamsage-bot' });
        expect(parseArgs(['@bob', '--revoke'], {})).toEqual({ mode: 'revoke', login: 'bob', projectId: 'streamsage-bot' });
        expect(parseArgs(['--list', '--project', 'p1'], {})).toEqual({ mode: 'list', login: null, projectId: 'p1' });
        expect(parseArgs(['https://altstream.online/bob/'], { GOOGLE_CLOUD_PROJECT: 'env-proj' }))
            .toEqual({ mode: 'approve', login: 'bob', projectId: 'env-proj' });
    });

    it('refuses bad input', () => {
        expect(parseArgs([], {})).toHaveProperty('error');
        expect(parseArgs(['bad-name'], {})).toHaveProperty('error');
        expect(parseArgs(['a', 'b'], {})).toHaveProperty('error');
        expect(parseArgs(['bob', '--list'], {})).toHaveProperty('error');
        expect(parseArgs(['bob', '--force'], {})).toHaveProperty('error');
        expect(parseArgs(['bob', '--project'], {})).toHaveProperty('error');
    });
});

describe('run', () => {
    const print = jest.fn();

    it('creates altstreamApprovals/{login} with approvedAt', async () => {
        const db = fakeDb();
        expect(await run(db, { mode: 'approve', login: 'bob' }, print)).toBe(true);
        expect(db.collection).toHaveBeenCalledWith(APPROVALS_COLLECTION);
        expect(APPROVALS_COLLECTION).toBe('altstreamApprovals');
        expect(Object.keys(db.docs.get('bob'))).toEqual(['approvedAt']);
        // Approving twice changes nothing.
        expect(await run(db, { mode: 'approve', login: 'bob' }, print)).toBe(false);
    });

    it('revokes an approval and reports a missing one', async () => {
        const db = fakeDb({ bob: { approvedAt: null } });
        expect(await run(db, { mode: 'revoke', login: 'bob' }, print)).toBe(true);
        expect(db.docs.has('bob')).toBe(false);
        expect(await run(db, { mode: 'revoke', login: 'bob' }, print)).toBe(false);
    });

    it('lists approvals in login order', async () => {
        const when = new Date('2026-12-01T00:00:00Z');
        const db = fakeDb({ zed: { approvedAt: { toDate: () => when } }, amy: { approvedAt: null } });
        expect(await run(db, { mode: 'list' }, print)).toEqual([
            { login: 'amy', approvedAt: 'unknown time' },
            { login: 'zed', approvedAt: '2026-12-01T00:00:00.000Z' },
        ]);
        expect(await run(fakeDb(), { mode: 'list' }, print)).toEqual([]);
    });
});
