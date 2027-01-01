import unittest
from pathlib import Path

from anygram.records import UNDEFINED, File, Integer, decode_record, encode_record


class Records(unittest.TestCase):
    def test_graph(self):
        fixtures = Path(__file__).parents[1] / "contracts"
        lino = (fixtures / "record.lino").read_text().rstrip()
        line = (fixtures / "record.jsonl").read_text().rstrip()
        for value in (decode_record(lino), decode_record(line, "json")):
            self.assertIs(value["self"], value)
            peer = value["a"]
            self.assertIs(peer, value["b"])
            self.assertIs(peer, value["items"][0])
            self.assertEqual(value["items"][1:], ["obj_0", "", ["ref", "obj_1"]])
            self.assertIs(peer["optional"], UNDEFINED)
            self.assertIs(peer["empty"], None)
            self.assertIs(peer["flag"], False)
            self.assertEqual(peer["opaque"], 9007199254740993)
            self.assertIsInstance(peer["id"], Integer)
            self.assertEqual(peer["id"], -1001234567890)
            self.assertEqual(peer["bytes"], bytes([0, 255]))
            self.assertEqual(encode_record(value), lino)
            self.assertEqual(encode_record(value, "json"), line)

    def test_cycles_files_and_numbers(self):
        for fmt in ("lino", "json"):
            data = bytearray([1, 2])
            file = File(data, "test")
            root = [file, data, file, 1e-6, 1e-7, 2**63 - 1]
            root.append(root)
            copy = decode_record(encode_record(root, fmt), fmt)
            self.assertIs(copy[0], copy[2])
            self.assertIs(copy[0].data, copy[1])
            self.assertIs(copy[6], copy)
            self.assertEqual(copy[3:6], root[3:6])
            self.assertEqual(encode_record(1e-6, "json"), "0.000001")

    def test_invalid(self):
        for raw in (
            "(object ((str YQ==) obj_1))",
            "(obj_0: object)",
            "(object ((str YQ==) (null)) ((str YQ==) (null)))",
            "(str /w==)",
            "(int 9007199254740993)",
            "(private",
            "(::)",
            "{}",
        ):
            with self.assertRaisesRegex(ValueError, "^Invalid Anygram record$"):
                decode_record(raw)
        for raw in (
            '["integer","01"]',
            '["ref","obj_1"]',
            '["bytes","?"]',
            '{"a":1,"a":2}',
            "9007199254740993",
            "(null)",
        ):
            with self.assertRaisesRegex(ValueError, "^Invalid Anygram record$"):
                decode_record(raw, "json")


if __name__ == "__main__":
    unittest.main()
