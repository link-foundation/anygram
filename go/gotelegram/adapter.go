// Package gotelegram adapts a caller-owned github.com/go-telegram/bot instance.
// It never launches a poller, selects another backend or retries a failed call.
package gotelegram

import (
	"context"
	"errors"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
	"github.com/link-foundation/anygram/go"
)

type Adapter struct{ SDK *bot.Bot }

func failure(err error) error {
	if err == nil {
		return nil
	}
	var flood *bot.TooManyRequestsError
	result := &anygram.Error{Stage: "response"}
	switch {
	case errors.As(err, &flood) && flood.RetryAfter >= 0 && flood.RetryAfter <= 2147483647:
		result.Code = 429
		result.RetryAfterMs = anygram.RetryMilliseconds(int64(flood.RetryAfter))
	case errors.Is(err, bot.ErrorUnauthorized):
		result.Code = 401
	case errors.Is(err, bot.ErrorConflict):
		result.Code = 409
	case errors.Is(err, bot.ErrorBadRequest):
		result.Code = 400
	case errors.Is(err, context.Canceled):
		return context.Canceled
	case errors.Is(err, context.DeadlineExceeded):
		return context.DeadlineExceeded
	default:
		result.Ambiguous = true
	}
	return result
}

func (a Adapter) GetMe(ctx context.Context) (*models.BotFullInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	me, err := a.SDK.GetMe(ctx)
	if err != nil {
		return nil, failure(err)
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
	if item == nil || item.Chat.ID != chat || item.Text != text || !anygram.ServerMessageId(int64(item.ID)) {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return item, nil
}
