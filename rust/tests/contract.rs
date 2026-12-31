use anygram::portable::*;
#[test]
fn vectors() {
    for line in include_str!("../../contracts/delivery.lino")
        .lines()
        .skip(1)
    {
        let mut fields = line.split_whitespace();
        let name = fields.next().unwrap();
        let expected = fields.next_back().unwrap();
        let v: Vec<i64> = fields.map(|x| x.parse().unwrap()).collect();
        let actual = match name {
            "newer" => newer(v[0], v[1]).to_string(),
            "inWindow" => in_window(v[0], v[1], v[2]).to_string(),
            "validMessageId" => valid_message_id(v[0]).to_string(),
            "retryMilliseconds" => retry_milliseconds(v[0]).to_string(),
            "nextOffset" => next_offset(v[0]).to_string(),
            _ => panic!("unknown case"),
        };
        assert_eq!(actual, expected);
    }
}
