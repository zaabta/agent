CREATE TABLE "private_destination_approvals" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "profile_id" TEXT NOT NULL,
    "hostname" VARCHAR(253) NOT NULL,
    "port" INTEGER NOT NULL,
    "addresses" TEXT[] NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "requested_by" UUID NOT NULL,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMP(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMP(3),
    "revoked_by" UUID,
    "revoked_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "private_destination_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "private_destination_approvals_port_check" CHECK ("port" BETWEEN 1 AND 65535),
    CONSTRAINT "private_destination_approvals_addresses_check" CHECK (cardinality("addresses") BETWEEN 1 AND 16),
    CONSTRAINT "private_destination_approvals_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'SUPERSEDED'))
);

CREATE INDEX "private_destination_approvals_tenant_id_profile_id_status_created_at_idx"
    ON "private_destination_approvals"("tenant_id", "profile_id", "status", "created_at" DESC);
CREATE INDEX "private_destination_approvals_hostname_port_status_idx"
    ON "private_destination_approvals"("hostname", "port", "status");
CREATE UNIQUE INDEX "private_destination_approvals_one_active_per_profile_idx"
    ON "private_destination_approvals"("tenant_id", "profile_id")
    WHERE "status" IN ('PENDING', 'APPROVED');

ALTER TABLE "private_destination_approvals"
    ADD CONSTRAINT "private_destination_approvals_tenant_id_profile_id_fkey"
    FOREIGN KEY ("tenant_id", "profile_id")
    REFERENCES "custom_tool_connection_profiles"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
