import { hasDbChange } from '../../../common/db-changes';
import { registerHooks } from '../hooks';
import { imageSize, pngHasAlpha } from './image-size';

const truthy = (v: unknown) => v === true || v === 'true';

/** How a Shadow shows itself during a flow: all or nothing. A pattern needs its line and a transparent silhouette. */
registerHooks('shadows', {
  async validate({ prisma }, { values, files, current, input, add }) {
    const file = files.silhouette?.[0];
    if (!(await hasDbChange(prisma, 'shadowDisplay'))) {
      if (input.displayPattern || input.displayLine || file) add('base', 'Shadow display needs database change 028');
      return;
    }
    if (file?.mimetype === 'image/png' && file.size <= 5 * 1024 * 1024) {
      if (!imageSize(file.buffer)) add('silhouette', 'Silhouette could not be processed. Please upload a valid image');
      else if (!pngHasAlpha(file.buffer)) add('silhouette', 'Silhouette must have a transparent background');
    }
    if (!values.displayPattern) return;
    if (!String(values.displayLine ?? '').trim()) add('displayLine', "Line can't be blank when a display pattern is chosen");
    const attached = !!(current?.__files as Record<string, boolean> | undefined)?.silhouette && !truthy(input.removeSilhouette);
    if (!file && !attached) add('silhouette', 'Silhouette must be attached when a display pattern is chosen');
  },
});
