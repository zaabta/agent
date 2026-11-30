import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Activity, Check, ChevronDown, CircleAlert, LoaderCircle, Plus, RefreshCw, Server, Wrench } from "lucide-react";
import { api, ApiError, type CustomToolConnection } from "../../lib/api/client";
import { useAuth } from "../../lib/auth/AuthProvider";
import "./CustomTools.css";

type AuthStrategy = "NONE" | "ATOMIC_COOKIE_REFRESH" | "OAUTH2_REFRESH";
type Draft = { id: string; name: string; url: string; auth: AuthStrategy; tokenUrl: string; clientId: string };
const empty: Draft = { id: "", name: "", url: "", auth: "NONE", tokenUrl: "", clientId: "" };
const key = ["custom-tool-profiles"];
function profilePayload(draft: Draft) {
  const endpoint = new URL(draft.url);
  return {
    displayName: draft.name.trim(), baseUrl: `${endpoint.origin}/`, mcpServerUrl: endpoint.toString(),
    mcpTransport: "STREAMABLE_HTTP" as const, mcpAuthMode: draft.auth === "NONE" ? "NONE" as const : "PER_USER" as const,
    authStrategy: draft.auth, allowLocalHttp: endpoint.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(endpoint.hostname),
    ...(draft.tokenUrl ? { tokenUrl: draft.tokenUrl } : {}), ...(draft.clientId ? { clientId: draft.clientId } : {}),
  };
}
function message(error: unknown) {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "The request failed.";
}

export function McpClients() {
  const auth = useAuth();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(empty);
  const [editing, setEditing] = useState("");
  const [open, setOpen] = useState(false);
  const [logsFor, setLogsFor] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const profiles = useQuery({ queryKey: key, queryFn: ({ signal }) => api.customToolConnections(signal), enabled: !!auth.session, retry: false });
  const capability = useQuery({ queryKey: ["custom-tool-profile-capabilities"], queryFn: ({ signal }) => api.customToolConnectionCapabilities(signal), enabled: !!auth.session, retry: false });
  const servers = profiles.data?.filter((item) => !!item.mcpServerUrl) ?? [];
  const canManage = capability.data?.canManageProfiles === true;
  const logs = useQuery({ queryKey: ["mcp-logs", logsFor], queryFn: ({ signal }) => api.mcpExecutionLogs(logsFor, signal), enabled: !!logsFor && canManage, retry: false });
  const invalidate = async () => { await qc.invalidateQueries({ queryKey: key }); };
  const save = useMutation({
    mutationFn: () => editing ? api.updateCustomToolConnection(editing, { ...profilePayload(draft), enabled: true }) : api.createCustomToolConnection({ id: draft.id, ...profilePayload(draft) }),
    onSuccess: async () => { setOpen(false); setEditing(""); setDraft(empty); setError(""); setNotice(editing ? "External MCP connection updated." : "External MCP connection registered."); await invalidate(); },
    onError: (e) => setError(message(e)),
  });
  const update = useMutation({
    mutationFn: ({ profile, patch }: { profile: CustomToolConnection; patch: { enabled?: boolean; mcpAllowedTools?: string[] } }) => api.updateCustomToolConnection(profile.id, { displayName: profile.displayName, baseUrl: profile.baseUrl, ...patch }),
    onSuccess: invalidate, onError: (e) => setError(message(e)),
  });
  const action = useMutation({
    mutationFn: async ({ id, kind }: { id: string; kind: "test" | "discover" }) => kind === "test" ? api.testMcpConnection(id) : api.discoverMcpTools(id),
    onSuccess: async (result, variables) => { setError(""); setNotice(variables.kind === "test" && "healthy" in result ? (result.healthy ? "Connection test succeeded." : "Connection test failed.") : `Discovered ${"mcpDiscoveredTools" in result ? result.mcpDiscoveredTools?.length ?? 0 : 0} tool(s). Select the tools to enable below.`); await invalidate(); },
    onError: (e) => setError(message(e)),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    try {
      const endpoint = new URL(draft.url);
      if (!(endpoint.protocol === "https:" || endpoint.protocol === "http:")) throw new Error("Use an HTTPS MCP URL.");
      if (endpoint.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(endpoint.hostname)) throw new Error("Use HTTPS for non-local MCP servers.");
      if (draft.auth === "OAUTH2_REFRESH" && (!draft.tokenUrl.trim() || !draft.clientId.trim())) throw new Error("OAuth requires a token URL and client ID.");
      save.mutate();
    } catch (e) { setError(message(e)); }
  }
  function edit(profile: CustomToolConnection) {
    const auth = profile.authStrategy === "ATOMIC_COOKIE_REFRESH" || profile.authStrategy === "OAUTH2_REFRESH" ? profile.authStrategy : "NONE";
    setEditing(profile.id); setDraft({ id: profile.id, name: profile.displayName, url: profile.mcpServerUrl ?? "", auth, tokenUrl: profile.tokenUrl ?? "", clientId: profile.clientId ?? "" }); setOpen(true); setError("");
  }

  return <main className="custom-tools-page mcp-servers-page">
    <header className="custom-tools-header"><div><div className="custom-tools-eyebrow">MCP MANAGEMENT</div><h1>MCP Clients</h1><p>Manage outgoing connections from ICN AI to external MCP servers.</p></div>
      {canManage && <button className="button primary custom-tools-add" type="button" onClick={() => { setEditing(""); setDraft(empty); setOpen(true); }}><Plus size={16}/> Add MCP client</button>}
    </header>
    {!auth.session ? <p className="custom-tools-message">Sign in to manage external MCP connections.</p> : profiles.isPending || capability.isPending ? <p className="custom-tools-message"><LoaderCircle className="spin" size={16}/> Loading external MCP connections…</p> : profiles.isError || capability.isError ? <div className="custom-tools-error" role="alert">{message(profiles.error ?? capability.error)}</div> : <>
      {!canManage && <div className="custom-tools-permission"><div><h2>Administrator access required</h2><p>Only the configured installation owner can register external MCP clients, discover tools, and view execution logs.</p></div></div>}
      {error && <div className="custom-tools-error" role="alert">{error}</div>}{notice && <p className="custom-tools-notice" role="status">{notice}</p>}
      {open && canManage && <form className="mcp-editor" onSubmit={submit}>
        <div><span className="custom-tools-eyebrow">{editing ? "CLIENT SETTINGS" : "NEW CLIENT"}</span><h2>{editing ? `Edit ${draft.name}` : "Connect an external MCP server"}</h2><p>The URL must pass the backend destination security policy. Credentials stay encrypted in the backend.</p></div>
        <div className="mcp-form-grid">
          {!editing && <label>Server ID<input required pattern="[a-z][a-z0-9_-]{0,63}" maxLength={64} value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value })} placeholder="atomic_mcp"/><small>Lowercase letters, numbers, hyphens, and underscores.</small></label>}
          <label>Server name<input required maxLength={120} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Atomic"/></label>
          <label className="mcp-url-field">Streamable HTTP URL<input type="url" required value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://atomic.example.com/mcp"/></label>
          <label>Authentication<select value={draft.auth} onChange={(e) => setDraft({ ...draft, auth: e.target.value as AuthStrategy })}><option value="NONE">No per-user authentication</option><option value="ATOMIC_COOKIE_REFRESH">Per-user Atomic account</option><option value="OAUTH2_REFRESH">Per-user OAuth account</option></select><small>After registration, users can connect through <Link to="/agent-studio/connections">Connection Profiles</Link>.</small></label>
          {draft.auth === "OAUTH2_REFRESH" && <><label>OAuth token URL<input type="url" required value={draft.tokenUrl} onChange={(e) => setDraft({ ...draft, tokenUrl: e.target.value })}/></label><label>OAuth client ID<input required value={draft.clientId} onChange={(e) => setDraft({ ...draft, clientId: e.target.value })}/></label></>}
        </div>
        <div className="mcp-form-actions"><button className="button primary" type="submit" disabled={save.isPending}>{save.isPending ? <LoaderCircle className="spin" size={15}/> : <Check size={15}/>} Save MCP client</button><button className="button secondary" type="button" onClick={() => { setOpen(false); setEditing(""); setError(""); }}>Cancel</button></div>
      </form>}
      {servers.length === 0 ? <div className="connection-profiles-empty"><div className="connection-profiles-empty-icon"><Server size={22}/></div><h2>No external MCP clients configured</h2><p>Connect an external Streamable HTTP MCP server to discover tools and make approved tools available to the agent.</p></div> : <div className="mcp-server-list">{servers.map((server) => {
        const discovered = server.mcpDiscoveredTools ?? []; const allowed = server.mcpAllowedTools ?? [];
        return <section className="mcp-server-card" key={server.id}>
          <div className="mcp-server-heading"><div className="mcp-server-icon"><Server size={18}/></div><div className="mcp-server-title"><h2>{server.displayName}</h2><code>{server.mcpServerUrl}</code></div><span className={`mcp-status ${server.mcpConnectionStatus?.toLowerCase() ?? "disconnected"}`}><span/>{server.mcpConnectionStatus ?? "DISCONNECTED"}</span></div>
          <div className="mcp-server-meta"><span>{server.enabled ? "Enabled" : "Disabled"}</span><span>{allowed.length} enabled / {discovered.length} discovered tools</span><span>{server.mcpLastDiscoveryAt ? `Discovered ${new Date(server.mcpLastDiscoveryAt).toLocaleString()}` : "Not discovered yet"}</span></div>
          <div className="mcp-server-actions">{canManage && <><button className="button secondary" type="button" disabled={action.isPending || !server.enabled} onClick={() => action.mutate({ id: server.id, kind: "test" })}><Activity size={14}/> Test</button><button className="button secondary" type="button" disabled={action.isPending || !server.enabled} onClick={() => action.mutate({ id: server.id, kind: "discover" })}><RefreshCw size={14}/> Discover tools</button><button className="button secondary" type="button" onClick={() => edit(server)}>Edit</button><button className="button secondary" type="button" onClick={() => update.mutate({ profile: server, patch: { enabled: !server.enabled } })}>{server.enabled ? "Disable" : "Enable"}</button><button className="button secondary" type="button" onClick={() => setLogsFor(logsFor === server.id ? "" : server.id)}><ChevronDown size={14}/> Execution logs</button></>}</div>
          {discovered.length > 0 && <div className="mcp-tool-list"><h3><Wrench size={15}/> Available tools</h3>{discovered.map((tool) => <label className="mcp-tool-row" key={tool.name}><span><strong>{tool.name}</strong><small>{tool.description || "No description provided."}</small></span><input type="checkbox" checked={allowed.includes(tool.name)} disabled={!canManage || update.isPending || !server.enabled} onChange={(e) => update.mutate({ profile: server, patch: { mcpAllowedTools: e.target.checked ? [...allowed, tool.name] : allowed.filter((name) => name !== tool.name) } })} aria-label={`Enable ${tool.name}`}/></label>)}</div>}
          {logsFor === server.id && canManage && <div className="mcp-log-panel"><h3>Recent executions</h3>{logs.isPending ? <p>Loading logs…</p> : logs.isError ? <p className="mcp-log-error"><CircleAlert size={14}/> {message(logs.error)}</p> : logs.data?.length ? <div className="mcp-log-table"><div className="mcp-log-header"><span>Tool</span><span>Result</span><span>Latency</span><span>When</span></div>{logs.data.map((log, index) => <div className="mcp-log-row" key={`${log.logicalRequestId ?? log.createdAt}-${index}`}><span>{log.toolName}</span><span className={log.success ? "success" : "failure"}>{log.success ? "Success" : log.errorCategory ?? "Failed"}</span><span>{log.latencyMs} ms</span><span>{new Date(log.createdAt).toLocaleString()}</span></div>)}</div> : <p>No executions recorded.</p>}</div>}
        </section>;
      })}</div>}
    </>}
  </main>;
}
