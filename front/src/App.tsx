import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import "./App.css";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Cloud,
  Coins,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe2,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  Moon,
  PanelLeftClose,
  Plug,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Server,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  UserRound,
  Users,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  api,
  ApiError,
  agentService,
  type AgentMessage,
  type SearchHit,
  type SitePilotDocument,
} from "./lib/api/client";
import { appConfig } from "./lib/config/brand";
import { useAuth } from "./lib/auth/AuthProvider";
import { canViewWorkerMonitoring } from "./lib/auth/authorization";
import { DocumentUpload } from "./features/documents/DocumentUpload";
import { BrandLogo } from "./components/BrandLogo";
import { DocumentVersionPanel } from "./features/documents/DocumentVersionPanel";
import { DocumentFormatIcon } from "./features/documents/DocumentFormatIcon";
import { documentText } from "./features/documents/documents.i18n";
import { APP_DOCUMENT_STATUS, DOCUMENT_LIST_STATUSES } from "./features/documents/documents.constants";
import { AgentCitations } from "./features/agent/AgentCitations";
import { AgentAnswer, readableAgentText } from "./features/agent/AgentAnswer";
import { UserManagement } from "./features/users/UserManagement";
import { LlmManagement } from "./features/settings/LlmManagement";
import { CustomTools } from "./features/tools/CustomTools";
import { ConnectionProfiles } from "./features/tools/ConnectionProfiles";
import { McpClients } from "./features/tools/McpServers";
import { McpServerManagement } from "./features/tools/McpServerManagement";
import { Integrations } from "./features/tools/Integrations";
import { AccountMenu } from "./components/AccountMenu";
import { PrivacyManagement } from "./features/privacy/PrivacyManagement";
import { DocumentClassifications } from "./features/privacy/DocumentClassifications";
import { privacyLocale, privacyText } from "./features/privacy/privacy.i18n";

type Page =
  | "Overview"
  | "AI Agent"
  | "Tools"
  | "Connection Profiles"
  | "MCP Server"
  | "MCP Clients"
  | "Integrations"
  | "Documents"
  | "Search"
  | "Settings"
  | "Privacy & Data Protection"
  | "User management";
const navGroups: {
  label: string;
  items: { label: Page; icon: typeof LayoutDashboard; path: string; adminOnly?: boolean }[];
}[] = [
  {
    label: "WORKSPACE",
    items: [
      { label: "Overview", icon: LayoutDashboard, path: "/" },
      { label: "AI Agent", icon: Bot, path: "/agent" },
    ],
  },
  {
    label: "KNOWLEDGE BASE",
    items: [
      { label: "Documents", icon: FolderOpen, path: "/documents" },
      { label: "Search", icon: Search, path: "/search" },
    ],
  },
  {
    label: "AGENT STUDIO",
    items: [
      { label: "Tools", icon: Wrench, path: "/agent-studio/tools" },
    ],
  },
  {
    label: "MCP MANAGEMENT",
    items: [
      { label: "MCP Server", icon: Server, path: "/admin/mcp-server" },
      { label: "MCP Clients", icon: Plug, path: "/agent-studio/mcp-clients" },
    ],
  },
  {
    label: "SETTINGS",
    items: [
      { label: "Settings", icon: Settings2, path: "/settings" },
      {
        label: "Privacy & Data Protection",
        icon: ShieldCheck,
        path: "/admin/privacy",
        adminOnly: true,
      },
      { label: "Integrations", icon: Plug, path: "/integrations" },
      { label: "Connection Profiles", icon: Plug, path: "/agent-studio/connections" },
    ],
  },
];
function SignInPage() {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    retry: 0,
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [error, setError] = useState("");
  const routeState = location.state as { from?: string } | null;
  const returnTo =
    routeState?.from?.startsWith("/") && !routeState.from.startsWith("//")
      ? routeState.from
      : "/";
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setShowPassword(false);
    try {
      if (registering) await auth.register(email, password);
      else await auth.signIn(email, password);
      navigate(returnTo, { replace: true });
    } catch (e) {
      setPassword("");
      setError(errorMessage(e));
    }
  }
  return (
    <main className="signin-page">
      <div className="signin-layout">
        <section className="signin-promo welcome-card">
          <div className="signin-promo-copy">
            <Link className="brand signin-brand" to="/">
              <BrandLogo variant="wordmark" className="signin-logo" />
            </Link>
            <span className="welcome-label">
              <Sparkles size={14} /> YOUR DOCUMENT AI WORKSPACE
            </span>
            <h1>
              Ask one question.
              <br />
              See where every answer came from.
            </h1>
            <p>
              Search across PDFs and spreadsheets, then get a clear answer with
              its source files and the tool the AI Agent used.
            </p>
          </div>
          <div className="welcome-visual signin-visual">
            <div className="signin-art-glow" />
            <span className="signin-art-tag signin-art-agent">
              <Bot size={13} /> AI Agent
            </span>
            <div className="signin-preview-layout">
              <article className="signin-demo">
                <div className="signin-demo-top">
                  <span className="mini-mark">
                    <Sparkles size={14} />
                  </span>
                  <span>
                    <b>AI Agent</b>
                    <small>Answer grounded in your workspace</small>
                  </span>
                  <span className="visual-online" />
                  <span className="signin-sources-count">
                    <FileText size={10} />2 indexed files
                  </span>
                </div>
                <div
                  className="signin-demo-feed"
                  aria-label="Conversation preview"
                >
                  <div className="signin-user-row">
                    <div className="signin-demo-question">
                      <p>
                        Could you compare the Q3 target against actual results,
                        explain what changed across the product lines, and tell
                        me which one drove the largest difference?
                      </p>
                    </div>
                    <span className="signin-user-mark">
                      <UserRound size={11} />
                    </span>
                  </div>
                  <div className="signin-bot-row">
                    <span className="signin-answer-mark">
                      <Bot size={13} />
                    </span>
                    <div className="signin-demo-answer">
                      <div>
                        <small>ANSWER</small>
                        <SigninStreamingAnswer />
                      </div>
                    </div>
                  </div>
                  <div className="signin-demo-sources">
                    <div className="signin-sources-heading">
                      <small>Sources used</small>
                    </div>
                    <div>
                      <span className="signin-file pdf">
                        <FileText size={14} />
                        <span>
                          <b>Q3-performance.pdf</b>
                          <small>Page 4 · revenue summary</small>
                        </span>
                        <CheckCircle2 size={14} />
                      </span>
                      <span className="signin-file sheet">
                        <FileSpreadsheet size={14} />
                        <span>
                          <b>Q3-sales.xlsx</b>
                          <small>Products sheet · rows 12–18</small>
                        </span>
                        <CheckCircle2 size={14} />
                      </span>
                    </div>
                  </div>
                  <div className="signin-demo-tool">
                    <Wrench size={13} />
                    <span>Tool used</span>
                    <b>spreadsheet_lookup</b>
                    <Check size={13} />
                  </div>
                </div>
              </article>
              <nav
                className="signin-preview-nav"
                aria-label="Example workspace navigation"
              >
                <small>WORKSPACE</small>
                <span>
                  <LayoutDashboard size={12} />
                  Overview
                </span>
                <span>
                  <FileText size={12} />
                  Documents
                </span>
                <span className="active">
                  <Bot size={12} />
                  AI Agent
                </span>
                <span>
                  <Settings2 size={12} />
                  Settings
                </span>
              </nav>
            </div>
          </div>
          <div className="signin-promo-foot">
            <ShieldCheck size={15} /> Private, tenant-scoped access to your
            workspace.
          </div>
        </section>
        <section className="signin-card">
          <div className="signin-card-heading">
            <span className="auth-dialog-mark">
              <ShieldCheck size={20} />
            </span>
            <div className="eyebrow">{appConfig.name.toUpperCase()} ACCOUNT</div>
            <h2>{registering ? "Create your account" : "Welcome back"}</h2>
            <p>
              {registering
                ? "Create an account to start using your workspace."
                : `Sign in to continue to your ${appConfig.name} workspace.`}
            </p>
          </div>
          <form onSubmit={(event) => void submit(event)}>
            <label htmlFor="signin-email">Email</label>
            <input
              id="signin-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <label htmlFor="signin-password">Password</label>
            <div className="password-input-wrap">
              <input
                id="signin-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={registering ? 12 : 1}
                maxLength={256}
                autoComplete={registering ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="password-visibility"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((value) => !value)}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {error && (
              <div className="auth-error" role="alert">
                {error}
              </div>
            )}
            <button
              className="button primary auth-submit"
              disabled={auth.signingIn}
            >
              {auth.signingIn ? (
                <>
                  <LoaderCircle className="spin" size={15} /> Signing in…
                </>
              ) : registering ? (
                "Create account"
              ) : (
                "Sign in"
              )}
            </button>
          </form>
          <button
            className="text-link signin-switch"
            type="button"
            onClick={() => {
              setRegistering(!registering);
              setError("");
            }}
          >
            {registering
              ? "Already have an account? Sign in"
              : "Create an account"}
          </button>
          <div
            className={`signin-api ${health.isSuccess ? "connected" : health.isError ? "disconnected" : ""}`}
            role="status"
          >
            <span className="status-dot" />
            {health.isSuccess
              ? "API connected"
              : health.isError
                ? "API unavailable"
                : "Checking API connection"}
          </div>
          <small className="signin-security">
            {import.meta.env.DEV
              ? "Development requests use Vite’s same-origin proxy to 127.0.0.1:3220."
              : "API requests use the configured VITE_API_BASE_URL."}{" "}
            Access tokens stay in memory; refresh tokens are kept in an HttpOnly
            cookie.
          </small>
        </section>
      </div>
    </main>
  );
}
const signinDemoAnswer =
  "Revenue finished 8% above target, with Enterprise leading at $42K above forecast. The performance report links the increase to renewals closing early. The sales sheet confirms Enterprise had the largest gain across product lines.";
function SigninStreamingAnswer() {
  const answer = signinDemoAnswer;
  const [shown, setShown] = useState("");
  useEffect(() => {
    let timer = 0;
    let index = 0;
    let stopped = false;
    const typeNext = () => {
      if (stopped) return;
      if (index === answer.length) {
        timer = window.setTimeout(() => {
          index = 0;
          setShown("");
          timer = window.setTimeout(typeNext, 400);
        }, 1700);
        return;
      }
      const character = answer[index++];
      setShown(answer.slice(0, index));
      timer = window.setTimeout(typeNext, /[.,]/.test(character) ? 170 : 32);
    };
    timer = window.setTimeout(typeNext, 650);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [answer]);
  return (
    <p className="signin-stream-text">
      {shown}
      <span className="signin-stream-caret" aria-hidden="true" />
    </p>
  );
}
function Shell() {
  const location = useLocation();
  const auth = useAuth();
  const admin = useAdminAccess();
  const visibleGroups = navGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || admin),
  }));
  const visibleNav = [
    ...visibleGroups.flatMap((group) => group.items),
    ...(admin
      ? [
          {
            label: "User management" as const,
            icon: Users,
            path: "/admin/users",
          },
        ]
      : []),
  ];
  const page =
    visibleNav.find(
      (item) => item.path === `${location.pathname}${location.hash}`,
    )?.label ??
    visibleNav.find((item) => item.path === location.pathname)?.label ??
    "Overview";
  const connection = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    retry: 1,
    refetchInterval: 30_000,
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  function toggleTheme() {
    const next = !dark;
    document.documentElement.dataset.theme = next ? "dark" : "light";
    setDark(next);
  }
  if (auth.restoringSession)
    return (
      <div className="signin-loading">
        <LoaderCircle className="spin" size={20} /> Checking {appConfig.name}
        session…
      </div>
    );
  if (!auth.session)
    return location.pathname === "/signin" ? (
      <SignInPage />
    ) : (
      <Navigate
        to="/signin"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  if (location.pathname === "/signin") {
    const state = location.state as { from?: string } | null;
    return (
      <Navigate
        to={
          state?.from?.startsWith("/") && !state.from.startsWith("//")
            ? state.from
            : "/"
        }
        replace
      />
    );
  }
  return (
    <div className="app-shell">
      <aside
        className={`sidebar ${collapsed ? "collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}
      >
        <Link className="brand" to="/">
          <span className="brand-mark">
            <BrandLogo />
          </span>
          <span className="brand-name">
            {appConfig.name}
            <small>Workspace</small>
          </span>
        </Link>
        <nav className="nav-list">
          {visibleGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-caption">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map(({ label, icon: Icon, path }) => (
                  <NavLink
                    end
                    key={path}
                    to={path}
                    onClick={() => setMobileOpen(false)}
                    className={() => {
                      const active = path.includes("#")
                        ? location.pathname + location.hash === path
                        : location.pathname === path && !location.hash;
                      return `nav-item ${active ? "active" : ""}`;
                    }}
                  >
                    <Icon size={17} />
                    <span>
                      {label === "Privacy & Data Protection"
                        ? privacyText[privacyLocale()].title
                        : label}
                    </span>
                    {label === "AI Agent" && (
                      <span className="nav-tag">AI</span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
          {admin && (
            <div className="nav-group" key="ADMINISTRATION">
              <div className="nav-caption">ADMINISTRATION</div>
              <div className="nav-group-items">
                <NavLink
                  end
                  to="/admin/users"
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    `nav-item ${isActive ? "active" : ""}`
                  }
                >
                  <Users size={17} />
                  <span>User management</span>
                </NavLink>
              </div>
            </div>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="plan-card">
            <div className="plan-icon">
              <Zap size={15} />
            </div>
            <b>Your workspace is ready</b>
            <p>Connect your backend to start processing documents.</p>
            <Link to="/settings">
              View settings <ArrowRight size={13} />
            </Link>
          </div>
        </div>
      </aside>
      {mobileOpen && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <main className="main-area">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={19} />
          </button>
          <Link className="header-brand" to="/" aria-label={appConfig.name}>
            <img alt="ICN AI logo" src="/favicon.svg" />
          </Link>
          <button
            className="icon-button collapse-button"
            aria-label="Toggle sidebar"
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeftClose size={18} />
          </button>
          <div className="breadcrumbs">
            <span>Workspace</span>
            <span className="crumb-sep">/</span>
            <b>
              {page === "Privacy & Data Protection"
                ? privacyText[privacyLocale()].title
                : page}
            </b>
          </div>
          <div className="top-actions">
            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              aria-label={
                dark ? "Switch to light theme" : "Switch to dark theme"
              }
              title={dark ? "Switch to light theme" : "Switch to dark theme"}
            >
              {dark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <div
              className={`connection-pill ${connection.isSuccess ? "connected" : connection.isLoading ? "checking" : "disconnected"}`}
              role="status"
            >
              <span
                className={`status-dot ${connection.isSuccess ? "online" : connection.isLoading ? "checking" : "offline"}`}
              />{" "}
              {connection.isSuccess
                ? "API connected"
                : connection.isLoading
                  ? "Checking API"
                  : "API unavailable"}
            </div>
            <button className="icon-button" aria-label="Help">
              <CircleHelp size={18} />
            </button>
            <AccountMenu />
          </div>
        </header>
        <div className="page-content">
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/agent" element={<Agent />} />
            <Route path="/agent-studio/tools" element={<CustomTools />} />
            <Route path="/agent-studio/connections" element={<ConnectionProfiles />} />
            <Route path="/admin/mcp-server" element={<McpServerManagement />} />
            <Route path="/agent-studio/mcp-clients" element={<McpClients />} />
            <Route path="/integrations" element={<Integrations />} />
            <Route path="/documents" element={<DocumentsPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route
              path="/admin/users"
              element={admin ? <UserManagement /> : <AccessDenied />}
            />
            <Route
              path="/admin/workers"
              element={<Navigate to="/" replace />}
            />
            <Route path="/settings" element={<Settings />} />
            <Route
              path="/admin/privacy"
              element={admin ? <PrivacyManagement /> : <AccessDenied />}
            />
          </Routes>
        </div>
      </main>
    </div>
  );
}
function PageIntro({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-intro">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
function agentStageLabel(stage?: string | null) {
  const labels: Record<string, string> = {
    thinking: "Thinking",
    planning: "Planning",
    discovering: "Finding sources",
    searching: "Searching documents",
    executing: "Running search",
    composing: "Writing answer",
    validating: "Checking sources",
    completed: "Completed",
  };
  return stage ? (labels[stage] ?? stage) : "Working on the answer";
}
function agentToolLabel(tool: string) {
  const labels: Record<string, string> = {
    documentSearch: "Searching documents",
    datasetDiscovery: "Finding workspace data",
    excelQuery: "Analyzing spreadsheet data",
  };
  return labels[tool] ?? "Running a workspace tool";
}
function DocumentsPage() {
  const admin = useAdminAccess();
  return (
    <div className="documents-page">
      <PageIntro
        eyebrow="KNOWLEDGE BASE"
        title="Documents"
        description="Upload and manage your authorized workspace files."
      />
      <DocumentUpload />
      <DocumentLibrary />
      {admin && <DocumentClassifications />}
    </div>
  );
}
function useAdminAccess() {
  const auth = useAuth();
  const account = useQuery({
    queryKey: ["auth-me", auth.session?.identity.userId],
    queryFn: ({ signal }) => api.currentAccount(signal),
    enabled: !!auth.session,
    staleTime: 300_000,
    retry: 0,
  });
  return canViewWorkerMonitoring(auth.session?.identity.role ?? account.data?.role);
}
function Overview() {
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    retry: 1,
    refetchInterval: 30_000,
  });
  const documents = useQuery({
    queryKey: ["documents"],
    queryFn: ({ signal }) => api.documents(1, signal),
    retry: 0,
  });
  const range = useMemo(() => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Istanbul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const day = `${parts.find((part) => part.type === "year")!.value}-${parts.find((part) => part.type === "month")!.value}-${parts.find((part) => part.type === "day")!.value}`;
    return {
      from: new Date(`${day}T00:00:00+03:00`).toISOString(),
      to: new Date().toISOString(),
    };
  }, []);
  const usage = useQuery({
    queryKey: ["overview-usage", range.from],
    queryFn: ({ signal }) => api.llmUsageSummary(range.from, range.to, signal),
    retry: 0,
  });
  const rows = documents.data?.documents ?? [];
  const recent = [...rows]
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt))
    .slice(0, 5);
  const ready = rows.filter(
    (doc) => doc.status === APP_DOCUMENT_STATUS.READY || doc.status === "completed",
  ).length;
  const failed = rows.filter((doc) => doc.status === APP_DOCUMENT_STATUS.FAILED).length;
  const processing = rows.filter((doc) =>
    ["queued", "processing", "extracting", "embedding", "indexing"].includes(
      doc.status,
    ),
  ).length;
  const usageRows = usage.data?.data ?? [];
  const sumUsage = (
    select: (row: (typeof usageRows)[number]) => number | null,
  ) =>
    usageRows.length
      ? usageRows.some((row) => select(row) !== null)
        ? usageRows.reduce((sum, row) => sum + (select(row) ?? 0), 0)
        : null
      : 0;
  const inputTokens = sumUsage((row) => row.inputTokens);
  const outputTokens = sumUsage((row) => row.outputTokens);
  const totalTokens = sumUsage((row) => row.totalTokens);
  const invocations = usageRows.reduce((sum, row) => sum + row.invocations, 0);
  const countFormat = new Intl.NumberFormat(undefined);
  const tokens = (value: number | null) =>
    value === null ? "Missing" : countFormat.format(value);
  return (
    <>
      <PageIntro
        eyebrow="WORKSPACE OVERVIEW"
        title="Overview"
        description="A live view of your documents, AI usage, and backend connection."
        action={
          <Link className="button primary" to="/documents">
            <Upload size={16} /> Upload document
          </Link>
        }
      />
      <section className="welcome-card overview-welcome">
        <div className="overview-illustration" aria-hidden="true">
          <span className="art-grid" />
          <span className="art-orbit art-orbit-one" />
          <span className="art-orbit art-orbit-two" />
          <div className="art-studio">
            <div className="art-studio-head">
              <span className="art-studio-mark">
                <Sparkles size={14} />
              </span>
              <span className="art-studio-title">
                <b>AI AGENT</b>
                <small>Answers grounded in your documents</small>
              </span>
              <span className="art-live">
                <i /> READY
              </span>
            </div>
            <div className="art-chat">
              <div className="art-user-bubble">
                Why did sales rise this quarter?
                <br />
                <span>Which files explain the shift…</span>
              </div>
              <div className="art-agent-message">
                <span className="art-agent-mark">
                  <Sparkles size={11} />
                </span>
                <span>
                  <b>AI Agent</b>
                  <small>
                    Sales grew as repeat orders increased while service costs
                    fell. I found support for the change in two files:
                  </small>
                </span>
              </div>
              <div className="art-source-grid">
                <div className="art-source-card">
                  <DocumentFormatIcon
                    fileName="quarterly-sales.xlsx"
                    className="art-source-icon"
                  />
                  <span>
                    <b>quarterly-sales.xlsx</b>
                    <small>Sales summary</small>
                  </span>
                </div>
                <div className="art-source-card">
                  <DocumentFormatIcon
                    fileName="demand-outlook.pdf"
                    className="art-source-icon"
                  />
                  <span>
                    <b>demand-outlook.pdf</b>
                    <small>Market outlook</small>
                  </span>
                </div>
              </div>
              <span className="art-tool-chip">
                <Wrench size={10} /> Tool used · documentSearch
              </span>
            </div>
          </div>
          <div className="art-feature-card art-tools-card">
            <span className="art-feature-icon tools">
              <Wrench size={15} />
            </span>
            <span>
              <b>Agent tools</b>
              <small>Add capabilities</small>
            </span>
            <Plus size={13} className="art-feature-action" />
          </div>
          <div className="art-feature-card art-custom-card">
            <span className="art-feature-icon custom">
              <SlidersHorizontal size={15} />
            </span>
            <span>
              <b>Customize</b>
              <small>Shape your agent</small>
            </span>
          </div>
          <div className="art-cloud-chip">
            <Cloud size={14} />
            <span>
              <b>Cloud LLMs</b>
              <small>Use a hosted model</small>
            </span>
            <Globe2 size={12} />
          </div>
          <div className="art-privacy-chip">
            <ShieldCheck size={12} />
            <span>Mask data before cloud</span>
            <ArrowRight size={11} />
          </div>
          <span className="art-spark art-spark-one" />
          <span className="art-spark art-spark-two" />
        </div>
        <div className="welcome-copy">
          <span className="welcome-label">
            <Sparkles size={14} /> YOUR AI WORKSPACE
          </span>
          <h2>
            Put your knowledge
            <br />
            <span>to work.</span>
          </h2>
          <p>
            Find information across your documents or ask the AI Agent for a
            sourced answer.
          </p>
          <div className="overview-actions">
            <Link className="button primary" to="/agent">
              Ask the AI Agent <ArrowRight size={15} />
            </Link>
            <Link className="button secondary" to="/search">
              Search documents <Search size={15} />
            </Link>
          </div>
        </div>
      </section>
      <section className="overview-section">
        <div className="overview-section-heading">
          <div>
            <span className="eyebrow">WORKSPACE ACTIVITY</span>
            <h2>Workspace activity</h2>
          </div>
        </div>
        <section className="panel overview-usage">
          <div className="panel-heading">
            <div>
              <h3>Today’s AI usage</h3>
              <p>Provider-reported tokens · Europe/Istanbul</p>
            </div>
            <span className="overview-today-pill">
              <i />
              Today
            </span>
          </div>
          {usage.isPending ? (
            <p className="loading-results">
              <LoaderCircle className="spin" size={15} /> Loading token usage…
            </p>
          ) : usage.isError ? (
            <div className="inline-error" role="alert">
              <span>{errorMessage(usage.error)}</span>
              <button type="button" onClick={() => void usage.refetch()}>
                Retry
              </button>
            </div>
          ) : (
            <div className="overview-usage-body">
              <div className="overview-usage-primary">
                <span className="overview-usage-icon">
                  <Coins size={17} />
                </span>
                <span>
                  <small>Total tokens</small>
                  <b>{tokens(totalTokens)}</b>
                </span>
              </div>
              <div className="overview-usage-details">
                <OverviewUsage
                  label="Input tokens"
                  value={tokens(inputTokens)}
                />
                <OverviewUsage
                  label="Output tokens"
                  value={tokens(outputTokens)}
                />
                <OverviewUsage
                  label="Invocations"
                  value={countFormat.format(invocations)}
                />
              </div>
            </div>
          )}
          <Link className="status-link" to="/settings#usage">
            View token analytics <ArrowRight size={14} />
          </Link>
        </section>
        <section className="panel overview-documents-card">
          <div className="overview-documents-heading">
            <div>
              <span className="eyebrow">DOCUMENT LIBRARY</span>
              <h3>Documents & indexing</h3>
              <p>
                Library totals, processing status, and recently added files.
              </p>
            </div>
            <Link className="text-link" to="/documents">
              Open documents <ArrowRight size={14} />
            </Link>
          </div>
          {documents.isPending ? (
            <p className="loading-results">
              <LoaderCircle className="spin" size={15} /> Loading workspace
              documents…
            </p>
          ) : documents.isError ? (
            <div className="inline-error" role="alert">
              <X size={15} />
              <span>{errorMessage(documents.error)}</span>
              <button type="button" onClick={() => void documents.refetch()}>
                Retry
              </button>
            </div>
          ) : (
            <div className="overview-metrics">
              <OverviewMetric
                icon={FileText}
                label="Documents"
                value={countFormat.format(documents.data?.meta.total ?? 0)}
                detail="In your library"
              />
              <OverviewMetric
                icon={CheckCircle2}
                label="Indexed"
                value={countFormat.format(ready)}
                detail="In latest 20 files"
              />
              <OverviewMetric
                icon={Clock3}
                label="Processing"
                value={countFormat.format(processing)}
                detail="In latest 20 files"
              />
              <OverviewMetric
                icon={X}
                label="Failed"
                value={countFormat.format(failed)}
                detail="In latest 20 files"
              />
            </div>
          )}
          <section className="overview-recent">
            <div className="panel-heading">
              <div>
                <h3>Recent documents</h3>
                <p>Latest files added to this workspace</p>
              </div>
              <FolderOpen size={17} className="muted-icon" />
            </div>
            {documents.isPending ? (
              <p className="loading-results">Loading recent documents…</p>
            ) : documents.isError ? (
              <p className="overview-muted">
                Recent documents are unavailable.
              </p>
            ) : recent.length ? (
              <div className="overview-document-list">
                {recent.map((doc) => (
                  <Link
                    className="overview-document-row"
                    to="/documents"
                    key={doc.id}
                  >
                    <DocumentFormatIcon fileName={doc.fileName} />
                    <span className="overview-document-copy">
                      <b>{doc.fileName}</b>
                      <small>
                        {new Date(doc.uploadedAt).toLocaleString()} ·{" "}
                        {doc.status.replaceAll("_", " ")}
                      </small>
                    </span>
                    <ArrowRight size={14} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="overview-empty">
                <b>No documents yet</b>
                <p>Upload a file to start building your searchable library.</p>
                <Link className="text-link" to="/documents">
                  Upload your first document <ArrowRight size={14} />
                </Link>
              </div>
            )}
          </section>
        </section>
      </section>
      <section className="panel overview-system">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">CONNECTION</span>
            <h3>Backend status</h3>
            <p>{appConfig.name} services available to this workspace</p>
          </div>
          <Globe2 size={18} className="muted-icon" />
        </div>
        <div className="overview-system-row">
          <span
            className={`status-dot ${healthQuery.isSuccess ? "online" : healthQuery.isError ? "offline" : ""}`}
          />
          <span>
            <b>{appConfig.name} API</b>
            <small>
              {healthQuery.isSuccess
                ? "Health endpoint responding"
                : healthQuery.isError
                  ? "Unable to reach configured API"
                  : "Checking connection…"}
            </small>
          </span>
          <span
            className={`status-label ${healthQuery.isSuccess ? "online" : healthQuery.isError ? "offline" : "checking"}`}
          >
            {healthQuery.isSuccess
              ? "Connected"
              : healthQuery.isError
                ? "Unavailable"
                : "Checking"}
          </span>
        </div>
        <Link className="status-link" to="/settings">
          Manage settings <ArrowRight size={14} />
        </Link>
      </section>
      <div className="footer-note">
        <span>Ready for your next question?</span>
        <Link to="/agent">
          Open AI Agent <ArrowUpRight size={13} />
        </Link>
        <span className="footer-right">
          {appConfig.name} <span>·</span> Workspace
        </span>
      </div>
    </>
  );
}
function OverviewMetric({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <article className="overview-metric">
      <span className="overview-metric-icon">
        <Icon size={16} />
      </span>
      <span className="overview-metric-copy">
        <small>{label}</small>
        <b>{value}</b>
        <small>{detail}</small>
      </span>
    </article>
  );
}
function OverviewUsage({ label, value }: { label: string; value: string }) {
  const Icon =
    label === "Total tokens"
      ? Coins
      : label === "Input tokens"
        ? ArrowDownToLine
        : label === "Output tokens"
          ? ArrowUpFromLine
          : Activity;
  return (
    <div className={label === "Total tokens" ? "is-total" : ""}>
      <span className="overview-usage-icon">
        <Icon size={15} />
      </span>
      <span className="overview-usage-label">{label}</span>
      <b>{value}</b>
    </div>
  );
}

function Agent() {
  const mode = "agent" as const;
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [conversationId, setConversationId] = useState(() =>
    api.lastConversationId(),
  );
  const [activeTurnId, setActiveTurnId] = useState("");
  const [message, setMessage] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamSources, setStreamSources] = useState<AgentMessage["citations"]>(
    [],
  );
  const [streamEvidenceReferences, setStreamEvidenceReferences] = useState<AgentMessage["evidenceReferences"]>([]);
  const [streamFinalized, setStreamFinalized] = useState(false);
  const [streamStatus, setStreamStatus] = useState("");
  const [streamError, setStreamError] = useState("");
  const [fallbackQuestion, setFallbackQuestion] = useState("");
  const [conversationActionError, setConversationActionError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [pendingRename, setPendingRename] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [copyErrorId, setCopyErrorId] = useState("");
  const [answerFeedback, setAnswerFeedback] = useState<
    Record<string, "like" | "dislike" | null>
  >({});
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [activeRunId, setActiveRunId] = useState("");
  const [cancelPending, setCancelPending] = useState(false);
  const [streamCancelled, setStreamCancelled] = useState(false);
  const [cancelNotice, setCancelNotice] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef("");
  const activeStreamSequenceRef = useRef(0);
  const streamSequenceRef = useRef(0);
  const streamMessageBaselineRef = useRef(0);
  const streamBaselineAssistantRef = useRef<{
    id: string;
    status: string;
  } | null>(null);
  const confirmedCancelledRef = useRef(false);
  const streamVerificationRef = useRef<"provisional" | "verified" | "">("");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const searchComposerRef = useRef<HTMLTextAreaElement | null>(null);
  const qc = useQueryClient();
  const conversations = useInfiniteQuery({
    queryKey: ["conversations"],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) =>
      api.conversations(pageParam ?? undefined, signal),
    getNextPageParam: (last) => last.nextCursor,
    enabled: mode === "agent",
    refetchOnMount: "always",
  });
  const conversation = useQuery({
    queryKey: ["conversation", conversationId],
    queryFn: ({ signal }) => api.conversation(conversationId, signal),
    enabled: !!conversationId && mode === "agent",
    refetchOnMount: "always",
    refetchInterval: (query) => {
      const messages = query.state.data?.messages ?? [];
      const lastAssistant = messages
        .slice()
        .reverse()
        .find((item) => item.role === "assistant");
      return lastAssistant?.status === "processing" ? 2500 : false;
    },
  });
  const result = useQuery({
    queryKey: ["search", submitted],
    queryFn: ({ signal }) => agentService.searchDocuments(submitted, signal),
    enabled: !!submitted,
    retry: 1,
  });
  const autoCreateStarted = useRef(false);
  const create = useMutation({
    mutationFn: () => api.createConversation(),
    onSuccess: async (c) => {
      setConversationId(c.id);
      setConversationActionError("");
      await qc.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (error) => setConversationActionError(errorMessage(error)),
  });
  function renameConversation(id: string, currentTitle: string) {
    setConversationActionError("");
    setPendingRename({ id, title: currentTitle });
    setRenameTitle(currentTitle);
  }
  async function saveConversationRename(event: FormEvent) {
    event.preventDefault();
    if (!pendingRename || !renameTitle.trim() || renameSaving) return;
    const { id } = pendingRename;
    setRenameSaving(true);
    setConversationActionError("");
    try {
      await api.renameConversation(id, renameTitle.trim());
      setPendingRename(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["conversation", id] }),
        qc.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    } catch (error) {
      setConversationActionError(errorMessage(error));
    } finally {
      setRenameSaving(false);
    }
  }
  function deleteConversation(id: string, title: string) {
    setPendingDelete({ id, title });
  }
  async function confirmDeleteConversation() {
    if (!pendingDelete) return;
    const { id } = pendingDelete;
    setPendingDelete(null);
    setConversationActionError("");
    try {
      await api.deleteConversation(id);
      if (conversationId === id) {
        abortRef.current?.abort();
        setConversationId("");
        setMessage("");
        setStreamText("");
      }
      qc.removeQueries({ queryKey: ["conversation", id] });
      await qc.invalidateQueries({ queryKey: ["conversations"] });
    } catch (error) {
      setConversationActionError(errorMessage(error));
    }
  }
  useEffect(() => {
    const textarea = composerRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 150)}px`;
  }, [message]);
  useEffect(() => {
    const textarea = searchComposerRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 150)}px`;
  }, [query]);
  async function copyAnswer(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setCopyErrorId("");
      window.setTimeout(
        () => setCopiedId((current) => (current === id ? "" : current)),
        1600,
      );
    } catch {
      setCopyErrorId(id);
      window.setTimeout(
        () => setCopyErrorId((current) => (current === id ? "" : current)),
        1800,
      );
    }
  }
  function toggleAnswerFeedback(id: string, vote: "like" | "dislike") {
    setAnswerFeedback((current) => ({
      ...current,
      [id]: current[id] === vote ? null : vote,
    }));
  }
  const detachStream = useCallback(() => {
    activeStreamSequenceRef.current = ++streamSequenceRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunIdRef.current = "";
    confirmedCancelledRef.current = false;
    setActiveRunId("");
    setActiveTurnId("");
    setCancelPending(false);
    setStreaming(false);
    setPendingQuestion("");
    setStreamText("");
    setStreamSources([]);
    setStreamEvidenceReferences([]);
    setStreamFinalized(false);
    showPersistentStatus("");
  }, []);
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (mode !== "agent") detachStream();
  }, [mode, detachStream]);
  function showPersistentStatus(status: string) {
    setStreamStatus(status);
  }
  function handleAgentEvent(event: string, payload: Record<string, unknown>) {
    if (event === "status") {
      if (
        typeof payload.conversationId === "string" &&
        payload.conversationId.trim()
      ) {
        api.selectConversation(payload.conversationId);
        setConversationId(payload.conversationId);
      }
      if (typeof payload.turnId === "string") setActiveTurnId(payload.turnId);
      if (typeof payload.runId === "string" && payload.runId.trim()) {
        activeRunIdRef.current = payload.runId;
        setActiveRunId(payload.runId);
      }
      showPersistentStatus("Thinking");
    } else if (event === "stage") {
      const stage =
        typeof payload.stage === "string" ? payload.stage : "thinking";
      showPersistentStatus(agentStageLabel(stage));
    } else if (event === "clarification_required") {
      setStreamFinalized(false);
      showPersistentStatus("More information needed");
    } else if (event === "tool-start") {
      const tool = typeof payload.toolName === "string" ? payload.toolName : "";
      showPersistentStatus(agentToolLabel(tool));
    } else if (event === "tool-finish") {
      const tool = typeof payload.toolName === "string" ? payload.toolName : "";
      showPersistentStatus(`${agentToolLabel(tool)} complete`);
    } else if (event === "text-reset") {
      streamVerificationRef.current = "provisional";
      setStreamText("");
      setStreamSources([]);
      setStreamEvidenceReferences([]);
    } else if (event === "cancelled") {
      confirmedCancelledRef.current = true;
      setStreamCancelled(true);
      setCancelPending(false);
      setStreaming(false);
      setPendingQuestion("");
      showPersistentStatus("Generation cancelled");
    } else if (
      event === "error" &&
      payload.discardProvisional === true
    ) {
      streamVerificationRef.current = "";
      setStreamText("");
      setStreamSources([]);
      setStreamEvidenceReferences([]);
    } else if (event === "done") {
      setActiveRunId("");
      activeRunIdRef.current = "";
      setCancelPending(false);
      setStreamCancelled(false);
      const answer = typeof payload.answer === "string" ? payload.answer : "";
      streamVerificationRef.current = "verified";
      setStreamText(answer);
      const validation = payload.citationValidation;
      const sources = Array.isArray(payload.sources)
        ? payload.sources.flatMap((value) => {
            if (!value || typeof value !== "object") return [];
            const source = value as Record<string, unknown>;
            if (
              typeof source.filename !== "string" ||
              typeof source.documentId !== "string" ||
              typeof source.sourceRef !== "string" ||
              typeof source.chunkIndex !== "number"
            )
              return [];
            return [
              {
                source: source.filename,
                documentId: source.documentId,
                documentVersionId:
                  typeof source.documentVersionId === "string"
                    ? source.documentVersionId
                    : undefined,
                sourceRef: source.sourceRef,
                chunkIndex: source.chunkIndex,
              },
            ];
          })
        : [];
      setStreamSources(validation === "valid" ? sources : []);
      setStreamFinalized(true);
      showPersistentStatus("");
    }
  }
  async function fallbackToAsk() {
    if (!fallbackQuestion || !conversationId || streaming) return;
    setStreaming(true);
    setStreamError("");
    showPersistentStatus("Getting a non-streaming response…");
    setStreamFinalized(false);
    try {
      const answer = await api.askMessage(conversationId, fallbackQuestion);
      setStreamText(answer.content);
      setStreamSources(answer.citations);
      setStreamEvidenceReferences(answer.evidenceReferences);
      setStreamFinalized(true);
      setFallbackQuestion("");
      showPersistentStatus("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] }),
        qc.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    } catch (error) {
      setStreamError(errorMessage(error));
      showPersistentStatus("");
    } finally {
      setStreaming(false);
    }
  }
  async function sendQuestion(rawText: string) {
    const text = rawText.trim();
    const targetConversationId = conversationId;
    if (!text || !targetConversationId || streaming) return;
    const sequence = ++streamSequenceRef.current;
    activeStreamSequenceRef.current = sequence;
    streamMessageBaselineRef.current = messageRows.length;
    const previousAssistant = messageRows
      .slice()
      .reverse()
      .find((item) => item.role === "assistant");
    streamBaselineAssistantRef.current = previousAssistant
      ? { id: previousAssistant.id, status: previousAssistant.status }
      : null;
    confirmedCancelledRef.current = false;
    streamVerificationRef.current = "";
    activeRunIdRef.current = "";
    setActiveRunId("");
    setActiveTurnId("");
    setCancelPending(false);
    setStreamCancelled(false);
    setCancelNotice("");
    setMessage("");
    setStreamText("");
    setStreamSources([]);
    setStreamEvidenceReferences([]);
    setStreamFinalized(false);
    setStreamError("");
    setFallbackQuestion("");
    showPersistentStatus("Thinking");
    setPendingQuestion(text);
    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const final = await api.streamMessage(
        targetConversationId,
        text,
        (chunk, verification) => {
          if (
            activeStreamSequenceRef.current !== sequence ||
            confirmedCancelledRef.current
          )
            return;
          if (verification === "reset") {
            streamVerificationRef.current = "provisional";
            setStreamText("");
            return;
          }
          if (
            verification === "verified" &&
            streamVerificationRef.current !== "verified"
          ) {
            streamVerificationRef.current = "verified";
            setStreamText(chunk);
            return;
          }
          if (verification === "provisional" && !streamVerificationRef.current)
            streamVerificationRef.current = "provisional";
          setStreamText((value) => value + chunk);
        },
        controller.signal,
        (event, payload) => {
          if (
            activeStreamSequenceRef.current === sequence &&
            !confirmedCancelledRef.current
          )
            handleAgentEvent(event, payload);
        },
      );
      if (
        activeStreamSequenceRef.current === sequence &&
        !confirmedCancelledRef.current
      ) {
        setStreamText(final.content);
        setStreamSources(final.citations);
        setStreamEvidenceReferences(final.evidenceReferences);
        setStreamFinalized(true);
        setStreamCancelled(false);
        activeRunIdRef.current = "";
        setActiveRunId("");
        showPersistentStatus("");
      }
    } catch (error) {
      if (
        activeStreamSequenceRef.current === sequence &&
        !confirmedCancelledRef.current
      ) {
        if (!controller.signal.aborted) {
          setStreamText("");
          setStreamSources([]);
          setStreamEvidenceReferences([]);
          setStreamFinalized(false);
          setStreamError(errorMessage(error));
          setFallbackQuestion(text);
        } else {
          showPersistentStatus(
            "Stream paused · the Agent may still be working.",
          );
        }
      }
    } finally {
      const [, refreshed] = await Promise.all([
        qc.invalidateQueries({ queryKey: ["conversations"] }),
        activeStreamSequenceRef.current === sequence
          ? conversation.refetch()
          : qc.invalidateQueries({
              queryKey: ["conversation", targetConversationId],
            }),
      ]);
      if (activeStreamSequenceRef.current === sequence) {
        const persisted =
          refreshed && "data" in refreshed
            ? (refreshed.data?.messages ?? [])
            : [];
        const userIndex = persisted
          .map((item) => item.role)
          .lastIndexOf("user");
        const userWasSaved =
          userIndex >= 0 && persisted[userIndex]?.content === text;
        const assistantWasSaved =
          userWasSaved &&
          persisted
            .slice(userIndex + 1)
            .some(
              (item) =>
                item.role === "assistant" &&
                [
                  "processing",
                  "completed",
                  "complete",
                  "failed",
                  "interrupted",
                ].includes(item.status),
            );
        abortRef.current = null;
        activeRunIdRef.current = "";
        setActiveRunId("");
        setCancelPending(false);
        setStreaming(false);
        if (assistantWasSaved) setPendingQuestion("");
      }
    }
  }
  async function stopGenerating() {
    const runId = activeRunIdRef.current;
    if (!runId || cancelPending) return;
    setCancelPending(true);
    setCancelNotice("");
    try {
      const result = await api.cancelAgentRun(runId);
      if (result.status === "cancelling") {
        showPersistentStatus("Cancelling…");
        return;
      }
      if (result.status === "cancelled") {
        confirmedCancelledRef.current = true;
        setStreamCancelled(true);
        setStreaming(false);
        setPendingQuestion("");
        setCancelPending(false);
        showPersistentStatus("Generation cancelled");
        abortRef.current?.abort();
        if (conversationId)
          await Promise.all([
            qc.invalidateQueries({
              queryKey: ["conversation", conversationId],
            }),
            qc.invalidateQueries({ queryKey: ["conversations"] }),
          ]);
        return;
      }
      if (
        result.status === "finishing" ||
        result.status === "completed" ||
        result.status === "already-terminal" ||
        result.status === "not-found"
      ) {
        activeStreamSequenceRef.current = ++streamSequenceRef.current;
        abortRef.current?.abort();
        setStreaming(false);
        setPendingQuestion("");
        setCancelPending(false);
        setActiveRunId("");
        activeRunIdRef.current = "";
        setStreamText("");
        setStreamSources([]);
        setStreamEvidenceReferences([]);
        setStreamFinalized(false);
        setCancelNotice(
          result.status === "not-found"
            ? "The run is no longer active. Checking the saved conversation…"
            : "The response is finishing. Checking the saved conversation…",
        );
        showPersistentStatus("");
        if (conversationId) {
          await qc.invalidateQueries({
            queryKey: ["conversation", conversationId],
          });
          const refreshed = await conversation.refetch();
          const messages = refreshed.data?.messages ?? [];
          const lastAssistant = messages
            .slice()
            .reverse()
            .find((item) => item.role === "assistant");
          if (
            lastAssistant &&
            ["completed", "complete", "failed", "interrupted"].includes(
              lastAssistant.status,
            )
          )
            setCancelNotice("");
        }
        return;
      }
      if (result.status === "unauthorized") {
        setCancelNotice(
          "Your session expired. Sign in again to manage this run.",
        );
        setCancelPending(false);
        return;
      }
      setCancelNotice(
        "Cancellation could not be confirmed. The Agent may still be working.",
      );
      setCancelPending(false);
    } catch (error) {
      setCancelNotice(errorMessage(error));
      setCancelPending(false);
    }
  }
  const send = async (e: FormEvent) => {
    e.preventDefault();
    await sendQuestion(message);
  };
  function search(e: FormEvent) {
    e.preventDefault();
    if (query.trim()) {
      setSubmitted(query.trim());
      setQuery("");
    }
  }
  const conversationRows = useMemo(
    () => conversations.data?.pages.flatMap((page) => page.conversations) ?? [],
    [conversations.data],
  );
  const messageRows = conversation.data?.messages ?? [];
  const lastUserIndex = messageRows
    .map((item) => item.role)
    .lastIndexOf("user");
  const lastUserQuestion =
    lastUserIndex >= 0 ? messageRows[lastUserIndex]!.content : "";
  const retryQuestionFor = (assistantId: string) => {
    const assistantIndex = messageRows.findIndex(
      (item) => item.id === assistantId,
    );
    for (let index = assistantIndex - 1; index >= 0; index--)
      if (messageRows[index]?.role === "user")
        return messageRows[index]!.content;
    return "";
  };
  const pendingQuestionPersisted =
    !!pendingQuestion &&
    messageRows.length > streamMessageBaselineRef.current &&
    lastUserIndex >= 0 &&
    messageRows[lastUserIndex]!.content === pendingQuestion;
  const backendHasCurrentTurn =
    streaming &&
    pendingQuestionPersisted &&
    messageRows
      .slice(lastUserIndex + 1)
      .some(
        (item) => item.role === "assistant" && item.status === "processing",
      );
  const backendHasSavedAnswerForCurrentTurn =
    pendingQuestionPersisted &&
    messageRows
      .slice(lastUserIndex + 1)
      .some(
        (item) =>
          item.role === "assistant" &&
          ["completed", "complete"].includes(item.status),
      );
  const latestAssistantMessage = messageRows
    .slice()
    .reverse()
    .find((item) => item.role === "assistant");
  const assistantFailureBelongsToRequest =
    !!latestAssistantMessage &&
    (!streamBaselineAssistantRef.current ||
      latestAssistantMessage.id !== streamBaselineAssistantRef.current.id ||
      (streamBaselineAssistantRef.current.status === "processing" &&
        ["failed", "interrupted"].includes(latestAssistantMessage.status)));
  const duplicatePersistedFailure =
    !!streamError &&
    !!fallbackQuestion &&
    fallbackQuestion === lastUserQuestion &&
    assistantFailureBelongsToRequest &&
    !!latestAssistantMessage &&
    ["failed", "interrupted"].includes(latestAssistantMessage.status);
  const visibleMessageRows = messageRows.filter(
    (item, index) =>
      !(
        backendHasCurrentTurn &&
        index > lastUserIndex &&
        item.role === "assistant" &&
        item.status === "processing"
      ) &&
      !(duplicatePersistedFailure && item.id === latestAssistantMessage?.id),
  );
  useEffect(() => {
    if (
      mode !== "agent" ||
      !conversations.isSuccess ||
      conversationId ||
      !conversationRows.length
    )
      return;
    const remembered = api.lastConversationId();
    const selected =
      conversationRows.find((row) => row.id === remembered) ??
      conversationRows[0]!;
    api.selectConversation(selected.id);
    setConversationId(selected.id);
  }, [mode, conversations.isSuccess, conversationRows, conversationId]);
  useEffect(() => {
    if (
      mode === "agent" &&
      !conversationId &&
      conversations.isSuccess &&
      conversationRows.length === 0 &&
      !create.isPending &&
      !autoCreateStarted.current
    ) {
      autoCreateStarted.current = true;
      create.mutate();
    }
  }, [
    mode,
    conversationId,
    conversations.isSuccess,
    conversationRows.length,
    create.isPending,
  ]);
  return (
    <>
      <PageIntro
        eyebrow="YOUR AI WORKSPACE"
        title="AI Agent"
        description="Search your sources or ask the configured document-grounded assistant."
      />
      {mode === "agent" ? (
        <div className="workspace-grid">
          <aside className="panel">
            <div className="panel-heading">
              <div>
                <h3>Conversations</h3>
                <p>
                  Saved to your account · cursor paging only; search and filters
                  are not supported by this endpoint
                </p>
              </div>
              <button
                className="icon-button"
                aria-label="New conversation"
                onClick={() => {
                  if (streaming) detachStream();
                  create.mutate();
                }}
              >
                <Plus size={17} />
              </button>
            </div>
            {conversationActionError && (
              <p className="form-error" role="alert">
                {conversationActionError}
              </p>
            )}
            {conversations.isPending ? (
              <p className="loading-results">
                <LoaderCircle className="spin" size={14} /> Loading
                conversations…
              </p>
            ) : conversations.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(conversations.error)}
              </p>
            ) : conversationRows.length === 0 ? (
              <p className="conversation-empty-state">
                No saved conversations yet. Start a conversation to save it
                here.
              </p>
            ) : (
              conversationRows.map((c) => (
                <div
                  className={`history-row ${c.id === conversationId ? "active-conversation" : ""}`}
                  key={c.id}
                >
                  <button
                    className={`history-item ${c.id === conversationId ? "selected" : ""}`}
                    onClick={() => {
                      if (c.id !== conversationId) detachStream();
                      api.selectConversation(c.id);
                      setConversationId(c.id);
                    }}
                  >
                    {c.title}
                  </button>
                  <button
                    type="button"
                    className="conversation-action conversation-rename"
                    aria-label={`Rename ${c.title}`}
                    title="Rename conversation"
                    disabled={streaming}
                    onClick={() => void renameConversation(c.id, c.title)}
                  >
                    <Pencil size={13} />
                    <span>Rename</span>
                  </button>
                  <button
                    type="button"
                    className="conversation-action conversation-delete"
                    aria-label={`Delete ${c.title}`}
                    title="Delete conversation"
                    disabled={streaming}
                    onClick={() => void deleteConversation(c.id, c.title)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
            {conversations.hasNextPage && (
              <button
                className="button secondary"
                onClick={() => void conversations.fetchNextPage()}
                disabled={conversations.isFetchingNextPage}
              >
                {conversations.isFetchingNextPage
                  ? "Loading…"
                  : "Load more conversations"}
              </button>
            )}
          </aside>
          <div className="chat-shell">
            <div className="chat-scroll">
              {!conversationId ? (
                <div className="chat-empty">
                  <div className="assistant-emblem">
                    <Sparkles size={22} />
                  </div>
                  <h2>
                    {conversations.isError
                      ? "Could not load conversations"
                      : create.isError
                        ? "Could not start your conversation"
                        : "Preparing your conversation"}
                  </h2>
                  <p>
                    {conversations.isError
                      ? errorMessage(conversations.error)
                      : create.isError
                        ? conversationActionError
                        : "Your private workspace chat is being prepared. You can start typing as soon as it is ready."}
                  </p>
                  {(conversations.isError || create.isError) && (
                    <button
                      className="button secondary"
                      onClick={() => {
                        if (conversations.isError) void conversations.refetch();
                        else {
                          create.reset();
                          autoCreateStarted.current = true;
                          create.mutate();
                        }
                      }}
                    >
                      <RotateCcw size={14} /> Retry
                    </button>
                  )}
                </div>
              ) : conversation.isLoading ? (
                <div className="searching-state">
                  <LoaderCircle className="spin" size={17} /> Loading
                  conversation…
                </div>
              ) : conversation.isError ? (
                <div className="inline-error" role="alert">
                  <X size={16} />
                  <div>
                    <p>{errorMessage(conversation.error)}</p>
                    <button
                      type="button"
                      onClick={() => void conversation.refetch()}
                    >
                      Retry loading messages
                    </button>
                  </div>
                </div>
              ) : (
                <div className="chat-messages">
                  {visibleMessageRows.map((m) => (
                    <article
                      className={
                        m.role === "user" ? "chat-user" : "assistant-result"
                      }
                      key={m.id}
                    >
                      {m.role === "user" ? (
                        <>
                          <div className="chat-message-heading">
                            <small>YOU</small>
                          </div>
                          <p dir="auto">{m.content}</p>
                        </>
                      ) : (
                        <>
                          <div className="chat-message-heading">
                            <small>{appConfig.name.toUpperCase()}</small>
                          </div>
                          {m.status === "processing" ? (
                            <div
                              className="assistant-resume-status"
                              role="status"
                            >
                              <span>{agentStageLabel(m.stage)}</span>
                              <span
                                className="agent-ellipsis"
                                aria-hidden="true"
                                >
                                <i />
                                <i />
                                <i />
                              </span>
                            </div>
                          ) : ["completed", "complete"].includes(m.status) &&
                            m.content.trim() ? (
                            <>
                              <AgentAnswer
                                content={m.content}
                                citations={m.citations}
                                evidenceReferences={m.evidenceReferences}
                              />
                              <AnswerActions
                                feedback={answerFeedback[m.id] ?? null}
                                copied={copiedId === m.id}
                                copyError={copyErrorId === m.id}
                                onCopy={() =>
                                  void copyAnswer(
                                    m.id,
                                    readableAgentText(m.content),
                                  )
                                }
                                onFeedback={(vote) =>
                                  toggleAnswerFeedback(m.id, vote)
                                }
                              />
                            </>
                          ) : null}
                          {(m.status === "failed" ||
                            m.status === "interrupted") && (
                            <p className="assistant-message-state">
                              {m.status === "failed"
                                ? "The response failed."
                                : "The response was interrupted."}
                            </p>
                          )}
                          {["completed", "complete"].includes(m.status) && (
                            <AgentCitations
                              citations={m.citations}
                              answerText={m.content}
                            />
                          )}
                          {(m.status === "failed" ||
                            m.status === "interrupted") &&
                            !!lastUserQuestion && (
                              <button
                                className="button secondary assistant-retry"
                                type="button"
                                disabled={streaming}
                                onClick={() =>
                                  void sendQuestion(
                                    retryQuestionFor(m.id) || lastUserQuestion,
                                  )
                                }
                              >
                                <RotateCcw size={13} /> Retry
                              </button>
                            )}
                        </>
                      )}
                    </article>
                  ))}
                  {pendingQuestion && !pendingQuestionPersisted && (
                    <article className="chat-user">
                      <small>YOU</small>
                      <p dir="auto">{pendingQuestion}</p>
                    </article>
                  )}
                  {(streaming || streamCancelled || !!streamError) &&
                    !backendHasSavedAnswerForCurrentTurn && (
                      <article
                        className="assistant-result"
                        data-turn-id={activeTurnId || undefined}
                      >
                        <div className="chat-message-heading">
                          <small>{appConfig.name.toUpperCase()}</small>
                        </div>
                        {streaming && !streamFinalized && (
                          <small className="agent-live-status" role="status">
                            <span>{streamStatus || "Thinking"}</span>
                            <span className="agent-ellipsis" aria-hidden="true">
                              <i />
                              <i />
                              <i />
                            </span>
                          </small>
                        )}
                        {streamText && (
                          <AgentAnswer
                            content={streamText}
                            isAnimating={streaming && !streamFinalized}
                            citations={streamSources}
                            evidenceReferences={streamEvidenceReferences}
                          />
                        )}
                        {streamCancelled && (
                          <p className="assistant-message-state">
                            Generation cancelled.
                          </p>
                        )}
                        {streamError && (
                          <div className="agent-error-copy" role="alert">
                            <b>Could not respond</b>
                            <p>{streamError}</p>
                            {fallbackQuestion && (
                              <button
                                className="button secondary"
                                type="button"
                                disabled={streaming}
                                onClick={() => void fallbackToAsk()}
                              >
                                Try non-streaming response
                              </button>
                            )}
                          </div>
                        )}
                        {streamFinalized && !!streamText && (
                          <AnswerActions
                            feedback={answerFeedback.streaming ?? null}
                            copied={copiedId === "streaming"}
                            copyError={copyErrorId === "streaming"}
                            onCopy={() =>
                              void copyAnswer(
                                "streaming",
                                readableAgentText(streamText),
                              )
                            }
                            onFeedback={(vote) =>
                              toggleAnswerFeedback("streaming", vote)
                            }
                          />
                        )}
                        {streamFinalized && (
                          <AgentCitations
                            citations={streamSources}
                            answerText={streamText}
                          />
                        )}
                      </article>
                    )}
                  {cancelNotice && (
                    <p className="assistant-message-state" role="status">
                      {cancelNotice}
                    </p>
                  )}
                </div>
              )}
            </div>
            <form className="prompt-box" onSubmit={send}>
              <textarea
                dir="auto"
                aria-label="Ask the agent"
                ref={composerRef}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Ask about your documents…"
                rows={1}
              />
              <div className="prompt-foot">
                <span>
                  <Sparkles size={13} /> Evidence-grounded responses
                </span>
                {streaming ? (
                  <button
                    type="button"
                    className="stop-generating-button"
                    aria-label={
                      cancelPending ? "Stopping generation" : "Stop generating"
                    }
                    disabled={!activeRunId || cancelPending}
                    title={
                      !activeRunId
                        ? "Waiting for the backend run ID"
                        : cancelPending
                          ? "Stopping generation"
                          : "Stop generating"
                    }
                    onClick={() => void stopGenerating()}
                  >
                    {cancelPending ? (
                      <LoaderCircle className="spin" size={15} />
                    ) : (
                      <Square size={13} fill="currentColor" />
                    )}
                  </button>
                ) : (
                  <button
                    className="send-button"
                    aria-label="Send message"
                    disabled={!message.trim() || !conversationId}
                  >
                    <Send size={15} />
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      ) : (
        <>
          <div className="chat-shell">
            <div className="chat-scroll">
              {!submitted && !result.isFetching && (
                <div className="chat-empty">
                  <div className="assistant-emblem">
                    <Sparkles size={22} />
                  </div>
                  <h2>What would you like to find?</h2>
                  <p>
                    Search indexed documents. Results include source details so
                    you can verify context.
                  </p>
                </div>
              )}
              {submitted && (
                <div className="chat-messages">
                  <div className="chat-user">
                    <span className="avatar avatar-small">JD</span>
                    <div>
                      <small>YOU</small>
                      <p dir="auto">{submitted}</p>
                    </div>
                  </div>
                  {result.isFetching ? (
                    <div className="searching-state">
                      <LoaderCircle className="spin" size={17} /> Searching your
                      documents…
                    </div>
                  ) : result.isError ? (
                    <div className="inline-error">
                      <X size={16} />
                      <div>
                        <b>Search couldn’t be completed</b>
                        <p>{errorMessage(result.error)}</p>
                        <button onClick={() => void result.refetch()}>
                          Try again
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="assistant-result">
                      <div className="result-agent">
                        <span className="mini-mark">
                          <Sparkles size={13} />
                        </span>
                        <b>Document Search</b>
                        <span className="mode-chip">Sources</span>
                      </div>
                      <p className="result-summary">
                        {result.data?.length
                          ? `Found ${result.data.length} relevant results.`
                          : "No relevant documents were found."}
                      </p>
                      <ResultList hits={result.data ?? []} query={submitted} />
                    </div>
                  )}
                </div>
              )}
            </div>
            <form
              className="prompt-box document-search-composer"
              onSubmit={search}
            >
              <textarea
                dir="auto"
                aria-label="Search documents"
                ref={searchComposerRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Search your documents…"
                rows={1}
              />
              <div className="prompt-foot">
                <span>
                  <Search size={13} /> Source matches
                </span>
                <button
                  className="send-button"
                  disabled={!query.trim()}
                  aria-label="Search"
                >
                  <Send size={15} />
                </button>
              </div>
            </form>
            <div className="chat-disclaimer">
              Document Search returns source matches, not synthesized answers.
            </div>
          </div>
        </>
      )}
      {pendingDelete && (
        <div
          className="confirm-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingDelete(null);
          }}
        >
          <section
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-conversation-title"
            aria-describedby="delete-conversation-description"
          >
            <span className="confirm-dialog-icon">
              <Trash2 size={19} />
            </span>
            <h2 id="delete-conversation-title">Delete conversation?</h2>
            <p id="delete-conversation-description">
              Delete <b>“{pendingDelete.title}”</b>? Its messages will remain
              stored, but the conversation will no longer be available.
            </p>
            <div className="confirm-dialog-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                onClick={() => void confirmDeleteConversation()}
              >
                Delete conversation
              </button>
            </div>
          </section>
        </div>
      )}
      {pendingRename && (
        <div
          className="confirm-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !renameSaving)
              setPendingRename(null);
          }}
        >
          <section
            className="confirm-dialog rename-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-conversation-title"
          >
            <div className="rename-dialog-heading">
              <span className="confirm-dialog-icon rename-dialog-icon">
                <Pencil size={18} />
              </span>
              <h2 id="rename-conversation-title">Rename conversation</h2>
            </div>
            <p>Choose a clear name for this conversation.</p>
            <form onSubmit={(event) => void saveConversationRename(event)}>
              <label
                className="rename-title-label"
                htmlFor="conversation-title"
              >
                Conversation name
              </label>
              <input
                id="conversation-title"
                className="rename-title-input"
                autoFocus
                maxLength={120}
                value={renameTitle}
                onChange={(event) => setRenameTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !renameSaving)
                    setPendingRename(null);
                }}
              />
              {conversationActionError && (
                <p className="rename-error" role="alert">
                  {conversationActionError}
                </p>
              )}
              <div className="confirm-dialog-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={renameSaving}
                  onClick={() => setPendingRename(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={renameSaving || !renameTitle.trim()}
                >
                  {renameSaving ? "Saving…" : "Save name"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}

function AnswerActions({
  feedback,
  copied,
  copyError,
  onCopy,
  onFeedback,
}: {
  feedback: "like" | "dislike" | null;
  copied: boolean;
  copyError: boolean;
  onCopy: () => void;
  onFeedback: (vote: "like" | "dislike") => void;
}) {
  return (
    <div className="assistant-copy-row" aria-label="Answer actions">
      <button
        type="button"
        className={`answer-action ${feedback === "like" ? "selected" : ""}`}
        aria-label="Like answer"
        title="Like"
        aria-pressed={feedback === "like"}
        onClick={() => onFeedback("like")}
      >
        <ThumbsUp size={16} />
      </button>
      <button
        type="button"
        className={`answer-action ${feedback === "dislike" ? "selected" : ""}`}
        aria-label="Dislike answer"
        title="Dislike"
        aria-pressed={feedback === "dislike"}
        onClick={() => onFeedback("dislike")}
      >
        <ThumbsDown size={16} />
      </button>
      <button
        type="button"
        className="answer-action"
        aria-label={
          copyError
            ? "Could not copy answer"
            : copied
              ? "Answer copied"
              : "Copy answer"
        }
        title={copyError ? "Could not copy" : copied ? "Copied" : "Copy"}
        onClick={onCopy}
      >
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </button>
    </div>
  );
}

function ResultList({
  hits,
  query = "",
}: {
  hits: SearchHit[];
  query?: string;
}) {
  if (!hits.length)
    return (
      <div className="no-results">
        No documents matched this query. Upload and index a supported file to
        get started.
      </div>
    );
  return (
    <div className="result-list">
      {hits.map((hit, i) => {
        const filename = cleanSourceName(
          hit.citation.source ?? hit.sourceRef ?? "Source document",
        );
        const location =
          citationLocation(hit.citation) ?? sourceLocation(hit.sourceRef);
        const snippet = cleanSearchSnippet(hit.content);
        return (
          <article
            className="result-card"
            key={`${hit.sourceRef ?? filename}-${i}`}
          >
            <div className="result-file">
              <DocumentFormatIcon
                fileName={filename}
                className="result-file-icon"
              />
              <div className="result-file-name">
                <b>{filename}</b>
                <small>
                  {filename.split(".").pop()?.toUpperCase() ?? "DOCUMENT"}
                </small>
              </div>
              <span className="score-label">
                {Math.round(hit.score * 100)}% relevant
              </span>
            </div>
            <p className="result-snippet" dir="auto">
              {renderSearchMarkup(snippet, query)}
            </p>
            {location && (
              <div className="search-result-location">
                <span className="location-pin">
                  <Search size={12} />
                </span>
                <span>
                  Found in <b dir="auto">{location}</b>
                </span>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
function cleanSourceName(value: string) {
  return value
    .replace(
      /\s*\((?:page|pages|line|lines|paragraph|paragraphs)\s+[^)]*\)\s*$/i,
      "",
    )
    .trim();
}
function sourceLocation(value?: string) {
  const match = value?.match(
    /\((page|pages|line|lines|paragraph|paragraphs)\s+([^)]*)\)/i,
  );
  if (!match) return "";
  const kind = match[1]!.toLowerCase();
  const label = kind.startsWith("page")
    ? "Page"
    : kind.startsWith("line")
      ? "Lines"
      : "Section";
  return `${label} ${match[2]}`;
}
function cleanSearchSnippet(value: string) {
  return value
    .replace(/\bLine\s+\d+\s*:\s*/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .trim();
}
function highlightSearchTerms(text: string, query: string): ReactNode {
  let normalized = query;
  try {
    normalized = decodeURIComponent(query);
  } catch {}
  const terms = normalized
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 1);
  if (!terms.length) return text;
  const pattern = new RegExp(
    `(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "ig",
  );
  return text.split(pattern).map((part, index) =>
    terms.some(
      (term) => part.toLocaleLowerCase() === term.toLocaleLowerCase(),
    ) ? (
      <mark className="search-match" key={index}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
function renderSearchMarkup(text: string, query: string): ReactNode {
  return text
    .split(/(\*\*[^*]+\*\*)/g)
    .map((part, index) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <strong key={index}>
          {highlightSearchTerms(part.slice(2, -2), query)}
        </strong>
      ) : (
        highlightSearchTerms(part, query)
      ),
    );
}
function DocumentLibrary() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const library = useQuery({
    queryKey: ["documents", search, statusFilter, typeFilter],
    queryFn: ({ signal }) =>
      api.documents(1, signal, {
        search,
        status: statusFilter,
        fileType: typeFilter,
      }),
    enabled: !!auth.session,
  });
  const accepted = useQuery<SitePilotDocument[]>({
    queryKey: ["document-upload-overlays"],
    queryFn: async () => [],
    initialData: [],
    enabled: false,
  });
  const [additional, setAdditional] = useState<SitePilotDocument[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const listRequest = useRef(0);
  const [manageDocumentId, setManageDocumentId] = useState("");
  const [downloadingDocumentId, setDownloadingDocumentId] = useState("");
  const [removingDocumentId, setRemovingDocumentId] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  useEffect(() => {
    if (library.data) {
      setPage(1);
      setHasMore(library.data.meta.hasNextPage);
      setAdditional([]);
    }
  }, [library.data]);
  useEffect(() => {
    if (!library.data) return;
    const visibleIds = new Set(
      library.data.documents.map((document) => document.id),
    );
    queryClient.setQueryData<SitePilotDocument[]>(
      ["document-upload-overlays"],
      (current) =>
        (current ?? []).filter((document) => !visibleIds.has(document.id)),
    );
  }, [library.data, queryClient]);
  function applyDocumentFilters(next: {
    search?: string;
    status?: string;
    fileType?: string;
  }) {
    listRequest.current++;
    setLoadingMore(false);
    setAdditional([]);
    setPage(1);
    setActionError("");
    if (next.search !== undefined) setSearch(next.search);
    if (next.status !== undefined) setStatusFilter(next.status);
    if (next.fileType !== undefined) setTypeFilter(next.fileType);
  }
  function clearDocumentFilters() {
    setSearchInput("");
    applyDocumentFilters({ search: "", status: "", fileType: "" });
  }
  async function loadMore() {
    if (!hasMore || loadingMore) return;
    const requestId = ++listRequest.current;
    setLoadingMore(true);
    try {
      const next = await api.documents(page + 1, undefined, {
        search,
        status: statusFilter,
        fileType: typeFilter,
      });
      if (requestId !== listRequest.current) return;
      setAdditional((current) => [...current, ...next.documents]);
      setPage(next.meta.page);
      setHasMore(next.meta.hasNextPage);
    } catch (error) {
      if (requestId === listRequest.current)
        setActionError(errorMessage(error));
    } finally {
      if (requestId === listRequest.current) setLoadingMore(false);
    }
  }
  async function removeDocument(document: SitePilotDocument) {
    const t = documentText[privacyLocale()];
    if (
      !window.confirm(
        t.removeConfirm(document.fileName),
      )
    )
      return;
    setRemovingDocumentId(document.id);
    setActionError("");
    setActionNotice("");
    try {
      const result = await api.removeDocument(document.id);
      if (result.status === "removed") {
        setAdditional((current) =>
          current.filter((item) => item.id !== document.id),
        );
        queryClient.setQueryData<SitePilotDocument[]>(
          ["document-upload-overlays"],
          (current) =>
            (current ?? []).filter((item) => item.id !== document.id),
        );
        setActionNotice(t.removed(document.fileName));
      } else
        setActionNotice(t.removalPending(document.fileName));
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (error) {
      setActionError(errorMessage(error));
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    } finally {
      setRemovingDocumentId("");
    }
  }
  async function downloadDocument(document: SitePilotDocument) {
    setDownloadingDocumentId(document.id);
    setActionError("");
    try {
      const blob = await api.downloadDocument(document.id);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = document.fileName;
      anchor.hidden = true;
      window.document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setDownloadingDocumentId("");
    }
  }
  const byId = new Map<string, SitePilotDocument>();
  for (const doc of [
    ...(library.data?.documents ?? []),
    ...additional,
    ...accepted.data,
  ])
    byId.set(doc.id, doc);
  const documents = [...byId.values()];
  return (
    <section className="panel library-panel">
      <div className="panel-heading">
        <div>
          <h3>Uploaded documents</h3>
          <p>
            Your authorized document library · version history and actions come
            from the backend
          </p>
        </div>
      </div>
      <form
        className="document-list-filters"
        onSubmit={(event) => {
          event.preventDefault();
          applyDocumentFilters({ search: searchInput.trim() });
        }}
      >
        <input
          aria-label="Search document filenames"
          placeholder="Search filenames…"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <select
          aria-label="Filter documents by status"
          value={statusFilter}
          onChange={(event) =>
            applyDocumentFilters({ status: event.target.value })
          }
        >
          <option value="">All statuses</option>
          {DOCUMENT_LIST_STATUSES.map((status) => (
            <option key={status} value={status}>{status[0]!.toUpperCase() + status.slice(1)}</option>
          ))}
        </select>
        <select
          aria-label="Filter documents by type"
          value={typeFilter}
          onChange={(event) =>
            applyDocumentFilters({ fileType: event.target.value })
          }
        >
          <option value="">All types</option>
          {[
            "pdf",
            "docx",
            "xlsx",
            "xls",
            "csv",
            "md",
            "txt",
            "png",
            "jpg",
            "jpeg",
          ].map((type) => (
            <option key={type} value={type}>
              {type.toUpperCase()}
            </option>
          ))}
        </select>
        <button
          className="button secondary document-filter-search"
          disabled={!auth.session}
        >
          <Search size={14} /> Search
        </button>
        {(search || statusFilter || typeFilter) && (
          <button
            type="button"
            className="button secondary document-filter-clear"
            onClick={clearDocumentFilters}
          >
            <X size={14} /> Clear filters
          </button>
        )}
      </form>
      {actionError && (
        <div className="inline-error" role="alert">
          <X size={16} />
          <p>{actionError}</p>
          <button
            type="button"
            onClick={() => {
              setActionError("");
              void library.refetch();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {actionNotice && (
        <p className="version-notice" role="status">
          {actionNotice}
        </p>
      )}
      {library.isLoading && documents.length === 0 ? (
        <p className="loading-results">Loading documents…</p>
      ) : (
        <>
          {library.isError && (
            <div className="inline-error">
              <X size={16} />
              <p>{errorMessage(library.error)}</p>
              <button onClick={() => void library.refetch()}>Retry</button>
            </div>
          )}
          {documents.length ? (
            <>
              <div className="library-list">
                {documents.map((doc) => {
                  const status =
                    doc.status === APP_DOCUMENT_STATUS.REMOVING
                      ? documentText[privacyLocale()].removing
                      : doc.status === APP_DOCUMENT_STATUS.READY || doc.status === "completed"
                      ? "Indexed"
                      : doc.status === APP_DOCUMENT_STATUS.FAILED
                        ? "Failed"
                        : `Processing · ${doc.status.replaceAll("_", " ")}`;
                  return (
                    <div className="library-document-group" key={doc.id}>
                      <div className="library-row">
                        <DocumentFormatIcon fileName={doc.fileName} />
                        <span className="library-document-info">
                          <b>{doc.fileName}</b>
                          <span className="document-metadata">
                            <span>
                              Uploaded{" "}
                              {new Date(doc.uploadedAt).toLocaleString()}
                            </span>
                            <span>
                              {doc.sizeBytes === null
                                ? "Size unavailable"
                                : formatSize(doc.sizeBytes)}
                            </span>
                            <span
                              className={`document-status ${doc.status === APP_DOCUMENT_STATUS.READY || doc.status === "completed" ? "success" : doc.status === APP_DOCUMENT_STATUS.FAILED || doc.status === APP_DOCUMENT_STATUS.CANCELLED ? "error" : "pending"}`}
                            >
                              {doc.status === APP_DOCUMENT_STATUS.READY ||
                              doc.status === "completed" ? (
                                <CheckCircle2 size={12} />
                              ) : doc.status === APP_DOCUMENT_STATUS.FAILED ||
                                doc.status === APP_DOCUMENT_STATUS.CANCELLED ? (
                                <X size={12} />
                              ) : (
                                <LoaderCircle size={12} className="spin" />
                              )}
                              {status}
                            </span>
                            {doc.active && (
                              <span className="document-active-badge">
                                Active version
                              </span>
                            )}
                          </span>
                        </span>
                        <div className="library-document-actions">
                          <button
                            type="button"
                            className="version-action"
                            disabled={!doc.downloadAvailable || downloadingDocumentId === doc.id}
                            aria-label={`Download ${doc.fileName}`}
                            title={doc.downloadAvailable ? "Download original file" : "Original file unavailable"}
                            onClick={() => void downloadDocument(doc)}
                          >
                            {downloadingDocumentId === doc.id ? (
                              <LoaderCircle className="spin" size={13} />
                            ) : (
                              <Download size={13} />
                            )} Download
                          </button>
                          <button
                            type="button"
                            className="version-action"
                            onClick={() =>
                              setManageDocumentId((current) =>
                                current === doc.id ? "" : doc.id,
                              )
                            }
                          >
                            {manageDocumentId === doc.id ? "Close" : "Versions"}
                          </button>
                          <button
                            type="button"
                            className="version-action danger"
                            disabled={removingDocumentId === doc.id || doc.status === "removing"}
                            onClick={() => void removeDocument(doc)}
                          >
                            {removingDocumentId === doc.id ? (
                              <LoaderCircle className="spin" size={13} />
                            ) : (
                              <X size={13} />
                            )}{" "}
                            {doc.status === "removing" ? documentText[privacyLocale()].removing : documentText[privacyLocale()].remove}
                          </button>
                        </div>
                      </div>
                      {manageDocumentId === doc.id && (
                        <DocumentVersionPanel
                          document={doc}
                          onClose={() => setManageDocumentId("")}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <small className="document-result-total">
                Showing {documents.length} of{" "}
                {library.data?.meta.total ?? documents.length} matching
                documents · page {library.data?.meta.page ?? 1}
              </small>
              {hasMore && (
                <button
                  className="button secondary"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? "Loading…" : "Load more documents"}
                </button>
              )}
            </>
          ) : (
            !library.isError && (
              <div className="no-results">
                No documents match these filters.
              </div>
            )
          )}
        </>
      )}
    </section>
  );
}
function DocumentSearch() {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const auth = useAuth();
  const query = useQuery({
    queryKey: [
      "search",
      auth.session?.identity.tenantId,
      auth.session?.identity.userId,
      q,
    ],
    queryFn: ({ signal }) => api.search(q, signal),
    enabled: !!q && !!auth.session,
    retry: 1,
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) setQ(input.trim());
  }
  return (
    <section className="panel document-search-panel">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">KNOWLEDGE BASE</div>
          <h2>Document Search</h2>
          <p>
            Find matching passages across your indexed documents, with source
            citations.
          </p>
        </div>
      </div>
      <form className="search-form" onSubmit={submit}>
        <Search size={18} />
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search your documents…"
          aria-label="Search documents"
        />
        <button
          className="button primary"
          disabled={!input.trim() || !auth.session}
        >
          Search
        </button>
      </form>
      {!auth.session ? (
        <p className="field-hint">
          Sign in to search documents in your workspace.
        </p>
      ) : !q ? (
        <div className="search-placeholder">
          <div className="empty-icon">
            <Search size={20} />
          </div>
          <h3>Search your knowledge base</h3>
          <p>
            Search becomes available after your documents have finished
            indexing.
          </p>
        </div>
      ) : query.isFetching ? (
        <div className="loading-results">
          <LoaderCircle className="spin" size={18} /> Searching your documents…
        </div>
      ) : query.isError ? (
        <div className="inline-error">
          <X size={16} />
          <div>
            <b>Search couldn’t be completed</b>
            <p>{errorMessage(query.error)}</p>
            <button onClick={() => void query.refetch()}>Try again</button>
          </div>
        </div>
      ) : (
        <div className="search-results">
          <div className="results-heading">
            <h3>Results</h3>
            <span>Up to {query.data?.length ?? 0} matches</span>
          </div>
          <p className="field-hint">
            This endpoint returns ranked passages (up to 8) and does not support
            result pagination or source/date filters.
          </p>
          <ResultList hits={query.data ?? []} query={q} />
        </div>
      )}
    </section>
  );
}
function SearchPage() {
  return (
    <>
      <PageIntro
        eyebrow="KNOWLEDGE BASE"
        title="Search"
        description="Find relevant information across your uploaded documents."
      />
      <DocumentSearch />
    </>
  );
}
function AccessDenied() {
  return (
    <div className="panel">
      <h2>Administrator access required</h2>
      <p>
        This workspace page is available to tenant administrators and super
        administrators.
      </p>
    </div>
  );
}
function Settings() {
  const location = useLocation();
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id)
      requestAnimationFrame(() =>
        document
          .getElementById(id)
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
      );
  }, [location.hash]);
  return (
    <>
      <PageIntro
        eyebrow="WORKSPACE"
        title="Settings"
        description="Manage AI providers, active models, and historical token usage."
      />
      <div className="settings-layout">
        <LlmManagement />
        <div className="brand-footnote">
          Branding is configurable in <code>src/lib/config/brand.ts</code>.
        </div>
      </div>
    </>
  );
}
function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.code === "PRIVACY_BLOCKED")
    return privacyLocale() === "tr"
      ? "Gizlilik ilkesi bu isteği engelledi. Sınıflandırılmamış belge içeriği seçili dış modele gönderilmedi. Çalışma alanında onaylı yerel bir model varsa onu seçin; yoksa yetkili bir yöneticiden belgeyi sınıflandırmasını isteyin."
      : "Privacy policy blocked this request. The unclassified document evidence was not sent to the selected external model. If an approved local model is configured for this workspace, select it; otherwise ask an authorized administrator to classify the document.";
  if (error instanceof ApiError && error.code === "MASKING_FAILED")
    return privacyLocale() === "tr"
      ? "Gizlilik koruması isteği güvenli biçimde hazırlayamadı; istek modele gönderilmedi."
      : "Privacy protection could not safely prepare this request, so it was not sent to the model.";
  if (error instanceof ApiError)
    return error.status
      ? `${error.message} (HTTP ${error.status})`
      : error.message;
  if (error instanceof Error) return error.message;
  return "The API is unavailable. Check your connection and try again.";
}
function formatSize(n: number) {
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function citationLocation(citation: {
  location?: string | null;
  sheet?: string | null;
  rowStart?: number | null;
  rowEnd?: number | null;
  sourceRange?: string | null;
  section?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  paragraphStart?: number | null;
  paragraphEnd?: number | null;
}) {
  const refs: string[] = [];
  if (citation.location)
    refs.push(
      citation.location
        .replace(/\bline\s+(\d+)/i, "Lines $1")
        .replace(/\bparagraph\s+(\d+)/i, "Section $1"),
    );
  if (citation.section) refs.push(citation.section);
  if (citation.sheet) refs.push(`Sheet ${citation.sheet}`);
  if (citation.rowStart != null)
    refs.push(
      citation.rowEnd != null && citation.rowEnd !== citation.rowStart
        ? `Rows ${citation.rowStart}–${citation.rowEnd}`
        : `Row ${citation.rowStart}`,
    );
  if (citation.sourceRange) refs.push(citation.sourceRange);
  if (citation.lineStart != null)
    refs.push(
      citation.lineEnd != null && citation.lineEnd !== citation.lineStart
        ? `Lines ${citation.lineStart}–${citation.lineEnd}`
        : `Line ${citation.lineStart}`,
    );
  if (citation.paragraphStart != null)
    refs.push(
      citation.paragraphEnd != null &&
        citation.paragraphEnd !== citation.paragraphStart
        ? `Sections ${citation.paragraphStart}–${citation.paragraphEnd}`
        : `Section ${citation.paragraphStart}`,
    );
  return refs.join(" · ");
}
export default function App() {
  return <Shell />;
}
