import { INestApplication, Logger } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

export const SWAGGER_PATH = 'api-docs';

/** Routes that work without signing in; every other /admin/api route needs the Bearer token. */
const PUBLIC_ROUTES = [/^\/healthcheck/, /^\/admin\/api\/auth\/(login|verify-otp)$/];

/**
 * Swagger UI for every API route at /api-docs (JSON at /api-docs-json).
 * Routes are grouped by controller (Dashboard, Curriculum, Lessons...); a route with no group gets
 * the part of its path after /admin/api. No controller needs Swagger decorators. Sign in with POST /admin/api/auth/login, then paste the
 * token in "Authorize". Turn it off with SWAGGER_ENABLED=false.
 */
export function setupSwagger(app: INestApplication): void {
  if (process.env.SWAGGER_ENABLED === 'false') return;
  const config = new DocumentBuilder()
    .setTitle('Tedix API')
    .setDescription(
      'Tedix backend 2.0. Admin routes live under /admin/api and need an admin token: call POST /admin/api/auth/login, ' +
        'then click Authorize and paste the token.',
    )
    .setVersion('2.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'admin')
    .build();
  const document = groupByPath(SwaggerModule.createDocument(app, config));
  SwaggerModule.setup(SWAGGER_PATH, app, document, {
    jsonDocumentUrl: `${SWAGGER_PATH}-json`,
    customSiteTitle: 'Tedix API',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none', tagsSorter: 'alpha', filter: true },
  });
  Logger.log(`Swagger UI at /${SWAGGER_PATH}`, 'Swagger');
}

/** Gives untagged operations their first path segment as a group and marks which ones need the admin token. */
export function groupByPath(document: OpenAPIObject): OpenAPIObject {
  for (const [path, item] of Object.entries(document.paths)) {
    const rest = path.startsWith('/admin/api/') ? path.slice('/admin/api/'.length) : path.slice(1);
    const tag = rest.split('/')[0] || 'root';
    const isPublic = PUBLIC_ROUTES.some((re) => re.test(path));
    for (const method of ['get', 'put', 'post', 'delete', 'patch', 'options', 'head'] as const) {
      const op = item[method];
      if (!op) continue;
      if (!op.tags?.length) op.tags = [tag];
      if (!isPublic && !op.security) op.security = [{ admin: [] }];
    }
  }
  return document;
}
