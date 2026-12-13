//! Source mapping for annotated host methods.

use leselang_interface_schema::{Effect, Interface, Operation, Scalar, Task};
use proc_macro2::TokenStream;
use quote::quote;
use std::collections::BTreeSet;
use syn::{Attribute, Error, FnArg, ImplItemFn, Pat, Result, ReturnType, Visibility};
use syn::{GenericArgument, PathArguments, Type};
use syn::{Ident, ItemImpl, LitStr, Token, parse::ParseStream, punctuated::Punctuated};

/// Map explicitly annotated host methods to a checked v1 descriptor and bindings.
#[proc_macro_attribute]
pub fn lese_host(
    namespace: proc_macro::TokenStream,
    item: proc_macro::TokenStream,
) -> proc_macro::TokenStream {
    let namespace = syn::parse_macro_input!(namespace as Ident);
    let block = syn::parse_macro_input!(item as ItemImpl);
    expand(namespace, block)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand(namespace: Ident, mut block: ItemImpl) -> Result<TokenStream> {
    let tasks = take_tasks(&mut block)?;
    let mut interface = Interface {
        schema_version: 1,
        profile: "lese.interface".into(),
        operations: Vec::new(),
        tasks: tasks
            .iter()
            .map(|task| Task {
                id: task.id.to_string(),
                summary: task.summary.value(),
                steps: task
                    .steps
                    .iter()
                    .map(|step| format!("{namespace}.{step}"))
                    .collect(),
            })
            .collect(),
    };
    let mut arms = Vec::new();
    for item in &mut block.items {
        let syn::ImplItem::Fn(method) = item else {
            continue;
        };
        let Some(marker) = take_marker(method)? else {
            continue;
        };
        let (operation, arm) = binding(&namespace, method, marker)?;
        interface.operations.push(operation);
        arms.push(arm);
    }
    let catalog = interface
        .catalog()
        .map_err(|error| Error::new(namespace.span(), error))?;
    let interface_json =
        serde_json::to_string(&interface).map_err(|e| Error::new(namespace.span(), e))?;
    let catalog_json =
        serde_json::to_string(&catalog).map_err(|e| Error::new(namespace.span(), e))?;
    let ty = &block.self_ty;
    Ok(quote! {
        #block
        impl ::leselang_interface::MappedHost for #ty {
            const INTERFACE_JSON: &'static ::core::primitive::str = #interface_json;
            const CATALOG_JSON: &'static ::core::primitive::str = #catalog_json;
            fn dispatch(
                &mut self,
                operation: &::core::primitive::str,
                _args: &::leselang_interface::embedding::Arguments,
            ) -> ::core::result::Result<
                ::leselang_interface::embedding::ScalarValue,
                ::leselang_interface::embedding::HostFailure,
            > {
                match operation {
                    #(#arms,)*
                    _ => ::core::result::Result::Err(::leselang_interface::__private::unknown()),
                }
            }
        }
    })
}

fn binding(
    namespace: &Ident,
    method: &ImplItemFn,
    marker: Marker,
) -> Result<(Operation, TokenStream)> {
    let signature = check_signature(method, marker.write)?;
    let ident = &method.sig.ident;
    let name = format!("{namespace}.{ident}");
    let mut parameters = std::collections::BTreeMap::new();
    // Keep the native argument order separate from the sorted interface map.
    let mut arguments = Vec::new();
    for (param, ty) in signature.parameters {
        let key = param.to_string();
        let (kind, native) = scalar(ty)?;
        arguments
            .push(quote! { ::leselang_interface::__private::argument::<#native>(_args, #key)? });
        parameters.insert(key, kind);
    }
    let (result, output) = match &method.sig.output {
        ReturnType::Default => (Scalar::None, quote!(())),
        ReturnType::Type(_, output) => scalar(output)?,
    };
    let call = quote! { Self::#ident(self, #(#arguments),*) };
    let invoke = if result == Scalar::None {
        quote! {
            let () = #call;
            ::leselang_interface::embedding::ScalarValue::None
        }
    } else {
        quote! {
            let result: #output = #call;
            ::leselang_interface::__private::value(result)
        }
    };
    let arm = quote! { #name => ::core::result::Result::Ok({#invoke}) };
    let effect = if marker.write {
        Effect::Write
    } else {
        Effect::Read
    };
    Ok((
        Operation {
            name,
            parameters,
            result,
            capability: marker.capability.value(),
            effect,
        },
        arm,
    ))
}

// Emit absolute Rust types so local aliases cannot silently change an operation's ABI.
fn scalar(ty: &Type) -> Result<(Scalar, TokenStream)> {
    if matches!(ty, Type::Tuple(tuple) if tuple.elems.is_empty()) {
        return Ok((Scalar::None, quote!(())));
    }
    if let Type::Path(path) = ty
        && path.qself.is_none()
        && path.path.leading_colon.is_none()
        && path.path.segments.len() == 1
    {
        let segment = &path.path.segments[0];
        let string_item = matches!(&segment.arguments,
            PathArguments::AngleBracketed(args) if args.args.len() == 1 &&
            matches!(&args.args[0], GenericArgument::Type(Type::Path(p)) if p.qself.is_none() && p.path.is_ident("String"))
        );
        match segment.ident.to_string().as_str() {
            "String" if segment.arguments.is_none() => {
                return Ok((Scalar::String, quote!(::std::string::String)));
            }
            "u64" if segment.arguments.is_none() => {
                return Ok((Scalar::Integer, quote!(::core::primitive::u64)));
            }
            "bool" if segment.arguments.is_none() => {
                return Ok((Scalar::Boolean, quote!(::core::primitive::bool)));
            }
            "Option" if string_item => {
                return Ok((
                    Scalar::OptionalString,
                    quote!(::core::option::Option<::std::string::String>),
                ));
            }
            "Vec" if string_item => {
                return Ok((
                    Scalar::StringList,
                    quote!(::std::vec::Vec<::std::string::String>),
                ));
            }
            _ => {}
        }
    }
    Err(Error::new_spanned(
        ty,
        "expected String, u64, bool, (), Option<String> or Vec<String>",
    ))
}

struct TaskSpec {
    id: Ident,
    summary: LitStr,
    steps: Punctuated<Ident, Token![,]>,
}

fn take_tasks(block: &mut ItemImpl) -> Result<Vec<TaskSpec>> {
    if block.trait_.is_some()
        || block.unsafety.is_some()
        || block.defaultness.is_some()
        || !block.generics.params.is_empty()
        || block.generics.where_clause.is_some()
    {
        return Err(Error::new_spanned(
            &block.self_ty,
            "expected a non-generic inherent impl",
        ));
    }
    let mut tasks = Vec::new();
    for attr in block
        .attrs
        .extract_if(.., |a| a.path().is_ident("lese_task"))
    {
        tasks.push(attr.parse_args_with(|input: ParseStream| {
            let id = input.parse()?;
            input.parse::<Token![,]>()?;
            let summary = input.parse()?;
            input.parse::<Token![,]>()?;
            let steps = Punctuated::parse_terminated(input)?;
            if steps.is_empty() {
                return Err(input.error("expected one or more operation names"));
            }
            Ok(TaskSpec { id, summary, steps })
        })?);
    }
    check_attributes(&block.attrs)?;
    if tasks.is_empty() {
        return Err(Error::new_spanned(
            &block.self_ty,
            "declare at least one #[lese_task]",
        ));
    }
    Ok(tasks)
}

struct Marker {
    write: bool,
    capability: LitStr,
}

fn take_marker(method: &mut ImplItemFn) -> Result<Option<Marker>> {
    let mut markers = method.attrs.extract_if(.., |a| a.path().is_ident("lese"));
    let Some(attr) = markers.next() else {
        return Ok(None);
    };
    if let Some(extra) = markers.next() {
        return Err(Error::new_spanned(extra, "duplicate #[lese]"));
    }
    attr.parse_args_with(|input: ParseStream| {
        let mode: Ident = input.parse()?;
        if mode != "read" && mode != "write" {
            return Err(Error::new(mode.span(), "expected read or write"));
        }
        input.parse::<Token![,]>()?;
        let capability = input.parse()?;
        input.parse::<Option<Token![,]>>()?;
        Ok(Some(Marker {
            write: mode == "write",
            capability,
        }))
    })
}

fn check_attributes(attributes: &[Attribute]) -> Result<()> {
    for attr in attributes {
        if ![
            "doc",
            "allow",
            "warn",
            "deny",
            "forbid",
            "inline",
            "must_use",
            "deprecated",
        ]
        .iter()
        .any(|name| attr.path().is_ident(name))
        {
            return Err(Error::new_spanned(
                attr,
                "conditional or transforming attributes cannot be mapped",
            ));
        }
    }
    Ok(())
}

struct Signature<'a> {
    parameters: Vec<(&'a Ident, &'a Type)>,
}

fn check_signature(method: &ImplItemFn, write: bool) -> Result<Signature<'_>> {
    check_attributes(&method.attrs)?;
    let sig = &method.sig;
    if !matches!(method.vis, Visibility::Public(_))
        || method.defaultness.is_some()
        || sig.asyncness.is_some()
        || sig.constness.is_some()
        || sig.unsafety.is_some()
        || sig.abi.is_some()
        || sig.variadic.is_some()
        || !sig.generics.params.is_empty()
        || sig.generics.where_clause.is_some()
    {
        return Err(Error::new_spanned(
            sig,
            "expected a public synchronous method with explicit scalar types",
        ));
    }
    if !sig.receiver().is_some_and(|r| {
        r.reference.is_some()
            && r.colon_token.is_none()
            && r.attrs.is_empty()
            && r.mutability.is_some() == write
    }) {
        return Err(Error::new_spanned(
            sig,
            "use &self for a read and &mut self for a write",
        ));
    }
    let mut names = BTreeSet::new();
    let mut parameters = Vec::new();
    for input in sig.inputs.iter().skip(1) {
        if let FnArg::Typed(arg) = input
            && let Pat::Ident(name) = arg.pat.as_ref()
            && name.subpat.is_none()
            && name.by_ref.is_none()
            && arg.attrs.is_empty()
            && names.insert(&name.ident)
        {
            parameters.push((&name.ident, arg.ty.as_ref()));
            continue;
        }
        return Err(Error::new_spanned(
            input,
            "expected a distinct named parameter",
        ));
    }
    Ok(Signature { parameters })
}

#[cfg(test)]
mod tests;
