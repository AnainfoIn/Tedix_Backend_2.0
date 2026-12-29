import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PLAYABLE_LESSON_SQL } from '../accounts/default-unit.service';
import { AppError } from '../common/app-error';
import { ProfileService } from '../profile/profile.service';
import { CurriculumSearchQuery, RESULTS_PER_LEVEL, SEARCH_LEVELS, SearchLevel } from './curriculum-search.schemas';

/** Text as it is compared: lower case, without the accents of the app's languages (Romanian, Hungarian, German) and French. */
const FROM = 'ăâîșşțţáéíóöőúüűäßàçèêëïôùûĂÂÎȘŞȚŢÁÉÍÓÖŐÚÜŰÄÀÇÈÊËÏÔÙÛ';
const TO = 'aaissttaeiooouuuasaceeeiouuaaissttaeiooouuuaaceeeiouu';
const fold = (value: Prisma.Sql) => Prisma.sql`translate(lower(${value}), ${FROM}, ${TO})`;
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Each level's columns, and how it joins the level above: the same links as GET /curriculum, so what is found can be opened there. */
const SOURCE: Record<SearchLevel, { id: Prisma.Sql; name: Prisma.Sql; position: Prisma.Sql; join: Prisma.Sql }> = {
  grade: { id: Prisma.sql`g.id`, name: Prisma.sql`g.name`, position: Prisma.sql`g.position`, join: Prisma.sql`FROM categories g` },
  subject: {
    id: Prisma.sql`s.id`, name: Prisma.sql`s.name`, position: Prisma.sql`NULL::int`,
    join: Prisma.sql`JOIN (SELECT DISTINCT category_id, sub_category_id FROM categories_sub_categories) gs ON gs.category_id = g.id
      JOIN sub_categories s ON s.id = gs.sub_category_id AND s.country_id = g.country_id`,
  },
  master: { id: Prisma.sql`c.id`, name: Prisma.sql`c.course_name`, position: Prisma.sql`c.position`, join: Prisma.sql`JOIN bx_block_profile_courses c ON c.category_id = g.id AND c.sub_category_id = s.id` },
  main: { id: Prisma.sql`m.id`, name: Prisma.sql`m.name`, position: Prisma.sql`m.position`, join: Prisma.sql`JOIN bx_block_profile_mains m ON m.course_id = c.id` },
  unit: { id: Prisma.sql`u.id`, name: Prisma.sql`u.name`, position: Prisma.sql`u.position`, join: Prisma.sql`JOIN bx_block_profile_units u ON u.main_id = m.id` },
  lesson: { id: Prisma.sql`l.id`, name: Prisma.sql`l.name`, position: Prisma.sql`l.position`, join: Prisma.sql`JOIN bx_block_profile_lessons l ON l.unit_id = u.id` },
};

interface FoundRow {
  level: number;
  total: number;
  id: bigint | null;
  name: string;
  /** The levels above it, from the grade down. */
  path_ids: bigint[];
  path_names: string[];
  playable: boolean;
}

/**
 * Home search: the names of the curriculum of the student's country, from grade to lesson, in one query.
 * - Match: every word is in the item's own name, whatever the case, accents and order.
 * - Order inside a level: the name itself, names that start with the text, names with a word that starts with it, the rest;
 *   then the grade the student is on, then the curriculum's own order.
 */
@Injectable()
export class CurriculumSearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly profiles: ProfileService,
  ) {}

  async search(accountId: bigint, input: CurriculumSearchQuery) {
    const p = await this.profiles.profile(this.prisma, accountId);
    if (p.country_id == null) throw new AppError(404, 'NOT_FOUND', 'Your profile has no country');
    const gradeId = (await this.selectedGrade(p.unitid, p.country_id)) ?? p.grade_id;

    const levels = input.type ? [input.type] : [...SEARCH_LEVELS];
    const page = input.type ? input.page : 1;
    const perPage = input.type ? input.perPage : RESULTS_PER_LEVEL;
    const rows = await this.find(p.country_id, gradeId, input.q, levels, (page - 1) * perPage, perPage);

    const groups = levels.flatMap((type) => {
      const found = rows.filter((r) => r.level === SEARCH_LEVELS.indexOf(type));
      if (!found.length) return [];
      const total = found[0].total;
      return [{ type, total, page, perPage, hasMore: page * perPage < total, items: found.filter((r) => r.id != null).map((r) => this.item(type, r)) }];
    });
    return { query: input.q, total: groups.reduce((n, g) => n + g.total, 0), groups };
  }

  private item(type: SearchLevel, r: FoundRow) {
    const parent = (i: number) => (i < r.path_ids.length ? { id: Number(r.path_ids[i]), name: r.path_names[i] } : null);
    return {
      id: Number(r.id),
      name: r.name,
      ...(type === 'lesson' ? { playable: r.playable } : {}),
      path: { grade: parent(0), subject: parent(1), master: parent(2), main: parent(3), unit: parent(4) },
    };
  }

  /** The grade GET /curriculum opens: the one of the selected unit (only read here: searching never assigns a unit). */
  private async selectedGrade(unitId: string | null, countryId: number): Promise<number | null> {
    if (!/^\d{1,18}$/.test(String(unitId ?? ''))) return null;
    const [u] = await this.prisma.$queryRaw<{ category_id: bigint | null }[]>`
      SELECT category_id FROM bx_block_profile_units WHERE id = ${BigInt(unitId!)} AND country_id = ${countryId}`;
    return u?.category_id == null ? null : Number(u.category_id);
  }

  /** All items of one level in the country, with their parents and what orders them as the curriculum does (position, then id). */
  private level(level: SearchLevel, countryId: number): Prisma.Sql {
    const index = SEARCH_LEVELS.indexOf(level);
    const chain = SEARCH_LEVELS.slice(0, index + 1).map((l) => SOURCE[l]);
    const above = chain.slice(0, index);
    const list = (parts: Prisma.Sql[], type: string) => Prisma.sql`ARRAY[${parts.length ? Prisma.join(parts) : Prisma.empty}]::${Prisma.raw(type)}[]`;
    const order = (l: { id: Prisma.Sql; position: Prisma.Sql }) => [Prisma.sql`COALESCE(${l.position}, 2147483647)`, l.id];
    return Prisma.sql`
      SELECT ${index}::int AS level, ${chain[index].id} AS id, ${chain[index].name}::text AS name, ${fold(chain[index].name)} AS key, g.id AS grade_id,
             ${list(above.map((l) => l.id), 'bigint')} AS path_ids, ${list(above.map((l) => l.name), 'text')} AS path_names,
             ${list(order(SOURCE.grade), 'bigint')} AS grade_order, ${index ? Prisma.sql`s.name::text` : Prisma.sql`NULL::text`} AS subject_name,
             ${list(chain.slice(1).flatMap(order), 'bigint')} AS item_order
      ${Prisma.join(chain.map((l) => l.join), ' ')}
      WHERE g.country_id = ${countryId}`;
  }

  /**
   * One page of each level, with the level's total (a page past the end: the total, and one row without id). MATERIALIZED: the
   * levels are joined and folded once, then filtered; filtered while joining, a large curriculum took several times as long.
   */
  private find(countryId: number, gradeId: number | null, q: string, levels: SearchLevel[], skip: number, take: number) {
    const words = q.split(' ').map((w) => `%${likeText(w)}%`);
    return this.prisma.$queryRaw<FoundRow[]>`
      WITH search AS (
        SELECT ${fold(Prisma.sql`${q}::text`)} AS text, ${fold(Prisma.sql`${likeText(q)}::text`)} AS pattern,
               ARRAY(SELECT ${fold(Prisma.sql`w`)} FROM unnest(${words}::text[]) w) AS words
      ),
      items AS MATERIALIZED (${Prisma.join(levels.map((level) => this.level(level, countryId)), ' UNION ALL ')}),
      ranked AS (
        SELECT i.*, (COUNT(*) OVER (PARTITION BY i.level))::int AS total,
               (ROW_NUMBER() OVER (PARTITION BY i.level ORDER BY
                 CASE WHEN i.key = s.text THEN 0 WHEN i.key LIKE s.pattern || '%' THEN 1 WHEN i.key LIKE '% ' || s.pattern || '%' THEN 2 ELSE 3 END,
                 (i.grade_id = ${gradeId}::bigint) DESC NULLS LAST, i.grade_order, i.subject_name, i.item_order))::int AS n
        FROM items i CROSS JOIN search s
        WHERE i.key LIKE ALL (s.words)
      ),
      totals AS (SELECT level, MAX(total) AS total FROM ranked GROUP BY level)
      SELECT t.level, t.total, r.id, r.name, r.path_ids, r.path_names,
             CASE WHEN r.level = ${SEARCH_LEVELS.indexOf('lesson')} THEN (SELECT ${PLAYABLE_LESSON_SQL} FROM bx_block_profile_lessons l WHERE l.id = r.id) ELSE false END AS playable
      FROM totals t LEFT JOIN ranked r ON r.level = t.level AND r.n > ${skip} AND r.n <= ${skip + take}
      ORDER BY t.level, r.n`;
  }
}
