package anygram

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"unicode"
)

func fileInfo(data json.RawMessage, limit int64) (string, int64, error) {
	var info struct {
		Path string          `json:"file_path"`
		Size json.RawMessage `json:"file_size"`
	}
	if json.Unmarshal(data, &info) != nil || strings.ContainsAny(info.Path, "\\?#%:") ||
		strings.IndexFunc(info.Path, unicode.IsControl) != -1 {
		return "", 0, ErrInvalid
	}
	for _, part := range strings.Split(info.Path, "/") {
		if part == "" || part == "." || part == ".." {
			return "", 0, ErrInvalid
		}
	}
	size := int64(-1)
	if info.Size != nil && (json.Unmarshal(info.Size, &size) != nil || size < 0 || size > limit) {
		return "", 0, ErrInvalid
	}
	return info.Path, size, nil
}

// DownloadTo writes one chunk at a time. The caller must discard partial
// output on any error and provide a writer that returns on cancellation.
func (c *Client) DownloadTo(ctx context.Context, id string, dst io.Writer, limit int64) (int64, error) {
	if id == "" || dst == nil || limit < 0 || limit >= 1<<53 {
		return 0, ErrInvalid
	}
	request, release, err := c.begin(ctx)
	if err != nil {
		return 0, err
	}
	defer release()
	data, err := c.call(request, "getFile", map[string]string{"file_id": id})
	if err != nil {
		return 0, err
	}
	path, size, err := fileInfo(data, limit)
	if err != nil {
		return 0, &Error{Stage: "response"}
	}
	req, err := http.NewRequestWithContext(request, http.MethodGet, "https://api.telegram.org/file/bot"+c.token+"/"+path, nil)
	if err != nil {
		return 0, ErrInvalid
	}
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := c.http.Do(req)
	if err != nil {
		if request.Err() != nil {
			return 0, request.Err()
		}
		return 0, &Error{Stage: "transport"}
	}
	defer resp.Body.Close()
	encoding := resp.Header.Get("Content-Encoding")
	if resp.StatusCode != 200 || (encoding != "" && encoding != "identity") {
		return 0, &Error{Stage: "response"}
	}
	if resp.ContentLength >= 0 {
		if resp.ContentLength > limit || (size >= 0 && size != resp.ContentLength) {
			return 0, &Error{Stage: "response"}
		}
		size = resp.ContentLength
	}
	if size >= 0 {
		limit = size
	}
	return transfer(request, resp.Body, dst, limit, size)
}

func transfer(ctx context.Context, src io.Reader, dst io.Writer, limit, size int64) (int64, error) {
	buf := make([]byte, 65536)
	var received int64
	for {
		if err := ctx.Err(); err != nil {
			return received, err
		}
		n, err := src.Read(buf)
		if ctx.Err() != nil {
			return received, ctx.Err()
		}
		if !FitsChunk(received, int64(n), limit) {
			return received, &Error{Stage: "response"}
		}
		if n > 0 {
			written, failure := dst.Write(buf[:n])
			received += int64(written)
			if failure != nil {
				return received, failure
			}
			if written != n {
				return received, io.ErrShortWrite
			}
			if ctx.Err() != nil {
				return received, ctx.Err()
			}
		}
		if err == io.EOF {
			if size >= 0 && received != size {
				return received, &Error{Stage: "response"}
			}
			return received, nil
		}
		if err != nil || n == 0 {
			return received, &Error{Stage: "transport"}
		}
	}
}
