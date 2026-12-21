import { type RefObject, useEffect, useRef, useState } from "react";
import {
	type ApiClient,
	type DocumentItem,
	formatBytes,
	type SearchChunkResult,
	timeAgo,
} from "../lib/api";
import { Icons } from "./Icons";

interface Props {
	api: ApiClient;
	workspaceId: string | null;
	docs: DocumentItem[];
	onDocsChanged: () => void;
	onOpenPasteModal: () => void;
	searchInputRef: RefObject<HTMLInputElement | null>;
}

function fileExt(title: string, mime: string): string {
	const parts = title.split(".");
	if (parts.length > 1) return parts.at(-1)!.slice(0, 4).toUpperCase();
	if (mime.includes("markdown")) return "MD";
	if (mime.includes("pdf")) return "PDF";
	if (mime.includes("csv")) return "CSV";
	return "TXT";
}

export function DocumentsPane({
	api,
	workspaceId,
	docs,
	onDocsChanged,
	onOpenPasteModal,
	searchInputRef,
}: Props) {
	const [dragOver, setDragOver] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [searchResults, setSearchResults] = useState<SearchChunkResult[] | null>(
		null,
	);
	const [searching, setSearching] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const trimmed = query.trim();
		if (!trimmed || !workspaceId) {
			setSearchResults(null);
			return;
		}
		const timer = setTimeout(async () => {
			setSearching(true);
			try {
				const res = await api.searchDocuments(workspaceId, trimmed);
				setSearchResults(res.results);
			} catch (err) {
				setError(err instanceof Error ? err.message : "Search failed");
			} finally {
				setSearching(false);
			}
		}, 240);
		return () => clearTimeout(timer);
	}, [api, query, workspaceId]);

	const handleFiles = async (files: FileList | null) => {
		if (!files || files.length === 0 || !workspaceId) return;
		setError(null);
		setUploading(true);
		try {
			for (const f of Array.from(files)) {
				await api.uploadFileDocument(workspaceId, f);
			}
			onDocsChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Upload failed");
		} finally {
			setUploading(false);
		}
	};

	const handleRetry = async (docId: string) => {
		try {
			await api.reingestDocument(docId);
			onDocsChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Retry failed");
		}
	};

	const handleDelete = async (docId: string) => {
		try {
			await api.deleteDocument(docId);
			onDocsChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Delete failed");
		}
	};

	const readyCount = docs.filter((d) => d.status === "ready").length;
	const queueCount = docs.filter(
		(d) => d.status === "pending" || d.status === "processing",
	).length;
	const failedCount = docs.filter((d) => d.status === "failed").length;

	return (
		<section className="pane docs" aria-labelledby="docsTitle">
			<div className="pane-head">
				<div>
					<h1 id="docsTitle">Documents</h1>
					<p className="sub">
						Indexed with Postgres tsvector + vector embeddings · live WebSocket status
					</p>
				</div>
				<button type="button" className="btn" onClick={onOpenPasteModal}>
					<Icons.Plus />
					New note
				</button>
			</div>

			<div className="docs-body">
				{error && <div className="alert err">{error}</div>}

				<div
					className={`drop ${dragOver ? "over" : ""}`}
					role="button"
					tabIndex={0}
					aria-label="Upload documents"
					onClick={() => fileInputRef.current?.click()}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							fileInputRef.current?.click();
						}
					}}
					onDragOver={(e) => {
						e.preventDefault();
						setDragOver(true);
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={(e) => {
						e.preventDefault();
						setDragOver(false);
						void handleFiles(e.dataTransfer.files);
					}}
				>
					<div className="drop-icon">
						<Icons.Upload />
					</div>
					<div>
						<strong>
							{uploading ? "Uploading & queuing..." : "Drop files to index"}
						</strong>
						<p>
							or click to browse — chunked, embedded, and searchable in seconds
						</p>
					</div>
					<div className="types">
						<span className="tag">MD</span>
						<span className="tag">TXT</span>
						<span className="tag">CSV</span>
						<span className="tag">JSON</span>
					</div>
					<input
						ref={fileInputRef}
						type="file"
						multiple
						hidden
						accept=".md,.txt,.csv,.json,.log,.ts,.js,.py"
						onChange={(e) => {
							void handleFiles(e.target.files);
							e.target.value = "";
						}}
					/>
				</div>

				<div className="search" role="search">
					<Icons.Search />
					<input
						ref={searchInputRef}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Hybrid search by keyword or meaning across ready chunks…"
						autoComplete="off"
					/>
					{query && (
						<button
							type="button"
							className="icon-btn"
							aria-label="Clear search"
							onClick={() => setQuery("")}
						>
							<Icons.Close />
						</button>
					)}
					<span className="tag">{searching ? "…" : "Hybrid"}</span>
				</div>

				<div className="stats">
					<span>
						<b>{docs.length}</b> documents
					</span>
					<span>
						<b>{readyCount}</b> ready
					</span>
					<span>
						<b>{queueCount}</b> in queue
					</span>
					{failedCount > 0 && (
						<span style={{ color: "var(--bad)" }}>
							<b style={{ color: "var(--bad)" }}>{failedCount}</b> failed
						</span>
					)}
				</div>

				{searchResults !== null ? (
					<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
						{searchResults.length === 0 ? (
							<div className="empty">No matching passages for “{query}”</div>
						) : (
							searchResults.map((hit) => (
								<div key={hit.chunkId} className="search-hit">
									<div
										style={{
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											gap: 8,
										}}
									>
										<strong style={{ fontSize: 13 }}>{hit.documentTitle}</strong>
										<span className="score">
											score {hit.score.toFixed(2)} · chunk #{hit.chunkIndex}
										</span>
									</div>
									<p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
										{hit.content.slice(0, 280)}
										{hit.content.length > 280 ? "…" : ""}
									</p>
								</div>
							))
						)}
					</div>
				) : (
					<div style={{ overflowX: "auto" }}>
						<table>
							<thead>
								<tr>
									<th>Name</th>
									<th>Status</th>
									<th className="col-opt">Size</th>
									<th className="col-opt">Added</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{docs.length === 0 ? (
									<tr>
										<td colSpan={5} className="empty">
											No documents yet — drop a file above or click{" "}
											<b>New note</b> to index your first knowledge doc.
										</td>
									</tr>
								) : (
									docs.map((d) => (
										<tr key={d.id}>
											<td className="td-name">
												<div className="doc-name">
													<span className="ft">
														{fileExt(d.title, d.mime_type)}
													</span>
													<span title={d.title}>{d.title}</span>
												</div>
											</td>
											<td>
												<span className={`pill ${d.status}`}>
													<i />
													{d.status[0]!.toUpperCase() + d.status.slice(1)}
												</span>
												{d.status === "failed" && (
													<button
														type="button"
														className="retry"
														title={d.error_message ?? "Retry ingestion"}
														onClick={() => void handleRetry(d.id)}
													>
														Retry
													</button>
												)}
											</td>
											<td className="num col-opt">{formatBytes(d.size_bytes)}</td>
											<td className="col-opt" style={{ color: "var(--muted)" }}>
												{timeAgo(d.created_at)}
											</td>
											<td style={{ textAlign: "right" }}>
												<button
													type="button"
													className="icon-btn"
													title="Delete document"
													onClick={() => void handleDelete(d.id)}
												>
													<Icons.Trash />
												</button>
											</td>
										</tr>
									))
								)}
							</tbody>
						</table>
					</div>
				)}
			</div>
		</section>
	);
}
