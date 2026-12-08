import { BadRequestException } from '@nestjs/common';
import { ExerciseEditorService } from './exercise-editor.service';

const body = (question: Record<string, unknown> = {}) => ({
  name: 'M1: Exercitiu 1',
  isAha: false,
  categoryType: 2,
  question: { questionType: 2, question: 'Q', hint: 'H', solution: 'S', groups: [], ...question },
});

describe('ExerciseEditorService.parse: Generate question tick', () => {
  it('reads template and regular', () => {
    expect(ExerciseEditorService.parse(body({ questionbankType: 'template' })).question.questionbankType).toBe('template');
    expect(ExerciseEditorService.parse(body({ questionbankType: 'regular' })).question.questionbankType).toBe('regular');
  });

  it('keeps the current type when it is not sent', () => {
    expect(ExerciseEditorService.parse(body()).question.questionbankType).toBeNull();
  });

  it('refuses any other value', () => {
    expect(() => ExerciseEditorService.parse(body({ questionbankType: 'other' }))).toThrow(BadRequestException);
  });
});
