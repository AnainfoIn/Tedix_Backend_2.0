import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { FieldDef, ResourceDef } from './defs/types';

/** API docs for the generic record routes, built from the same field definitions the panel uses. */

type Schema = Record<string, unknown>;

/** Query parameters shared by every admin list route (react-admin's list contract). */
export const ListQueryDocs = (filters: string[] = []) =>
  applyDecorators(
    ApiQuery({ name: 'page', required: false, schema: { type: 'integer', default: 1 } }),
    ApiQuery({ name: 'perPage', required: false, schema: { type: 'integer', default: 25, maximum: 200 } }),
    ApiQuery({ name: 'sort', required: false, schema: { type: 'string', default: 'id' } }),
    ApiQuery({ name: 'order', required: false, schema: { type: 'string', enum: ['ASC', 'DESC'] } }),
    ApiQuery({ name: 'q', required: false, description: 'Search text', schema: { type: 'string' } }),
    ApiQuery({ name: 'ids', required: false, description: 'Comma-separated ids: returns only these records', schema: { type: 'string' } }),
    ...filters.map((name) => ApiQuery({ name, required: false, description: 'Filter', schema: { type: 'string' } })),
  );

export function recordListDocs(def: ResourceDef) {
  return applyDecorators(
    ApiOperation({ summary: `List ${def.label}` }),
    ListQueryDocs(def.fields.filter((f) => f.filter).map((f) => f.name)),
  );
}

export function recordOperationDocs(def: ResourceDef, summary: string, action?: 'create' | 'edit' | 'delete') {
  const unavailable = action && !def.actions.includes(action);
  return ApiOperation({
    summary,
    description: unavailable ? `Not available: ${def.label} cannot be ${action === 'edit' ? 'edited' : action === 'create' ? 'added' : 'deleted'} here (answers 405).` : undefined,
  });
}

/** Request body for create/update: JSON, or multipart when the resource has image or file fields. */
export function recordBodyDocs(def: ResourceDef) {
  const writable = def.fields.filter((f) => !f.expr && f.form !== false && f.form !== 'readonly');
  const hasFiles = writable.some((f) => f.type === 'image' || f.type === 'file');
  const schema: Schema = {
    type: 'object',
    properties: Object.fromEntries(writable.map((f) => [f.name, fieldSchema(f, hasFiles)])),
  };
  const required = writable.filter((f) => f.required && !f.when).map((f) => f.name);
  if (required.length) schema.required = required;
  return applyDecorators(
    ...(hasFiles ? [ApiConsumes('multipart/form-data', 'application/json')] : []),
    ApiBody({ schema }),
  );
}

function fieldSchema(field: FieldDef, multipart: boolean): Schema {
  const base: Schema = {};
  const description = [field.label, field.hint].filter(Boolean).join('. ');
  if (description) base.description = description;
  switch (field.type) {
    case 'integer':
    case 'duration':
      return { ...base, type: 'integer', ...range(field) };
    case 'decimal':
      return { ...base, type: 'number', ...range(field) };
    case 'boolean':
      return { ...base, type: 'boolean' };
    case 'date':
      return { ...base, type: 'string', format: 'date' };
    case 'datetime':
      return { ...base, type: 'string', format: 'date-time' };
    case 'reference':
      return { ...base, type: 'integer', description: `${description || field.name} (id)` };
    case 'references':
      return { ...base, type: 'array', items: { type: 'integer' } };
    case 'enum': {
      const values = (field.choices ?? []).map((c) => c.id);
      const item = values.length ? { enum: values } : { type: 'string' };
      return field.multiple ? { ...base, type: 'array', items: item } : { ...base, ...item };
    }
    case 'json':
      return { ...base, type: 'object', additionalProperties: true };
    case 'image':
    case 'file':
      return multipart ? { ...base, type: 'string', format: 'binary' } : { ...base, type: 'string' };
    case 'url':
      return { ...base, type: 'string', format: 'uri' };
    default:
      return { ...base, type: 'string', ...(field.min !== undefined ? { minLength: field.min } : {}), ...(field.max !== undefined ? { maxLength: field.max } : {}) };
  }
}

function range(field: FieldDef): Schema {
  return {
    ...(field.min !== undefined ? { minimum: field.min } : {}),
    ...(field.max !== undefined ? { maximum: field.max } : {}),
    ...(field.gt !== undefined ? { minimum: field.gt, exclusiveMinimum: true } : {}),
  };
}

export const recordMoveDocs = (def: ResourceDef) =>
  def.position?.locked
    ? ApiOperation({ summary: `Move a ${def.singular} in the list order`, description: `Not available: the order of ${def.label} cannot be changed here (answers 405).` })
    : recordOperationDocs(def, `Move a ${def.singular} in the list order`, 'edit');

export const PositionBodyDocs = () =>
  ApiBody({ schema: { type: 'object', properties: { position: { type: 'integer' } }, required: ['position'] } });
