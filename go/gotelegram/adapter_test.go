package gotelegram

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-telegram/bot"
	"github.com/link-foundation/anygram/go"
)

type stub func(*http.Request) (*http.Response, error)

func (s stub) Do(r *http.Request) (*http.Response, error) { return s(r) }

func TestSDK(t *testing.T) {
	calls := 0
	data, err := os.ReadFile("../testdata/bot-wire.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	transport := stub(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls == 4 {
			if !strings.HasSuffix(r.URL.Path, "/getMe") {
				t.Fatal("wrong SDK method")
			}
		} else {
			if err := r.ParseMultipartForm(8192); err != nil {
				t.Fatal(err)
			}
			defer r.MultipartForm.RemoveAll()
			if !strings.HasSuffix(r.URL.Path, "/sendMessage") || r.FormValue("text") != "🙂" || r.FormValue("chat_id") != "-1001234567890" {
				t.Fatal("wrong SDK request")
			}
		}
		i := calls - 1
		if calls >= 6 {
			i = []int{2, 4}[calls-6]
		}
		body := string(fixtures[i])
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	sdk, err := bot.New("1:fixture", bot.WithSkipGetMe(), bot.WithHTTPClient(time.Second, transport))
	if err != nil {
		t.Fatal(err)
	}
	adapter := Adapter{SDK: sdk}
	send := func() (int, error) {
		m, err := adapter.SendMessage(context.Background(), -1001234567890, "🙂")
		if err != nil {
			return 0, err
		}
		return m.ID, nil
	}
	if id, err := send(); err != nil || id != 7 {
		t.Fatal(err)
	}
	var failure *anygram.Error
	if _, err = send(); !errors.As(err, &failure) || failure.Reason(true) != "flood" || failure.RetryAfterMs != 7000 {
		t.Fatal(err)
	}
	if _, err = send(); !errors.As(err, &failure) || !failure.Ambiguous {
		t.Fatal(err)
	}
	me, err := adapter.GetMe(context.Background())
	if err != nil || me.ID != 1 {
		t.Fatal(err)
	}
	if _, err = send(); !errors.As(err, &failure) || !failure.Ambiguous {
		t.Fatal("accepted wrong text", err)
	}
	raw, err := sdk.SendMessage(context.Background(), &bot.SendMessageParams{ChatID: int64(-1001234567890), Text: "🙂"})
	if err != nil || raw.Chat.ID != 1 {
		t.Fatal(err)
	}
	raw, err = sdk.SendMessage(context.Background(), &bot.SendMessageParams{ChatID: int64(-1001234567890), Text: "🙂"})
	if err != nil || raw.Text != "different" {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = adapter.SendMessage(ctx, 1, "cancelled"); !errors.Is(err, context.Canceled) || calls != 7 {
		t.Fatal(err)
	}
}
