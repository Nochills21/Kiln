import type { QAFailureReport } from './types.js';
import { QASession } from './qaRunner.js';

/**
 * Layer 2 tool surface for DeepSeek. The schemas are provider-neutral JSON
 * Schema in the OpenAI function-calling shape; the handlers are the only way a
 * model can touch the QA browser.
 */

export const QA_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'qa_open_route',
      description:
        'Open a route on the local preview origin and return a QA report plus a compact accessibility snapshot. Opens the isolated QA browser on first use.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path on the preview origin, e.g. /checkout' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'qa_click',
      description:
        'Click an element by its [ref=eN] from the latest accessibility snapshot, then return the updated report and snapshot.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref, e.g. e4' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'qa_fill',
      description:
        'Fill a textbox by its [ref=eN] from the latest accessibility snapshot, then return the updated report and snapshot.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Textbox ref, e.g. e2' },
          value: { type: 'string', description: 'Value to type' },
        },
        required: ['ref', 'value'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'qa_assert_text',
      description:
        'Assert that visible page text contains the expected string. Returns a QA report with ASSERTION_FAILED when it does not.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Expected visible text' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
  },
] as const;

export type QAToolName = (typeof QA_TOOL_DEFINITIONS)[number]['function']['name'];

export interface QAToolExecution {
  report: QAFailureReport;
  snapshot: QAFailureReport['snapshot'];
}

export function isQAToolName(value: string): value is QAToolName {
  return QA_TOOL_DEFINITIONS.some((tool) => tool.function.name === value);
}

export class QAToolSession {
  private readonly session: QASession;

  constructor(previewUrl: string) {
    this.session = new QASession(previewUrl);
  }

  async execute(name: QAToolName, args: Record<string, unknown>): Promise<QAToolExecution> {
    let report: QAFailureReport;
    switch (name) {
      case 'qa_open_route':
        report = await this.session.openRoute(String(args.path || '/'));
        break;
      case 'qa_click':
        report = await this.session.click(String(args.ref || ''));
        break;
      case 'qa_fill':
        report = await this.session.fill(String(args.ref || ''), String(args.value ?? ''));
        break;
      case 'qa_assert_text':
        report = await this.session.assertText(String(args.text || ''));
        break;
      default:
        throw new Error(`unknown QA tool: ${name satisfies never}`);
    }
    return { report, snapshot: report.snapshot };
  }

  async close(): Promise<void> {
    await this.session.close();
  }
}

/** Validate tool arguments before they reach Playwright. */
export function validateQAToolArgs(name: QAToolName, args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('tool arguments must be an object');
  const value = args as Record<string, unknown>;
  if (name === 'qa_open_route' && typeof value.path !== 'string') throw new Error('path must be a string');
  if (name === 'qa_click' && typeof value.ref !== 'string') throw new Error('ref must be a string');
  if (name === 'qa_fill') {
    if (typeof value.ref !== 'string' || typeof value.value !== 'string') {
      throw new Error('ref and value must be strings');
    }
  }
  if (name === 'qa_assert_text' && typeof value.text !== 'string') throw new Error('text must be a string');
  return value;
}
