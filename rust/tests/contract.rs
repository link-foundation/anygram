use anygram::portable::*;
#[test]
fn vectors() {
    for line in include_str!("delivery.lino").lines().skip(1) {
        let mut fields = line.split_whitespace();
        let name = fields.next().unwrap();
        let expected = fields.next_back().unwrap();
        let v: Vec<i64> = fields.map(|x| x.parse().unwrap()).collect();
        let actual = match name {
            "revoked" => revoked(v[0]).to_string(),
            "flood" => flood(v[0]).to_string(),
            "serverFailure" => server_failure(v[0]).to_string(),
            "newer" => newer(v[0], v[1]).to_string(),
            "inWindow" => in_window(v[0], v[1], v[2]).to_string(),
            "userDialog" => user_dialog(v[0]).to_string(),
            "basicDialog" => basic_dialog(v[0]).to_string(),
            "channelDialog" => channel_dialog(v[0]).to_string(),
            "monoforumDialog" => monoforum_dialog(v[0]).to_string(),
            "validMessageId" => valid_message_id(v[0]).to_string(),
            "validIntentSize" => valid_intent_size(v[0]).to_string(),
            "validRecordSize" => valid_record_size(v[0]).to_string(),
            "validRecordShape" => valid_record_shape(v[0], v[1]).to_string(),
            "validRecordDepth" => valid_record_depth(v[0]).to_string(),
            "fitsChunk" => fits_chunk(v[0], v[1], v[2]).to_string(),
            "validReactionSize" => valid_reaction_size(v[0]).to_string(),
            "validTextSize" => valid_text_size(v[0]).to_string(),
            "validBotId" => valid_bot_id(v[0]).to_string(),
            "serverMessageId" => server_message_id(v[0]).to_string(),
            "retryMilliseconds" => retry_milliseconds(v[0]).to_string(),
            "stalePollOffset" => stale_poll_offset(v[0]).to_string(),
            "validBotResult" => valid_bot_result(v[0], v[1]).to_string(),
            "validAlbumSize" => valid_album_size(v[0]).to_string(),
            "validReplyTarget" => valid_reply_target(v[0], v[1], v[2], v[3]).to_string(),
            "validMessageBatchSize" => valid_message_batch_size(v[0]).to_string(),
            "validEditTarget" => valid_edit_target(v[0], v[1], v[2]).to_string(),
            "validProviderFailure" => valid_provider_failure(v[0], v[1]).to_string(),
            "nextOffset" => next_offset(v[0]).to_string(),
            _ => panic!("unknown case"),
        };
        assert_eq!(actual, expected);
    }
}

#[test]
fn provider_reasons() {
    let mut count = 0;
    for line in include_str!("errors.lino").lines() {
        let f: Vec<_> = line.split_whitespace().collect();
        if f[0] != "status" {
            continue;
        }
        let error = anygram::Error::Provider {
            code: f[1].parse().unwrap(),
            retry_after_ms: 0,
        };
        assert_eq!(error.reason(false), f[2]);
        assert_eq!(error.reason(true), f[3]);
        count += 1;
    }
    assert_eq!(count, 7);
}
