//! Generate the portable Harness Host Rust bindings from the TS-authored schema.

use std::{env, fs, path::PathBuf};

const HARNESS_SCHEMA: &str = "../../../../../packages/core/src/harness-host/protocol.schema.json";
const OUTPUT: &str = "harness_protocol.generated.rs";

/// Generated request types that carry a bearer capability, and the `Option<String>` field that
/// holds it. Their derived `Debug` would print the secret, so it is replaced by `redacted_debug`.
/// A name missing from the schema fails the build rather than silently leaving the leak in place.
const SECRET_FIELDS: &[(&str, &str)] = &[
    ("SessionCreateRequest", "mcp_token"),
    ("SessionResumeRequest", "mcp_token"),
];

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
    let mut syntax: syn::File = syn::parse2(type_space.to_stream())
        .unwrap_or_else(|error| panic!("parse generated Rust types for {OUTPUT}: {error}"));
    for (type_name, field) in SECRET_FIELDS {
        redact_debug(&mut syntax, type_name, field);
    }
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    fs::write(out_dir.join(OUTPUT), prettyplease::unparse(&syntax))
        .unwrap_or_else(|error| panic!("write {OUTPUT}: {error}"));
}

/// Replace the derived `Debug` of `type_name` with one that shows `secret_field` only as
/// `Some("<redacted>")` or `None`. Serialization and every other field are untouched, and an
/// enclosing type that derives `Debug` is safe because it prints this one.
fn redact_debug(syntax: &mut syn::File, type_name: &str, secret_field: &str) {
    let item = syntax
        .items
        .iter_mut()
        .find_map(|item| match item {
            syn::Item::Struct(item) if item.ident == type_name => Some(item),
            _ => None,
        })
        .unwrap_or_else(|| panic!("{type_name} is not in {OUTPUT}"));

    let mut dropped = false;
    for attribute in item
        .attrs
        .iter_mut()
        .filter(|a| a.path().is_ident("derive"))
    {
        let derives = attribute
            .parse_args_with(
                syn::punctuated::Punctuated::<syn::Path, syn::Token![,]>::parse_terminated,
            )
            .unwrap_or_else(|error| panic!("parse the derives of {type_name}: {error}"));
        let kept: Vec<_> = derives
            .iter()
            .filter(|path| !path.is_ident("Debug"))
            .collect();
        dropped |= kept.len() != derives.len();
        *attribute = syn::parse_quote!(#[derive(#(#kept),*)]);
    }
    assert!(
        dropped,
        "{type_name} no longer derives Debug, so there is nothing to replace"
    );

    let names: Vec<&syn::Ident> = item
        .fields
        .iter()
        .filter_map(|field| field.ident.as_ref())
        .collect();
    assert!(
        names.iter().any(|name| *name == secret_field),
        "{type_name} has no field {secret_field}"
    );
    let labels: Vec<syn::LitStr> = names
        .iter()
        .map(|name| syn::LitStr::new(&name.to_string(), name.span()))
        .collect();
    let values: Vec<syn::Expr> = names
        .iter()
        .map(|name| {
            if *name == secret_field {
                syn::parse_quote!(&self.#name.as_ref().map(|_| "<redacted>"))
            } else {
                syn::parse_quote!(&self.#name)
            }
        })
        .collect();
    let ident = item.ident.clone();
    let label = syn::LitStr::new(&ident.to_string(), ident.span());
    syntax.items.push(syn::parse_quote! {
        impl ::std::fmt::Debug for #ident {
            fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                f.debug_struct(#label)#(.field(#labels, #values))*.finish()
            }
        }
    });
}
