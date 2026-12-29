import { Body, Get, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiProduces, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { loadEnv } from '../../config/env';
import { APP_API_PREFIX, APP_TAGS, AppApiController, AppAuth } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ZodPipe } from '../common/validation';
import { gonePage, MAX_IMAGE_BYTES, publicOrigin, sharePage } from './share-images.rules';
import { savedShareImageSchema, shareImageSchema, shareItemSchema } from './share-images.schemas';
import { ShareImagesService, StoredShareImage } from './share-images.service';
import { SHARE_FLOWS, SHARE_TYPES } from './sharing.rules';

const LINKS = {
  shareUrl: 'https://api.example.com/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8', imageUrl: 'https://api.example.com/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8.jpg', width: 1200, height: 630,
};
const ITEM: Record<'type' | 'flow' | 'sessionId' | 'exerciseId', { type: string; enum?: string[]; description?: string }> = {
  type: { type: 'string', enum: [...SHARE_TYPES], description: 'As in `POST /shares`' },
  flow: { type: 'string', enum: [...SHARE_FLOWS] },
  sessionId: { type: 'integer', description: 'The session id of that flow' },
  exerciseId: { type: 'integer', description: 'EXERCISE_IMAGE only (required there)' },
};

const linksOf = (req: Request, image: StoredShareImage) => {
  const shareUrl = `${publicOrigin(loadEnv().app.apiPublicUrl, req.protocol, req.get('host') ?? 'localhost')}/${APP_API_PREFIX}/s/${image.code}`;
  return { shareUrl, imageUrl: `${shareUrl}.${image.contentType === 'image/png' ? 'png' : 'jpg'}`, width: image.width, height: image.height };
};

/** Public links for shared images. Registered students only: a guest shares the picture itself (403 ACCOUNT_REQUIRED here). */
@AppApiController('share-images', APP_TAGS.sharesAndFeedback)
@AppAuth()
export class ShareImagesController {
  constructor(private readonly images: ShareImagesService) {}

  @Get()
  @ApiOperation({
    summary: 'The share link of an exercise or result, if it has one',
    description: 'Call it first: with an answer, use its links and send no image. `data` is null when there is none yet: make the image, then `POST /share-images`.',
  })
  @ApiQuery({ name: 'type', schema: ITEM.type })
  @ApiQuery({ name: 'flow', schema: ITEM.flow })
  @ApiQuery({ name: 'sessionId', schema: ITEM.sessionId })
  @ApiQuery({ name: 'exerciseId', required: false, schema: ITEM.exerciseId })
  @ApiData(200, 'The links, or null', shareImageSchema.nullable(), LINKS)
  @ApiErrors([[403, 'ACCOUNT_REQUIRED', 'Guests share the image directly, without a link']])
  async find(@Query(new ZodPipe(shareItemSchema)) item: z.output<typeof shareItemSchema>, @CurrentPrincipal() me: AppPrincipal, @Req() req: Request) {
    const image = await this.images.find(me.accountId, item);
    return { data: image && linksOf(req, image) };
  }

  @Post()
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 8 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    required: true,
    schema: {
      type: 'object', required: ['image', 'type', 'flow', 'sessionId'],
      properties: { image: { type: 'string', format: 'binary', description: 'JPG or PNG, up to 1 MB, each side 200 to 3000 px. Best for previews: 1200 x 630 JPG under 600 KB' }, ...ITEM },
    },
  })
  @ApiOperation({
    summary: 'Give an exercise or result image a public link',
    description:
      'For "Copy link" and social buttons, or where the share sheet takes no files. No XP and no share is saved here: call `POST /shares` once the student has shared. ' +
      'One image per student and item (session + type, and exercise): when there is one already, also from a second tap or device at the same moment, it answers its links (200, `created: false`) and stores nothing. A cut-off image is refused. ' +
      'The links do not expire; they stop when the account is deleted or Tedix removes the image. **Anyone with the link sees the picture: never put the student\'s name, email or photo in it.** ' +
      'At most 50 new images in 24 hours.',
  })
  @ApiData(201, 'Stored: the new links', savedShareImageSchema, { ...LINKS, created: true })
  @ApiData(200, 'It had an image already: the same links as before', savedShareImageSchema, { ...LINKS, created: false })
  @ApiErrors([
    [403, 'ACCOUNT_REQUIRED', 'Guests share the image directly, without a link'],
    [404, 'NOT_FOUND', 'No such session of this flow for the student, or the exercise is not in it'],
    [409, 'SESSION_NOT_COMPLETED', 'RESULT: the session is not finished yet'],
    [400, 'INVALID_REQUEST', 'A file in another field than `image`, or more than one'],
    [413, 'INVALID_REQUEST', 'The image is larger than 1 MB'],
    [429, 'RATE_LIMITED', 'Too many requests, or 50 new images in 24 hours (`retryAfterSeconds`)'],
    [500, 'INTERNAL_ERROR', 'The storage did not take the image: nothing was saved, send it again'],
    [503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server'],
  ])
  async save(
    @Body(new ZodPipe(shareItemSchema)) item: z.output<typeof shareItemSchema>,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @CurrentPrincipal() me: AppPrincipal,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { image, created } = await this.images.save(me.accountId, item, file?.buffer);
    res.status(created ? 201 : 200);
    return { data: { ...linksOf(req, image), created } };
  }
}

/** What a shared link opens, without a token: the page (for people and for the previews of social platforms) and the picture. */
@AppApiController('s', APP_TAGS.sharesAndFeedback)
export class PublicSharesController {
  constructor(private readonly images: ShareImagesService) {}

  @Get(':file')
  @ApiParam({ name: 'file', description: '`<code>`: the page; `<code>.jpg` or `<code>.png`: the picture', schema: { type: 'string' } })
  @ApiOperation({ summary: 'A shared link: its page or its picture (public)', description: 'No token. Use the addresses `share-images` gives. The page has the Open Graph and X tags, and is not listed by search engines.' })
  @ApiProduces('text/html', 'image/jpeg', 'image/png')
  @ApiResponse({ status: 200, description: 'The page or the picture', schema: { type: 'string' } })
  @ApiResponse({ status: 404, description: 'Removed, or never existed (a small page)' })
  async open(@Param('file') file: string, @Req() req: Request, @Res() res: Response) {
    const webUrl = loadEnv().app.webUrl;
    res.setHeader('X-Robots-Tag', 'noindex');
    const [, code, extension] = /^([a-z0-9]{28})(\.(?:jpg|png))?$/.exec(file) ?? [];
    const image = code ? await this.images.byCode(code) : null;
    const bytes = image && extension ? await this.images.bytes(code) : null;
    if (!image || (extension && !bytes)) {
      return void res.status(404).setHeader('Cache-Control', 'no-store').type('html').send(gonePage(webUrl));
    }
    if (bytes) {
      // An hour: a removed image also leaves the browsers that saw it. The web app is on another domain, so it may show it too.
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return void res.type(image.contentType).send(bytes);
    }
    const { shareUrl, imageUrl } = linksOf(req, image);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('html').send(sharePage({ ...image, pageUrl: shareUrl, imageUrl, webUrl }));
  }
}
