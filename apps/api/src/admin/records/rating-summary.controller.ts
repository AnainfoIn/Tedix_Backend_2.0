import { Get, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { ListQueryDocs } from './records-swagger';
import { RESOURCES } from './defs';
import { RecordsService } from './records.service';

const RATINGS = RESOURCES.find((r) => r.key === 'ratings')!;

/** The numbers above Admin › Ratings: every rating of the filtered list, counted in the database. */
@AdminController('ratings_summary')
export class RatingSummaryController {
  constructor(private readonly records: RecordsService) {}

  @Get()
  @RequirePermission('read', RATINGS.permission)
  @ApiOperation({ summary: 'Ratings: average and number per star, with the filters of the list', description: 'A rating without stars (0, previous app) counts in `total` only.' })
  @ListQueryDocs(RATINGS.fields.filter((f) => f.filter).map((f) => f.name))
  async summary(@Query() filters: Record<string, unknown>) {
    const counts = await this.records.countsBy(RATINGS, 'rate', { filters });
    const stars = [1, 2, 3, 4, 5].map((n) => ({ stars: n, count: counts.find((c) => Number(c.value) === n)?.count ?? 0 }));
    const rated = stars.reduce((n, s) => n + s.count, 0);
    return {
      data: {
        total: counts.reduce((n, c) => n + c.count, 0),
        rated,
        average: rated ? Math.round((stars.reduce((n, s) => n + s.stars * s.count, 0) / rated) * 100) / 100 : null,
        stars,
      },
    };
  }
}
