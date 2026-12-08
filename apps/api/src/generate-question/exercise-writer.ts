import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ImportOutput, importSchema, importSystemPrompt } from './import';
import { TemplateOutput, templateSchema, templateSystemPrompt } from './template-import';

export const IMPORT_MODEL = 'claude-opus-5-5';

/**
 * Reads pasted questions into exercises of one type with Claude (structured output, so the answer
 * always has the fields of that type). Needs ANTHROPIC_API_KEY on the API server.
 * Tests replace this provider with a fake.
 */
@Injectable()
export class ExerciseWriter {
  private client: Anthropic | null = null;

  async read(type: number, text: string): Promise<ImportOutput> {
    return (await this.ask(importSchema(type), importSystemPrompt(type), `<pasted_questions>\n${text}\n</pasted_questions>`)) as ImportOutput;
  }

  /**
   * Generate template: each pasted question as written and as a template (template-import.ts).
   * `retry` sends back what Claude wrote before with the problems found, for one more try.
   */
  async readTemplates(type: number, text: string, retry?: { previous: TemplateOutput; problems: string }): Promise<TemplateOutput> {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: `<pasted_questions>\n${text}\n</pasted_questions>` }];
    if (retry) {
      messages.push({ role: 'assistant', content: JSON.stringify(retry.previous) });
      messages.push({ role: 'user', content: `These templates were checked by filling them with values. Fix these problems and give all the exercises again, in the same order:\n\n${retry.problems}` });
    }
    return (await this.ask(templateSchema(type), templateSystemPrompt(type), messages)) as TemplateOutput;
  }

  private async ask(schema: Parameters<typeof betaZodOutputFormat>[0], system: string, user: string | Array<{ role: 'user' | 'assistant'; content: string }>): Promise<unknown> {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) {
      throw new ServiceUnavailableException('Reading pasted questions needs Claude: set ANTHROPIC_API_KEY on the API server');
    }
    this.client ??= new Anthropic();
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model: IMPORT_MODEL,
        max_tokens: 16000,
        // If Claude declines (a safety refusal), the API retries on a fallback model in the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium', format: betaZodOutputFormat(schema) },
        system,
        messages: typeof user === 'string' ? [{ role: 'user', content: user }] : user,
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) throw new ServiceUnavailableException('Claude is busy: try again in a minute');
      if (e instanceof Anthropic.AuthenticationError) throw new ServiceUnavailableException('The Claude API key on the server is not valid');
      if (e instanceof Anthropic.APIError) throw new ServiceUnavailableException(`Claude could not read the questions (${e.status ?? 'network'}): try again`);
      throw e;
    }
    if (response.stop_reason === 'refusal') throw new BadRequestException('Claude declined to read this text');
    if (response.stop_reason === 'max_tokens') throw new BadRequestException('Too many questions at once: paste fewer (about 20) and try again');
    if (!response.parsed_output) throw new ServiceUnavailableException('Claude answered in an unexpected form: try again');
    return response.parsed_output;
  }
}
