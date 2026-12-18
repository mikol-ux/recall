import http from "k6/http";
import { check, sleep } from "k6";

/**
 * Read-heavy load test verifying p95 latency on cached org/workspace reads
 * and keyset-paginated document listing.
 *
 * Run:
 *   k6 run -e BASE_URL=http://localhost:8080 -e API_KEY=rc_live_... -e ORG_ID=... -e WS_ID=... load-tests/read-heavy.js
 */
export const options = {
	stages: [
		{ duration: "15s", target: 20 },
		{ duration: "45s", target: 100 },
		{ duration: "15s", target: 0 },
	],
	thresholds: {
		http_req_duration: ["p(95)<50"],
		http_req_failed: ["rate<0.01"],
	},
};

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const HEADERS = __ENV.API_KEY
	? { "X-API-Key": __ENV.API_KEY }
	: { Authorization: `Bearer ${__ENV.TOKEN || ""}` };

export default function () {
	const health = http.get(`${BASE_URL}/health`);
	check(health, { "health 200": (r) => r.status === 200 });

	if (__ENV.ORG_ID) {
		const org = http.get(`${BASE_URL}/api/v1/organizations/${__ENV.ORG_ID}`, {
			headers: HEADERS,
		});
		check(org, { "org 200": (r) => r.status === 200 });
	}

	if (__ENV.WS_ID) {
		const docs = http.get(
			`${BASE_URL}/api/v1/workspaces/${__ENV.WS_ID}/documents?limit=20`,
			{ headers: HEADERS },
		);
		check(docs, { "docs 200": (r) => r.status === 200 });
	}

	sleep(0.2);
}
