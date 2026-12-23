import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { CollectionController } from './collection.controller';
import { COLLECTION_EXAMPLES } from './collection.examples';
import { boostStatus, currentShield, shieldStatus } from './collection.rules';
import { activateShieldSchema, claimShieldSchema, collectionSchema } from './collection.schemas';
import { CollectionService } from './collection.service';

describe('Collection', () => {
  it('a Shield is claimable only with every Shadow, and stays unlocked once claimed', () => {
    const status = (unlockedShadows: number, totalShadows: number, extra = {}) => shieldStatus({ active: true, claimed: false, unlockedShadows, totalShadows, ...extra });
    expect(status(0, 0)).toBe('coming_soon');
    expect(status(5, 6)).toBe('locked');
    expect(status(6, 6)).toBe('claimable');
    expect(status(6, 6, { active: false })).toBe('locked');
    expect(status(6, 7, { claimed: true })).toBe('unlocked');
    expect(status(0, 0, { claimed: true, active: false })).toBe('unlocked');
  });

  it('the current Shield is the first active one with a Shadow left to earn, claimed or not', () => {
    const s = (id: number, unlockedShadows: number, totalShadows: number, active = true) => ({ id, unlockedShadows, totalShadows, active });
    expect(currentShield([s(1, 2, 7), s(2, 0, 3)])?.id).toBe(1);
    expect(currentShield([s(1, 7, 7), s(2, 0, 3)])?.id).toBe(2); // finished: no wait for the claim
    expect(currentShield([s(1, 7, 7), s(2, 0, 0), s(3, 0, 3, false), s(4, 0, 1)])?.id).toBe(4); // without Shadows, or inactive: skipped
    expect(currentShield([s(1, 7, 7), s(2, 3, 3)])).toBeUndefined();
  });

  it('a boost is available once claimed, then active, then expired for good', () => {
    const status = (claimed: boolean, activated: boolean, running: boolean) => boostStatus({ claimed, activated, running });
    expect([status(false, false, false), status(true, false, false), status(true, true, true), status(true, true, false)]).toEqual(['locked', 'available', 'active', 'expired']);
  });

  it('the Swagger examples match their schemas', () => {
    expect(collectionSchema.parse(COLLECTION_EXAMPLES.collection)).toEqual(COLLECTION_EXAMPLES.collection);
    expect(claimShieldSchema.parse(COLLECTION_EXAMPLES.claim)).toEqual(COLLECTION_EXAMPLES.claim);
    expect(activateShieldSchema.parse(COLLECTION_EXAMPLES.activate)).toEqual(COLLECTION_EXAMPLES.activate);
  });

  it('documents the routes, with the token', async () => {
    const mod = await Test.createTestingModule({ controllers: [CollectionController], providers: [{ provide: CollectionService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    await app.close();
    expect(Object.keys(doc.paths).sort()).toEqual(['/api/v1/collection', '/api/v1/shields/{shieldId}/activate', '/api/v1/shields/{shieldId}/claim']);
    const get = doc.paths['/api/v1/collection'].get!;
    const claim = doc.paths['/api/v1/shields/{shieldId}/claim'].post!;
    const activate = doc.paths['/api/v1/shields/{shieldId}/activate'].post!;
    for (const op of [get, claim, activate]) expect([op.tags, op.security, !!op.responses['200'], !!op.responses['401']]).toEqual([['App - Collection'], [{ app: [] }], true, true]);
    expect(JSON.stringify(claim.responses['409'])).toMatch(/SHIELD_NOT_COMPLETE/);
    for (const code of ['SHIELD_NOT_CLAIMED', 'SHIELD_ALREADY_USED', 'SHIELD_BOOST_RUNNING']) expect(JSON.stringify(activate.responses['409'])).toContain(code);
  });
});
