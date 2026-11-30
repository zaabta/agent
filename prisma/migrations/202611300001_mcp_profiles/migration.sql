ALTER TABLE "custom_tool_connection_profiles"
  ADD COLUMN "mcp_server_url" TEXT,
  ADD COLUMN "mcp_transport" VARCHAR(32),
  ADD COLUMN "mcp_auth_mode" VARCHAR(24),
  ADD COLUMN "mcp_allowed_tools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "mcp_discovered_tools" JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN "mcp_connection_status" VARCHAR(24) NOT NULL DEFAULT 'DISCONNECTED',
  ADD COLUMN "mcp_last_discovery_at" TIMESTAMP(3);

CREATE TABLE "mcp_tool_executions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" TEXT NOT NULL,
  "profile_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "tool_name" VARCHAR(128) NOT NULL,
  "logical_request_id" TEXT NOT NULL,
  "conversation_id" UUID,
  "latency_ms" INTEGER NOT NULL,
  "success" BOOLEAN NOT NULL,
  "error_category" VARCHAR(64),
  "arguments" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mcp_tool_executions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "mcp_tool_executions_tenant_id_profile_id_created_at_idx"
  ON "mcp_tool_executions"("tenant_id", "profile_id", "created_at" DESC);
CREATE INDEX "mcp_tool_executions_logical_request_id_idx"
  ON "mcp_tool_executions"("logical_request_id");
CREATE INDEX "mcp_tool_executions_conversation_id_created_at_idx"
  ON "mcp_tool_executions"("conversation_id", "created_at" DESC);
