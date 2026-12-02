//! Generate Rust protocol bindings from the TS-authored JSON Schemas, then let
//! Tauri generate its normal context (config, capabilities, and icons).
//!
//! Each wire contract has exactly one source of truth: a TypeScript file in
//! `packages/core`. `npm run protocol` derives the JSON Schema from it, and this
//! script derives the Rust structs from that schema. Nothing about a message is
//! written twice, so the two sides cannot disagree about the wire.

use std::{env, fs, path::PathBuf};

#[allow(dead_code)]
#[path = "src/lib.rs"]
mod build_hygiene;

/// (schema path, generated Rust file name) for every contract.
const CONTRACTS: &[(&str, &str)] = &[
    (
        "../../../packages/core/src/voice-input/protocol.schema.json",
        "voice_input_protocol.generated.rs",
    ),
    (
        "../../../packages/core/src/diagnostics/contract.schema.json",
        "diagnostics_contract.generated.rs",
    ),
];

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/qa/native_input.m");
        cc::Build::new()
            .file("src/qa/native_input.m")
            .flag("-fno-objc-arc")
            .compile("exec_qa_input");
        println!("cargo:rerun-if-changed=src/companion/drop_targets.m");
        cc::Build::new()
            .file("src/companion/drop_targets.m")
            .flag("-fobjc-arc")
            .compile("exec_voice_drop_targets");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=WebKit");
    }
    println!("cargo:rerun-if-env-changed=EXEC_BUILD_COMMIT");
    println!("cargo:rerun-if-env-changed=EXEC_UPDATE_PUBLIC_KEY");
    println!("cargo:rerun-if-env-changed=EXEC_UPDATE_MANIFEST_URL");
    println!("cargo:rerun-if-env-changed=EXEC_OSS_UPDATE_MANIFEST_URL");
    println!("cargo:rerun-if-changed=../../../.git/HEAD");
    let commit = env::var("EXEC_BUILD_COMMIT")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(read_git_commit)
        .unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=EXEC_BUILD_COMMIT={commit}");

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

    build_hygiene::repair_relocated_tauri_permission_manifests();
    tauri_build::build()
}

fn read_git_commit() -> Option<String> {
    let output = std::process::Command::new("git")
        .args(["rev-parse", "--verify", "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let commit = String::from_utf8(output.stdout).ok()?;
    let commit = commit.trim();
    (!commit.is_empty()).then(|| commit.into())
}
