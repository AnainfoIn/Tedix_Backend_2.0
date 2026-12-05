import { Inject, Injectable } from '@nestjs/common';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';

/** Signup roles: Student can sign up now; Teacher is listed but not open yet. */
export const SIGNUP_ROLES: Record<string, { signupEnabled: boolean; order: number }> = {
  student: { signupEnabled: true, order: 0 },
  teacher: { signupEnabled: false, order: 1 },
};

/** Emoji flag from a 2-letter country code (RO → 🇷🇴). */
export const flagOf = (alpha2: string | null) =>
  alpha2 && /^[A-Za-z]{2}$/.test(alpha2) ? String.fromCodePoint(...[...alpha2.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : null;

/** Lists the app needs before sign-in (read-only, public). */
@Injectable()
export class MasterDataService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async languages() {
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string; language_code: string; emoji_flag: string }[]>`
      SELECT id, name, language_code, emoji_flag FROM bx_block_language_options_languages ORDER BY id`;
    const fallback = this.env.app.defaultLanguageName.toLowerCase();
    return rows.map((r) => ({ id: Number(r.id), name: r.name, code: r.language_code, flag: r.emoji_flag, isDefault: r.name.toLowerCase() === fallback }));
  }

  async roles() {
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`SELECT id, name FROM roles WHERE LOWER(name) IN ('student', 'teacher')`;
    return rows
      .map((r) => ({ id: Number(r.id), name: r.name, signupEnabled: SIGNUP_ROLES[r.name.toLowerCase()].signupEnabled }))
      .sort((a, b) => SIGNUP_ROLES[a.name.toLowerCase()].order - SIGNUP_ROLES[b.name.toLowerCase()].order);
  }

  async countries() {
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string; alpha2: string; alpha3: string; country_code: string }[]>`
      SELECT id, name, alpha2, alpha3, country_code FROM account_block_countries ORDER BY name`;
    const preferred = this.env.app.defaultCountryAlpha2;
    return rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      alpha2: r.alpha2,
      alpha3: r.alpha3,
      phoneCode: r.country_code,
      flag: flagOf(r.alpha2),
      isDefault: r.alpha2?.toUpperCase() === preferred,
    }));
  }

  async cities(countryId: number, search?: string) {
    await this.mustExist('account_block_countries', countryId, 'Country');
    const q = search?.trim() ? `%${search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT id, name FROM account_block_cities
      WHERE country_id = ${countryId} AND (${q}::text IS NULL OR name ILIKE ${q})
      ORDER BY name, id`;
    return rows.map((r) => ({ id: Number(r.id), name: r.name, countryId }));
  }

  async grades(countryId: number) {
    await this.mustExist('account_block_countries', countryId, 'Country');
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT id, name FROM categories WHERE country_id = ${countryId} ORDER BY COALESCE(position, 0), id`;
    return rows.map((r) => ({ id: Number(r.id), name: r.name, countryId }));
  }

  async schools(cityId: number) {
    await this.mustExist('account_block_cities', cityId, 'City');
    const rows = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT id, name FROM account_block_schools WHERE city_id = ${cityId} ORDER BY name, id`;
    return rows.map((r) => ({ id: Number(r.id), name: r.name, cityId }));
  }

  private async mustExist(table: 'account_block_countries' | 'account_block_cities', id: number, label: string) {
    const rows =
      table === 'account_block_countries'
        ? await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM account_block_countries WHERE id = ${id}`
        : await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM account_block_cities WHERE id = ${id}`;
    if (!rows.length) throw new AppError(404, 'NOT_FOUND', `${label} not found`);
  }
}
