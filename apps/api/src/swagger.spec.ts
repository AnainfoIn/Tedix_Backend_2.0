import { OpenAPIObject } from '@nestjs/swagger';
import { tidyDocument } from './swagger';

describe('tidyDocument', () => {
  const doc = (): OpenAPIObject => ({
    openapi: '3.0.0',
    info: { title: 't', version: '1' },
    paths: {
      '/healthcheck': { get: { responses: {} } },
      '/admin/api/auth/login': { post: { responses: {}, 'x-public': true } as never },
      '/admin/api/schools/{id}': { get: { responses: {} }, put: { responses: {} } },
      '/admin/api/workspace/exercises/{id}': { put: { responses: {} } },
    },
  });

  it('tags by resource, gives unique ids and marks which routes need a token', () => {
    const { paths, tags } = tidyDocument(doc());
    expect(tags?.map((t) => t.name)).toEqual(['auth', 'schools', 'system', 'workspace/exercises']);
    expect(paths['/healthcheck'].get?.security).toEqual([]);
    expect(paths['/admin/api/auth/login'].post?.security).toEqual([]);
    expect(paths['/admin/api/auth/login'].post).not.toHaveProperty('x-public');
    expect(paths['/admin/api/schools/{id}'].get?.security).toEqual([{ admin: [] }]);
    expect(paths['/admin/api/schools/{id}'].get?.operationId).toBe('get_admin_api_schools_By_id');
    expect(paths['/admin/api/schools/{id}'].put?.requestBody).toBeDefined();
  });
});
