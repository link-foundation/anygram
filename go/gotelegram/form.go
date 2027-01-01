package gotelegram

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"reflect"
	"strings"
)

// Check the SDK's encoded body without consuming the actual POST. Only
// restore explicit zero options, attachment filenames and equivalent JSON
// formatting. Reject unknown drops and additions before the network.
func (r *request) prepare(req *http.Request) *http.Request {
	name := req.URL.Path[strings.LastIndexByte(req.URL.Path, '/')+1:]
	if req.Method != http.MethodPost || !strings.EqualFold(name, r.method) {
		return nil
	}
	seen := map[string]bool{}
	changed := false
	if req.Body != http.NoBody && req.Body != nil {
		if req.GetBody == nil {
			return nil
		}
		copyReq := req.Clone(req.Context())
		body, err := req.GetBody()
		if err != nil {
			return nil
		}
		defer body.Close()
		copyReq.Body = body
		reader, err := copyReq.MultipartReader()
		if err != nil {
			return nil
		}
		for {
			part, err := reader.NextRawPart()
			if err == io.EOF {
				break
			}
			if err != nil || seen[part.FormName()] {
				return nil
			}
			field := part.FormName()
			seen[field] = true
			rewrite, ok := r.checkPart(field, part)
			if !ok {
				return nil
			}
			changed = changed || rewrite
		}
	}
	for name := range r.files {
		if !seen[name] {
			return nil
		}
	}
	for name := range r.fields {
		if !seen[name] {
			if !r.omitted[name] {
				return nil
			}
			changed = true
		}
	}
	if !changed {
		return req
	}
	return r.restoreForm(req)
}

func (r *request) checkPart(field string, part *multipart.Part) (bool, bool) {
	if file, ok := r.files[field]; ok {
		filename := part.FileName()
		if (filename != file.Filename && filename != field) || !equalBytes(part, file.Data) {
			return false, false
		}
		return filename != file.Filename, true
	}
	value, ok := r.fields[field]
	if part.FileName() != "" {
		return false, false
	}
	actual, err := io.ReadAll(part)
	if err != nil {
		return false, false
	}
	// v1.33.0 adds this field although the Bot API takes only chat_id.
	if !ok && r.method == "deleteChatStickerSet" && field == "sticker_set_name" && len(actual) == 0 {
		return true, true
	}
	// v1.33.0 encodes an absent optional chat_id as literal "null".
	// Telegram selects the default menu only when this field is omitted.
	if !ok && r.method == "getChatMenuButton" && field == "chat_id" && string(actual) == "null" {
		return true, true
	}
	if !ok || !sameField(value, string(actual)) {
		return false, false
	}
	return value != string(actual), true
}

// Own upload bytes until the HTTP transport releases the body, even if
// the caller cancels and reuses its slices before the socket closes.
func (r *request) restoreForm(req *http.Request) *http.Request {
	var headers bytes.Buffer
	writer := multipart.NewWriter(&headers)
	var readers []io.Reader
	var length int64
	for name, text := range r.fields {
		if writer.WriteField(name, text) != nil {
			return nil
		}
	}
	for name, file := range r.files {
		if _, err := writer.CreateFormFile(name, file.Filename); err != nil {
			return nil
		}
		readers = append(readers, bytes.NewReader(headers.Bytes()), bytes.NewReader(bytes.Clone(file.Data)))
		length += int64(headers.Len() + len(file.Data))
		headers = bytes.Buffer{}
	}
	if writer.Close() != nil {
		return nil
	}
	readers = append(readers, bytes.NewReader(headers.Bytes()))
	copyReq := req.Clone(req.Context())
	copyReq.Header.Set("Content-Type", writer.FormDataContentType())
	copyReq.Body = io.NopCloser(io.MultiReader(readers...))
	copyReq.GetBody = nil
	copyReq.ContentLength = length + int64(headers.Len())
	return copyReq
}

func equalBytes(reader io.Reader, want []byte) bool {
	var buf [8192]byte
	for len(want) > 0 {
		n := min(len(want), len(buf))
		if _, err := io.ReadFull(reader, buf[:n]); err != nil || !bytes.Equal(want[:n], buf[:n]) {
			return false
		}
		want = want[n:]
	}
	n, err := reader.Read(buf[:1])
	return n == 0 && err == io.EOF
}

func sameField(want, got string) bool {
	if want == got {
		return true
	}
	if len(want) == 0 || !strings.ContainsAny(want[:1], "[{") {
		return false
	}
	decode := func(text string) (any, bool) {
		var value any
		dec := json.NewDecoder(strings.NewReader(text))
		dec.UseNumber()
		returnValue := dec.Decode(&value) == nil && dec.Decode(new(any)) == io.EOF
		return value, returnValue
	}
	a, ok := decode(want)
	b, valid := decode(got)
	return ok && valid && reflect.DeepEqual(a, b)
}
