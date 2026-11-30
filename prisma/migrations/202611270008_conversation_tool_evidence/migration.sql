ALTER TABLE "conversation_contexts"
ADD COLUMN "tool_evidence" JSONB NOT NULL DEFAULT '[]'::jsonb;
