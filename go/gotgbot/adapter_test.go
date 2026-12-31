package gotgbot

import (
	"context"
	"net/http"
	"testing"

	tg "github.com/PaulSonOfLars/gotgbot/v2"
	"github.com/link-foundation/anygram/go/internal/sdktest"
)

func TestSDK(t *testing.T) {
	t.Run("existing", func(t *testing.T) { compare(t, false) })
	t.Run("guarded", func(t *testing.T) { compare(t, true) })
}

func compare(t *testing.T, guarded bool) {
	sdktest.Compare(t, "../testdata/bot-wire.json", func(transport sdktest.Transport) sdktest.Calls {
		client, err := tg.NewBot("1:fixture", &tg.BotOpts{DisableTokenCheck: true, BotClient: &tg.BaseBotClient{Client: http.Client{Transport: transport}}})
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
				return me.Id, nil
			},
			Send: func(ctx context.Context, chat int64, text string) (int64, error) {
				m, err := adapter.SendMessage(ctx, chat, text)
				if err != nil {
					return 0, err
				}
				return m.MessageId, nil
			},
			Original: func(ctx context.Context, chat int64, text string) (int64, string, error) {
				m, err := client.SendMessageWithContext(ctx, chat, text, nil)
				if err != nil {
					return 0, "", err
				}
				return m.Chat.Id, m.Text, nil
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
