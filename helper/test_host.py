import base64
import smtplib
import unittest
from unittest import mock

import readindelta_host as host


PNG_1X1 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEAQMAAACTPww9AAAAIGNIUk0AAHomAAC"
    "AhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGUExURR9vQ////8WaONwAAAAB"
    "YktHRAH/Ai3eAAAAB3RJTUUH6gseEC8giUk4LAAAAAtJREFUCNdjYIAAAAAIAAEvIN0x"
    "AAAAAElFTkSuQmCC"
)


def make_config():
    return {
        "delivery": "smtp",
        "smtp": {
            "host": "smtp.example.com",
            "port": 587,
            "security": "starttls",
            "username": "user@example.com",
            "password": "secret",
        },
        "imap": {
            "host": "imap.example.com",
            "port": 993,
            "security": "ssl",
            "username": "user@example.com",
            "password": "secret",
            "folder": "INBOX",
        },
        "email": {
            "from": "user@example.com",
            "from_name": "ReadInDelta",
            "to": "user@example.com",
            "subject": "ReadInDelta",
        },
        "http": {"token": "token"},
    }


class BuildTextTests(unittest.TestCase):
    def test_title_snippet_url(self):
        text = host.build_text(
            {
                "title": "Заголовок",
                "snippet": "Короткий сниппет.",
                "url": "https://example.com/article",
            }
        )
        self.assertEqual(
            text,
            "Заголовок\n\nКороткий сниппет.\n\nhttps://example.com/article",
        )

    def test_rejects_non_http_url(self):
        with self.assertRaises(host.HostError):
            host.build_text({"title": "x", "url": "javascript:alert(1)"})

    def test_deduplicates_snippet_equal_to_title(self):
        text = host.build_text(
            {
                "title": "Одинаково",
                "snippet": "Одинаково",
                "url": "https://example.com/",
            }
        )
        self.assertEqual(text, "Одинаково\n\nhttps://example.com/")

    def test_html_entities_and_nbsp(self):
        text = host.build_text(
            {
                "title": "A&nbsp;B &amp; C",
                "snippet": "x&nbsp;y &quot;z&quot; &mdash; w&nbsp;и&nbsp;ещё",
                "url": "https://example.com/?a=1&amp;b=2",
            }
        )
        self.assertNotIn("\u00a0", text)
        self.assertNotIn("&nbsp;", text)
        self.assertNotIn("&amp;", text)
        self.assertIn("A B & C", text)
        self.assertIn('x y "z" — w и ещё', text)
        self.assertIn("https://example.com/?a=1&b=2", text)

    def test_double_escaped_entities(self):
        text = host.build_text(
            {
                "title": "A&amp;nbsp;B",
                "snippet": "x&amp;nbsp;y",
                "url": "https://example.com/",
            }
        )
        self.assertIn("A B", text)
        self.assertIn("x y", text)
        self.assertNotIn("&nbsp;", text)

    def test_selection_preserves_line_breaks(self):
        text = host.build_text(
            {
                "selection": "Первая строка\nВторая&nbsp;строка &amp; ещё\n\nТретий абзац",
                "url": "https://example.com/article",
            }
        )
        self.assertIn("Первая строка\nВторая строка & ещё\n\nТретий абзац", text)
        self.assertIn("https://example.com/article", text)
        self.assertNotIn("\u00a0", text)
        self.assertNotIn("&nbsp;", text)
        self.assertNotIn("&amp;", text)


class MessageTests(unittest.TestCase):
    def test_message_has_text_and_image(self):
        payload = {
            "title": "Title",
            "snippet": "Snippet",
            "url": "https://example.com/a",
            "image": {"mime": "image/png", "base64": PNG_1X1},
        }
        message, from_addr, to_addr, warning, attachment_bytes = host.build_message(
            make_config(), payload
        )
        self.assertIsNone(warning)
        self.assertIsNotNone(attachment_bytes)
        self.assertEqual(from_addr, "user@example.com")
        self.assertEqual(to_addr, "user@example.com")
        self.assertEqual(message["Subject"], "ReadInDelta")
        self.assertEqual(message["Chat-Version"], "1.0")
        self.assertTrue(message.is_multipart())

        types = [part.get_content_type() for part in message.walk()]
        self.assertIn("text/plain", types)
        self.assertTrue(
            "image/jpeg" in types or "image/png" in types,
            f"unexpected attachment types: {types}",
        )

        text_part = next(
            part
            for part in message.walk()
            if part.get_content_type() == "text/plain"
        )
        body = text_part.get_content()
        self.assertIn("Title", body)
        self.assertIn("https://example.com/a", body)

    def test_message_without_image(self):
        message, _, _, warning, attachment_bytes = host.build_message(
            make_config(),
            {"title": "T", "snippet": "S", "url": "https://example.com/"},
        )
        self.assertIsNone(warning)
        self.assertIsNone(attachment_bytes)
        self.assertFalse(message.is_multipart())
        self.assertEqual(message.get_content_type(), "text/plain")


class ConfigTests(unittest.TestCase):
    def test_public_config_hides_password(self):
        public = host.public_config(make_config())
        self.assertNotIn("password", public["smtp"])
        self.assertTrue(public["smtp"]["hasPassword"])
        self.assertNotIn("password", public["imap"])
        self.assertTrue(public["imap"]["hasPassword"])
        self.assertEqual(public["delivery"], "smtp")
        self.assertEqual(public["http"]["token"], "token")

    def test_validate_requires_host(self):
        config = make_config()
        config["smtp"]["host"] = ""
        with self.assertRaises(host.HostError):
            host.validate_config(config)

    def test_validate_imap_requires_password(self):
        config = make_config()
        config["delivery"] = "imap"
        config["smtp"]["host"] = ""
        config["imap"]["password"] = ""
        with self.assertRaises(host.HostError):
            host.validate_config(config)

    def test_validate_imap_ok_without_smtp(self):
        config = make_config()
        config["delivery"] = "imap"
        config["smtp"]["host"] = ""
        host.validate_config(config)
        self.assertEqual(config["delivery"], "imap")

    def test_normalize_defaults(self):
        config = {}
        host.normalize_config(config)
        self.assertEqual(config["delivery"], "smtp")
        self.assertEqual(config["smtp"]["port"], 587)
        self.assertEqual(config["smtp"]["security"], "starttls")
        self.assertEqual(config["imap"]["port"], 993)
        self.assertEqual(config["imap"]["security"], "ssl")
        self.assertEqual(config["imap"]["folder"], "INBOX")
        self.assertEqual(config["email"]["subject"], "ReadInDelta")
        self.assertTrue(config["http"]["token"])

    def test_invalid_image_is_skipped(self):
        payload = {
            "title": "T",
            "snippet": "S",
            "url": "https://example.com/",
            "image": {"mime": "image/jpeg", "base64": "@@@"},
        }
        message, _, _, warning, attachment_bytes = host.build_message(
            make_config(), payload
        )
        self.assertIsNotNone(warning)
        self.assertIsNone(attachment_bytes)
        self.assertFalse(message.is_multipart())


class TestPayloadTests(unittest.TestCase):
    def test_sample_payload(self):
        payload = host.test_payload()
        self.assertIn("title", payload)
        self.assertTrue(payload["url"].startswith("https://"))


class ImapAppendTests(unittest.TestCase):
    class FakeIMAP:
        appended = None
        logged = None

        def __init__(self, host, port, ssl_context=None):
            self.host = host
            self.port = port

        def login(self, username, password):
            type(self).logged = (username, password)

        def append(self, mailbox, flags, date_time, message):
            type(self).appended = (mailbox, flags, date_time, message)
            return "OK", [b"[APPENDUID 1704589189 17374] Append done"]

        def logout(self):
            return None

    def test_imap_append_to_inbox(self):
        config = make_config()
        config["delivery"] = "imap"
        message, _, _, _, _ = host.build_message(
            config,
            {"title": "Title", "snippet": "Snippet", "url": "https://example.com/a"},
        )
        self.FakeIMAP.appended = None
        self.FakeIMAP.logged = None
        with mock.patch.object(host.imaplib, "IMAP4_SSL", self.FakeIMAP):
            message_id = host.imap_append(config, message)
        self.assertTrue(message_id.startswith("<"))
        self.assertEqual(self.FakeIMAP.logged, ("user@example.com", "secret"))
        mailbox, flags, date_time, raw = self.FakeIMAP.appended
        self.assertEqual(mailbox, "INBOX")
        self.assertEqual(flags, r"(\Seen)")
        self.assertIsInstance(raw, bytes)
        self.assertIn(b"Subject: ReadInDelta", raw)
        self.assertIn(b"https://example.com/a", raw)


class SmtpSendTests(unittest.TestCase):
    class FakeSMTP:
        sent = None
        logged = None
        fail_auth = False

        def __init__(self, host, port, timeout=None):
            self.host = host
            self.port = port

        def ehlo(self):
            return None

        def starttls(self, context=None):
            self.context = context

        def login(self, username, password):
            if self.fail_auth:
                raise smtplib.SMTPAuthenticationError(535, b"bad credentials")
            type(self).logged = (username, password)

        def send_message(self, message, from_addr=None, to_addrs=None):
            type(self).sent = (message, from_addr, to_addrs)
            return {}

        def quit(self):
            return None

        def close(self):
            return None

    def test_starttls_send(self):
        config = make_config()
        message, from_addr, to_addr, _, _ = host.build_message(
            config,
            {"title": "T", "snippet": "S", "url": "https://example.com/"},
        )
        self.FakeSMTP.sent = None
        self.FakeSMTP.logged = None
        self.FakeSMTP.fail_auth = False
        with mock.patch.object(host.smtplib, "SMTP", self.FakeSMTP):
            message_id = host.smtp_send(config, message, from_addr, to_addr)

        self.assertTrue(message_id.startswith("<"))
        self.assertEqual(self.FakeSMTP.logged, ("user@example.com", "secret"))
        self.assertIsNotNone(self.FakeSMTP.sent)
        sent_message, sent_from, sent_to = self.FakeSMTP.sent
        self.assertEqual(sent_from, "user@example.com")
        self.assertEqual(sent_to, ["user@example.com"])
        self.assertEqual(sent_message["Subject"], "ReadInDelta")

    def test_auth_error(self):
        config = make_config()
        message, from_addr, to_addr, _, _ = host.build_message(
            config,
            {"title": "T", "snippet": "S", "url": "https://example.com/"},
        )
        self.FakeSMTP.fail_auth = True
        with mock.patch.object(host.smtplib, "SMTP", self.FakeSMTP):
            with self.assertLogs(level="WARNING"):
                with self.assertRaises(host.HostError) as raised:
                    host.smtp_send(config, message, from_addr, to_addr)
        self.assertEqual(raised.exception.code, "AUTH")
        self.FakeSMTP.fail_auth = False


if __name__ == "__main__":
    unittest.main()
