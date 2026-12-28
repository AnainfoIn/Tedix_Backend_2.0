import { SeenExercises } from './guest-aha.service';

describe('Guest AHA: another exercise each time', () => {
  it('gives every exercise once per device, then again from the oldest, never the last one twice in a row', () => {
    const seen = new SeenExercises();
    const ids = [1, 2, 3, 4, 5];
    const next = (device: string, list = ids) => {
      const [id] = seen.order(device, list);
      seen.add(device, id);
      return id;
    };
    const first = ids.map(() => next('a'));
    expect([...first].sort()).toEqual(ids);
    expect(ids.map(() => next('a'))).toEqual(first);
    // Another device has its own list; a new exercise comes before the ones seen.
    expect(ids.map(() => next('b')).sort()).toEqual(ids);
    expect(next('a', [...ids, 6])).toBe(6);
    // The only one there is comes again.
    expect([next('c', [9]), next('c', [9])]).toEqual([9, 9]);
  });

  it('forgets the device not seen for longest', () => {
    const seen = new SeenExercises(2);
    seen.add('a', 1);
    seen.add('b', 1);
    seen.add('a', 2);
    seen.add('c', 1);
    expect(seen.order('a', [2, 1])).toEqual([1, 2]);
    expect(seen.order('c', [2, 1])).toEqual([2, 1]);
    seen.add('b', 2);
    expect(seen.order('b', [2, 1])).toEqual([1, 2]);
  });
});
