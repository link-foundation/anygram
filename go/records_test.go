package anygram

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestRecordGraph(t *testing.T) {
	fixtures := map[string]string{}
	for format, name := range map[string]string{"lino": "record.lino", "json": "record.jsonl"} {
		raw, err := os.ReadFile("testdata/" + name)
		if err != nil {
			t.Fatal(err)
		}
		fixtures[format] = strings.TrimSuffix(string(raw), "\n")
	}
	for format, text := range fixtures {
		graph, err := DecodeRecord(text, format)
		if err != nil {
			t.Fatalf("%s: %v", format, err)
		}
		fields := graph.([]any)[2].(RecordObject)
		peer := fields[0].Value.([]any)[2].(RecordObject)
		if !reflect.DeepEqual(fields[3].Value, []any{"ref", "obj_0"}) || !reflect.DeepEqual(peer[2].Value, RecordBytes([]byte{0, 255})) || !reflect.DeepEqual(peer[1].Value, []any{"integer", "9007199254740993"}) {
			t.Fatal("lost identity or scalar")
		}
		for target, want := range fixtures {
			got, err := EncodeRecord(graph, target)
			if err != nil || got != want {
				t.Fatalf("%s to %s failed", format, target)
			}
		}
	}
}
func TestRecordInvalid(t *testing.T) {
	for format, inputs := range map[string][]string{
		"lino": {"{}", "(obj_0: object)", "(str /w==)", "(int 9007199254740993)", "(object ((str YQ==) obj_1))", "(object ((str YQ==) (null)) ((str YQ==) (null)))"},
		"json": {`["ref","obj_0"]`, `["define","obj_0",{}]`, `["integer","01"]`, `["bytes","?"]`, `{"a":1,"a":2}`, `["list",null]`, "9007199254740993", "(null)"},
	} {
		for _, s := range inputs {
			if _, err := DecodeRecord(s, format); err != ErrInvalid {
				t.Errorf("accepted %s", s)
			}
		}
	}
}
func TestRecordScalars(t *testing.T) {
	for _, v := range []any{nil, false, "", "<>&\u2028\\u2029", 1e-7, []any{"file", RecordBytes([]byte{5}), "abc", []any{"undefined"}}, []any{"list", []any{}}} {
		for _, format := range []string{"lino", "json"} {
			raw, e := EncodeRecord(v, format)
			if e != nil {
				t.Fatal(e)
			}
			if _, e = DecodeRecord(raw, format); e != nil {
				t.Errorf("%s: %v", raw, e)
			}
		}
	}
}
