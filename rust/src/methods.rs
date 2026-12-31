use crate::{portable::valid_bot_result, Bot, BotRequest, Error};
use serde_json::Value;

/// Named Bot API 10.5 calls sharing the client's transport and lifetime.
pub struct Methods<'a>(Route<'a>);

enum Route<'a> {
    Native(&'a mut Bot),
    #[cfg(feature = "teloxide")]
    Teloxide(&'a mut crate::teloxide::Teloxide),
}

#[cfg(feature = "teloxide")]
impl crate::teloxide::Teloxide {
    pub fn methods(&mut self) -> Methods<'_> {
        Methods(Route::Teloxide(self))
    }
}

impl Bot {
    pub fn methods(&mut self) -> Methods<'_> {
        Methods(Route::Native(self))
    }
}

fn kind(value: &Value) -> i64 {
    match value {
        Value::Bool(true) => 1,
        Value::Number(n) if n.is_i64() => 2,
        Value::String(_) => 3,
        Value::Object(_) => 4,
        Value::Array(_) if objects(value) => 5,
        _ => 0,
    }
}

include!("receipts_gen.rs");

fn objects(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.iter().all(Value::is_object))
}

fn valid_mutation(name: &str, targets: &Value, result: &Value) -> bool {
    checks(name).iter().all(|&(path, test, key)| {
        if let Some(field) = path.strip_prefix("each.") {
            return result
                .as_array()
                .is_some_and(|items| items.iter().all(|item| valid_field(item, field, test)));
        }
        valid_field(result, path, test) && (key.is_empty() || result[path] == targets[key])
    })
}

fn valid_field(result: &Value, path: &str, test: &str) -> bool {
    if test == "optional-text" {
        return result
            .get(path)
            .is_none_or(|value| value.as_str().is_some_and(|s| !s.is_empty()));
    }
    let value = if path == "self" {
        result
    } else {
        path.split('.').fold(result, |item, field| &item[field])
    };
    match test {
        "objects" => objects(value),
        "matrix" => value
            .as_array()
            .is_some_and(|items| items.iter().all(objects)),
        "integer" => value.as_i64().is_some_and(|n| n.unsigned_abs() < 1 << 53),
        "count" => value.as_u64().is_some_and(|n| n < 1 << 53),
        "string" => value.is_string(),
        "bool" => value.is_boolean(),
        "true" => value == true,
        "false" => value == false,
        "text" => value.as_str().is_some_and(|s| !s.is_empty()),
        "positive" => value.as_i64().is_some_and(|id| id > 0 && id < 1 << 53),
        "peer" => value
            .as_i64()
            .is_some_and(|id| crate::portable::valid_bot_id(id.saturating_abs())),
        _ => false,
    }
}

fn valid_lookup(name: &str, target: &Value, result: &Value) -> bool {
    match name {
        "getChat" => crate::check_peer(target, result, true).is_ok(),
        "getChatMember" => {
            result["user"]["id"]
                .as_i64()
                .is_some_and(crate::portable::valid_bot_id)
                && result["user"]["id"] == *target
        }
        "getBusinessConnection" => {
            result["id"].as_str().is_some_and(|id| !id.is_empty()) && result["id"] == *target
        }
        "getFile" => ["file_id", "file_unique_id"]
            .iter()
            .all(|key| result[*key].as_str().is_some_and(|id| !id.is_empty())),
        _ => true,
    }
}

fn edit_kind(fields: &Value) -> Result<i64, Error> {
    let inline = &fields["inline_message_id"];
    if !inline.is_null() && !inline.as_str().is_some_and(|s| !s.is_empty()) {
        return Err(Error::Invalid);
    }
    let message = &fields["message_id"];
    let id = if message.is_null() {
        0
    } else {
        message
            .as_i64()
            .filter(|id| *id != 0)
            .ok_or(Error::Invalid)?
    };
    if !crate::portable::valid_edit_target(
        i64::from(!inline.is_null()),
        i64::from(!fields["chat_id"].is_null()),
        id,
    ) {
        return Err(Error::Invalid);
    }
    Ok(if inline.is_null() { 4 } else { 1 })
}

fn edited(fields: &Value, item: Value) -> Result<Value, Error> {
    crate::check_chat(fields, &item)?;
    if item["message_id"].as_i64() != fields["message_id"].as_i64() {
        return Err(Error::Response);
    }
    if !fields["parse_mode"]
        .as_str()
        .is_some_and(|mode| !mode.is_empty())
    {
        for key in ["text", "caption"] {
            if !fields[key].is_null()
                && fields[key] != item[key]
                && !(fields[key] == "" && item[key].is_null())
            {
                return Err(Error::Response);
            }
        }
    }
    Ok(item)
}

fn album(fields: &Value, result: Value) -> Result<Value, Error> {
    let media = fields["media"].as_array().ok_or(Error::Invalid)?;
    let items = result.as_array().ok_or(Error::Response)?;
    let group = result[0]["media_group_id"]
        .as_str()
        .filter(|g| !g.is_empty())
        .ok_or(Error::Response)?;
    if items.len() != media.len() {
        return Err(Error::Response);
    }
    let mut seen = std::collections::HashSet::new();
    for (item, spec) in items.iter().zip(media) {
        crate::verify_sent(fields, item, spec, false)?;
        if item["media_group_id"] != group
            || !seen.insert(item["message_id"].as_i64().ok_or(Error::Response)?)
        {
            return Err(Error::Response);
        }
    }
    Ok(result)
}

fn transfer_count(name: &str, fields: &Value) -> Result<usize, Error> {
    let ids = match name {
        "copyMessage" | "forwardMessage" => std::slice::from_ref(&fields["message_id"]),
        "copyMessages" | "forwardMessages" => fields["message_ids"]
            .as_array()
            .filter(|ids| crate::portable::valid_message_batch_size(ids.len() as i64))
            .ok_or(Error::Invalid)?
            .as_slice(),
        _ => return Ok(0),
    };
    let mut previous = 0;
    for value in ids {
        let id = value.as_i64().ok_or(Error::Invalid)?;
        if !crate::portable::server_message_id(id) || id <= previous {
            return Err(Error::Invalid);
        }
        previous = id;
    }
    Ok(ids.len())
}

fn complete_transfer(result: &Value, count: usize) -> bool {
    let items = result
        .as_array()
        .map_or_else(|| std::slice::from_ref(result), Vec::as_slice);
    let mut seen = std::collections::HashSet::new();
    items.len() == count
        && items.iter().all(|item| {
            item["message_id"]
                .as_i64()
                .is_some_and(|id| crate::portable::server_message_id(id) && seen.insert(id))
        })
}

impl Methods<'_> {
    async fn invoke(
        &mut self,
        name: &str,
        expected: i64,
        required: &str,
        params: BotRequest,
    ) -> Result<Value, Error> {
        if required.split_whitespace().any(|key| params.missing(key)) {
            return Err(Error::Invalid);
        }
        let transfers = transfer_count(name, &params.fields)?;
        let edit = expected == 6 || name == "editMessageChecklist";
        let group = name == "sendMediaGroup";
        if group
            && !params.fields["media"].as_array().is_some_and(|items| {
                crate::portable::valid_album_size(items.len() as i64)
                    && items.iter().all(Value::is_object)
            })
        {
            return Err(Error::Invalid);
        }
        let category = if edit {
            edit_kind(&params.fields)?
        } else {
            expected
        };
        let destination = if group || (edit && category == 4) {
            Some(params.fields.clone())
        } else if expected == 7 {
            let ephemeral = &params.fields["ephemeral_message_parameters"];
            if ephemeral["receiver_user_id"].is_null()
                && ephemeral["callback_query_id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty())
            {
                None
            } else if params.fields["chat_id"].is_null() {
                return Err(Error::Invalid);
            } else {
                Some(params.fields.clone())
            }
        } else {
            None
        };
        let targets: Value = checks(name)
            .iter()
            .filter_map(|&(_, _, key)| {
                (!key.is_empty()).then(|| (key.to_owned(), params.fields[key].clone()))
            })
            .collect::<serde_json::Map<_, _>>()
            .into();
        let target = match name {
            "getChat" => params.fields["chat_id"].clone(),
            "getChatMember" => params.fields["user_id"].clone(),
            "getBusinessConnection" => params.fields["business_connection_id"].clone(),
            _ => Value::Null,
        };
        let result = match &mut self.0 {
            Route::Native(bot) => bot.request(name, params).await?,
            #[cfg(feature = "teloxide")]
            Route::Teloxide(bot) => delegated(bot, name, params)?
                .await
                .map_err(crate::teloxide::failure)?,
        };
        if !valid_bot_result(category, kind(&result))
            || !valid_lookup(name, &target, &result)
            || !valid_mutation(name, &targets, &result)
            || (transfers > 0 && !complete_transfer(&result, transfers))
        {
            return Err(Error::Response);
        }
        if name == "getMe"
            && (result["is_bot"] != true
                || !result["id"]
                    .as_i64()
                    .is_some_and(crate::portable::valid_bot_id))
        {
            return Err(Error::Response);
        }
        match destination {
            Some(fields) if group => album(&fields, result),
            Some(fields) if edit => edited(&fields, result),
            Some(fields) => crate::sent(&fields, result, name == "sendMessage"),
            None => Ok(result),
        }
    }
}

macro_rules! bindings {
    ($($method:ident, $name:literal, $kind:literal, $keys:literal;)*) => {
        // Teloxide Payload requires a static method name. Derive it from
        // the same inventory as the public bindings, without a second list.
        #[cfg(feature = "teloxide")]
        fn delegated(bot: &crate::teloxide::Teloxide, name: &str, params: BotRequest)
            -> Result<crate::teloxide::Pending, Error> {
            match name {
                $($name => {
                    struct Endpoint;
                    impl crate::teloxide::Method for Endpoint {
                        const NAME: &'static str = $name;
                    }
                    crate::teloxide::request::<Endpoint>(bot, params)
                },)*
                _ => Err(Error::Invalid),
            }
        }

        impl Methods<'_> {
            $(
                pub async fn $method(&mut self, params: impl Into<BotRequest>) -> Result<Value, Error> {
                    self.invoke($name, $kind, $keys, params.into()).await
                }
            )*

            #[cfg(test)]
            pub(crate) async fn exercise(&mut self, name: &str, params: Value) -> Result<Value,Error> {
                match name {
                    $($name => self.$method(params).await,)*
                    _ => panic!("missing binding for {name}"),
                }
            }
        }
    };
}
include!("methods_gen.rs");
