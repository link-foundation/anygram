package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Methods names the Bot API 10.5 operations on a single client.
type Methods struct {
	client *Client
	sdk    func(context.Context, string, map[string]string, map[string]Upload) (json.RawMessage, error)
}

// MultipartMethods binds the named methods to an explicit SDK transport.
// It receives validated multipart fields and files, and returns the JSON
// result without its envelope. The transport owns cancellation and errors.
func MultipartMethods(send func(context.Context, string, map[string]string, map[string]Upload) (json.RawMessage, error)) Methods {
	return Methods{sdk: send}
}

func (c *Client) Methods() Methods { return Methods{client: c} }

// envelope has already validated JSON. Keep numbers in their exact wire form.
func resultKind(raw json.RawMessage) int64 {
	switch raw[0] {
	case 't':
		return 1
	case '"':
		return 3
	case '{':
		return 4
	case '[':
		var objects []json.RawMessage
		if json.Unmarshal(raw, &objects) != nil {
			return 0
		}
		for _, object := range objects {
			if object[0] != '{' {
				return 0
			}
		}
		return 5
	default:
		if _, err := strconv.ParseInt(string(raw), 10, 64); err == nil {
			return 2
		}
		return 0
	}
}

func validField(test string, value json.RawMessage) bool {
	var text string
	var id int64
	switch test {
	case "objects":
		return len(value) > 0 && resultKind(value) == 5
	case "matrix":
		var rows []json.RawMessage
		if json.Unmarshal(value, &rows) != nil || rows == nil {
			return false
		}
		for _, row := range rows {
			if resultKind(row) != 5 {
				return false
			}
		}
		return true
	case "integer", "count":
		return len(value) > 0 && value[0] != 'n' && json.Unmarshal(value, &id) == nil &&
			id > -(1<<53) && id < 1<<53 && (test == "integer" || id >= 0)
	case "bool":
		return string(value) == "true" || string(value) == "false"
	case "string":
		return len(value) > 0 && value[0] == '"'
	case "true", "false":
		return string(value) == test
	case "text":
		return json.Unmarshal(value, &text) == nil && text != ""
	case "positive":
		return json.Unmarshal(value, &id) == nil && id > 0 && id < 1<<53
	case "peer":
		return json.Unmarshal(value, &id) == nil && (ValidBotId(id) || ValidBotId(-id))
	}
	return false
}

func validMutation(name string, fields messageFields, raw json.RawMessage) bool {
	rules := checks[name]
	if len(rules) == 0 {
		return true
	}
	if rules[0][0] == "self" {
		return validField(rules[0][1], raw)
	}
	if strings.HasPrefix(rules[0][0], "each.") {
		var items []messageFields
		if json.Unmarshal(raw, &items) != nil || items == nil {
			return false
		}
		for _, item := range items {
			if !validResultFields(item, fields, rules) {
				return false
			}
		}
		return true
	}
	var item messageFields
	return json.Unmarshal(raw, &item) == nil && validResultFields(item, fields, rules)
}

func validResultFields(item, fields messageFields, rules [][3]string) bool {
	for _, rule := range rules {
		path, test, key := rule[0], rule[1], rule[2]
		field, child, nested := strings.Cut(strings.TrimPrefix(path, "each."), ".")
		value := item[field]
		if test == "optional-text" {
			if value == nil {
				continue
			}
			test = "text"
		}
		if nested {
			var object messageFields
			if json.Unmarshal(value, &object) != nil {
				return false
			}
			value = object[child]
		}
		if !validField(test, value) || (key != "" && !sameField(value, fields[key])) {
			return false
		}
	}
	return true
}

func validLookup(name string, fields messageFields, raw json.RawMessage) bool {
	switch name {
	case "getChat", "getChatMember", "getBusinessConnection", "getFile":
	default:
		return true
	}
	var item messageFields
	if json.Unmarshal(raw, &item) != nil {
		return false
	}
	var key string
	switch name {
	case "getChat":
		if matchesChat(item, fields["chat_id"]) {
			return true
		}
		var aliases []json.RawMessage
		if json.Unmarshal(item["active_usernames"], &aliases) == nil {
			for _, alias := range aliases {
				item["username"] = alias
				if matchesChat(item, fields["chat_id"]) {
					return true
				}
			}
		}
		return false
	case "getChatMember":
		var user messageFields
		var id int64
		return json.Unmarshal(item["user"], &user) == nil && json.Unmarshal(user["id"], &id) == nil &&
			ValidBotId(id) && sameField(user["id"], fields["user_id"])
	case "getBusinessConnection":
		return json.Unmarshal(item["id"], &key) == nil && key != "" && sameField(item["id"], fields["business_connection_id"])
	default:
		for _, field := range []string{"file_id", "file_unique_id"} {
			if absent(item[field]) || json.Unmarshal(item[field], &key) != nil || key == "" {
				return false
			}
		}
		return true
	}
}

func (a Methods) invoke(ctx context.Context, name string, kind int64, required string, params map[string]any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if a.client != nil {
		request, release, err := a.client.begin(ctx)
		if err != nil {
			return nil, err
		}
		defer release()
		ctx = request
	}
	fields, files, err := splitParams(params, strings.Fields(required))
	if err != nil {
		return nil, err
	}
	transfers, err := transferCount(name, fields)
	if err != nil {
		return nil, err
	}
	var addressed bool
	if kind == 7 {
		addressed, err = addressedSend(fields)
		if err != nil {
			return nil, err
		}
	}
	expected := kind
	var media []messageFields
	if name == "sendMediaGroup" {
		if json.Unmarshal(fields["media"], &media) != nil || !ValidAlbumSize(int64(len(media))) {
			return nil, ErrInvalid
		}
		for _, item := range media {
			if item == nil {
				return nil, ErrInvalid
			}
		}
	}
	edit := kind == 6 || name == "editMessageChecklist"
	if edit {
		expected, err = editKind(fields)
		if err != nil {
			return nil, err
		}
	}
	var raw json.RawMessage
	if a.client != nil {
		var body []byte
		var contentType string
		body, contentType, err = botPayload(ctx, fields, files)
		if err != nil {
			return nil, err
		}
		raw, err = a.client.post(ctx, name, contentType, body)
	} else {
		if a.sdk == nil {
			return nil, ErrInvalid
		}
		var values map[string]string
		values, err = formValues(fields, files)
		if err != nil {
			return nil, err
		}
		raw, err = a.sdk(ctx, name, values, files)
	}
	if err != nil {
		return nil, err
	}
	if !utf8.Valid(raw) || !json.Valid(raw) || (a.sdk != nil && !uniqueFields(raw)) || !ValidBotResult(expected, resultKind(bytes.TrimSpace(raw))) ||
		!validLookup(name, fields, raw) || !validMutation(name, fields, raw) ||
		(transfers > 0 && !completeTransfer(bytes.TrimSpace(raw), transfers)) ||
		(media != nil && !validAlbum(raw, fields, media)) ||
		(edit && expected == 4 && !validEdited(raw, fields)) ||
		(name == "getMe" && !validIdentity(raw)) || (addressed && !validSent(raw, fields, name == "sendMessage")) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return raw, nil
}
