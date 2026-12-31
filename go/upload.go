package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"regexp"
)

// Upload is a top-level multipart file on a named call. For a nested media
// object pass "attach://field" inside the object and an Upload under field.
type Upload struct {
	Filename string
	Data     []byte
}

// Never accidentally serialize a nested upload as a JSON object.
func (Upload) MarshalJSON() ([]byte, error) { return nil, ErrInvalid }

var uploadField = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
var uploadName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$`)

func botPayload(ctx context.Context, params map[string]any, required []string) ([]byte, string, error) {
	fields := make(map[string]json.RawMessage)
	files := make(map[string]Upload)
	var used int64
	for key, value := range params {
		if file, ok := value.(Upload); ok {
			size := int64(len(file.Data))
			if !uploadName.MatchString(file.Filename) || size == 0 || len(files) >= 1000 || !FitsChunk(used, size, 64<<20) {
				return nil, "", ErrInvalid
			}
			used += size
			files[key] = file
		} else {
			raw, err := json.Marshal(value)
			if err != nil {
				return nil, "", ErrInvalid
			}
			fields[key] = raw
		}
	}
	for _, key := range required {
		if _, ok := files[key]; !ok && (fields[key] == nil || string(fields[key]) == "null") {
			return nil, "", ErrInvalid
		}
	}
	if len(files) == 0 {
		body, err := json.Marshal(fields)
		return body, "application/json", err
	}
	for key := range params {
		if !uploadField.MatchString(key) {
			return nil, "", ErrInvalid
		}
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, raw := range fields {
		if string(raw) == "null" {
			continue
		}
		text := string(raw)
		if raw[0] == '"' && json.Unmarshal(raw, &text) != nil {
			return nil, "", ErrInvalid
		}
		if writer.WriteField(key, text) != nil {
			return nil, "", ErrInvalid
		}
	}
	for key, file := range files {
		if err := ctx.Err(); err != nil {
			return nil, "", err
		}
		part, err := writer.CreateFormFile(key, file.Filename)
		if err != nil {
			return nil, "", ErrInvalid
		}
		if _, err = part.Write(file.Data); err != nil {
			return nil, "", ErrInvalid
		}
	}
	if writer.Close() != nil {
		return nil, "", ErrInvalid
	}
	return body.Bytes(), writer.FormDataContentType(), nil
}
