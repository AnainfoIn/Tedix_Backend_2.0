import { applyDecorators, PipeTransform } from '@nestjs/common';
import { ApiBody, ApiExtension, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';
import { AppError, ERROR_CODES, ErrorCode, FieldErrors } from './app-error';

/**
 * One zod schema per request body: it validates (422 with field errors) and documents the body in
 * Swagger, so the two never drift apart. Response schemas are zod too (documentation only).
 */

export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'input'): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: 'openapi-3.0', io, unrepresentable: 'any' }) as Record<string, unknown>;
}

/** Zod issues → `{ field: [messages] }` (nested fields as `a.b`, the body itself as `base`). */
export function issuesToFieldErrors(error: z.ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const field = issue.path.length ? issue.path.join('.') : 'base';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const errors = issuesToFieldErrors(result.error);
  const first = Object.values(errors)[0]?.[0] ?? ERROR_CODES.VALIDATION_FAILED;
  throw new AppError(422, 'VALIDATION_FAILED', first, errors);
}

/** `@Body(new ZodPipe(schema))` */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}
  transform(value: unknown): z.output<S> {
    return parseOrThrow(this.schema, value);
  }
}

/** Documents a JSON request body from its zod schema. */
export const ApiJsonBody = (schema: z.ZodType, description?: string) =>
  ApiBody({ required: true, description, schema: jsonSchema(schema, 'input') });

/**
 * Documents the success response: `{ data: <schema> }`, with an example of `data` when given (the examples of the
 * exercise flows are checked against their schemas in exercise-session.examples.spec.ts).
 */
export const ApiData = (status: number, description: string, schema: z.ZodType, example?: unknown) => {
  const body = { type: 'object', required: ['data'], properties: { data: jsonSchema(schema, 'output') } };
  return example === undefined
    ? ApiResponse({ status, description, schema: body })
    : ApiResponse({ status, description, content: { 'application/json': { schema: body, example: { data: example } } } });
};

/** As ApiData, with several named examples (Swagger shows a picker), e.g. the different results of an answer. */
export const ApiDataExamples = (status: number, description: string, schema: z.ZodType, examples: Record<string, { summary: string; value: unknown }>) =>
  ApiResponse({
    status,
    description,
    content: {
      'application/json': {
        schema: { type: 'object', required: ['data'], properties: { data: jsonSchema(schema, 'output') } },
        examples: Object.fromEntries(Object.entries(examples).map(([k, e]) => [k, { summary: e.summary, value: { data: e.value } }])),
      },
    },
  });

const errorSchema = (codes: ErrorCode[]) => ({
  type: 'object',
  required: ['statusCode', 'code', 'message'],
  properties: {
    statusCode: { type: 'integer' },
    code: { type: 'string', enum: codes },
    message: { type: 'string' },
    errors: {
      type: 'object',
      description: 'Field problems (VALIDATION_FAILED and some others): `{ field: [messages] }`',
      additionalProperties: { type: 'array', items: { type: 'string' } },
    },
    retryAfterSeconds: { type: 'integer', description: 'RATE_LIMITED only (also sent as the Retry-After header)' },
  },
});

/**
 * Documents error responses grouped by status. Each entry: [status, code, when it happens].
 * The 422 VALIDATION_FAILED and 429 RATE_LIMITED answers are added by `standard`.
 */
export function ApiErrors(entries: Array<[number, ErrorCode, string]>, standard: { validation?: boolean; rateLimit?: boolean } = {}) {
  const all = [...entries];
  if (standard.validation !== false) all.push([422, 'VALIDATION_FAILED', 'A field is missing or invalid; `errors` lists each field']);
  if (standard.rateLimit) all.push([429, 'RATE_LIMITED', 'Too many attempts; wait `retryAfterSeconds`']);
  const byStatus = new Map<number, Array<[ErrorCode, string]>>();
  for (const [status, code, when] of all) byStatus.set(status, [...(byStatus.get(status) ?? []), [code, when]]);
  return applyDecorators(
    ...[...byStatus.entries()].map(([status, items]) =>
      ApiResponse({
        status,
        description: items.map(([code, when]) => `\`${code}\`: ${when}`).join('<br>'),
        content: {
          'application/json': {
            schema: errorSchema(items.map(([code]) => code)),
            examples: Object.fromEntries(
              items.map(([code]) => [
                code,
                {
                  value: {
                    statusCode: status,
                    code,
                    message: ERROR_CODES[code],
                    ...(code === 'VALIDATION_FAILED' ? { errors: { email: ['Enter a valid email address'] } } : {}),
                    ...(code === 'RATE_LIMITED' ? { retryAfterSeconds: 60 } : {}),
                  },
                },
              ]),
            ),
          },
        },
      }),
    ),
  );
}

/** Marks a route as needing the app access token (Swagger shows the lock). */
export const ApiAppAuth = () => ApiExtension('x-app-auth', true);
