import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../../src/client/index.js';
import { McpServer } from '../../src/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '../../src/server/webStandardStreamableHttp.js';
import { StreamableHTTPClientTransport } from '../../src/client/streamableHttp.js';
import { EmptyResultSchema, JSONRPCMessage, LATEST_PROTOCOL_VERSION, ListRootsRequestSchema } from '../../src/types.js';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => {
        resolve = r;
    });
    return { promise, resolve };
}

type Call = {
    method: string;
    headers: Headers;
    init: RequestInit;
    message?: { jsonrpc: '2.0'; method?: string; id?: number; params?: Record<string, unknown> };
};

function json(id: number | undefined, result: unknown = {}, headers?: HeadersInit) {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
        headers: { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers)) }
    });
}

const clients: Client[] = [];
afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
});

async function setup(initialHandle?: (call: Call) => Response | Promise<Response> | undefined) {
    const calls: Call[] = [];
    let initializations = 0;
    const state = {
        handle: initialHandle,
        initialize: undefined as ((call: Call, count: number) => Response | Promise<Response> | undefined) | undefined
    };
    const customFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const call: Call = {
            method: init!.method!,
            headers: new Headers(init!.headers),
            init: init!,
            message: init!.body ? JSON.parse(init!.body as string) : undefined
        };
        calls.push(call);
        if (call.message?.method === 'initialize') {
            initializations++;
            const override = state.initialize?.(call, initializations);
            if (override) return override;
            return json(
                call.message.id,
                {
                    protocolVersion: initializations === 1 ? '2025-03-26' : LATEST_PROTOCOL_VERSION,
                    capabilities: { tools: {}, resources: initializations === 1 ? {} : { subscribe: true } },
                    serverInfo: { name: `server-${initializations}`, version: `${initializations}` },
                    instructions: `instructions-${initializations}`
                },
                { 'mcp-session-id': `session-${initializations}` }
            );
        }
        const override = state.handle?.(call);
        if (override) return override;
        if (call.method === 'GET') return new Response(null, { status: 405 });
        if (call.message?.id !== undefined)
            return json(
                call.message.id,
                call.message.method === 'tools/call' ? { content: [] } : call.message.method === 'tools/list' ? { tools: [] } : {}
            );
        return new Response(null, { status: 202 });
    });
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        fetch: customFetch,
        requestInit: { headers: { 'X-Custom': 'preserved' }, credentials: 'include', cache: 'no-store' },
        reconnectionOptions: { initialReconnectionDelay: 1, maxReconnectionDelay: 1, reconnectionDelayGrowFactor: 1, maxRetries: 2 }
    });
    const client = new Client({ name: 'test', version: '1' }, { capabilities: { roots: {} } });
    clients.push(client);
    await client.connect(transport);
    const request = (name: string, options?: Parameters<Client['listTools']>[1]) =>
        client.request({ method: name }, EmptyResultSchema, options);
    return { client, transport, calls, state, customFetch, request, initializations: () => initializations };
}

function expired() {
    return new Response('session expired', { status: 404 });
}
function old(call: Call) {
    return call.headers.get('mcp-session-id') === 'session-1';
}
function posts(calls: Call[], method: string) {
    return calls.filter(call => call.message?.method === method);
}

async function flush() {
    await new Promise(resolve => setTimeout(resolve, 10));
}

function sse() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
        start(value) {
            controller = value;
        },
        cancel: cancelled
    });
    return { controller, cancelled, response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }) };
}

describe('Client Streamable HTTP session recovery', () => {
    it('negotiates again, updates metadata and retries a tool call once with the same message and HTTP settings', async () => {
        const h = await setup();
        h.state.handle = call => (old(call) && call.message?.method === 'tools/call' ? expired() : undefined);
        await expect(h.client.callTool({ name: 'echo', arguments: { value: 42 } })).resolves.toEqual({ content: [] });
        const attempts = posts(h.calls, 'tools/call');
        expect(attempts).toHaveLength(2);
        expect(attempts[1].message).toEqual(attempts[0].message);
        expect(attempts[1].headers.get('mcp-session-id')).toBe('session-2');
        expect(attempts[1].headers.get('mcp-protocol-version')).toBe(LATEST_PROTOCOL_VERSION);
        for (const call of h.calls) {
            expect(call.headers.get('x-custom')).toBe('preserved');
            expect(call.init.credentials).toBe('include');
            expect(call.init.cache).toBe('no-store');
        }
        const initialize = posts(h.calls, 'initialize')[1];
        expect(initialize.headers.has('mcp-session-id')).toBe(false);
        expect(initialize.headers.has('mcp-protocol-version')).toBe(false);
        expect(initialize.message?.params).toEqual(posts(h.calls, 'initialize')[0].message?.params);
        const initialized = posts(h.calls, 'notifications/initialized')[1];
        expect(h.calls.indexOf(initialized)).toBeLessThan(h.calls.indexOf(attempts[1]));
        expect(h.client.getServerVersion()).toEqual({ name: 'server-2', version: '2' });
        expect(h.client.getServerCapabilities()?.resources?.subscribe).toBe(true);
        expect(h.client.getInstructions()).toBe('instructions-2');
        expect(h.transport.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
        expect(h.initializations()).toBe(2);
    });

    it('shares negotiation, gates new calls, and ignores a delayed old-session 404', async () => {
        const h = await setup();
        const handshake = deferred<Response>();
        const late = deferred<Response>();
        h.state.initialize = (call, count) =>
            count === 2
                ? handshake.promise.then(() =>
                      json(
                          call.message!.id,
                          {
                              protocolVersion: LATEST_PROTOCOL_VERSION,
                              capabilities: {},
                              serverInfo: { name: 'new', version: '2' }
                          },
                          { 'mcp-session-id': 'session-2' }
                      )
                  )
                : undefined;
        h.state.handle = call => {
            if (old(call) && call.message?.method === 'first') return expired();
            if (old(call) && call.message?.method === 'late') return late.promise;
            return undefined;
        };
        const first = h.request('first');
        const second = h.request('late');
        await expect.poll(() => h.initializations()).toBe(2);
        const arriving = h.request('arriving');
        await flush();
        expect(posts(h.calls, 'arriving')).toHaveLength(0);
        handshake.resolve(new Response());
        await Promise.all([first, arriving]);
        late.resolve(expired());
        await second;
        expect(h.initializations()).toBe(2);
        for (const method of ['first', 'late']) {
            const attempts = posts(h.calls, method);
            expect(attempts).toHaveLength(2);
            expect(attempts[0].message?.id).toBe(attempts[1].message?.id);
        }
    });

    it('does not let an old successful response overwrite a new session header', async () => {
        const h = await setup();
        const late = deferred<Response>();
        h.state.handle = call => (old(call) ? (call.message?.method === 'late' ? late.promise : expired()) : undefined);
        const pending = h.request('late');
        await h.request('trigger');
        const id = posts(h.calls, 'late')[0].message!.id;
        late.resolve(json(id, {}, { 'mcp-session-id': 'stale-header' }));
        await pending;
        await h.request('after');
        expect(h.transport.sessionId).toBe('session-2');
        expect(posts(h.calls, 'after')[0].headers.get('mcp-session-id')).toBe('session-2');
        expect(h.initializations()).toBe(2);
    });

    it('recovers for an expired cursor but fails the continuation without replay', async () => {
        const h = await setup();
        h.state.handle = call => (old(call) && call.message?.method === 'tools/list' ? expired() : undefined);
        await expect(h.client.listTools({ cursor: 'old-cursor' })).rejects.toMatchObject({ code: 404 });
        expect(posts(h.calls, 'tools/list')).toHaveLength(1);
        await expect(h.client.listTools()).resolves.toEqual({ tools: [] });
        expect(h.initializations()).toBe(2);
    });

    it.each([
        { jsonrpc: '2.0', method: 'notifications/test' },
        { jsonrpc: '2.0', id: 789, result: {} }
    ] as JSONRPCMessage[])('recovers but never replays session-bound message %j', async message => {
        const h = await setup();
        h.state.handle = call => (old(call) && call.method === 'POST' ? expired() : undefined);
        await expect(h.transport.send(message)).rejects.toMatchObject({ code: 404 });
        expect(h.initializations()).toBe(2);
        expect(h.calls.filter(call => JSON.stringify(call.message) === JSON.stringify(message))).toHaveLength(1);
        await h.request('after');
    });

    it('rejects old-session notifications and cursors arriving during negotiation', async () => {
        const h = await setup();
        const handshake = deferred<Response>();
        h.state.initialize = (call, count) =>
            count === 2
                ? handshake.promise.then(() =>
                      json(
                          call.message!.id,
                          {
                              protocolVersion: LATEST_PROTOCOL_VERSION,
                              capabilities: {},
                              serverInfo: { name: 'new', version: '2' }
                          },
                          { 'mcp-session-id': 'session-2' }
                      )
                  )
                : undefined;
        h.state.handle = call => (old(call) ? expired() : undefined);
        const trigger = h.request('trigger');
        await expect.poll(() => h.initializations()).toBe(2);
        const notification = expect(h.client.notification({ method: 'notifications/test' })).rejects.toMatchObject({ code: 404 });
        const cursor = expect(h.client.listTools({ cursor: 'old' })).rejects.toMatchObject({ code: 404 });
        handshake.resolve(new Response());
        await Promise.all([trigger, notification, cursor]);
        expect(posts(h.calls, 'notifications/test')).toHaveLength(0);
        expect(posts(h.calls, 'tools/list')).toHaveLength(0);
    });

    it('surfaces a 404 on the single retry and invalidates that replacement session without another handshake', async () => {
        const h = await setup();
        h.state.handle = call => (call.message?.method === 'fail' ? expired() : undefined);
        await expect(h.request('fail')).rejects.toMatchObject({ code: 404 });
        expect(posts(h.calls, 'fail')).toHaveLength(2);
        expect(h.initializations()).toBe(2);
        expect(h.transport.sessionId).toBeUndefined();
    });

    it.each([400, 403, 500, 503])('does not recover or replay HTTP %i', async status => {
        const h = await setup();
        h.state.handle = call => (call.message?.method === 'fail' ? new Response('failed', { status }) : undefined);
        await expect(h.request('fail')).rejects.toMatchObject({ code: status });
        expect(posts(h.calls, 'fail')).toHaveLength(1);
        expect(h.initializations()).toBe(1);
        expect(h.transport.sessionId).toBe('session-1');
    });

    it('does not replay network failures or JSON-RPC errors', async () => {
        const h = await setup();
        h.state.handle = call => {
            if (call.message?.method === 'network') throw new TypeError('network failed');
            if (call.message?.method === 'rpc')
                return new Response(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        id: call.message.id,
                        error: { code: -32603, message: 'tool failed' }
                    }),
                    { headers: { 'content-type': 'application/json' } }
                );
            return undefined;
        };
        await expect(h.request('network')).rejects.toThrow('network failed');
        await expect(h.request('rpc')).rejects.toThrow('tool failed');
        expect(posts(h.calls, 'network')).toHaveLength(1);
        expect(posts(h.calls, 'rpc')).toHaveLength(1);
        expect(h.initializations()).toBe(1);
    });

    it('does not recover a 404 during the first sessionless initialize', async () => {
        const fetch = vi.fn(async () => expired());
        const client = new Client({ name: 'test', version: '1' });
        clients.push(client);
        const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch });
        await expect(client.connect(transport)).rejects.toMatchObject({ code: 404 });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(transport.sessionId).toBeUndefined();
    });

    it('clears rejected session IDs for a directly used transport', async () => {
        const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            sessionId: 'rejected',
            fetch: async () => expired()
        });
        await transport.start();
        await expect(transport.send({ jsonrpc: '2.0', id: 1, method: 'test' })).rejects.toMatchObject({ code: 404 });
        expect(transport.sessionId).toBeUndefined();
        await transport.close();
    });

    it.each(['404', 'invalid', 'unsupported', 'initialized'] as const)(
        'settles all waiting calls when recovery fails at %s',
        async failure => {
            const h = await setup();
            const gate = deferred<Response>();
            h.state.initialize = (call, count) =>
                count === 2
                    ? gate.promise.then(() => {
                          if (failure === '404') return expired();
                          return json(
                              call.message!.id,
                              failure === 'invalid'
                                  ? {}
                                  : {
                                        protocolVersion: failure === 'unsupported' ? 'invalid-version' : LATEST_PROTOCOL_VERSION,
                                        capabilities: {},
                                        serverInfo: { name: 'new', version: '2' }
                                    },
                              { 'mcp-session-id': 'session-2' }
                          );
                      })
                    : undefined;
            h.state.handle = call =>
                old(call)
                    ? expired()
                    : failure === 'initialized' && call.message?.method === 'notifications/initialized'
                      ? new Response('fail', { status: 500 })
                      : undefined;
            const first = expect(h.request('first')).rejects.toBeInstanceOf(Error);
            await expect.poll(() => h.initializations()).toBe(2);
            const second = expect(h.request('second')).rejects.toBeInstanceOf(Error);
            gate.resolve(new Response());
            await Promise.all([first, second]);
            expect(h.client.transport).toBeUndefined();
            expect(posts(h.calls, 'first')).toHaveLength(1);
            expect(posts(h.calls, 'second')).toHaveLength(0);
            expect(h.initializations()).toBe(2);
        }
    );

    it('honors cancellation and timeout during recovery without cancelling other waiters', async () => {
        const h = await setup();
        const gate = deferred<Response>();
        h.state.initialize = (call, count) =>
            count === 2
                ? gate.promise.then(() =>
                      json(
                          call.message!.id,
                          {
                              protocolVersion: LATEST_PROTOCOL_VERSION,
                              capabilities: {},
                              serverInfo: { name: 'new', version: '2' }
                          },
                          { 'mcp-session-id': 'session-2' }
                      )
                  )
                : undefined;
        h.state.handle = call => (old(call) ? expired() : undefined);
        const controller = new AbortController();
        const cancelled = expect(h.request('cancelled', { signal: controller.signal })).rejects.toBeInstanceOf(Error);
        await expect.poll(() => h.initializations()).toBe(2);
        const timeout = expect(h.request('timeout', { timeout: 5 })).rejects.toThrow('timed out');
        const survivor = h.request('survivor');
        controller.abort(new Error('cancelled'));
        await Promise.all([cancelled, timeout]);
        gate.resolve(new Response());
        await survivor;
        expect(posts(h.calls, 'cancelled')).toHaveLength(1);
        expect(posts(h.calls, 'timeout')).toHaveLength(0);
        expect(posts(h.calls, 'notifications/cancelled')).toHaveLength(0);
        expect(h.initializations()).toBe(2);
    });

    it.each(['initialize', 'notifications/initialized'])(
        'closing during recovery %s settles callers and prevents late retries or GETs',
        async phase => {
            const h = await setup();
            const gate = deferred<Response>();
            if (phase === 'initialize') {
                h.state.initialize = (call, count) =>
                    count === 2
                        ? gate.promise.then(() =>
                              json(
                                  call.message!.id,
                                  {
                                      protocolVersion: LATEST_PROTOCOL_VERSION,
                                      capabilities: {},
                                      serverInfo: { name: 'late', version: '2' }
                                  },
                                  { 'mcp-session-id': 'session-2' }
                              )
                          )
                        : undefined;
            }
            h.state.handle = call => (old(call) ? expired() : call.message?.method === phase ? gate.promise : undefined);
            const first = expect(h.request('first')).rejects.toBeInstanceOf(Error);
            await expect.poll(() => posts(h.calls, phase).length).toBe(2);
            const waiting = expect(h.request('waiting')).rejects.toBeInstanceOf(Error);
            await h.client.close();
            await Promise.all([first, waiting]);
            const count = h.calls.length;
            gate.resolve(new Response(null, { status: 202 }));
            await flush();
            expect(h.calls).toHaveLength(count);
            expect(h.client.transport).toBeUndefined();
            if (phase === 'initialize') expect(h.client.getServerVersion()?.name).toBe('server-1');
        }
    );
    it('replaces an expired standalone stream and discards its Last-Event-ID and retry delay', async () => {
        const first = sse();
        const replacement = sse();
        let oldGets = 0;
        const h = await setup(call => {
            if (call.method !== 'GET') return undefined;
            if (old(call)) return ++oldGets === 1 ? first.response : expired();
            return replacement.response;
        });
        first.controller.enqueue(
            new TextEncoder().encode('id: old-event\nretry: 1\ndata: {"jsonrpc":"2.0","method":"notifications/test"}\n\n')
        );
        first.controller.close();
        await expect.poll(() => h.initializations()).toBe(2);
        await expect.poll(() => h.calls.filter(call => call.method === 'GET').length).toBe(3);
        const gets = h.calls.filter(call => call.method === 'GET');
        expect(gets[1].headers.get('last-event-id')).toBe('old-event');
        expect(gets[2].headers.get('mcp-session-id')).toBe('session-2');
        expect(gets[2].headers.has('last-event-id')).toBe(false);
        expect(h.transport['_serverRetryMs']).toBeUndefined();
        await h.request('after');
        expect(h.initializations()).toBe(2);
    });

    it('aborts the expired SSE reader and suppresses its buffered messages after POST recovery', async () => {
        const first = sse();
        const replacement = sse();
        const h = await setup(call => (call.method === 'GET' ? first.response : undefined));
        const seen = vi.fn();
        h.client.fallbackNotificationHandler = seen;
        h.state.handle = call => (call.method === 'GET' ? replacement.response : old(call) ? expired() : undefined);
        await h.request('trigger');
        await expect.poll(() => first.cancelled.mock.calls.length).toBe(1);
        replacement.controller.enqueue(new TextEncoder().encode('data: {"jsonrpc":"2.0","method":"notifications/new"}\n\n'));
        await expect.poll(() => seen.mock.calls.length).toBe(1);
        expect(seen.mock.calls[0][0].method).toBe('notifications/new');
        expect(h.calls.filter(call => call.method === 'GET').map(call => call.headers.get('mcp-session-id'))).toEqual([
            'session-1',
            'session-2'
        ]);
        await h.client.close();
        await expect.poll(() => replacement.cancelled.mock.calls.length).toBe(1);
        const count = h.calls.length;
        await flush();
        expect(h.calls).toHaveLength(count);
    });

    it('shares recovery between a standalone GET failure and concurrent POST failures', async () => {
        const initialGet = deferred<Response>();
        const replacement = sse();
        const h = await setup(call => (call.method === 'GET' ? initialGet.promise : undefined));
        h.state.handle = call => (call.method === 'GET' ? replacement.response : old(call) ? expired() : undefined);
        const first = h.request('trigger');
        initialGet.resolve(expired());
        await first;
        expect(h.initializations()).toBe(2);
        await h.request('after');
    });

    it.each([404, 200])('ignores a delayed old standalone GET response with status %i', async status => {
        const initialGet = deferred<Response>();
        const replacement = sse();
        const late = sse();
        const h = await setup(call => (call.method === 'GET' ? initialGet.promise : undefined));
        h.state.handle = call => (call.method === 'GET' ? replacement.response : old(call) ? expired() : undefined);
        await h.request('trigger');
        initialGet.resolve(status === 404 ? expired() : late.response);
        await flush();
        expect(h.initializations()).toBe(2);
        expect(h.transport.sessionId).toBe('session-2');
        if (status === 200) expect(late.cancelled).toHaveBeenCalledOnce();
        await h.request('after');
    });

    it('reports consecutive standalone GET 404s and closes after one automatic recovery', async () => {
        const get = deferred<Response>();
        const h = await setup(call => (call.method === 'GET' ? get.promise : undefined));
        const errors = vi.fn();
        const closed = vi.fn();
        h.client.onerror = errors;
        h.client.onclose = closed;
        h.state.handle = call => (call.method === 'GET' ? expired() : undefined);
        get.resolve(expired());
        await expect.poll(() => closed.mock.calls.length).toBe(1);
        expect(h.initializations()).toBe(2);
        expect(h.calls.filter(call => call.method === 'GET')).toHaveLength(2);
        expect(errors).toHaveBeenCalled();
        expect(h.transport.sessionId).toBeUndefined();
        const count = h.calls.length;
        await flush();
        expect(h.calls).toHaveLength(count);
    });

    it('accepts standalone GET 405 after recovery', async () => {
        const get = deferred<Response>();
        const h = await setup(call => (call.method === 'GET' ? get.promise : undefined));
        const errors = vi.fn();
        h.client.onerror = errors;
        h.state.handle = undefined;
        get.resolve(expired());
        await expect.poll(() => h.calls.filter(call => call.method === 'GET').length).toBe(2);
        await h.request('after');
        expect(h.transport.sessionId).toBe('session-2');
        expect(errors).not.toHaveBeenCalled();
    });

    it('keeps healthy stateless servers sessionless and does not recover sessionless 404s', async () => {
        let count = 0;
        const client = new Client({ name: 'test', version: '1' });
        clients.push(client);
        const calls: RequestInit[] = [];
        const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            fetch: async (_url, init) => {
                calls.push(init!);
                expect(new Headers(init?.headers).has('mcp-session-id')).toBe(false);
                if (init?.method === 'GET') return new Response(null, { status: 405 });
                const message = JSON.parse(init!.body as string);
                if (message.method === 'initialize') {
                    count++;
                    return json(message.id, {
                        protocolVersion: LATEST_PROTOCOL_VERSION,
                        capabilities: {},
                        serverInfo: { name: 'stateless', version: '1' }
                    });
                }
                if (message.method === 'fail') return expired();
                return message.id === undefined ? new Response(null, { status: 202 }) : json(message.id);
            }
        });
        await client.connect(transport);
        await client.ping();
        await client.ping();
        await expect(client.request({ method: 'fail' }, EmptyResultSchema)).rejects.toMatchObject({ code: 404 });
        expect(count).toBe(1);
        await client.ping();
        expect(transport.sessionId).toBeUndefined();
    });
    it.each([false, true])('recovers through the real server protocol with JSON responses set to %s', async enableJsonResponse => {
        let active: WebStandardStreamableHTTPServerTransport | undefined;
        let server: McpServer | undefined;
        const servers: McpServer[] = [];
        let epoch = 0;
        const client = new Client({ name: 'real-client', version: '1' });
        clients.push(client);
        const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            fetch: async (url, init) => {
                const request = new Request(url, init);
                const id = request.headers.get('mcp-session-id');
                if (id && id !== active?.sessionId) return expired();
                if (!id && request.method === 'POST') {
                    epoch++;
                    const currentEpoch = epoch;
                    active = new WebStandardStreamableHTTPServerTransport({
                        sessionIdGenerator: () => `real-${currentEpoch}`,
                        enableJsonResponse
                    });
                    server = new McpServer({ name: `real-server-${epoch}`, version: `${epoch}` }, { instructions: `epoch ${epoch}` });
                    server.registerTool('version', {}, async () => ({ content: [{ type: 'text', text: `${currentEpoch}` }] }));
                    servers.push(server);
                    await server.connect(active);
                }
                return active!.handleRequest(request);
            }
        });
        try {
            await client.connect(transport);
            await expect(client.callTool({ name: 'version' })).resolves.toMatchObject({ content: [{ type: 'text', text: '1' }] });
            await server!.close();
            active = undefined;
            await expect(client.callTool({ name: 'version' })).resolves.toMatchObject({ content: [{ type: 'text', text: '2' }] });
            expect(epoch).toBe(2);
            expect(client.getServerVersion()?.name).toBe('real-server-2');
            expect(client.getInstructions()).toBe('epoch 2');
            expect(transport.sessionId).toBe('real-2');
        } finally {
            await client.close();
            await Promise.all(servers.map(value => value.close()));
        }
    });

    it('does not send late responses or handler notifications from an expired session', async () => {
        const stream = sse();
        const h = await setup(call => (call.method === 'GET' ? stream.response : undefined));
        const result = deferred<void>();
        const started = deferred<void>();
        h.client.setRequestHandler(ListRootsRequestSchema, async (_request, extra) => {
            started.resolve();
            await result.promise;
            await extra.sendNotification({ method: 'notifications/test' });
            return { roots: [] };
        });
        stream.controller.enqueue(new TextEncoder().encode('data: {"jsonrpc":"2.0","id":900,"method":"roots/list"}\n\n'));
        await started.promise;
        h.state.handle = call => (old(call) ? expired() : undefined);
        await h.request('trigger');
        result.resolve();
        await flush();
        expect(posts(h.calls, 'notifications/test')).toHaveLength(0);
        expect(h.calls.some(call => call.message?.id === 900)).toBe(false);
    });

    it('does not route another request response ID from a POST to the wrong caller', async () => {
        const h = await setup();
        const late = deferred<Response>();
        h.state.handle = call =>
            call.message?.method === 'late'
                ? late.promise
                : call.message?.method === 'wrong'
                  ? json(posts(h.calls, 'late')[0].message!.id)
                  : undefined;
        const waiting = h.request('late');
        await expect(h.request('wrong')).rejects.toThrow('response ID does not match');
        late.resolve(json(posts(h.calls, 'late')[0].message!.id));
        await waiting;
        expect(h.initializations()).toBe(1);
    });

    it('does not cancel a completed call later when its signal is aborted in a new session', async () => {
        const h = await setup();
        const controller = new AbortController();
        await h.request('completed', { signal: controller.signal });
        h.state.handle = call => (old(call) ? expired() : undefined);
        await h.request('trigger');
        controller.abort();
        await flush();
        expect(posts(h.calls, 'notifications/cancelled')).toHaveLength(0);
    });
    it('never retries a request already completed on SSE before its delayed POST 404', async () => {
        const stream = sse();
        const post = deferred<Response>();
        const h = await setup(call => (call.method === 'GET' ? stream.response : undefined));
        h.state.handle = call => (old(call) && call.message?.method === 'completed' ? post.promise : undefined);
        const completed = h.request('completed');
        await expect.poll(() => posts(h.calls, 'completed').length).toBe(1);
        const id = posts(h.calls, 'completed')[0].message!.id;
        stream.controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n\n`));
        await completed;
        post.resolve(expired());
        await expect.poll(() => h.initializations()).toBe(2);
        await h.request('after');
        expect(posts(h.calls, 'completed')).toHaveLength(1);
    });
});
