//! Pure shaping of resolved candidates into answers: no lookup happens here.
use super::personal_open::{not_found, Scope};
use super::personal_open_types::{
    ClaimView, PersonalAccess, PersonalAdmission, PersonalClaim, PersonalResourceItem,
};
use super::personal_resources::PersonalResourceCandidate;
use crate::fs::read_regular_file;
use crate::reliability::ServiceError;
use crate::store::orchestration::PersonalResource;

pub(super) fn claim_view(claim: &PersonalClaim) -> ClaimView {
    ClaimView {
        worker_id: claim.worker_id.clone(),
        generation: claim.generation,
        report_revision: claim.report_revision,
    }
}

pub(super) fn item(
    descriptor: &PersonalResource,
    claim: Option<ClaimView>,
) -> PersonalResourceItem {
    PersonalResourceItem {
        resource_id: descriptor.resource_id.clone(),
        kind: descriptor.kind,
        title: descriptor.title.clone(),
        version: descriptor.version.clone(),
        state: descriptor.state,
        surface: None,
        claim,
    }
}

pub(super) fn candidate_item(
    candidate: &PersonalResourceCandidate,
    claim: Option<ClaimView>,
) -> PersonalResourceItem {
    PersonalResourceItem {
        surface: candidate.target.surface(),
        ..item(&candidate.descriptor, claim)
    }
}

pub(super) fn file_admission(
    scope: &Scope,
    relative: &str,
) -> Result<PersonalAdmission, ServiceError> {
    // One no-follow descriptor walk: classification, content and hash all come from that handle.
    let read =
        read_regular_file(&scope.folder, std::path::Path::new(relative)).ok_or_else(not_found)?;
    let editable = read.content.is_some();
    let metadata = read.metadata;
    Ok(PersonalAdmission::File {
        name: metadata.name,
        relative_path: relative.to_string(),
        size: metadata.size,
        modified_at: metadata.modified_at,
        language: metadata.language,
        content_kind: metadata.content_kind,
        mode: metadata.mode,
        content: read.content,
        sha256: read.sha256,
        read_only: !editable || scope.access != PersonalAccess::Edit,
    })
}
