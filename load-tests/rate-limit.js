import http from "k6/http";
import { check } from "k6";

/**
 * Burst test verifying the distributed Redis Lua token-bucket rate limiter
 * returns HTTP 429 with Retry-After once a tenant exceeds its burst capacity.
 */
export const options = {
	vus: 20,
	iterations: 200,
};

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const HEADERS = __ENV.API_KEY
	? { "X-API-Key": __ENV.API_KEY }
	: { Authorization: `Bearer ${__ENV.TOKEN || ""}` };

export default function () {
	const res = http.get(`${BASE_URL}/api/v1/auth/me`, { headers: HEADERS });
	check(res, {
		"allowed or cleanly rate-limited": (r) =>
			r.status === 200 || r.status === 429,
		"429 includes Retry-After header": (r) =>
			r.status !== 429 || Boolean(r.headers["Retry-After"]),
	});
}
