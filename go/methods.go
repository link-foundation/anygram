package anygram

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
)

// Methods names the Bot API 10.5 operations on a single client.
type Methods struct{ client *Client }

func (c *Client) Methods() Methods { return Methods{c} }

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
	if params == nil {
		params = map[string]any{}
	}
	request, release, err := a.client.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	body, contentType, err := botPayload(request, params, strings.Fields(required))
	if err != nil {
		return nil, err
	}
	raw, err := a.client.post(request, name, contentType, body)
	if err != nil {
		return nil, err
	}
	if !ValidBotResult(kind, resultKind(raw)) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return raw, nil
}
