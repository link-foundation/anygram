package telego

import (
	"context"
	"net/http"
	"testing"

	"github.com/link-foundation/anygram/go/internal/sdktest"
	tg "github.com/mymmrac/telego"
	ta "github.com/mymmrac/telego/telegoapi"
)

func TestSDK(t *testing.T) {
	sdktest.Compare(t, "../testdata/bot-wire.json", func(transport sdktest.Transport) sdktest.Calls {
		token := sdktest.LongToken()
		original, err := tg.NewBot(token, tg.WithAPICaller(ta.HTTPCaller{Client: &http.Client{Transport: transport}}), tg.WithDiscardLogger())
		if err != nil {
			t.Fatal(err)
		}
		a, err := New(token, transport)
		if err != nil {
			t.Fatal(err)
		}
		return sdktest.Calls{
			GetMe: func(ctx context.Context) (int64, error) {
				me, err := a.GetMe(ctx)
				if err != nil {
					return 0, err
				}
				return me.ID, nil
			},
			Send: func(ctx context.Context, chat int64, text string) (int64, error) {
				m, err := a.SendMessage(ctx, chat, text)
				if err != nil {
					return 0, err
				}
				return int64(m.MessageID), nil
			},
			Original: func(ctx context.Context, chat int64, text string) (int64, string, error) {
				m, err := original.SendMessage(ctx, &tg.SendMessageParams{ChatID: tg.ChatID{ID: chat}, Text: text})
				if err != nil {
					return 0, "", err
				}
				return m.Chat.ID, m.Text, nil
			},
		}
	})
}

func TestEnvelope(t *testing.T) {
	sdktest.Envelope(t, New, func(a *Adapter) error { _, err := a.GetMe(context.Background()); return err })
}

func TestCancelledUpload(t *testing.T) {
	sdktest.CancelledUpload(t, New)
}
