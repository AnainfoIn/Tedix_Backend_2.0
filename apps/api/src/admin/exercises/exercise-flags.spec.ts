import { categoryTypeOfFlags, ExerciseEditorService, flagsOf } from './exercise-editor.service';

const body = (extra: Record<string, unknown> = {}) => ({
  name: 'M1: Exercitiu 1',
  question: { questionType: 2, question: 'Q', hint: 'H', solution: 'S', groups: [] },
  ...extra,
});

describe('Use as ticks (Exercise, Challenge, AHA)', () => {
  it('reads each tick on its own; none is on by default', () => {
    expect(flagsOf({ isExercise: false, isChallenge: false })).toEqual({ isExercise: false, isChallenge: false });
    expect(flagsOf({ isChallenge: true })).toEqual({ isExercise: false, isChallenge: true });
    expect(flagsOf({ categoryType: 2 })).toBeNull();
  });

  it('sets category_type from Exercise and Challenge only', () => {
    expect(categoryTypeOfFlags({ isExercise: true, isChallenge: true })).toBe(2);
    expect(categoryTypeOfFlags({ isExercise: false, isChallenge: true })).toBe(1);
    expect(categoryTypeOfFlags({ isExercise: true, isChallenge: false })).toBe(0);
    expect(categoryTypeOfFlags({ isExercise: false, isChallenge: false })).toBe(0);
  });

  it('keeps Exercise and Challenge when AHA is ticked', () => {
    const input = ExerciseEditorService.parse(body({ isAha: true, isExercise: true, isChallenge: true }));
    expect(input.isAha).toBe(true);
    expect(input.categoryType).toBe(2);
    expect(input.flags).toEqual({ isExercise: true, isChallenge: true });
    expect(input.mode).toBeNull();
  });

  it('accepts no tick at all', () => {
    const input = ExerciseEditorService.parse(body({ isAha: false, isExercise: false, isChallenge: false }));
    expect(input.categoryType).toBe(0);
    expect(input.flags).toEqual({ isExercise: false, isChallenge: false });
  });
});
