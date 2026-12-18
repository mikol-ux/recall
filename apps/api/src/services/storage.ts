import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DeleteObjectCommand,
	GetObjectCommand,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface StorageService {
	getPresignedUploadUrl(
		key: string,
		contentType: string,
		expiresInSeconds?: number,
	): Promise<{ uploadUrl: string; storageKey: string }>;
	putObject(key: string, body: string | Buffer, contentType?: string): Promise<void>;
	getObjectText(key: string): Promise<string>;
	deleteObject(key: string): Promise<void>;
}

export class S3StorageService implements StorageService {
	private readonly client: S3Client;

	constructor(
		private readonly bucket: string,
		endpoint: string,
		region: string,
		accessKeyId: string,
		secretAccessKey: string,
	) {
		this.client = new S3Client({
			endpoint,
			region,
			forcePathStyle: true,
			credentials: { accessKeyId, secretAccessKey },
		});
	}

	async getPresignedUploadUrl(
		key: string,
		contentType: string,
		expiresInSeconds = 900,
	) {
		const cmd = new PutObjectCommand({
			Bucket: this.bucket,
			Key: key,
			ContentType: contentType,
		});
		const uploadUrl = await getSignedUrl(this.client, cmd, {
			expiresIn: expiresInSeconds,
		});
		return { uploadUrl, storageKey: key };
	}

	async putObject(
		key: string,
		body: string | Buffer,
		contentType = "text/plain",
	) {
		await this.client.send(
			new PutObjectCommand({
				Bucket: this.bucket,
				Key: key,
				Body: body,
				ContentType: contentType,
			}),
		);
	}

	async getObjectText(key: string): Promise<string> {
		const res = await this.client.send(
			new GetObjectCommand({ Bucket: this.bucket, Key: key }),
		);
		if (!res.Body) return "";
		return res.Body.transformToString("utf8");
	}

	async deleteObject(key: string): Promise<void> {
		await this.client.send(
			new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
		);
	}
}

/**
 * Local disk storage adapter used when S3/MinIO is not configured.
 * Presigned upload URLs point to PUT /api/v1/uploads/:encodedKey on the API.
 */
export class LocalStorageService implements StorageService {
	private readonly rootDir: string;

	constructor(
		private readonly publicBaseUrl: string,
		rootDir?: string,
	) {
		this.rootDir =
			rootDir ?? fileURLToPath(new URL("../../../../.storage", import.meta.url));
	}

	private resolvePath(key: string): string {
		const safe = key.replace(/\.\./g, "").replace(/^\/+/, "");
		return join(this.rootDir, safe);
	}

	async getPresignedUploadUrl(key: string) {
		const encoded = encodeURIComponent(key);
		return {
			uploadUrl: `${this.publicBaseUrl}/api/v1/uploads?key=${encoded}`,
			storageKey: key,
		};
	}

	async putObject(key: string, body: string | Buffer): Promise<void> {
		const full = this.resolvePath(key);
		await mkdir(dirname(full), { recursive: true });
		await writeFile(full, body);
	}

	async getObjectText(key: string): Promise<string> {
		return readFile(this.resolvePath(key), "utf8");
	}

	async deleteObject(key: string): Promise<void> {
		await rm(this.resolvePath(key), { force: true });
	}
}

export function createStorageService(opts: {
	s3Endpoint?: string;
	s3Bucket: string;
	s3Region: string;
	s3AccessKey?: string;
	s3SecretKey?: string;
	publicBaseUrl: string;
	localRootDir?: string;
}): StorageService {
	if (opts.s3Endpoint && opts.s3AccessKey && opts.s3SecretKey) {
		return new S3StorageService(
			opts.s3Bucket,
			opts.s3Endpoint,
			opts.s3Region,
			opts.s3AccessKey,
			opts.s3SecretKey,
		);
	}
	return new LocalStorageService(opts.publicBaseUrl, opts.localRootDir);
}
