import { Get, Header, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, APP_TAGS } from '../common/app-api.decorators';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { MasterDataService } from './master-data.service';

const id = z.object({ id: z.number().int(), name: z.string() });
const languageSchema = z.object({
  id: z.number().int(),
  name: z.string().meta({ example: 'Romanian' }),
  code: z.string().meta({ example: 'ROU' }),
  flag: z.string().meta({ example: '🇷🇴' }),
  isDefault: z.boolean().meta({ description: 'The language the app uses until the user picks one (APP_DEFAULT_LANGUAGE)' }),
});
const roleSchema = id.extend({ signupEnabled: z.boolean().meta({ description: 'false: show the role but disable it (Teacher, for now)' }) });
const countrySchema = id.extend({
  alpha2: z.string().meta({ example: 'RO' }),
  alpha3: z.string().meta({ example: 'ROU' }),
  phoneCode: z.string().meta({ example: '40' }),
  flag: z.string().nullable().meta({ example: '🇷🇴' }),
  isDefault: z.boolean().meta({ description: 'Preselect this country (APP_DEFAULT_COUNTRY, Romania)' }),
});
const cityParam = z.object({ cityId: z.coerce.number({ error: 'cityId must be a number' }).int().positive('cityId must be a number') });
const countryParam = z.object({ countryId: z.coerce.number({ error: 'countryId must be a number' }).int().positive('countryId must be a number') });
const NOT_FOUND = (what: string) => ApiErrors([[404, 'NOT_FOUND', `${what} not found`]], { validation: true });

/**
 * Lists the app shows before sign-in: no token needed. Cached by clients for 5 minutes.
 * Response: `{ data: [...] }`.
 */
@AppApiController('', APP_TAGS.masterData)
export class MasterDataController {
  constructor(private readonly data: MasterDataService) {}

  @Get('languages')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'App languages (language selector)', description: 'All languages, in a stable order. The app matches them to its own translations by name or code.' })
  @ApiData(200, 'The languages', z.array(languageSchema))
  async languages() {
    return { data: await this.data.languages() };
  }

  @Get('roles')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Sign-up roles', description: 'Student and Teacher only (never Admin). Student first. Only roles with `signupEnabled: true` are accepted by sign-up.' })
  @ApiData(200, 'The roles', z.array(roleSchema))
  async roles() {
    return { data: await this.data.roles() };
  }

  @Get('countries')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Countries', description: 'Sorted by name. `isDefault` marks the country to preselect (Romania).' })
  @ApiData(200, 'The countries', z.array(countrySchema))
  async countries() {
    return { data: await this.data.countries() };
  }

  @Get('countries/:countryId/cities')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Cities of a country', description: 'Sorted by name. Optional `search` filters by part of the name (case-insensitive).' })
  @ApiParam({ name: 'countryId', type: Number, example: 138 })
  @ApiQuery({ name: 'search', required: false, description: 'Part of the city name', example: 'Cluj' })
  @ApiData(200, 'The cities', z.array(id.extend({ countryId: z.number().int() })))
  @NOT_FOUND('Country')
  async cities(@Param() params: Record<string, string>, @Query('search') search?: string) {
    const { countryId } = parseOrThrow(countryParam, params);
    return { data: await this.data.cities(countryId, typeof search === 'string' ? search.slice(0, 100) : undefined) };
  }

  @Get('countries/:countryId/grades')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Grades of a country', description: 'In curriculum order. Sign-up needs one (every profile has a grade).' })
  @ApiParam({ name: 'countryId', type: Number, example: 138 })
  @ApiData(200, 'The grades', z.array(id.extend({ countryId: z.number().int() })))
  @NOT_FOUND('Country')
  async grades(@Param() params: Record<string, string>) {
    const { countryId } = parseOrThrow(countryParam, params);
    return { data: await this.data.grades(countryId) };
  }

  @Get('cities/:cityId/schools')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Schools of a city', description: 'Sorted by name.' })
  @ApiParam({ name: 'cityId', type: Number, example: 1 })
  @ApiData(200, 'The schools', z.array(id.extend({ cityId: z.number().int() })))
  @NOT_FOUND('City')
  async schools(@Param() params: Record<string, string>) {
    const { cityId } = parseOrThrow(cityParam, params);
    return { data: await this.data.schools(cityId) };
  }
}
