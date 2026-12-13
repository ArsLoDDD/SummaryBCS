//! Validate the original JSON string without retaining a second copy of every
//! object, array and string. Deserialize every value so serde_json still checks
//! the recursion limit, Unicode escapes and finite numbers.
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use std::fmt;

pub(super) fn validate(s: &str) -> serde_json::Result<()> {
    serde_json::from_str::<Checked>(s).map(|_| ())
}

struct Checked;

impl<'de> Deserialize<'de> for Checked {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(Checked)
    }
}

impl<'de> Visitor<'de> for Checked {
    type Value = Self;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("JSON value")
    }

    fn visit_unit<E>(self) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self, A::Error> {
        while seq.next_element::<Self>()?.is_some() {}
        Ok(self)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self, A::Error> {
        while map.next_entry::<Self, Self>()?.is_some() {}
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_same_json_as_the_old_tree_parser() {
        for input in [
            r#"{"key\n":["\ud83d\ude00",0,42,-5,1.25,true,false,null,{"a":"б"}]}"#,
            r#"["a",{"unterminated":"#,
            r#"{"a":"\ud800"}"#,
            r#"{"\udc00":2}"#,
            r#"[1e999]"#,
            r#"[{"a":1},]"#,
            r#"{}null"#,
            &format!("{}0{}", "[".repeat(132), "]".repeat(132)),
        ] {
            assert_eq!(
                validate(input).is_ok(),
                serde_json::from_str::<serde_json::Value>(input).is_ok(),
                "{input}"
            );
        }
    }
}
