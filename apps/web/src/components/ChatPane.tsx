import {
	type FormEvent,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	type ApiClient,
	type AuthUser,
	type ChatMessage,
	type CitationItem,
	initials,
	type UsageSummary,
} from "../lib/api";
import { Icons } from "./Icons";

interface Props {
	api: ApiClient;
	workspaceId: string | null;
	workspaceName: string;
	readyDocCount: number;
	usage: UsageSummary | null;
	user: AuthUser;
	onUsageRefresh: () => void;
	promptInputRef: RefObject<HTMLInputElement | null>;
}

export function ChatPane({
	api,
	workspaceId,
	workspaceName,
	readyDocCount,
	usage,
	user,
	onUsageRefresh,
	promptInputRef,
}: Props) {
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [sessionId, setSessionId] = useState<string | undefined>(undefined);
	const [input, setInput] = useState("");
	const [streaming, setStreaming] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [drawerCitations, setDrawerCitations] = useState<CitationItem[] | null>(
		null,
	);
	const [activeCiteIndex, setActiveCiteIndex] = useState<number | null>(null);
	const threadRef = useRef<HTMLDivElement>(null);

	// Reset thread when switching workspaces
	useEffect(() => {
		setMessages([]);
		setSessionId(undefined);
		setDrawerCitations(null);
		setActiveCiteIndex(null);
		setError(null);
	}, [workspaceId]);

	useEffect(() => {
		if (threadRef.current) {
			threadRef.current.scrollTop = threadRef.current.scrollHeight;
		}
	}, [messages]);

	const openDrawer = (citations: CitationItem[], idx: number) => {
		setDrawerCitations(citations);
		setActiveCiteIndex(idx);
	};

	const ask = async (question: string) => {
		const trimmed = question.trim();
		if (!trimmed || !workspaceId || streaming) return;

		setError(null);
		setInput("");
		setStreaming(true);

		const userMsgId = crypto.randomUUID();
		const aiMsgId = crypto.randomUUID();
		const startedAt = performance.now();

		setMessages((prev) => [
			...prev,
			{ id: userMsgId, role: "user", content: trimmed, citations: [] },
			{
				id: aiMsgId,
				role: "assistant",
				content: "",
				citations: [],
				streaming: true,
			},
		]);

		try {
			await api.streamChat(
				workspaceId,
				{ question: trimmed, sessionId },
				{
					onMeta: (meta) => {
						setSessionId(meta.sessionId);
						setMessages((prev) =>
							prev.map((m) =>
								m.id === aiMsgId
									? {
											...m,
											cached: meta.cached,
											citations: meta.citations ?? [],
										}
									: m,
							),
						);
					},
					onToken: (token) => {
						setMessages((prev) =>
							prev.map((m) =>
								m.id === aiMsgId ? { ...m, content: m.content + token } : m,
							),
						);
					},
					onDone: (done) => {
						const latencyMs = Math.round(performance.now() - startedAt);
						setMessages((prev) =>
							prev.map((m) =>
								m.id === aiMsgId
									? {
											...m,
											streaming: false,
											model: done.model,
											cached: done.cached ?? m.cached,
											prompt_tokens: done.usage?.promptTokens,
											completion_tokens: done.usage?.completionTokens,
											latencyMs,
										}
									: m,
							),
						);
					},
				},
			);
			onUsageRefresh();
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Chat request failed";
			setError(msg);
			setMessages((prev) => prev.filter((m) => m.id !== aiMsgId));
		} finally {
			setStreaming(false);
		}
	};

	const handleSubmit = (e: FormEvent) => {
		e.preventDefault();
		void ask(input);
	};

	const usedTokens = usage?.last24Hours.tokens ?? 0;
	const quota = usage?.dailyTokenQuota ?? 100_000;
	const pct = Math.min(100, (usedTokens / Math.max(1, quota)) * 100);

	const renderAnswerWithCitations = (msg: ChatMessage) => {
		const paragraphs = msg.content.split(/\n\n+/);
		return paragraphs.map((p, pIdx) => {
			const parts = p.split(/(\[\d+\])/g);
			return (
				<p key={pIdx}>
					{parts.map((part, i) => {
						const match = /^\[(\d+)\]$/.exec(part);
						if (match) {
							const num = Number(match[1]);
							const isActive =
								drawerCitations === msg.citations && activeCiteIndex === num;
							return (
								<button
									key={i}
									type="button"
									className={`cite ${isActive ? "active" : ""}`}
									onClick={() => openDrawer(msg.citations, num)}
								>
									{num}
								</button>
							);
						}
						return <span key={i}>{part}</span>;
					})}
					{msg.streaming && pIdx === paragraphs.length - 1 && (
						<span className="caret" />
					)}
				</p>
			);
		});
	};

	return (
		<section className="pane chat" aria-labelledby="chatTitle">
			<div className="chat-head">
				<div style={{ display: "flex", flexDirection: "column", lineHeight: 1.3 }}>
					<span className="chat-title" id="chatTitle">
						AI Chat
					</span>
					<span className="model">
						grounded in {readyDocCount} ready{" "}
						{readyDocCount === 1 ? "document" : "documents"} · SSE streaming
					</span>
				</div>
				<div className="meter" aria-label="24h token usage">
					<span className="mono">{(usedTokens / 1000).toFixed(1)}k</span>
					<div className="meter-track" title={`${usedTokens} / ${quota} daily tokens`}>
						<span style={{ width: `${pct}%` }} />
					</div>
					<span className="mono">{(quota / 1000).toFixed(0)}k</span>
				</div>
				{messages.length > 0 && (
					<button
						type="button"
						className="btn"
						onClick={() => {
							setMessages([]);
							setSessionId(undefined);
							setDrawerCitations(null);
						}}
					>
						New chat
					</button>
				)}
			</div>

			<div className="thread" ref={threadRef} aria-live="polite">
				{error && <div className="alert err">{error}</div>}

				{messages.length === 0 ? (
					<div className="empty" style={{ marginTop: 40 }}>
						<div style={{ fontWeight: 500, color: "var(--fg)", marginBottom: 6 }}>
							Ask anything about {workspaceName || "your workspace"}
						</div>
						<div style={{ fontSize: 13 }}>
							Answers stream over Server-Sent Events with inline numbered
							citations and workspace semantic caching.
						</div>
					</div>
				) : (
					messages.map((msg) =>
						msg.role === "user" ? (
							<div key={msg.id} className="msg user">
								<div className="who">{initials(user.name)}</div>
								<div className="msg-body">
									<div className="msg-meta">
										<b>{user.name}</b>
									</div>
									<div className="msg-text">{msg.content}</div>
								</div>
							</div>
						) : (
							<div key={msg.id} className="msg ai">
								<div className="who">R</div>
								<div className="msg-body">
									<div className="msg-meta">
										<b>Recall</b>
										{msg.cached ? (
											<span className="badge hit">
												<Icons.Zap />
												Semantic cache hit
											</span>
										) : (
											!msg.streaming && (
												<span className="badge">Cache miss</span>
											)
										)}
										<span className="mono">
											{msg.streaming
												? "streaming…"
												: `${((msg.prompt_tokens ?? 0) + (msg.completion_tokens ?? 0)).toLocaleString()} tok${msg.latencyMs ? ` · ${msg.latencyMs}ms` : ""}`}
										</span>
									</div>
									<div className="msg-text">
										{msg.content ? (
											renderAnswerWithCitations(msg)
										) : (
											<span className="caret" />
										)}
									</div>
									{!msg.streaming && msg.citations.length > 0 && (
										<div className="sources-row">
											{msg.citations.map((c) => (
												<button
													key={c.chunkId}
													type="button"
													className="src-chip"
													onClick={() => openDrawer(msg.citations, c.index)}
												>
													<span className="n">{c.index}</span>
													<span>{c.documentTitle}</span>
												</button>
											))}
										</div>
									)}
								</div>
							</div>
						),
					)
				)}
			</div>

			<div className="composer">
				{messages.length === 0 && (
					<div className="suggest">
						<button
							type="button"
							onClick={() =>
								void ask("Summarize the key points in these documents")
							}
						>
							Summarize the key points in these documents
						</button>
						<button
							type="button"
							onClick={() =>
								void ask("What architecture or trade-offs are mentioned?")
							}
						>
							What architecture or trade-offs are mentioned?
						</button>
					</div>
				)}
				<form onSubmit={handleSubmit}>
					<input
						ref={promptInputRef}
						value={input}
						disabled={!workspaceId || streaming}
						onChange={(e) => setInput(e.target.value)}
						placeholder={`Ask anything about ${workspaceName || "this workspace"}…`}
						autoComplete="off"
					/>
					<div className="composer-row">
						<span className="scope">
							<Icons.Doc />
							{readyDocCount} ready docs
						</span>
						<span className="hide-sm">Hybrid top-5 · semantic cache on</span>
						<button
							className="send"
							type="submit"
							aria-label="Send"
							disabled={!input.trim() || !workspaceId || streaming}
						>
							<Icons.ArrowUp />
						</button>
					</div>
				</form>
			</div>

			<aside
				className={`drawer ${drawerCitations ? "open" : ""}`}
				aria-hidden={!drawerCitations}
			>
				<div className="drawer-head">
					<div>
						<h3>Sources</h3>
						<span style={{ fontSize: 12, color: "var(--muted)" }}>
							{drawerCitations?.length ?? 0} retrieved chunks · hybrid ranked
						</span>
					</div>
					<button
						type="button"
						className="icon-btn"
						aria-label="Close sources"
						onClick={() => setDrawerCitations(null)}
					>
						<Icons.Close />
					</button>
				</div>
				<div className="drawer-list">
					{(drawerCitations ?? []).map((c) => (
						<article
							key={c.chunkId}
							className={`src ${c.index === activeCiteIndex ? "active" : ""}`}
						>
							<div className="src-top">
								<span className="n">{c.index}</span>
								<b title={c.documentTitle}>{c.documentTitle}</b>
								<span className="rel">{c.score.toFixed(2)}</span>
							</div>
							<blockquote>{c.excerpt}</blockquote>
						</article>
					))}
				</div>
			</aside>
		</section>
	);
}
