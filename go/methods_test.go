package anygram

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
)

func TestMethods(t *testing.T) {
	fixture, err := os.ReadFile("testdata/bot-methods.lino")
	if err != nil {
		t.Fatal(err)
	}
	rows := strings.Split(strings.TrimSpace(string(fixture)), "\n")[1:]
	if len(rows) != 194 {
		t.Fatal(len(rows))
	}
	replies := map[string]string{"1": "true", "2": "0", "3": `"value"`, "4": `{"opaque":9007199254740993}`, "5": `[{}]`, "6": "true"}
	for _, line := range rows {
		fields := strings.Fields(line)
		name := fields[0]
		params := map[string]any{"extension": false}
		for _, key := range fields[2:] {
			params[key] = "🙂"
		}
		response := replies[fields[1]]
		calls := 0
		client, err := NewBot("1:fixture", responder(func(req *http.Request) (*http.Response, error) {
			calls++
			var body map[string]any
			if req.Method != "POST" || req.URL.Path != "/bot1:fixture/"+name || json.NewDecoder(req.Body).Decode(&body) != nil || !reflect.DeepEqual(body, params) {
				t.Fatal(name, body)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":` + response + "}"))}, nil
		}))
		if err != nil {
			t.Fatal(err)
		}
		op := reflect.ValueOf(client.Methods()).MethodByName(strings.ToUpper(name[:1]) + name[1:])
		invoke := func() (string, error) {
			out := op.Call([]reflect.Value{reflect.ValueOf(context.Background()), reflect.ValueOf(params)})
			failure, _ := out[1].Interface().(error)
			return string(out[0].Bytes()), failure
		}
		for _, key := range fields[2:] {
			delete(params, key)
			if _, err := invoke(); !errors.Is(err, ErrInvalid) {
				t.Fatal(name, key)
			}
			params[key] = (*string)(nil)
			if _, err := invoke(); !errors.Is(err, ErrInvalid) {
				t.Fatal(name, key)
			}
			params[key] = "🙂"
		}
		if result, err := invoke(); err != nil || result != response || calls != 1 {
			t.Fatal(name, result, err, calls)
		}
		response = "false"
		_, err = invoke()
		var failure *Error
		if !errors.As(err, &failure) || failure.Reason(true) != "uncertain" || calls != 2 {
			t.Fatal(name, err, calls)
		}
		client.Close()
	}
	for _, raw := range []string{`[{},null]`, `1.2`, `9223372036854775808`, `null`} {
		if resultKind(json.RawMessage(raw)) != 0 {
			t.Fatal(raw)
		}
	}
}
