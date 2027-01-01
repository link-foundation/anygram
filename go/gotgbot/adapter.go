// Package gotgbot adapts a caller-owned gotgbot v2 bot. The caller controls
// client timeouts, polling and shutdown. This binding never retries.
package gotgbot

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"

	tg "github.com/PaulSonOfLars/gotgbot/v2"
	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
)

type Adapter struct{ SDK *tg.Bot }

// New creates a bot without an initialization request. It checks response
// status and size before SDK decoding. The caller owns the transport.
func New(token string, transport http.RoundTripper) (*Adapter, error) {
	if !anygram.ValidBotToken(token) {
		return nil, anygram.ErrInvalid
	}
	httpClient := sdk.HTTPClient(transport)
	client, err := tg.NewBot(token, &tg.BotOpts{DisableTokenCheck: true, BotClient: &tg.BaseBotClient{Client: *httpClient}})
	if err != nil {
		return nil, anygram.ErrInvalid
	}
	return &Adapter{SDK: client}, nil
}

func failure(err error) error {
	var reply *tg.TelegramError
	var code, seconds int64
	if errors.As(err, &reply) {
		code = int64(reply.Code)
		if reply.ResponseParams != nil {
			seconds = reply.ResponseParams.RetryAfter
		}
	}
	return sdk.Failure(err, code, seconds)
}

func (a Adapter) GetMe(ctx context.Context) (*tg.User, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	me, err := a.SDK.GetMeWithContext(ctx, nil)
	if err != nil {
		return nil, failure(err)
	}
	if me == nil || !me.IsBot || !anygram.ValidBotId(me.Id) {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return me, nil
}

func (a Adapter) SendMessage(ctx context.Context, chat int64, text string) (*tg.Message, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	item, err := a.SDK.SendMessageWithContext(ctx, chat, text, nil)
	if err != nil {
		return nil, failure(err)
	}
	if item == nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	if err = sdk.CheckMessage(item.MessageId, item.Chat.Id, item.Text, chat, text); err != nil {
		return nil, err
	}
	return item, nil
}

// Methods sends Anygram's checked Bot API operations using gotgbot's
// multipart client. No fallback to the native transport is performed.
func (a Adapter) Methods() anygram.Methods {
	return anygram.MultipartMethods(a.request)
}

func (a Adapter) request(ctx context.Context, method string, values map[string]string, files map[string]anygram.Upload) (json.RawMessage, error) {
	params := make(map[string]any, len(values)+len(files))
	for name, value := range values {
		params[name] = value
	}
	for name, file := range files {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// gotgbot streams on a goroutine. Own its bytes until the pipe closes.
		params[name] = &tg.FileReader{Name: file.Filename, Data: bytes.NewReader(bytes.Clone(file.Data))}
	}
	raw, err := a.SDK.RequestWithContext(ctx, method, params, nil)
	if err != nil {
		return nil, failure(err)
	}
	return raw, nil
}
