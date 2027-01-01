// Package tgbotapi binds the opt-in v5 Telegram Bot API SDK.
package tgbotapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"

	tg "github.com/go-telegram-bot-api/telegram-bot-api/v5"
	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
)

type Adapter struct {
	token  string
	client *http.Client
}

// New performs no token lookup. The caller owns the transport.
func New(token string, transport http.RoundTripper) (*Adapter, error) {
	if !anygram.ValidBotToken(token) {
		return nil, anygram.ErrInvalid
	}
	return &Adapter{token, sdk.HTTPClient(transport)}, nil
}

// v5.5.1 creates requests without a context. Give each call a separate
// HTTPClient so concurrent requests never share a cancellation scope.
type requestClient struct {
	ctx    context.Context
	client *http.Client
}

func (c requestClient) Do(r *http.Request) (*http.Response, error) {
	return c.client.Do(r.WithContext(c.ctx))
}

func (a *Adapter) bot(ctx context.Context) *tg.BotAPI {
	b := &tg.BotAPI{Token: a.token, Client: requestClient{ctx, a.client}}
	b.SetAPIEndpoint(tg.APIEndpoint)
	return b
}

func (a *Adapter) GetMe(ctx context.Context) (tg.User, error) {
	if err := ctx.Err(); err != nil {
		return tg.User{}, err
	}
	user, err := a.bot(ctx).GetMe()
	if err != nil {
		return tg.User{}, sdk.HTTPFailure(err)
	}
	if !user.IsBot || !anygram.ValidBotId(user.ID) {
		return tg.User{}, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return user, nil
}

func (a *Adapter) SendMessage(ctx context.Context, chat int64, text string) (tg.Message, error) {
	if err := ctx.Err(); err != nil {
		return tg.Message{}, err
	}
	m, err := a.bot(ctx).Send(tg.NewMessage(chat, text))
	if err != nil {
		return tg.Message{}, sdk.HTTPFailure(err)
	}
	if m.Chat == nil {
		return tg.Message{}, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	if err = sdk.CheckMessage(int64(m.MessageID), m.Chat.ID, m.Text, chat, text); err != nil {
		return tg.Message{}, err
	}
	return m, nil
}

func (a *Adapter) Methods() anygram.Methods { return anygram.MultipartMethods(a.request) }

func (a *Adapter) request(ctx context.Context, method string, values map[string]string, files map[string]anygram.Upload) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	bot := a.bot(ctx)
	var response *tg.APIResponse
	var err error
	if len(files) == 0 {
		response, err = bot.MakeRequest(method, tg.Params(values))
	} else {
		uploads := make([]tg.RequestFile, 0, len(files))
		for key, file := range files {
			// The SDK writes the multipart body on a separate goroutine.
			data := tg.FileBytes{Name: file.Filename, Bytes: bytes.Clone(file.Data)}
			uploads = append(uploads, tg.RequestFile{Name: key, Data: data})
		}
		response, err = bot.UploadFiles(method, tg.Params(values), uploads)
	}
	if err != nil {
		return nil, sdk.HTTPFailure(err)
	}
	return response.Result, nil
}
