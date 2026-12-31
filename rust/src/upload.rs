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
    pub(crate) files: Vec<Upload>,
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

    pub(crate) fn validate(&self) -> Result<(), Error> {
        let fields = self.fields.as_object().ok_or(Error::Invalid)?;
        if self.files.is_empty() {
            return Ok(());
        }
        if self.files.len() > 1000 || fields.keys().any(|key| !safe(key, false)) {
            return Err(Error::Invalid);
        }
        let mut keys = HashSet::new();
        let mut used = 0;
        for file in &self.files {
            let size = file.data.len() as i64;
            if !safe(&file.field, false)
                || fields.contains_key(&file.field)
                || !keys.insert(&file.field)
                || !safe(&file.filename, true)
                || size == 0
                || !fits_chunk(used, size, 64 << 20)
            {
                return Err(Error::Invalid);
            }
            used += size;
        }
        Ok(())
    }

    pub(crate) fn apply(self, request: RequestBuilder) -> Result<RequestBuilder, Error> {
        self.validate()?;
        let fields = self.fields.as_object().ok_or(Error::Invalid)?;
        if self.files.is_empty() {
            return Ok(request.json(fields));
        }
        let mut form = Form::new();
        for (key, value) in fields {
            if !value.is_null() {
                form = form.text(key.clone(), field_text(value));
            }
        }
        for file in self.files {
            let part = Part::bytes(file.data)
                .file_name(file.filename)
                .mime_str("application/octet-stream")
                .map_err(|_| Error::Invalid)?;
            form = form.part(file.field, part);
        }
        Ok(request.multipart(form))
    }
}

pub(crate) fn field_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        _ => value.to_string(),
    }
}
