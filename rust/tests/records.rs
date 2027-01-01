use anygram::records::{byte_string, decode_record, encode_record, Format::*};
use serde_json::json;

#[test]
fn graph() {
    let a = include_str!("record.lino").trim_end();
    let b = include_str!("record.jsonl").trim_end();
    for value in [
        decode_record(a, Lino).unwrap(),
        decode_record(b, Json).unwrap(),
    ] {
        let body = &value[2];
        assert_eq!(body["self"], json!(["ref", "obj_0"]));
        assert_eq!(body["a"][2]["bytes"], byte_string(&[0, 255]));
        assert_eq!(
            body["a"][2]["opaque"],
            json!(["integer", "9007199254740993"])
        );
        assert_eq!(body["items"][1][0], body["b"]);
        assert_eq!(body["items"][1][1], "obj_0");
        assert_eq!(encode_record(&value, Lino).unwrap(), a);
        assert_eq!(encode_record(&value, Json).unwrap(), b);
    }
}

#[test]
fn malformed() {
    for raw in [
        "{}",
        "(str /w==)",
        "(obj_0: object)",
        "(int 9007199254740993)",
        "(object ((str YQ==) obj_0))",
        "(object ((str YQ==) (null)) ((str YQ==) (null)))",
    ] {
        assert!(decode_record(raw, Lino).is_err());
    }
    for v in [
        json!(["define", "obj_0", {}]),
        json!(["ref", "obj_0"]),
        json!(["bytes", "?"]),
        json!(["integer", "01"]),
        json!(["list", null]),
        json!(9007199254740993i64),
    ] {
        assert!(encode_record(&v, Json).is_err());
        assert!(decode_record(&v.to_string(), Json).is_err());
    }
}
#[test]
fn scalars_and_files() {
    for (a, b) in [
        ("(str ~1{})", r#""""#),
        ("(null)", "null"),
        ("(bool false)", "false"),
        ("(float 1e-7)", "1e-7"),
        ("(undefined)", r#"["undefined"]"#),
        ("(array (str bGlzdA==) (array))", r#"["list",[]]"#),
    ] {
        let parsed = decode_record(a, Lino).unwrap();
        assert_eq!(encode_record(&parsed, Json).unwrap(), b);
        assert_eq!(decode_record(b, Json).unwrap(), parsed);
    }
    let value = json!(["file", byte_string(&[5]), "abc", ["undefined"]]);
    let raw = encode_record(&value, Lino).unwrap();
    assert_eq!(decode_record(&raw, Lino).unwrap(), value);
}
