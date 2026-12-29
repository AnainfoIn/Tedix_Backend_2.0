import { Delete, Logger, NotFoundException, Param } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { ShareImagesService } from '../../app-api/shares-and-feedback/share-images.service';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';

/** Admin › Shares › Remove image. */
@AdminController('share_records')
export class ShareImageController {
  private readonly logger = new Logger('ShareImages');

  constructor(private readonly images: ShareImagesService) {}

  @Delete(':id/image')
  @RequirePermission('manage', 'share_records')
  @ApiOperation({ summary: 'Remove the public image of a share', description: 'Its link stops working at once. `fileDeleted` false: the storage did not confirm the deletion yet; the server tries again until it does. The share and its XP stay.' })
  async remove(@Param('id') id: string) {
    const shareId = parseId(id);
    const done = await this.images.removeForShare(shareId);
    if (!done) throw new NotFoundException('This share has no image');
    this.logger.log(`Image of share ${shareId} removed by an admin${done.fileDeleted ? '' : ' (its file is still to be deleted)'}`);
    return { data: { removed: true, fileDeleted: done.fileDeleted } };
  }
}
