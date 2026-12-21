import {
	type FormEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ApiKeysPanel,
	UsagePanel,
	WebhooksPanel,
} from "./components/AdminPanels";
import { AuthView } from "./components/AuthView";
import { ChatPane } from "./components/ChatPane";
import { DocumentsPane } from "./components/DocumentsPane";
import { Icons } from "./components/Icons";
import { type NavSection, Sidebar } from "./components/Sidebar";
import {
	ApiClient,
	type DocumentItem,
	loadStoredAuth,
	type Organization,
	type PresenceMember,
	saveStoredAuth,
	type StoredAuth,
	type UsageSummary,
	type Workspace,
} from "./lib/api";

export function App() {
	const [auth, setAuth] = useState<StoredAuth | null>(() => loadStoredAuth());
	const [theme, setTheme] = useState<"dark" | "light">("dark");
	const [sidebarOpen, setSidebarOpen] = useState(false);

	const [orgs, setOrgs] = useState<Organization[]>([]);
	const [activeOrg, setActiveOrg] = useState<Organization | null>(null);
	const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
	const [activeWorkspace, setActiveWorkspace] = useState<Workspace | null>(
		null,
	);
	const [docs, setDocs] = useState<DocumentItem[]>([]);
	const [usage, setUsage] = useState<UsageSummary | null>(null);
	const [presence, setPresence] = useState<PresenceMember[]>([]);
	const [wsConnected, setWsConnected] = useState(false);
	const [activeNav, setActiveNav] = useState<NavSection>("Documents");

	// Simple modals
	const [modal, setModal] = useState<"org" | "workspace" | "paste" | null>(
		null,
	);
	const [modalTitle, setModalTitle] = useState("");
	const [modalSlug, setModalSlug] = useState("");
	const [modalContent, setModalContent] = useState("");
	const [modalErr, setModalErr] = useState<string | null>(null);

	const searchInputRef = useRef<HTMLInputElement>(null);
	const promptInputRef = useRef<HTMLInputElement>(null);

	const handleAuthChange = useCallback((next: StoredAuth | null) => {
		setAuth(next);
		saveStoredAuth(next);
	}, []);

	const api = useMemo(
		() => new ApiClient(auth, handleAuthChange),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[handleAuthChange],
	);

	useEffect(() => {
		api.setAuth(auth);
	}, [api, auth]);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	// Load organizations on login
	const loadOrgs = useCallback(async () => {
		if (!auth) return;
		const res = await api.listOrgs();
		setOrgs(res.items);
		setActiveOrg((curr) =>
			curr && res.items.some((o) => o.id === curr.id)
				? curr
				: (res.items[0] ?? null),
		);
	}, [api, auth]);

	useEffect(() => {
		void loadOrgs().catch(() => {});
	}, [loadOrgs]);

	// Load workspaces & usage when org changes
	const loadOrgData = useCallback(async () => {
		if (!activeOrg) {
			setWorkspaces([]);
			setActiveWorkspace(null);
			setUsage(null);
			return;
		}
		const [wsRes, usageRes] = await Promise.all([
			api.listWorkspaces(activeOrg.id),
			api.getUsage(activeOrg.id),
		]);
		let list = wsRes.items;
		// Auto-create a default "General" workspace for brand new orgs so UX is instant
		if (list.length === 0) {
			const created = await api.createWorkspace(activeOrg.id, "General");
			list = [created];
		}
		setWorkspaces(list);
		setActiveWorkspace((curr) =>
			curr && list.some((w) => w.id === curr.id) ? curr : (list[0] ?? null),
		);
		setUsage(usageRes);
	}, [api, activeOrg]);

	useEffect(() => {
		void loadOrgData().catch(() => {});
	}, [loadOrgData]);

	const loadDocs = useCallback(async () => {
		if (!activeWorkspace) {
			setDocs([]);
			return;
		}
		const res = await api.listDocuments(activeWorkspace.id);
		setDocs(res.items);
	}, [api, activeWorkspace]);

	useEffect(() => {
		void loadDocs().catch(() => {});
	}, [loadDocs]);

	// Real-time WebSocket connection for workspace presence + live document.status updates
	useEffect(() => {
		if (!auth?.accessToken || !activeWorkspace) {
			setPresence([]);
			setWsConnected(false);
			return;
		}

		const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const wsUrl = `${proto}//${window.location.host}/api/v1/workspaces/${activeWorkspace.id}/ws?token=${encodeURIComponent(auth.accessToken)}`;
		const ws = new WebSocket(wsUrl);

		ws.onopen = () => setWsConnected(true);
		ws.onclose = () => setWsConnected(false);
		ws.onmessage = (ev) => {
			try {
				const msg = JSON.parse(String(ev.data)) as {
					type: string;
					payload?: Record<string, unknown>;
				};
				if (msg.type === "presence.state" && Array.isArray(msg.payload?.members)) {
					setPresence(msg.payload.members as PresenceMember[]);
				} else if (msg.type === "presence.joined" && msg.payload) {
					const m = msg.payload as unknown as PresenceMember;
					setPresence((prev) =>
						prev.some((x) => x.connectionId === m.connectionId)
							? prev
							: [...prev, m],
					);
				} else if (msg.type === "presence.left" && msg.payload) {
					const id = String(msg.payload.connectionId ?? "");
					setPresence((prev) => prev.filter((x) => x.connectionId !== id));
				} else if (msg.type === "document.status" && msg.payload) {
					const docId = String(msg.payload.documentId ?? "");
					const status = msg.payload.status as DocumentItem["status"];
					setDocs((prev) =>
						prev.map((d) => (d.id === docId ? { ...d, status } : d)),
					);
					if (status === "ready" || status === "failed") {
						void loadDocs().catch(() => {});
					}
				}
			} catch {
				// ignore malformed frame
			}
		};

		return () => {
			ws.close();
		};
	}, [auth?.accessToken, activeWorkspace, loadDocs]);

	if (!auth) {
		return <AuthView api={api} onAuthenticated={handleAuthChange} />;
	}

	const openModal = (kind: "org" | "workspace" | "paste") => {
		setModalTitle("");
		setModalSlug("");
		setModalContent("");
		setModalErr(null);
		setModal(kind);
	};

	const submitModal = async (e: FormEvent) => {
		e.preventDefault();
		setModalErr(null);
		try {
			if (modal === "org") {
				const created = await api.createOrg(
					modalTitle.trim(),
					modalSlug.trim(),
				);
				setOrgs((prev) => [...prev, created]);
				setActiveOrg(created);
			} else if (modal === "workspace" && activeOrg) {
				const created = await api.createWorkspace(
					activeOrg.id,
					modalTitle.trim(),
				);
				setWorkspaces((prev) => [...prev, created]);
				setActiveWorkspace(created);
			} else if (modal === "paste" && activeWorkspace) {
				await api.createDocument(activeWorkspace.id, {
					title: modalTitle.trim(),
					content: modalContent,
					mimeType: "text/markdown",
				});
				await loadDocs();
			}
			setModal(null);
		} catch (err) {
			setModalErr(err instanceof Error ? err.message : "Action failed");
		}
	};

	const handleSelectNav = (nav: NavSection) => {
		setActiveNav(nav);
		setSidebarOpen(false);
		if (nav === "Hybrid Search") {
			setTimeout(() => searchInputRef.current?.focus(), 40);
		} else if (nav === "AI Chat") {
			setTimeout(() => promptInputRef.current?.focus(), 40);
		}
	};

	const isWorkspaceView =
		activeNav === "Documents" ||
		activeNav === "AI Chat" ||
		activeNav === "Hybrid Search";

	return (
		<div className="app">
			<Sidebar
				open={sidebarOpen}
				orgs={orgs}
				activeOrg={activeOrg}
				onSelectOrg={(o) => {
					setActiveOrg(o);
					setActiveNav("Documents");
				}}
				onOpenCreateOrg={() => openModal("org")}
				workspaces={workspaces}
				activeWorkspace={activeWorkspace}
				onSelectWorkspace={(ws) => {
					setActiveWorkspace(ws);
					setActiveNav("Documents");
					setSidebarOpen(false);
				}}
				onOpenCreateWorkspace={() => openModal("workspace")}
				activeNav={activeNav}
				onSelectNav={handleSelectNav}
				docCount={docs.length}
				presence={presence}
				wsConnected={wsConnected}
				user={auth.user}
				theme={theme}
				onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
				onLogout={() => void api.logout()}
			/>

			<div className="main">
				<header className="topbar">
					<button
						type="button"
						className="icon-btn menu-toggle"
						aria-label="Open sidebar"
						onClick={() => setSidebarOpen((v) => !v)}
					>
						<Icons.Menu />
					</button>
					<div className="crumbs">
						<span>{activeOrg?.name ?? "Recall"}</span>
						<span>/</span>
						<b>
							{isWorkspaceView
								? (activeWorkspace?.name ?? "Workspace")
								: activeNav}
						</b>
					</div>
					<div className="spacer" />
					<a
						className="btn hide-sm"
						href="/docs"
						target="_blank"
						rel="noreferrer"
					>
						API Docs
					</a>
					{activeWorkspace && (
						<button
							type="button"
							className="btn primary"
							onClick={() => openModal("paste")}
						>
							<Icons.Upload />
							Add Doc
						</button>
					)}
				</header>

				{isWorkspaceView ? (
					<div className="split">
						<DocumentsPane
							api={api}
							workspaceId={activeWorkspace?.id ?? null}
							docs={docs}
							onDocsChanged={() => void loadDocs()}
							onOpenPasteModal={() => openModal("paste")}
							searchInputRef={searchInputRef}
						/>
						<ChatPane
							api={api}
							workspaceId={activeWorkspace?.id ?? null}
							workspaceName={activeWorkspace?.name ?? ""}
							readyDocCount={docs.filter((d) => d.status === "ready").length}
							usage={usage}
							user={auth.user}
							onUsageRefresh={() => {
								if (activeOrg) {
									void api.getUsage(activeOrg.id).then(setUsage).catch(() => {});
								}
							}}
							promptInputRef={promptInputRef}
						/>
					</div>
				) : activeNav === "API Keys" && activeOrg ? (
					<ApiKeysPanel api={api} orgId={activeOrg.id} />
				) : activeNav === "Webhooks" && activeOrg ? (
					<WebhooksPanel api={api} orgId={activeOrg.id} />
				) : (
					<UsagePanel api={api} usage={usage} />
				)}
			</div>

			{modal && (
				<div
					className="modal-backdrop"
					onClick={() => setModal(null)}
					onKeyDown={(e) => e.key === "Escape" && setModal(null)}
				>
					<form
						className="modal"
						onClick={(e) => e.stopPropagation()}
						onSubmit={submitModal}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
							}}
						>
							<h3 style={{ margin: 0, fontSize: 16 }}>
								{modal === "org"
									? "Create organization"
									: modal === "workspace"
										? "Create workspace"
										: "Add knowledge document"}
							</h3>
							<button
								type="button"
								className="icon-btn"
								onClick={() => setModal(null)}
							>
								<Icons.Close />
							</button>
						</div>

						{modalErr && <div className="alert err">{modalErr}</div>}

						<div className="field">
							<label htmlFor="m-title">
								{modal === "paste" ? "Title" : "Name"}
							</label>
							<input
								id="m-title"
								className="input"
								required
								autoFocus
								placeholder={
									modal === "org"
										? "Northwind"
										: modal === "workspace"
											? "Engineering Handbook"
											: "Architecture Notes.md"
								}
								value={modalTitle}
								onChange={(e) => {
									setModalTitle(e.target.value);
									if (modal === "org") {
										setModalSlug(
											e.target.value
												.toLowerCase()
												.replace(/[^a-z0-9]+/g, "-")
												.replace(/^-|-$/g, ""),
										);
									}
								}}
							/>
						</div>

						{modal === "org" && (
							<div className="field">
								<label htmlFor="m-slug">Slug</label>
								<input
									id="m-slug"
									className="input mono"
									required
									value={modalSlug}
									onChange={(e) => setModalSlug(e.target.value.toLowerCase())}
								/>
							</div>
						)}

						{modal === "paste" && (
							<div className="field">
								<label htmlFor="m-content">Content (Markdown / text)</label>
								<textarea
									id="m-content"
									className="input"
									required
									placeholder="Paste documentation, runbooks, meeting notes, or specs to chunk and index..."
									value={modalContent}
									onChange={(e) => setModalContent(e.target.value)}
								/>
							</div>
						)}

						<div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
							<button
								type="button"
								className="btn"
								onClick={() => setModal(null)}
							>
								Cancel
							</button>
							<button type="submit" className="btn primary">
								{modal === "paste" ? "Index document" : "Create"}
							</button>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}
