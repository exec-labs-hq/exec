use super::super::identity::{Provider, ProviderRepository};
use serde_json::{json, Value};

pub(crate) const OID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
pub(crate) const REPO_ID: &str = "3411ebc1-d5aa-464f-9615-0b527bc66719";

pub(crate) fn repository(azure: bool) -> ProviderRepository {
    ProviderRepository {
        provider: if azure {
            Provider::AzureDevops
        } else {
            Provider::Bitbucket
        },
        host: if azure {
            "dev.azure.com"
        } else {
            "bitbucket.org"
        }
        .into(),
        owner: if azure { "org" } else { "team" }.into(),
        repository: "repo".into(),
        project: azure.then(|| "Console".into()),
        organization: azure.then(|| "org".into()),
        api_base: if azure {
            "https://dev.azure.com/org/Console/_apis/git/repositories/repo/"
        } else {
            "https://api.bitbucket.org/2.0/repositories/team/repo/"
        }
        .into(),
        web_base: if azure {
            "https://dev.azure.com/org/Console/_git/repo"
        } else {
            "https://bitbucket.org/team/repo"
        }
        .into(),
    }
}
pub(crate) fn metadata(azure: bool) -> Value {
    if azure {
        json!({"id":REPO_ID,"name":"repo","project":{"name":"Console"},"defaultBranch":"refs/heads/main"})
    } else {
        json!({"full_name":"team/repo","mainbranch":{"name":"main"}})
    }
}
pub(crate) fn pull_request(azure: bool) -> Value {
    if azure {
        json!({"pullRequestId":7,"title":"Review change","description":"full description","status":"active","isDraft":true,"sourceRefName":"refs/heads/feature/review","targetRefName":"refs/heads/main","lastMergeSourceCommit":{"commitId":OID},"mergeStatus":"conflicts","repository":{"id":REPO_ID,"name":"repo","project":{"name":"Console"}}})
    } else {
        json!({"id":7,"title":"Review change","description":"full description","state":"OPEN","draft":true,"source":{"branch":{"name":"feature/review"},"commit":{"hash":OID}},"destination":{"branch":{"name":"main"},"repository":{"full_name":"team/repo"}}})
    }
}
pub(crate) fn published(azure: bool) -> Value {
    if azure {
        json!({"name":"feature/review","commit":{"commitId":OID}})
    } else {
        json!({"name":"feature/review","target":{"hash":OID}})
    }
}
