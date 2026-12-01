ALTER TABLE "app_documents"
ADD COLUMN "privacy_classification" VARCHAR(24) NOT NULL DEFAULT 'UNKNOWN';
