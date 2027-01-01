package tgbotapi

import (
	"context"
	"testing"

	tg "github.com/go-telegram-bot-api/telegram-bot-api/v5"
	"github.com/link-foundation/anygram/go/internal/sdktest"
)

func TestSDK(t *testing.T) {
	sdktest.Compare(t, "../testdata/bot-wire.json", func(transport sdktest.Transport) sdktest.Calls {
		original := &tg.BotAPI{Token: "1:fixture", Client: transport}
		original.SetAPIEndpoint(tg.APIEndpoint)
		adapter, err := New("1:fixture", transport)
		if err != nil {
			t.Fatal(err)
		}
		return sdktest.Calls{
			GetMe: func(ctx context.Context) (int64, error) { me, err := adapter.GetMe(ctx); return me.ID, err },
			Send: func(ctx context.Context, chat int64, text string) (int64, error) {
				m, err := adapter.SendMessage(ctx, chat, text)
				return int64(m.MessageID), err
			},
			Original: func(ctx context.Context, chat int64, text string) (int64, string, error) {
				m, err := original.Send(tg.NewMessage(chat, text))
				return m.Chat.ID, m.Text, err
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
