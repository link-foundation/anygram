package gotg

import (
	"context"
	"testing"

	"github.com/link-foundation/anygram/go/internal/sdktest"
	tg "github.com/mr-linch/go-tg"
)

func TestSDK(t *testing.T) {
	sdktest.Compare(t, "../testdata/bot-wire.json", func(transport sdktest.Transport) sdktest.Calls {
		original := tg.New("1:fixture", tg.WithClientDoer(transport))
		adapter, err := New("1:fixture", transport)
		if err != nil {
			t.Fatal(err)
		}
		return sdktest.Calls{
			GetMe: func(ctx context.Context) (int64, error) { me, err := adapter.GetMe(ctx); return int64(me.ID), err },
			Send: func(ctx context.Context, chat int64, text string) (int64, error) {
				m, err := adapter.SendMessage(ctx, chat, text)
				return int64(m.ID), err
			},
			Original: func(ctx context.Context, chat int64, text string) (int64, string, error) {
				m, err := original.SendMessage(tg.ChatID(chat), text).Do(ctx)
				return int64(m.Chat.ID), m.Text, err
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
