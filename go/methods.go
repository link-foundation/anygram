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
		(transfers > 0 && !completeTransfer(bytes.TrimSpace(raw), transfers)) ||
		(media != nil && !validAlbum(raw, fields, media)) ||
		(edit && expected == 4 && !validEdited(raw, fields)) ||
		(name == "getMe" && !validIdentity(raw)) || (addressed && !validSent(raw, fields, name == "sendMessage")) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return raw, nil
}
