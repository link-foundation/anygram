package gotg

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/link-foundation/anygram/go"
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
	if _, err := New("1:/", nil); !errors.Is(err, anygram.ErrInvalid) {
		t.Fatal(err)
	}
	for _, test := range []struct {
		status int
		body   string
	}{
		{200, "null"}, {200, `{"ok":true,"result":null}`}, {502, `{"ok":true,"result":{"id":1,"is_bot":true}}`}, {503, `{"ok":false,"error_code":400}`},
	} {
		client, err := New("1:fixture", sdktest.Transport(func(r *http.Request) (*http.Response, error) {
			r.Body.Close()
			return &http.Response{StatusCode: test.status, Body: io.NopCloser(strings.NewReader(test.body))}, nil
		}))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.GetMe(context.Background())
		var failure *anygram.Error
		if !errors.As(err, &failure) || !failure.Ambiguous {
			t.Fatal(err)
		}
	}
}

func TestCancelledUpload(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		returned := make(chan struct{})
		client, err := New("1:fixture", sdktest.Transport(func(r *http.Request) (*http.Response, error) {
			defer close(returned)
			defer r.Body.Close()
			cancel()
			<-r.Context().Done()
			synctest.Wait()
			return nil, r.Context().Err()
		}))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.Methods().SendDocument(ctx, map[string]any{"chat_id": 1, "document": anygram.Upload{Filename: "a", Data: []byte("x")}})
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
		select {
		case <-returned:
		default:
			t.Fatal("transport still running")
		}
	})
}
