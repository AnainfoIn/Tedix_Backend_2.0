import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';

type Row = Record<string, any>;

/** Where a sponsor can be placed (sponsors.<column>, as Rails Monetization::SponsorPlacementService). */
export const SPONSOR_PLACEMENTS = {
  puzzle_mix: 'puzzle_mix',
  weekly_challenge: 'weekly_challenge',
  training_arena: 'training_arena',
  periodic_arena: 'periodic_arena',
  special_arena: 'special_arena',
  global: 'all_pages_support_promo',
  selected_page: 'selected_main_pages',
  general_logo: 'logo_on_general_page',
  dedicated_logo: 'logo_on_dedicated_space',
  notification: 'notifications_enabled',
} as const;
export type SponsorPlacement = keyof typeof SPONSOR_PLACEMENTS;
/** Rails BxBlockLeaderBoard::SponsorsController SPONSOR_TYPE_GROUPS. */
export const SPONSOR_TYPE_GROUPS: Record<'sponsor' | 'partner', string[]> = { sponsor: ['SMB', 'Corporate', 'Others'], partner: ['NonProfit', 'GOV (City Hall)'] };
const PLACEMENT_COLUMNS = Object.entries(SPONSOR_PLACEMENTS);
/** The Rails time zone: a contract runs from its first day to its last, India time. */
const TODAY = Prisma.sql`((now() AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date`;

/**
 * A sponsor shows in the app only while it is ACTIVE: its Active switch on (sponsors.status, the admin's switch: turning it
 * off hides it at the next app call) AND today inside its contract (from_date_of_contract to to_date_of_contract). Both are
 * checked on every call, nothing is cached.
 */
const ACTIVE = Prisma.sql`sp.status = true AND sp.from_date_of_contract <= ${TODAY} AND sp.to_date_of_contract >= ${TODAY}`;

@Injectable()
export class SponsorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Active sponsors for the app: of one placement (e.g. periodic_arena) and/or type group (sponsor / partner); the student's
   * city first, then their country, then the newest (as Rails).
   */
  async list(accountId: bigint, filter: { placement?: SponsorPlacement; type?: 'sponsor' | 'partner' }) {
    const column = filter.placement ? SPONSOR_PLACEMENTS[filter.placement] : null;
    if (filter.placement && !column) throw new AppError(422, 'VALIDATION_FAILED', 'Unknown placement', { placement: ['Unknown placement'] });
    const types = filter.type ? SPONSOR_TYPE_GROUPS[filter.type] : null;
    const [p] = await this.prisma.$queryRaw<Row[]>`
      SELECT country_id, city_id FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1`;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT sp.* FROM sponsors sp
      WHERE ${ACTIVE} ${column ? Prisma.sql`AND sp.${Prisma.raw(`"${column}"`)} = true` : Prisma.empty}
        ${types ? Prisma.sql`AND sp.type_of_sponsor = ANY(${types}::text[])` : Prisma.empty}
      ORDER BY CASE WHEN ${p?.city_id ?? null}::bigint IS NOT NULL AND sp.city_id = ${p?.city_id ?? null}::bigint THEN 0
                    WHEN ${p?.country_id ?? null}::bigint IS NOT NULL AND sp.country_id = ${p?.country_id ?? null}::bigint THEN 1 ELSE 2 END,
               sp.created_at DESC, sp.id`;
    return { sponsors: await this.present(rows) };
  }

  /** The active sponsors linked to each campaign (sponsor_campaigns), by campaign id. */
  async ofCampaigns(campaignIds: bigint[], _arena?: string): Promise<Map<string, ReturnType<SponsorsService['shape']>[]>> {
    const out = new Map<string, ReturnType<SponsorsService['shape']>[]>();
    if (!campaignIds.length) return out;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT sc.campaign_id, sp.* FROM sponsor_campaigns sc JOIN sponsors sp ON sp.id = sc.sponsor_id
      WHERE sc.campaign_id = ANY(${campaignIds}::bigint[]) AND ${ACTIVE}
      ORDER BY sc.campaign_id, sp.id`;
    const presented = await this.present(rows);
    rows.forEach((r, i) => {
      const key = String(r.campaign_id);
      out.set(key, [...(out.get(key) ?? []), presented[i]]);
    });
    return out;
  }

  private async present(rows: Row[]) {
    const ids = [...new Set(rows.map((r) => BigInt(r.id)))];
    const banners = ids.length
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT record_id, blob_id FROM active_storage_attachments
          WHERE record_type = 'BxBlockEducationalGamification::Sponsor' AND name = 'banner_image' AND record_id = ANY(${ids}::bigint[])`
      : [];
    const blobOf = new Map(banners.map((b) => [String(b.record_id), b.blob_id]));
    const urls = await this.storage.urlsForBlobs([...blobOf.values()]);
    return rows.map((r) => this.shape(r, blobOf.has(String(r.id)) ? urls.get(String(blobOf.get(String(r.id)))) ?? null : null));
  }

  private shape(r: Row, bannerUrl: string | null) {
    return {
      id: Number(r.id),
      name: r.name as string,
      typeOfSponsor: r.type_of_sponsor as string,
      message: (r.message ?? null) as string | null,
      messageDescription: (r.message_description ?? null) as string | null,
      ctaLink: (r.cta_link ?? null) as string | null,
      bannerUrl,
      transparentBackground: !!r.transparent_background,
      countryId: r.country_id == null ? null : Number(r.country_id),
      cityId: r.city_id == null ? null : Number(r.city_id),
      contractEndsOn: r.to_date_of_contract instanceof Date ? r.to_date_of_contract.toISOString().slice(0, 10) : String(r.to_date_of_contract),
      placements: Object.fromEntries(PLACEMENT_COLUMNS.map(([key, column]) => [key, !!r[column]])) as Record<SponsorPlacement, boolean>,
    };
  }
}
