"""Exercise the API check against the checkout and in-memory regressions."""

from pathlib import Path
import unittest

from check_api_docs import DOC, api_problems, compare_api, doc_routes, go_routes

ROOT = Path(__file__).resolve().parents[1]


class ApiDocsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = (ROOT / DOC).read_text(encoding="utf-8")
        cls.sources = {p.name: p.read_text(encoding="utf-8") for p in (ROOT / "internal/chat").glob("*.go")
                       if not p.name.endswith("_test.go")}

    def test_checkout(self):
        self.assertEqual([], list(api_problems(ROOT)))

    def test_sources_and_tables(self):
        errors = []
        routes = go_routes({
            "routes.go": """
                // mux.HandleFunc("GET /api/v1/comment", h)
                /* mux.HandleFunc("GET /api/v1/comment", h) */
                const query = `SELECT '.HandleFunc("GET /api/v1/sql", h)'`
                const base = "/api/v1/encryption"
                s.mux.HandleFunc("GET " + base + "/rooms", h)
                s.mux.Handle(botReplyRoute, h)
                s.mux.HandleFunc("GET /healthz", h)
                s.mux.HandleFunc("GET /assets/", h)
            """,
            "bot.go": 'const botReplyRoute = "POST /api/v1/bot/reply"',
        }, errors)
        doc = doc_routes("""| GET /encryption/rooms · `POST /bot/reply` | result |
| GET /healthz（note） | result |
```md
| GET /example | demo |
```""", errors)
        self.assertEqual(errors, [])
        self.assertEqual(set(routes), {"GET /api/v1/encryption/rooms", "POST /api/v1/bot/reply", "GET /healthz"})
        self.assertEqual(routes.keys(), doc.keys())

    def test_unrecognized_registrations(self):
        for call in ('HandleFunc(build(x), h)', 'HandleFunc("GET "+prefix+"/x", h)',
                     'HandleFunc("/api/v1/no-method", h)', 'HandleFunc', 'Register("GET /api/v1/x", h)'):
            with self.subTest(call=call):
                errors = []
                go_routes({"routes.go": "s.mux." + call}, errors)
                self.assertIn("unsupported ServeMux", "\n".join(errors))

    def test_method_drift_and_duplicates(self):
        doc = self.doc.replace("| GET /info |", "| POST /info |") + "\n| GET /rooms | duplicate |\n"
        sources = dict(self.sources, extra='s.mux.HandleFunc("GET /healthz", h)')
        errors = "\n".join(compare_api(sources, doc))
        for issue in ("undocumented route GET /api/v1/info", "unregistered route POST /api/v1/info",
                      "duplicate GET /api/v1/rooms", "duplicate GET /healthz"):
            self.assertIn(issue, errors)

    def test_doc_shapes(self):
        for token in ("id:int64", "id:string", "{markdown,requestId}", "?epoch={epoch}",
                      "{messages,more,serverTime}", "{messages,more}"):
            with self.subTest(token=token):
                doc = self.doc.replace(f"`{token}`", "`other`")
                self.assertIn(f"expected `{token}`", "\n".join(compare_api(self.sources, doc)))

    def test_go_shapes(self):
        for file, token, name in (
            ("rooms.go", 'json:"requestId"', "sendMessage"),
            ("encryption_delivery.go", 'json:"id"', "encryptionMessage"),
            ("encryption_delivery.go", 'json:"serverTime,omitempty"', "encryptionHistoryPage"),
            ("encryption_backup.go", 'Query().Get("epoch")', "uploadEncryptionBackup"),
        ):
            with self.subTest(name=name):
                sources = self.sources.copy()
                sources[file] = sources[file].replace(token, "changed")
                self.assertIn(f"{name} no longer matches", "\n".join(compare_api(sources, self.doc)))
