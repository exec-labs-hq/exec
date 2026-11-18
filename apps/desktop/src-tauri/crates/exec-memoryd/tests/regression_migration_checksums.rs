//! An applied migration is immutable: the runtime refuses to start memory when a
//! database's recorded checksum differs from the file, so editing one breaks every
//! database that already ran it. A change belongs in a new numbered migration.
//! If this test fails, add a migration instead of updating a pin.
use sha2::{Digest, Sha256};

const PINNED: [(&str, &str, &str); 6] = [
    (
        "0001_exec_db_baseline",
        include_str!("../migrations/0001_exec_db_baseline.sql"),
        "4fda64294e34b554b7de05ab4656bc548164de344b34da62ca34b41e1412d973",
    ),
    (
        "0002_note_search",
        include_str!("../migrations/0002_note_search.sql"),
        "05bf4a932f7cdaa7b9b42fcf160e5d481bba510c542c22ef605642402a022dce",
    ),
    (
        "0003_recovery_state_index",
        include_str!("../migrations/0003_recovery_state_index.sql"),
        "1fd696bc992bf2dabbf6cba9bf720a99927b857075dbcdf286357ecaa39e7fd0",
    ),
    (
        "0004_chat_processing_hold",
        include_str!("../migrations/0004_chat_processing_hold.sql"),
        "39048ee6abf2d3047be8b2fe617f1c5ed8a84023008772440968fd8f46546596",
    ),
    (
        "0005_remove_droid",
        include_str!("../migrations/0005_remove_droid.sql"),
        "6c173fa5df6c62ee241ef00bbb5960903125d15215f3e138a839ed63efcdd073",
    ),
    (
        "0006_trajectory_search_projection",
        include_str!("../migrations/0006_trajectory_search_projection.sql"),
        "699d9e1b39dbe9c78ed402c4b689a1e100dda8c45ae3d3cfde930f0823279ae7",
    ),
];

#[test]
fn shipped_migrations_keep_their_checksums() {
    for (name, sql, pinned) in PINNED {
        let actual = format!("{:x}", Sha256::digest(sql.as_bytes()));
        assert_eq!(
            actual, pinned,
            "{name} changed after it could have been applied; add a new migration instead"
        );
    }
}
