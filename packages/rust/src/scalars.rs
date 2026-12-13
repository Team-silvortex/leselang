use super::embedding::{Arguments, HostFailure, ScalarValue};
use leselang_vm::native::core::{OptionalStringValue, StringListValue};

pub trait Convert: Sized {
    fn extract(value: &ScalarValue) -> Option<Self>;
    fn wrap(self) -> ScalarValue;
}

macro_rules! convert {
    ($ty:ty, $pattern:pat => $extract:expr, $input:ident => $wrap:expr) => {
        impl Convert for $ty {
            fn extract(value: &ScalarValue) -> Option<Self> {
                match value {
                    $pattern => Some($extract),
                    _ => None,
                }
            }

            fn wrap(self) -> ScalarValue {
                let $input = self;
                $wrap
            }
        }
    };
}

convert!(u64, ScalarValue::Integer(v) => *v, n => ScalarValue::Integer(n));
convert!(bool, ScalarValue::Boolean(v) => *v, b => ScalarValue::Boolean(b));
convert!(String, ScalarValue::String(v) => v.clone(), s => ScalarValue::String(s));
convert!(Option<String>, ScalarValue::OptionalString(v) => v.0.clone(),
         s => ScalarValue::OptionalString(OptionalStringValue(s)));
convert!(Vec<String>, ScalarValue::StringList(v) => v.0.clone(),
         list => ScalarValue::StringList(StringListValue(list)));
convert!((), ScalarValue::None => (), _unit => ScalarValue::None);

pub fn argument<T: Convert>(args: &Arguments, name: &str) -> Result<T, HostFailure> {
    args.get(name).and_then(T::extract).ok_or_else(unknown)
}

pub fn value<T: Convert>(native: T) -> ScalarValue {
    native.wrap()
}

pub fn unknown() -> HostFailure {
    HostFailure::Failed("operation or argument does not match the generated binding".into())
}
