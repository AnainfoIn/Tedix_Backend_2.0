import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { throwIfErrors } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { claudeConfigured } from '../latex/claude';
import { ITEM_FIELDS, Language, PAGE_TYPES, PageType, Status, TranslationsService, hashOf } from './translations.service';

/**
 * Language tabs of the app pages, the workflow of micro lessons and exercises: the Romanian record
 * is always the original, and every other language is a translation linked to it (stored in
 * admin_content_translations, with its status: machine translation, edited, approved, outdated).
 *
 * - About Us and Authors & Contributors: saved changes are live at once.
 * - Terms & Conditions: edits go to a draft (its Romanian text and translations, stored as
 *   "terms_draft" next to the published ones). Students keep seeing the published version until
 *   an admin publishes the draft; publishing replaces the text and translations in one step and
 *   records the time in start_date ("Published on"). The validity period is not used any more.
 */

type Row = Record<string, any>;
const STATUSES: Status[] = ['auto', 'edited', 'reviewed'];
const TERMS_TABLE = 'bx_block_terms_and_conditions_terms_and_conditions';
const plain = (html: unknown) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export interface PageTranslation {
  itemType: string;
  itemId: number;
  field: string;
  languageId: number;
  value: string;
  status: Status;
  outdated: boolean;
  updatedBy: string | null;
  updatedAt: unknown;
  /** About Us: the text comes from the old per-language About Us page (not yet saved as a translation). */
  legacy?: boolean;
}

export function pageType(value: string): PageType {
  if (!(PAGE_TYPES as string[]).includes(value)) throw new BadRequestException('Unknown page');
  return value as PageType;
}

@Injectable()
export class PageTranslationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly translations: TranslationsService,
  ) {}

  /** Romanian: the original language of every app page. */
  private romanian(languages: Language[]): Language {
    const ro = languages.find((l) => /^roman/i.test(l.name) || /^RO/i.test(l.code));
    if (!ro) throw new BadRequestException('Add Romanian under Languages: it is the original language of these pages.');
    return ro;
  }

  async workspace(type: PageType) {
    await this.translations.ensureReady();
    const languages = await this.translations.languages();
    const ro = this.romanian(languages);
    const base = { languages, originalLanguageId: ro.id, aiConfigured: claudeConfigured() };
    if (type === 'terms') return { data: { ...base, ...(await this.terms(ro)) } };
    if (type === 'about_us') return { data: { ...base, ...(await this.aboutUs(ro, languages)), publishing: undefined } };
    const [row] = await this.prisma.$queryRawUnsafe<Row[]>('SELECT id, content, created_at, updated_at FROM authors_and_contributors ORDER BY id LIMIT 1');
    if (!row) throw new NotFoundException('Write Authors & Contributors first, then translate it.');
    const id = Number(row.id);
    const fields = { content: row.content as string | null };
    const translations: PageTranslation[] = (await this.translations.translationsOf([{ type: 'authors', id, fields }])).filter((t) => t.languageId !== ro.id);
    return { data: { ...base, item: { type, id, ...fields } as Row & { id: number }, fields: ['content'], translations, record: this.record(row), publishing: undefined } };
  }

  /** One language's translation. An empty text clears it. */
  async save(type: PageType, body: Record<string, unknown>, by: string | null) {
    const { data } = await this.workspace(type);
    const languageId = Number(body.languageId);
    if (!data.languages.some((l) => l.id === languageId)) throw new BadRequestException('Unknown language');
    if (languageId === data.originalLanguageId) throw new BadRequestException('Romanian is the original: edit it with the Edit button.');
    const status = STATUSES.includes(body.status as Status) ? (body.status as Status) : 'edited';
    const item = data.item as Row;
    if (type === 'about_us') {
      const id = this.aboutId(item);
      const content = typeof body.content === 'string' ? body.content.trim() : typeof body.value === 'string' ? body.value.trim() : '';
      if (!plain(content)) {
        await this.translations.removeTranslation('about_us', id, 'content', languageId);
        return this.workspace(type);
      }
      this.checkAbout(content);
      await this.translations.upsert('about_us', id, 'content', languageId, content, status, hashOf(item.content), by);
      return this.workspace(type);
    }
    const value = typeof body.value === 'string' ? body.value.trim() : '';
    if (type === 'terms') {
      await this.startDraft(data);
      if (!plain(value)) await this.translations.removeTranslation('terms_draft', item.id, 'description', languageId);
      else await this.translations.upsert('terms_draft', item.id, 'description', languageId, value, status, hashOf(item.description), by);
      return this.workspace(type);
    }
    if (!plain(value)) {
      await this.translations.removeTranslation('authors', item.id, 'content', languageId);
      return this.workspace(type);
    }
    if (value.length > 5000) throwIfErrors({ value: ['At most 5000 characters (formatting included)'] });
    await this.translations.upsert('authors', item.id, 'content', languageId, value, status, hashOf(item.content), by);
    return this.workspace(type);
  }

  /** Machine translation of the Romanian original into the chosen languages; own wording is kept unless `replaceEdited`. */
  async translate(type: PageType, body: { languageIds?: unknown; replaceEdited?: boolean }, by: string | null) {
    const { data } = await this.workspace(type);
    const item = data.item as Row;
    const ro = data.languages.find((l) => l.id === data.originalLanguageId)!;
    const targets = (Array.isArray(body.languageIds) ? body.languageIds.map(Number) : []).filter((l) => l !== ro.id && data.languages.some((x) => x.id === l));
    if (!targets.length) throw new BadRequestException('Choose at least one language to translate into');
    const source: Record<string, string> = {};
    for (const f of data.fields) {
      const v = item[f];
      if (typeof v === 'string' && plain(v)) source[f] = v;
    }
    if (!Object.keys(source).length) throw new BadRequestException('The Romanian original is empty: write it first.');
    if (type === 'terms') await this.startDraft(data);
    const itemType = type === 'terms' ? 'terms_draft' : type;
    const itemId = type === 'about_us' ? this.aboutId(item) : (item.id as number);
    const results: Array<{ languageId: number; translated: number; kept: number; error?: string }> = [];
    for (const languageId of targets) {
      const language = data.languages.find((l) => l.id === languageId)!;
      const own = (data.translations as PageTranslation[]).some((t) => t.languageId === languageId && t.status !== 'auto');
      if (own && !body.replaceEdited) {
        results.push({ languageId, translated: 0, kept: 1 });
        continue;
      }
      try {
        const answer = await this.translations.translateBatch(source, ro.name, language.name);
        const out = Object.entries(source).filter(([f]) => typeof answer[f] === 'string' && answer[f].trim());
        if (out.length !== Object.keys(source).length) throw new Error('The translation came back incomplete');
        if (type === 'about_us') this.checkAbout(answer.content.trim());
        for (const [f, original] of out) await this.translations.upsert(itemType, itemId, f, languageId, answer[f].trim(), 'auto', hashOf(original), by);
        results.push({ languageId, translated: 1, kept: 0 });
      } catch (e) {
        results.push({ languageId, translated: 0, kept: 0, error: (e as Error).message });
      }
    }
    return { ...(await this.workspace(type)), results };
  }

  // ------------------------------------------------------------------ Terms & Conditions: draft and publish

  /** Saves the Romanian text of the draft. */
  async saveTermsOriginal(body: Record<string, unknown>, by: string | null) {
    const value = typeof body.value === 'string' ? body.value.trim() : '';
    if (!plain(value)) throwIfErrors({ value: ['Write the terms'] });
    if (value.length > 100000) throwIfErrors({ value: ['At most 100000 characters (formatting included)'] });
    const { data } = await this.workspace('terms');
    await this.startDraft(data);
    await this.translations.upsert('terms_draft', (data.item as Row).id, 'description', data.originalLanguageId, value, 'edited', hashOf(value), by);
    return this.workspace('terms');
  }

  /** Drops the draft: the tabs show the published version again. */
  async discardTermsDraft() {
    const { data } = await this.workspace('terms');
    await this.prisma.$executeRawUnsafe(`DELETE FROM admin_content_translations WHERE item_type = 'terms_draft' AND item_id = $1`, (data.item as Row).id);
    return this.workspace('terms');
  }

  /**
   * Makes the draft the version students see: the Romanian text, and the translations as they are
   * in the draft (a language cleared in the draft is removed). `draftHash` must match the draft the
   * admin confirmed, so a change made meanwhile by someone else is not published unseen.
   */
  async publishTerms(body: Record<string, unknown>) {
    const { data } = await this.workspace('terms');
    const p = data.publishing!;
    if (!p.draft.changed) throw new BadRequestException('There are no changes to publish.');
    if (body.draftHash !== p.draft.hash) throw new ConflictException('The draft changed since you opened the confirmation. Check it again, then publish.');
    const item = data.item as Row;
    const id = item.id as number;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE ${TERMS_TABLE} SET description = $1, start_date = now(), updated_at = now() WHERE id = $2`, item.description, id);
      await tx.$executeRawUnsafe(`DELETE FROM admin_content_translations WHERE item_type = 'terms' AND item_id = $1`, id);
      await tx.$executeRawUnsafe(
        `INSERT INTO admin_content_translations (item_type, item_id, field, language_id, value, status, source_hash, updated_by, created_at, updated_at)
         SELECT 'terms', item_id, field, language_id, value, status, source_hash, updated_by, now(), now()
         FROM admin_content_translations WHERE item_type = 'terms_draft' AND item_id = $1 AND language_id <> $2`,
        id,
        data.originalLanguageId,
      );
      await tx.$executeRawUnsafe(`DELETE FROM admin_content_translations WHERE item_type = 'terms_draft' AND item_id = $1`, id);
    });
    return this.workspace('terms');
  }

  private async terms(ro: Language) {
    const [row] = await this.prisma.$queryRawUnsafe<Row[]>(`SELECT id, description, start_date, created_at, updated_at FROM ${TERMS_TABLE} ORDER BY id LIMIT 1`);
    if (!row) throw new NotFoundException('Write the first version of the Terms & Conditions, then translate it.');
    const id = Number(row.id);
    const live = (row.description as string) ?? '';
    const published: PageTranslation[] = (await this.translations.translationsOf([{ type: 'terms', id, fields: { description: live } }])).filter((t) => t.languageId !== ro.id);
    const [draftRow] = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT value, updated_by, updated_at FROM admin_content_translations WHERE item_type = 'terms_draft' AND item_id = $1 AND field = 'description' AND language_id = $2`,
      id,
      ro.id,
    );
    const draftText = draftRow ? (draftRow.value as string) : live;
    const translations: PageTranslation[] = draftRow
      ? (await this.translations.translationsOf([{ type: 'terms_draft', id, fields: { description: draftText } }])).filter((t) => t.languageId !== ro.id)
      : published;

    // What publishing would change, per language.
    const changes: Array<{ languageId: number; change: 'text' | 'added' | 'updated' | 'removed' | 'approved' }> = [];
    if (draftRow) {
      if (draftText !== live) changes.push({ languageId: ro.id, change: 'text' });
      const langs = [...new Set([...published, ...translations].map((t) => t.languageId))].sort((a, b) => a - b);
      for (const l of langs) {
        const before = published.find((t) => t.languageId === l);
        const after = translations.find((t) => t.languageId === l);
        if (!before && after) changes.push({ languageId: l, change: 'added' });
        else if (before && !after) changes.push({ languageId: l, change: 'removed' });
        else if (before && after && before.value !== after.value) changes.push({ languageId: l, change: 'updated' });
        else if (before && after && before.status !== after.status) changes.push({ languageId: l, change: 'approved' });
      }
    }
    const hash = hashOf(JSON.stringify([draftText, translations.map((t) => [t.languageId, t.value, t.status]).sort()]));
    return {
      item: { type: 'terms' as const, id, description: draftText } as Row & { id: number },
      fields: ['description'],
      translations,
      record: this.record(row),
      publishing: {
        live: { description: live, publishedAt: row.start_date, translations: published.map((t) => ({ languageId: t.languageId, value: t.value, status: t.status })) },
        draft: {
          exists: !!draftRow,
          changed: changes.length > 0,
          changes,
          hash,
          updatedBy: (draftRow?.updated_by as string) ?? null,
          updatedAt: draftRow?.updated_at ?? null,
        },
      },
    };
  }

  /** Copies the published version into the draft the first time it is edited. */
  private async startDraft(data: { item: Row; originalLanguageId: number; publishing?: { draft: { exists: boolean } } }) {
    if (data.publishing?.draft.exists) return;
    const id = data.item.id as number;
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO admin_content_translations (item_type, item_id, field, language_id, value, status, source_hash, updated_by, created_at, updated_at)
       SELECT 'terms_draft', item_id, field, language_id, value, status, source_hash, updated_by, now(), now()
       FROM admin_content_translations WHERE item_type = 'terms' AND item_id = $1
       ON CONFLICT (item_type, item_id, field, language_id) DO NOTHING`,
      id,
    );
    const live = String(data.item.description ?? '');
    await this.translations.upsert('terms_draft', id, 'description', data.originalLanguageId, live, 'edited', hashOf(live), null);
  }

  // ------------------------------------------------------------------ About Us

  /** The Romanian About Us record is the original; older pages of other languages show as their translation until one is saved. */
  private async aboutUs(ro: Language, languages: Language[]) {
    const rows = await this.prisma.$queryRawUnsafe<Row[]>('SELECT id, language_id, title, content, created_at, updated_at FROM about_uses WHERE language_id IS NOT NULL ORDER BY id');
    const original = rows.find((r) => Number(r.language_id) === ro.id);
    if (!original) {
      return { item: { type: 'about_us' as const, id: null, content: null } as unknown as Row & { id: number }, fields: ITEM_FIELDS.about_us, translations: [] as PageTranslation[], record: null };
    }
    const id = Number(original.id);
    const fields = { content: original.content as string | null };
    // Only the text is translated; title translations saved earlier are ignored.
    const translations: PageTranslation[] = (await this.translations.translationsOf([{ type: 'about_us', id, fields }])).filter((t) => t.languageId !== ro.id && t.field === 'content');
    for (const r of rows) {
      const l = Number(r.language_id);
      if (l === ro.id || translations.some((t) => t.languageId === l) || !languages.some((x) => x.id === l)) continue;
      for (const field of ITEM_FIELDS.about_us) {
        translations.push({ itemType: 'about_us', itemId: id, field, languageId: l, value: r[field] ?? '', status: 'edited', outdated: false, updatedBy: null, updatedAt: r.updated_at, legacy: true });
      }
    }
    return { item: { type: 'about_us' as const, id, ...fields } as Row & { id: number }, fields: ITEM_FIELDS.about_us, translations, record: this.record(original) };
  }

  private aboutId(item: Row): number {
    if (!item.id) throw new BadRequestException('Write the Romanian About Us page first: the other languages are its translations.');
    return item.id as number;
  }

  /** The About Us text rule of Rails (the page has no title in the admin). */
  private checkAbout(content: string) {
    const errors: Record<string, string[]> = {};
    if (content.length < 10 || content.length > 5000 || !plain(content)) errors.content = ['Text: 10–5000 characters (formatting included)'];
    throwIfErrors(errors);
  }

  private record(row: Row) {
    return { id: Number(row.id), createdAt: row.created_at, updatedAt: row.updated_at };
  }
}
