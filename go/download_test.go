package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"testing"
)

type writer func([]byte) (int, error)

func (f writer) Write(p []byte) (int, error) { return f(p) }

type fileBody struct {
	io.Reader
	closed bool
}

func (b *fileBody) Close() error { b.closed = true; return nil }

func TestDownload(t *testing.T) {
	data, err := os.ReadFile("testdata/download.json")
	var test struct {
		Info        json.RawMessage
		First, Last []byte
		Invalid     []string
	}
	if err != nil || json.Unmarshal(data, &test) != nil {
		t.Fatal("invalid fixture")
	}
	for _, path := range test.Invalid {
		info, _ := json.Marshal(map[string]string{"file_path": path})
		if _, _, err := fileInfo(info, 4); err == nil {
			t.Fatal(path)
		}
	}
	var mode string
	var body *fileBody
	client, err := NewBot("1:fixture", responder(func(req *http.Request) (*http.Response, error) {
		if req.Method == "POST" && req.URL.Path == "/bot1:fixture/getFile" {
			data, err := io.ReadAll(req.Body)
			if err != nil || string(data) != `{"file_id":"x"}` {
				t.Fatal("wrong file")
			}
			info := test.Info
			if mode == "overflow" {
				info = []byte(`{"ok":true,"result":{"file_path":"documents/f.bin"}}`)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(info))}, nil
		}
		if req.Method != "GET" || req.URL.Path != "/file/bot1:fixture/documents/f.bin" || mode == "oversize" {
			t.Fatal("unexpected request")
		}
		parts := []io.Reader{bytes.NewReader(test.First)}
		if mode != "short" {
			parts = append(parts, bytes.NewReader(test.Last))
		}
		body = &fileBody{Reader: io.MultiReader(parts...)}
		return &http.Response{StatusCode: 200, Body: body, ContentLength: -1}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	for _, mode = range []string{"cancel", "complete", "short", "overflow", "oversize", "sink"} {
		body = nil
		ctx, cancel := context.WithCancel(context.Background())
		var output bytes.Buffer
		limit := int64(4)
		if mode == "overflow" || mode == "oversize" {
			limit = 3
		}
		n, err := client.DownloadTo(ctx, "x", writer(func(chunk []byte) (int, error) {
			if mode == "sink" {
				return 0, nil
			}
			if mode == "cancel" {
				cancel()
			}
			return output.Write(chunk)
		}), limit)
		cancel()
		if (mode != "oversize" && (body == nil || !body.closed)) || (err == nil) != (mode == "complete") || n > limit {
			t.Fatal(mode, n, err)
		}
		switch mode {
		case "cancel":
			if !errors.Is(err, context.Canceled) || !bytes.Equal(output.Bytes(), test.First) {
				t.Fatal(mode, n, err)
			}
		case "complete":
			if n != 4 || !bytes.Equal(output.Bytes(), []byte{0, 255, 128, 7}) {
				t.Fatal(mode, n, err)
			}
		case "sink":
			if !errors.Is(err, io.ErrShortWrite) {
				t.Fatal(mode, n, err)
			}
		}
	}
}
