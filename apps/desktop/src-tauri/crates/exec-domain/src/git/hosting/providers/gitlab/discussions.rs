use super::super::client::Client;
use super::support::*;
use crate::reliability::ServiceError;

pub(super) async fn find(
    client: &Client,
    number: u64,
    note_id: u64,
) -> Result<String, ServiceError> {
    if note_id == 0 || note_id > 9_007_199_254_740_991 {
        return Err(invalid());
    }
    for page in 1..=100 {
        let response = client
            .request(
                "GET",
                &list(&format!("merge_requests/{number}/discussions"), page),
                None,
            )
            .await?;
        let discussions = array(&response)?;
        for discussion in discussions {
            if array(&discussion["notes"])?
                .iter()
                .any(|note| note["id"].as_u64() == Some(note_id) && note["system"] != true)
            {
                let id = discussion["id"].as_str().ok_or_else(malformed)?;
                discussion_id(id)?;
                return Ok(id.to_owned());
            }
        }
        if discussions.len() < 100 {
            return Err(ServiceError::new(
                "provider_comment_missing",
                "This comment is unavailable in the merge request. Refresh its discussions.",
                false,
            ));
        }
    }
    Err(unsupported(
        "This merge request has too many discussions to search here. Reply on GitLab instead.",
    ))
}
