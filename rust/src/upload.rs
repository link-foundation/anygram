use crate::{portable::fits_chunk, Error};
use reqwest::{
    multipart::{Form, Part},
    RequestBuilder,
};
use serde_json::Value;
use std::collections::HashSet;

/// In-memory file for a named Bot API call. Use attach://field for a
/// reference to the same field inside a JSON media object.
pub struct Upload {
    pub field: String,
    pub filename: String,
    pub data: Vec<u8>,
}

pub struct BotRequest {
    pub(crate) fields: Value,
    files: Vec<Upload>,
}

impl From<Value> for BotRequest {
    fn from(fields: Value) -> Self {
        Self {
            fields,
            files: Vec::new(),
        }
    }
}

impl<const N: usize> From<(Value, [Upload; N])> for BotRequest {
    fn from((fields, files): (Value, [Upload; N])) -> Self {
        Self {
            fields,
            files: files.into(),
        }
    }
}

impl From<(Value, Vec<Upload>)> for BotRequest {
    fn from((fields, files): (Value, Vec<Upload>)) -> Self {
        Self { fields, files }
    }
}

fn safe(name: &str, file: bool) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= if file { 255 } else { 128 }
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_' || file && bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || file && matches!(*b, b'.' | b'-'))
}

impl BotRequest {
    pub(crate) fn missing(&self, key: &str) -> bool {
        self.fields[key].is_null() && !self.files.iter().any(|file| file.field == key)
    }

    pub(crate) fn apply(self, request: RequestBuilder) -> Result<RequestBuilder, Error> {
        let fields = self.fields.as_object().ok_or(Error::Invalid)?;
        if self.files.is_empty() {
            return Ok(request.json(fields));
        }
        if self.files.len() > 1000 {
            return Err(Error::Invalid);
        }
        let mut form = Form::new();
        let mut keys = HashSet::new();
        for (key, value) in fields {
            if !safe(key, false) {
                return Err(Error::Invalid);
            }
            if !value.is_null() {
                let text = match value {
                    Value::String(s) => s.clone(),
                    _ => value.to_string(),
                };
                form = form.text(key.clone(), text);
            }
        }
        let mut used = 0;
        for file in self.files {
            let size = file.data.len() as i64;
            if !safe(&file.field, false)
                || fields.contains_key(&file.field)
                || !keys.insert(file.field.clone())
                || !safe(&file.filename, true)
                || size == 0
                || !fits_chunk(used, size, 64 << 20)
            {
                return Err(Error::Invalid);
            }
            used += size;
            let part = Part::bytes(file.data)
                .file_name(file.filename)
                .mime_str("application/octet-stream")
                .map_err(|_| Error::Invalid)?;
            form = form.part(file.field, part);
        }
        Ok(request.multipart(form))
    }
}
