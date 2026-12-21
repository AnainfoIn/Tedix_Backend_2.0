import { Prisma } from '@prisma/client';
import { Place, PlaceFacts, PlaceInput } from './account.rules';

type Tx = Prisma.TransactionClient;

/**
 * The master data the place check needs (current and new country, grade, city and school ids). Shared by PATCH /me and
 * the admin panel's App Users edit, so both check a profile the same way.
 */
export async function placeFacts(tx: Tx, current: Place, input: PlaceInput): Promise<PlaceFacts> {
  const ids = (...values: Array<number | null | undefined>) => [...new Set(values.filter((v): v is number => typeof v === 'number'))];
  const list = (v: number[]) => (v.length ? Prisma.join(v) : Prisma.sql`NULL`);
  const [countries, grades, cities, schools] = await Promise.all([
    tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM account_block_countries WHERE id IN (${list(ids(current.countryId, input.countryId))})`,
    tx.$queryRaw<{ id: bigint; country_id: bigint | null }[]>`SELECT id, country_id FROM categories WHERE id IN (${list(ids(current.gradeId, input.gradeId))})`,
    tx.$queryRaw<{ id: bigint; country_id: bigint | null }[]>`SELECT id, country_id FROM account_block_cities WHERE id IN (${list(ids(current.cityId, input.cityId))})`,
    tx.$queryRaw<{ id: bigint; city_id: bigint | null }[]>`SELECT id, city_id FROM account_block_schools WHERE id IN (${list(ids(current.schoolId, input.schoolId))})`,
  ]);
  return {
    countries: new Set(countries.map((r) => Number(r.id))),
    gradeCountry: new Map(grades.filter((r) => r.country_id != null).map((r) => [Number(r.id), Number(r.country_id)])),
    cityCountry: new Map(cities.filter((r) => r.country_id != null).map((r) => [Number(r.id), Number(r.country_id)])),
    schoolCity: new Map(schools.filter((r) => r.city_id != null).map((r) => [Number(r.id), Number(r.city_id)])),
  };
}

/** Rails keeps the names next to the ids (sync_dependent_fields): the old app and the admin read them. */
export async function placeNames(tx: Tx, n: Place) {
  const name = async (sql: Prisma.Sql) => (await tx.$queryRaw<{ name: string | null }[]>(sql))[0]?.name ?? null;
  return {
    country: n.countryId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_countries WHERE id = ${n.countryId}`),
    grade: n.gradeId == null ? null : await name(Prisma.sql`SELECT name FROM categories WHERE id = ${n.gradeId}`),
    city: n.cityId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_cities WHERE id = ${n.cityId}`),
    school: n.schoolId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_schools WHERE id = ${n.schoolId}`),
  };
}
