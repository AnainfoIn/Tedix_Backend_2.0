import { AppError } from '../common/app-error';
import { parseOrThrow } from '../common/validation';
import { curriculumSearchExample, curriculumSearchQuery, curriculumSearchSchema } from './curriculum-search.schemas';

const parse = (query: object) => parseOrThrow(curriculumSearchQuery, query);
const errors = (query: object) => {
  try {
    parse(query);
  } catch (e) {
    expect((e as AppError).getStatus()).toBe(422);
    return (e as AppError).body().errors;
  }
  throw new Error('accepted');
};

describe('GET /curriculum/search: the query', () => {
  it('tidies the text and fills the defaults', () => {
    expect(parse({ q: '  numere \t  reale ' })).toEqual({ q: 'numere reale', page: 1, perPage: 10 });
    expect(parse({ q: '9', type: 'lesson', page: '2', perPage: '50' })).toEqual({ q: '9', type: 'lesson', page: 2, perPage: 50 });
    expect(parse({ q: 'a\u0000b' }).q).toBe('a b'); // a zero byte would fail in the database
    expect(parse({ q: 'Mult\u0327imi' }).q).toBe('Mul\u0163imi'); // letters typed as letter + accent
  });

  it('refuses an empty or too long text, an unknown type and wrong pages', () => {
    expect(errors({})).toEqual({ q: ['Enter what to search for'] });
    expect(errors({ q: '   ' })).toEqual({ q: ['Enter what to search for'] });
    expect(errors({ q: ['a', 'b'] })).toEqual({ q: ['Enter what to search for'] });
    expect(errors({ q: 'a'.repeat(101) })).toEqual({ q: ['Search for at most 100 characters'] });
    expect(errors({ q: 'a', type: 'micro_lesson' })).toEqual({ type: ['type must be one of: grade, subject, master, main, unit, lesson'] });
    expect(Object.keys(errors({ q: 'a', page: '0', perPage: '51' })!)).toEqual(['page', 'perPage']);
  });

  it('the Swagger example has the documented shape', () => {
    expect(() => curriculumSearchSchema.parse(curriculumSearchExample)).not.toThrow();
  });
});
