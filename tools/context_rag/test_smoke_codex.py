import unittest

from client_config import SERVER
from smoke_codex import verify_tools


class CodexToolListTest(unittest.TestCase):
    def test_only_search_is_accepted_even_with_the_expected_server(self):
        tools = {"buscar_contexto": {}}
        verify_tools({"data": [{"name": SERVER, "tools": tools}]})

        with self.assertRaisesRegex(SystemExit, "exclusivamente buscar_contexto"):
            verify_tools({"data": [{"name": SERVER, "tools": tools | {"ferramenta_extra": {}}}]})
