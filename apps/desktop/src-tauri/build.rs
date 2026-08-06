//! Generate Rust protocol bindings from the TS-authored JSON Schemas, then let
//! Tauri generate its normal context (config, capabilities, and icons).
//!
//! Each wire contract has exactly one source of truth: a TypeScript file in
//! `packages/core`. `npm run protocol` derives the JSON Schema from it, and this
//! script derives the Rust structs from that schema. Nothing about a message is
//! written twice, so the two sides cannot disagree about the wire.

use std::{env, fs, path::PathBuf};

/// (schema path, generated Rust file name) for every contract.
const CONTRACTS: &[(&str, &str)] = &[
    (
        "../../../packages/core/src/voice-input/protocol.schema.json",
        "voice_input_protocol.generated.rs",
    ),
    (
        "../../../packages/core/src/harness-host/protocol.schema.json",
        "harness_protocol.generated.rs",
    ),
];

fn main() {
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    for (schema_path, generated_name) in CONTRACTS {
        let schema_path = PathBuf::from(schema_path);
        println!("cargo:rerun-if-changed={}", schema_path.display());
        let schema: schemars::schema::RootSchema = serde_json::from_slice(
            &fs::read(&schema_path)
                .unwrap_or_else(|error| panic!("read {}: {error}", schema_path.display())),
        )
        .unwrap_or_else(|error| panic!("parse {}: {error}", schema_path.display()));

        let mut type_space = typify::TypeSpace::new(&typify::TypeSpaceSettings::default());
        type_space
            .add_root_schema(schema)
            .unwrap_or_else(|error| panic!("generate Rust types for {generated_name}: {error}"));
        let syntax: syn::File = syn::parse2(type_space.to_stream()).unwrap_or_else(|error| {
            panic!("parse generated Rust types for {generated_name}: {error}")
        });
        fs::write(out_dir.join(generated_name), prettyplease::unparse(&syntax))
            .unwrap_or_else(|error| panic!("write {generated_name}: {error}"));
    }

    tauri_build::build()
}
