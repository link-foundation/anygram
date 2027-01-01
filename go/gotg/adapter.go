// Package gotg binds the go-tg fluent SDK to checked Telegram operations.
package gotg

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
	tg "github.com/mr-linch/go-tg"
)

// Adapter uses a single transport with no retries or redirects.
type Adapter struct{ client *tg.Client }

// New accepts a caller-owned transport. A nil transport uses Go's default.
func New(token string, transport http.RoundTripper) (*Adapter, error) {
	if !anygram.ValidBotToken(token) {
		return nil, anygram.ErrInvalid
	}
	client := sdk.HTTPClient(transport)
	return &Adapter{client: tg.New(token, tg.WithClientDoer(guard{client}))}, nil
}

type guard struct{ http *http.Client }
type uploadContext struct{}

// go-tg v0.18.0 leaves unbuffered sends behind if executeStreaming returns
// on cancellation. Consume its finite in-memory encoder before handing the
// request to HTTP, where the original context owns cancellation.
func (g guard) Do(r *http.Request) (*http.Response, error) {
	if ctx, ok := r.Context().Value(uploadContext{}).(context.Context); ok {
		var encoded bytes.Buffer
		_, err := encoded.ReadFrom(r.Body)
		r.Body.Close()
		if err != nil {
			return nil, err
		}
		if err = ctx.Err(); err != nil {
			return nil, err
		}
		r = r.WithContext(ctx)
		r.Body = io.NopCloser(&encoded)
		r.ContentLength = int64(encoded.Len())
	}
	return g.http.Do(r)
}

func (a *Adapter) GetMe(ctx context.Context) (tg.User, error) {
	if err := ctx.Err(); err != nil {
		return tg.User{}, err
	}
	me, err := a.client.GetMe().Do(ctx)
	if err != nil {
		return tg.User{}, sdk.HTTPFailure(err)
	}
	if !anygram.ValidBotId(int64(me.ID)) || !me.IsBot {
		return tg.User{}, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return me, nil
}

func (a *Adapter) SendMessage(ctx context.Context, chat int64, text string) (tg.Message, error) {
	if err := ctx.Err(); err != nil {
		return tg.Message{}, err
	}
	m, err := a.client.SendMessage(tg.ChatID(chat), text).Do(ctx)
	if err != nil {
		return tg.Message{}, sdk.HTTPFailure(err)
	}
	if err = sdk.CheckMessage(int64(m.ID), int64(m.Chat.ID), m.Text, chat, text); err != nil {
		return tg.Message{}, err
	}
	return m, nil
}

func (a *Adapter) Methods() anygram.Methods { return anygram.MultipartMethods(a.request) }

func (a *Adapter) request(ctx context.Context, method string, values map[string]string, files map[string]anygram.Upload) (json.RawMessage, error) {
	req := tg.NewRequest(method)
	for name, value := range values {
		req.String(name, value)
	}
	for name, file := range files {
		req.InputFile(name, tg.NewInputFileBytes(file.Filename, file.Data))
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(files) > 0 {
		ctx = context.WithValue(context.WithoutCancel(ctx), uploadContext{}, ctx)
	}
	var raw json.RawMessage
	if err := a.client.Do(ctx, req, &raw); err != nil {
		return nil, sdk.HTTPFailure(err)
	}
	return raw, nil
}
