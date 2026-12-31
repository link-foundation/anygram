// Offline upstream probes. Run each test by name from the go module on upgrades.
package repro

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"

	tg "github.com/mr-linch/go-tg"
)

type fixture struct{ cancel context.CancelFunc }

func (f fixture) Do(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	if f.cancel == nil {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("null"))}, nil
	}
	io.Copy(io.Discard, r.Body)
	f.cancel()
	synctest.Wait()
	return nil, context.Canceled
}

func TestNull(t *testing.T) {
	client := tg.New("1:fixture", tg.WithClientDoer(fixture{}))
	if _, err := client.GetMe().Do(context.Background()); err == nil {
		t.Fatal("expected a response error")
	}
}

func TestCancel(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		bot := tg.New("1:fixture", tg.WithClientDoer(fixture{cancel}))
		req := tg.NewRequest("sendDocument").InputFile("document", tg.NewInputFileBytes("x", []byte("x")))
		_ = bot.Do(ctx, req, nil)
	})
}
