import type { z } from 'zod';
import type { LlmRole } from '../../llm-admin/llm-admin.types.js';

export type GraphTurn = { role: 'user' | 'assistant'; content: string };
export type GraphSource = {
  citationId: string;
  documentId: string;
  documentVersionId?: string;
  chunkId?: string;
  pageNumber?: number;
  location?: string;
  headingPath?: string[];
  sheetName?: string;
  rowStart?: number;
  rowEnd?: number;
  rowNumbers?: number[];
  cellRange?: string;
  cellRefs?: string[];
  matchedCell?: string;
  contentHash?: string;
  paragraphStart?: number;
  paragraphEnd?: number;
  filename: string;
  sourceRef: string;
  chunkIndex: number;
};
export type GraphProgress = (event: string, data: Record<string, unknown>) => Promise<void> | void;
export type GraphUsage = {
  requestId: string;
  role: LlmRole;
  usage?: Record<string, unknown>;
  latencyMs: number;
  status: 'success' | 'failed';
  error?: unknown;
  finishReason?: string;
};
export interface StructuredOutputModel {
  withStructuredOutput(
    schema: z.ZodTypeAny,
    options?: {
      strict?: boolean;
      includeRaw?: boolean;
      method?: 'jsonSchema' | 'functionCalling' | 'jsonMode';
    },
  ): {
    invoke(messages: unknown[], options?: { signal?: AbortSignal }): Promise<unknown>;
  };
}
export type RouterModel = StructuredOutputModel;
export type PlannerModel = StructuredOutputModel;
export type AnswerModel = StructuredOutputModel;
