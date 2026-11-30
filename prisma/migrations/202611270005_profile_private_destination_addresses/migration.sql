ALTER TABLE "custom_tool_connection_profiles"
ADD COLUMN "private_destination_addresses" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
