import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { PDFParse } from 'pdf-parse';
import { config } from '../src/config.js';
import { DOCUMENT_EXTRACTION_DEFAULTS, parseOcrConfiguration } from '../src/documents/extraction-config.js';
import { extractImageText } from '../src/documents/ocr-extractor.js';
import { extractableTextCoverage, formatPdfTables, parseDocument } from '../src/documents/parser.js';

async function docxFixture() {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Service Terms</w:t></w:r></w:p><w:p><w:r><w:t>Enterprise costs 42 credits.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Enterprise</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>73 credits</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function pdfPagesFixture(texts: string[]) {
  const pageIds = texts.map((_text, index) => 4 + index * 2);
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${texts.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  texts.forEach((text, index) => {
    const pageId = pageIds[index]!;
    const contentId = pageId + 1;
    const stream = text === '__vector__' ? '0 g 72 720 20 20 re f' : `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    bodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    bodies.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  bodies.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

function pdfFixture(text: string) {
  return pdfPagesFixture([text]);
}

test('parses Markdown and UTF-8 BOM TXT while retaining line references', async () => {
  const md = await parseDocument('terms.md', Buffer.from('# Price\nEnterprise costs 42 credits.'));
  assert.match(md.text, /Line 2: Enterprise costs 42 credits/);
  const txt = await parseDocument('hello.txt', Buffer.from('\uFEFFArabic مرحبا\nsecond line'));
  assert.match(txt.text, /Line 1: Arabic مرحبا/);
});

test('parses DOCX paragraphs and headings from an OOXML package', async () => {
  const result = await parseDocument('terms.docx', await docxFixture());
  assert.match(result.text, /Service Terms/);
  assert.match(result.text, /Enterprise costs 42 credits/);
  assert.match(result.text, /Table row: Enterprise \| 73 credits/);
});

test('extracts native PDF text directly and routes scanned pages to dedicated local Ollama OCR', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init?: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'glm-ocr:latest');
    assert.ok(body.messages[0].images[0]);
    assert.match(body.messages[0].content, /^Text Recognition:/);
    return Response.json({ model: body.model, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 4, message: { content: 'Scanned resume text · Çağrı 00123 · 12,50 · 2026-02-03' } });
  });
  const result = await parseDocument('terms.pdf', pdfFixture('Enterprise price is 42 credits. '.repeat(40)));
  assert.match(result.text, /Page 1:/);
  assert.match(result.text, /Enterprise price is 42 credits/);
  assert.equal(calls, 0);
  const scanned = pdfFixture('__vector__');
  const parsed = await parseDocument('scan.pdf', scanned);
  assert.match(parsed.text, /Page 1:\nScanned resume text · Çağrı 00123 · 12,50 · 2026-02-03/);
  assert.equal(parsed.extraction?.pages[0]?.mode, 'OCR');
  assert.equal(calls, 1);
});

test('mixed PDFs preserve native pages and OCR only sparse pages with original page numbers', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init?: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    return Response.json({ model: body.model, done: true, done_reason: 'stop', message: { content: 'OCR content from page two' } });
  });
  const nativeText = 'Searchable page one says native text. '.repeat(40);
  const parsed = await parseDocument('mixed.pdf', pdfPagesFixture([nativeText, '__vector__']));
  assert.match(parsed.text, /Page 1:\nSearchable page one says native text\./);
  assert.match(parsed.text, /Page 2:\nOCR content from page two/);
  assert.equal(parsed.extraction?.pages[0]?.mode, 'NATIVE');
  assert.equal(parsed.extraction?.pages[1]?.mode, 'OCR');
  assert.equal(calls, 1);
});

test('PDF text coverage identifies image-only pages and gives searchable pages a full score', () => {
  assert.equal(extractableTextCoverage('', 595, 842), 0);
  assert.ok(extractableTextCoverage('x'.repeat(1000), 595, 842) > 0.9);
  assert.ok(extractableTextCoverage('x'.repeat(20), 595, 842) < 0.16);
});

test('engineering PDF table extraction retains each measurement with its original header and row', async (t) => {
  const table = [
    ['Footing', 'Size', 'Depth'],
    ['F1', '2800 x 2800', '550'],
    ['F2', '2500 x 3200', '750'],
  ];
  const formatted = formatPdfTables([table]);
  assert.match(formatted[0]!, /Table 1, row 1: Footing=F1 \| Size=2800 x 2800 \| Depth=550/);
  assert.match(formatted[0]!, /Table 1, row 2: Footing=F2 \| Size=2500 x 3200 \| Depth=750/);
  assert.doesNotMatch(formatted[0]!, /Footing=F1[^\n]*Depth=750/);
  t.mock.method(
    PDFParse.prototype,
    'getTable',
    async () => ({ pages: [{ num: 1, tables: [table] }] }) as any,
  );
  const parsed = await parseDocument('engineering.pdf', pdfFixture('Engineering schedule. '.repeat(40)));
  assert.match(parsed.text, /Page 1:[\s\S]*Table 1, row 2: Footing=F2 \| Size=2500 x 3200 \| Depth=750/);
});

test('unavailable configured OCR model fails explicitly without Vision fallback', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response(null, { status: 404 });
  });
  await assert.rejects(() => parseDocument('scan.pdf', pdfFixture('__vector__')), /DOCUMENT_OCR_MODEL_UNAVAILABLE/);
  assert.equal(calls, 1);
});

test('hybrid page retains native text and adds OCR text without duplicating exact lines', async (t) => {
  t.mock.method(PDFParse.prototype, 'getImage', async () => ({
    pages: [{ pageNumber: 1, images: [{ width: 2550, height: 3300 }] }],
  }) as never);
  t.mock.method(PDFParse.prototype, 'getScreenshot', async () => ({
    pages: [{ data: Buffer.from('synthetic-render') }],
  }) as never);
  t.mock.method(globalThis, 'fetch', async (_url: URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    return Response.json({ model: body.model, done: true, done_reason: 'stop', message: { content: 'Searchable block\nScanned block' } });
  });
  const parsed = await parseDocument('hybrid.pdf', pdfFixture('Searchable block'), undefined, undefined, {
    ...parseOcrConfiguration(DOCUMENT_EXTRACTION_DEFAULTS),
    nativeMinChars: 1,
    nativeMinCoverage: 0,
  });
  assert.equal(parsed.extraction?.pages[0]?.mode, 'HYBRID');
  assert.equal(parsed.text.match(/Searchable block/g)?.length, 1);
  assert.match(parsed.text, /Scanned block/);
});

test('empty scanned pages retain page metadata without indexing placeholder text', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ done: true, message: { content: '' } });
  });
  const parsed = await parseDocument('empty-scan.pdf', pdfFixture(''));
  assert.equal(parsed.text, '');
  assert.deepEqual(parsed.extraction?.pages, [{ pageNumber: 1, mode: 'EMPTY', nativeChars: 0, extractedChars: 0, renderedWidth: 2550, renderedHeight: 3300 }]);
  assert.equal(calls, 0);
});

test('truncated OCR responses fail explicitly and external Ollama endpoints are rejected', async (t) => {
  const settings = parseOcrConfiguration(DOCUMENT_EXTRACTION_DEFAULTS);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ done: true, done_reason: 'length', message: { content: 'partial' } }));
  await assert.rejects(() => extractImageText(Buffer.from('synthetic'), settings), /DOCUMENT_OCR_INCOMPLETE/);
  const originalEndpoint = config.ollamaUrl;
  config.ollamaUrl = 'https://ollama.example.invalid';
  try {
    await assert.rejects(() => extractImageText(Buffer.from('synthetic'), settings), /DOCUMENT_OCR_REQUIRES_APPROVED_LOCAL_OLLAMA/);
  } finally {
    config.ollamaUrl = originalEndpoint;
  }
});

test('preserves workbook and sheet names, row/cell addresses, formulas, and displayed identifiers', async () => {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Account ID', 'Total'],
    [123, 42],
    [null, null],
  ]);
  (sheet.A2 as XLSX.CellObject).z = '00000';
  (sheet.B2 as XLSX.CellObject).f = '20+22';
  (sheet.B2 as XLSX.CellObject).v = 42;
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  XLSX.utils.book_append_sheet(workbook, sheet, 'Enterprise Plans');
  for (const extension of ['xlsx', 'xls'] as const) {
    const buffer = XLSX.write(workbook, {
      type: 'buffer',
      bookType: extension === 'xlsx' ? 'xlsx' : 'biff8',
    }) as Buffer;
    const result = await parseDocument(`plans.${extension}`, buffer);
    assert.match(result.text, /Sheet: Enterprise Plans/);
    assert.match(result.text, /A2=00123/);
    if (extension === 'xlsx') assert.match(result.text, /B2=formula=20\+22; cached=42/);
    else assert.match(result.text, /B2=42/);
    assert.match(result.text, /Merged cells: A1:B1/);
    assert.ok(
      result.structuredCells?.some((cell) => cell.value === '00123' && cell.columnName === 'Account ID'),
    );
  }
});

test('parses quoted multiline CSV, BOM, delimiters, headers, and source row numbers', async () => {
  const result = await parseDocument(
    'plans.csv',
    Buffer.from('\uFEFFPlan;Price;Reference code\r\nEnterprise;"42 credits\nper month";SP-PHASE4-731'),
  );
  assert.match(result.text, /Plan \(column 1\)=Enterprise/);
  assert.match(result.text, /Row 2:/);
  assert.match(result.text, /42 credits\nper month/);
  assert.ok(
    result.structuredCells?.some(
      (cell) => cell.value === 'SP-PHASE4-731' && cell.columnName === 'Reference code',
    ),
  );
});

test('rejects malformed and unsupported uploads clearly', async () => {
  await assert.rejects(() => parseDocument('bad.pdf', Buffer.from('%PDF-not-a-real-pdf')), /INVALID_PDF/);
  await assert.rejects(() => parseDocument('bad.csv', Buffer.from('a,"unfinished')), /MALFORMED_CSV/);
  await assert.rejects(() => parseDocument('file.doc', Buffer.from('anything')), /UNSUPPORTED_FILE_TYPE/);
});
