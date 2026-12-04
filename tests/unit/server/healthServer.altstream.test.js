// tests/unit/server/healthServer.altstream.test.js
// POST /altstream/event hands the body to the AltStream handler byte for byte, since the
// signature covers the raw bytes.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/eventsub.js', () => ({ eventSubHandler: jest.fn() }));
jest.mock('../../../src/components/altstream/webhook.js', () => ({
    altstreamEventHandler: jest.fn(async (req, res) => { res.writeHead(200); res.end(); }),
}));
jest.mock('../../../src/lib/cloudTasks.js', () => ({ verifyTaskRequest: jest.fn() }));
jest.mock('../../../src/components/twitch/adSchedulePoller.js', () => ({ handleAdNotificationTask: jest.fn() }));
jest.mock('../../../src/lib/secretManager.js', () => ({
    getSecretManagerStatus: jest.fn(() => ({ initialized: true, mode: 'mock' })),
    getSecretValue: jest.fn(),
}));
jest.mock('../../../src/components/customCommands/previewService.js', () => ({
    generatePreview: jest.fn(),
    validatePreviewRequest: jest.fn(),
}));

import { createHealthServer, closeHealthServer } from '../../../src/server/healthServer.js';
import { altstreamEventHandler } from '../../../src/components/altstream/webhook.js';
import { eventSubHandler } from '../../../src/components/twitch/eventsub.js';

describe('POST /altstream/event', () => {
    let server;
    let baseUrl;

    beforeAll(async () => {
        server = await createHealthServer({ port: 0, isDev: false, getIsFullyInitialized: () => true });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await closeHealthServer(server);
    });

    test('passes the raw body and headers to the AltStream handler', async () => {
        // Unusual spacing and non-ASCII text must survive untouched.
        const body = '{"id":"as:chan:message:1",  "platform":"altstream","event":{"text":"héllo 👋"}}';
        const res = await fetch(`${baseUrl}/altstream/event`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Wildcat-Event-Id': 'as:chan:message:1' },
            body,
        });

        expect(res.status).toBe(200);
        expect(altstreamEventHandler).toHaveBeenCalledTimes(1);
        const [req, , rawBody] = altstreamEventHandler.mock.calls[0];
        expect(Buffer.isBuffer(rawBody)).toBe(true);
        expect(rawBody.toString('utf8')).toBe(body);
        expect(req.headers['x-wildcat-event-id']).toBe('as:chan:message:1');
        expect(eventSubHandler).not.toHaveBeenCalled();
    });
});
