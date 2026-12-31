use crate::{portable::valid_bot_result, Bot, BotRequest, Error};
use serde_json::Value;

/// Named Bot API 10.5 calls sharing the client's transport and lifetime.
pub struct Methods<'a>(&'a mut Bot);

impl Bot {
    pub fn methods(&mut self) -> Methods<'_> {
        Methods(self)
    }
}

fn kind(value: &Value) -> i64 {
    match value {
        Value::Bool(true) => 1,
        Value::Number(n) if n.is_i64() => 2,
        Value::String(_) => 3,
        Value::Object(_) => 4,
        Value::Array(items) if items.iter().all(Value::is_object) => 5,
        _ => 0,
    }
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
        let destination = if name == "sendMessage" {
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
        let result = self.0.request(name, params).await?;
        if !valid_bot_result(expected, kind(&result)) {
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
            Some(fields) => crate::sent(&fields, result),
            None => Ok(result),
        }
    }
}

macro_rules! bindings {
    ($($method:ident, $name:literal, $kind:literal, $keys:literal;)*) => {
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
