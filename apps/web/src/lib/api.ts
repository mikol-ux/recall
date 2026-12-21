export interface AuthUser {
	id: string;
	email: string;
	name: string;
}

export interface Organization {
	id: string;
	name: string;
	slug: string;
	daily_token_quota: number;
	role?: "owner" | "admin" | "member";
	created_at: string;
}

export interface Workspace {
	id: string;
	organization_id: string;
	name: string;
	created_at: string;
}

export interface DocumentItem {
	id: string;
	workspace_id: string;
	title: string;
	status: "pending" | "processing" | "ready" | "failed";
	mime_type: string;
	size_bytes: number;
	error_message?: string | null;
	created_at: string;
	lastupdated: string;
}

export interface SearchChunkResult {
	chunkId: string;
	documentId: string;
	documentTitle: string;
	chunkIndex: number;
	content: string;
	score: number;
}

export interface CitationItem {
	index: number;
	chunkId: string;
	documentId: string;
	documentTitle: string;
	score: number;
	excerpt: string;
}

export interface ChatSession {
	id: string;
	workspace_id: string;
	title: string;
	created_at: string;
}

export interface ChatMessage {
	id: string;
	role: "user" | "assistant";
	content: string;
	citations: CitationItem[];
	model?: string | null;
	prompt_tokens?: number;
	completion_tokens?: number;
	cached?: boolean;
	streaming?: boolean;
	latencyMs?: number;
}

export interface ApiKeyRow {
	id: string;
	name: string;
	key_prefix: string;
	role: "owner" | "admin" | "member";
	last_used_at: string | null;
	revoked_at: string | null;
	created_at: string;
}

export interface WebhookRow {
	id: string;
	url: string;
	events: string[];
	active: boolean;
	created_at: string;
	secret?: string;
}

export interface WebhookDeliveryRow {
	id: string;
	event_type: string;
	status: "pending" | "delivered" | "failed";
	attempts: number;
	response_status: number | null;
	last_error: string | null;
	created_at: string;
}

export interface UsageSummary {
	organizationId: string;
	dailyTokenQuota: number;
	last24Hours: {
		tokens: number;
		costUsd: number;
		requests: number;
	};
}

export interface PresenceMember {
	connectionId: string;
	userId: string;
	userName: string;
	joinedAt: string;
}

export interface StoredAuth {
	accessToken: string;
	refreshToken: string;
	user: AuthUser;
}

const STORAGE_KEY = "recall_auth_v1";

export function loadStoredAuth(): StoredAuth | null {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		return raw ? (JSON.parse(raw) as StoredAuth) : null;
	} catch {
		return null;
	}
}

export function saveStoredAuth(auth: StoredAuth | null) {
	if (!auth) localStorage.removeItem(STORAGE_KEY);
	else localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
}

export class ApiClient {
	private auth: StoredAuth | null;
	private readonly onAuthChange: (auth: StoredAuth | null) => void;

	constructor(
		auth: StoredAuth | null,
		onAuthChange: (auth: StoredAuth | null) => void,
	) {
		this.auth = auth;
		this.onAuthChange = onAuthChange;
	}

	setAuth(auth: StoredAuth | null) {
		this.auth = auth;
	}

	private async request<T>(
		path: string,
		init: RequestInit = {},
		retryAuth = true,
	): Promise<T> {
		const headers = new Headers(init.headers);
		if (this.auth?.accessToken && !headers.has("authorization")) {
			headers.set("authorization", `Bearer ${this.auth.accessToken}`);
		}
		if (
			init.body &&
			typeof init.body === "string" &&
			!headers.has("content-type")
		) {
			headers.set("content-type", "application/json");
		}

		const res = await fetch(path, { ...init, headers });

		if (res.status === 401 && retryAuth && this.auth?.refreshToken) {
			const refreshed = await this.tryRefresh();
			if (refreshed) {
				return this.request<T>(path, init, false);
			}
			this.onAuthChange(null);
		}

		if (res.status === 204) return undefined as T;

		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			const msg =
				(data as { error?: { message?: string } })?.error?.message ??
				`Request failed (${res.status})`;
			throw new Error(msg);
		}
		return data as T;
	}

	private async tryRefresh(): Promise<boolean> {
		if (!this.auth?.refreshToken) return false;
		const res = await fetch("/api/v1/auth/refresh", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ refreshToken: this.auth.refreshToken }),
		});
		if (!res.ok) return false;
		const data = (await res.json()) as {
			accessToken: string;
			refreshToken: string;
		};
		const updated: StoredAuth = {
			...this.auth,
			accessToken: data.accessToken,
			refreshToken: data.refreshToken,
		};
		this.auth = updated;
		this.onAuthChange(updated);
		return true;
	}

	signup(payload: {
		email: string;
		name: string;
		password: string;
		organizationName: string;
		organizationSlug: string;
	}) {
		return this.request<{
			user: AuthUser;
			organization: Organization | null;
			accessToken: string;
			refreshToken: string;
		}>(
			"/api/v1/auth/signup",
			{ method: "POST", body: JSON.stringify(payload) },
			false,
		);
	}

	login(payload: { email: string; password: string }) {
		return this.request<{
			user: AuthUser;
			accessToken: string;
			refreshToken: string;
		}>(
			"/api/v1/auth/login",
			{ method: "POST", body: JSON.stringify(payload) },
			false,
		);
	}

	async logout() {
		if (this.auth?.refreshToken) {
			await fetch("/api/v1/auth/logout", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ refreshToken: this.auth.refreshToken }),
			}).catch(() => {});
		}
		this.onAuthChange(null);
	}

	listOrgs() {
		return this.request<{ items: Organization[] }>("/api/v1/organizations");
	}

	createOrg(name: string, slug: string) {
		return this.request<Organization>("/api/v1/organizations", {
			method: "POST",
			body: JSON.stringify({ name, slug }),
		});
	}

	getUsage(orgId: string) {
		return this.request<UsageSummary>(`/api/v1/organizations/${orgId}/usage`);
	}

	listWorkspaces(orgId: string) {
		return this.request<{ items: Workspace[] }>(
			`/api/v1/organizations/${orgId}/workspaces`,
		);
	}

	createWorkspace(orgId: string, name: string) {
		return this.request<Workspace>(
			`/api/v1/organizations/${orgId}/workspaces`,
			{
				method: "POST",
				body: JSON.stringify({ name }),
			},
		);
	}

	listDocuments(workspaceId: string) {
		return this.request<{ items: DocumentItem[]; nextCursor: string | null }>(
			`/api/v1/workspaces/${workspaceId}/documents?limit=50`,
		);
	}

	createDocument(
		workspaceId: string,
		payload: { title: string; content: string; mimeType?: string },
	) {
		return this.request<DocumentItem>(
			`/api/v1/workspaces/${workspaceId}/documents`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		);
	}

	async uploadFileDocument(workspaceId: string, file: File) {
		const mimeType = file.type || "text/plain";
		const text = await file.text();
		// Use presigned upload URL flow + explicit ingest trigger
		const { document, storageKey } = await this.request<{
			document: DocumentItem;
			uploadUrl: string;
			storageKey: string;
		}>(`/api/v1/workspaces/${workspaceId}/documents/upload-url`, {
			method: "POST",
			body: JSON.stringify({
				title: file.name,
				fileName: file.name,
				mimeType,
			}),
		});

		await this.request(`/api/v1/uploads?key=${encodeURIComponent(storageKey)}`, {
			method: "PUT",
			headers: { "content-type": "text/plain" },
			body: text,
		});

		await this.request(`/api/v1/documents/${document.id}/ingest`, {
			method: "POST",
		});

		return document;
	}

	reingestDocument(documentId: string) {
		return this.request(`/api/v1/documents/${documentId}/ingest`, {
			method: "POST",
		});
	}

	deleteDocument(documentId: string) {
		return this.request<void>(`/api/v1/documents/${documentId}`, {
			method: "DELETE",
		});
	}

	searchDocuments(workspaceId: string, query: string) {
		return this.request<{ query: string; results: SearchChunkResult[] }>(
			`/api/v1/workspaces/${workspaceId}/documents/search?q=${encodeURIComponent(query)}&limit=15`,
		);
	}

	listSessions(workspaceId: string) {
		return this.request<{ items: ChatSession[] }>(
			`/api/v1/workspaces/${workspaceId}/chat/sessions`,
		);
	}

	listMessages(sessionId: string) {
		return this.request<{ items: ChatMessage[] }>(
			`/api/v1/chat/sessions/${sessionId}/messages`,
		);
	}

	async streamChat(
		workspaceId: string,
		payload: { question: string; sessionId?: string },
		callbacks: {
			onMeta: (meta: {
				sessionId: string;
				cached: boolean;
				citations: CitationItem[];
			}) => void;
			onToken: (token: string) => void;
			onDone: (done: {
				sessionId: string;
				model?: string;
				cached?: boolean;
				usage?: { promptTokens: number; completionTokens: number };
			}) => void;
		},
	): Promise<void> {
		const res = await fetch(`/api/v1/workspaces/${workspaceId}/chat`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "text/event-stream",
				...(this.auth?.accessToken
					? { authorization: `Bearer ${this.auth.accessToken}` }
					: {}),
			},
			body: JSON.stringify({ ...payload, stream: true }),
		});

		if (!res.ok || !res.body) {
			const data = await res.json().catch(() => ({}));
			throw new Error(
				(data as { error?: { message?: string } })?.error?.message ??
					`Chat failed (${res.status})`,
			);
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let currentEvent = "message";

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";

			for (const rawLine of lines) {
				const line = rawLine.trim();
				if (!line) continue;
				if (line.startsWith("event:")) {
					currentEvent = line.slice(6).trim();
				} else if (line.startsWith("data:")) {
					const jsonStr = line.slice(5).trim();
					try {
						const parsed = JSON.parse(jsonStr);
						if (currentEvent === "meta") callbacks.onMeta(parsed);
						else if (currentEvent === "token" && parsed.token)
							callbacks.onToken(parsed.token);
						else if (currentEvent === "done") callbacks.onDone(parsed);
					} catch {
						// ignore partial frame
					}
				}
			}
		}
	}

	listApiKeys(orgId: string) {
		return this.request<{ items: ApiKeyRow[] }>(
			`/api/v1/organizations/${orgId}/api-keys`,
		);
	}

	createApiKey(orgId: string, name: string, role: "owner" | "admin" | "member") {
		return this.request<ApiKeyRow & { apiKey: string }>(
			`/api/v1/organizations/${orgId}/api-keys`,
			{ method: "POST", body: JSON.stringify({ name, role }) },
		);
	}

	revokeApiKey(orgId: string, keyId: string) {
		return this.request<void>(
			`/api/v1/organizations/${orgId}/api-keys/${keyId}`,
			{ method: "DELETE" },
		);
	}

	listWebhooks(orgId: string) {
		return this.request<{ items: WebhookRow[] }>(
			`/api/v1/organizations/${orgId}/webhooks`,
		);
	}

	createWebhook(orgId: string, url: string, events: string[]) {
		return this.request<WebhookRow>(`/api/v1/organizations/${orgId}/webhooks`, {
			method: "POST",
			body: JSON.stringify({ url, events }),
		});
	}

	deleteWebhook(orgId: string, webhookId: string) {
		return this.request<void>(
			`/api/v1/organizations/${orgId}/webhooks/${webhookId}`,
			{ method: "DELETE" },
		);
	}

	listWebhookDeliveries(orgId: string, webhookId: string) {
		return this.request<{ items: WebhookDeliveryRow[] }>(
			`/api/v1/organizations/${orgId}/webhooks/${webhookId}/deliveries`,
		);
	}

	getHealth() {
		return this.request<{ status: string; instance: string }>("/health");
	}

	getReady() {
		return this.request<{
			status: string;
			instance: string;
			llmCircuit: string;
		}>("/ready");
	}
}

export function formatBytes(bytes: number): string {
	if (!bytes) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function timeAgo(iso: string): string {
	const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
	if (diffSec < 60) return "Just now";
	if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
	if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
	return `${Math.floor(diffSec / 86400)}d ago`;
}

export function initials(name: string): string {
	return name
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.map((p) => p[0]?.toUpperCase() ?? "")
		.join("") || "?";
}
