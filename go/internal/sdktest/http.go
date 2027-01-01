package sdktest

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/link-foundation/anygram/go"
)

func LongToken() string { return "1:" + strings.Repeat("x", 35) }

func Envelope[T any](t *testing.T, newAdapter func(string, http.RoundTripper) (T, error), checkMe func(T) error) {
	if _, err := newAdapter("1:/", nil); !errors.Is(err, anygram.ErrInvalid) {
		t.Fatal(err)
	}
	for _, test := range []struct {
		status int
		body   string
	}{
		{200, "null"}, {200, `{"ok":true,"result":null}`}, {502, `{"ok":true,"result":{"id":1,"is_bot":true}}`}, {503, `{"ok":false,"error_code":400}`},
	} {
		client, err := newAdapter(LongToken(), Transport(func(r *http.Request) (*http.Response, error) {
			r.Body.Close()
			return &http.Response{StatusCode: test.status, Body: io.NopCloser(strings.NewReader(test.body))}, nil
		}))
		if err != nil {
			t.Fatal(err)
		}
		err = checkMe(client)
		var failure *anygram.Error
		if !errors.As(err, &failure) || !failure.Ambiguous {
			t.Fatalf("expected uncertainty for HTTP %d, got %v", test.status, err)
		}
	}
}

func CancelledUpload[T interface{ Methods() anygram.Methods }](t *testing.T, newAdapter func(string, http.RoundTripper) (T, error)) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		returned := make(chan struct{})
		client, err := newAdapter(LongToken(), Transport(func(r *http.Request) (*http.Response, error) {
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
