package anygram

import (
	"encoding/base64"
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	lino "github.com/link-foundation/links-notation/go"
)

// RecordObject preserves insertion order, including definitions before uses.
// Arrays use the same explicit list, integer, byte and reference tags as JSON.
type RecordObject []RecordField
type RecordField struct {
	Key   string
	Value any
}

func RecordBytes(data []byte) []any { return []any{"bytes", base64.StdEncoding.EncodeToString(data)} }

var decimalTag = regexp.MustCompile("^(0|-?[1-9][0-9]{0,127})$")
var compactAlphabet = regexp.MustCompile("^[a-zA-Z0-9_+/:=() .{}~-]+$")

func checkRecord(text, format string) bool {
	if !ValidRecordSize(int64(len(text))) || !utf8.ValidString(text) || (format != "json" && (format != "lino" || !compactAlphabet.MatchString(text))) {
		return false
	}
	quoted, escape := false, false
	depth, nodes := 0, 0
	for _, r := range text {
		switch {
		case escape:
			escape = false
		case quoted && r == '\\':
			escape = true
		case r == '"':
			quoted = !quoted
		case quoted:
			continue
		case strings.ContainsRune("[{(", r):
			depth++
			nodes++
		case strings.ContainsRune("]})", r):
			depth--
		}
		if !ValidRecordShape(int64(depth), int64(nodes)) {
			return false
		}
	}
	return depth == 0 && !quoted
}

func readJSON(d *json.Decoder) (any, error) {
	t, err := d.Token()
	if err != nil {
		return nil, ErrInvalid
	}
	switch t {
	case json.Delim('{'):
		var result RecordObject
		for d.More() {
			k, e := d.Token()
			key, ok := k.(string)
			if !ok || e != nil {
				return nil, ErrInvalid
			}
			val, e := readJSON(d)
			if e != nil {
				return nil, ErrInvalid
			}
			result = append(result, RecordField{key, val})
		}
		_, err = d.Token()
		return result, err
	case json.Delim('['):
		var result []any
		for d.More() {
			v, e := readJSON(d)
			if e != nil {
				return nil, ErrInvalid
			}
			result = append(result, v)
		}
		_, err = d.Token()
		return result, err
	}
	return t, nil
}

func atom(x *lino.Link) string {
	if x.ID != nil {
		return *x.ID
	}
	return ""
}

func readCompact(x *lino.Link) (any, error) {
	if len(x.Values) == 0 {
		return []any{"ref", atom(x)}, nil
	}
	kind, args := atom(x.Values[0]), x.Values[1:]
	var value any
	switch kind {
	case "object":
		var fields RecordObject
		for _, pair := range args {
			if len(pair.Values) != 2 {
				return nil, ErrInvalid
			}
			k, e := readCompact(pair.Values[0])
			key, ok := k.(string)
			if e != nil || !ok {
				return nil, ErrInvalid
			}
			v, e := readCompact(pair.Values[1])
			if e != nil {
				return nil, e
			}
			fields = append(fields, RecordField{key, v})
		}
		value = fields
	case "array":
		var items []any
		for _, child := range args {
			v, err := readCompact(child)
			if err != nil {
				return nil, err
			}
			items = append(items, v)
		}
		value = items
	case "undefined":
		return []any{"undefined"}, nil
	case "null":
		return nil, nil
	default:
		if len(args) != 1 {
			return nil, ErrInvalid
		}
		s := atom(args[0])
		switch kind {
		case "str":
			raw, err := base64.StdEncoding.Strict().DecodeString(s)
			if err != nil || !utf8.Valid(raw) {
				return nil, ErrInvalid
			}
			return string(raw), nil
		case "bool":
			return s == "true", nil
		case "int", "float":
			return json.Number(s), nil
		default:
			return nil, ErrInvalid
		}
	}
	if x.ID != nil {
		return []any{"define", *x.ID, value}, nil
	}
	return value, nil
}

type identity struct {
	kind string
	used bool
}
type recordGraph map[string]*identity

func fieldOrder(key string) uint64 {
	if n, e := strconv.ParseUint(key, 10, 32); e == nil && strconv.FormatUint(n, 10) == key {
		return n
	}
	return math.MaxUint32
}

func (g recordGraph) validate(v any, depth int) (string, error) {
	if !ValidRecordDepth(int64(depth)) {
		return "", ErrInvalid
	}
	switch x := v.(type) {
	case RecordObject:
		keys := make(map[string]bool)
		var last uint64
		for _, field := range x {
			k := field.Key
			order := fieldOrder(k)
			if keys[k] || k == "__proto__" || !utf8.ValidString(k) || order < last {
				return "", ErrInvalid
			}
			last = order
			keys[k] = true
			if _, err := g.validate(field.Value, depth+1); err != nil {
				return "", err
			}
		}
		return "object", nil
	case []any:
		if len(x) == 0 {
			return "", ErrInvalid
		}
		tag, ok := x[0].(string)
		if !ok {
			return "", ErrInvalid
		}
		return g.validateTag(tag, x[1:], depth)
	case string:
		if !utf8.ValidString(x) {
			return "", ErrInvalid
		}
		return "str", nil
	case nil, bool:
		return "scalar", nil
	case int, int64, float64, json.Number:
		raw, err := json.Marshal(x)
		n, e := strconv.ParseFloat(string(raw), 64)
		canonical, _ := json.Marshal(n)
		if err != nil || e != nil || math.Abs(n) >= 1<<53 || (n == 0 && math.Signbit(n)) || string(canonical) != string(raw) {
			return "", ErrInvalid
		}
		return "number", nil
	}
	return "", ErrInvalid
}

func (g recordGraph) validateTag(tag string, args []any, depth int) (string, error) {
	if tag == "undefined" && len(args) == 0 {
		return tag, nil
	}
	if len(args) == 0 {
		return "", ErrInvalid
	}
	s, isText := args[0].(string)
	switch tag {
	case "define":
		if len(args) != 2 || s != "obj_"+strconv.Itoa(len(g)) {
			return "", ErrInvalid
		}
		kind := "object"
		switch body := args[1].(type) {
		case RecordObject:
		case []any:
			if len(body) == 0 {
				return "", ErrInvalid
			}
			kind, _ = body[0].(string)
			if kind != "list" && kind != "bytes" && kind != "file" {
				return "", ErrInvalid
			}
		default:
			return "", ErrInvalid
		}
		g[s] = &identity{kind: kind}
		return g.validate(args[1], depth)
	case "ref":
		if len(args) != 1 || g[s] == nil {
			return "", ErrInvalid
		}
		g[s].used = true
		return g[s].kind, nil
	case "file":
		if len(args) != 3 {
			return "", ErrInvalid
		}
		kind, err := g.validate(args[0], depth+1)
		if err != nil || kind != "bytes" {
			return "", ErrInvalid
		}
		for _, field := range args[1:] {
			kind, err = g.validate(field, depth+1)
			if err != nil || (kind != "str" && kind != "undefined") {
				return "", ErrInvalid
			}
		}
		return tag, nil
	case "list":
		items, ok := args[0].([]any)
		if !ok || len(args) != 1 {
			return "", ErrInvalid
		}
		for _, item := range items {
			if _, err := g.validate(item, depth+1); err != nil {
				return "", err
			}
		}
		return tag, nil
	case "bytes":
		if raw, err := base64.StdEncoding.Strict().DecodeString(s); len(args) == 1 && isText && err == nil && base64.StdEncoding.EncodeToString(raw) == s {
			return tag, nil
		}
	case "integer":
		if len(args) == 1 && decimalTag.MatchString(s) {
			return tag, nil
		}
	}
	return "", ErrInvalid
}

// JSON.stringify leaves angle brackets and Unicode line separators literal.
// Split before quoting so a literal backslash-u sequence stays escaped.
func quoteRecord(s string) string {
	var out strings.Builder
	out.WriteByte('"')
	start := 0
	for i, r := range s {
		if r == '<' || r == '>' || r == '&' || r == '\u2028' || r == '\u2029' {
			raw, _ := json.Marshal(s[start:i])
			out.Write(raw[1 : len(raw)-1])
			out.WriteRune(r)
			start = i + utf8.RuneLen(r)
		}
	}
	raw, _ := json.Marshal(s[start:])
	out.Write(raw[1:])
	return out.String()
}

func renderRecord(v any, compact, members bool) string {
	switch x := v.(type) {
	case RecordObject:
		fields := make([]string, len(x))
		for i, field := range x {
			val := renderRecord(field.Value, compact, false)
			key := renderRecord(field.Key, compact, false)
			if compact {
				fields[i] = " (" + key + " " + val + ")"
			} else {
				fields[i] = key + ":" + val
			}
		}
		if compact {
			return "(object" + strings.Join(fields, "") + ")"
		}
		return "{" + strings.Join(fields, ",") + "}"
	case []any:
		if compact && !members {
			switch x[0] {
			case "define":
				return "(" + x[1].(string) + ": " + renderRecord(x[2], true, false)[1:]
			case "ref":
				return x[1].(string)
			case "undefined":
				return "(undefined)"
			}
		}
		items := make([]string, len(x))
		for i, val := range x {
			items[i] = renderRecord(val, compact, !members && i == 1 && x[0] == "list")
			if compact {
				items[i] = " " + items[i]
			}
		}
		if compact {
			return "(array" + strings.Join(items, "") + ")"
		}
		return "[" + strings.Join(items, ",") + "]"
	case string:
		if !compact {
			return quoteRecord(x)
		}
		if x == "" {
			return "(str ~1{})"
		}
		return "(str " + base64.StdEncoding.EncodeToString([]byte(x)) + ")"
	}
	raw, _ := json.Marshal(v)
	s := string(raw)
	if !compact {
		return s
	}
	if v == nil {
		return "(null)"
	}
	if _, ok := v.(bool); ok {
		return "(bool " + s + ")"
	}
	if strings.ContainsAny(s, ".e") {
		return "(float " + s + ")"
	}
	return "(int " + s + ")"
}

// EncodeRecord emits one typed graph in "lino" or "json" format.
func EncodeRecord(v any, format string) (string, error) {
	g := make(recordGraph)
	if _, err := g.validate(v, 0); err != nil {
		return "", err
	}
	for _, entry := range g {
		if !entry.used {
			return "", ErrInvalid
		}
	}
	text := renderRecord(v, format == "lino", false)
	if !checkRecord(text, format) {
		return "", ErrInvalid
	}
	return text, nil
}

// DecodeRecord rejects non-canonical syntax, ambiguous keys, and dangling IDs.
func DecodeRecord(text, format string) (any, error) {
	if !checkRecord(text, format) {
		return nil, ErrInvalid
	}
	var value any
	var err error
	if format == "json" {
		d := json.NewDecoder(strings.NewReader(text))
		d.UseNumber()
		value, err = readJSON(d)
	} else {
		roots, e := lino.Parse(text)
		if e != nil || len(roots) != 1 {
			return nil, ErrInvalid
		}
		value, err = readCompact(roots[0])
	}
	if err != nil {
		return nil, ErrInvalid
	}
	encoded, e := EncodeRecord(value, format)
	if e != nil || encoded != text {
		return nil, ErrInvalid
	}
	return value, nil
}
