import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { hashOf, isCopy } from '../../admin/translations/translations.service';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AppError } from '../common/app-error';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion } from '../tokens/token-policy';
import { safeHtml } from './safe-html';

type Row = Record<string, any>;
interface Language {
  id: number;
  name: string;
  code: string;
}
interface Translation {
  value: string;
  status: string;
  sourceHash: string | null;
  updatedAt: Date | null;
}

const TERMS_TABLE = 'bx_block_terms_and_conditions_terms_and_conditions';
/** Terms are a legal text: machine translations are never shown, only texts written or checked by an admin. */
const TERMS_STATUSES = new Set(['edited', 'reviewed']);

/**
 * The app's info pages, as the 2.0 admin manages them (Admin > Legal & About): the Romanian text is the original and
 * every other language is its translation (admin_content_translations). A translation is shown when it exists and is
 * not outdated (written for the current original); otherwise the Romanian original is shown with `fallback: true`.
 * About Us: pages saved per language in the old admin count as that language's translation until a new one is saved
 * (as the admin shows them), unless they are a copy of the Romanian text. Terms: only the published version (never the
 * draft), and only translations an admin wrote or checked. Authors & Contributors: as About Us, without old pages.
 */
@Injectable()
export class PagesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly access: AccessTokenService,
    private readonly tokens: AuthTokensService,
    private readonly accounts: AccountsRepository,
  ) {}

  /**
   * The app language of the account that is signed in, for a call that names no language. The pages are public, so a token
   * that is missing, expired or ended is no error: undefined (then Romanian).
   */
  async accountLanguage(authorization?: string): Promise<number | undefined> {
    if (!authorization?.startsWith('Bearer ') || !this.env.app.jwtSecret) return undefined;
    const claims = this.access.verify(authorization.slice(7).trim());
    if (!claims) return undefined;
    const account = await this.accounts.findById(this.prisma, BigInt(claims.sub));
    if (!account?.app_language_id || passwordVersion(account.password_digest) !== claims.pv || !(await this.tokens.sessionActive(claims.sid))) return undefined;
    const [language] = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM bx_block_language_options_languages WHERE id = ${account.app_language_id}`;
    return language && Number(language.id);
  }

  async aboutUs(languageId?: number) {
    const { requested, original: ro } = await this.languages(languageId);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id, language_id, content, updated_at FROM about_uses WHERE language_id IS NOT NULL ORDER BY id`;
    const original = rows.find((r) => Number(r.language_id) === ro.id);
    const legacy = rows.find((r) => Number(r.language_id) === requested.id);
    if (!original) {
      // No Romanian original yet: only an old page of the requested language can be shown.
      if (!legacy) throw notFound('About Us');
      return this.answer('about_us', legacy.content, requested, requested, false, legacy.updated_at);
    }
    if (requested.id === ro.id) return this.answer('about_us', original.content, ro, requested, false, original.updated_at);
    const t = await this.translation('about_us', Number(original.id), 'content', requested.id);
    if (t && !outdated(t, original.content)) return this.answer('about_us', t.value, requested, requested, false, t.updatedAt);
    if (!t && legacy?.content?.trim() && !isCopy(legacy.content, original.content)) return this.answer('about_us', legacy.content, requested, requested, false, legacy.updated_at);
    return this.answer('about_us', original.content, ro, requested, true, original.updated_at);
  }

  async authors(languageId?: number) {
    const { requested, original: ro } = await this.languages(languageId);
    const [row] = await this.prisma.$queryRaw<Row[]>`SELECT id, content, updated_at FROM authors_and_contributors ORDER BY id LIMIT 1`;
    if (!row?.content?.trim()) throw notFound('The Authors & Contributors');
    if (requested.id === ro.id) return this.answer('authors', row.content, ro, requested, false, row.updated_at);
    const t = await this.translation('authors', Number(row.id), 'content', requested.id);
    if (t && !outdated(t, row.content)) return this.answer('authors', t.value, requested, requested, false, t.updatedAt);
    return this.answer('authors', row.content, ro, requested, true, row.updated_at);
  }

  async terms(languageId?: number) {
    const { requested, original: ro } = await this.languages(languageId);
    const [row] = await this.prisma.$queryRawUnsafe<Row[]>(`SELECT id, description, start_date, updated_at FROM ${TERMS_TABLE} ORDER BY id LIMIT 1`);
    if (!row || !String(row.description ?? '').trim()) throw notFound('The Terms & Conditions');
    const live = String(row.description);
    const extra = { publishedAt: iso(row.start_date ?? row.updated_at), version: await this.termsVersion(Number(row.id), live) };
    if (requested.id !== ro.id) {
      const t = await this.translation('terms', Number(row.id), 'description', requested.id);
      if (t && TERMS_STATUSES.has(t.status) && !outdated(t, live) && t.value.trim()) {
        return { ...this.answer('terms', t.value, requested, requested, false, t.updatedAt), ...extra };
      }
      return { ...this.answer('terms', live, ro, requested, true, row.updated_at), ...extra };
    }
    return { ...this.answer('terms', live, ro, requested, false, row.updated_at), ...extra };
  }

  private answer(page: 'about_us' | 'authors' | 'terms', html: string, shown: Language, requested: Language, fallback: boolean, updatedAt: unknown) {
    return { page, content: safeHtml(html), language: shown, requestedLanguageId: requested.id, fallback, updatedAt: iso(updatedAt) };
  }

  /** The requested language (Romanian when none is given) and the original language, Romanian. */
  private async languages(languageId?: number) {
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string; language_code: string | null }[]>`
      SELECT id, name, language_code FROM bx_block_language_options_languages ORDER BY id`;
    const all: Language[] = rows.map((r) => ({ id: Number(r.id), name: r.name, code: r.language_code ?? '' }));
    const original =
      all.find((l) => /^roman/i.test(l.name) || /^RO/i.test(l.code)) ?? all.find((l) => l.name.toLowerCase() === this.env.app.defaultLanguageName.toLowerCase());
    if (!original) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Romanian, the original language of these pages, is not set up.');
    let requested = original;
    if (languageId !== undefined) {
      const found = all.find((l) => l.id === languageId);
      if (!found) throw new AppError(422, 'VALIDATION_FAILED', 'Choose a valid language', { languageId: ['Choose a valid language'] });
      requested = found;
    }
    return { requested, original };
  }

  private translationsReady = false;

  /** The admin creates admin_content_translations when it first opens a translation page; before that there are none. */
  private async hasTranslations(): Promise<boolean> {
    if (this.translationsReady) return true;
    const [r] = await this.prisma.$queryRaw<{ ok: boolean }[]>`SELECT to_regclass('admin_content_translations') IS NOT NULL AS ok`;
    this.translationsReady = !!r?.ok;
    return this.translationsReady;
  }

  private async translation(itemType: 'about_us' | 'authors' | 'terms', itemId: number, field: string, languageId: number): Promise<Translation | null> {
    if (!(await this.hasTranslations())) return null;
    const [t] = await this.prisma.$queryRaw<{ value: string | null; status: string | null; source_hash: string | null; updated_at: Date | null }[]>`
      SELECT value, status, source_hash, updated_at FROM admin_content_translations
      WHERE item_type = ${itemType} AND item_id = ${itemId} AND field = ${field} AND language_id = ${languageId}`;
    if (!t || !t.value?.trim()) return null;
    return { value: t.value, status: t.status ?? 'auto', sourceHash: t.source_hash, updatedAt: t.updated_at };
  }

  /**
   * A fingerprint of the published terms students can see: the Romanian text and every translation that is shown (written
   * or checked by an admin, and current). It changes when new terms are published, not when a hidden machine translation
   * changes.
   */
  private async termsVersion(id: number, live: string): Promise<string> {
    let shown: Array<[number, string]> = [];
    if (await this.hasTranslations()) {
      const rows = await this.prisma.$queryRaw<{ language_id: bigint; value: string | null; status: string | null; source_hash: string | null }[]>`
        SELECT language_id, value, status, source_hash FROM admin_content_translations
        WHERE item_type = 'terms' AND item_id = ${id} AND field = 'description' ORDER BY language_id`;
      shown = rows
        .filter((r) => r.value?.trim() && TERMS_STATUSES.has(r.status ?? 'auto') && !outdated({ value: r.value, status: r.status ?? 'auto', sourceHash: r.source_hash, updatedAt: null }, live))
        .map((r) => [Number(r.language_id), r.value!]);
    }
    return createHash('sha256').update(JSON.stringify([live, shown])).digest('hex').slice(0, 16);
  }
}

/** Written for an older original (the admin's "outdated"). */
const outdated = (t: Translation, original: string) => !!t.sourceHash && t.sourceHash !== hashOf(original);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} page is not available yet.`);
