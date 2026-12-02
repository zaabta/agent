import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { readFile, readdir, stat } from 'node:fs/promises';
import { config } from '../config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TypegraphService } from '../typegraph/typegraph.service.js';
import { DocumentQueueService } from './document-queue.service.js';
import { DocumentStorageService } from './document-storage.service.js';
import { isDrawing, matchesDrawingImage } from './drawing-vision.js';
import { SUPPORTED_EXTENSIONS } from './parser.js';
import type { DocumentListQuery } from './document-list-query.js';
import { safeDisplayName } from './display-name.js';
import { PRIVACY_CLASSIFICATIONS, type PrivacyClassification } from '../privacy/privacy-policies.js';
import { cleanupPendingDocumentRemoval } from './document-lifecycle-cleanup.js';
import { ACTIVE_DOCUMENT_STATUSES, ACTIVE_VERSION_STATUSES, APP_DOCUMENT_STATUS, APP_DOCUMENT_VERSION_STATUS, DOCUMENT_PROGRESS_STATUS, REINDEXABLE_VERSION_STATUSES, RETRYABLE_VERSION_STATUSES, TERMINAL_DOCUMENT_STATUSES } from './documents.constants.js';

const CLAIM_ROW_COUNT = { NONE: 0, ONE: 1 } as const;

const MIME_BY_EXTENSION: Record<string, string[]> = {
  '.png': ['image/png', 'application/octet-stream'],
  '.jpg': ['image/jpeg', 'application/octet-stream'],
  '.jpeg': ['image/jpeg', 'application/octet-stream'],
  '.md': ['text/markdown', 'text/plain', 'application/octet-stream'],
  '.txt': ['text/plain', 'application/octet-stream'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ],
  '.pdf': ['application/pdf', 'application/octet-stream'],
  '.xlsx': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ],
  '.xls': ['application/vnd.ms-excel', 'application/octet-stream'],
  '.csv': ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/octet-stream'],
};

function validateSignature(extension: string, data: Buffer) {
  const isZip = data[0] === 0x50 && data[1] === 0x4b;
  const checks: Record<string, boolean> = {
    '.md': data.length > 0,
    '.txt': data.length > 0,
    '.docx': isZip,
    '.xlsx': isZip,
    '.png': matchesDrawingImage('.png', data),
    '.jpg': matchesDrawingImage('.jpg', data),
    '.jpeg': matchesDrawingImage('.jpeg', data),
    '.pdf': data.subarray(0, 5).toString('ascii') === '%PDF-',
    '.xls': data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0,
    '.csv': data.length > 0,
  };
  if (!checks[extension]) throw new BadRequestException('FILE_SIGNATURE_MISMATCH');
}

@Injectable()
export class DocumentsService implements OnModuleInit {
  private readonly logger = new Logger(DocumentsService.name);
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TypegraphService) private readonly typegraph: TypegraphService,
    @Inject(DocumentQueueService) private readonly queue: DocumentQueueService,
    @Inject(DocumentStorageService) private readonly storage: DocumentStorageService,
  ) {}

  async onModuleInit() {
    await this.storage.ensureRoot();
    const entries = await readdir(this.storage.root, { withFileTypes: true });
    const stale: Array<{ key: string; modifiedAt: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(entry.name)) continue;
      const details = await stat(this.storage.pathFor(entry.name)).catch(() => null);
      if (details && Date.now() - details.mtimeMs > 24 * 60 * 60 * 1000)
        stale.push({ key: entry.name, modifiedAt: details.mtimeMs });
    }
    if (stale.length) {
      const [referenced, versionFiles] = await Promise.all([
        this.prisma.appDocument.findMany({
          where: { storageKey: { in: stale.map((file) => file.key) } },
          select: { storageKey: true },
        }),
        this.prisma.appDocumentVersion.findMany({
          where: { storageKey: { in: stale.map((file) => file.key) } },
          select: { storageKey: true },
        }),
      ]);
      const live = new Set(
        [...referenced, ...versionFiles].flatMap((item) => (item.storageKey ? [item.storageKey] : [])),
      );
      await Promise.all(
        stale.filter((file) => !live.has(file.key)).map((file) => this.storage.cleanupTemporaryUpload(file.key)),
      );
    }
    await this.cleanupPendingRemovals();
  }

  private async cleanupPendingRemovals() {
    const pending = await this.prisma.appDocument.findMany({
      where: { deleteRequested: true },
      select: { id: true, tenantId: true, jobId: true },
    });
    for (const document of pending) {
      const versions = await this.prisma.appDocumentVersion.findMany({
        where: { documentId: document.id, tenantId: document.tenantId, status: { in: [...ACTIVE_VERSION_STATUSES] } },
        select: { jobId: true },
      });
      let active = false;
      for (const jobId of [document.jobId, ...versions.map((version) => version.jobId)].filter((id): id is string => Boolean(id))) {
        try {
          const job = await this.queue.queue.getJob(jobId);
          const state = await job?.getState();
          if (state === 'active') active = true;
          else if (job && ['waiting', 'delayed', 'waiting-children'].includes(state || '')) await job.remove();
        } catch (error) {
          active = true;
          this.logger.warn(`Could not inspect removal job ${jobId} for ${document.id}: ${String(error)}`);
        }
      }
      if (active) continue;
      try {
        await cleanupPendingDocumentRemoval(this.prisma, this.typegraph, this.storage, document.id, document.tenantId);
      } catch (error) {
        this.logger.warn(`Document removal remains pending for ${document.id}: ${String(error)}`);
      }
    }
  }
  private safeDocument<
    T extends {
      fileSize: bigint | null;
      filename: string;
      storageKey?: string | null;
      storageProvider?: string;
      storageStatus?: string;
      versions?: Array<{ id: string }>;
      status?: string;
      stage?: string | null;
      activeVersionId?: string | null;
      deleteRequested?: boolean;
      privacyClassification?: string;
    },
  >(document: T) {
    const statusPresentation =
      document.deleteRequested
        ? { label: 'Removing', detail: 'Removing this registration and its search index from ICN AI.', tone: 'info' as const }
        : document.status === APP_DOCUMENT_STATUS.READY
        ? {
            label: document.activeVersionId ? 'Indexed' : 'Ready',
            detail: document.activeVersionId ? 'Available in document search.' : 'Processing completed.',
            tone: 'success' as const,
          }
        : document.status === APP_DOCUMENT_STATUS.QUEUED
          ? { label: 'Queued', detail: 'Waiting for a document worker to start.', tone: 'info' as const }
          : document.status === APP_DOCUMENT_STATUS.PROCESSING
            ? {
                label: 'Processing',
                detail:
                  (
                    {
                      verification: 'Checking the uploaded file.',
                      parsing: 'Extracting document content.',
                      smart_chunking: 'Preparing content for search.',
                      indexing: 'Adding content to the search index.',
                      embedding: 'Creating search vectors.',
                      publication: 'Making the index available.',
                    } as Record<string, string>
                  )[document.stage ?? ''] ?? 'Preparing the document for search.',
                tone: 'info' as const,
              }
          : document.status === APP_DOCUMENT_STATUS.CANCELLED
              ? {
                  label: 'Cancelled',
                  detail: 'Processing stopped. This file is not available in search.',
                  tone: 'neutral' as const,
                }
              : document.status === APP_DOCUMENT_STATUS.FAILED
                ? {
                    label: 'Failed',
                    detail: 'The file could not be indexed and is not available in search.',
                    tone: 'warning' as const,
                  }
                : {
                    label: 'Status unavailable',
                    detail: 'Refresh this file to get its current status.',
                    tone: 'neutral' as const,
                  };
    const { storageKey, versions, privacyClassification: _privacyClassification, ...safe } = document;
    return {
      ...safe,
      filename: safeDisplayName(document.filename),
      fileSize: document.fileSize == null ? null : Number(document.fileSize),
      downloadAvailable: Boolean(storageKey || document.activeVersionId || versions?.length),
      statusPresentation,
      versionLabel: document.activeVersionId ? 'Active version' : null,
    };
  }

  async list(tenantId = config.tenantId, query: DocumentListQuery = { page: 1, limit: 20, search: '' }) {
    const { page, limit, search, status, fileType } = query;
    const where = {
      tenantId,
      ...(status ? { status } : {}),
      ...(fileType ? { fileType } : {}),
      // Prisma contains uses SQL LIKE. Treat user input as a literal filename
      // substring rather than accepting wildcard expressions.
      ...(search
        ? { filename: { contains: search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const } }
        : {}),
    };
    const [documents, total] = await this.prisma.$transaction(
      [
        this.prisma.appDocument.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            filename: true,
            fileType: true,
            status: true,
            stage: true,
            progress: true,
            jobId: true,
            retryCount: true,
            failureCode: true,
            fileSize: true,
            mimeType: true,
            storageKey: true,
            storageProvider: true,
            storageStatus: true,
            activeVersionId: true,
            deleteRequested: true,
            versions: { where: { storageKey: { not: null } }, select: { id: true }, take: 1 },
            createdAt: true,
            updatedAt: true,
            completedAt: true,
          },
        }),
        this.prisma.appDocument.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const totalPages = Math.ceil(total / limit);
    return {
      documents: documents.map((document) => this.safeDocument(document)),
      meta: {
        page,
        limit,
        count: documents.length,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
        filters: { search, status: status ?? null, fileType: fileType ?? null },
      },
    };
  }

  async get(id: string, tenantId = config.tenantId) {
    const document = await this.prisma.appDocument.findFirst({
      where: { id, tenantId },
      select: {
        id: true,
        filename: true,
        fileType: true,
        status: true,
        stage: true,
        progress: true,
        jobId: true,
        retryCount: true,
        failureCode: true,
        fileSize: true,
        mimeType: true,
        storageKey: true,
        storageProvider: true,
        storageStatus: true,
        activeVersionId: true,
        deleteRequested: true,
        versions: { where: { storageKey: { not: null } }, select: { id: true }, take: 1 },
        createdAt: true,
        updatedAt: true,
        completedAt: true,
      },
    });
    if (!document) throw new NotFoundException('DOCUMENT_NOT_FOUND');
    return this.safeDocument(document);
  }

  async listPrivacyClassifications(tenantId?: string, page = 1, limit = 100) {
    const take = Math.max(1, Math.min(500, Math.trunc(limit)));
    const skip = (Math.max(1, Math.trunc(page)) - 1) * take;
    const where = tenantId ? { tenantId } : {};
    const [documents, total] = await this.prisma.$transaction([
      this.prisma.appDocument.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take,
        select: { id: true, tenantId: true, filename: true, privacyClassification: true, createdAt: true } }),
      this.prisma.appDocument.count({ where }),
    ]);
    return {
      documents: documents.map((document) => ({ ...document, filename: safeDisplayName(document.filename) })),
      page: Math.max(1, Math.trunc(page)), limit: take, total,
    };
  }

  async setPrivacyClassification(id: string, classification: PrivacyClassification, userId: string, tenantId?: string) {
    if (!PRIVACY_CLASSIFICATIONS.includes(classification)) throw new BadRequestException('INVALID_PRIVACY_CLASSIFICATION');
    return this.prisma.$transaction(async (tx) => {
      const where = { id, ...(tenantId ? { tenantId } : {}) };
      const existing = await tx.appDocument.findFirst({ where, select: { id: true, tenantId: true, privacyClassification: true } });
      if (!existing) throw new NotFoundException('DOCUMENT_NOT_FOUND');
      const updated = await tx.appDocument.update({ where: { id }, data: { privacyClassification: classification }, select: { id: true, tenantId: true, filename: true, privacyClassification: true } });
      await tx.auditLog.create({ data: {
        tenantId: existing.tenantId, userId, action: 'DOCUMENT_PRIVACY_CLASSIFICATION_UPDATED',
        details: { documentId: id, oldClassification: existing.privacyClassification, newClassification: classification },
      } });
      return { ...updated, filename: safeDisplayName(updated.filename) };
    });
  }

  async downloadContent(documentId: string, tenantId: string, userId?: string, versionId?: string) {
    const document = await this.prisma.appDocument.findFirst({
      where: { id: documentId, tenantId },
      select: { id: true, filename: true, mimeType: true, checksum: true, fileSize: true, storageKey: true, storageProvider: true, activeVersionId: true },
    });
    if (!document) throw new NotFoundException('DOCUMENT_NOT_FOUND');
    const version = versionId
      ? await this.prisma.appDocumentVersion.findFirst({ where: { id: versionId, documentId, tenantId } })
      : document.activeVersionId
        ? await this.prisma.appDocumentVersion.findFirst({ where: { id: document.activeVersionId, documentId, tenantId } })
        : await this.prisma.appDocumentVersion.findFirst({ where: { documentId, tenantId, storageKey: { not: null } }, orderBy: { versionNumber: 'desc' } });
    if (versionId && !version) throw new NotFoundException('DOCUMENT_VERSION_NOT_FOUND');
    const source = version ?? document;
    if (!source.storageKey) throw new NotFoundException('DOCUMENT_CONTENT_UNAVAILABLE');
    let stored: Awaited<ReturnType<DocumentStorageService['downloadFile']>>;
    try { stored = await this.storage.downloadFile(source.storageProvider, source.storageKey); }
    catch (error) {
      await this.storageAudit(tenantId, userId, 'DTOS_DOCUMENT_DOWNLOAD_FAILED', { documentId, versionId: version?.id ?? null });
      throw error;
    }
    const expectedChecksum = source.checksum;
    const expectedSize = Number(source.fileSize ?? 0);
    const checksum = createHash('sha256').update(stored.content).digest('hex');
    if (stored.content.byteLength !== expectedSize || (expectedChecksum && checksum !== expectedChecksum))
      throw new BadRequestException('DOCUMENT_CONTENT_INTEGRITY_FAILED');
    await this.storageAudit(tenantId, userId, 'DTOS_DOCUMENT_DOWNLOADED', { documentId, versionId: version?.id ?? null });
    return {
      filename: safeDisplayName(version?.filename ?? document.filename),
      mimeType: version?.mimeType ?? (document.mimeType === 'application/octet-stream'
        ? MIME_BY_EXTENSION[extname(document.filename).toLowerCase()]?.[0] ?? document.mimeType
        : document.mimeType),
      content: stored.content,
    };
  }

  async search(query: string, tenantId = config.tenantId, userId?: string, limit = 5) {
    // A direct search UI should show TypeGraph's ranked candidates for the
    // user to inspect. Keep the stricter minimum-score cutoff for Agent/RAG
    // grounding, where weak passages must not be offered as evidence.
    const result = await this.typegraph.searchDocuments(query, limit, tenantId, userId, undefined, 0);
    // TypeGraph owns retrieval. Prisma is consulted only to avoid returning
    // results from a document whose application record is not yet published.
    const visible = await this.prisma.appDocument.findMany({
      where: { tenantId, status: APP_DOCUMENT_STATUS.READY },
      select: { id: true },
    });
    const visibleIds = new Set(visible.map((document) => document.id));
    return {
      query: result.query,
      hits: result.hits
        .filter((hit) => visibleIds.has(hit.citation.documentId))
        .map((hit) => ({
          content: hit.content,
          score: hit.score,
          sourceRef: hit.sourceRef,
          citation: hit.citation,
        })),
      timing: result.timing,
    };
  }

  private async recoverQueuedUpload(
    documentId: string,
    tenantId: string,
    userId?: string,
    versionId?: string,
  ) {
    // SQL commit and Redis enqueue are separate. Re-uploading the same file can
    // safely restore an absent queued job using BullMQ's existing stable job ID.
    // Never restart processing, completed, failed or cancelled versions here.
    const version = await this.prisma.appDocumentVersion.findFirst({
      where: {
        documentId,
        tenantId,
        ...(versionId ? { id: versionId } : {}),
        status: APP_DOCUMENT_VERSION_STATUS.QUEUED,
        cancelRequested: false,
        document: { cancelRequested: false, deleteRequested: false },
      },
      orderBy: { versionNumber: 'desc' },
    });
    if (
      !version?.jobId ||
      !version.storageKey ||
      !version.checksum ||
      (await this.queue.queue.getJob(version.jobId))
    )
      return;
    await this.queue.enqueue(
      {
        documentId,
        versionId: version.id,
        tenantId,
        userId,
        storageKey: version.storageKey,
        storageProvider: this.storage.provider(version.storageProvider),
        filename: version.filename,
        checksum: version.checksum,
        fileSize: Number(version.fileSize),
      },
      version.jobId,
    );
  }

  async upload(
    file: { filename: string; originalName: string; mimetype: string; size: number; path: string },
    tenantId = config.tenantId,
    userId?: string,
    existingDocumentId?: string,
    replacementReason?: string,
  ): Promise<{
    document: Awaited<ReturnType<DocumentsService['get']>>;
    duplicate: boolean;
    version?: unknown;
  }> {
    const uploadReceivedAt = new Date();
    const validationStartedAt = new Date();
    const filename = safeDisplayName(file.originalName);
    const extension = extname(filename).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.includes(extension as (typeof SUPPORTED_EXTENSIONS)[number])) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new BadRequestException('UNSUPPORTED_FILE_TYPE');
    }
    if (!(MIME_BY_EXTENSION[extension] || []).includes(file.mimetype.toLowerCase())) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new BadRequestException('MIME_TYPE_MISMATCH');
    }
    if (file.size <= 0 || file.size > config.maxBytes) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new BadRequestException(file.size > config.maxBytes ? 'FILE_TOO_LARGE' : 'EMPTY_FILE');
    }
    let stored: Buffer;
    try {
      stored = await readFile(file.path);
      validateSignature(extension, stored);
    } catch (error) {
      await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
      throw error;
    }
    const checksum = createHash('sha256').update(stored).digest('hex');
    const parent = existingDocumentId
      ? await this.prisma.appDocument.findFirst({ where: { id: existingDocumentId, tenantId } })
      : null;
    if (existingDocumentId && !parent) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new NotFoundException('DOCUMENT_NOT_FOUND');
    }
    if (parent?.deleteRequested) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new BadRequestException('DOCUMENT_REMOVAL_PENDING');
    }
    const duplicateVersion = existingDocumentId
      ? await this.prisma.appDocumentVersion.findFirst({
          where: { documentId: existingDocumentId, checksum },
        })
      : null;
    if (duplicateVersion) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      if (isDrawing(duplicateVersion.filename) !== isDrawing(filename))
        throw new BadRequestException('DUPLICATE_DRAWING_MODE_MISMATCH');
      if (RETRYABLE_VERSION_STATUSES.includes(duplicateVersion.status)) {
        const retry = await this.reindexVersion(existingDocumentId!, duplicateVersion.id, tenantId, userId);
        return { document: await this.get(existingDocumentId!, tenantId), duplicate: true, version: { ...this.safeVersion(duplicateVersion), ...retry } };
      }
      await this.recoverQueuedUpload(existingDocumentId!, tenantId, userId, duplicateVersion.id);
      return {
        document: await this.get(existingDocumentId!, tenantId),
        duplicate: true,
        version: this.safeVersion(duplicateVersion),
      };
    }
    const existing = existingDocumentId
      ? null
      : await this.prisma.appDocument.findFirst({ where: { tenantId, checksum } });
    if (existing) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      if (existing.deleteRequested)
        return { document: await this.get(existing.id, tenantId), duplicate: true };
      if (isDrawing(existing.filename) !== isDrawing(filename))
        throw new BadRequestException('DUPLICATE_DRAWING_MODE_MISMATCH');
      const failedVersion = await this.prisma.appDocumentVersion.findFirst({
        where: { documentId: existing.id, checksum, status: { in: [APP_DOCUMENT_VERSION_STATUS.FAILED, APP_DOCUMENT_VERSION_STATUS.CANCELLED] } },
      });
      if (failedVersion) {
        const retry = await this.reindexVersion(existing.id, failedVersion.id, tenantId, userId);
        return { document: await this.get(existing.id, tenantId), duplicate: true, version: { ...this.safeVersion(failedVersion), ...retry } };
      }
      await this.recoverQueuedUpload(existing.id, tenantId, userId);
      return { document: await this.get(existing.id, tenantId), duplicate: true };
    }
    if (!existingDocumentId) {
      const existingVersion = await this.prisma.appDocumentVersion.findFirst({
        where: { tenantId, checksum },
      });
      if (existingVersion) {
        await this.storage.cleanupTemporaryUpload(file.filename);
        if (isDrawing(existingVersion.filename) !== isDrawing(filename))
          throw new BadRequestException('DUPLICATE_DRAWING_MODE_MISMATCH');
        const indexedDocument = await this.prisma.appDocument.findFirst({
          where: { id: existingVersion.documentId, tenantId },
          select: { deleteRequested: true },
        });
        if (indexedDocument?.deleteRequested)
          return { document: await this.get(existingVersion.documentId, tenantId), duplicate: true, version: this.safeVersion(existingVersion) };
        if (RETRYABLE_VERSION_STATUSES.includes(existingVersion.status)) {
          const retry = await this.reindexVersion(existingVersion.documentId, existingVersion.id, tenantId, userId);
          return { document: await this.get(existingVersion.documentId, tenantId), duplicate: true, version: { ...this.safeVersion(existingVersion), ...retry } };
        }
        await this.recoverQueuedUpload(existingVersion.documentId, tenantId, userId, existingVersion.id);
        return {
          document: await this.get(existingVersion.documentId, tenantId),
          duplicate: true,
          version: this.safeVersion(existingVersion),
        };
      }
    }
    const tenantDocumentCount = await this.prisma.appDocument.count({ where: { tenantId } });
    if (tenantDocumentCount >= config.maxTenantDocuments) {
      await this.storage.cleanupTemporaryUpload(file.filename);
      throw new BadRequestException('TENANT_DOCUMENT_QUOTA_EXCEEDED');
    }
    const validationFinishedAt = new Date();

    const id = randomUUID();
    const documentId = existingDocumentId || id;
    const versionId = randomUUID();
    const jobId = randomUUID();
    const versionNumber = existingDocumentId
      ? (
          await this.prisma.appDocumentVersion.aggregate({
            where: { documentId, tenantId },
            _max: { versionNumber: true },
          })
        )._max.versionNumber! + 1
      : 1;
    let storedObject: Awaited<ReturnType<DocumentStorageService['uploadFile']>>;
    try {
      storedObject = await this.storage.uploadFile(file.path, filename, file.mimetype, tenantId, userId);
    } catch (error) {
      await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
      await this.storageAudit(tenantId, userId, 'DOCUMENT_STORAGE_UPLOAD_FAILED', { fileSize: file.size });
      throw error;
    }
    try {
      const writes = [
        ...(!existingDocumentId
          ? [
              this.prisma.appDocument.create({
                data: {
                  id: documentId,
                  tenantId,
                  filename,
                  fileType: extension.slice(1),
                  mimeType: file.mimetype,
                  storageProvider: storedObject.storageProvider,
                  storageFolder: storedObject.folder,
                  storageStatus: 'AVAILABLE',
                  status: APP_DOCUMENT_STATUS.QUEUED,
                  stage: 'queued',
                  jobId,
                  fileSize: BigInt(file.size),
                  checksum,
                  storageKey: storedObject.id,
                },
              }),
            ]
          : [
              this.prisma.appDocument.update({
                where: { id: documentId },
                data: {
                  jobId,
                  ...(parent?.activeVersionId
                    ? {}
                    : {
                        status: APP_DOCUMENT_STATUS.QUEUED,
                        stage: 'queued',
                        filename,
                        fileType: extension.slice(1),
                        mimeType: file.mimetype,
                        storageProvider: storedObject.storageProvider,
                        storageFolder: storedObject.folder,
                        storageStatus: 'AVAILABLE',
                        fileSize: BigInt(file.size),
                        checksum,
                        storageKey: storedObject.id,
                      }),
                },
              }),
            ]),
        this.prisma.appDocumentVersion.create({
          data: {
            id: versionId,
            documentId,
            tenantId,
            versionNumber,
            filename,
            checksum,
            fileSize: BigInt(file.size),
            mimeType: file.mimetype,
            uploadedBy: userId,
            status: APP_DOCUMENT_VERSION_STATUS.QUEUED,
            storageProvider: storedObject.storageProvider,
            storageFolder: storedObject.folder,
            storageStatus: 'AVAILABLE',
            storageKey: storedObject.id,
            jobId,
            replacementReason,
          },
        }),
        // Multer invokes this service after the request body has been received.
        // This records verified received bytes, not network-time progress.
        this.prisma.documentProgressEvent.create({
          data: {
            documentId,
            tenantId,
            jobId,
            attempt: 0,
            stage: 'upload',
            status: DOCUMENT_PROGRESS_STATUS.COMPLETED,
            startedAt: uploadReceivedAt,
            finishedAt: uploadReceivedAt,
            completedUnits: file.size,
            totalUnits: file.size,
            unit: 'bytes',
          },
        }),
        this.prisma.documentProgressEvent.create({
          data: {
            documentId,
            tenantId,
            jobId,
            attempt: 0,
            stage: 'validation',
            status: DOCUMENT_PROGRESS_STATUS.COMPLETED,
            startedAt: validationStartedAt,
            finishedAt: validationFinishedAt,
          },
        }),
        this.prisma.documentProgressEvent.create({
          data: {
            documentId,
            tenantId,
            jobId,
            attempt: 0,
            stage: 'queued',
            status: DOCUMENT_PROGRESS_STATUS.QUEUED,
            startedAt: validationFinishedAt,
          },
        }),
      ];
      await this.prisma.$transaction(writes);
      await this.queue.enqueue(
        {
          documentId,
          versionId,
          tenantId,
          userId,
          storageProvider: storedObject.storageProvider,
          storageKey: storedObject.id,
          filename,
          checksum,
          fileSize: file.size,
        },
        jobId,
      );
      await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
      await this.storageAudit(tenantId, userId, `${storedObject.storageProvider}_DOCUMENT_UPLOADED`, {
        documentId, fileSize: file.size, mimeType: file.mimetype, checksum,
      });
    } catch (error) {
      if (existingDocumentId)
        await this.prisma.appDocumentVersion
          .updateMany({ where: { id: versionId, tenantId }, data: { status: APP_DOCUMENT_VERSION_STATUS.FAILED } })
          .catch(() => undefined);
      else
        await this.prisma.appDocument
          .deleteMany({ where: { id: documentId, tenantId } })
          .catch(() => undefined);
      if ((error as { code?: string }).code === 'P2002') {
        const racedDuplicate = existingDocumentId
          ? null
          : await this.prisma.appDocument.findFirst({ where: { tenantId, checksum } });
        if (racedDuplicate) {
          await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
          await this.storage.cleanupResource(this.prisma, storedObject.storageProvider, storedObject.id, 'UNREFERENCED_DOCUMENT_FILE').catch(() => undefined);
          await this.recoverQueuedUpload(racedDuplicate.id, tenantId, userId);
          return { document: await this.get(racedDuplicate.id, tenantId), duplicate: true };
        }
        if (existingDocumentId) {
          const racedVersion = await this.prisma.appDocumentVersion.findFirst({
            where: { documentId: existingDocumentId, checksum },
          });
          if (racedVersion) {
            await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
            await this.storage.cleanupResource(this.prisma, storedObject.storageProvider, storedObject.id, 'UNREFERENCED_DOCUMENT_FILE').catch(() => undefined);
            await this.recoverQueuedUpload(existingDocumentId, tenantId, userId, racedVersion.id);
            return {
              document: await this.get(existingDocumentId, tenantId),
              duplicate: true,
              version: this.safeVersion(racedVersion),
            };
          }
          await this.storage.cleanupResource(this.prisma, storedObject.storageProvider, storedObject.id, 'UNREFERENCED_DOCUMENT_FILE').catch(() => undefined);
          return this.upload(file, tenantId, userId, existingDocumentId, replacementReason);
        }
      }
      await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
      await this.storage.cleanupResource(this.prisma, storedObject.storageProvider, storedObject.id, 'UNREFERENCED_DOCUMENT_FILE').catch(() => undefined);
      throw error;
    }
    return {
      document: await this.get(documentId, tenantId),
      duplicate: false,
      version: { id: versionId, versionNumber, jobId, status: APP_DOCUMENT_VERSION_STATUS.QUEUED },
    };
  }

  private storageAudit(tenantId: string, userId: string | undefined, action: string, details: Record<string, unknown>) {
    return this.prisma.auditLog?.create({
      data: { tenantId, userId: userId ?? null, action, details: details as Prisma.InputJsonValue },
    })?.catch(() => undefined) ?? Promise.resolve();
  }

  private safeVersion<T extends { fileSize: bigint; filename: string; storageKey?: string | null; storageFolder?: string | null }>(
    version: T,
  ) {
    const { storageKey: _storageKey, storageFolder: _storageFolder, ...publicVersion } = version;
    return {
      ...publicVersion,
      filename: safeDisplayName(version.filename),
      fileSize: Number(version.fileSize),
      contentAvailable: Boolean(version.storageKey),
    };
  }

  async listVersions(documentId: string, tenantId: string, page = 1, limit = 20) {
    const document = await this.prisma.appDocument.findFirst({
      where: { id: documentId, tenantId },
      select: { id: true, activeVersionId: true },
    });
    if (!document) throw new NotFoundException('DOCUMENT_NOT_FOUND');
    const [versions, total] = await this.prisma.$transaction([
      this.prisma.appDocumentVersion.findMany({
        where: { documentId, tenantId },
        orderBy: { versionNumber: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.appDocumentVersion.count({ where: { documentId, tenantId } }),
    ]);
    return {
      documentId,
      activeVersionId: document.activeVersionId,
      page,
      limit,
      total,
      versions: versions.map((version) => this.safeVersion(version)),
    };
  }

  async getVersion(documentId: string, versionId: string, tenantId: string) {
    const version = await this.prisma.appDocumentVersion.findFirst({
      where: { id: versionId, documentId, tenantId },
      include: { document: { select: { activeVersionId: true } } },
    });
    if (!version) throw new NotFoundException('DOCUMENT_VERSION_NOT_FOUND');
    return { ...this.safeVersion(version), active: version.document.activeVersionId === version.id };
  }

  async restoreVersion(documentId: string, versionId: string, tenantId: string, userId?: string) {
    const version = await this.prisma.appDocumentVersion.findFirst({
      where: { id: versionId, documentId, tenantId },
    });
    if (!version) throw new NotFoundException('DOCUMENT_VERSION_NOT_FOUND');
    if (!REINDEXABLE_VERSION_STATUSES.includes(version.status))
      throw new BadRequestException('VERSION_NOT_RETRIEVAL_READY');
    const document = await this.prisma.appDocument.findFirst({
      where: { id: documentId, tenantId },
      select: { activeVersionId: true },
    });
    if (document?.activeVersionId === version.id)
      return {
        documentId,
        activeVersionId: version.id,
        versionNumber: version.versionNumber,
        status: 'already_active',
      };
    if (version.chunkingStrategy === 'legacy' && !version.storageKey) {
      await this.prisma.$transaction([
        this.prisma.appDocument.updateMany({
          where: { id: documentId, tenantId },
          data: {
            activeVersionId: version.id,
            filename: version.filename,
            fileType: version.filename.split('.').at(-1) || 'unknown',
            fileSize: version.fileSize,
            status: APP_DOCUMENT_STATUS.READY,
            stage: 'completed',
            progress: 100,
            errorCode: null,
            failureCode: null,
          },
        }),
        this.prisma.appDocumentVersion.updateMany({
          where: { id: version.id, documentId, tenantId },
          data: { status: APP_DOCUMENT_VERSION_STATUS.READY },
        }),
      ]);
      return {
        documentId,
        activeVersionId: version.id,
        versionNumber: version.versionNumber,
        status: 'restored_legacy_index',
      };
    }
    if (version.activeIndexGeneration === null || version.indexedChunkCount < 1)
      throw new BadRequestException('VERSION_NOT_RETRIEVAL_READY');
    return this.reindexVersion(documentId, versionId, tenantId, userId, true);
  }

  async reindexVersion(
    documentId: string,
    versionId: string,
    tenantId: string,
    userId?: string,
    publishAfter = false,
  ) {
    const version = await this.prisma.appDocumentVersion.findFirst({
      where: { id: versionId, documentId, tenantId },
    });
    if (!version) throw new NotFoundException('DOCUMENT_VERSION_NOT_FOUND');
    if (!version.storageKey) throw new BadRequestException('VERSION_CONTENT_UNAVAILABLE');
    try {
      const source = await this.storage.metadata(version.storageProvider, version.storageKey);
      if (!source) throw new BadRequestException('VERSION_CONTENT_UNAVAILABLE');
    } catch {
      throw new BadRequestException('VERSION_CONTENT_UNAVAILABLE');
    }
    const documentBeforeAttempt = await this.prisma.appDocument.findFirst({
      where: { id: documentId, tenantId, deleteRequested: false, status: { in: [...TERMINAL_DOCUMENT_STATUSES] } },
      select: { status: true, stage: true, progress: true, jobId: true, completedAt: true, cancelRequested: true },
    });
    if (!documentBeforeAttempt) throw new NotFoundException('DOCUMENT_NOT_FOUND');
    if (ACTIVE_VERSION_STATUSES.includes(version.status))
      throw new BadRequestException('VERSION_JOB_ALREADY_ACTIVE');
    const jobId = randomUUID();
    const nextGeneration = version.indexGeneration + 1;
    await this.prisma.$transaction(async (tx) => {
        const documentClaim = await tx.appDocument.updateMany({
          where: {
            id: documentId,
            tenantId,
            deleteRequested: false,
            cancelRequested: documentBeforeAttempt.cancelRequested,
            status: { in: [...TERMINAL_DOCUMENT_STATUSES] },
          },
          data: {
            jobId,
            ...(version.activeIndexGeneration === null
              ? { status: APP_DOCUMENT_STATUS.QUEUED, stage: 'queued', progress: null }
              : {}),
            errorCode: null,
            failureCode: null,
            completedAt: null,
            cancelRequested: false,
          },
        });
        if (documentClaim.count <= CLAIM_ROW_COUNT.NONE || documentClaim.count > CLAIM_ROW_COUNT.ONE)
          throw new BadRequestException('DOCUMENT_REMOVAL_PENDING');
        const versionClaim = await tx.appDocumentVersion.updateMany({
          where: {
            id: version.id,
            documentId,
            tenantId,
            status: { in: [...REINDEXABLE_VERSION_STATUSES] },
            cancelRequested: version.cancelRequested,
          },
          data: {
            status: version.activeIndexGeneration === null ? APP_DOCUMENT_VERSION_STATUS.QUEUED : APP_DOCUMENT_VERSION_STATUS.REINDEXING,
            jobId,
            cancelRequested: false,
            publishRequested: publishAfter,
            indexGeneration: nextGeneration,
          },
        });
        if (versionClaim.count <= CLAIM_ROW_COUNT.NONE || versionClaim.count > CLAIM_ROW_COUNT.ONE)
          throw new BadRequestException('VERSION_JOB_ALREADY_ACTIVE');
        await tx.documentProgressEvent.create({
          data: {
            documentId,
            tenantId,
            jobId,
            attempt: 0,
            stage: 'queued',
            status: DOCUMENT_PROGRESS_STATUS.QUEUED,
            startedAt: new Date(),
          },
        });
      }, { isolationLevel: 'Serializable' });
    try {
      await this.queue.enqueue(
        {
          documentId,
          versionId,
          tenantId,
          userId,
          storageKey: version.storageKey,
          storageProvider: this.storage.provider(version.storageProvider),
          filename: version.filename,
          checksum: version.checksum || '',
          fileSize: Number(version.fileSize),
        },
        jobId,
      );
    } catch (error) {
      await this.prisma.appDocumentVersion.updateMany({
        where: { id: version.id, jobId, cancelRequested: false },
        data: { status: version.activeIndexGeneration !== null ? APP_DOCUMENT_VERSION_STATUS.READY : APP_DOCUMENT_VERSION_STATUS.FAILED, jobId: null, cancelRequested: false, publishRequested: false },
      });
      await this.prisma.appDocument.updateMany({
        where: { id: documentId, tenantId, jobId, deleteRequested: false, cancelRequested: false },
        data: {
          jobId: documentBeforeAttempt.jobId,
          status: documentBeforeAttempt.status,
          stage: documentBeforeAttempt.stage,
          progress: documentBeforeAttempt.progress,
          errorCode: version.activeIndexGeneration === null ? 'DOCUMENT_JOB_ENQUEUE_FAILED' : null,
          failureCode: version.activeIndexGeneration === null ? 'DOCUMENT_JOB_ENQUEUE_FAILED' : null,
          completedAt: documentBeforeAttempt.completedAt,
        },
      });
      await this.prisma.documentProgressEvent.updateMany({
        where: { documentId, tenantId, jobId, status: DOCUMENT_PROGRESS_STATUS.QUEUED },
        data: { status: DOCUMENT_PROGRESS_STATUS.FAILED, failureCode: 'DOCUMENT_JOB_ENQUEUE_FAILED', finishedAt: new Date() },
      });
      throw error;
    }
    return { documentId, versionId, jobId, indexGeneration: nextGeneration, status: APP_DOCUMENT_VERSION_STATUS.QUEUED };
  }

  async cancelVersionJob(documentId: string, versionId: string, tenantId: string) {
    const version = await this.prisma.appDocumentVersion.findFirst({
      where: { id: versionId, documentId, tenantId },
    });
    if (!version) throw new NotFoundException('DOCUMENT_VERSION_NOT_FOUND');
    if (!version.jobId || !ACTIVE_VERSION_STATUSES.includes(version.status))
      throw new BadRequestException('VERSION_JOB_NOT_ACTIVE');
    const job = await this.queue.queue.getJob(version.jobId);
    const state = await job?.getState();
    if (job && ['waiting', 'delayed', 'waiting-children'].includes(state || '')) {
      await job.remove();
      await this.prisma.appDocumentVersion.updateMany({
        where: { id: version.id, jobId: version.jobId },
        data: { status: version.activeIndexGeneration !== null ? APP_DOCUMENT_VERSION_STATUS.READY : APP_DOCUMENT_VERSION_STATUS.CANCELLED, cancelRequested: true },
      });
      await this.prisma.appDocument.updateMany({
        where: { id: documentId, tenantId, jobId: version.jobId, deleteRequested: false, cancelRequested: false },
        data: {
          ...(version.activeIndexGeneration === null
            ? { status: APP_DOCUMENT_STATUS.CANCELLED, stage: APP_DOCUMENT_STATUS.CANCELLED, progress: null, completedAt: new Date() }
            : {}),
          jobId: null,
        },
      });
      return { documentId, versionId, status: APP_DOCUMENT_VERSION_STATUS.CANCELLED };
    }
    await this.prisma.appDocumentVersion.updateMany({
      where: { id: version.id, jobId: version.jobId },
      data: { cancelRequested: true },
    });
    return { documentId, versionId, status: 'cancelling' };
  }

  async uploadBatch(
    files: Array<{ filename: string; originalName: string; mimetype: string; size: number; path: string }>,
    tenantId = config.tenantId,
    userId?: string,
  ) {
    if (!files.length) throw new BadRequestException('FILES_REQUIRED');
    if (
      files.length > config.maxBatchFiles ||
      files.reduce((total, file) => total + file.size, 0) > config.maxBatchBytes
    ) {
      await Promise.all(files.map((file) => this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined)));
      throw new BadRequestException('BATCH_LIMIT_EXCEEDED');
    }
    const accepted = [];
    const rejected: Array<{ filename: string; code: string }> = [];
    for (const file of files) {
      try {
        accepted.push(await this.upload(file, tenantId, userId));
      } catch (error) {
        await this.storage.cleanupTemporaryUpload(file.filename).catch(() => undefined);
        rejected.push({
          filename: safeDisplayName(file.originalName),
          code: (error as { response?: string; message?: string }).response?.toString() || 'UPLOAD_REJECTED',
        });
      }
    }
    return { accepted, rejected };
  }

  async remove(id: string, tenantId = config.tenantId, userId?: string) {
    const doc = await this.prisma.appDocument.findFirst({ where: { id, tenantId } });
    if (!doc) return { id, status: 'removed' };
    const versions = await this.prisma.appDocumentVersion.findMany({
      where: { documentId: id, tenantId },
      select: { id: true, jobId: true, status: true, activeIndexGeneration: true },
    });
    await this.prisma.appDocument.updateMany({ where: { id, tenantId }, data: { cancelRequested: true, deleteRequested: true, status: APP_DOCUMENT_STATUS.REMOVING, stage: APP_DOCUMENT_STATUS.REMOVING } });
    const activeVersionJobs = versions.filter(
      (version) => version.jobId && ACTIVE_VERSION_STATUSES.includes(version.status),
    );
    let activeWorker = false;
    for (const version of activeVersionJobs) {
      const queueJob = await this.queue.queue.getJob(version.jobId!);
      const state = await queueJob?.getState();
      if (state === 'active') {
        activeWorker = true;
        continue;
      }
      if (queueJob && ['waiting', 'delayed', 'waiting-children'].includes(state || ''))
        await queueJob.remove();
      await this.prisma.appDocumentVersion.updateMany({ where: { id: version.id, tenantId }, data: { status: APP_DOCUMENT_VERSION_STATUS.CANCELLED, cancelRequested: true, publishRequested: false } });
    }
    if (activeWorker) {
      await this.prisma.$transaction([
        this.prisma.appDocument.updateMany({
          where: { id, tenantId },
          data: { cancelRequested: true, deleteRequested: true, stage: 'cancelling' },
        }),
        this.prisma.appDocumentVersion.updateMany({
          where: { documentId: id, tenantId, status: { in: [...ACTIVE_VERSION_STATUSES] } },
          data: { cancelRequested: true },
        }),
      ]);
      return { id, status: 'cancelling' };
    }
    if (doc.jobId && ACTIVE_DOCUMENT_STATUSES.includes(doc.status)) {
      const queuedJob = await this.queue.queue.getJob(doc.jobId);
      const state = await queuedJob?.getState();
      if (queuedJob && (state === 'waiting' || state === 'delayed' || state === 'waiting-children'))
        await queuedJob.remove();
      if (state === 'active') {
        activeWorker = true;
      }
    }
    if (activeWorker) {
      await this.prisma.appDocument.updateMany({ where: { id, tenantId }, data: { stage: 'cancelling' } });
      return { id, status: 'cancelling' };
    }
    await cleanupPendingDocumentRemoval(this.prisma, this.typegraph, this.storage, id, tenantId, userId);
    await this.storageAudit(tenantId, userId, 'ICN_AI_DOCUMENT_REMOVED', { documentId: id });
    return { id, status: 'removed' };
  }
}
