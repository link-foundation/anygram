package anygram_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/gotelegram"
	"github.com/link-foundation/anygram/go/gotg"
	"github.com/link-foundation/anygram/go/gotgbot"
	"github.com/link-foundation/anygram/go/internal/sdktest"
	"github.com/link-foundation/anygram/go/telego"
	"github.com/link-foundation/anygram/go/tgbotapi"
)

type backend string

const native backend = "native"

func (b backend) token() string {
	if b == "telego" {
		return sdktest.LongToken()
	}
	return "1:fixture"
}

func (b backend) methods(t *testing.T, transport sdktest.Transport) (anygram.Methods, func()) {
	t.Helper()
	if b == "go-telegram" {
		methods, err := gotelegram.NewMethods(b.token(), transport)
		if err != nil {
			t.Fatal(err)
		}
		return methods, func() {}
	}
	if b == native {
		client, err := anygram.NewBot("1:fixture", transport)
		if err != nil {
			t.Fatal(err)
		}
		return client.Methods(), client.Close
	}
	if b == "telego" {
		client, err := telego.New(b.token(), transport)
		if err != nil {
			t.Fatal(err)
		}
		return client.Methods(), func() {}
	}
	if b == "tgbotapi" {
		client, err := tgbotapi.New(b.token(), transport)
		if err != nil {
			t.Fatal(err)
		}
		return client.Methods(), func() {}
	}
	if b == "go-tg" {
		client, err := gotg.New("1:fixture", transport)
		if err != nil {
			t.Fatal(err)
		}
		return client.Methods(), func() {}
	}
	if b != "gotgbot" {
		t.Fatal(b)
	}
	client, err := gotgbot.New(b.token(), transport)
	if err != nil {
		t.Fatal(err)
	}
	return client.Methods(), func() {}
}

func TestMethods(t *testing.T) {
	for _, b := range []backend{native, "gotgbot", "go-tg", "telego", "tgbotapi"} {
		t.Run(string(b), b.checkMethods)
	}
}

func (b backend) checkMethods(t *testing.T) {
	fixture, err := os.ReadFile("testdata/bot-methods.lino")
	if err != nil {
		t.Fatal(err)
	}
	rows := strings.Split(strings.TrimSpace(string(fixture)), "\n")[1:]
	if len(rows) != 194 {
		t.Fatal(len(rows))
	}
	mutations := sdktest.Mutations(t, "testdata/mutations.json")
	replies := map[string]string{"1": "true", "2": "0", "3": `"value"`, "4": `{"id":1,"is_bot":true,"chat":{"id":1},"message_id":7,"text":"🙂","opaque":9007199254740993}`, "5": `[{}]`, "6": "true"}
	for _, line := range rows {
		fields := strings.Fields(line)
		name := fields[0]
		params := map[string]any{"extension": false}
		for _, key := range fields[2:] {
			params[key] = "🙂"
		}
		if fields[1] == "6" {
			params["inline_message_id"] = "a"
		}
		if fields[1] == "7" {
			params["chat_id"] = "1"
		}
		response := replies[fields[1]]
		if fields[1] == "7" || name == "editMessageChecklist" {
			response = replies["4"]
			if name == "sendChecklist" || name == "editMessageChecklist" {
				response = strings.Replace(response, "{", `{"business_connection_id":"🙂",`, 1)
			}
		}
		if name == "editMessageChecklist" {
			params["chat_id"] = "1"
			params["message_id"] = float64(7)
		}
		switch name {
		case "getChat":
			params["chat_id"] = "1"
		case "getChatMember":
			params["user_id"] = float64(1)
			response = `{"status":"member","user":{"id":1}}`
		case "getBusinessConnection":
			response = `{"id":"🙂"}`
		case "getFile":
			response = `{"file_id":"🙂","file_unique_id":"u"}`
		case "copyMessage", "forwardMessage":
			params["message_id"] = float64(4)
		case "copyMessages", "forwardMessages":
			params["message_ids"] = []any{float64(4)}
			response = `[{"message_id":9}]`
		}
		if name == "sendMediaGroup" {
			params["chat_id"] = "1"
			params["media"] = []any{map[string]any{"type": "photo", "media": "a"}, map[string]any{"type": "photo", "media": "b"}}
			response = `[{"chat":{"id":1},"message_id":1,"media_group_id":"g"},{"chat":{"id":1},"message_id":2,"media_group_id":"g"}]`
		}
		response = sdktest.Response(t, mutations, name, params, response)
		calls := 0
		methods, closeClient := b.methods(t, func(req *http.Request) (*http.Response, error) {
			calls++
			defer req.Body.Close()
			if req.Method != "POST" || req.URL.Path != "/bot"+b.token()+"/"+name {
				t.Fatal(name)
			}
			if b == native {
				var body map[string]any
				if json.NewDecoder(req.Body).Decode(&body) != nil || !reflect.DeepEqual(body, params) {
					t.Fatal(name, body)
				}
			} else {
				defer sdktest.ParseFields(t, req)()
				if len(req.PostForm) != len(params) || req.FormValue("extension") != "false" {
					t.Fatal(name)
				}
				for _, key := range fields[2:] {
					want, ok := params[key].(string)
					if !ok {
						raw, _ := json.Marshal(params[key])
						want = string(raw)
					}
					if req.FormValue(key) != want {
						t.Fatal(name, key)
					}
				}
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":` + response + "}"))}, nil
		})
		op := reflect.ValueOf(methods).MethodByName(strings.ToUpper(name[:1]) + name[1:])
		invoke := func() (string, error) {
			out := op.Call([]reflect.Value{reflect.ValueOf(context.Background()), reflect.ValueOf(params)})
			failure, _ := out[1].Interface().(error)
			return string(out[0].Bytes()), failure
		}
		for _, key := range fields[2:] {
			original := params[key]
			delete(params, key)
			if _, err := invoke(); !errors.Is(err, anygram.ErrInvalid) {
				t.Fatal(name, key)
			}
			params[key] = (*string)(nil)
			if _, err := invoke(); !errors.Is(err, anygram.ErrInvalid) {
				t.Fatal(name, key)
			}
			params[key] = original
		}
		if result, err := invoke(); err != nil || result != response || calls != 1 {
			t.Fatal(name, result, err, calls)
		}
		response = "false"
		_, err := invoke()
		var failure *anygram.Error
		if !errors.As(err, &failure) || failure.Reason(true) != "uncertain" || calls != 2 {
			t.Fatal(name, err, calls)
		}
		closeClient()
	}
}

func TestNamedIdentity(t *testing.T) {
	data, err := os.ReadFile("testdata/bot-wire.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows []json.RawMessage
	if err = json.Unmarshal(data, &rows); err != nil {
		t.Fatal(err)
	}
	for _, b := range []backend{native, "go-telegram", "gotgbot", "go-tg", "telego", "tgbotapi"} {
		t.Run(string(b), func(t *testing.T) {
			var response json.RawMessage
			methods, closeClient := b.methods(t, func(req *http.Request) (*http.Response, error) {
				defer req.Body.Close()
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(response)))}, nil
			})
			defer closeClient()
			for _, response = range append(rows[5:], json.RawMessage(`{"ok":true,"result":{"ID":1,"IS_BOT":true}}`)) {
				var failure *anygram.Error
				if _, err := methods.GetMe(context.Background(), nil); !errors.As(err, &failure) || failure.Reason(false) != "invalid-response" {
					t.Errorf("invalid identity accepted or misclassified: %v", err)
				}
			}
		})
	}
}

func TestNamedSend(t *testing.T) {
	data, err := os.ReadFile("testdata/send.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows [][]json.RawMessage
	if err := json.Unmarshal(data, &rows); err != nil || len(rows) != 15 {
		t.Fatal(err, len(rows))
	}
	for _, b := range []backend{native, "go-telegram", "gotgbot", "go-tg", "telego", "tgbotapi"} {
		t.Run(string(b), func(t *testing.T) {
			var response string
			methods, closeClient := b.methods(t, func(req *http.Request) (*http.Response, error) {
				defer req.Body.Close()
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
			})
			defer closeClient()
			if _, err := methods.SendMessage(context.Background(), map[string]any{"text": "a"}); !errors.Is(err, anygram.ErrInvalid) {
				t.Fatal(err)
			}
			for index, row := range rows {
				var params map[string]any
				if err := json.Unmarshal(row[0], &params); err != nil {
					t.Fatal(err)
				}
				response = `{"ok":true,"result":` + string(row[1]) + "}"
				result, err := methods.SendMessage(context.Background(), params)
				var failure *anygram.Error
				if string(row[2]) == "true" {
					if err != nil || len(result) == 0 {
						t.Errorf("case %d: %v", index, err)
					}
				} else if !errors.As(err, &failure) || failure.Reason(true) != "uncertain" {
					t.Errorf("case %d should be uncertain: %v", index, err)
				}
			}
		})
	}
}

func TestNamedEdit(t *testing.T) {
	data, err := os.ReadFile("testdata/edit.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases [][]json.RawMessage
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) != 22 {
		t.Fatal(err, len(cases))
	}
	data, err = os.ReadFile("testdata/outgoing.json")
	var outgoing [][]json.RawMessage
	if err != nil || json.Unmarshal(data, &outgoing) != nil || len(outgoing) != 74 {
		t.Fatal(err, len(outgoing))
	}
	cases = append(cases, outgoing...)
	data, err = os.ReadFile("testdata/lookup.json")
	var lookups [][]json.RawMessage
	if err != nil || json.Unmarshal(data, &lookups) != nil || len(lookups) != 19 {
		t.Fatal(err, len(lookups))
	}
	cases = append(cases, lookups...)
	cases = append(cases, sdktest.Mutations(t, "testdata/mutations.json")...)
	for _, b := range []backend{native, "go-telegram", "gotgbot", "go-tg", "telego", "tgbotapi"} {
		t.Run(string(b), func(t *testing.T) {
			var response string
			calls := 0
			methods, closeClient := b.methods(t, func(req *http.Request) (*http.Response, error) {
				defer req.Body.Close()
				calls++
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
			})
			defer closeClient()
			for index, row := range cases {
				var name, status string
				var params map[string]any
				if json.Unmarshal(row[0], &name) != nil || json.Unmarshal(row[1], &params) != nil || json.Unmarshal(row[3], &status) != nil {
					t.Fatal(index)
				}
				response = `{"ok":true,"result":` + string(row[2]) + "}"
				calls = 0
				op := reflect.ValueOf(methods).MethodByName(strings.ToUpper(name[:1]) + name[1:])
				out := op.Call([]reflect.Value{reflect.ValueOf(context.Background()), reflect.ValueOf(params)})
				failure, _ := out[1].Interface().(error)
				var provider *anygram.Error
				if status == "invalid" {
					if calls != 0 || !errors.Is(failure, anygram.ErrInvalid) {
						t.Errorf("case %d: %d calls, %v", index, calls, failure)
					}
				} else if calls != 1 || (status == "ok" && failure != nil) || (status == "uncertain" && (!errors.As(failure, &provider) || provider.Reason(true) != "uncertain")) {
					t.Errorf("case %d: %d calls, %v", index, calls, failure)
				}
			}
		})
	}
}
