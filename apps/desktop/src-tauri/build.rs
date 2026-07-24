//! Generate Rust protocol bindings from the TS-authored JSON Schema, then let
//! Tauri generate its normal context (config, capabilities, and icons).

use std::{env, fs, path::PathBuf};

fn main() {
    let schema_path = PathBuf::from("../../../packages/core/src/sidecar/protocol.schema.json");
    println!("cargo:rerun-if-changed={}", schema_path.display());
    let schema: schemars::schema::RootSchema = serde_json::from_slice(
        &fs::read(&schema_path).expect("read generated sidecar protocol schema"),
    )
    .expect("parse generated sidecar protocol schema");
    let mut type_space = typify::TypeSpace::new(&typify::TypeSpaceSettings::default());
    type_space
        .add_root_schema(schema)
        .expect("generate Rust sidecar protocol types");
    let syntax: syn::File =
        syn::parse2(type_space.to_stream()).expect("parse generated Rust types");
    let output =
        PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR")).join("protocol.generated.rs");
    fs::write(output, prettyplease::unparse(&syntax)).expect("write generated Rust protocol types");

    tauri_build::build()
}
