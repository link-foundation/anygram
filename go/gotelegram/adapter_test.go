package gotelegram

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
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

// Compare the pinned request with the Anygram binding without making a write.
func TestStickerDeletionForm(t *testing.T) {
	var forms []url.Values
	transport := sdktest.Transport(func(req *http.Request) (*http.Response, error) {
		defer req.Body.Close()
		defer sdktest.ParseFields(t, req)()
		forms = append(forms, req.PostForm)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":true}`))}, nil
	})
	direct, err := bot.New("1:fixture", bot.WithSkipGetMe(), bot.WithHTTPClient(time.Second, transport))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = direct.DeleteChatStickerSet(t.Context(), &bot.DeleteChatStickerSetParams{ChatID: 1}); err != nil {
		t.Fatal(err)
	}
	checked, err := NewMethods("1:fixture", transport)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = checked.DeleteChatStickerSet(t.Context(), map[string]any{"chat_id": 1}); err != nil {
		t.Fatal(err)
	}
	if len(forms) != 2 || forms[1].Encode() != "chat_id=1" {
		t.Fatal(forms)
	}
	t.Logf("direct %q, checked %q", forms[0].Encode(), forms[1].Encode())
}

// Omitted chat_id selects the default menu across all private chats.
func TestDefaultMenu(t *testing.T) {
	var forms []url.Values
	transport := sdktest.Transport(func(req *http.Request) (*http.Response, error) {
		defer req.Body.Close()
		if req.Body != http.NoBody && req.ContentLength != 0 {
			defer sdktest.ParseFields(t, req)()
		}
		forms = append(forms, req.PostForm)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":{"type":"default"}}`))}, nil
	})
	direct, err := bot.New("1:fixture", bot.WithSkipGetMe(), bot.WithHTTPClient(time.Second, transport))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = direct.GetChatMenuButton(t.Context(), &bot.GetChatMenuButtonParams{}); err != nil {
		t.Fatal(err)
	}
	t.Logf("direct %q", forms[0].Encode())
	checked, err := NewMethods("1:fixture", transport)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = checked.GetChatMenuButton(t.Context(), map[string]any{}); err != nil {
		t.Fatal(err)
	}
	if _, err = checked.GetChatMenuButton(t.Context(), map[string]any{"chat_id": 7}); err != nil {
		t.Fatal(err)
	}
	if len(forms) != 3 || len(forms[1]) != 0 || forms[2].Encode() != "chat_id=7" {
		t.Fatal(forms)
	}
}
