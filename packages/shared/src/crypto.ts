import {
	createHash,
	createHmac,
	randomBytes,
	scrypt as scryptCb,
	timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb);
const SCRYPT_KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16).toString("hex");
	const derived = (await scrypt(password, salt, SCRYPT_KEYLEN)) as Buffer;
	return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(
	password: string,
	stored: string,
): Promise<boolean> {
	const parts = stored.split("$");
	if (parts.length !== 3 || parts[0] !== "scrypt") return false;
	const [, salt, hexHash] = parts;
	if (!salt || !hexHash) return false;

	const expected = Buffer.from(hexHash, "hex");
	const derived = (await scrypt(password, salt, expected.length)) as Buffer;
	if (derived.length !== expected.length) return false;
	return timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function generateApiKey(): {
	plaintext: string;
	prefix: string;
	keyHash: string;
} {
	const secret = randomBytes(24).toString("base64url");
	const plaintext = `rc_live_${secret}`;
	const prefix = plaintext.slice(0, 14);
	return {
		plaintext,
		prefix,
		keyHash: sha256Hex(plaintext),
	};
}

export function generateOpaqueToken(): {
	token: string;
	tokenHash: string;
} {
	const token = randomBytes(32).toString("base64url");
	return { token, tokenHash: sha256Hex(token) };
}

export function signWebhookPayload(
	secret: string,
	timestampSeconds: number,
	payload: string,
): string {
	const mac = createHmac("sha256", secret)
		.update(`${timestampSeconds}.${payload}`)
		.digest("hex");
	return `t=${timestampSeconds},v1=${mac}`;
}

export function verifyWebhookSignature(
	secret: string,
	payload: string,
	header: string,
	toleranceSeconds = 300,
	nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
	const pairs = Object.fromEntries(
		header.split(",").map((part) => {
			const idx = part.indexOf("=");
			return [part.slice(0, idx).trim(), part.slice(idx + 1).trim()];
		}),
	);
	const ts = Number(pairs.t);
	const v1 = pairs.v1;
	if (!Number.isFinite(ts) || !v1) return false;
	if (Math.abs(nowSeconds - ts) > toleranceSeconds) return false;

	const expected = createHmac("sha256", secret)
		.update(`${ts}.${payload}`)
		.digest("hex");
	const a = Buffer.from(v1, "hex");
	const b = Buffer.from(expected, "hex");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}
