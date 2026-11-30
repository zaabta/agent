import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Check, ChevronLeft, ChevronRight, Clipboard, Copy, LoaderCircle, LockKeyhole, Plus, RefreshCw, Server, ShieldCheck, Terminal, Users, Wrench, X, type LucideIcon } from "lucide-react";
import { api, ApiError, type McpServerAdmin, type McpServerClient, type McpServerTool } from "../../lib/api/client";
import { useAuth } from "../../lib/auth/AuthProvider";
import "./CustomTools.css";

type Tab = "overview" | "tools" | "clients" | "instructions" | "logs";
const queryKey = ["incoming-mcp-server"];
function errorMessage(error: unknown) {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return "You do not have administrator access to MCP Server management.";
  return error instanceof Error ? error.message : "The request failed.";
}
async function copy(value: string) { await navigator.clipboard.writeText(value); }
function Button({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) { return <button className="button secondary" {...props}>{children}</button>; }

export function McpServerManagement() {
  const auth = useAuth(); const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [logPage, setLogPage] = useState(1);
  const [filters, setFilters] = useState({ from: "", to: "", clientId: "", toolId: "", status: "" });
  const [createdCredential, setCreatedCredential] = useState<{ clientId: string; clientSecret: string } | null>(null);
  const [notice, setNotice] = useState("");
  const server = useQuery({ queryKey: [...queryKey, "settings"], queryFn: ({ signal }) => api.mcpServerAdmin(signal), enabled: !!auth.session, retry: false, refetchInterval: 30_000 });
  const tools = useQuery({ queryKey: [...queryKey, "tools"], queryFn: ({ signal }) => api.mcpServerTools(signal), enabled: !!auth.session && server.isSuccess, retry: false });
  const clients = useQuery({ queryKey: [...queryKey, "clients"], queryFn: ({ signal }) => api.mcpServerClients(signal), enabled: !!auth.session && server.isSuccess, retry: false });
  const sessions = useQuery({ queryKey: [...queryKey, "sessions"], queryFn: ({ signal }) => api.mcpServerSessions(signal), enabled: !!auth.session && server.isSuccess, retry: false, refetchInterval: 30_000 });
  const logQuery = useQuery({ queryKey: [...queryKey, "logs", logPage, filters], queryFn: ({ signal }) => api.mcpServerLogs({ page: logPage, pageSize: 25, ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)) }, signal), enabled: !!auth.session && server.isSuccess && tab === "logs", retry: false });
  const refresh = async () => { await Promise.all([qc.invalidateQueries({ queryKey }), qc.invalidateQueries({ queryKey: ["incoming-mcp-server"] })]); };
  const updateSettings = useMutation({ mutationFn: (payload: Parameters<typeof api.updateMcpServerSettings>[0]) => api.updateMcpServerSettings(payload), onSuccess: async () => { setNotice("MCP Server settings saved."); await refresh(); }, onError: (error) => setNotice(errorMessage(error)) });
  const updateTool = useMutation({ mutationFn: ({ id, policy }: { id: string; policy: Pick<McpServerTool, "enabled" | "readOnly" | "sensitivity" | "maskFields"> }) => api.updateMcpServerTool(id, policy), onSuccess: refresh, onError: (error) => setNotice(errorMessage(error)) });
  const createClient = useMutation({ mutationFn: ({ name, allowedTools }: { name: string; allowedTools: string[] }) => api.createMcpServerClient(name, allowedTools), onSuccess: async (credential) => { setCreatedCredential(credential); setTab("clients"); await refresh(); }, onError: (error) => setNotice(errorMessage(error)) });
  const updateClient = useMutation({ mutationFn: ({ id, allowedTools }: { id: string; allowedTools: string[] }) => api.updateMcpServerClient(id, allowedTools), onSuccess: refresh, onError: (error) => setNotice(errorMessage(error)) });
  const revokeClient = useMutation({ mutationFn: (id: string) => api.revokeMcpServerClient(id), onSuccess: refresh, onError: (error) => setNotice(errorMessage(error)) });
  const revokeSession = useMutation({ mutationFn: (id: string) => api.revokeMcpServerSession(id), onSuccess: refresh, onError: (error) => setNotice(errorMessage(error)) });
  const testTool = useMutation({ mutationFn: ({ id, args }: { id: string; args: unknown }) => api.testMcpServerTool(id, args) });
  const enabledTools = useMemo(() => (tools.data ?? []).filter((tool) => tool.enabled && tool.readOnly), [tools.data]);
  const sources = useMemo(() => [...new Set((tools.data ?? []).map((tool) => tool.source))].sort(), [tools.data]);

  if (!auth.session) return <main className="custom-tools-page"><p className="custom-tools-message">Sign in to manage the incoming MCP server.</p></main>;
  if (server.isPending) return <main className="custom-tools-page"><p className="custom-tools-message"><LoaderCircle className="spin" size={16}/> Loading MCP Server settings…</p></main>;
  if (server.isError) return <main className="custom-tools-page"><header className="custom-tools-header"><div><div className="custom-tools-eyebrow">MCP MANAGEMENT</div><h1>MCP Server</h1></div><Button onClick={() => void server.refetch()}><RefreshCw size={14}/> Retry</Button></header><div className="custom-tools-error" role="alert">{errorMessage(server.error)}</div></main>;
  const model = server.data;
  const endpoint = model.endpoint;
  const tokenUrl = endpoint ? new URL("/api/mcp/oauth/token", endpoint).toString() : null;
  const isUpdating = updateSettings.isPending;
  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3500); };

  return <main className="custom-tools-page mcp-admin-page">
    <header className="custom-tools-header"><div><div className="custom-tools-eyebrow">MCP MANAGEMENT</div><h1>MCP Server</h1><p>Configure external access to authorized ICN AI tools.</p></div><div className="mcp-top-status"><span className={`mcp-status ${model.enabled ? "connected" : "disconnected"}`}><span/>{model.enabled ? "Enabled" : "Disabled"}</span><span className={`mcp-status ${model.stats.healthy ? "connected" : "error"}`}><span/>{model.stats.healthy ? "Endpoint configured" : "Endpoint unavailable"}</span></div></header>
    {notice && <p className="custom-tools-notice" role="status">{notice}</p>}
    {updateTool.isError && <ErrorBox message={errorMessage(updateTool.error)}/>} {updateClient.isError && <ErrorBox message={errorMessage(updateClient.error)}/>} {revokeClient.isError && <ErrorBox message={errorMessage(revokeClient.error)}/>} {revokeSession.isError && <ErrorBox message={errorMessage(revokeSession.error)}/>}
    <nav className="mcp-tabs" aria-label="MCP Server pages">{(["overview", "tools", "clients", "instructions", "logs"] as Tab[]).map((item) => <button type="button" key={item} className={tab === item ? "active" : ""} onClick={() => setTab(item)}>{item === "tools" ? "Exposed tools" : item === "clients" ? "External clients" : item === "logs" ? "Execution logs" : item === "instructions" ? "Connect" : "Overview"}</button>)}</nav>
    {tab === "overview" && <Overview model={model} endpoint={endpoint} disabled={isUpdating} onToggle={() => updateSettings.mutate({ enabled: !model.enabled })} onSaveSettings={(payload) => updateSettings.mutate(payload)} savingSettings={isUpdating} settingsError={updateSettings.isError ? errorMessage(updateSettings.error) : ""} onCopy={async () => { if (endpoint) { await copy(endpoint); flash("MCP endpoint copied."); } }} />}
    {tab === "tools" && <ToolExposure tools={tools.data ?? []} loading={tools.isPending} error={tools.isError ? errorMessage(tools.error) : ""} sources={sources} pending={updateTool.isPending} onSave={(id, policy) => updateTool.mutate({ id, policy })} onTest={(id, args) => testTool.mutate({ id, args })} testState={testTool} />}
    {tab === "clients" && <ClientManagement clients={clients.data ?? []} sessions={sessions.data ?? []} tools={enabledTools} loading={clients.isPending || sessions.isPending} error={clients.isError ? errorMessage(clients.error) : sessions.isError ? errorMessage(sessions.error) : ""} credential={createdCredential} onDismissCredential={() => setCreatedCredential(null)} onCreate={(name, allowedTools) => createClient.mutateAsync({ name, allowedTools })} creating={createClient.isPending} onSaveTools={(id, allowedTools) => updateClient.mutate({ id, allowedTools })} saving={updateClient.isPending} onRevokeClient={(id) => revokeClient.mutate(id)} onRevokeSession={(id) => revokeSession.mutate(id)} />}
    {tab === "instructions" && <ConnectionInstructions endpoint={endpoint} tokenUrl={tokenUrl} />}
    {tab === "logs" && <ExecutionLogs clients={clients.data ?? []} tools={tools.data ?? []} logs={logQuery.data} loading={logQuery.isPending} error={logQuery.isError ? errorMessage(logQuery.error) : ""} filters={filters} onFilters={(value) => { setFilters(value); setLogPage(1); }} page={logPage} onPage={setLogPage} />}
  </main>;
}

function Overview({ model, endpoint, disabled, onToggle, onCopy, onSaveSettings, savingSettings, settingsError }: { model: McpServerAdmin; endpoint: string | null; disabled: boolean; onToggle: () => void; onCopy: () => void; onSaveSettings: (payload: Parameters<typeof api.updateMcpServerSettings>[0]) => void; savingSettings: boolean; settingsError: string }) {
  const stats = model.stats;
  const metrics: { label: string; value: string | number; Icon: LucideIcon }[] = [
    { label: "Exposed tools", value: stats.exposedTools, Icon: Wrench }, { label: "Active connections", value: stats.activeConnections, Icon: Users },
    { label: "Authorized clients", value: stats.authorizedClients, Icon: ShieldCheck }, { label: "Total requests", value: stats.totalRequests, Icon: Activity },
    { label: "Successful", value: stats.successfulExecutions, Icon: Check }, { label: "Failed", value: stats.failedExecutions, Icon: X },
    { label: "Average response", value: `${Math.round(stats.averageResponseTimeMs)} ms`, Icon: Activity },
  ];
  return <div className="mcp-panel-stack">
    <section className="mcp-overview-card"><div className="mcp-overview-title"><div className="mcp-server-icon"><Server size={19}/></div><div><span>INCOMING MCP ENDPOINT</span><h2>ICN AI MCP Server</h2></div><button className={`mcp-toggle ${model.enabled ? "on" : ""}`} type="button" aria-pressed={model.enabled} disabled={disabled || !endpoint} onClick={onToggle}>{disabled ? "Saving…" : model.enabled ? "Disable server" : "Enable server"}</button></div>
      <div className="mcp-endpoint-row"><code>{endpoint ?? "MCP_PUBLIC_URL is not configured"}</code>{endpoint && <Button onClick={onCopy}><Copy size={14}/> Copy endpoint</Button>}</div>
      <div className="mcp-config-facts"><div><span>Transport</span><strong>Streamable HTTP</strong></div><div><span>Authentication</span><strong>OAuth 2.0 · client_credentials</strong></div><div><span>Scope</span><strong>mcp</strong></div><div><span>Health</span><strong>{stats.healthy ? "Public URL configured" : "Configure MCP_PUBLIC_URL"}</strong></div></div>
    </section>
    <section className="mcp-stat-grid">{metrics.map(({ label, value, Icon }) => <div className="mcp-stat-card" key={label}><div><span>{label}</span><Icon size={16}/></div><strong>{value}</strong></div>)}</section>
    <SettingsPanel key={model.updatedAt ?? "defaults"} model={model} onSave={onSaveSettings} saving={savingSettings} error={settingsError}/>
  </div>;
}

function SettingsPanel({ model, onSave, saving, error }: { model: McpServerAdmin; onSave: (payload: Parameters<typeof api.updateMcpServerSettings>[0]) => void; saving: boolean; error: string }) {
  const [personal, setPersonal] = useState(model.maskPersonalData); const [fields, setFields] = useState(model.maskFields.join(", "));
  const [bytes, setBytes] = useState(String(model.maxResponseBytes)); const [rate, setRate] = useState(String(model.rateLimitPerMinute));
  return <form className="mcp-policy-card" onSubmit={(event) => { event.preventDefault(); onSave({ maskPersonalData: personal, maskFields: fields.split(",").map((item) => item.trim()).filter(Boolean), maxResponseBytes: Number(bytes), rateLimitPerMinute: Number(rate) }); }}>
    <div className="mcp-section-heading"><div><h2><ShieldCheck size={17}/> Data protection and limits</h2><p>Enforced in the MCP server before tool results are returned.</p></div></div>
    <label className="mcp-inline-check"><input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)}/> Mask email addresses and phone numbers</label>
    <label className="mcp-field">Protected fields<input value={fields} onChange={(e) => setFields(e.target.value)} placeholder="nationalId, phoneNumber"/><small>Field names are matched recursively and redacted from tool results.</small></label>
    <div className="mcp-settings-grid"><label className="mcp-field">Maximum response bytes<input type="number" min={1024} max={1000000} value={bytes} onChange={(e) => setBytes(e.target.value)}/></label><label className="mcp-field">Requests per user per minute<input type="number" min={1} max={600} value={rate} onChange={(e) => setRate(e.target.value)}/></label></div>
    <button className="button primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save protection settings"}</button>{error && <span className="mcp-inline-error">{error}</span>}
  </form>;
}

type ToolTestState = { isPending: boolean; isError: boolean; isSuccess: boolean; error: unknown; data?: { success: boolean; result: unknown; error: string | null }; variables?: { id: string; args: unknown } };
function ToolExposure({ tools, loading, error, sources, pending, onSave, onTest, testState }: { tools: McpServerTool[]; loading: boolean; error: string; sources: string[]; pending: boolean; onSave: (id: string, policy: Pick<McpServerTool, "enabled" | "readOnly" | "sensitivity" | "maskFields">) => void; onTest: (id: string, args: unknown) => void; testState: ToolTestState }) {
  const [source, setSource] = useState("all"); const [status, setStatus] = useState("all");
  const visible = tools.filter((tool) => (source === "all" || tool.source === source) && (status === "all" || (status === "enabled") === tool.enabled));
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error}/>;
  return <section className="mcp-policy-card"><div className="mcp-section-heading"><div><h2><Wrench size={17}/> Dynamic tool exposure</h2><p>Tools come from the authenticated unified registry. Only read-only tools can be exposed.</p></div><div className="mcp-filter-row"><select value={source} onChange={(e) => setSource(e.target.value)}><option value="all">All sources</option>{sources.map((item) => <option key={item}>{item}</option>)}</select><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option><option value="enabled">Exposed</option><option value="disabled">Not exposed</option></select></div></div>
    {!visible.length ? <Empty text="No tools match these filters."/> : <div className="mcp-exposed-tools">{visible.map((tool) => <ToolPolicyRow key={`${tool.id}:${tool.enabled}:${tool.sensitivity}:${tool.maskFields.join(",")}`} tool={tool} pending={pending} testState={testState} onSave={onSave} onTest={onTest}/>)}</div>}
  </section>;
}

function ToolPolicyRow({ tool, pending, testState, onSave, onTest }: { tool: McpServerTool; pending: boolean; testState: ToolTestState; onSave: (id: string, policy: Pick<McpServerTool, "enabled" | "readOnly" | "sensitivity" | "maskFields">) => void; onTest: (id: string, args: unknown) => void }) {
  const [enabled, setEnabled] = useState(tool.enabled); const [sensitivity, setSensitivity] = useState(tool.sensitivity); const [maskFields, setMaskFields] = useState(tool.maskFields.join(", ")); const [args, setArgs] = useState("{}"); const [argsError, setArgsError] = useState("");
  function runTest() { try { const parsed = JSON.parse(args); setArgsError(""); onTest(tool.id, parsed); } catch { setArgsError("Enter valid JSON arguments."); } }
  return <details className="mcp-tool-policy"><summary><span><b>{tool.id}</b><small>{tool.description}</small></span><span className="mcp-tool-summary-meta"><code>{tool.source}</code><i className={`mcp-dot ${tool.enabled ? "on" : ""}`}/>{tool.enabled ? "Exposed" : "Disabled"}</span></summary>
    <div className="mcp-tool-policy-body"><label className="mcp-inline-check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)}/> Expose to authorized MCP clients</label><span className="mcp-readonly-label"><LockKeyhole size={13}/> Read-only access enforced</span>
      <div className="mcp-settings-grid"><label className="mcp-field">Sensitivity<select value={sensitivity} onChange={(e) => setSensitivity(e.target.value as McpServerTool["sensitivity"])}>{["PUBLIC", "INTERNAL", "CONFIDENTIAL", "PERSONAL"].map((value) => <option key={value}>{value}</option>)}</select></label><label className="mcp-field">Additional fields to mask<input value={maskFields} onChange={(e) => setMaskFields(e.target.value)} placeholder="email, accountNumber"/></label></div>
      <div className="mcp-tool-policy-actions"><Button disabled={pending || !tool.readOnly} onClick={() => onSave(tool.id, { enabled, readOnly: true, sensitivity, maskFields: maskFields.split(",").map((field) => field.trim()).filter(Boolean) })}>Save tool policy</Button><details className="mcp-test-disclosure"><summary>Test with my authorized session</summary><div className="mcp-test-box"><label className="mcp-field">Input arguments (JSON)<textarea rows={5} value={args} onChange={(e) => setArgs(e.target.value)}/></label><Button onClick={runTest} disabled={testState.isPending}>{testState.isPending ? "Running…" : "Run test"}</Button>{argsError && <span className="mcp-inline-error">{argsError}</span>}{testState.variables?.id === tool.id && testState.isError && <ErrorBox message={errorMessage(testState.error)} />}{testState.variables?.id === tool.id && testState.isSuccess && <pre className="mcp-result-preview">{JSON.stringify(testState.data, null, 2)}</pre>}</div></details></div>
      <details className="mcp-schema-disclosure"><summary>Input schema</summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>
    </div>
  </details>;
}

function ClientManagement({ clients, sessions, tools, loading, error, credential, onDismissCredential, onCreate, creating, onSaveTools, saving, onRevokeClient, onRevokeSession }: { clients: McpServerClient[]; sessions: { id: string; clientId: string; userId: string; createdAt: string; expiresAt: string }[]; tools: McpServerTool[]; loading: boolean; error: string; credential: { clientId: string; clientSecret: string } | null; onDismissCredential: () => void; onCreate: (name: string, tools: string[]) => Promise<unknown>; creating: boolean; onSaveTools: (id: string, tools: string[]) => void; saving: boolean; onRevokeClient: (id: string) => void; onRevokeSession: (id: string) => void }) {
  const [formOpen, setFormOpen] = useState(false); const [name, setName] = useState(""); const [newTools, setNewTools] = useState<string[]>([]);
  async function submitClient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try { await onCreate(name, newTools); setName(""); setFormOpen(false); }
    catch { /* The parent mutation reports its sanitized API error. */ }
  }
  if (loading) return <Loading/>; if (error) return <ErrorBox message={error}/>;
  return <div className="mcp-panel-stack"><section className="mcp-policy-card"><div className="mcp-section-heading"><div><h2><Users size={17}/> External MCP clients</h2><p>Credentials are shown once when created. Only hashed secrets and token metadata are stored.</p></div><button className="button primary" type="button" onClick={() => { setNewTools([]); setFormOpen(!formOpen); }}><Plus size={15}/> Register client</button></div>
    {credential && <div className="mcp-secret-once"><div><strong>Copy this client secret now.</strong><p>It cannot be retrieved again; revoke the client and create a replacement if lost.</p><code>Client ID: {credential.clientId}</code><code>Client secret: {credential.clientSecret}</code></div><Button onClick={() => void copy(`Client ID: ${credential.clientId}\nClient Secret: ${credential.clientSecret}`).then(onDismissCredential)}><Copy size={14}/> Copy &amp; dismiss</Button><button className="mcp-dismiss-secret" aria-label="Dismiss one-time credentials" onClick={onDismissCredential}><X size={15}/></button></div>}
    {formOpen && <form className="mcp-client-create" onSubmit={submitClient}><label className="mcp-field">Client name<input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Desktop"/></label><strong>Allowed tools</strong>{tools.length ? <div className="mcp-check-grid">{tools.map((tool) => <label key={tool.id}><input type="checkbox" checked={newTools.includes(tool.id)} onChange={(e) => setNewTools(e.target.checked ? [...newTools, tool.id] : newTools.filter((id) => id !== tool.id))}/>{tool.id}</label>)}</div> : <p>No enabled tools are available yet. You can register this client with no tool access and add permissions later.</p>}<button className="button primary" disabled={creating}>{creating ? "Registering…" : "Create client credential"}</button></form>}
    {!clients.length ? <Empty text="No external clients registered."/> : <div className="mcp-client-list">{clients.map((client) => <ClientRow key={client.id} client={client} tools={tools} saving={saving} onSave={onSaveTools} onRevoke={onRevokeClient}/>)}</div>}
  </section>
    <section className="mcp-policy-card"><div className="mcp-section-heading"><div><h2>Verified active sessions</h2><p>Sessions listed below are active, unexpired bearer-token sessions confirmed by the backend.</p></div></div>{sessions.length ? <div className="mcp-session-list">{sessions.map((session) => <div className="mcp-session-row" key={session.id}><span><b>{clients.find((client) => client.clientId === session.clientId)?.name ?? session.clientId}</b><small>User {session.userId} · expires {new Date(session.expiresAt).toLocaleString()}</small></span><Button onClick={() => onRevokeSession(session.id)}>Revoke session</Button></div>)}</div> : <Empty text="No active client sessions. A registered client is not considered connected until the backend issues a token."/>}</section>
  </div>;
}

function ClientRow({ client, tools, saving, onSave, onRevoke }: { client: McpServerClient; tools: McpServerTool[]; saving: boolean; onSave: (id: string, tools: string[]) => void; onRevoke: (id: string) => void }) {
  const defaults = client.allowedTools ?? tools.map((tool) => tool.id); const [selected, setSelected] = useState(defaults);
  const toolIds = [...new Set([...tools.map((tool) => tool.id), ...(client.allowedTools ?? [])])]; const toolMap = new Map(tools.map((tool) => [tool.id, tool]));
  return <details className="mcp-client-row"><summary><span><b>{client.name}</b><small>{client.clientId} · registered {new Date(client.createdAt).toLocaleDateString()}</small></span><span className="mcp-client-status">{client.revokedAt ? "Revoked" : client.activeSessions ? `${client.activeSessions} active session(s)` : "No active sessions"}</span></summary><div className="mcp-client-body"><p>Allowed tools: {selected.length} · owned by user {client.userId}{client.allowedTools === null ? " · legacy client inherits all exposed tools" : ""}</p><div className="mcp-check-grid">{toolIds.map((id) => <label key={id}><input type="checkbox" disabled={!!client.revokedAt} checked={selected.includes(id)} onChange={(e) => setSelected(e.target.checked ? [...selected, id] : selected.filter((item) => item !== id))}/>{id}{!toolMap.has(id) ? " (no longer exposed)" : ""}</label>)}</div><div className="mcp-tool-policy-actions"><Button disabled={saving || !!client.revokedAt} onClick={() => onSave(client.id, selected)}>{saving ? "Saving…" : "Save allowed tools"}</Button>{!client.revokedAt && <Button onClick={() => onRevoke(client.id)}>Revoke client access</Button>}</div></div></details>;
}

function ConnectionInstructions({ endpoint, tokenUrl }: { endpoint: string | null; tokenUrl: string | null }) {
  const [copied, setCopied] = useState(""); const copyValue = async (value: string, label: string) => { await copy(value); setCopied(label); };
  if (!endpoint || !tokenUrl) return <ErrorBox message="The backend has not configured an externally reachable MCP_PUBLIC_URL. Set it to the public HTTPS URL ending in /mcp, then reload."/>;
  return <div className="mcp-panel-stack"><section className="mcp-policy-card"><div className="mcp-section-heading"><div><h2><Terminal size={17}/> Connect a compatible MCP client</h2><p>Use the endpoint and OAuth client credential created for that client. ICN AI supports OAuth 2.0 client_credentials with HTTP Basic client authentication and scope <code>mcp</code>.</p></div></div><div className="mcp-connection-values"><CopyValue label="MCP server URL" value={endpoint} onCopy={copyValue} copied={copied}/><CopyValue label="OAuth token URL" value={tokenUrl} onCopy={copyValue} copied={copied}/><CopyValue label="Grant type" value="client_credentials" onCopy={copyValue} copied={copied}/><CopyValue label="Scope" value="mcp" onCopy={copyValue} copied={copied}/><CopyValue label="Client authentication" value="HTTP Basic (client_id:client_secret)" onCopy={copyValue} copied={copied}/></div></section>
    <section className="mcp-policy-card mcp-instruction-grid">{[
      ["MCP Inspector", "Choose Streamable HTTP, enter the server URL, and configure OAuth client credentials using the token URL, client ID, and one-time secret. Select the mcp scope."],
      ["ChatGPT", "Add the endpoint as a remote MCP connector only if your ChatGPT workspace supports client_credentials OAuth for custom connectors. Supply the issued client ID and secret when prompted."],
      ["Claude", "Add the endpoint as a remote MCP server only if your Claude client supports client_credentials OAuth. Provide the server URL and issued client credentials in its MCP connection settings."],
      ["Other compatible clients", "Configure Streamable HTTP with the values above. The client must support OAuth client_credentials and HTTP Basic token endpoint authentication."],
    ].map(([title, description]) => <article key={title}><h3>{title}</h3><p>{description}</p></article>)}<p className="mcp-flow-note">This server does not implement authorization_code/PKCE. A client requiring that flow needs a compatible OAuth gateway. Registration alone does not mean the client is connected; active sessions are shown only after backend token issuance.</p></section>
  </div>;
}

function CopyValue({ label, value, onCopy, copied }: { label: string; value: string; onCopy: (value: string, label: string) => void; copied: string }) { return <div className="mcp-copy-value"><span>{label}</span><code>{value}</code><Button onClick={() => void onCopy(value, label)}><Clipboard size={14}/>{copied === label ? "Copied" : "Copy"}</Button></div>; }

function ExecutionLogs({ clients, tools, logs, loading, error, filters, onFilters, page, onPage }: { clients: McpServerClient[]; tools: McpServerTool[]; logs: { page: number; pageSize: number; total: number; totalPages: number; items: { id: string; clientName: string | null; clientId: string | null; userName: string | null; userId: string | null; toolId: string | null; timestamp: string; durationMs: number | null; status: string; dataMasked: boolean; error: string | null; correlationId: string; action: string }[] } | undefined; loading: boolean; error: string; filters: { from: string; to: string; clientId: string; toolId: string; status: string }; onFilters: (value: typeof filters) => void; page: number; onPage: (page: number) => void }) {
  if (loading) return <Loading/>; if (error) return <ErrorBox message={error}/>;
  return <section className="mcp-policy-card"><div className="mcp-section-heading"><div><h2>MCP activity and authorization audit</h2><p>Sanitized server audit records, scoped to this tenant.</p></div></div><div className="mcp-log-filters"><label>From<input type="date" value={filters.from} onChange={(e) => onFilters({ ...filters, from: e.target.value })}/></label><label>To<input type="date" value={filters.to} onChange={(e) => onFilters({ ...filters, to: e.target.value })}/></label><label>Client<select value={filters.clientId} onChange={(e) => onFilters({ ...filters, clientId: e.target.value })}><option value="">All clients</option>{clients.map((client) => <option key={client.clientId} value={client.clientId}>{client.name}</option>)}</select></label><label>Tool<select value={filters.toolId} onChange={(e) => onFilters({ ...filters, toolId: e.target.value })}><option value="">All tools</option>{tools.map((tool) => <option key={tool.id} value={tool.id}>{tool.id}</option>)}</select></label><label>Status<select value={filters.status} onChange={(e) => onFilters({ ...filters, status: e.target.value })}><option value="">All</option><option>SUCCESS</option><option>FAILED</option><option>DENIED</option></select></label></div>
    {!logs?.items.length ? <Empty text="No activity matches the selected filters."/> : <div className="mcp-audit-table"><div className="mcp-audit-head"><span>Client / user</span><span>Tool / status</span><span>Time / duration</span><span>Protection / correlation</span></div>{logs.items.map((item) => <div className="mcp-audit-row" key={item.id}><span>{item.clientName ?? item.clientId ?? "Authentication"}<small>{item.userName ?? item.userId ?? "Unauthenticated"}</small></span><span>{item.toolId ?? item.action}<small className={item.status === "SUCCESS" ? "success" : "failure"}>{item.status}{item.error ? ` · ${item.error}` : ""}</small></span><span>{new Date(item.timestamp).toLocaleString()}<small>{item.durationMs === null ? "—" : `${item.durationMs} ms`}</small></span><span>{item.dataMasked ? "Masked" : "Not applicable"}<small>{item.correlationId}</small></span></div>)}</div>}
    <div className="mcp-pagination"><span>{logs?.total ?? 0} records · page {page} of {Math.max(1, logs?.totalPages ?? 0)}</span><div><Button disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={14}/> Previous</Button><Button disabled={page >= (logs?.totalPages ?? 1)} onClick={() => onPage(page + 1)}>Next <ChevronRight size={14}/></Button></div></div>
  </section>;
}

function Loading() { return <p className="custom-tools-message"><LoaderCircle className="spin" size={16}/> Loading…</p>; }
function Empty({ text }: { text: string }) { return <div className="mcp-empty-state">{text}</div>; }
function ErrorBox({ message }: { message: string }) { return <div className="custom-tools-error" role="alert">{message}</div>; }
