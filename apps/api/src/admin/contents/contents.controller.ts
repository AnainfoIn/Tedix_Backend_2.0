import { applyDecorators, Body, Delete, Get, Param, Post, Put, Query, Type, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { parseId, parseListQuery } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { ContentsService, ListFilters, parseIdList, parseIdValue, UploadedFiles as Files } from './contents.service';
import { ApiBody, ApiConsumes, ApiOperation } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { ListQueryDocs, PositionBodyDocs } from '../records/records-swagger';
import { ALL_FILE_FIELDS, IdField, LevelConfig, LevelKey, LEVELS } from './levels';

const ID_FIELDS: IdField[] = ['countryId', 'gradeId', 'subjectId', 'masterId', 'mainId', 'unitId'];
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const fileFields = () =>
  FileFieldsInterceptor(ALL_FILE_FIELDS.map((name) => ({ name, maxCount: 1 })), { limits: { fileSize: MAX_UPLOAD_BYTES } });

/** API docs: create/update body of a level (multipart so icons and PDFs can be uploaded). */
function levelBodyDocs(level: LevelConfig) {
  const properties: Record<string, SchemaObject> = { name: { type: 'string', minLength: level.nameMin } };
  if (level.parent) properties[level.parent.field] = { type: 'integer', description: `Parent ${LEVELS[level.parent.level].singular} id` };
  for (const file of level.files) properties[file] = { type: 'string', format: 'binary' };
  return applyDecorators(ApiConsumes('multipart/form-data', 'application/json'), ApiBody({ schema: { type: 'object', properties, required: ['name'] } }));
}

export function readFilters(query: Record<string, unknown>): ListFilters {
  const filters: ListFilters = {};
  for (const field of ID_FIELDS) {
    const id = parseIdValue(query[field]);
    if (id !== null) filters[field] = id;
  }
  return filters;
}

/** One admin controller per level: /admin/api/countries, /admin/api/grades, ... */
function levelController(key: LevelKey): Type<unknown> {
  const level = LEVELS[key];
  const sortable = ['id', 'name', 'createdAt', 'updatedAt', ...(level.positionScope ? ['position'] : [])];

  @AdminController(key)
  class LevelController {
    constructor(readonly contents: ContentsService) {}

    @Get()
    @RequirePermission('read', level.resource)
    @ApiOperation({ summary: `List ${level.plural}` })
    @ListQueryDocs(ID_FIELDS)
    list(@Query() query: Record<string, unknown>) {
      if (query.ids !== undefined) return this.contents.many(key, parseIdList(query.ids));
      return this.contents.list(key, parseListQuery(query, sortable), readFilters(query));
    }

    @Get(':id')
    @RequirePermission('read', level.resource)
    @ApiOperation({ summary: `Get one ${level.singular}` })
    async get(@Param('id') id: string) {
      return { data: await this.contents.get(key, parseId(id)) };
    }

    @Post()
    @RequirePermission('manage', level.resource)
    @ApiOperation({ summary: `Create a ${level.singular}` })
    @levelBodyDocs(level)
    @UseInterceptors(fileFields())
    async create(@Body() body: Record<string, unknown>, @UploadedFiles() files: Files) {
      return { data: await this.contents.create(key, body ?? {}, files ?? {}) };
    }

    @Put(':id')
    @RequirePermission('manage', level.resource)
    @ApiOperation({ summary: `Update a ${level.singular}` })
    @levelBodyDocs(level)
    @UseInterceptors(fileFields())
    async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFiles() files: Files) {
      return { data: await this.contents.update(key, parseId(id), body ?? {}, files ?? {}) };
    }

    @Delete(':id')
    @RequirePermission('manage', level.resource)
    @ApiOperation({ summary: `Delete a ${level.singular}` })
    async remove(@Param('id') id: string) {
      return { data: await this.contents.remove(key, parseId(id)) };
    }

    @Put(':id/position')
    @RequirePermission('manage', level.resource)
    @ApiOperation({ summary: `Move a ${level.singular} in the list order` })
    @PositionBodyDocs()
    async move(@Param('id') id: string, @Body() body: { position?: unknown }) {
      return { data: await this.contents.move(key, parseId(id), body?.position) };
    }
  }
  Object.defineProperty(LevelController, 'name', { value: `${level.plural}Controller` });
  return LevelController;
}

/** Tree browser: the children of one node. `?countryId=1&gradeId=2` lists that grade's subjects. */
@AdminController('contents')
export class ContentsTreeController {
  constructor(private readonly contents: ContentsService) {}

  @Get('tree')
  @RequirePermission('read', 'contents')
  tree(@Query() query: Record<string, unknown>) {
    return this.contents.tree(readFilters(query));
  }
}

export const CONTENT_CONTROLLERS: Type<unknown>[] = [
  ContentsTreeController,
  ...(Object.keys(LEVELS) as LevelKey[]).map(levelController),
];
