import { INestApplication, Logger } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ADMIN_API_PREFIX } from './admin/admin-controller.decorator';
import { APP_API_PREFIX } from './app-api/common/app-api.decorators';

/** Swagger UI path. The raw spec is at `/docs-json` (and `/docs-yaml`). */
export const SWAGGER_PATH = 'docs';
export const PUBLIC_ROUTE_EXTENSION = 'x-public';
export const APP_AUTH_EXTENSION = 'x-app-auth';

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

/**
 * Serves an OpenAPI document of every route at /docs. NestJS finds the routes itself, so new
 * controllers appear without extra work. Turn it off with SWAGGER_ENABLED=false.
 */
export function setupSwagger(app: INestApplication): void {
  if ((process.env.SWAGGER_ENABLED ?? 'true').toLowerCase() === 'false') return;

  const config = new DocumentBuilder()
    .setTitle('Tedix API')
    .setDescription(
      'Tedix Backend 2.0 API.\n\n' +
        '**App API** (`/api/v1`, groups "App - ..."): what the Tedix app calls. Routes with a lock need the access token ' +
        'from `POST /api/v1/auth/login`: press **Authorize** and paste it under **app**. Errors are always ' +
        '`{ statusCode, code, message, errors? }`; `code` says what happened and `errors` lists field problems.\n\n' +
        '**Admin API** (`/admin/api`): the admin panel. Call `POST /admin/api/auth/login` (and `verify-otp` when 2FA is on), ' +
        'then paste the token under **admin**.',
    )
    .setVersion('2.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'App access token (15 minutes)' }, 'app')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'admin')
    .build();

  const document = tidyDocument(SwaggerModule.createDocument(app, config));
  SwaggerModule.setup(SWAGGER_PATH, app, document, {
    jsonDocumentUrl: `${SWAGGER_PATH}-json`,
    yamlDocumentUrl: `${SWAGGER_PATH}-yaml`,
    customSiteTitle: 'Tedix API docs',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none', filter: true },
  });
  Logger.log(`API docs at /${SWAGGER_PATH}`, 'Swagger');
}

/**
 * Groups operations by the first path segment after /admin/api, gives each one a unique id
 * (several resources share one generated controller class), marks which need a token, and
 * gives free-form write routes a JSON body field.
 */
export function tidyDocument(document: OpenAPIObject): OpenAPIObject {
  const tags = new Set<string>();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const isApp = path.startsWith(`/${APP_API_PREFIX}/`);
      // App routes keep the group of their controller (@ApiTags); admin routes are grouped by path.
      const tag = isApp && operation.tags?.length ? operation.tags[0] : tagFor(path);
      tags.add(tag);
      operation.tags = [tag];
      operation.operationId = `${method}${path.replace(/\{([^}]+)\}/g, 'By_$1').replace(/[^A-Za-z0-9]+/g, '_')}`.replace(/_+$/, '');
      const extensions = operation as unknown as Record<string, unknown>;
      const isPublic = Boolean(extensions[PUBLIC_ROUTE_EXTENSION]);
      const needsAppToken = Boolean(extensions[APP_AUTH_EXTENSION]);
      delete extensions[PUBLIC_ROUTE_EXTENSION];
      delete extensions[APP_AUTH_EXTENSION];
      if (['post', 'put', 'patch'].includes(method) && !operation.requestBody && !isApp) {
        // Routes that read a free-form JSON body (validated in the service) still get a body box in the UI.
        operation.requestBody = {
          required: false,
          content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
        };
      }
      operation.security = isApp
        ? needsAppToken ? [{ app: [] }] : []
        : isPublic || !path.startsWith(`/${ADMIN_API_PREFIX}/`) ? [] : [{ admin: [] }];
    }
  }
  // App groups first, then the admin groups.
  document.tags = [...tags]
    .sort((a, b) => Number(!a.startsWith('App - ')) - Number(!b.startsWith('App - ')) || a.localeCompare(b))
    .map((name) => ({ name }));
  return document;
}

function tagFor(path: string): string {
  const prefix = `/${ADMIN_API_PREFIX}/`;
  if (!path.startsWith(prefix)) return 'system';
  const [first, second] = path.slice(prefix.length).split('/');
  // /admin/api/workspace/<area>/... groups by area (exercises, translations, generate-question...).
  return first === 'workspace' && second && !second.startsWith('{') ? `workspace/${second}` : first;
}
