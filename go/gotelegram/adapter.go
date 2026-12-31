// Package gotelegram adapts a caller-owned github.com/go-telegram/bot instance.
// It never launches a poller, selects another backend or retries a failed call.
package gotelegram

import (
	"context"
	"errors"
	"net/http"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
)

type Adapter struct{ SDK *bot.Bot }

// New creates a bot without an initialization request. It checks response
// status and size before SDK decoding. The caller owns the transport.
func New(token string, transport http.RoundTripper) (*Adapter, error) {
	if !anygram.ValidBotToken(token) {
		return nil, anygram.ErrInvalid
	}
	httpClient := sdk.HTTPClient(transport)
	client, err := bot.New(token, bot.WithSkipGetMe(), bot.WithHTTPClient(httpClient.Timeout, httpClient))
	if err != nil {
		return nil, anygram.ErrInvalid
	}
	return &Adapter{SDK: client}, nil
}

func failure(err error) error {
	var flood *bot.TooManyRequestsError
	var code, seconds int64
	switch {
	case errors.As(err, &flood):
		code, seconds = 429, int64(flood.RetryAfter)
	case errors.Is(err, bot.ErrorUnauthorized):
		code = 401
	case errors.Is(err, bot.ErrorConflict):
		code = 409
	case errors.Is(err, bot.ErrorBadRequest):
		code = 400
	}
	return sdk.Failure(err, code, seconds)
}

func (a Adapter) GetMe(ctx context.Context) (*models.BotFullInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	me, err := a.SDK.GetMe(ctx)
	if err != nil {
		return nil, failure(err)
	}
	if me == nil || !me.IsBot || !anygram.ValidBotId(me.ID) {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return me, nil
}

func (a Adapter) SendMessage(ctx context.Context, chat int64, text string) (*models.Message, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	item, err := a.SDK.SendMessage(ctx, &bot.SendMessageParams{ChatID: chat, Text: text})
	if err != nil {
		return nil, failure(err)
	}
	if item == nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	if err = sdk.CheckMessage(int64(item.ID), item.Chat.ID, item.Text, chat, text); err != nil {
		return nil, err
	}
	return item, nil
}
