import { type FormEvent, useCallback, useEffect, useState } from "react";
import {
	type ApiClient,
	type ApiKeyRow,
	timeAgo,
	type UsageSummary,
	type WebhookDeliveryRow,
	type WebhookRow,
} from "../lib/api";
import { Icons } from "./Icons";

export function ApiKeysPanel({
	api,
	orgId,
}: {
	api: ApiClient;
	orgId: string;
}) {
	const [keys, setKeys] = useState<ApiKeyRow[]>([]);
	const [name, setName] = useState("");
	const [role, setRole] = useState<"member" | "admin">("member");
	const [newSecret, setNewSecret] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await api.listApiKeys(orgId);
			setKeys(res.items);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load API keys");
		}
	}, [api, orgId]);

	useEffect(() => {
		void load();
	}, [load]);

	const create = async (e: FormEvent) => {
		e.preventDefault();
		if (!name.trim()) return;
		setError(null);
		try {
			const created = await api.createApiKey(orgId, name.trim(), role);
			setNewSecret(created.apiKey);
			setName("");
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not create API key");
		}
	};

	const revoke = async (keyId: string) => {
		try {
			await api.revokeApiKey(orgId, keyId);
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not revoke API key");
		}
	};

	return (
		<div className="panel-page">
			<div>
				<h1 style={{ margin: 0, fontSize: 18 }}>API Keys</h1>
				<p className="sub">
					Scoped organization credentials sent via{" "}
					<span className="mono">X-API-Key</span>. Stored hashed (SHA-256).
				</p>
			</div>

			{error && <div className="alert err">{error}</div>}
			{newSecret && (
				<div className="alert ok">
					<b>Copy your new API key now (shown once):</b>{" "}
					<span className="mono" style={{ wordBreak: "break-all" }}>
						{newSecret}
					</span>
				</div>
			)}

			<form
				onSubmit={create}
				style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}
			>
				<input
					className="input"
					style={{ flex: 1, minWidth: 200 }}
					placeholder="Key name (e.g. CI Pipeline)"
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<select
					className="input"
					value={role}
					onChange={(e) => setRole(e.target.value as "member" | "admin")}
				>
					<option value="member">member</option>
					<option value="admin">admin</option>
				</select>
				<button type="submit" className="btn primary" style={{ height: 36 }}>
					<Icons.Plus />
					Generate key
				</button>
			</form>

			<table>
				<thead>
					<tr>
						<th>Name</th>
						<th>Prefix</th>
						<th>Role</th>
						<th>Status</th>
						<th>Created</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{keys.length === 0 ? (
						<tr>
							<td colSpan={6} className="empty">
								No API keys yet.
							</td>
						</tr>
					) : (
						keys.map((k) => (
							<tr key={k.id}>
								<td style={{ fontWeight: 500 }}>{k.name}</td>
								<td className="mono">{k.key_prefix}…</td>
								<td>{k.role}</td>
								<td>
									<span className={`pill ${k.revoked_at ? "failed" : "ready"}`}>
										<i />
										{k.revoked_at ? "Revoked" : "Active"}
									</span>
								</td>
								<td style={{ color: "var(--muted)" }}>
									{timeAgo(k.created_at)}
								</td>
								<td style={{ textAlign: "right" }}>
									{!k.revoked_at && (
										<button
											type="button"
											className="btn danger"
											onClick={() => void revoke(k.id)}
										>
											Revoke
										</button>
									)}
								</td>
							</tr>
						))
					)}
				</tbody>
			</table>
		</div>
	);
}

export function WebhooksPanel({
	api,
	orgId,
}: {
	api: ApiClient;
	orgId: string;
}) {
	const [hooks, setHooks] = useState<WebhookRow[]>([]);
	const [url, setUrl] = useState("");
	const [createdSecret, setCreatedSecret] = useState<string | null>(null);
	const [selectedHookId, setSelectedHookId] = useState<string | null>(null);
	const [deliveries, setDeliveries] = useState<WebhookDeliveryRow[]>([]);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await api.listWebhooks(orgId);
			setHooks(res.items);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load webhooks");
		}
	}, [api, orgId]);

	useEffect(() => {
		void load();
	}, [load]);

	const loadDeliveries = async (hookId: string) => {
		setSelectedHookId(hookId);
		try {
			const res = await api.listWebhookDeliveries(orgId, hookId);
			setDeliveries(res.items);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load deliveries");
		}
	};

	const create = async (e: FormEvent) => {
		e.preventDefault();
		if (!url.trim()) return;
		setError(null);
		try {
			const hook = await api.createWebhook(orgId, url.trim(), [
				"document.processed",
				"document.failed",
			]);
			setCreatedSecret(hook.secret ?? null);
			setUrl("");
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not create webhook");
		}
	};

	const remove = async (id: string) => {
		try {
			await api.deleteWebhook(orgId, id);
			if (selectedHookId === id) setSelectedHookId(null);
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not delete webhook");
		}
	};

	return (
		<div className="panel-page">
			<div>
				<h1 style={{ margin: 0, fontSize: 18 }}>Webhooks</h1>
				<p className="sub">
					HMAC-SHA256 signed event deliveries (<span className="mono">X-Recall-Signature</span>)
					with exponential-backoff retries.
				</p>
			</div>

			{error && <div className="alert err">{error}</div>}
			{createdSecret && (
				<div className="alert ok">
					<b>Webhook signing secret (shown once):</b>{" "}
					<span className="mono">{createdSecret}</span>
				</div>
			)}

			<form onSubmit={create} style={{ display: "flex", gap: 8 }}>
				<input
					type="url"
					className="input"
					style={{ flex: 1 }}
					placeholder="https://your-app.example/webhooks/recall"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
				/>
				<button type="submit" className="btn primary" style={{ height: 36 }}>
					<Icons.Plus />
					Add endpoint
				</button>
			</form>

			<table>
				<thead>
					<tr>
						<th>Endpoint URL</th>
						<th>Events</th>
						<th>Created</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{hooks.length === 0 ? (
						<tr>
							<td colSpan={4} className="empty">
								No webhooks registered yet.
							</td>
						</tr>
					) : (
						hooks.map((h) => (
							<tr key={h.id}>
								<td className="mono" style={{ fontSize: 12 }}>
									{h.url}
								</td>
								<td>{h.events.join(", ")}</td>
								<td style={{ color: "var(--muted)" }}>{timeAgo(h.created_at)}</td>
								<td style={{ textAlign: "right", display: "flex", gap: 6, justifyContent: "flex-end" }}>
									<button
										type="button"
										className="btn"
										onClick={() => void loadDeliveries(h.id)}
									>
										Deliveries
									</button>
									<button
										type="button"
										className="btn danger"
										onClick={() => void remove(h.id)}
									>
										Delete
									</button>
								</td>
							</tr>
						))
					)}
				</tbody>
			</table>

			{selectedHookId && (
				<div>
					<h2 style={{ fontSize: 15, margin: "8px 0" }}>Delivery log</h2>
					<table>
						<thead>
							<tr>
								<th>Event</th>
								<th>Status</th>
								<th>Attempts</th>
								<th>HTTP</th>
								<th>Time</th>
							</tr>
						</thead>
						<tbody>
							{deliveries.length === 0 ? (
								<tr>
									<td colSpan={5} className="empty">
										No deliveries recorded yet.
									</td>
								</tr>
							) : (
								deliveries.map((d) => (
									<tr key={d.id}>
										<td className="mono">{d.event_type}</td>
										<td>
											<span
												className={`pill ${d.status === "delivered" ? "ready" : d.status === "failed" ? "failed" : "pending"}`}
											>
												<i />
												{d.status}
											</span>
										</td>
										<td className="mono">{d.attempts}</td>
										<td className="mono">
											{d.response_status ?? d.last_error ?? "—"}
										</td>
										<td style={{ color: "var(--muted)" }}>
											{timeAgo(d.created_at)}
										</td>
									</tr>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

export function UsagePanel({
	api,
	usage,
}: {
	api: ApiClient;
	usage: UsageSummary | null;
}) {
	const [health, setHealth] = useState<{
		status: string;
		instance: string;
		llmCircuit: string;
	} | null>(null);

	useEffect(() => {
		void api.getReady().then(setHealth).catch(() => {});
	}, [api]);

	const tokens = usage?.last24Hours.tokens ?? 0;
	const quota = usage?.dailyTokenQuota ?? 100_000;

	return (
		<div className="panel-page">
			<div>
				<h1 style={{ margin: 0, fontSize: 18 }}>Usage & System Health</h1>
				<p className="sub">
					24-hour per-tenant token consumption, cost tracking, and API readiness.
				</p>
			</div>

			<div className="card-grid">
				<div className="stat-card">
					<div className="label">Tokens (24h)</div>
					<div className="val mono">{tokens.toLocaleString()}</div>
				</div>
				<div className="stat-card">
					<div className="label">Daily Quota</div>
					<div className="val mono">{quota.toLocaleString()}</div>
				</div>
				<div className="stat-card">
					<div className="label">RAG Requests (24h)</div>
					<div className="val mono">
						{(usage?.last24Hours.requests ?? 0).toLocaleString()}
					</div>
				</div>
				<div className="stat-card">
					<div className="label">Estimated Cost (24h)</div>
					<div className="val mono">
						${(usage?.last24Hours.costUsd ?? 0).toFixed(4)}
					</div>
				</div>
			</div>

			<div className="stat-card" style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
				<div>
					<div className="label">API Instance</div>
					<div className="mono" style={{ fontWeight: 500 }}>
						{health?.instance ?? "—"}
					</div>
				</div>
				<div>
					<div className="label">Readiness</div>
					<span className={`pill ${health?.status === "ready" ? "ready" : "pending"}`}>
						<i />
						{health?.status ?? "checking…"}
					</span>
				</div>
				<div>
					<div className="label">LLM Circuit Breaker</div>
					<span className="pill ready">
						<i />
						{health?.llmCircuit ?? "closed"}
					</span>
				</div>
				<div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
					<a className="btn" href="/docs" target="_blank" rel="noreferrer">
						OpenAPI Docs
					</a>
					<a className="btn" href="/metrics" target="_blank" rel="noreferrer">
						Prometheus /metrics
					</a>
				</div>
			</div>
		</div>
	);
}
