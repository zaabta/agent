import type { PrismaService } from '../prisma/prisma.service.js';
import type { TypegraphService } from '../typegraph/typegraph.service.js';
import type { DocumentStorageService } from './document-storage.service.js';

/** Remove one pending ICN AI registration only after its RAG scope is gone. */
export async function cleanupPendingDocumentRemoval(
  prisma: PrismaService,
  typegraph: TypegraphService,
  storage: DocumentStorageService,
  documentId: string,
  tenantId: string,
  userId?: string,
) {
  const document = await prisma.appDocument.findFirst({
    where: { id: documentId, tenantId, deleteRequested: true },
    select: { id: true, storageKey: true, storageProvider: true },
  });
  if (!document) return false;

  const versions = await prisma.appDocumentVersion.findMany({
    where: { documentId, tenantId },
    select: { storageKey: true, storageProvider: true },
  });

  // TypeGraph delete is scoped to this document; shared entities remain in place.
  // Any failure leaves deleteRequested set so a later request or startup can retry.
  await typegraph.deleteDocumentScope(documentId, undefined, tenantId, userId);
  await prisma.appDocumentCell.deleteMany({ where: { documentId, tenantId } });

  const resources = new Set([document, ...versions].filter((item) => item.storageKey).map((item) => `${item.storageProvider}\0${item.storageKey}`));
  for (const resource of resources) {
    const [provider, key] = resource.split('\0');
    await storage.cleanupResource(prisma, provider, key, 'UNREFERENCED_DOCUMENT_FILE', documentId);
  }

  const deleted = await prisma.appDocument.deleteMany({
    where: { id: documentId, tenantId, deleteRequested: true },
  });
  return deleted.count > 0;
}
