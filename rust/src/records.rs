//! Ordered, tagged record trees. References stay explicit, so cyclic messages
//! never require reference-counting cycles or recursive expansion.
use crate::{portable, Error};
use base64::{engine::general_purpose::STANDARD, Engine};
use links_notation::{parse_lino_to_links, LiNo};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

type Result<T> = std::result::Result<T, Error>;
use Error::Invalid;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Format {
    #[default]
    Lino,
    Json,
}

fn check(text: &str, fmt: Format) -> Result<()> {
    if !portable::valid_record_size(text.len() as i64) {
        return Err(Invalid);
    }
    let (mut depth, mut nodes) = (0i64, 0);
    let (mut quoted, mut escaped) = (false, false);
    for c in text.bytes() {
        if fmt == Format::Lino && !c.is_ascii_alphanumeric() && !b"_+/:=() .{}~-".contains(&c) {
            return Err(Invalid);
        }
        match c {
            _ if escaped => escaped = false,
            b'\\' if quoted => escaped = true,
            b'"' => quoted = !quoted,
            _ if quoted => (),
            b'[' | b'{' | b'(' => {
                depth += 1;
                nodes += 1;
            }
            b']' | b'}' | b')' => depth -= 1,
            _ => (),
        }
        if !portable::valid_record_shape(depth, nodes) {
            return Err(Invalid);
        }
    }
    if depth != 0 || quoted {
        return Err(Invalid);
    }
    Ok(())
}

fn token(node: &LiNo<String>) -> Result<&str> {
    match node {
        LiNo::Ref(s) => Ok(s),
        _ => Err(Invalid),
    }
}

fn read(node: &LiNo<String>) -> Result<Value> {
    let (id, values) = match node {
        LiNo::Ref(s) => return Ok(json!(["ref", s])),
        LiNo::Link { id, values } => (id, values),
    };
    let (marker, items) = values.split_first().ok_or(Invalid)?;
    let payload = || token(items.first().ok_or(Invalid)?);
    let value = match token(marker)? {
        "object" => {
            let mut map = Map::new();
            for entry in items {
                let LiNo::Link { values, .. } = entry else {
                    return Err(Invalid);
                };
                let [key, value] = values.as_slice() else {
                    return Err(Invalid);
                };
                let name = read(key)?.as_str().ok_or(Invalid)?.to_owned();
                if map.insert(name, read(value)?).is_some() {
                    return Err(Invalid);
                }
            }
            Value::Object(map)
        }
        "array" => Value::Array(items.iter().map(read).collect::<Result<_>>()?),
        "bool" => Value::Bool(payload()? == "true"),
        "null" => Value::Null,
        "undefined" => json!(["undefined"]),
        "int" | "float" => serde_json::from_str(payload()?).map_err(|_| Invalid)?,
        "str" => Value::String(
            String::from_utf8(STANDARD.decode(payload()?).map_err(|_| Invalid)?)
                .map_err(|_| Invalid)?,
        ),
        _ => return Err(Invalid),
    };
    Ok(if let Some(name) = id {
        Value::Array(vec![json!("define"), json!(name), value])
    } else {
        value
    })
}

fn bytes(raw: &str) -> Result<Vec<u8>> {
    STANDARD.decode(raw).map_err(|_| Invalid)
}

/// Use the same typed byte payload as a JavaScript Uint8Array.
pub fn byte_string(data: &[u8]) -> Value {
    json!(["bytes", STANDARD.encode(data)])
}

fn key_order(s: &str) -> u32 {
    s.parse::<u32>()
        .ok()
        .filter(|n| n.to_string() == s)
        .unwrap_or(u32::MAX)
}

fn number(v: &serde_json::Number) -> Result<String> {
    let n = v.as_f64().ok_or(Invalid)?;
    if !n.is_finite() || n.abs() > 9007199254740991.0 || (n == 0.0 && n.is_sign_negative()) {
        return Err(Invalid);
    }
    let text = if n != 0.0 && n.abs() < 1e-6 {
        format!("{n:e}")
    } else {
        n.to_string()
    };
    if text != v.to_string() {
        return Err(Invalid);
    }
    Ok(text)
}

#[derive(Default)]
struct Graph<'a> {
    definitions: HashMap<&'a str, (&'static str, bool)>,
}

impl<'a> Graph<'a> {
    fn validate(&mut self, v: &'a Value, depth: i64) -> Result<&'static str> {
        if !portable::valid_record_depth(depth) {
            return Err(Invalid);
        }
        match v {
            Value::Object(map) => {
                let mut last = 0;
                for (k, x) in map {
                    let current = key_order(k);
                    if k == "__proto__" || current < last {
                        return Err(Invalid);
                    }
                    last = current;
                    self.validate(x, depth + 1)?;
                }
                Ok("object")
            }
            Value::Array(items) => {
                let (marker, args) = items.split_first().ok_or(Invalid)?;
                let tag = marker.as_str().ok_or(Invalid)?;
                match (tag, args) {
                    ("define", [Value::String(id), body]) => {
                        if *id != format!("obj_{}", self.definitions.len()) {
                            return Err(Invalid);
                        }
                        let kind = match body {
                            Value::Object(_) => "object",
                            _ if body.get(0) == Some(&json!("list")) => "list",
                            _ if body.get(0) == Some(&json!("bytes")) => "bytes",
                            _ if body.get(0) == Some(&json!("file")) => "file",
                            _ => return Err(Invalid),
                        };
                        self.definitions.insert(id, (kind, false));
                        self.validate(body, depth)
                    }
                    ("ref", [Value::String(id)]) => {
                        let (kind, used) = self.definitions.get_mut(id.as_str()).ok_or(Invalid)?;
                        *used = true;
                        Ok(kind)
                    }
                    ("list", [Value::Array(values)]) => {
                        for x in values {
                            self.validate(x, depth + 1)?;
                        }
                        Ok("list")
                    }
                    ("undefined", []) => Ok("undefined"),
                    ("bytes", [Value::String(s)]) => {
                        bytes(s)?;
                        Ok("bytes")
                    }
                    ("integer", [Value::String(s)]) => {
                        let digits = s.strip_prefix('-').unwrap_or(s);
                        if digits.is_empty()
                            || digits.len() > 128
                            || !digits.bytes().all(|b| b.is_ascii_digit())
                            || (digits.starts_with('0') && s != "0")
                        {
                            return Err(Invalid);
                        }
                        Ok("integer")
                    }
                    ("file", [data, name, mime]) => {
                        if self.validate(data, depth + 1)? != "bytes" {
                            return Err(Invalid);
                        }
                        for x in [name, mime] {
                            if !x.is_string() && *x != json!(["undefined"]) {
                                return Err(Invalid);
                            }
                        }
                        Ok("file")
                    }
                    _ => Err(Invalid),
                }
            }
            Value::Number(n) => {
                number(n)?;
                Ok("number")
            }
            _ => Ok("scalar"),
        }
    }
}

fn string(s: &str) -> String {
    if s.is_empty() {
        "(str ~1{})".into()
    } else {
        format!("(str {})", STANDARD.encode(s))
    }
}

fn lino(v: &Value, members: bool) -> String {
    match v {
        Value::Object(map) => {
            let mut s = String::from("(object");
            for (k, x) in map {
                s += &format!(" ({} {})", string(k), lino(x, false));
            }
            s + ")"
        }
        Value::Array(items) => {
            if !members {
                match items[0].as_str() {
                    Some("define") => {
                        return format!(
                            "({}: {}",
                            items[1].as_str().unwrap(),
                            &lino(&items[2], false)[1..]
                        )
                    }
                    Some("ref") => return items[1].as_str().unwrap().into(),
                    Some("undefined") => return "(undefined)".into(),
                    _ => (),
                }
            }
            let mut s = String::from("(array");
            for (i, x) in items.iter().enumerate() {
                s.push(' ');
                s += &lino(x, !members && i == 1 && items[0] == "list");
            }
            s + ")"
        }
        Value::String(s) => string(s),
        Value::Null => "(null)".into(),
        Value::Bool(b) => format!("(bool {b})"),
        Value::Number(n) if n.is_i64() => format!("(int {n})"),
        Value::Number(n) => format!("(float {n})"),
    }
}

/// Encode a tagged graph in insertion order. Use ["integer", decimal] for identifiers.
pub fn encode_record(v: &Value, fmt: Format) -> Result<String> {
    let mut graph = Graph::default();
    graph.validate(v, 0)?;
    if graph.definitions.values().any(|(_, used)| !*used) {
        return Err(Invalid);
    }
    let text = if fmt == Format::Lino {
        lino(v, false)
    } else {
        v.to_string()
    };
    check(&text, fmt)?;
    Ok(text)
}

/// Decode exactly one canonical record. No implicit JSON fallback.
pub fn decode_record(text: &str, fmt: Format) -> Result<Value> {
    check(text, fmt)?;
    let value = if fmt == Format::Json {
        serde_json::from_str(text).map_err(|_| Invalid)?
    } else {
        let roots = parse_lino_to_links(text).map_err(|_| Invalid)?;
        let [root] = roots.as_slice() else {
            return Err(Invalid);
        };
        read(root)?
    };
    if encode_record(&value, fmt)? != text {
        return Err(Invalid);
    }
    Ok(value)
}
