import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';

export const MODELS = {
  agent: 'claude-sonnet-5-5', // conversation agent, drafting
  reader: 'claude-haiku-5-5', // office-reply extraction
} as const;

export interface TurnRequest {
  model: string;
  system: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  maxTokens?: number;
}

/** The only door to a model. Tests swap in FixtureLLM; nothing else imports the SDK. */
export interface LLM {
  turn(req: TurnRequest): Promise<Anthropic.Message>;
  structured<T extends z.ZodType>(req: {
    model: string;
    system: string;
    user: string;
    schema: T;
    maxTokens?: number;
  }): Promise<z.infer<T> | null>;
}

export class ClaudeLLM implements LLM {
  private client = new Anthropic({ timeout: 45_000, maxRetries: 1 });

  async turn(req: TurnRequest): Promise<Anthropic.Message> {
    return this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens ?? 4000,
      system: req.system,
      messages: req.messages,
      tools: req.tools,
      tool_choice: { type: 'auto' },
      output_config: { effort: 'low' },
    });
  }

  async structured<T extends z.ZodType>(req: {
    model: string;
    system: string;
    user: string;
    schema: T;
    maxTokens?: number;
  }): Promise<z.infer<T> | null> {
    const res = await this.client.messages.parse({
      model: req.model,
      max_tokens: req.maxTokens ?? 2000,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
      output_config: { format: zodOutputFormat(req.schema), effort: 'low' },
    });
    if (res.stop_reason === 'refusal') return null;
    // Validate again with our own schema: model output is untrusted even when "structured".
    const parsed = req.schema.safeParse(res.parsed_output);
    return parsed.success ? parsed.data : null;
  }
}

/** Deterministic stand-in for tests: replays queued responses in order. */
export class FixtureLLM implements LLM {
  turns: Anthropic.Message[] = [];
  structureds: unknown[] = [];
  calls: { kind: 'turn' | 'structured'; req: unknown }[] = [];

  async turn(req: TurnRequest): Promise<Anthropic.Message> {
    this.calls.push({ kind: 'turn', req });
    const next = this.turns.shift();
    if (!next) return fixtureText('ok.');
    return next;
  }

  async structured<T extends z.ZodType>(req: { schema: T } & Record<string, unknown>): Promise<z.infer<T> | null> {
    this.calls.push({ kind: 'structured', req });
    const next = this.structureds.shift();
    const parsed = req.schema.safeParse(next);
    return parsed.success ? parsed.data : null;
  }
}

export function fixtureText(text: string): Anthropic.Message {
  return {
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    model: 'fixture',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as unknown as Anthropic.Message;
}

export function fixtureToolCall(name: string, input: Record<string, unknown>, id = `tu_${name}`): Anthropic.Message {
  return {
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    model: 'fixture',
    content: [{ type: 'tool_use', id, name, input }],
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as unknown as Anthropic.Message;
}
