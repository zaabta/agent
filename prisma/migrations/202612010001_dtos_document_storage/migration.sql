ALTER TABLE "app_documents"
  ADD COLUMN "mime_type" TEXT NOT NULL DEFAULT 'application/octet-stream',
  ADD COLUMN "storage_provider" TEXT NOT NULL DEFAULT 'LOCAL',
  ADD COLUMN "storage_folder" TEXT,
  ADD COLUMN "storage_status" TEXT NOT NULL DEFAULT 'AVAILABLE';

ALTER TABLE "app_document_versions"
  ADD COLUMN "storage_provider" TEXT NOT NULL DEFAULT 'LOCAL',
  ADD COLUMN "storage_folder" TEXT,
  ADD COLUMN "storage_status" TEXT NOT NULL DEFAULT 'AVAILABLE';

CREATE INDEX "app_documents_tenant_id_storage_provider_idx"
  ON "app_documents"("tenant_id", "storage_provider");
CREATE INDEX "app_document_versions_tenant_id_storage_provider_idx"
  ON "app_document_versions"("tenant_id", "storage_provider");
