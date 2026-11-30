CREATE TABLE IF NOT EXISTS "mcp_server_settings" (
  "tenant_id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "mask_personal_data" BOOLEAN NOT NULL DEFAULT true,
  "mask_fields" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "max_response_bytes" INTEGER NOT NULL DEFAULT 262144,
  "rate_limit_per_minute" INTEGER NOT NULL DEFAULT 60,
  "updated_by" UUID,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mcp_server_settings_pkey" PRIMARY KEY ("tenant_id")
);

CREATE TABLE IF NOT EXISTS "mcp_tool_exposures" (
  "tenant_id" TEXT NOT NULL,
  "tool_id" VARCHAR(160) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "read_only" BOOLEAN NOT NULL DEFAULT false,
  "sensitivity" VARCHAR(24) NOT NULL DEFAULT 'CONFIDENTIAL',
  "mask_fields" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updated_by" UUID,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mcp_tool_exposures_pkey" PRIMARY KEY ("tenant_id", "tool_id")
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_clients" (
  "id" UUID NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "client_id" VARCHAR(128) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "secret_hash" VARCHAR(64) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mcp_oauth_clients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_tokens" (
  "id" UUID NOT NULL,
  "token_hash" VARCHAR(64) NOT NULL,
  "client_id" VARCHAR(128) NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mcp_oauth_tokens_pkey" PRIMARY KEY ("id")
);



CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_clients_client_id_key" ON "mcp_oauth_clients"("client_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_tokens_client_id_fkey'
      AND conrelid = 'mcp_oauth_tokens'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_tokens"
      ADD CONSTRAINT "mcp_oauth_tokens_client_id_fkey"
      FOREIGN KEY ("client_id") REFERENCES "mcp_oauth_clients"("client_id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_tokens_token_hash_key" ON "mcp_oauth_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "mcp_oauth_clients_tenant_id_created_at_idx" ON "mcp_oauth_clients"("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "mcp_oauth_clients_user_id_tenant_id_idx" ON "mcp_oauth_clients"("user_id", "tenant_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_tokens_client_id_expires_at_idx" ON "mcp_oauth_tokens"("client_id", "expires_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_tokens_tenant_id_user_id_expires_at_idx" ON "mcp_oauth_tokens"("tenant_id", "user_id", "expires_at");
