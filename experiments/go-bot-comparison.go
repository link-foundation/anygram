//go:build linux

// From go, run go run ../experiments/go-bot-comparison.go. No network or credentials.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	paul "github.com/PaulSonOfLars/gotgbot/v2"
	v5 "github.com/go-telegram-bot-api/telegram-bot-api/v5"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/gotelegram"
	"github.com/link-foundation/anygram/go/gotg"
	"github.com/link-foundation/anygram/go/gotgbot"
	"github.com/link-foundation/anygram/go/telego"
	"github.com/link-foundation/anygram/go/tgbotapi"
	tg "github.com/mr-linch/go-tg"
	mm "github.com/mymmrac/telego"
	ta "github.com/mymmrac/telego/telegoapi"
)

const samples = 20

type fixture struct {
	wire  []json.RawMessage
	calls int
}

func (f *fixture) RoundTrip(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	_, err := io.Copy(io.Discard, req.Body)
	check(err)
	f.calls++
	if f.calls > samples+4 || !strings.HasSuffix(req.URL.Path, "/getMe") {
		panic("unexpected request")
	}
	row, status := 3, 200
	switch f.calls {
	case samples + 2:
		row, status = 1, 429
	case samples + 4:
		status = 502 // valid success body with an inconsistent HTTP status
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(f.wire[row]))}, nil
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}

type call func(context.Context) (int64, error)

func typed[T any](get func(context.Context) (T, error), id func(T) int64) call {
	return func(ctx context.Context) (int64, error) {
		me, err := get(ctx)
		if err != nil {
			return 0, err
		}
		return id(me), nil
	}
}

func open(name, mode string, transport http.RoundTripper) call {
	token := "1:" + strings.Repeat("x", 35)
	client := &http.Client{Transport: transport, Timeout: 60 * time.Second}
	original := mode == "original"
	switch name {
	case "native":
		c, err := anygram.NewBot(token, transport)
		check(err)
		return typed(c.GetMe, func(raw json.RawMessage) int64 {
			var me struct{ ID int64 }
			check(json.Unmarshal(raw, &me))
			return me.ID
		})
	case "go-telegram":
		if original {
			c, err := bot.New(token, bot.WithSkipGetMe(), bot.WithHTTPClient(client.Timeout, client))
			check(err)
			return typed(c.GetMe, telegramID)
		}
		a, err := gotelegram.New(token, transport)
		check(err)
		return typed(a.GetMe, telegramID)
	case "gotgbot":
		id := func(me *paul.User) int64 { return me.Id }
		if original {
			c, err := paul.NewBot(token, &paul.BotOpts{DisableTokenCheck: true, BotClient: &paul.BaseBotClient{Client: *client}})
			check(err)
			return typed(func(ctx context.Context) (*paul.User, error) { return c.GetMeWithContext(ctx, nil) }, id)
		}
		a, err := gotgbot.New(token, transport)
		check(err)
		return typed(a.GetMe, id)
	case "go-tg":
		id := func(me tg.User) int64 { return int64(me.ID) }
		if original {
			c := tg.New(token, tg.WithClientDoer(client))
			return typed(func(ctx context.Context) (tg.User, error) { return c.GetMe().Do(ctx) }, id)
		}
		a, err := gotg.New(token, transport)
		check(err)
		return typed(a.GetMe, id)
	case "tgbotapi":
		id := func(me v5.User) int64 { return me.ID }
		if original {
			c := &v5.BotAPI{Token: token, Client: client}
			c.SetAPIEndpoint(v5.APIEndpoint)
			return typed(func(context.Context) (v5.User, error) { return c.GetMe() }, id)
		}
		a, err := tgbotapi.New(token, transport)
		check(err)
		return typed(a.GetMe, id)
	case "telego":
		id := func(me *mm.BotFullInfo) int64 { return me.ID }
		if original {
			c, err := mm.NewBot(token, mm.WithAPICaller(ta.HTTPCaller{Client: client}), mm.WithDiscardLogger())
			check(err)
			return typed(c.GetMe, id)
		}
		a, err := telego.New(token, transport)
		check(err)
		return typed(a.GetMe, id)
	}
	panic("unknown route")
}

func telegramID(me *models.BotFullInfo) int64 { return me.ID }

func measure(name, mode string) {
	raw, err := os.ReadFile("testdata/bot-wire.json")
	check(err)
	f := &fixture{}
	check(json.Unmarshal(raw, &f.wire))
	get := open(name, mode, f)
	ctx := context.Background()
	success := func() time.Duration {
		start := time.Now()
		id, err := get(ctx)
		elapsed := time.Since(start)
		check(err)
		if id != 1 {
			panic("wrong ID")
		}
		return elapsed
	}
	success()
	var times [samples]time.Duration
	for i := range times {
		times[i] = success()
	}
	slices.Sort(times[:])
	_, err = get(ctx)
	var failure *anygram.Error
	if err == nil || mode == "anygram" && (!errors.As(err, &failure) || failure.Code != 429 || failure.RetryAfterMs != 7000) {
		panic("unexpected flood result")
	}
	// No sleeping or automatic retry. The next request is independent.
	next := success()
	id, err := get(ctx)
	if f.calls != samples+4 || err == nil && id != 1 {
		panic("unexpected result or retry")
	}
	if mode == "anygram" && (!errors.As(err, &failure) || !failure.Ambiguous) {
		panic("unverified HTTP 502 response")
	}
	var usage syscall.Rusage
	check(syscall.Getrusage(syscall.RUSAGE_SELF, &usage))
	fmt.Println("  measurement", name, mode, times[9].Nanoseconds(), times[18].Nanoseconds(), usage.Maxrss, f.calls, next.Nanoseconds(), err == nil)
}

func main() {
	if len(os.Args) == 3 {
		measure(os.Args[1], os.Args[2])
		return
	}
	exe, err := os.Executable()
	check(err)
	fmt.Println("  comparison getMe synthetic-http", runtime.Version(), samples)
	fmt.Println("  fields backend mode p50Ns p95Ns peakKiB calls nextRequestNs accepted502")
	for _, name := range []string{"native", "go-telegram", "gotgbot", "go-tg", "telego", "tgbotapi"} {
		for _, mode := range []string{"original", "anygram"} {
			if name == "native" && mode == "original" {
				continue
			}
			command := exec.Command(exe, name, mode)
			command.Stdout, command.Stderr = os.Stdout, os.Stderr
			check(command.Run())
		}
	}
}
