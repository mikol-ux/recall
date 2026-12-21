import { type FormEvent, useState } from "react";
import type { ApiClient, StoredAuth } from "../lib/api";

interface Props {
	api: ApiClient;
	onAuthenticated: (auth: StoredAuth) => void;
}

export function AuthView({ api, onAuthenticated }: Props) {
	const [mode, setMode] = useState<"signup" | "login">("signup");
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [orgName, setOrgName] = useState("Acme");
	const [orgSlug, setOrgSlug] = useState("acme");
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	const handleOrgNameChange = (val: string) => {
		setOrgName(val);
		setOrgSlug(
			val
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "")
				.slice(0, 40),
		);
	};

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		setError(null);
		setLoading(true);
		try {
			if (mode === "signup") {
				const res = await api.signup({
					name: name.trim(),
					email: email.trim(),
					password,
					organizationName: orgName.trim(),
					organizationSlug: orgSlug.trim(),
				});
				onAuthenticated({
					accessToken: res.accessToken,
					refreshToken: res.refreshToken,
					user: res.user,
				});
			} else {
				const res = await api.login({ email: email.trim(), password });
				onAuthenticated({
					accessToken: res.accessToken,
					refreshToken: res.refreshToken,
					user: res.user,
				});
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Authentication failed");
		} finally {
			setLoading(false);
		}
	};

	return (
		<div className="auth-wrap">
			<div className="auth-card">
				<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
					<span className="org-logo" style={{ width: 30, height: 30, fontSize: 14 }}>
						R
					</span>
					<div>
						<div style={{ fontWeight: 600, fontSize: 16, letterSpacing: "-0.02em" }}>
							Recall
						</div>
						<div style={{ fontSize: 12, color: "var(--muted)" }}>
							Team knowledge, answered
						</div>
					</div>
				</div>

				{error && <div className="alert err">{error}</div>}

				<form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
					{mode === "signup" && (
						<div className="field">
							<label htmlFor="auth-name">Your name</label>
							<input
								id="auth-name"
								className="input"
								required
								placeholder="Jordan Lee"
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</div>
					)}

					<div className="field">
						<label htmlFor="auth-email">Work email</label>
						<input
							id="auth-email"
							type="email"
							className="input"
							required
							placeholder="jordan@acme.dev"
							value={email}
							onChange={(e) => setEmail(e.target.value)}
						/>
					</div>

					<div className="field">
						<label htmlFor="auth-password">Password</label>
						<input
							id="auth-password"
							type="password"
							className="input"
							required
							minLength={8}
							placeholder="At least 8 characters"
							value={password}
							onChange={(e) => setPassword(e.target.value)}
						/>
					</div>

					{mode === "signup" && (
						<>
							<div className="field">
								<label htmlFor="auth-org">Organization name</label>
								<input
									id="auth-org"
									className="input"
									required
									placeholder="Acme"
									value={orgName}
									onChange={(e) => handleOrgNameChange(e.target.value)}
								/>
							</div>
							<div className="field">
								<label htmlFor="auth-slug">Organization slug</label>
								<input
									id="auth-slug"
									className="input mono"
									required
									pattern="[a-z0-9\-]{3,40}"
									placeholder="acme"
									value={orgSlug}
									onChange={(e) => setOrgSlug(e.target.value.toLowerCase())}
								/>
							</div>
						</>
					)}

					<button
						type="submit"
						className="btn primary"
						disabled={loading}
						style={{ height: 36, justifyContent: "center", marginTop: 4 }}
					>
						{loading
							? "Working..."
							: mode === "signup"
								? "Create workspace"
								: "Sign in"}
					</button>
				</form>

				<div style={{ fontSize: 13, color: "var(--muted)", textAlign: "center" }}>
					{mode === "signup" ? (
						<>
							Already have an account?{" "}
							<button
								type="button"
								style={{ color: "var(--fg)", fontWeight: 500, textDecoration: "underline" }}
								onClick={() => {
									setMode("login");
									setError(null);
								}}
							>
								Sign in
							</button>
						</>
					) : (
						<>
							New to Recall?{" "}
							<button
								type="button"
								style={{ color: "var(--fg)", fontWeight: 500, textDecoration: "underline" }}
								onClick={() => {
									setMode("signup");
									setError(null);
								}}
							>
								Create an account
							</button>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
