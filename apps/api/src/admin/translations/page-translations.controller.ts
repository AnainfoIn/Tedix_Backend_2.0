import { Body, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { PageTranslationsService } from './page-translations.service';

/**
 * Language tabs of the app pages: /admin/api/workspace/pages/{terms|authors|about_us}.
 * Each page is guarded by the permission of its own admin page.
 * Romanian is always the original; the other languages are its translations.
 *   GET                     the original and every translation with its status
 *   PUT  translations       { languageId, value, status } (About Us: { languageId, content, status });
 *                           an empty text clears that language
 *   POST translate          { languageIds, replaceEdited } machine translation
 * Terms & Conditions only (edits go to a draft, students see the published version):
 *   PUT    terms/original   { value }      the Romanian text of the draft
 *   POST   terms/publish    { draftHash }  publish the draft (text and translations)
 *   DELETE terms/draft                     discard the draft
 */
@AdminController('workspace/pages')
export class PageTranslationsController {
  constructor(private readonly pages: PageTranslationsService) {}

  // ------------------------------------------------------------------ Terms & Conditions
  @Get('terms')
  @RequirePermission('read', 'terms_and_conditions')
  @ApiOperation({ summary: 'Terms & Conditions in its original language and each translation' })
  terms() {
    return this.pages.workspace('terms');
  }


  @Put('terms/translations')
  @RequirePermission('manage', 'terms_and_conditions')
  termsSave(@Body() body: Record<string, unknown>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.save('terms', body ?? {}, admin?.email ?? null);
  }

  @Post('terms/translate')
  @HttpCode(200)
  @RequirePermission('manage', 'terms_and_conditions')
  termsTranslate(@Body() body: Record<string, any>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.translate('terms', body ?? {}, admin?.email ?? null);
  }

  @Put('terms/original')
  @RequirePermission('manage', 'terms_and_conditions')
  @ApiOperation({ summary: 'Save the Romanian text of the Terms & Conditions draft (not visible to students until published)' })
  termsOriginal(@Body() body: Record<string, unknown>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.saveTermsOriginal(body ?? {}, admin?.email ?? null);
  }

  @Post('terms/publish')
  @HttpCode(200)
  @RequirePermission('manage', 'terms_and_conditions')
  @ApiOperation({ summary: 'Publish the Terms & Conditions draft: students see its text and translations from now on' })
  termsPublish(@Body() body: Record<string, unknown>) {
    return this.pages.publishTerms(body ?? {});
  }

  @Delete('terms/draft')
  @RequirePermission('manage', 'terms_and_conditions')
  @ApiOperation({ summary: 'Discard the Terms & Conditions draft' })
  termsDiscard() {
    return this.pages.discardTermsDraft();
  }

  // ------------------------------------------------------------------ Authors & Contributors
  @Get('authors')
  @RequirePermission('read', 'authors_and_contributors')
  @ApiOperation({ summary: 'Authors & Contributors in its original language and each translation' })
  authors() {
    return this.pages.workspace('authors');
  }


  @Put('authors/translations')
  @RequirePermission('manage', 'authors_and_contributors')
  authorsSave(@Body() body: Record<string, unknown>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.save('authors', body ?? {}, admin?.email ?? null);
  }

  @Post('authors/translate')
  @HttpCode(200)
  @RequirePermission('manage', 'authors_and_contributors')
  authorsTranslate(@Body() body: Record<string, any>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.translate('authors', body ?? {}, admin?.email ?? null);
  }

  // ------------------------------------------------------------------ About Us (one record per language)
  @Get('about_us')
  @RequirePermission('read', 'about_us')
  @ApiOperation({ summary: 'About Us: the page of each language, with which one is the original' })
  aboutUs() {
    return this.pages.workspace('about_us');
  }


  @Put('about_us/translations')
  @RequirePermission('manage', 'about_us')
  aboutUsSave(@Body() body: Record<string, unknown>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.save('about_us', body ?? {}, admin?.email ?? null);
  }

  @Post('about_us/translate')
  @HttpCode(200)
  @RequirePermission('manage', 'about_us')
  aboutUsTranslate(@Body() body: Record<string, any>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return this.pages.translate('about_us', body ?? {}, admin?.email ?? null);
  }
}
