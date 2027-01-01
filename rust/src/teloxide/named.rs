//! Use the SDK's own request builders and file identifiers. A provider
//! failure never switches routes or replays the operation.
use super::Teloxide;
use crate::{upload::field_text, BotRequest, Error};
use serde::{Serialize, Serializer};
use serde_json::Value;
use std::{collections::HashMap, future::Future, marker::PhantomData, pin::Pin};
use teloxide_core::{
    requests::{JsonRequest, MultipartPayload, MultipartRequest, Payload, Request, ResponseResult},
    types::InputFile,
};

pub(crate) type Pending = Pin<Box<dyn Future<Output = ResponseResult<Value>> + Send>>;

pub(crate) trait Method {
    const NAME: &'static str;
}

struct Body<M> {
    fields: Value,
    files: Vec<InputFile>,
    method: PhantomData<M>,
}

impl<M: Method> Payload for Body<M> {
    type Output = Value;
    const NAME: &'static str = M::NAME;
}

impl<M> Serialize for Body<M> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.fields.serialize(serializer)
    }
}

impl<M: Method> MultipartPayload for Body<M> {
    fn copy_files(&self, into: &mut dyn FnMut(InputFile)) {
        self.files.iter().cloned().for_each(into);
    }
    fn move_files(&mut self, into: &mut dyn FnMut(InputFile)) {
        self.files.drain(..).for_each(into);
    }
}

// Replace only attachment-bearing fields. Text, captions and unrelated
// metadata may contain a literal attach:// string.
fn references(
    fields: &mut Value,
    names: &HashMap<String, Value>,
    used: &mut std::collections::HashSet<String>,
    depth: usize,
) -> Result<(), Error> {
    if depth > 32 {
        return Err(Error::Invalid);
    }
    match fields {
        Value::Array(items) => {
            for item in items {
                references(item, names, used, depth + 1)?;
            }
        }
        Value::Object(map) => {
            for (key, value) in map {
                if matches!(
                    key.as_str(),
                    "media"
                        | "photo"
                        | "video"
                        | "thumbnail"
                        | "cover"
                        | "sticker"
                        | "animation"
                        | "audio"
                        | "document"
                        | "voice"
                        | "video_note"
                        | "certificate"
                        | "live_photo"
                ) {
                    if let Some(name) = value.as_str().and_then(|s| s.strip_prefix("attach://")) {
                        let reference = names.get(name).ok_or(Error::Invalid)?;
                        used.insert(name.to_owned());
                        *value = reference.clone();
                        continue;
                    }
                }
                if value.is_array() || value.is_object() {
                    references(value, names, used, depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn prepare(mut params: BotRequest) -> Result<(Value, Vec<InputFile>), Error> {
    params.validate()?;
    if params.files.is_empty() {
        return Ok((params.fields, Vec::new()));
    }
    let mut names = HashMap::new();
    let mut files = Vec::new();
    for upload in params.files {
        let file = InputFile::memory(upload.data).file_name(upload.filename);
        names.insert(
            upload.field,
            serde_json::to_value(&file).map_err(|_| Error::Invalid)?,
        );
        files.push(file);
    }
    let mut used = std::collections::HashSet::new();
    references(&mut params.fields, &names, &mut used, 0)?;
    let fields = params.fields.as_object_mut().ok_or(Error::Invalid)?;
    for (field, reference) in names {
        if !used.contains(&field) {
            fields.insert(field, reference);
        }
    }
    // The SDK's multipart serializer accepts scalar strings at the top
    // level. Encode nested objects once and omit optional nulls.
    fields.retain(|_, value| !value.is_null());
    for value in fields.values_mut() {
        if !value.is_string() {
            *value = Value::String(field_text(value));
        }
    }
    Ok((params.fields, files))
}

pub(crate) fn request<M: Method + Send + Sync + 'static>(
    bot: &Teloxide,
    params: BotRequest,
) -> Result<Pending, Error> {
    let (fields, files) = prepare(params)?;
    let body = Body::<M> {
        fields,
        files,
        method: PhantomData,
    };
    if body.files.is_empty() {
        Ok(Box::pin(JsonRequest::new(bot.0.clone(), body).send()))
    } else {
        Ok(Box::pin(MultipartRequest::new(bot.0.clone(), body).send()))
    }
}

#[test]
fn attachment_references_leave_captions_intact() {
    use crate::Upload;
    use serde_json::json;
    let request = |name: &str| {
        let fields = json!({"media":[{"media":name,"caption":"attach://file0"}]});
        let upload = Upload {
            field: "file0".into(),
            filename: "test.jpg".into(),
            data: vec![1],
        };
        (fields, [upload]).into()
    };
    let (fields, files) = prepare(request("attach://file0")).unwrap();
    let media: Value = serde_json::from_str(fields["media"].as_str().unwrap()).unwrap();
    assert_eq!(media[0]["media"], serde_json::to_value(&files[0]).unwrap());
    assert_eq!(media[0]["caption"], "attach://file0");
    assert!(matches!(
        prepare(request("attach://missing")),
        Err(Error::Invalid)
    ));
}
