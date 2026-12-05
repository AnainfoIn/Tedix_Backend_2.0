import { Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { LanguageUsageService } from './language-usage.service';

/** Read-only: where each language is used, shown on the Languages pages before editing or deleting one. */
@AdminController('languages/usage')
export class LanguageUsageController {
  constructor(private readonly usage: LanguageUsageService) {}

  @Get()
  @RequirePermission('read', 'languages')
  @ApiOperation({ summary: 'How many students, About Us pages, exercises and translations use each language' })
  async list() {
    return { data: await this.usage.usage() };
  }
}
