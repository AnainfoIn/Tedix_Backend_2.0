import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { MemoryObjectStore, MissingObjectStore, objectStoreFromEnv, S3ObjectStore, s3SettingsFromEnv } from './object-store';

const garage = {
  STORAGE_ACCESS_KEY: 'GKtest',
  STORAGE_SECRET_ACCESS_KEY: 'secret',
  STORAGE_BUCKET: 'tedix-dev',
  STORAGE_ENDPOINT: 'https://storage.anainfo.ai',
  STORAGE_REGION: 'us-east-1',
};

describe('objectStoreFromEnv', () => {
  it('is missing until the keys are set', () => {
    expect(objectStoreFromEnv({})).toBeInstanceOf(MissingObjectStore);
    expect(objectStoreFromEnv({ ...garage, STORAGE_SECRET_ACCESS_KEY: '' })).toBeInstanceOf(MissingObjectStore);
  });

  it('uses memory for tests', () => {
    expect(objectStoreFromEnv({ STORAGE_SERVICE: 'memory' })).toBeInstanceOf(MemoryObjectStore);
  });

  it('builds an S3 store from the STORAGE_* names (Rails)', () => {
    const store = objectStoreFromEnv(garage);
    expect(store).toBeInstanceOf(S3ObjectStore);
    expect(s3SettingsFromEnv(garage)).toEqual({
      accessKeyId: 'GKtest',
      secretAccessKey: 'secret',
      bucket: 'tedix-dev',
      endpoint: 'https://storage.anainfo.ai',
      region: 'us-east-1',
      forcePathStyle: true,
    });
  });

  it('accepts the S3_* names', () => {
    const settings = s3SettingsFromEnv({
      S3_ENDPOINT: 'https://storage.anainfo.ai',
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'tedix-dev',
      S3_ACCESS_KEY_ID: 'GKtest',
      S3_SECRET_ACCESS_KEY: 'secret',
      S3_FORCE_PATH_STYLE: 'true',
    });
    expect(settings).toMatchObject({ bucket: 'tedix-dev', region: 'us-east-1', forcePathStyle: true, accessKeyId: 'GKtest' });
  });

  it('keeps the Rails defaults and lets path-style be turned off', () => {
    const { STORAGE_REGION, ...noRegion } = garage;
    expect(s3SettingsFromEnv(noRegion)?.region).toBe('hel1');
    expect(s3SettingsFromEnv({ ...garage, STORAGE_FORCE_PATH_STYLE: 'false' })?.forcePathStyle).toBe(false);
  });

  it('signs path-style links on the configured endpoint', async () => {
    const url = await (objectStoreFromEnv(garage) as S3ObjectStore).url('abc123', 'icon.png', 'image/png');
    expect(url.startsWith('https://storage.anainfo.ai/tedix-dev/abc123?')).toBe(true);
    expect(url).toContain('X-Amz-Credential=GKtest%2F');
    expect(url).toContain('us-east-1');
  });
});

describe('reading, looking for and listing files', () => {
  const files = ['here', 'variants/here/1', 'variants/here/2'];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const key = url.pathname.replace(/^\/b\/?/, '');
    if (key === 'slow') return;
    if (!key) {
      // Two pages of one file each.
      const at = Number(url.searchParams.get('continuation-token') ?? 0);
      const found = files.filter((f) => f.startsWith(url.searchParams.get('prefix')!));
      const more = at + 1 < found.length;
      return void res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${at + 1}</NextContinuationToken>` : ''}${found[at] ? `<Contents><Key>${found[at]}</Key></Contents>` : ''}</ListBucketResult>`);
    }
    if (files.includes(key)) return void res.end(Buffer.from([1, 2, 255]));
    const code = key === 'gone' ? 'NoSuchKey' : 'AccessDenied';
    res.writeHead(code === 'NoSuchKey' ? 404 : 403, { 'Content-Type': 'application/xml' }).end(req.method === 'HEAD' ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>x</Message></Error>`);
  });
  let store: S3ObjectStore;
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    store = new S3ObjectStore({ bucket: 'b', endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, region: 'x', accessKeyId: 'k', secretAccessKey: 's', forcePathStyle: true });
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('gives the bytes, null when the file is not there, and does not hide other errors', async () => {
    expect(await store.get('here')).toEqual(Buffer.from([1, 2, 255]));
    expect(await store.get('gone')).toBeNull();
    await expect(store.get('other')).rejects.toThrow();
  });

  it('says whether a file is there; "not allowed" is no answer', async () => {
    expect([await store.exists('here'), await store.exists('gone')]).toEqual([true, false]);
    await expect(store.exists('other')).rejects.toBeDefined();
    await expect(new MissingObjectStore().exists()).rejects.toThrow('not configured');
  });

  it('lists every page of a prefix', async () => {
    expect(await store.list('variants/here/')).toEqual(['variants/here/1', 'variants/here/2']);
    expect(await store.list('variants/gone/')).toEqual([]);
  });

  it('gives up on a storage that does not answer', async () => {
    const at = Date.now();
    await expect(store.put('slow', Buffer.from('x'), 'image/png', 'x.png', 300)).rejects.toThrow();
    await expect(store.exists('slow', 300)).rejects.toThrow();
    expect(Date.now() - at).toBeLessThan(3000);
  });
});
