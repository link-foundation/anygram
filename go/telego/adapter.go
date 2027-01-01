// Package telego binds telego's typed Bot and multipart API to Anygram.
package telego

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
	tg "github.com/mymmrac/telego"
	ta "github.com/mymmrac/telego/telegoapi"
)

type Adapter struct {
	bot    *tg.Bot
	caller ta.HTTPCaller
}

// New disables SDK logging and retries. The caller owns the transport.
func New(token string, transport http.RoundTripper) (*Adapter, error) {
	if !anygram.ValidBotToken(token) {
		return nil, anygram.ErrInvalid
	}
	caller := ta.HTTPCaller{Client: sdk.HTTPClient(transport)}
	bot, err := tg.NewBot(token, tg.WithAPICaller(caller), tg.WithDiscardLogger())
	if err != nil {
		return nil, anygram.ErrInvalid
	}
	return &Adapter{bot, caller}, nil
}

func (a *Adapter) GetMe(ctx context.Context) (*tg.BotFullInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	me, err := a.bot.GetMe(ctx)
	if err != nil {
		return nil, sdk.HTTPFailure(err)
	}
	if me == nil || !me.IsBot || !anygram.ValidBotId(me.ID) {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return me, nil
}

func (a *Adapter) SendMessage(ctx context.Context, chat int64, text string) (*tg.Message, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m, err := a.bot.SendMessage(ctx, &tg.SendMessageParams{ChatID: tg.ChatID{ID: chat}, Text: text})
	if err != nil {
		return nil, sdk.HTTPFailure(err)
	}
	if m == nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	if err = sdk.CheckMessage(int64(m.MessageID), m.Chat.ID, m.Text, chat, text); err != nil {
		return nil, err
	}
	return m, nil
}

func (a *Adapter) Methods() anygram.Methods { return anygram.MultipartMethods(a.request) }

type attachment struct {
	*bytes.Reader
	name string
}

func (f attachment) Name() string { return f.name }

func (a *Adapter) request(ctx context.Context, method string, fields map[string]string, files map[string]anygram.Upload) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	uploads := make(map[string]ta.NamedReader, len(files))
	for key, file := range files {
		// The SDK's multipart writer can outlive a cancelled HTTP request.
		uploads[key] = attachment{bytes.NewReader(bytes.Clone(file.Data)), file.Filename}
	}
	data, err := (ta.DefaultConstructor{}).MultipartRequest(fields, uploads)
	if err != nil {
		return nil, anygram.ErrInvalid
	}
	if closer, ok := data.BodyStream.(io.Closer); ok {
		defer closer.Close()
	}
	res, err := a.caller.Call(ctx, "https://api.telegram.org/bot"+a.bot.Token()+"/"+method, data)
	if err != nil {
		return nil, sdk.HTTPFailure(err)
	}
	if res == nil || !res.Ok {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return res.Result, nil
}
