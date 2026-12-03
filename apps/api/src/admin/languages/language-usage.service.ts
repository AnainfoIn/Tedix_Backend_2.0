import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/** Where a language is used, counted per language. Tables a database does not have count as 0. */
const USAGE = [
  { key: 'students', table: 'accounts', column: 'app_language_id' },
  { key: 'aboutUs', table: 'about_uses', column: 'language_id' },
  { key: 'exercisesWritten', table: 'exercises', column: 'original_language_id' },
  { key: 'exerciseTranslations', table: 'exercise_translations', column: 'language_id' },
  { key: 'optionTranslations', table: 'exercise_option_translations', column: 'language_id' },
  { key: 'contentTranslations', table: 'admin_content_translations', column: 'language_id' },
  { key: 'contentWritten', table: 'admin_content_languages', column: 'original_language_id' },
  { key: 'contentLanguages', table: 'bx_block_language_option_content_languages', column: 'bx_block_language_options_language_id' },
  { key: 'nameTranslations', table: 'bx_block_language_options_language_translations', column: 'language_id' },
  { key: 'contents', table: 'contents', column: 'language_id' },
] as const;

export type LanguageUsage = Record<(typeof USAGE)[number]['key'], number>;

@Injectable()
export class LanguageUsageService {
  constructor(private readonly prisma: PrismaService) {}

  /** `{ [languageId]: { students, aboutUs, … } }` for every language. */
  async usage(): Promise<Record<string, LanguageUsage>> {
    const languages = await this.prisma.$queryRawUnsafe<Array<{ id: bigint }>>('SELECT id FROM bx_block_language_options_languages');
    const empty = () => Object.fromEntries(USAGE.map((u) => [u.key, 0])) as LanguageUsage;
    const out: Record<string, LanguageUsage> = Object.fromEntries(languages.map((l) => [l.id.toString(), empty()]));
    for (const u of USAGE) {
      const [{ exists }] = await this.prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2) AS exists`,
        u.table,
        u.column,
      );
      if (!exists) continue;
      const rows = await this.prisma.$queryRawUnsafe<Array<{ id: bigint; count: number }>>(
        `SELECT "${u.column}" AS id, COUNT(*)::int AS count FROM "${u.table}" WHERE "${u.column}" IS NOT NULL GROUP BY 1`,
      );
      for (const r of rows) {
        const entry = out[r.id.toString()];
        if (entry) entry[u.key] = r.count;
      }
    }
    return out;
  }
}
