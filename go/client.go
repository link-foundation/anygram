// Package anygram provides a context-aware Telegram Bot API client.
package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"
	"unicode/utf8"
)

var methodName = regexp.MustCompile("^[a-z][a-zA-Z0-9]+$")
var ErrInvalid = errors.New("invalid request or response")
var ErrClosed = errors.New("client closed or busy")

type Error struct {
	Code         int
	RetryAfterMs int64
	Ambiguous    bool
	Stage        string
}

func (e *Error) Error() string { return "telegram request failed during " + e.Stage }

// Reason preserves the distinction between a failed read and a possibly applied write.
func (e *Error) Reason(writing bool) string {
	code := int64(e.Code)
	switch {
	case writing && e.Ambiguous:
		return "uncertain"
	case Revoked(code):
		return "revoked"
	case code == 409:
		return "conflict"
	case ServerFailure(code):
		return "server"
	case Flood(code) || e.RetryAfterMs > 0:
		return "flood"
	case code != 0:
		return "rejected"
	case e.Stage == "transport":
		return "transport"
	default:
		return "invalid-response"
	}
}

type Client struct {
	token  string
	http   *http.Client
	stop   context.CancelFunc
	life   context.Context
	mu     sync.Mutex
	active bool
}

var tokenFormat = regexp.MustCompile("^[0-9]+:[A-Za-z0-9_-]+$")

// ValidBotToken checks token syntax before embedding it in an SDK request path.
func ValidBotToken(token string) bool { return tokenFormat.MatchString(token) }

func NewBot(token string, transport http.RoundTripper) (*Client, error) {
	if !ValidBotToken(token) {
		return nil, ErrInvalid
	}
	life, stop := context.WithCancel(context.Background())
	return &Client{token: token, life: life, stop: stop, http: &http.Client{Transport: transport, Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c *Client) Close() { c.stop(); c.http.CloseIdleConnections() }

// Call makes one request. The caller owns retry and reconciliation.
func (c *Client) Call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !methodName.MatchString(method) {
		return nil, ErrInvalid
	}
	request, release, err := c.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	return c.call(request, method, params)
}

func (c *Client) begin(ctx context.Context) (context.Context, func(), error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.active || c.life.Err() != nil {
		return nil, nil, ErrClosed
	}
	c.active = true
	request, cancel := context.WithCancel(ctx)
	detach := context.AfterFunc(c.life, cancel)
	return request, func() {
		detach()
		cancel()
		c.mu.Lock()
		c.active = false
		c.mu.Unlock()
	}, nil
}

func (c *Client) call(request context.Context, method string, params any) (json.RawMessage, error) {
	if params == nil {
		params = struct{}{}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return nil, ErrInvalid
	}
	return c.post(request, method, "application/json", body)
}

func (c *Client) post(request context.Context, method, contentType string, body []byte) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(request, http.MethodPost, "https://api.telegram.org/bot"+c.token+"/"+method, bytes.NewReader(body))
	if err != nil {
		return nil, ErrInvalid
	}
	req.Header.Set("Content-Type", contentType)
	response, err := c.http.Do(req)
	if err != nil {
		if request.Err() != nil {
			return nil, request.Err()
		}
		return nil, &Error{Stage: "transport", Ambiguous: true}
	}
	defer response.Body.Close()
	return ReadBotResponse(response.Body, response.StatusCode)
}

// ReadBotResponse decodes one bounded Telegram response, leaving Close to the caller.
func ReadBotResponse(body io.Reader, status int) (json.RawMessage, error) {
	data, err := io.ReadAll(io.LimitReader(body, (4<<20)+1))
	if err != nil || len(data) > 4<<20 {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return envelope(data, status)
}

func envelope(data []byte, status int) (json.RawMessage, error) {
	invalid := &Error{Stage: "response", Ambiguous: true}
	var fields map[string]json.RawMessage
	if !utf8.Valid(data) || json.Unmarshal(data, &fields) != nil || !uniqueFields(data) {
		return nil, invalid
	}
	if string(fields["ok"]) == "true" && status == 200 && fields["result"] != nil && fields["error_code"] == nil {
		return fields["result"], nil
	}
	var code int64
	if string(fields["ok"]) != "false" || fields["result"] != nil || json.Unmarshal(fields["error_code"], &code) != nil {
		return nil, invalid
	}
	var wait int64
	if params, present := fields["parameters"]; present {
		var values map[string]json.RawMessage
		if json.Unmarshal(params, &values) != nil || values == nil {
			return nil, invalid
		}
		if raw, present := values["retry_after"]; present && (string(raw) == "null" || json.Unmarshal(raw, &wait) != nil) {
			return nil, invalid
		}
	}
	if !ValidProviderFailure(code, wait) {
		return nil, invalid
	}
	if status >= 500 {
		code = int64(status)
	}
	return nil, &Error{Code: int(code), RetryAfterMs: RetryMilliseconds(wait), Stage: "response", Ambiguous: ServerFailure(code)}
}

// GetMe checks the bot role and ID while preserving unknown result fields.
func (c *Client) GetMe(ctx context.Context) (json.RawMessage, error) {
	data, err := c.Call(ctx, "getMe", nil)
	if err != nil {
		return nil, err
	}
	if !validIdentity(data) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return data, nil
}

// Match Telegram field names exactly. Struct decoding also accepts "ID" and "IS_BOT".
func validIdentity(data json.RawMessage) bool {
	var fields map[string]json.RawMessage
	var id int64
	return json.Unmarshal(data, &fields) == nil && string(fields["is_bot"]) == "true" &&
		json.Unmarshal(fields["id"], &id) == nil && ValidBotId(id)
}

func (c *Client) SendMessage(ctx context.Context, chat int64, text string) (json.RawMessage, error) {
	data, err := c.Call(ctx, "sendMessage", map[string]any{"chat_id": chat, "text": text})
	if err != nil {
		return nil, err
	}
	var item struct {
		ID   int64   `json:"message_id"`
		Text *string `json:"text"`
		Chat struct {
			ID *int64 `json:"id"`
		} `json:"chat"`
	}
	if json.Unmarshal(data, &item) != nil || item.Chat.ID == nil || *item.Chat.ID != chat ||
		item.Text == nil || *item.Text != text || !ServerMessageId(item.ID) {
		return nil, &Error{Stage: "response", Ambiguous: true}
	}
	return data, nil
}

// Listen only advances the offset after the consumer commits each update.
func (c *Client) Listen(ctx context.Context, offset int64, consume func(json.RawMessage) error) error {
	return c.listen(ctx, offset, consume, time.Now)
}

func (c *Client) listen(ctx context.Context, offset int64, consume func(json.RawMessage) error, now func() time.Time) error {
	received := now()
	for {
		if offset > 0 && StalePollOffset(now().Sub(received).Milliseconds()) {
			offset = 0
		}
		data, err := c.Call(ctx, "getUpdates", map[string]any{"offset": offset, "limit": 32, "timeout": 25})
		if err != nil {
			return err
		}
		var batch []json.RawMessage
		if json.Unmarshal(data, &batch) != nil || batch == nil || len(batch) > 32 {
			return ErrInvalid
		}
		if len(batch) > 0 {
			received = now()
		}
		for _, update := range batch {
			var item struct {
				ID *int64 `json:"update_id"`
			}
			if json.Unmarshal(update, &item) != nil || item.ID == nil || *item.ID < offset || *item.ID >= 1<<63-1 {
				return ErrInvalid
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := consume(update); err != nil {
				return err
			}
			offset = NextOffset(*item.ID)
		}
	}
}
