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
	// Check serialized values so even typed nils and custom marshalers are
	// validated against the exact body sent.
	body, err := json.Marshal(params)
	if err != nil {
		return nil, ErrInvalid
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil {
		return nil, ErrInvalid
	}
	for _, key := range strings.Fields(required) {
		if fields[key] == nil || string(fields[key]) == "null" {
			return nil, ErrInvalid
		}
	}
	raw, err := a.client.Call(ctx, name, json.RawMessage(body))
	if err != nil {
		return nil, err
	}
	if !ValidBotResult(kind, resultKind(raw)) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return raw, nil
}
