// Package cloudrepos owns machine-independent repository identity.
//
// A Project is shared across an organization by its canonical remote, never by
// a local row id or a filesystem path, so every feature that binds portable
// records to a repository needs the same resolution rule. It lives in one place
// because the deduplication and the concurrent-create race below are easy to get
// subtly wrong, and two copies that drift would split one team's repository into
// two.
package cloudrepos

import (
	"context"
	"errors"
	"strings"

	"github.com/exec/api/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Origin distinguishes a repository the team can share from one that only
// exists on a single Mac.
const (
	OriginRemote = "remote"
	OriginLocal  = "local"
)

// MaxRemoteLength mirrors the database constraint on canonical_remote.
const MaxRemoteLength = 2048

// Identity is the portable description of a repository as the desktop sees it.
// The desktop normalizes the remote; the service only trims and bounds it,
// because re-normalizing here with slightly different rules would merge or split
// repositories behind the person's back.
type Identity struct {
	CanonicalRemote string
	Origin          string
	DisplayName     string
}

// ErrInvalid reports an identity the service refuses to store.
var ErrInvalid = errors.New("invalid repository identity")

// Normalize applies the one rule the service owns: an empty remote is local, and
// a local repository never carries a remote.
func (i Identity) Normalize() Identity {
	remote := strings.TrimSpace(i.CanonicalRemote)
	origin := OriginRemote
	if i.Origin == OriginLocal || remote == "" {
		origin, remote = OriginLocal, ""
	}
	return Identity{CanonicalRemote: remote, Origin: origin, DisplayName: strings.TrimSpace(i.DisplayName)}
}

// Valid reports whether an identity is within the bounds the database enforces.
func (i Identity) Valid() bool {
	n := i.Normalize()
	return len(n.CanonicalRemote) <= MaxRemoteLength && len(n.DisplayName) <= 200
}

// Resolve returns the cloud repository id for an identity inside one
// organization, creating the row when it is new.
//
// A remote repository is deduplicated by its canonical remote so two people who
// clone the same repository land on one shared row. A local-only repository
// always gets its own row and is never shared, because two people's private
// folders are not the same repository just because both are private.
//
// Runs on the caller's querier so it can join a larger transaction.
func Resolve(ctx context.Context, q db.Querier, organizationID string, identity Identity) (string, error) {
	in := identity.Normalize()
	if organizationID == "" || !in.Valid() {
		return "", ErrInvalid
	}
	if in.Origin == OriginRemote {
		if existing, err := lookup(ctx, q, organizationID, in.CanonicalRemote); err == nil {
			return existing, nil
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
	}
	id := "repo_" + uuid.NewString()
	if _, err := q.Exec(ctx,
		`INSERT INTO cloud_repositories (id, organization_id, canonical_remote, origin, display_name)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (organization_id, canonical_remote)
		   WHERE deleted_at IS NULL AND canonical_remote <> '' DO NOTHING`,
		id, organizationID, in.CanonicalRemote, in.Origin, in.DisplayName); err != nil {
		return "", err
	}
	if in.Origin == OriginLocal {
		return id, nil
	}
	// A concurrent create may have won the unique remote row, in which case the
	// insert above did nothing and the winner's id is the shared one.
	return lookup(ctx, q, organizationID, in.CanonicalRemote)
}

func lookup(ctx context.Context, q db.Querier, organizationID, remote string) (string, error) {
	var id string
	err := q.QueryRow(ctx,
		`SELECT id FROM cloud_repositories
		 WHERE organization_id = $1 AND canonical_remote = $2 AND deleted_at IS NULL`,
		organizationID, remote).Scan(&id)
	return id, err
}
