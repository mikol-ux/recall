import { useState } from "react";
import {
	type AuthUser,
	initials,
	type Organization,
	type PresenceMember,
	type Workspace,
} from "../lib/api";
import { Icons } from "./Icons";

export type NavSection =
	| "Documents"
	| "AI Chat"
	| "Hybrid Search"
	| "API Keys"
	| "Webhooks"
	| "Usage";

const WS_COLORS = ["var(--accent)", "var(--ok)", "var(--warn)", "var(--muted)"];

interface Props {
	open: boolean;
	orgs: Organization[];
	activeOrg: Organization | null;
	onSelectOrg: (org: Organization) => void;
	onOpenCreateOrg: () => void;
	workspaces: Workspace[];
	activeWorkspace: Workspace | null;
	onSelectWorkspace: (ws: Workspace) => void;
	onOpenCreateWorkspace: () => void;
	activeNav: NavSection;
	onSelectNav: (nav: NavSection) => void;
	docCount: number;
	presence: PresenceMember[];
	wsConnected: boolean;
	user: AuthUser;
	theme: "dark" | "light";
	onToggleTheme: () => void;
	onLogout: () => void;
}

export function Sidebar(props: Props) {
	const [orgMenuOpen, setOrgMenuOpen] = useState(false);

	const uniquePresence = Array.from(
		new Map(props.presence.map((m) => [m.userId, m])).values(),
	);

	return (
		<aside
			className={`sidebar ${props.open ? "open" : ""}`}
			aria-label="Primary"
		>
			<div className="org">
				<button
					type="button"
					className="org-btn"
					aria-haspopup="menu"
					aria-expanded={orgMenuOpen}
					onClick={() => setOrgMenuOpen((v) => !v)}
				>
					<span className="org-logo">
						{props.activeOrg?.name?.[0] ?? "R"}
					</span>
					<span
						style={{
							display: "flex",
							flexDirection: "column",
							flex: 1,
							minWidth: 0,
						}}
					>
						<span className="org-name">
							{props.activeOrg?.name ?? "Select org"}
						</span>
						<span className="org-plan">
							{props.activeOrg?.slug ?? "multi-tenant"} ·{" "}
							{props.activeOrg?.role ?? "member"}
						</span>
					</span>
					<span style={{ color: "var(--muted)" }}>
						<Icons.ChevronsUpDown />
					</span>
				</button>

				{orgMenuOpen && (
					<div className="menu" role="menu">
						{props.orgs.map((org) => (
							<button
								key={org.id}
								type="button"
								role="menuitem"
								onClick={() => {
									props.onSelectOrg(org);
									setOrgMenuOpen(false);
								}}
							>
								<span className="org-logo">{org.name[0]}</span>
								<span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
									{org.name}
								</span>
							</button>
						))}
						<div className="sep" />
						<button
							type="button"
							role="menuitem"
							style={{ color: "var(--muted)" }}
							onClick={() => {
								setOrgMenuOpen(false);
								props.onOpenCreateOrg();
							}}
						>
							<Icons.Plus />
							Create organization
						</button>
					</div>
				)}
			</div>

			<div className="side-scroll">
				<nav className="nav" aria-label="Product">
					{(
						[
							["Documents", Icons.Doc, props.docCount],
							["AI Chat", Icons.Chat, null],
							["Hybrid Search", Icons.Search, null],
							["API Keys", Icons.Key, null],
							["Webhooks", Icons.Webhook, null],
							["Usage", Icons.Usage, null],
						] as const
					).map(([label, Icon, count]) => (
						<button
							key={label}
							type="button"
							aria-current={props.activeNav === label ? "page" : undefined}
							onClick={() => props.onSelectNav(label)}
						>
							<Icon />
							{label}
							{count !== null && <span className="count">{count}</span>}
						</button>
					))}
				</nav>

				<div>
					<div className="group-label">
						Workspaces
						<button
							type="button"
							className="icon-btn"
							style={{ width: 20, height: 20 }}
							aria-label="New workspace"
							onClick={props.onOpenCreateWorkspace}
						>
							<Icons.Plus />
						</button>
					</div>
					<div className="nav">
						{props.workspaces.length === 0 ? (
							<div style={{ fontSize: 12, color: "var(--muted)", padding: "4px 8px" }}>
								No workspaces yet
							</div>
						) : (
							props.workspaces.map((ws, i) => (
								<button
									key={ws.id}
									type="button"
									aria-current={
										props.activeWorkspace?.id === ws.id ? "page" : undefined
									}
									onClick={() => props.onSelectWorkspace(ws)}
								>
									<i
										className="ws-dot"
										style={{ background: WS_COLORS[i % WS_COLORS.length] }}
									/>
									<span
										style={{
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{ws.name}
									</span>
								</button>
							))
						)}
					</div>
				</div>

				<div>
					<div className="group-label">
						Online now
						<span
							style={{
								width: 7,
								height: 7,
								borderRadius: "50%",
								background: props.wsConnected ? "var(--ok)" : "var(--faint)",
							}}
							title={props.wsConnected ? "WebSocket connected" : "Disconnected"}
						/>
					</div>
					<div className="presence" role="list" aria-label="Online teammates">
						{uniquePresence.slice(0, 5).map((m, idx) => (
							<span
								key={m.connectionId}
								className="avatar"
								role="listitem"
								title={`${m.userName} — online`}
								style={
									idx === 0
										? { background: "var(--accent)", color: "var(--accent-fg)" }
										: undefined
								}
							>
								{initials(m.userName)}
								<i className="on" />
							</span>
						))}
						{uniquePresence.length === 0 && (
							<span style={{ fontSize: 12, color: "var(--muted)" }}>
								Connecting...
							</span>
						)}
					</div>
					{uniquePresence.length > 0 && (
						<p className="presence-note">
							<b style={{ color: "var(--fg)", fontWeight: 500 }}>
								{uniquePresence.length}
							</b>{" "}
							{uniquePresence.length === 1 ? "member" : "members"} live in
							workspace
						</p>
					)}
				</div>
			</div>

			<div className="side-foot">
				<span
					className="avatar"
					style={{
						margin: 0,
						borderColor: "var(--panel)",
						background: "var(--fg)",
						color: "var(--bg)",
					}}
				>
					{initials(props.user.name)}
				</span>
				<span
					style={{
						flex: 1,
						minWidth: 0,
						display: "flex",
						flexDirection: "column",
						lineHeight: 1.25,
					}}
				>
					<span
						style={{
							fontWeight: 500,
							fontSize: 13,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{props.user.name}
					</span>
					<span
						style={{
							fontSize: 11,
							color: "var(--muted)",
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{props.user.email}
					</span>
				</span>
				<button
					type="button"
					className="icon-btn"
					aria-label="Toggle color theme"
					title="Toggle theme"
					onClick={props.onToggleTheme}
				>
					{props.theme === "dark" ? <Icons.Sun /> : <Icons.Moon />}
				</button>
				<button
					type="button"
					className="icon-btn"
					aria-label="Sign out"
					title="Sign out"
					onClick={props.onLogout}
				>
					<Icons.LogOut />
				</button>
			</div>
		</aside>
	);
}
