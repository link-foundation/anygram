package gotelegram

import (
	"context"
	"testing"
	"time"

	"github.com/go-telegram/bot"
	"github.com/link-foundation/anygram/go/internal/sdktest"
)

func TestSDK(t *testing.T) {
	t.Run("existing", func(t *testing.T) { compare(t, false) })
	t.Run("guarded", func(t *testing.T) { compare(t, true) })
}

func compare(t *testing.T, guarded bool) {
	sdktest.Compare(t, "../testdata/bot-wire.json", func(transport sdktest.Transport) sdktest.Calls {
		client, err := bot.New("1:fixture", bot.WithSkipGetMe(), bot.WithHTTPClient(time.Second, transport))
		if err != nil {
			t.Fatal(err)
		}
		adapter := &Adapter{SDK: client}
		if guarded {
			adapter, err = New(sdktest.LongToken(), transport)
			if err != nil {
				t.Fatal(err)
			}
		}
		return sdktest.Calls{
			GetMe: func(ctx context.Context) (int64, error) {
				me, err := adapter.GetMe(ctx)
				if err != nil {
					return 0, err
				}
				return me.ID, nil
			},
			Send: func(ctx context.Context, chat int64, text string) (int64, error) {
				m, err := adapter.SendMessage(ctx, chat, text)
				if err != nil {
					return 0, err
				}
				return int64(m.ID), nil
			},
			Original: func(ctx context.Context, chat int64, text string) (int64, string, error) {
				m, err := client.SendMessage(ctx, &bot.SendMessageParams{ChatID: chat, Text: text})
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
