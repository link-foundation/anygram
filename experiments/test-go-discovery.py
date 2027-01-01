"""Offline pagination checks for pkg.go.dev discovery."""

import unittest
from unittest.mock import Mock, call

from go_discovery import collect

PACKAGE = {
    "packagePath": "example.org/bot/api",
    "modulePath": "example.org/bot",
    "version": "v1.0.0",
}
PAGE = {"total": 1, "items": [PACKAGE]}


class GoSearch(unittest.TestCase):
    def test_continue_after_empty_page(self):
        first = {"items": None, "total": 1, "nextPageToken": "second"}
        fetch = Mock(side_effect=[first, PAGE])
        self.assertEqual(
            collect("telegram", fetch),
            (1, 2, {"example.org/bot/api": ("example.org/bot", "v1.0.0")}),
        )
        self.assertEqual(
            fetch.call_args_list,
            [call("telegram", 1, None), call("telegram", 2, "second")],
        )

    def test_fail_incomplete_search(self):
        first = {"total": 2, "nextPageToken": "more"}
        for pages, error in (
            ([first, first], "Repeated pagination"),
            ([first, PAGE], "count changed"),
            ([dict(PAGE, total=2)], "Incomplete"),
            (
                [dict(first, items=[PACKAGE]), dict(PAGE, total=2)],
                "Repeated Go package",
            ),
            ([dict(PAGE, items=[dict(PACKAGE, version='"')])], "identifier"),
        ):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                collect("telegram", Mock(side_effect=pages))


if __name__ == "__main__":
    unittest.main()
