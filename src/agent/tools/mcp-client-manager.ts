import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Tool } from '@modelcontextprotocol/client';

export type McpServerConnection = {
  key: string;
  url: URL;
  authorization?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type Session = { client: Client; transport: StreamableHTTPClientTransport; touchedAt: number; pending?: Promise<void> };

/** Generic Streamable HTTP MCP client pool. Server-specific auth and policy stay outside this class. */
export class McpClientManager {
  private readonly sessions = new Map<string, Session>();
  private readonly timeoutMs: number;
  private readonly idleMs: number;

  constructor(options: { timeoutMs?: number; idleMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.idleMs = options.idleMs ?? 5 * 60_000;
  }

  async connect(server: McpServerConnection): Promise<Session> {
    await this.prune();
    const current = this.sessions.get(server.key);
    if (current) {
      if (current.pending) await current.pending;
      current.touchedAt = Date.now();
      return current;
    }
    const client = new Client({ name: 'icn-ai', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(server.url, {
      requestInit: server.authorization ? { headers: { authorization: server.authorization } } : undefined,
      fetch: server.fetch,
      redirectPolicy: 'same-origin',
    });
    const session: Session = { client, transport, touchedAt: Date.now() };
    transport.onclose = () => { if (this.sessions.get(server.key) === session) this.sessions.delete(server.key); };
    session.pending = client.connect(transport, { timeout: server.timeoutMs ?? this.timeoutMs });
    this.sessions.set(server.key, session);
    if (this.sessions.size > 100) {
      const oldest = [...this.sessions].sort((a, b) => a[1].touchedAt - b[1].touchedAt)[0];
      if (oldest && oldest[0] !== server.key) await this.invalidate(oldest[0]);
    }
    try {
      await session.pending;
      session.pending = undefined;
      return session;
    } catch (error) {
      this.sessions.delete(server.key);
      await transport.close().catch(() => undefined);
      throw error;
    }
  }

  async discover(server: McpServerConnection, signal?: AbortSignal): Promise<Tool[]> {
    const session = await this.connect(server);
    try {
      const response = await session.client.listTools({}, { timeout: server.timeoutMs ?? this.timeoutMs, signal });
      session.touchedAt = Date.now();
      return response.tools;
    } catch (error) {
      await this.invalidate(server.key);
      throw error;
    }
  }

  async execute(server: McpServerConnection, name: string, arguments_: Record<string, unknown>, signal?: AbortSignal) {
    const session = await this.connect(server);
    try {
      const result = await session.client.callTool({ name, arguments: arguments_ }, {
        timeout: server.timeoutMs ?? this.timeoutMs,
        signal,
      });
      session.touchedAt = Date.now();
      return result;
    } catch (error) {
      // Never retry tool calls automatically; MCP operations may have side effects.
      await this.invalidate(server.key);
      throw error;
    }
  }

  async health(server: McpServerConnection, signal?: AbortSignal): Promise<boolean> {
    const session = await this.connect(server);
    try {
      await session.client.ping({ timeout: Math.min(server.timeoutMs ?? this.timeoutMs, 5000), signal });
      session.touchedAt = Date.now();
      return true;
    } catch {
      await this.invalidate(server.key);
      return false;
    }
  }

  async invalidate(key: string) {
    const session = this.sessions.get(key);
    this.sessions.delete(key);
    if (session) await session.transport.close().catch(() => undefined);
  }

  async invalidatePrefix(prefix: string) {
    await Promise.all([...this.sessions.keys()].filter((key) => key.startsWith(prefix)).map((key) => this.invalidate(key)));
  }

  async prune() {
    const cutoff = Date.now() - this.idleMs;
    await Promise.all([...this.sessions].filter(([, session]) => session.touchedAt < cutoff)
      .map(([key]) => this.invalidate(key)));
  }

  async close() {
    await Promise.all([...this.sessions.keys()].map((key) => this.invalidate(key)));
  }
}
