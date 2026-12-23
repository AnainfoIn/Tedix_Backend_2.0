import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { svgProblem } from '../../admin/records/rules/svg-check';
import { bananaRandom } from './banana-draw';
import { BananaRewardsController, BaseAvatarController } from './banana-rewards.controller';
import { BASE_AVATAR_SVG, baseAvatar } from './base-avatar';
import { BANANA_EXAMPLES } from './banana-rewards.examples';
import { bananaOdds } from './banana-rewards.rules';
import { accessoriesSchema, claimAccessorySchema, claimResultSchema, wearResultSchema, wearSchema } from './banana-rewards.schemas';
import { BananaRewardsService } from './banana-rewards.service';

describe('Banana Rewards', () => {
  it('one chance in 5, 4, 3, 2, then certain: every distance of 1 to 5 lessons is equally likely', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map(bananaOdds)).toEqual([5, 5, 4, 3, 2, 1, 1, 1]);
    let still = 1;
    for (let n = 1; n <= 5; n++) {
      expect(still / bananaOdds(n)).toBeCloseTo(0.2);
      still -= still / bananaOdds(n);
    }
    expect(still).toBeCloseTo(0);
    for (let i = 0; i < 200; i++) expect([0, 1, 2]).toContain(bananaRandom.pick(3));
    expect(bananaRandom.pick(1)).toBe(0);
  });

  it('the base avatar: every colour that depends on the student is a variable with the default blue', () => {
    const { colors, width, height } = baseAvatar();
    expect([width, height, svgProblem(Buffer.from(BASE_AVATAR_SVG))]).toEqual([80, 80, null]);
    for (const c of Object.values(colors)) {
      expect(c.default).toMatch(/^#[\da-f]{6}$/i);
      // Each shape of this colour uses the variable: no blue is left behind when the variables are set.
      const shapes = BASE_AVATAR_SVG.split('\n').filter((l) => l.includes(`="${c.default}"`));
      expect([shapes.length > 0, shapes.every((l) => l.includes(`var(${c.variable},${c.default})`))]).toEqual([true, true]);
    }
    expect(BANANA_EXAMPLES.accessories.baseAvatar).toEqual({ ...baseAvatar(), url: expect.stringMatching(/^\/api\/v1\/avatar\/base\.svg\?v=/) });
  });

  it('the Swagger examples match their schemas; a body needs a whole positive number (null only to take off)', () => {
    expect(accessoriesSchema.parse(BANANA_EXAMPLES.accessories)).toEqual(BANANA_EXAMPLES.accessories);
    expect(claimResultSchema.parse(BANANA_EXAMPLES.claim)).toEqual(BANANA_EXAMPLES.claim);
    expect(wearResultSchema.parse(BANANA_EXAMPLES.wear)).toEqual(BANANA_EXAMPLES.wear);
    for (const accessoryId of [undefined, '3', 0, -1, 1.5, NaN]) expect([accessoryId, claimAccessorySchema.safeParse({ accessoryId }).success, wearSchema.safeParse({ accessoryId }).success]).toEqual([accessoryId, false, false]);
    expect([claimAccessorySchema.safeParse({ accessoryId: null }).success, wearSchema.safeParse({ accessoryId: null }).success]).toEqual([false, true]);
  });

  it('Swagger: the operations with their tag, sign-in and errors', async () => {
    const mod = await Test.createTestingModule({ controllers: [BananaRewardsController, BaseAvatarController], providers: [{ provide: BananaRewardsService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    await app.close();
    expect(Object.keys(doc.paths).sort()).toEqual(['/api/v1/accessories', '/api/v1/avatar/base.svg', '/api/v1/banana-rewards/{rewardId}/claim', '/api/v1/me/avatar/accessory']);
    const claim = doc.paths['/api/v1/banana-rewards/{rewardId}/claim'].post!;
    const wear = doc.paths['/api/v1/me/avatar/accessory'].put!;
    for (const op of [doc.paths['/api/v1/accessories'].get!, claim, wear]) expect([op.tags, op.security, !!op.responses['200'], !!op.responses['401'], !!op.responses['503']]).toEqual([['App - Banana Rewards'], [{ app: [] }], true, true, true]);
    for (const code of ['BANANA_ALREADY_USED', 'BANANA_EXPIRED', 'ACCESSORY_ALREADY_CLAIMED']) expect(JSON.stringify(claim.responses['409'])).toContain(code);
    expect(JSON.stringify(wear.responses['409'])).toContain('ACCESSORY_NOT_CLAIMED');
  });
});
