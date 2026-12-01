export const DOCUMENT_EXTRACTION_DEFAULTS = {
  DOCUMENT_OCR_ENABLED: 'true',
  DOCUMENT_OCR_PROVIDER: 'ollama',
  DOCUMENT_OCR_MODEL: 'glm-ocr:latest',
  DOCUMENT_OCR_TIMEOUT_MS: '300000',
  DOCUMENT_OCR_CONCURRENCY: '1',
  DOCUMENT_OCR_MAX_OUTPUT_TOKENS: '6000',
  DOCUMENT_PDF_RENDER_DPI: '300',
  DOCUMENT_PDF_NATIVE_MIN_CHARS: '80',
  DOCUMENT_PDF_NATIVE_MIN_COVERAGE: '0.16',
  DOCUMENT_PDF_IMAGE_COVERAGE_THRESHOLD: '0.2',
} as const;

export type DocumentExtractionSetting = keyof typeof DOCUMENT_EXTRACTION_DEFAULTS;
export type OcrConfiguration = {
  enabled: boolean;
  provider: 'ollama';
  model: string;
  timeoutMs: number;
  concurrency: number;
  maxOutputTokens: number;
  renderDpi: number;
  nativeMinChars: number;
  nativeMinCoverage: number;
  imageCoverageThreshold: number;
};

const bounds: Record<Exclude<DocumentExtractionSetting, 'DOCUMENT_OCR_ENABLED' | 'DOCUMENT_OCR_PROVIDER' | 'DOCUMENT_OCR_MODEL'>, readonly [number, number]> = {
  DOCUMENT_OCR_TIMEOUT_MS: [1000, 600000],
  DOCUMENT_OCR_CONCURRENCY: [1, 4],
  DOCUMENT_OCR_MAX_OUTPUT_TOKENS: [128, 16000],
  DOCUMENT_PDF_RENDER_DPI: [72, 300],
  DOCUMENT_PDF_NATIVE_MIN_CHARS: [1, 2000],
  DOCUMENT_PDF_NATIVE_MIN_COVERAGE: [0, 1],
  DOCUMENT_PDF_IMAGE_COVERAGE_THRESHOLD: [0, 1],
};

export function parseOcrConfiguration(values: Record<string, string | undefined>): OcrConfiguration {
  const value = (key: DocumentExtractionSetting) => values[key] ?? DOCUMENT_EXTRACTION_DEFAULTS[key];
  const enabled = value('DOCUMENT_OCR_ENABLED');
  if (enabled !== 'true' && enabled !== 'false') throw new Error('INVALID_DOCUMENT_OCR_SETTING');
  if (value('DOCUMENT_OCR_PROVIDER') !== 'ollama') throw new Error('INVALID_DOCUMENT_OCR_PROVIDER');
  const model = value('DOCUMENT_OCR_MODEL').trim();
  if (!model || model.length > 250 || /\s/.test(model)) throw new Error('INVALID_DOCUMENT_OCR_MODEL');
  const number = (key: Exclude<DocumentExtractionSetting, 'DOCUMENT_OCR_ENABLED' | 'DOCUMENT_OCR_PROVIDER' | 'DOCUMENT_OCR_MODEL'>) => {
    const parsed = Number(value(key));
    const [minimum, maximum] = bounds[key];
    if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum || (key !== 'DOCUMENT_PDF_NATIVE_MIN_COVERAGE' && key !== 'DOCUMENT_PDF_IMAGE_COVERAGE_THRESHOLD' && !Number.isInteger(parsed)))
      throw new Error('INVALID_DOCUMENT_OCR_SETTING');
    return parsed;
  };
  return {
    enabled: enabled === 'true',
    provider: 'ollama',
    model,
    timeoutMs: number('DOCUMENT_OCR_TIMEOUT_MS'),
    concurrency: number('DOCUMENT_OCR_CONCURRENCY'),
    maxOutputTokens: number('DOCUMENT_OCR_MAX_OUTPUT_TOKENS'),
    renderDpi: number('DOCUMENT_PDF_RENDER_DPI'),
    nativeMinChars: number('DOCUMENT_PDF_NATIVE_MIN_CHARS'),
    nativeMinCoverage: number('DOCUMENT_PDF_NATIVE_MIN_COVERAGE'),
    imageCoverageThreshold: number('DOCUMENT_PDF_IMAGE_COVERAGE_THRESHOLD'),
  };
}
