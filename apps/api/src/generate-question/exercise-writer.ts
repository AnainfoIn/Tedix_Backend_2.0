import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ImportOutput, importSchema, importSystemPrompt } from './import';
import { TemplateOutput, templateSchema, templateSystemPrompt } from './template-import';

/**
 * Models, cheapest first. Every pasted question is read by the first model; only the templates that
 * fail the server's checks go to the second (see GenerateQuestionService.readTemplates). Both can be
 * changed on the server without a release:
 *   GENERATE_QUESTION_MODEL        first pass       (default claude-sonnet-5-5, $2 / $10 per MTok)
 *   GENERATE_QUESTION_RETRY_MODEL  failed templates (default claude-opus-5-5,   $4 / $20 per MTok)
 */
export const IMPORT_MODEL = process.env.GENERATE_QUESTION_MODEL?.trim() || 'claude-sonnet-5-5';
export const RETRY_MODEL = process.env.GENERATE_QUESTION_RETRY_MODEL?.trim() || 'claude-opus-5-5';

type Effort = 'low' | 'medium' | 'high';
/** Dollars per million tokens (input, output), for the cost line in the log. */
const PRICES: Record<string, [number, number]> = {
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
  'claude-haiku-5-5': [0.1, 0.5],
};

/**
 * Reads pasted questions into exercises of one type with Claude (structured output, so the answer
 * always has the fields of that type). Needs ANTHROPIC_API_KEY on the API server.
 * Tests replace this provider with a fake.
 */
@Injectable()
export class ExerciseWriter {
  private readonly logger = new Logger('ExerciseWriter');
  private client: Anthropic | null = null;

  /** Regular: copying the pasted questions into fields is simple work, so low effort. */
  async read(type: number, text: string): Promise<ImportOutput> {
    return (await this.ask('read', IMPORT_MODEL, 'low', importSchema(type), importSystemPrompt(type), `<pasted_questions>\n${text}\n</pasted_questions>`)) as ImportOutput;
  }

  /**
   * Generate template: each pasted question as written and as a template (template-import.ts).
   * `retry` sends back what was written before for the questions that failed, with their problems:
   * only those questions are written again, by RETRY_MODEL.
   */
  async readTemplates(type: number, text: string, retry?: { previous: TemplateOutput; problems: string }): Promise<TemplateOutput> {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: `<pasted_questions>\n${text}\n</pasted_questions>` }];
    if (retry) {
      messages.push({ role: 'assistant', content: JSON.stringify(retry.previous) });
      messages.push({
        role: 'user',
        content: `These templates were checked by filling them with values. Fix these problems. Exercise 1, 2... are the exercises of your answer above, in its order. Give ONLY those exercises again, fixed, in the same order, under exercises (skipped can be empty):\n\n${retry.problems}`,
      });
    }
    return (await this.ask(retry ? 'template retry' : 'template', retry ? RETRY_MODEL : IMPORT_MODEL, 'medium', templateSchema(type), templateSystemPrompt(type), messages)) as TemplateOutput;
  }

  private async ask(
    label: string,
    model: string,
    effort: Effort,
    schema: Parameters<typeof betaZodOutputFormat>[0],
    system: string,
    user: string | Array<{ role: 'user' | 'assistant'; content: string }>,
  ): Promise<unknown> {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) {
      throw new ServiceUnavailableException('Reading pasted questions needs Claude: set ANTHROPIC_API_KEY on the API server');
    }
    this.client ??= new Anthropic();
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model,
        max_tokens: 16000,
        // If Claude declines (a safety refusal), the API retries on a fallback model in the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort, format: betaZodOutputFormat(schema) },
        system,
        messages: typeof user === 'string' ? [{ role: 'user', content: user }] : user,
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) throw new ServiceUnavailableException('Claude is busy: try again in a minute');
      if (e instanceof Anthropic.AuthenticationError) throw new ServiceUnavailableException('The Claude API key on the server is not valid');
      if (e instanceof Anthropic.APIError) throw new ServiceUnavailableException(`Claude could not read the questions (${e.status ?? 'network'}): try again`);
      throw e;
    }
    this.logUsage(label, response.model ?? model, response.usage);
    if (response.stop_reason === 'refusal') throw new BadRequestException('Claude declined to read this text');
    if (response.stop_reason === 'max_tokens') throw new BadRequestException('Too many questions at once: paste fewer (about 20) and try again');
    if (!response.parsed_output) throw new ServiceUnavailableException('Claude answered in an unexpected form: try again');
    return response.parsed_output;
  }

  /** One line per call, e.g. "template claude-sonnet-5-5: 2140 in, 5830 out, about $0.063". */
  private logUsage(label: string, model: string, usage: { input_tokens?: number | null; output_tokens?: number | null } | null | undefined) {
    const input = usage?.input_tokens ?? 0;
    const output = usage?.output_tokens ?? 0;
    const price = PRICES[model];
    const cost = price ? ` about $${((input * price[0] + output * price[1]) / 1e6).toFixed(3)}` : '';
    this.logger.log(`${label} ${model}: ${input} in, ${output} out,${cost}`);
  }
}
