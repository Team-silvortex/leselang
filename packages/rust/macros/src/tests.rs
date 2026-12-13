use super::*;
use syn::{ImplItemFn, parse_quote};

#[test]
fn expansion_keeps_unmarked_methods_private_and_emits_both_public_documents() {
    let code = expand(
        parse_quote!(labels),
        parse_quote! {
            #[lese_task(format_label, "Format a shelf label.", format)]
            impl Labels {
                #[lese(read, "labels.read")]
                pub fn format(&self, zone: String, code: String) -> String { panic!() }
                pub fn unrelated(&self, x: f64) {}
            }
        },
    )
    .unwrap();
    let file: syn::File = syn::parse2(code).unwrap();
    let [syn::Item::Impl(original), syn::Item::Impl(binding)] = file.items.as_slice() else {
        panic!()
    };
    assert_eq!(original.items.len(), 2);
    assert!(original.attrs.is_empty());
    let mut docs = std::collections::BTreeMap::new();
    for item in &binding.items {
        if let syn::ImplItem::Const(c) = item
            && let syn::Expr::Lit(syn::ExprLit {
                lit: syn::Lit::Str(text),
                ..
            }) = &c.expr
        {
            docs.insert(
                c.ident.to_string(),
                serde_json::from_str::<serde_json::Value>(&text.value()).unwrap(),
            );
        }
    }
    let operations = docs["INTERFACE_JSON"]["operations"].as_array().unwrap();
    assert_eq!(operations.len(), 1);
    assert_eq!(operations[0]["name"], "labels.format");
    assert_eq!(docs["CATALOG_JSON"]["tasks"][0]["id"], "format_label");
}

#[test]
fn invalid_chains_and_capabilities_stop_expansion() {
    for (steps, capability) in [
        ("hidden", "items.read"),
        ("get, get", "items.read"),
        ("get, other", "items.read"),
        ("get", "unqualified"),
    ] {
        let block = syn::parse_str(&format!(
            r#"
            #[lese_task(view, "View.", {steps})]
            impl Items {{
                #[lese(read, "{capability}")]
                pub fn get(&self) -> u64 {{ 0 }}
                #[lese(read, "items.read")]
                pub fn other(&self, name: String) -> bool {{ false }}
                fn hidden(&self) {{}}
            }}"#
        ))
        .unwrap();
        assert!(
            expand(parse_quote!(items), block).is_err(),
            "accepted {steps}, {capability}"
        );
    }
}

#[test]
fn only_the_six_supported_scalar_spellings_are_mapped() {
    for (source, expected) in [
        ("()", "none"),
        ("String", "string"),
        ("u64", "integer"),
        ("bool", "boolean"),
        ("Option<String>", "optional_string"),
        ("Vec<String>", "string_list"),
    ] {
        let ty = syn::parse_str(source).unwrap();
        let (kind, native) = scalar(&ty).unwrap();
        assert_eq!(serde_json::to_value(kind).unwrap(), expected);
        assert!(source == "()" || native.to_string().starts_with("::"));
    }
    for source in [
        "i64",
        "f64",
        "&str",
        "Option<u64>",
        "Vec<Vec<String>>",
        "custom::String",
        "(String,)",
        "Vec<String, Alloc>",
        "Option<custom::String>",
    ] {
        let ty = syn::parse_str(source).unwrap();
        assert!(scalar(&ty).is_err(), "accepted {source}");
    }
}

#[test]
fn mapping_requires_explicit_unambiguous_markers() {
    let mut block: ItemImpl = parse_quote! {
        #[doc = "Keep this"]
        #[lese_task(read_value, "Read the value.", value)]
        #[lese_task(set_value, "Set and read.", set, readback)]
        impl Meter {}
    };
    let tasks = take_tasks(&mut block).unwrap();
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[1].id, "set_value");
    assert_eq!(tasks[1].summary.value(), "Set and read.");
    assert_eq!(tasks[1].steps.len(), 2);
    assert!(block.attrs[0].path().is_ident("doc"));
    assert_eq!(block.attrs.len(), 1);
    for shape in [
        "impl Meter {}",
        "#[lese_task(get, \"Read\")] impl Meter {}",
        "#[lese_task(get, \"Read\", get)] impl View for Meter {}",
        "#[lese_task(get, \"Read\", get)] impl<T> Meter<T> {}",
        "#[lese_task(get, \"Read\", get)] #[cfg(test)] impl Meter {}",
    ] {
        let mut block = syn::parse_str(shape).unwrap();
        assert!(take_tasks(&mut block).is_err(), "accepted {shape}");
    }

    let mut method: ImplItemFn = parse_quote!(
        pub fn value(&self) -> u64 {
            0
        }
    );
    assert!(take_marker(&mut method).unwrap().is_none());
    method.attrs.push(parse_quote!(#[lese(read, "meter.read")]));
    let marker = take_marker(&mut method).unwrap().unwrap();
    assert!(!marker.write);
    assert_eq!(marker.capability.value(), "meter.read");
    assert!(method.attrs.is_empty());
    for attrs in [
        "#[lese(auto, \"meter.read\")]",
        "#[lese(read)]",
        "#[lese(read, \"meter.read\")] #[lese(read, \"meter.read\")]",
        "#[lese(read, \"meter.read\", \"other.read\")]",
    ] {
        let mut method =
            syn::parse_str(&format!("{attrs} pub fn value(&self) -> u64 {{0}}")).unwrap();
        assert!(take_marker(&mut method).is_err(), "accepted {attrs}");
    }
}

#[test]
fn annotated_receivers_match_the_declared_effect() {
    let read: ImplItemFn = parse_quote!(
        pub fn text(&self) -> String {
            todo!()
        }
    );
    let write: ImplItemFn = parse_quote!(
        pub fn save(&mut self, text: String) -> bool {
            todo!()
        }
    );
    assert!(check_signature(&read, false).is_ok());
    assert!(check_signature(&write, true).is_ok());
    assert!(check_signature(&read, true).is_err());
    assert!(check_signature(&write, false).is_err());

    for bad in [
        "fn hidden(&self) -> ()",
        "pub async fn later(&self) -> String",
        "pub unsafe fn dangerous(&self) -> String",
        "pub const fn constant(&self) -> bool",
        "pub extern \"C\" fn c(&self) -> bool",
        "pub fn no_receiver() -> String",
        "pub fn consume(self) -> String",
        "pub fn typed(self: &Self) -> String",
        "pub fn generic<T>(&self, x: T) -> T",
        "pub fn guarded(&self) -> bool where Self: Copy",
        "pub fn unnamed(&self, _: String) -> bool",
        "pub fn destructure(&self, (x, y): (String, String)) -> bool",
        "pub fn duplicate(&self, text: String, text: String) -> bool",
        "pub fn conditional(&self, #[cfg(test)] x: String) -> bool",
        "#[cfg_attr(test, inline)] pub fn conditional(&self) -> bool",
    ] {
        let method: ImplItemFn = syn::parse_str(&format!("{bad} {{ todo!() }}")).unwrap();
        assert!(check_signature(&method, false).is_err(), "accepted {bad}");
    }
}
