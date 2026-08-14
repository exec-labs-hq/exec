-- +goose Up

-- Cloud organizations ("Workspaces" in product copy). Clerk owns organization
-- identity, so the Clerk ID is the stable primary key. Names are deliberately
-- NOT unique: an employee-created "Acme" and an officially verified "Acme" must
-- be able to coexist as independent tenants without any automatic merge.
CREATE TABLE organizations (
    id text PRIMARY KEY CHECK (id ~ '^org_[A-Za-z0-9]+$'),
    name text NOT NULL,
    slug text NOT NULL DEFAULT '',
    image_url text NOT NULL DEFAULT '',
    created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
    verification_status text NOT NULL DEFAULT 'unverified'
        CHECK (verification_status IN ('unverified', 'domain_verified')),
    -- Monotonic mirror version. A late webhook redelivery must never overwrite
    -- a newer synchronous mutation result.
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    archived_at timestamptz,
    clerk_created_at timestamptz,
    clerk_updated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT organizations_name_length CHECK (length(name) BETWEEN 1 AND 100),
    CONSTRAINT organizations_slug_length CHECK (length(slug) <= 100),
    CONSTRAINT organizations_image_url_length CHECK (length(image_url) <= 2048)
);

CREATE INDEX organizations_creator_idx
    ON organizations(created_by_user_id, created_at DESC)
    WHERE deleted_at IS NULL;

-- One row per (organization, user). Rejoining restores and clears deleted_at
-- rather than creating an ambiguous second active row.
CREATE TABLE organization_memberships (
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    clerk_membership_id text,
    role text NOT NULL CHECK (role IN ('org:admin', 'org:member')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (organization_id, user_id)
);

CREATE UNIQUE INDEX organization_memberships_clerk_id_idx
    ON organization_memberships(clerk_membership_id)
    WHERE clerk_membership_id IS NOT NULL;
CREATE INDEX organization_memberships_user_idx
    ON organization_memberships(user_id, updated_at DESC)
    WHERE deleted_at IS NULL;
-- Serves the last-admin invariant check without scanning inactive rows.
CREATE INDEX organization_memberships_role_idx
    ON organization_memberships(organization_id, role)
    WHERE deleted_at IS NULL;

-- Invitation mirror. Exec never stores an invitation token or any provider
-- secret; Clerk owns delivery and acceptance.
CREATE TABLE organization_invitations (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email text NOT NULL,
    role text NOT NULL CHECK (role IN ('org:admin', 'org:member')),
    status text NOT NULL
        CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    inviter_user_id text REFERENCES users(id) ON DELETE SET NULL,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    accepted_at timestamptz,
    revoked_at timestamptz,
    CONSTRAINT organization_invitations_email_normalized CHECK (email = lower(email)),
    CONSTRAINT organization_invitations_email_length CHECK (length(email) BETWEEN 3 AND 320)
);

CREATE INDEX organization_invitations_org_idx
    ON organization_invitations(organization_id, status, created_at DESC, id DESC);
CREATE INDEX organization_invitations_pending_email_idx
    ON organization_invitations(email)
    WHERE status = 'pending';

-- Company domain records. Email affiliation alone never grants official status;
-- only ownership-grade verification does.
CREATE TABLE organization_domains (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    domain text NOT NULL,
    affiliation_status text NOT NULL DEFAULT 'unverified'
        CHECK (affiliation_status IN ('unverified', 'pending', 'verified', 'failed')),
    ownership_status text NOT NULL DEFAULT 'unverified'
        CHECK (ownership_status IN ('unverified', 'pending', 'verified', 'failed')),
    enrollment_mode text NOT NULL DEFAULT 'manual'
        CHECK (enrollment_mode IN ('manual', 'automatic_suggestion', 'automatic_invitation')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    verified_at timestamptz,
    deleted_at timestamptz,
    CONSTRAINT organization_domains_normalized CHECK (domain = lower(domain)),
    CONSTRAINT organization_domains_length CHECK (length(domain) BETWEEN 3 AND 253)
);

CREATE INDEX organization_domains_org_idx
    ON organization_domains(organization_id, created_at DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX organization_domains_lookup_idx
    ON organization_domains(domain)
    WHERE deleted_at IS NULL;
-- At most one ownership-verified organization may hold a domain.
CREATE UNIQUE INDEX organization_domains_owned_idx
    ON organization_domains(domain)
    WHERE ownership_status = 'verified' AND deleted_at IS NULL;
-- One active record per (organization, domain).
CREATE UNIQUE INDEX organization_domains_unique_active_idx
    ON organization_domains(organization_id, domain)
    WHERE deleted_at IS NULL;

-- Append-only administrative audit trail. Metadata is allowlisted by the
-- service; provider bodies, tokens, and unrelated profile data never land here.
CREATE TABLE organization_audit_events (
    id uuid PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
    action text NOT NULL,
    target_type text NOT NULL DEFAULT '',
    target_id text NOT NULL DEFAULT '',
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT organization_audit_events_action_length CHECK (length(action) BETWEEN 1 AND 100),
    CONSTRAINT organization_audit_events_metadata_object CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX organization_audit_events_org_idx
    ON organization_audit_events(organization_id, created_at DESC, id DESC);

-- Durable record of every cross-system mutation. Clerk and Postgres cannot
-- share a transaction, so an uncertain provider outcome becomes a reconciling
-- operation instead of a blind retry that could duplicate an organization.
CREATE TABLE organization_mutations (
    id uuid PRIMARY KEY,
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
    actor_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id text REFERENCES organizations(id) ON DELETE SET NULL,
    kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
    request_hash text NOT NULL CHECK (length(request_hash) = 64),
    status text NOT NULL
        CHECK (status IN ('pending', 'succeeded', 'failed', 'reconciling')),
    provider_resource_id text,
    safe_error_code text CHECK (safe_error_code IS NULL OR length(safe_error_code) <= 64),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    UNIQUE (actor_user_id, kind, idempotency_key)
);

CREATE INDEX organization_mutations_unsettled_idx
    ON organization_mutations(updated_at)
    WHERE status IN ('pending', 'reconciling');
CREATE INDEX organization_mutations_expiry_idx
    ON organization_mutations(expires_at);

-- +goose Down
DROP TABLE IF EXISTS organization_mutations;
DROP TABLE IF EXISTS organization_audit_events;
DROP TABLE IF EXISTS organization_domains;
DROP TABLE IF EXISTS organization_invitations;
DROP TABLE IF EXISTS organization_memberships;
DROP TABLE IF EXISTS organizations;
