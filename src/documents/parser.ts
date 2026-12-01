import { extname } from 'node:path';
import mammoth from 'mammoth';
import { parse as parseCsv } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import { PDFParse } from 'pdf-parse';
import { isDrawing, matchesDrawingImage, parseDrawing } from './drawing-vision.js';
import { BadRequestException } from '@nestjs/common';
import type { ParseProgressCallback } from './parse-progress.js';
import { extractImageText } from './ocr-extractor.js';
import { DOCUMENT_EXTRACTION_DEFAULTS, parseOcrConfiguration, type OcrConfiguration } from './extraction-config.js';
import { inflateSync } from 'node:zlib';

export const PAGE_EXTRACTION_MODE = { NATIVE: 'NATIVE', OCR: 'OCR', HYBRID: 'HYBRID', EMPTY: 'EMPTY' } as const;
export type PageExtractionMode = (typeof PAGE_EXTRACTION_MODE)[keyof typeof PAGE_EXTRACTION_MODE];

export const SUPPORTED_EXTENSIONS = [
  '.md',
  '.txt',
  '.docx',
  '.pdf',
  '.xlsx',
  '.xls',
  '.csv',
  '.png',
  '.jpg',
  '.jpeg',
] as const;
export interface StructuredCell {
  sheetName: string;
  rowNumber: number;
  address: string;
  columnName: string;
  value: string;
  valueType: string;
  formula?: string;
}
export interface ParsedDocument {
  extension: string;
  text: string;
  structuredCells?: StructuredCell[];
  extraction?: { pageCount: number; pages: Array<{ pageNumber: number; mode: PageExtractionMode; nativeChars: number; extractedChars: number; ocrAttempted?: boolean; ocrModel?: string; renderedWidth?: number; renderedHeight?: number }>; visionInvoked?: boolean; visionReason?: string };
}

export function extractableTextCoverage(text: string, width: number, height: number) {
  const meaningfulChars = [...text.normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].length;
  const area = width > 0 && height > 0 ? width * height : 500_000;
  const expectedChars = (500 * area) / 500_000;
  return Math.min(1, meaningfulChars / Math.max(1, expectedChars));
}

const DEFAULT_OCR_CONFIGURATION = parseOcrConfiguration(DOCUMENT_EXTRACTION_DEFAULTS);

function nonWhitespaceChars(text: string) {
  return [...text.matchAll(/[\p{L}\p{N}]/gu)].length;
}

function hasVisiblePngContent(image: Uint8Array): boolean | undefined {
  if (image.byteLength < 33 || Buffer.from(image.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a') return undefined;
  const png = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  let width = 0, height = 0, colorType = -1;
  const imageData: Buffer[] = [];
  for (let offset = 8; offset + 12 <= image.byteLength;) {
    const length = png.readUInt32BE(offset);
    if (length > image.byteLength || offset + length + 12 > image.byteLength) return undefined;
    const type = Buffer.from(image.subarray(offset + 4, offset + 8)).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      const header = data;
      if (header.length < 13) return undefined;
      width = header.readUInt32BE(0);
      height = header.readUInt32BE(4);
      if (header[8] !== 8) return undefined;
      colorType = header[9]!;
    } else if (type === 'IDAT') imageData.push(data);
    else if (type === 'IEND') break;
    offset += length + 12;
  }
  const bytesPerPixel = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as const)[colorType as 0 | 2 | 4 | 6];
  if (!bytesPerPixel || !width || !height || width * height > 16_777_216 || !imageData.length) return undefined;
  try {
    const raw = inflateSync(Buffer.concat(imageData));
    const stride = width * bytesPerPixel;
    if (raw.length !== (stride + 1) * height) return undefined;
    for (let row = 0; row < height; row++) {
      const start = row * (stride + 1);
      const filter = raw[start]!;
      if (filter > 4) return undefined;
      const current = start + 1;
      const previous = row ? start - stride - 1 + 1 : -1;
      for (let index = 0; index < stride; index++) {
        const left = index >= bytesPerPixel ? raw[current + index - bytesPerPixel]! : 0;
        const above = previous >= 0 ? raw[previous + index]! : 0;
        const upperLeft = previous >= 0 && index >= bytesPerPixel ? raw[previous + index - bytesPerPixel]! : 0;
        const predictor = pngPredictor(filter, left, above, upperLeft);
        raw[current + index] = (raw[current + index]! + predictor) & 0xff;
      }
      for (let index = 0; index < stride; index += bytesPerPixel) {
        let alpha = 255;
        if (colorType === 6) alpha = raw[current + index + 3]!;
        if (colorType === 4) alpha = raw[current + index + 1]!;
        if (alpha > 8 && (raw[current + index]! < 248 || (colorType !== 0 && colorType !== 4 && (raw[current + index + 1]! < 248 || raw[current + index + 2]! < 248)))) return true;
      }
    }
    return false;
  } catch {
    return undefined;
  }
}

function pngPredictor(filter: number, left: number, above: number, upperLeft: number) {
  if (filter === 0) return 0;
  if (filter === 1) return left;
  if (filter === 2) return above;
  if (filter === 3) return Math.floor((left + above) / 2);
  if (filter !== 4) return 0;
  const base = left + above - upperLeft;
  const leftDistance = Math.abs(base - left), aboveDistance = Math.abs(base - above), diagonalDistance = Math.abs(base - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= diagonalDistance) return left;
  if (aboveDistance <= diagonalDistance) return above;
  return upperLeft;
}

function selectPageMode(nativeText: string, coverage: number, imageCoverage: number, settings: OcrConfiguration): PageExtractionMode {
  const nativeUsable = nonWhitespaceChars(nativeText) >= settings.nativeMinChars && coverage >= settings.nativeMinCoverage;
  if (nativeUsable && imageCoverage < settings.imageCoverageThreshold) return PAGE_EXTRACTION_MODE.NATIVE;
  if (nativeUsable && imageCoverage >= settings.imageCoverageThreshold) return PAGE_EXTRACTION_MODE.HYBRID;
  return PAGE_EXTRACTION_MODE.OCR;
}

function mergePageText(nativeText: string, ocrText: string) {
  const nativeLines = nativeText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const existing = new Set(nativeLines.map((line) => line.normalize('NFKC').toLocaleLowerCase()));
  const missing = ocrText.split(/\r?\n/).map((line) => line.trim()).filter((line) => {
    const key = line.normalize('NFKC').toLocaleLowerCase();
    if (!key || existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  return [...nativeLines, ...missing].join('\n');
}

export function formatPdfTables(tables: Array<Array<Array<string>>>): string[] {
  return tables.flatMap((table, tableIndex) => {
    if (table.length < 2 || Math.max(...table.map((row) => row.length)) < 2) return [];
    const headers = table[0]!.map((value, column) => value.trim() || `column ${column + 1}`);
    const rows = table
      .slice(1)
      .map(
        (row, rowIndex) =>
          `Table ${tableIndex + 1}, row ${rowIndex + 1}: ${headers.map((header, column) => `${header}=${(row[column] ?? '').trim()}`).join(' | ')}`,
      );
    return [`Extracted PDF table ${tableIndex + 1}; headers: ${headers.join(' | ')}\n${rows.join('\n')}`];
  });
}

function decodeUtf8(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    throw new BadRequestException('INVALID_UTF8');
  }
}

function parseSpreadsheet(buffer: Buffer): { text: string; structuredCells: StructuredCell[] } {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, {
      type: 'buffer',
      cellFormula: true,
      cellDates: true,
      cellNF: true,
      cellStyles: false,
    });
  } catch {
    throw new BadRequestException('INVALID_SPREADSHEET');
  }
  if (!workbook.SheetNames.length) throw new BadRequestException('INVALID_SPREADSHEET');
  const output: string[] = [`Workbook: ${workbook.Props?.Title || 'uploaded workbook'}`];
  const structuredCells: StructuredCell[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    output.push(`\nSheet: ${sheetName}`);
    const ref = sheet['!ref'];
    if (!ref) {
      output.push('(empty sheet)');
      continue;
    }
    const range = XLSX.utils.decode_range(ref);
    const merges = (sheet['!merges'] || []).map((m) => XLSX.utils.encode_range(m));
    if (merges.length) output.push(`Merged cells: ${merges.join(', ')}`);
    for (let row = range.s.r; row <= range.e.r; row++) {
      const cells: string[] = [];
      for (let col = range.s.c; col <= range.e.c; col++) {
        const address = XLSX.utils.encode_cell({ r: row, c: col });
        const cell = sheet[address] as XLSX.CellObject | undefined;
        if (!cell || (cell.v == null && !cell.f)) continue;
        const display = cell.w ?? (cell.v == null ? '' : String(cell.v));
        const headerAddress = XLSX.utils.encode_cell({ r: range.s.r, c: col });
        const headerCell = sheet[headerAddress] as XLSX.CellObject | undefined;
        const columnName = headerCell?.w ?? String(headerCell?.v ?? `Column ${col - range.s.c + 1}`);
        cells.push(
          `${address}=${cell.f ? `formula=${cell.f}; cached=${display}` : display}${row > range.s.r ? ` [${columnName}]` : ''}`,
        );
        structuredCells.push({
          sheetName,
          rowNumber: row + 1,
          address,
          columnName,
          value: String(display),
          valueType: cell.t || typeof cell.v,
          ...(cell.f ? { formula: cell.f } : {}),
        });
      }
      if (cells.length) output.push(`Row ${row + 1}: ${cells.join(' | ')}`);
    }
  }
  if (!structuredCells.length) throw new BadRequestException('EMPTY_DOCUMENT');
  return { text: output.join('\n'), structuredCells };
}

function parseCsvDocument(text: string): { text: string; structuredCells: StructuredCell[] } {
  const sample = text.split(/\r?\n/).slice(0, 5).join('\n');
  const delimiters = [',', ';', '\t', '|'];
  const delimiter =
    delimiters
      .map((value) => ({ value, count: sample.split(value).length - 1 }))
      .sort((a, b) => b.count - a.count)[0]?.value || ',';
  let rows: string[][];
  try {
    rows = parseCsv(text, {
      bom: true,
      delimiter,
      relax_quotes: false,
      skip_empty_lines: false,
      record_delimiter: ['\r\n', '\n', '\r'],
    });
  } catch {
    throw new BadRequestException('MALFORMED_CSV');
  }
  if (rows.length < 1) throw new BadRequestException('EMPTY_DOCUMENT');
  const headers = rows[0].map((value, i) => value.trim() || `Column ${i + 1}`);
  const structuredCells: StructuredCell[] = [];
  const lines = [
    `CSV headers: ${headers.join(' | ')}`,
    ...rows.slice(1).map((row, index) => {
      row.forEach((value, col) =>
        structuredCells.push({
          sheetName: 'CSV',
          rowNumber: index + 2,
          address: `${index + 2}:${col + 1}`,
          columnName: headers[col] || `Column ${col + 1}`,
          value,
          valueType: 'string',
        }),
      );
      const values = headers.map(
        (header, col) => `${header} (column ${col + 1})=${row[col] ?? ''} [cell ${index + 2}:${col + 1}]`,
      );
      return `Row ${index + 2}: ${values.join(' | ')}`;
    }),
  ];
  return { text: lines.join('\n'), structuredCells };
}

export async function parseDocument(
  filename: string,
  buffer: Buffer,
  signal?: AbortSignal,
  onProgress?: ParseProgressCallback,
  configuredOcr?: OcrConfiguration,
): Promise<ParsedDocument> {
  const extension = extname(filename).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.includes(extension as (typeof SUPPORTED_EXTENSIONS)[number]))
    throw new BadRequestException('UNSUPPORTED_FILE_TYPE');
  if (isDrawing(filename)) {
    const drawing = await parseDrawing(filename, buffer, signal, onProgress, configuredOcr ?? DEFAULT_OCR_CONFIGURATION);
    return { extension, ...drawing };
  }
  const ocr = configuredOcr ?? DEFAULT_OCR_CONFIGURATION;
  if (['.png', '.jpg', '.jpeg'].includes(extension)) {
    const imageExtension = extension === '.png' ? '.png' : '.jpeg';
    if (!matchesDrawingImage(imageExtension, buffer)) throw new BadRequestException('INVALID_DOCUMENT_IMAGE');
    await onProgress?.({ stage: 'ocr_extraction', status: 'in_progress', completedUnits: 0, totalUnits: 1, unit: 'pages' });
    const text = await extractImageText(buffer, ocr, signal);
    await onProgress?.({ stage: 'ocr_extraction', status: 'completed', completedUnits: 1, totalUnits: 1, unit: 'pages' });
    return { extension, text: text ? `Page 1:\n${text}` : '', extraction: { pageCount: 1, visionInvoked: false, pages: [{ pageNumber: 1, mode: text ? PAGE_EXTRACTION_MODE.OCR : PAGE_EXTRACTION_MODE.EMPTY, nativeChars: 0, extractedChars: nonWhitespaceChars(text), ocrAttempted: true, ocrModel: ocr.model }] } };
  }
  let text: string;
  let structuredCells: StructuredCell[] | undefined;
  if (extension === '.docx') {
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new BadRequestException('INVALID_DOCX');
    try {
      const converted = await mammoth.convertToHtml({ buffer });
      text = converted.value
        .replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => `Heading ${level}: `)
        .replace(/<\/h[1-6]>/gi, '\n\n')
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<\/li>/gi, '\n')
        .replace(/<tr\b[^>]*>/gi, 'Table row: ')
        .replace(
          /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi,
          (_match, cell: string) =>
            `${cell
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()} | `,
        )
        .replace(/<\/tr>/gi, '\n')
        .replace(/<\/(?:p|div|table|ul|ol)>/gi, '\n\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'");
    } catch {
      throw new BadRequestException('INVALID_DOCX');
    }
  } else if (extension === '.pdf') {
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new BadRequestException('INVALID_PDF');
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const info = await parser.getInfo({ parsePageInfo: true });
      if (!info.total || info.total !== info.pages.length) throw new BadRequestException('INVALID_PDF_PAGE_METADATA');
      const result = await parser.getText().catch(() => undefined);
      const tableResult = await parser.getTable().catch(() => undefined);
      const tablesByPage = new Map(
        (tableResult?.pages ?? []).map((page) => [page.num, formatPdfTables(page.tables)]),
      );
      const pageInfo = new Map(info.pages.map((page) => [page.pageNumber, page]));
      const textByPage = new Map((result?.pages ?? []).map((page) => [page.num, page.text ?? '']));
      const pageTexts: string[] = [];
      const pageMetadata: NonNullable<ParsedDocument['extraction']>['pages'] = [];
      const count = info.total;
      const renderedWidth = (width: number, height: number) => Math.max(1, Math.floor(width * Math.min(ocr.renderDpi / 72, 4096 / Math.max(width, height))));
      for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
        signal?.throwIfAborted();
        const dimensions = pageInfo.get(pageNumber);
        if (!dimensions || !(dimensions.width > 0 && dimensions.height > 0)) throw new BadRequestException('INVALID_PDF_PAGE_DIMENSIONS');
        const nativeText = (textByPage.get(pageNumber) ?? '').trim();
        const extractedTables = tablesByPage.get(pageNumber) ?? [];
        const usableNative = [nativeText, ...extractedTables].filter(Boolean).join('\n\n');
        await onProgress?.({ stage: 'page_inspection', status: 'in_progress', completedUnits: pageNumber - 1, totalUnits: count, unit: 'pages' });
        const embedded = await parser.getImage({ partial: [pageNumber], imageBuffer: false, imageDataUrl: false, imageThreshold: 64 });
        const pageImages = embedded.pages.find((item) => item.pageNumber === pageNumber)?.images ?? [];
        const expectedPixels = dimensions.width * ocr.renderDpi / 72 * dimensions.height * ocr.renderDpi / 72;
        const imageCoverage = Math.min(1, pageImages.reduce((sum, item) => sum + item.width * item.height, 0) / Math.max(1, expectedPixels));
        let mode = selectPageMode(usableNative, extractableTextCoverage(usableNative, dimensions.width, dimensions.height), imageCoverage, ocr);
        await onProgress?.({ stage: 'page_inspection', status: 'in_progress', completedUnits: pageNumber, totalUnits: count, unit: 'pages' });
        let extractedText = usableNative;
        let finalMode = mode;
        let ocrAttempted = false;
        let renderedSize: { width: number; height: number } | undefined;
        if (mode === PAGE_EXTRACTION_MODE.NATIVE) {
          await onProgress?.({ stage: 'native_extraction', status: 'in_progress', completedUnits: pageNumber - 1, totalUnits: count, unit: 'pages' });
          await onProgress?.({ stage: 'native_extraction', status: 'in_progress', completedUnits: pageNumber, totalUnits: count, unit: 'pages' });
        } else {
          await onProgress?.({ stage: 'pdf_rendering', status: 'in_progress', completedUnits: pageNumber - 1, totalUnits: count, unit: 'pages' });
          const screenshot = await parser.getScreenshot({
            partial: [pageNumber],
            desiredWidth: renderedWidth(dimensions.width, dimensions.height),
            imageDataUrl: false,
            imageBuffer: true,
          });
          const renderedPage = screenshot.pages[0];
          const image = renderedPage?.data;
          if (!image?.length) throw new Error('PDF_PAGE_RENDER_FAILED');
          if (renderedPage) renderedSize = { width: Math.round(renderedPage.width), height: Math.round(renderedPage.height) };
          await onProgress?.({ stage: 'pdf_rendering', status: 'in_progress', completedUnits: pageNumber, totalUnits: count, unit: 'pages' });
          const visualContent = hasVisiblePngContent(image);
          if (!usableNative && visualContent === false) {
            mode = PAGE_EXTRACTION_MODE.EMPTY;
            finalMode = PAGE_EXTRACTION_MODE.EMPTY;
            extractedText = '';
          } else {
            if (!ocr.enabled) throw new BadRequestException('DOCUMENT_OCR_REQUIRED_BUT_DISABLED');
            const stage = mode === PAGE_EXTRACTION_MODE.HYBRID ? 'hybrid_extraction' : 'ocr_extraction';
            await onProgress?.({ stage, status: 'in_progress', completedUnits: pageNumber - 1, totalUnits: count, unit: 'pages' });
            const ocrText = await extractImageText(image, ocr, signal);
            ocrAttempted = true;
            extractedText = mode === PAGE_EXTRACTION_MODE.HYBRID ? mergePageText(usableNative, ocrText) : ocrText;
            await onProgress?.({ stage, status: 'in_progress', completedUnits: pageNumber, totalUnits: count, unit: 'pages' });
          }
        }
        const pageContent = extractedText.trim();
        if (pageContent) pageTexts.push(`Page ${pageNumber}:\n${pageContent}`);
        pageMetadata.push({ pageNumber, mode: finalMode, nativeChars: nonWhitespaceChars(usableNative), extractedChars: nonWhitespaceChars(pageContent), ...(renderedSize ? { renderedWidth: renderedSize.width, renderedHeight: renderedSize.height } : {}), ...(ocrAttempted ? { ocrAttempted: true, ocrModel: ocr.model } : {}) });
      }
      text = pageTexts.join('\n\n');
      return { extension, text, extraction: { pageCount: count, pages: pageMetadata, visionInvoked: false } };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (
        error instanceof Error &&
        (/^(?:DOCUMENT_OCR_|OLLAMA_DOCUMENT_OCR_)/.test(error.message) ||
          (error as Error & { retryable?: boolean }).retryable === true)
      )
        throw error;
      throw new BadRequestException('INVALID_PDF');
    } finally {
      await parser.destroy();
    }
  } else if (extension === '.xlsx' || extension === '.xls') {
    if (extension === '.xlsx' && !(buffer[0] === 0x50 && buffer[1] === 0x4b))
      throw new BadRequestException('INVALID_SPREADSHEET');
    if (
      extension === '.xls' &&
      !(buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0)
    )
      throw new BadRequestException('INVALID_SPREADSHEET');
    const spreadsheet = parseSpreadsheet(buffer);
    text = spreadsheet.text;
    structuredCells = spreadsheet.structuredCells;
  } else {
    text = decodeUtf8(buffer);
    if (text.includes('\u0000')) throw new BadRequestException('INVALID_TEXT');
    if (extension === '.csv') {
      const csv = parseCsvDocument(text);
      text = csv.text;
      structuredCells = csv.structuredCells;
    } else
      text = text
        .split(/\r?\n/)
        .map((line, i) => `Line ${i + 1}: ${line}`)
        .join('\n');
  }
  if (!text.trim()) throw new BadRequestException('EMPTY_DOCUMENT');
  return { extension, text, ...(structuredCells ? { structuredCells } : {}) };
}
