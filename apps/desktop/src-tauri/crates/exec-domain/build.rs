//! Generate the portable Harness Host Rust bindings from the TS-authored schema.

use std::{env, fs, path::PathBuf};

const HARNESS_SCHEMA: &str = "../../../../../packages/core/src/harness-host/protocol.schema.json";
const OUTPUT: &str = "harness_protocol.generated.rs";

fn main() {
    let schema_path = PathBuf::from(HARNESS_SCHEMA);
    println!("cargo:rerun-if-changed={}", schema_path.display());

    let schema: schemars::schema::RootSchema = serde_json::from_slice(
        &fs::read(&schema_path)
            .unwrap_or_else(|error| panic!("read {}: {error}", schema_path.display())),
    )
    .unwrap_or_else(|error| panic!("parse {}: {error}", schema_path.display()));

    let mut type_space = typify::TypeSpace::new(&typify::TypeSpaceSettings::default());
    type_space
        .add_root_schema(schema)
        .unwrap_or_else(|error| panic!("generate Rust types for {OUTPUT}: {error}"));
    let syntax: syn::File = syn::parse2(type_space.to_stream())
        .unwrap_or_else(|error| panic!("parse generated Rust types for {OUTPUT}: {error}"));
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    fs::write(out_dir.join(OUTPUT), prettyplease::unparse(&syntax))
        .unwrap_or_else(|error| panic!("write {OUTPUT}: {error}"));
}
