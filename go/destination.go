package anygram

import (
	"encoding/json"
	"strconv"
	"strings"
)

type messageFields = map[string]json.RawMessage

func absent(raw json.RawMessage) bool {
	return raw == nil || string(raw) == "null"
}

// Telegram ignores chat_id for callback replies without a receiver.
func addressedSend(fields messageFields) (bool, error) {
	var ephemeral messageFields
	var callback string
	if json.Unmarshal(fields["ephemeral_message_parameters"], &ephemeral) == nil &&
		json.Unmarshal(ephemeral["callback_query_id"], &callback) == nil && callback != "" && absent(ephemeral["receiver_user_id"]) {
		return false, nil
	}
	if absent(fields["chat_id"]) {
		return false, ErrInvalid
	}
	return true, nil
}

func sameField(a, b json.RawMessage) bool {
	if absent(a) || absent(b) {
		return absent(a) && absent(b)
	}
	if a[0] == '"' {
		var x, y string
		return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && x == y
	}
	return string(a) == string(b)
}

func matchesChat(peer messageFields, target json.RawMessage) bool {
	var id int64
	if json.Unmarshal(peer["id"], &id) != nil || !(ValidBotId(id) || ValidBotId(-id)) || absent(target) {
		return false
	}
	raw := string(target)
	if target[0] == '"' {
		if json.Unmarshal(target, &raw) != nil {
			return false
		}
		if strings.HasPrefix(raw, "@") {
			var username string
			return json.Unmarshal(peer["username"], &username) == nil && username != "" && strings.EqualFold(username, raw[1:])
		}
	}
	return raw == strconv.FormatInt(id, 10)
}

func validSent(data json.RawMessage, fields messageFields, requireText bool) bool {
	var item messageFields
	return json.Unmarshal(data, &item) == nil && matchesSent(item, fields, fields, requireText)
}

func matchesSent(item, fields, content messageFields, requireText bool) bool {
	var peer, topic messageFields
	var id int64
	var text *string
	var mode string
	if json.Unmarshal(item["chat"], &peer) != nil || !matchesChat(peer, fields["chat_id"]) ||
		json.Unmarshal(item["message_id"], &id) != nil || !ServerMessageId(id) ||
		(requireText && (json.Unmarshal(item["text"], &text) != nil || text == nil)) {
		return false
	}
	if direct := item["direct_messages_topic"]; direct != nil && json.Unmarshal(direct, &topic) != nil {
		return false
	}
	formatted := json.Unmarshal(content["parse_mode"], &mode) == nil && mode != ""
	if !formatted && requireText && !sameField(item["text"], fields["text"]) {
		return false
	}
	if !formatted && !requireText && !matchesContent(item, content, "caption") {
		return false
	}
	return matchesReply(item, peer, id, fields["reply_parameters"]) &&
		sameField(item["business_connection_id"], fields["business_connection_id"]) &&
		sameField(item["message_thread_id"], fields["message_thread_id"]) &&
		sameField(topic["topic_id"], fields["direct_messages_topic_id"])
}

func validAlbum(raw json.RawMessage, fields messageFields, media []messageFields) bool {
	var messages []messageFields
	if json.Unmarshal(raw, &messages) != nil || len(messages) != len(media) {
		return false
	}
	var group string
	seen := make(map[int64]bool)
	for i, item := range messages {
		var id int64
		var album string
		if !matchesSent(item, fields, media[i], false) ||
			json.Unmarshal(item["media_group_id"], &album) != nil ||
			album == "" || (i > 0 && album != group) ||
			json.Unmarshal(item["message_id"], &id) != nil || seen[id] {
			return false
		}
		seen[id] = true
		group = album
	}
	return true
}

func editKind(fields messageFields) (int64, error) {
	var inline, chat, id int64
	if !absent(fields["inline_message_id"]) {
		var key string
		if json.Unmarshal(fields["inline_message_id"], &key) != nil || key == "" {
			return 0, ErrInvalid
		}
		inline = 1
	}
	if !absent(fields["chat_id"]) {
		chat = 1
	}
	if !absent(fields["message_id"]) && (json.Unmarshal(fields["message_id"], &id) != nil || id == 0) {
		return 0, ErrInvalid
	}
	if !ValidEditTarget(inline, chat, id) {
		return 0, ErrInvalid
	}
	if inline == 1 {
		return 1, nil
	}
	return 4, nil
}

func validEdited(raw json.RawMessage, fields messageFields) bool {
	var item, peer messageFields
	if json.Unmarshal(raw, &item) != nil || json.Unmarshal(item["chat"], &peer) != nil || !matchesChat(peer, fields["chat_id"]) ||
		!sameField(item["message_id"], fields["message_id"]) ||
		!sameField(item["business_connection_id"], fields["business_connection_id"]) {
		return false
	}
	var mode string
	if json.Unmarshal(fields["parse_mode"], &mode) == nil && mode != "" {
		return true
	}
	return matchesContent(item, fields, "text") && matchesContent(item, fields, "caption")
}

func matchesContent(item, fields messageFields, key string) bool {
	return absent(fields[key]) || (absent(item[key]) && string(fields[key]) == `""`) || sameField(item[key], fields[key])
}

func transferCount(name string, fields messageFields) (int, error) {
	switch name {
	case "copyMessage", "forwardMessage":
		var id int64
		if json.Unmarshal(fields["message_id"], &id) != nil || !ServerMessageId(id) {
			return 0, ErrInvalid
		}
		return 1, nil
	case "copyMessages", "forwardMessages":
		var ids []int64
		if json.Unmarshal(fields["message_ids"], &ids) != nil || !ValidMessageBatchSize(int64(len(ids))) {
			return 0, ErrInvalid
		}
		var previous int64
		for _, id := range ids {
			if !ServerMessageId(id) || id <= previous {
				return 0, ErrInvalid
			}
			previous = id
		}
		return len(ids), nil
	}
	return 0, nil
}

func completeTransfer(data json.RawMessage, count int) bool {
	var items []messageFields
	if data[0] == '[' {
		if json.Unmarshal(data, &items) != nil || len(items) != count {
			return false
		}
	} else {
		var item messageFields
		if json.Unmarshal(data, &item) != nil {
			return false
		}
		items = []messageFields{item}
	}
	seen := make(map[int64]bool, count)
	for _, item := range items {
		var id int64
		if json.Unmarshal(item["message_id"], &id) != nil || !ServerMessageId(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return len(seen) == count
}

func matchesReply(item, peer messageFields, created int64, raw json.RawMessage) bool {
	if absent(raw) {
		return true
	}
	var reply, original, chat messageFields
	var expected, observed int64
	if json.Unmarshal(raw, &reply) != nil || json.Unmarshal(reply["message_id"], &expected) != nil || !ServerMessageId(expected) {
		return false
	}
	local, external := item["reply_to_message"], item["external_reply"]
	source := local
	if absent(local) {
		if absent(external) {
			return string(reply["allow_sending_without_reply"]) == "true"
		}
		source = external
	}
	target := reply["chat_id"]
	if absent(target) {
		target = peer["id"]
	}
	if json.Unmarshal(source, &original) != nil || json.Unmarshal(original["chat"], &chat) != nil || !matchesChat(chat, target) {
		return false
	}
	var same int64
	if sameField(chat["id"], peer["id"]) {
		same = 1
	}
	thread := original["message_thread_id"]
	if !absent(local) && (!absent(external) || same == 0 || (!absent(thread) && !sameField(thread, item["message_thread_id"]))) {
		return false
	}
	return json.Unmarshal(original["message_id"], &observed) == nil &&
		ValidReplyTarget(expected, observed, created, same) &&
		sameField(reply["checklist_task_id"], item["reply_to_checklist_task_id"]) &&
		sameField(reply["poll_option_id"], item["reply_to_poll_option_id"])
}
