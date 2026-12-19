import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Client } from '../../src/client/index.js';
import { SessionExpiredError, StreamableHTTPClientTransport, StreamableHTTPError } from '../../src/client/streamableHttp.js';
import { McpServer } from '../../src/server/mcp.js';
import { StreamableHTTPServerTransport } from '../../src/server/streamableHttp.js';
import {
    ErrorCode,
    JSONRPCMessage,
    JSONRPCRequest,
    LATEST_PROTOCOL_VERSION,
    LoggingMessageNotificationSchema,
    McpError
} from '../../src/types.js';
import { listenOnRandomPort } from '../helpers/http.js';

function jsonResponse(body: unknown, init?: { status?: number; headers?: Record<string, string> }): Response {
    return new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: {
            'content-type': 'application/json',
            ...(init?.headers ?? {})
        }
    });
}

function makeDeferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function parseBody(init?: RequestInit): JSONRPCMessage {
    return JSON.parse(String(init?.body)) as JSONRPCMessage;
}

function getHeader(init: RequestInit | undefined, name: string): string | null {
    return new Headers(init?.headers).get(name);
}

describe('Streamable HTTP automatic session recovery', () => {
    describe('end-to-end with real stateful McpServer restart', () => {
        let httpServer: Server;
        let baseUrl: URL;
        let currentMcpServer: McpServer | undefined;
        let currentServerTransport: StreamableHTTPServerTransport | undefined;
        let activeSessionId: string | undefined;
        let serverGeneration = 0;

        async function startFreshBackend(opts?: { serverVersion?: string; instructions?: string }) {
            if (currentMcpServer) {
                await currentMcpServer.close().catch(() => {});
            }
            serverGeneration++;
            const gen = serverGeneration;
            const mcpServer = new McpServer(
                { name: `stateful-server-v${gen}`, version: opts?.serverVersion ?? `${gen}.0.0` },
                {
                    capabilities: {
                        tools: {},
                        logging: {}
                    },
                    instructions: opts?.instructions ?? `instructions-v${gen}`
                }
            );

            mcpServer.tool('echo', 'Echo tool', async () => ({
                content: [{ type: 'text', text: `echo-from-gen-${gen}` }]
            }));

            const serverTransport = new StreamableHTTPServerTransport({
                sessionIdGenerator: () => randomUUID(),
                onsessioninitialized: id => {
                    activeSessionId = id;
                }
            });

            await mcpServer.connect(serverTransport);
            currentMcpServer = mcpServer;
            currentServerTransport = serverTransport;
            activeSessionId = undefined;
        }

        beforeEach(async () => {
            serverGeneration = 0;
            await startFreshBackend();
            httpServer = createServer(async (req, res) => {
                const reqSessionId = req.headers['mcp-session-id'];
                if (reqSessionId && reqSessionId !== activeSessionId) {
                    res.writeHead(404, { 'content-type': 'text/plain' });
                    res.end('Session not found');
                    return;
                }
                await currentServerTransport!.handleRequest(req, res);
            });
            baseUrl = await listenOnRandomPort(httpServer);
        });

        afterEach(async () => {
            if (currentMcpServer) {
                await currentMcpServer.close().catch(() => {});
                currentMcpServer = undefined;
            }
            await new Promise<void>(resolve => httpServer.close(() => resolve()));
        });

        it('recovers automatically after server restart, updates metadata, and retries tool call once', async () => {
            const client = new Client({ name: 'recovery-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(baseUrl, {
                requestInit: {
                    headers: { 'x-custom-client': 'agent-42' }
                }
            });

            await client.connect(transport);
            const firstSessionId = transport.sessionId;
            expect(firstSessionId).toBeDefined();
            expect(client.getServerVersion()).toEqual({ name: 'stateful-server-v1', version: '1.0.0' });
            expect(client.getInstructions()).toBe('instructions-v1');

            const firstResult = await client.callTool({ name: 'echo', arguments: {} });
            expect(firstResult.content).toEqual([{ type: 'text', text: 'echo-from-gen-1' }]);

            // Simulate server restart / session eviction
            await startFreshBackend({ serverVersion: '2.5.0', instructions: 'instructions-v2' });

            // Ordinary callTool should transparently recover and succeed without recreating Client
            const secondResult = await client.callTool({ name: 'echo', arguments: {} });
            expect(secondResult.content).toEqual([{ type: 'text', text: 'echo-from-gen-2' }]);

            expect(transport.sessionId).toBeDefined();
            expect(transport.sessionId).not.toBe(firstSessionId);
            expect(client.getServerVersion()).toEqual({ name: 'stateful-server-v2', version: '2.5.0' });
            expect(client.getInstructions()).toBe('instructions-v2');
            expect(client.getServerCapabilities()?.tools).toBeDefined();

            await client.close();
        });
    });

    describe('protocol, retry, concurrency, and edge-case semantics', () => {
        it('sends initialize without old session ID or protocol version, updates metadata, and preserves custom headers', async () => {
            let sessionCounter = 0;
            let activeSession = 'session-1';
            const observedRequests: Array<{
                method: string;
                rpcMethod?: string;
                sessionId: string | null;
                protocolVersion: string | null;
                custom: string | null;
            }> = [];

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                const httpMethod = init?.method ?? 'GET';
                const sessionId = getHeader(init, 'mcp-session-id');
                const protocolVersion = getHeader(init, 'mcp-protocol-version');
                const custom = getHeader(init, 'x-tenant');

                if (httpMethod === 'GET') {
                    observedRequests.push({ method: 'GET', sessionId, protocolVersion, custom });
                    return new Response(null, { status: 405 });
                }

                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;
                observedRequests.push({ method: 'POST', rpcMethod, sessionId, protocolVersion, custom });

                if (rpcMethod === 'initialize') {
                    sessionCounter++;
                    activeSession = `session-${sessionCounter}`;
                    const req = msg as JSONRPCRequest;
                    const negotiatedVersion = sessionCounter === 1 ? LATEST_PROTOCOL_VERSION : '2025-03-26';
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: negotiatedVersion,
                                capabilities: sessionCounter === 1 ? { tools: {} } : { tools: {}, prompts: {} },
                                serverInfo: { name: `srv-${sessionCounter}`, version: `${sessionCounter}.0` },
                                instructions: `inst-${sessionCounter}`
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    return jsonResponse({
                        jsonrpc: '2.0',
                        id: req.id,
                        result: {
                            content: [{ type: 'text', text: JSON.stringify(req.params) }]
                        }
                    });
                }

                return new Response('Unhandled', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), {
                fetch: mockFetch,
                requestInit: { headers: { 'x-tenant': 'acme' } }
            });

            await client.connect(transport);
            expect(transport.sessionId).toBe('session-1');
            expect(transport.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);

            // Expire session-1
            activeSession = 'evicted';

            const res = await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
            expect(res.content).toEqual([{ type: 'text', text: JSON.stringify({ name: 'add', arguments: { a: 1, b: 2 } }) }]);

            // Verify updated client metadata & negotiated protocol version
            expect(transport.sessionId).toBe('session-2');
            expect(transport.protocolVersion).toBe('2025-03-26');
            expect(client.getServerVersion()).toEqual({ name: 'srv-2', version: '2.0' });
            expect(client.getServerCapabilities()).toEqual({ tools: {}, prompts: {} });
            expect(client.getInstructions()).toBe('inst-2');

            // Verify recovery initialize was sent WITHOUT old session ID and WITHOUT old protocol version,
            // and notifications/initialized was sent BEFORE retried tools/call, all preserving custom header.
            const recoveryInitIndex = observedRequests.findIndex((r, idx) => idx > 0 && r.rpcMethod === 'initialize');
            expect(recoveryInitIndex).toBeGreaterThan(0);
            expect(observedRequests[recoveryInitIndex]).toMatchObject({
                method: 'POST',
                rpcMethod: 'initialize',
                sessionId: null,
                protocolVersion: null,
                custom: 'acme'
            });
            expect(observedRequests[recoveryInitIndex + 1]).toMatchObject({
                method: 'POST',
                rpcMethod: 'notifications/initialized',
                sessionId: 'session-2',
                protocolVersion: '2025-03-26',
                custom: 'acme'
            });
            const retriedToolCall = observedRequests.slice(recoveryInitIndex + 2).find(r => r.rpcMethod === 'tools/call');
            expect(retriedToolCall).toMatchObject({
                method: 'POST',
                rpcMethod: 'tools/call',
                sessionId: 'session-2',
                protocolVersion: '2025-03-26',
                custom: 'acme'
            });

            await client.close();
        });

        it('retries at most once and surfaces 404 from the retry without starting another recovery', async () => {
            let initCount = 0;
            let toolCallCount = 0;

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': `s-${initCount}` } }
                    );
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    toolCallCount++;
                    // Always return 404 for tools/call
                    return new Response('Session not found', { status: 404 });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);
            expect(initCount).toBe(1);

            await expect(client.callTool({ name: 'ping', arguments: {} })).rejects.toThrow(StreamableHTTPError);
            // Initial connect + 1 recovery handshake only (no 3rd initialize!)
            expect(initCount).toBe(2);
            // Original attempt + 1 retry only
            expect(toolCallCount).toBe(2);
            // Rejected session ID is not retained
            expect(transport.sessionId).toBeUndefined();

            await client.close();
        });

        it('does not replay cursor-bearing requests or notifications, while recovery allows subsequent calls to succeed', async () => {
            let sessionNum = 0;
            let activeSession = '';
            const receivedInSession2: string[] = [];

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    sessionNum++;
                    activeSession = `s-${sessionNum}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (sessionId === 's-2' && rpcMethod) {
                    receivedInSession2.push(rpcMethod);
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/list') {
                    const req = msg as JSONRPCRequest;
                    return jsonResponse({
                        jsonrpc: '2.0',
                        id: req.id,
                        result: { tools: [{ name: 't1', inputSchema: { type: 'object' } }] }
                    });
                }

                if (rpcMethod === 'notifications/roots/list_changed') {
                    return new Response(null, { status: 202 });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: { roots: { listChanged: true } } });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);
            expect(transport.sessionId).toBe('s-1');

            // Expire s-1
            activeSession = 'evicted';

            // Cursor-bearing pagination continuation MUST fail and NOT be replayed into s-2
            await expect(client.listTools({ cursor: 'cursor-from-s1' })).rejects.toThrow(StreamableHTTPError);

            // Subsequent non-cursor call should wait for recovery and succeed in s-2
            const freshList = await client.listTools();
            expect(freshList.tools).toHaveLength(1);
            expect(transport.sessionId).toBe('s-2');
            // Only notifications/initialized and the fresh tools/list should have been sent in s-2
            expect(receivedInSession2).toEqual(['notifications/initialized', 'tools/list']);

            // Now expire s-2 and send a notification
            activeSession = 'evicted-2';
            await expect(client.sendRootsListChanged()).rejects.toThrow(StreamableHTTPError);

            // Subsequent call works in s-3, and notification was NOT replayed into s-3
            const afterNotifList = await client.listTools();
            expect(afterNotifList.tools).toHaveLength(1);
            expect(transport.sessionId).toBe('s-3');

            const rootsNotifCallsInS3 = mockFetch.mock.calls.filter(([, init]) => {
                if ((init?.method ?? 'GET') !== 'POST') return false;
                const msg = parseBody(init);
                return getHeader(init, 'mcp-session-id') === 's-3' && 'method' in msg && msg.method === 'notifications/roots/list_changed';
            });
            expect(rootsNotifCallsInS3).toHaveLength(0);

            await client.close();
        });

        it('does not replay JSON-RPC responses to server-initiated requests into the replacement session', async () => {
            let sessionNum = 0;
            let activeSession = '';
            const responsesSentInSession2: JSONRPCMessage[] = [];

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    sessionNum++;
                    activeSession = `s-${sessionNum}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (sessionId === 's-2' && !('method' in msg)) {
                    responsesSentInSession2.push(msg);
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'ping') {
                    const req = msg as JSONRPCRequest;
                    return jsonResponse({ jsonrpc: '2.0', id: req.id, result: {} });
                }

                return new Response(null, { status: 202 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const errors: Error[] = [];
            client.onerror = err => errors.push(err);
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);

            // Expire s-1, then simulate an incoming server ping request whose response POST gets 404
            activeSession = 'evicted';
            transport.onmessage?.({ jsonrpc: '2.0', id: 999, method: 'ping' });

            // Allow the response POST to hit 404 and trigger recovery before calling ping
            await new Promise(resolve => setTimeout(resolve, 20));

            // Subsequent ping succeeds in s-2, and the old JSON-RPC response was NOT replayed into s-2
            await client.ping();
            expect(transport.sessionId).toBe('s-2');
            expect(responsesSentInSession2).toHaveLength(0);
            expect(errors.length).toBeGreaterThanOrEqual(1);

            await client.close();
        });

        it('shares a single recovery handshake across concurrent 404s and holds arriving calls until recovery finishes', async () => {
            let initCount = 0;
            let activeSession = '';
            const recoveryGate = makeDeferred<void>();

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    if (initCount === 2) {
                        await recoveryGate.promise;
                    }
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    const args = (req.params as { name: string; arguments?: { id: string } }).arguments;
                    return jsonResponse({
                        jsonrpc: '2.0',
                        id: req.id,
                        result: {
                            content: [{ type: 'text', text: `ok:${args?.id}:${sessionId}` }]
                        }
                    });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);
            expect(initCount).toBe(1);

            // Expire s-1
            activeSession = 'evicted';

            // Fire two concurrent calls that both hit 404 on s-1
            const p1 = client.callTool({ name: 'work', arguments: { id: 'req-1' } });
            const p2 = client.callTool({ name: 'work', arguments: { id: 'req-2' } });

            // Wait a tick so both hit 404 and recovery initialize is in flight
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(initCount).toBe(2);

            // Fire a third call WHILE recovery is in progress — it must wait for recovery
            const p3 = client.callTool({ name: 'work', arguments: { id: 'req-3' } });

            // Release recovery initialize
            recoveryGate.resolve();

            const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
            expect(initCount).toBe(2);
            expect(r1.content).toEqual([{ type: 'text', text: 'ok:req-1:s-2' }]);
            expect(r2.content).toEqual([{ type: 'text', text: 'ok:req-2:s-2' }]);
            expect(r3.content).toEqual([{ type: 'text', text: 'ok:req-3:s-2' }]);

            await client.close();
        });

        it('ignores delayed 404 and stale session headers from an older request after a newer session is established', async () => {
            let initCount = 0;
            let activeSession = '';
            const slowOld404Gate = makeDeferred<void>();
            const slowOldHeaderGate = makeDeferred<void>();

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    const name = (req.params as { name: string }).name;
                    if (name === 'slow-404' && sessionId === 's-1') {
                        await slowOld404Gate.promise;
                        return new Response('Old session expired', { status: 404, headers: { 'mcp-session-id': 's-1' } });
                    }
                    if (name === 'slow-header' && sessionId === 's-1') {
                        await slowOldHeaderGate.promise;
                        return jsonResponse(
                            { jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'stale-result' }] } },
                            { headers: { 'mcp-session-id': 's-1' } }
                        );
                    }
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    const name = (req.params as { name: string }).name;
                    return jsonResponse({
                        jsonrpc: '2.0',
                        id: req.id,
                        result: { content: [{ type: 'text', text: `fresh:${name}:${sessionId}` }] }
                    });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);
            expect(transport.sessionId).toBe('s-1');

            // Start two slow requests in s-1
            const slow404Promise = client.callTool({ name: 'slow-404', arguments: {} });
            const slowHeaderPromise = client.callTool({ name: 'slow-header', arguments: {} });
            await new Promise(resolve => setTimeout(resolve, 10));

            // Evict s-1 and recover to s-2 via a fast call
            activeSession = 'evicted';
            const fastRes = await client.callTool({ name: 'fast', arguments: {} });
            expect(fastRes.content).toEqual([{ type: 'text', text: 'fresh:fast:s-2' }]);
            expect(transport.sessionId).toBe('s-2');
            expect(initCount).toBe(2);

            // Now let the delayed 404 and delayed 200+old-header from s-1 arrive
            slowOld404Gate.resolve();
            slowOldHeaderGate.resolve();

            const [res404, resHeader] = await Promise.all([slow404Promise, slowHeaderPromise]);
            // Neither delayed response invalidated s-2, overwrote sessionId, or triggered a 3rd initialize
            expect(transport.sessionId).toBe('s-2');
            expect(initCount).toBe(2);
            // Both retried cleanly in s-2 rather than delivering stale s-1 results
            expect(res404.content).toEqual([{ type: 'text', text: 'fresh:slow-404:s-2' }]);
            expect(resHeader.content).toEqual([{ type: 'text', text: 'fresh:slow-header:s-2' }]);

            await client.close();
        });

        it('settles all waiting calls with errors if recovery initialize or notifications/initialized fails', async () => {
            let initCount = 0;
            let failInitialized = false;
            let failInit = true;
            let activeSession = '';

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    if (initCount > 1 && failInit) {
                        return new Response('Server unavailable', { status: 503 });
                    }
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (rpcMethod === 'notifications/initialized') {
                    if (initCount > 1 && failInitialized) {
                        return new Response('Session rejected', { status: 404 });
                    }
                    return new Response(null, { status: 202 });
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                return new Response('Unexpected', { status: 500 });
            });

            // Case 1: initialize fails during recovery
            const client1 = new Client({ name: 'c1', version: '1.0.0' });
            const transport1 = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client1.connect(transport1);
            activeSession = 'evicted';

            const [r1, r2] = await Promise.allSettled([
                client1.callTool({ name: 'a', arguments: {} }),
                client1.callTool({ name: 'b', arguments: {} })
            ]);
            expect(r1.status).toBe('rejected');
            expect(r2.status).toBe('rejected');
            expect(initCount).toBe(2);
            expect(transport1.sessionId).toBeUndefined();
            await client1.close();

            // Case 2: notifications/initialized fails with 404 during recovery
            initCount = 0;
            failInit = false;
            failInitialized = true;
            const client2 = new Client({ name: 'c2', version: '1.0.0' });
            const transport2 = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client2.connect(transport2);
            activeSession = 'evicted';

            await expect(client2.callTool({ name: 'a', arguments: {} })).rejects.toThrow(StreamableHTTPError);
            expect(initCount).toBe(2);
            expect(transport2.sessionId).toBeUndefined();
            await client2.close();
        });

        it('does not start recovery on 404 without session ID, other HTTP errors, JSON-RPC errors, or network errors', async () => {
            let initCount = 0;
            let toolCalls = 0;
            let mode: 'stateless-404' | 'http-500' | 'jsonrpc-error' | 'network-error' = 'stateless-404';

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    const req = msg as JSONRPCRequest;
                    const headers: Record<string, string> = mode === 'stateless-404' ? {} : { 'mcp-session-id': 's-1' };
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers }
                    );
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    toolCalls++;
                    const req = msg as JSONRPCRequest;
                    if (mode === 'stateless-404') {
                        return new Response('Not found', { status: 404 });
                    }
                    if (mode === 'http-500') {
                        return new Response('Internal error', { status: 500 });
                    }
                    if (mode === 'jsonrpc-error') {
                        return jsonResponse({
                            jsonrpc: '2.0',
                            id: req.id,
                            error: { code: -32602, message: 'Invalid params' }
                        });
                    }
                    throw new TypeError('fetch failed');
                }

                return new Response('Unexpected', { status: 500 });
            });

            // 1. Stateless 404 (no session ID)
            const statelessClient = new Client({ name: 'c', version: '1.0.0' });
            const statelessTransport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await statelessClient.connect(statelessTransport);
            expect(statelessTransport.sessionId).toBeUndefined();
            await expect(statelessClient.callTool({ name: 'x', arguments: {} })).rejects.toThrow(StreamableHTTPError);
            expect(initCount).toBe(1);
            expect(toolCalls).toBe(1);
            await statelessClient.close();

            // 2. Stateful: 500, JSON-RPC error, network error must NOT recover or replay
            initCount = 0;
            toolCalls = 0;
            mode = 'http-500';
            const statefulClient = new Client({ name: 'c', version: '1.0.0' });
            const statefulTransport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await statefulClient.connect(statefulTransport);
            expect(statefulTransport.sessionId).toBe('s-1');

            await expect(statefulClient.callTool({ name: 'x', arguments: {} })).rejects.toThrow(StreamableHTTPError);
            expect(initCount).toBe(1);
            expect(toolCalls).toBe(1);
            expect(statefulTransport.sessionId).toBe('s-1');

            mode = 'jsonrpc-error';
            await expect(statefulClient.callTool({ name: 'x', arguments: {} })).rejects.toThrow(McpError);
            expect(initCount).toBe(1);
            expect(toolCalls).toBe(2);
            expect(statefulTransport.sessionId).toBe('s-1');

            mode = 'network-error';
            await expect(statefulClient.callTool({ name: 'x', arguments: {} })).rejects.toThrow(TypeError);
            expect(initCount).toBe(1);
            expect(toolCalls).toBe(3);
            expect(statefulTransport.sessionId).toBe('s-1');

            await statefulClient.close();
        });

        it('respects cancellation and timeout while recovery is pending without affecting other callers', async () => {
            let initCount = 0;
            let activeSession = '';
            const recoveryGate = makeDeferred<void>();
            const toolsCalledInSession2: string[] = [];

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    if (initCount === 2) {
                        await recoveryGate.promise;
                    }
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    const name = (req.params as { name: string }).name;
                    if (sessionId === 's-2') {
                        toolsCalledInSession2.push(name);
                    }
                    return jsonResponse({
                        jsonrpc: '2.0',
                        id: req.id,
                        result: { content: [{ type: 'text', text: `ok:${name}` }] }
                    });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);

            activeSession = 'evicted';

            const ac = new AbortController();
            const abortedCall = client.callTool({ name: 'aborted-tool', arguments: {} }, undefined, { signal: ac.signal });
            const timedOutCall = client.callTool({ name: 'timeout-tool', arguments: {} }, undefined, { timeout: 30 });
            const healthyCall = client.callTool({ name: 'healthy-tool', arguments: {} });

            // Abort first caller while recovery is pending
            await new Promise(resolve => setTimeout(resolve, 10));
            ac.abort('caller-cancelled');

            await expect(abortedCall).rejects.toThrow();
            await expect(timedOutCall).rejects.toMatchObject({ code: ErrorCode.RequestTimeout });

            // Now complete recovery — healthyCall must still succeed, and aborted/timedOut tools must NOT be retried!
            recoveryGate.resolve();
            const healthyResult = await healthyCall;
            expect(healthyResult.content).toEqual([{ type: 'text', text: 'ok:healthy-tool' }]);
            expect(toolsCalledInSession2).toEqual(['healthy-tool']);

            await client.close();
        });

        it('closing the client during recovery settles pending calls, stops recovery, and prevents retries', async () => {
            let initCount = 0;
            let activeSession = '';
            let recoveryAborted = false;
            const toolsCalledInSession2: string[] = [];

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                if ((init?.method ?? 'GET') === 'GET') {
                    return new Response(null, { status: 405 });
                }
                const sessionId = getHeader(init, 'mcp-session-id');
                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    if (initCount === 2) {
                        return await new Promise<Response>((_resolve, reject) => {
                            init?.signal?.addEventListener('abort', () => {
                                recoveryAborted = true;
                                reject(new DOMException('Aborted', 'AbortError'));
                            });
                        });
                    }
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'tools/call') {
                    const req = msg as JSONRPCRequest;
                    toolsCalledInSession2.push((req.params as { name: string }).name);
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);

            activeSession = 'evicted';
            const pendingCall = client.callTool({ name: 'during-close', arguments: {} });

            await new Promise(resolve => setTimeout(resolve, 20));
            expect(initCount).toBe(2);

            await client.close();

            await expect(pendingCall).rejects.toMatchObject({ code: ErrorCode.ConnectionClosed });
            expect(recoveryAborted).toBe(true);
            expect(toolsCalledInSession2).toHaveLength(0);
        });
    });

    describe('standalone SSE GET stream recovery and limits', () => {
        it('stops expired SSE stream, ignores its late messages, and opens fresh SSE stream without old Last-Event-ID', async () => {
            let initCount = 0;
            let activeSession = '';
            const encoder = new TextEncoder();
            let oldSseController: ReadableStreamDefaultController<Uint8Array> | undefined;
            const getCalls: Array<{ sessionId: string | null; lastEventId: string | null }> = [];
            const secondGetOpened = makeDeferred<void>();

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                const httpMethod = init?.method ?? 'GET';
                const sessionId = getHeader(init, 'mcp-session-id');

                if (httpMethod === 'GET') {
                    const lastEventId = getHeader(init, 'last-event-id');
                    getCalls.push({ sessionId, lastEventId });

                    if (sessionId === 's-1' && !lastEventId) {
                        const stream = new ReadableStream<Uint8Array>({
                            start(controller) {
                                oldSseController = controller;
                                // Emit priming event with ID and a notification in s-1
                                controller.enqueue(
                                    encoder.encode(
                                        `id: evt-s1-1\ndata: ${JSON.stringify({
                                            jsonrpc: '2.0',
                                            method: 'notifications/message',
                                            params: { level: 'info', data: 'from-s1' }
                                        })}\n\n`
                                    )
                                );
                            }
                        });
                        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
                    }

                    if (sessionId === 's-2') {
                        const stream = new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(
                                    encoder.encode(
                                        `id: evt-s2-1\ndata: ${JSON.stringify({
                                            jsonrpc: '2.0',
                                            method: 'notifications/message',
                                            params: { level: 'info', data: 'from-s2' }
                                        })}\n\n`
                                    )
                                );
                                secondGetOpened.resolve();
                            }
                        });
                        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
                    }

                    return new Response('Session not found', { status: 404 });
                }

                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    activeSession = `s-${initCount}`;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {}, logging: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': activeSession } }
                    );
                }

                if (sessionId !== activeSession) {
                    return new Response('Session expired', { status: 404 });
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                if (rpcMethod === 'ping') {
                    const req = msg as JSONRPCRequest;
                    return jsonResponse({ jsonrpc: '2.0', id: req.id, result: {} });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const receivedNotifications: unknown[] = [];
            const client = new Client({ name: 'test-client', version: '1.0.0' });
            client.setNotificationHandler(LoggingMessageNotificationSchema, n => {
                receivedNotifications.push(n.params.data);
            });
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);

            // Wait for s-1 SSE message
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(receivedNotifications).toEqual(['from-s1']);

            // Evict s-1 and trigger recovery via ping
            activeSession = 'evicted';
            await client.ping();
            await secondGetOpened.promise;

            // Attempt to push a late message on the old s-1 SSE stream
            try {
                oldSseController?.enqueue(
                    encoder.encode(
                        `id: evt-s1-late\ndata: ${JSON.stringify({
                            jsonrpc: '2.0',
                            method: 'notifications/message',
                            params: { level: 'info', data: 'late-from-s1' }
                        })}\n\n`
                    )
                );
            } catch {
                // Stream may already be closed/cancelled
            }

            await new Promise(resolve => setTimeout(resolve, 30));

            // Late message from s-1 MUST NOT enter s-2; only s-2 message is received
            expect(receivedNotifications).toEqual(['from-s1', 'from-s2']);
            // Replacement GET used s-2 and had NO Last-Event-ID
            const s2Get = getCalls.find(c => c.sessionId === 's-2');
            expect(s2Get).toEqual({ sessionId: 's-2', lastEventId: null });

            await client.close();
        });

        it('permits at most one automatic recovery for consecutive standalone GET 404s and reports failure on repeat', async () => {
            let initCount = 0;
            let getCount = 0;
            const errorReceived = makeDeferred<Error>();

            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                const httpMethod = init?.method ?? 'GET';

                if (httpMethod === 'GET') {
                    getCount++;
                    return new Response('Session not found', { status: 404 });
                }

                const msg = parseBody(init);
                const rpcMethod = 'method' in msg ? msg.method : undefined;

                if (rpcMethod === 'initialize') {
                    initCount++;
                    const req = msg as JSONRPCRequest;
                    return jsonResponse(
                        {
                            jsonrpc: '2.0',
                            id: req.id,
                            result: {
                                protocolVersion: LATEST_PROTOCOL_VERSION,
                                capabilities: { tools: {} },
                                serverInfo: { name: 'srv', version: '1.0' }
                            }
                        },
                        { headers: { 'mcp-session-id': `s-${initCount}` } }
                    );
                }

                if (rpcMethod === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }

                return new Response('Unexpected', { status: 500 });
            });

            const client = new Client({ name: 'test-client', version: '1.0.0' });
            client.onerror = err => {
                errorReceived.resolve(err);
            };
            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), { fetch: mockFetch });
            await client.connect(transport);

            const err = await errorReceived.promise;
            expect(err).toBeInstanceOf(StreamableHTTPError);
            expect((err as StreamableHTTPError).code).toBe(404);

            // Allow any accidental extra async work to surface
            await new Promise(resolve => setTimeout(resolve, 30));

            // Initial connect (1) + at most ONE recovery (2) — must NOT initialize a 3rd time!
            expect(initCount).toBe(2);
            expect(getCount).toBe(2);
            expect(transport.sessionId).toBeUndefined();

            await client.close();
        });
    });

    describe('direct StreamableHTTPClientTransport usage without Client owner', () => {
        it('clears the rejected session ID and reports 404 without negotiating initialize on its own', async () => {
            const methods: string[] = [];
            const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
                const httpMethod = init?.method ?? 'GET';
                if (httpMethod === 'POST') {
                    const msg = parseBody(init);
                    if ('method' in msg) {
                        methods.push(msg.method);
                    }
                }
                return new Response('Session not found', { status: 404 });
            });

            const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), {
                fetch: mockFetch,
                sessionId: 'expired-direct-session'
            });
            await transport.start();
            expect(transport.sessionId).toBe('expired-direct-session');

            const onerror = vi.fn();
            transport.onerror = onerror;

            await expect(
                transport.send({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/list',
                    params: {}
                })
            ).rejects.toThrow(SessionExpiredError);

            expect(transport.sessionId).toBeUndefined();
            expect(onerror).toHaveBeenCalledTimes(1);
            // Must not attempt initialize on its own
            expect(methods).toEqual(['tools/list']);

            await transport.close();
        });
    });
});
