import { Body, Get, Header, Headers, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { ContactService } from './contact.service';
import { contactResponse, contactSchema, pageQuery, pageSchema } from './info.schemas';
import { PagesService } from './pages.service';

const LANGUAGE_QUERY = { name: 'languageId', required: false, description: 'An id of GET /api/v1/languages. Missing: the app language of the signed-in account (send its token), or Romanian', example: 2 };

/**
 * Settings > About: the About Us, Authors & Contributors and Terms & Conditions pages. The language: `languageId`, else the
 * app language of the signed-in account, else Romanian. No sign-in needed (also shown before signing in, e.g. from the
 * sign-up screen).
 */
@AppApiController('pages', APP_TAGS.info)
export class PagesController {
  constructor(private readonly pages: PagesService) {}

  @Get('about-us')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'About Us',
    description:
      'The About Us page in the requested language. The Romanian page is the original; another language shows its translation ' +
      '(Admin > Legal & About), or, when there is none or it is outdated, the Romanian original with `fallback: true`. ' +
      '`content` is cleaned HTML.',
  })
  @ApiQuery(LANGUAGE_QUERY)
  @ApiData(200, 'The page', pageSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No About Us page has been written yet']])
  async aboutUs(@Query() query: Record<string, string>, @Headers('authorization') authorization: string | undefined, @Res({ passthrough: true }) res: Response) {
    return { data: await this.pages.aboutUs(await this.language(query, authorization, res)) };
  }

  @Get('authors-and-contributors')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'Authors & Contributors',
    description:
      'The Authors & Contributors page in the requested language: its translation (Admin > Legal & About), or, when there is ' +
      'none or it is outdated, the Romanian original with `fallback: true`. `content` is cleaned HTML.',
  })
  @ApiQuery(LANGUAGE_QUERY)
  @ApiData(200, 'The page', pageSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No Authors & Contributors page has been written yet']])
  async authors(@Query() query: Record<string, string>, @Headers('authorization') authorization: string | undefined, @Res({ passthrough: true }) res: Response) {
    return { data: await this.pages.authors(await this.language(query, authorization, res)) };
  }

  @Get('terms')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'Terms & Conditions',
    description:
      'The published Terms & Conditions (never the admin\'s unpublished draft) in the requested language. A legal text: only ' +
      'translations an admin wrote or checked are shown, never machine translations; otherwise the Romanian original with ' +
      '`fallback: true`. `publishedAt` and `version` change when new terms are published.',
  })
  @ApiQuery(LANGUAGE_QUERY)
  @ApiData(200, 'The terms', pageSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No Terms & Conditions have been published yet']])
  async terms(@Query() query: Record<string, string>, @Headers('authorization') authorization: string | undefined, @Res({ passthrough: true }) res: Response) {
    return { data: await this.pages.terms(await this.language(query, authorization, res)) };
  }

  /** The language to show. One read from the account is that student's alone: such an answer is not kept in shared caches. */
  private async language(query: Record<string, string>, authorization: string | undefined, res: Response): Promise<number | undefined> {
    const { languageId } = parseOrThrow(pageQuery, query);
    if (languageId !== undefined) return languageId;
    res.vary('Authorization');
    if (authorization) res.setHeader('Cache-Control', 'private, no-cache');
    return this.pages.accountLanguage(authorization);
  }
}

/** Settings > Contact us: a signed-in student writes to Tedix. */
@AppApiController('contact', APP_TAGS.info)
@AppAuth()
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Contact us: send a message',
    description:
      'The answer goes to the account\'s email (`replyTo`); the app does not send an email address. `name` defaults to the ' +
      'profile\'s name. Plain text, 10-2000 characters. Limits: one message a minute and 5 a day; the same text again within ' +
      '24 hours answers 409 DUPLICATE_MESSAGE.',
  })
  @ApiJsonBody(contactSchema)
  @ApiData(201, 'Received', contactResponse)
  @ApiErrors([[409, 'DUPLICATE_MESSAGE', 'The same message was already sent in the last 24 hours']], { rateLimit: true })
  async send(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(contactSchema)) body: z.output<typeof contactSchema>) {
    return { data: await this.contact.send(me.accountId, body) };
  }
}
