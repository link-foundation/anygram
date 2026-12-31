package anygram_test

import (
	"bytes"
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
)

func TestUploads(t *testing.T) {
	for _, b := range []backend{native, "go-telegram", "gotgbot", "go-tg", "telego", "tgbotapi"} {
		t.Run(string(b), b.checkUploads)
	}
}
func (route backend) checkUploads(t *testing.T) {
	b, err := os.ReadFile("testdata/upload.json")
	var rows [][]any
	if err != nil || json.Unmarshal(b, &rows) != nil || len(rows) != 3 {
		t.Fatal("upload fixture", err)
	}
	data := []byte{0, 255, 13, 10}
	for _, row := range rows {
		name, params, key, filename := row[0].(string), row[1].(map[string]any), row[2].(string), row[3].(string)
		result, _ := json.Marshal(row[4])
		calls := 0
		methods, closeClient := route.methods(t, func(req *http.Request) (*http.Response, error) {
			calls++
			defer req.Body.Close()
			if req.URL.Path != "/bot"+route.token()+"/"+name || req.ParseMultipartForm(8192) != nil {
				t.Fatal(name)
			}
			defer req.MultipartForm.RemoveAll()
			file, header, err := req.FormFile(key)
			if err != nil {
				t.Fatal(err)
			}
			defer file.Close()
			actual, err := io.ReadAll(file)
			if err != nil || !bytes.Equal(actual, data) || header.Filename != filename {
				t.Fatal(name, actual, err)
			}
			for field, value := range params {
				if field == key {
					continue
				}
				text, ok := value.(string)
				if !ok {
					raw, _ := json.Marshal(value)
					text = string(raw)
				}
				if req.FormValue(field) != text {
					t.Fatal(name, field, req.FormValue(field), text)
				}
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":` + string(result) + "}"))}, nil
		})
		method := reflect.ValueOf(methods).MethodByName(strings.ToUpper(name[:1]) + name[1:])
		invoke := func(file anygram.Upload) error {
			params[key] = file
			out := method.Call([]reflect.Value{reflect.ValueOf(context.Background()), reflect.ValueOf(params)})
			err, _ := out[1].Interface().(error)
			return err
		}
		for _, bad := range []anygram.Upload{{"a\r\nb", data}, {filename, nil}} {
			if !errors.Is(invoke(bad), anygram.ErrInvalid) {
				t.Fatal(name)
			}
		}
		if err := invoke(anygram.Upload{filename, data}); err != nil || calls != 1 {
			t.Fatal(name, err, calls)
		}
		closeClient()
	}
}
