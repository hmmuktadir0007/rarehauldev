/**
 * Image storage — spec §2.
 * One interface; the implementation is chosen from the environment:
 *   - local disk (dev default): files under <root>/public/uploads, served
 *     by Next.js as /uploads/... — no credentials needed.
 *   - S3-compatible (production: Cloudflare R2 / AWS S3): set S3_ENDPOINT,
 *     S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_PUBLIC_URL.
 * Nothing else in the codebase knows which backend is in use.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import crypto from "node:crypto";

export interface StoredFile {
  key: string;
  url: string;
  bytes: number;
}

export interface ImageStorage {
  put(key: string, buffer: Buffer, contentType: string): Promise<StoredFile>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
  /** Read a stored file back (batch import needs the uploaded file). */
  get(key: string): Promise<Buffer>;
}

export class LocalDiskStorage implements ImageStorage {
  constructor(
    private readonly rootDir: string,
    private readonly publicBase = "/uploads"
  ) {}

  /**
   * Files live under `<rootDir>/uploads/<key>` and are served by Next.js
   * as `/uploads/<key>`. The `uploads/` segment belongs here, not in
   * the key: every caller passes the public directory as the root, and
   * the URL is built from the same base. (Before this fix the file was
   * written to `<rootDir>/<key>` while the URL claimed
   * `/uploads/<key>`, so every uploaded image 404d.)
   */
  private resolve(key: string): string {
    const safe = key.replace(/[^A-Za-z0-9/_.\-]/g, "_");
    return join(this.rootDir, "uploads", safe);
  }

  async put(key: string, buffer: Buffer, _contentType: string): Promise<StoredFile> {
    const safe = key.replace(/[^A-Za-z0-9/_.\-]/g, "_");
    const path = this.resolve(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buffer);
    return { key: safe, url: `${this.publicBase}/${safe}`, bytes: buffer.length };
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async get(key: string): Promise<Buffer> {
    const { readFile } = await import("node:fs/promises");
    return readFile(this.resolve(key));
  }

  publicUrl(key: string): string {
    return `${this.publicBase}/${key}`;
  }
}

/**
 * S3-compatible storage (R2 / AWS S3) using the S3 REST API with a SigV4
 * signature computed inline — no SDK dependency. Only constructed when all
 * S3_* variables are present; otherwise `storageFromEnv` falls back to disk.
 */
export class S3Storage implements ImageStorage {
  constructor(
    private readonly endpoint: string,
    private readonly bucket: string,
    private readonly accessKeyId: string,
    private readonly secretAccessKey: string,
    private readonly publicUrlBase: string
  ) {}

  publicUrl(key: string): string {
    return `${this.publicUrlBase.replace(/\/$/, "")}/${key}`;
  }

  async put(key: string, buffer: Buffer, contentType: string): Promise<StoredFile> {
    const url = `${this.endpoint.replace(/\/$/, "")}/${this.bucket}/${key}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        ...s3AuthHeaders({
          method: "PUT",
          url,
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
          contentType,
          body: buffer,
        }),
      },
      body: new Uint8Array(buffer),
    });
    if (!res.ok) {
      throw new Error(`S3 upload failed (${res.status}): ${await res.text().catch(() => "")}`.trim());
    }
    return { key, url: this.publicUrl(key), bytes: buffer.length };
  }

  async delete(key: string): Promise<void> {
    const url = `${this.endpoint.replace(/\/$/, "")}/${this.bucket}/${key}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: s3AuthHeaders({
        method: "DELETE",
        url,
        accessKeyId: this.accessKeyId,
        secretAccessKey: this.secretAccessKey,
      }),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 delete failed (${res.status})`);
    }
  }

  async get(key: string): Promise<Buffer> {
    const url = `${this.endpoint.replace(/\/$/, "")}/${this.bucket}/${key}`;
    const res = await fetch(url, {
      method: "GET",
      headers: s3AuthHeaders({
        method: "GET",
        url,
        accessKeyId: this.accessKeyId,
        secretAccessKey: this.secretAccessKey,
      }),
    });
    if (!res.ok) throw new Error(`S3 download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
}

function s3AuthHeaders(input: {
  method: string;
  url: string;
  accessKeyId: string;
  secretAccessKey: string;
  contentType?: string;
  body?: Buffer;
}): Record<string, string> {
  // SigV4 signature, computed with node:crypto.
  const { method, url, accessKeyId, secretAccessKey, contentType, body } = input;
  const parsed = new URL(url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const region = process.env.S3_REGION || "auto";
  const service = "s3";
  const host = parsed.host;
  const payloadHash = crypto.createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex");
  const headers: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((k) => `${k}:${String(headers[k]).trim()}\n`)
    .join("");
  const canonicalRequest = [
    method,
    encodeURI(parsed.pathname),
    parsed.search.slice(1),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const hmac = (key: Buffer | string, data: string) =>
    crypto.createHmac("sha256", key).update(data).digest();
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** Choose the backend from the environment (S3_* all set → S3, else local disk). */
export function storageFromEnv(opts: { uploadsRoot: string }): ImageStorage {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_URL } = process.env;
  if (S3_ENDPOINT && S3_BUCKET && S3_ACCESS_KEY_ID && S3_SECRET_ACCESS_KEY && S3_PUBLIC_URL) {
    return new S3Storage(S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_URL);
  }
  return new LocalDiskStorage(opts.uploadsRoot);
}
