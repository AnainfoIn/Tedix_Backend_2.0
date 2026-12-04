import { createHash } from 'crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/** Where file bytes live. Rails Active Storage keeps them in an S3 bucket (Hetzner Object Storage). */
export interface ObjectStore {
  readonly configured: boolean;
  /** Checks that the bucket answers with these keys (for /healthcheck/storage). */
  check(): Promise<void>;
  put(key: string, body: Buffer, contentType: string, filename: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** A temporary link to view or download the file. */
  url(key: string, filename: string, contentType: string | null): Promise<string | null>;
}

const URL_TTL_SECONDS = 60 * 60;

export interface S3Settings {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/**
 * Any S3-compatible store: Garage (storage.anainfo.ai, Tedix 2.0) or Hetzner Object Storage (Rails).
 * Same settings and defaults as the Rails `minio` service in config/storage.yml.
 */
export class S3ObjectStore implements ObjectStore {
  readonly configured = true;
  readonly bucket: string;
  private readonly client: S3Client;

  constructor(settings: S3Settings) {
    this.bucket = settings.bucket;
    this.client = new S3Client({
      endpoint: settings.endpoint,
      region: settings.region,
      forcePathStyle: settings.forcePathStyle,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      // Uploads already carry Content-MD5. Newer SDKs also add CRC32 checksums by default, which
      // not every S3-compatible server (Garage, older MinIO, Hetzner) accepts, so only when required.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  async check(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  async put(key: string, body: Buffer, contentType: string, filename: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentMD5: md5Base64(body),
        ContentDisposition: `inline; filename="${asciiFilename(filename)}"`,
      }),
    );
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  url(key: string, filename: string, contentType: string | null): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `inline; filename="${asciiFilename(filename)}"`,
        ResponseContentType: contentType ?? undefined,
      }),
      { expiresIn: URL_TTL_SECONDS },
    );
  }
}

/** Keeps files in memory. Only for tests. */
export class MemoryObjectStore implements ObjectStore {
  readonly configured = true;
  readonly files = new Map<string, Buffer>();
  async check(): Promise<void> {}
  async put(key: string, body: Buffer): Promise<void> {
    this.files.set(key, body);
  }
  async remove(key: string): Promise<void> {
    this.files.delete(key);
  }
  async url(key: string): Promise<string> {
    return `memory://${key}`;
  }
}

/** Used until the STORAGE_* variables are set: files can't be uploaded or shown. */
export class MissingObjectStore implements ObjectStore {
  readonly configured = false;
  async check(): Promise<void> {
    throw new Error('File storage is not configured');
  }
  async put(): Promise<void> {
    throw new Error('File storage is not configured (set the STORAGE_* environment variables)');
  }
  async remove(): Promise<void> {}
  async url(): Promise<null> {
    return null;
  }
}

/**
 * STORAGE_* are the Rails names (config/storage.yml); S3_* are accepted too
 * (S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FORCE_PATH_STYLE).
 */
export function s3SettingsFromEnv(env: NodeJS.ProcessEnv = process.env): S3Settings | null {
  const pick = (...names: string[]) => names.map((n) => env[n]?.trim()).find((v) => v) ?? '';
  const accessKeyId = pick('STORAGE_ACCESS_KEY', 'S3_ACCESS_KEY_ID');
  const secretAccessKey = pick('STORAGE_SECRET_ACCESS_KEY', 'S3_SECRET_ACCESS_KEY');
  const bucket = pick('STORAGE_BUCKET', 'S3_BUCKET');
  const endpoint = pick('STORAGE_ENDPOINT', 'S3_ENDPOINT');
  if (!accessKeyId || !secretAccessKey || !bucket || !endpoint) return null;
  const pathStyle = pick('STORAGE_FORCE_PATH_STYLE', 'S3_FORCE_PATH_STYLE').toLowerCase();
  return {
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint,
    region: pick('STORAGE_REGION', 'S3_REGION') || 'hel1',
    // Path-style (https://host/bucket/key) unless explicitly turned off: Garage and Hetzner need it.
    forcePathStyle: !['false', '0', 'no'].includes(pathStyle),
  };
}

export function objectStoreFromEnv(env: NodeJS.ProcessEnv = process.env): ObjectStore {
  if (env.STORAGE_SERVICE === 'memory') return new MemoryObjectStore();
  const settings = s3SettingsFromEnv(env);
  return settings ? new S3ObjectStore(settings) : new MissingObjectStore();
}

export function md5Base64(body: Buffer): string {
  return createHash('md5').update(body).digest('base64');
}

function asciiFilename(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
}
