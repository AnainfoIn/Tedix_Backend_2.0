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
