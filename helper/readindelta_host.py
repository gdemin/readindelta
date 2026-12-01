#!/usr/bin/env python3
"""ReadInDelta helper.

Two modes:

* native messaging (default): Chrome starts this process and talks JSON over
  stdin/stdout using the native messaging framing.
* HTTP: a small localhost JSON-RPC server, used as a fallback for browsers or
  setups where native messaging is unavailable.

Only the Python standard library is required.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import html
import imaplib
import json
import logging
import logging.handlers
import os
import re
import secrets
import shutil
import smtplib
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
from email import policy
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

APP_NAME = "readindelta"
HOST_NAME = "com.readindelta.host"
VERSION = "0.2.3"
DEFAULT_SUBJECT = "ReadInDelta"
MAX_INPUT_IMAGE_BYTES = 12 * 1024 * 1024
MAX_ATTACHMENT_BYTES = 400 * 1024
MAX_HTTP_BODY = 20 * 1024 * 1024
MAX_NATIVE_BODY = 64 * 1024 * 1024
SMTP_TIMEOUT = 25

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _xdg_dir(env_name: str, default_suffix: str) -> Path:
    value = os.environ.get(env_name)
    if value:
        return Path(value)
    return Path.home() / default_suffix


CONFIG_DIR = _xdg_dir("XDG_CONFIG_HOME", ".config") / APP_NAME
CONFIG_PATH = CONFIG_DIR / "config.json"
STATE_DIR = _xdg_dir("XDG_STATE_HOME", ".local/state") / APP_NAME
LOG_PATH = STATE_DIR / "host.log"
SCRIPT_DIR = Path(__file__).resolve().parent
SAMPLE_IMAGE = SCRIPT_DIR / "sample.jpg"


class HostError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def setup_logging() -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    if root.handlers:
        return
    handler = logging.handlers.RotatingFileHandler(
        LOG_PATH, maxBytes=1024 * 1024, backupCount=1, encoding="utf-8"
    )
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    )
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    try:
        os.chmod(LOG_PATH, 0o600)
    except OSError:
        pass


SPACE_RE = re.compile(r"[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+")
ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\u2060\ufeff]")


def _unescape_entities(value: Any) -> str:
    text = str(value or "")
    for _ in range(2):
        decoded = html.unescape(text)
        if decoded == text:
            break
        text = decoded
    return text


def clean_header(value: Any, max_len: int = 200) -> str:
    text = _unescape_entities(value)
    text = re.sub(r"[\r\n]+", " ", text)
    text = SPACE_RE.sub(" ", text).strip()
    return text[:max_len]


def clean_text(value: Any, max_len: int = 5000) -> str:
    text = _unescape_entities(value)
    text = ZERO_WIDTH_RE.sub("", text)
    text = SPACE_RE.sub(" ", text).strip()
    return text[:max_len]


def clean_selection(value: Any, max_len: int = 50000) -> str:
    """Normalise a user selection but keep its line breaks."""
    text = _unescape_entities(value)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = ZERO_WIDTH_RE.sub("", text)
    text = re.sub(r"[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]", " ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()[:max_len]


def default_config() -> dict[str, Any]:
    return {
        "delivery": "smtp",
        "smtp": {
            "host": "",
            "port": 587,
            "security": "starttls",
            "username": "",
            "password": "",
        },
        "imap": {
            "host": "",
            "port": 993,
            "security": "ssl",
            "username": "",
            "password": "",
            "folder": "INBOX",
        },
        "email": {
            "from": "",
            "from_name": "",
            "to": "",
            "subject": DEFAULT_SUBJECT,
        },
        "http": {
            "token": secrets.token_urlsafe(24),
        },
    }


def save_config(config: dict[str, Any]) -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = CONFIG_PATH.with_suffix(".json.tmp")
    payload = json.dumps(config, ensure_ascii=False, indent=2) + "\n"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(payload)
    os.replace(tmp_path, CONFIG_PATH)
    os.chmod(CONFIG_PATH, 0o600)


def load_config(create: bool = False) -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        if not create:
            return default_config()
        config = default_config()
        save_config(config)
        return config

    try:
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise HostError("CONFIG", f"Не удалось прочитать конфиг: {error}") from error

    if not isinstance(raw, dict):
        raise HostError("CONFIG", "Конфиг должен быть JSON-объектом.")

    config = default_config()
    if isinstance(raw.get("delivery"), str):
        config["delivery"] = raw["delivery"]
    for section in ("smtp", "imap", "email", "http"):
        if isinstance(raw.get(section), dict):
            config[section].update(raw[section])

    token = config.get("http", {}).get("token")
    if not token:
        config["http"]["token"] = secrets.token_urlsafe(24)
        save_config(config)

    return config


def normalize_config(config: dict[str, Any]) -> dict[str, Any]:
    config["delivery"] = str(config.get("delivery") or "smtp").lower()
    if config["delivery"] not in ("smtp", "imap"):
        config["delivery"] = "smtp"

    smtp = config.setdefault("smtp", {})
    imap = config.setdefault("imap", {})
    email = config.setdefault("email", {})
    config.setdefault("http", {})

    smtp["host"] = clean_header(smtp.get("host"), 255)
    smtp["security"] = str(smtp.get("security") or "starttls").lower()
    try:
        smtp["port"] = int(smtp.get("port") or 587)
    except (TypeError, ValueError):
        smtp["port"] = 587
    smtp["username"] = str(smtp.get("username") or "").strip()
    smtp["password"] = str(smtp.get("password") or "")

    imap["host"] = clean_header(imap.get("host"), 255)
    imap["security"] = str(imap.get("security") or "ssl").lower()
    try:
        imap["port"] = int(imap.get("port") or 993)
    except (TypeError, ValueError):
        imap["port"] = 993
    imap["username"] = str(imap.get("username") or "").strip()
    imap["password"] = str(imap.get("password") or "")
    imap["folder"] = clean_header(imap.get("folder") or "INBOX", 255)

    email["from"] = clean_header(email.get("from"), 320)
    email["from_name"] = clean_header(email.get("from_name"), 100)
    email["to"] = clean_header(email.get("to") or email.get("from"), 320)
    email["subject"] = clean_header(email.get("subject") or DEFAULT_SUBJECT, 200)

    if not config["http"].get("token"):
        config["http"]["token"] = secrets.token_urlsafe(24)

    return config


def validate_config(config: dict[str, Any]) -> dict[str, Any]:
    normalize_config(config)
    email = config["email"]

    if not EMAIL_RE.match(email["from"]):
        raise HostError("NOT_CONFIGURED", "Укажите корректный адрес From.")
    if not EMAIL_RE.match(email["to"]):
        raise HostError("NOT_CONFIGURED", "Укажите корректный адрес To.")
    if not email["subject"]:
        raise HostError("NOT_CONFIGURED", "Укажите тему письма.")

    if config["delivery"] == "imap":
        imap = config["imap"]
        if not imap["host"]:
            raise HostError("NOT_CONFIGURED", "Не задан IMAP host.")
        if not (1 <= imap["port"] <= 65535):
            raise HostError("NOT_CONFIGURED", "Порт IMAP должен быть от 1 до 65535.")
        if imap["security"] not in ("ssl", "starttls"):
            raise HostError("NOT_CONFIGURED", "Выберите SSL или STARTTLS для IMAP.")
        if not imap["username"]:
            raise HostError("NOT_CONFIGURED", "Не задан логин IMAP.")
        if not imap["password"]:
            raise HostError("NOT_CONFIGURED", "Не задан пароль IMAP.")
        if not imap["folder"]:
            raise HostError("NOT_CONFIGURED", "Не задана папка IMAP.")
    else:
        smtp = config["smtp"]
        if not smtp["host"]:
            raise HostError("NOT_CONFIGURED", "Не задан SMTP host.")
        if not (1 <= smtp["port"] <= 65535):
            raise HostError("NOT_CONFIGURED", "Порт SMTP должен быть от 1 до 65535.")
        if smtp["security"] not in ("ssl", "starttls"):
            raise HostError("NOT_CONFIGURED", "Выберите SSL или STARTTLS.")
        if smtp["username"] and not smtp["password"]:
            raise HostError("NOT_CONFIGURED", "Не задан пароль SMTP.")

    return config


def public_config(config: dict[str, Any]) -> dict[str, Any]:
    smtp = dict(config.get("smtp") or {})
    smtp_password = smtp.pop("password", "")
    smtp["hasPassword"] = bool(smtp_password)

    imap = dict(config.get("imap") or {})
    imap_password = imap.pop("password", "")
    imap["hasPassword"] = bool(imap_password)

    return {
        "delivery": config.get("delivery") or "smtp",
        "smtp": smtp,
        "imap": imap,
        "email": dict(config.get("email") or {}),
        "http": dict(config.get("http") or {}),
    }


def merge_config(config: dict[str, Any], incoming: dict[str, Any]) -> None:
    delivery = incoming.get("delivery")
    if delivery in ("smtp", "imap"):
        config["delivery"] = delivery

    smtp_in = incoming.get("smtp")
    if isinstance(smtp_in, dict):
        for key in ("host", "security", "username", "password"):
            if key in smtp_in:
                value = smtp_in.get(key)
                if key == "password" and not value:
                    continue
                config["smtp"][key] = value
        if "port" in smtp_in:
            try:
                config["smtp"]["port"] = int(smtp_in["port"])
            except (TypeError, ValueError):
                config["smtp"]["port"] = 587

    imap_in = incoming.get("imap")
    if isinstance(imap_in, dict):
        for key in ("host", "security", "username", "password", "folder"):
            if key in imap_in:
                value = imap_in.get(key)
                if key == "password" and not value:
                    continue
                config["imap"][key] = value
        if "port" in imap_in:
            try:
                config["imap"]["port"] = int(imap_in["port"])
            except (TypeError, ValueError):
                config["imap"]["port"] = 993

    email_in = incoming.get("email")
    if isinstance(email_in, dict):
        for key in ("from", "from_name", "to", "subject"):
            if key in email_in:
                config["email"][key] = email_in.get(key)

    normalize_config(config)


def build_text(payload: dict[str, Any]) -> str:
    url = clean_text(payload.get("url"), 2000)

    if not url.startswith(("http://", "https://")):
        raise HostError("BAD_PAYLOAD", "Неверный URL страницы.")

    selection = clean_selection(payload.get("selection"), 100000)
    if selection:
        return f"{selection}\n\n{url}"[:100000]

    title = clean_text(payload.get("title"), 300)
    snippet = clean_text(payload.get("snippet"), 1000)

    parts: list[str] = []
    if title:
        parts.append(title)
    if snippet and snippet != title:
        parts.append(snippet)
    parts.append(url)
    return "\n\n".join(parts)[:50000]


def _image_tool() -> str | None:
    for name in ("magick", "convert"):
        path = shutil.which(name)
        if path:
            return path
    return None


def _run_convert(
    tool: str, source: Path, output: Path, max_dim: int, quality: int
) -> bool:
    args = [
        tool,
        f"{source}[0]",
        "-auto-orient",
        "-strip",
        "-background",
        "white",
        "-alpha",
        "remove",
        "-alpha",
        "off",
        "-resize",
        f"{max_dim}x{max_dim}>",
        "-quality",
        str(quality),
        str(output),
    ]
    try:
        subprocess.run(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=25,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    try:
        return output.exists() and output.stat().st_size > 0
    except OSError:
        return False


def prepare_image(data: bytes, mime: str) -> tuple[bytes | None, str | None]:
    if not data:
        return None, None

    mime = (mime or "").lower()
    if mime == "image/svg+xml":
        return None, "SVG не подходит, отправлено без картинки."

    tool = _image_tool()
    if tool is None:
        if mime in ("image/jpeg", "image/png") and len(data) <= MAX_ATTACHMENT_BYTES:
            return data, None
        return None, "ImageMagick не установлен, картинка пропущена."

    extensions = {
        "image/png": ".png",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/avif": ".avif",
        "image/bmp": ".bmp",
        "image/tiff": ".tiff",
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
    }
    extension = extensions.get(mime, ".img")

    with tempfile.TemporaryDirectory(prefix="readindelta-") as tmp:
        source = Path(tmp) / f"input{extension}"
        source.write_bytes(data)
        for max_dim, quality in ((1200, 82), (900, 75), (700, 70)):
            output = Path(tmp) / "preview.jpg"
            if _run_convert(tool, source, output, max_dim, quality):
                converted = output.read_bytes()
                if len(converted) <= MAX_ATTACHMENT_BYTES:
                    return converted, None
    return None, "Не удалось сжать картинку, отправлено без неё."


def decode_image(payload: dict[str, Any]) -> tuple[bytes | None, str, str | None]:
    image = payload.get("image")
    if not isinstance(image, dict):
        return None, "", None

    encoded = str(image.get("base64") or "")
    if not encoded:
        return None, "", None
    if len(encoded) > 20_000_000:
        return None, "", "Картинка слишком большая, отправлено без неё."

    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        return None, "", "Картинка повреждена, отправлено без неё."

    if len(data) > MAX_INPUT_IMAGE_BYTES:
        return None, "", "Картинка слишком большая, отправлено без неё."
    if not data:
        return None, "", None

    mime = str(image.get("mime") or "image/jpeg").lower()
    if not mime.startswith("image/"):
        return None, "", "Неверный тип картинки, отправлено без неё."
    if mime == "image/svg+xml":
        return None, "", "SVG не подходит, отправлено без картинки."

    return data, mime, None


def build_message(
    config: dict[str, Any], payload: dict[str, Any]
) -> tuple[EmailMessage, str, str, str | None, int | None]:
    smtp = config["smtp"]
    email = config["email"]

    from_addr = email["from"]
    to_addr = email["to"] or from_addr
    subject = email["subject"] or DEFAULT_SUBJECT
    from_name = email.get("from_name") or ""

    message = EmailMessage()
    message["From"] = (
        formataddr((from_name, from_addr)) if from_name else from_addr
    )
    message["To"] = to_addr
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)

    domain = from_addr.rsplit("@", 1)[-1] if "@" in from_addr else "readindelta.local"
    message["Message-ID"] = make_msgid(domain=domain)
    message["X-ReadInDelta"] = "1"
    # Delta Chat prepends the subject to classic-email messages unless the
    # message has a Chat-Version header. We keep the fixed subject for the chat
    # name but do not want "ReadInDelta – " in front of every article title.
    message["Chat-Version"] = "1.0"

    message.set_content(build_text(payload), subtype="plain", charset="utf-8")

    image_data, mime, warning = decode_image(payload)
    attachment_bytes = None
    if image_data:
        attachment, prepare_warning = prepare_image(image_data, mime)
        if prepare_warning:
            warning = prepare_warning
        if attachment:
            message.add_attachment(
                attachment,
                maintype="image",
                subtype="jpeg",
                filename="preview.jpg",
            )
            attachment_bytes = len(attachment)

    return message, from_addr, to_addr, warning, attachment_bytes


def smtp_send(
    config: dict[str, Any], message: EmailMessage, from_addr: str, to_addr: str
) -> str:
    smtp = config["smtp"]
    host = smtp["host"]
    port = int(smtp["port"])
    security = smtp["security"]
    context = ssl.create_default_context()
    server: smtplib.SMTP | smtplib.SMTP_SSL | None = None

    try:
        if security == "ssl":
            server = smtplib.SMTP_SSL(
                host, port, timeout=SMTP_TIMEOUT, context=context
            )
        else:
            server = smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT)
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()

        if smtp.get("username"):
            server.login(smtp["username"], smtp.get("password", ""))

        server.send_message(message, from_addr=from_addr, to_addrs=[to_addr])
        return str(message.get("Message-ID") or "")
    except smtplib.SMTPAuthenticationError as error:
        logging.warning("SMTP auth failed: code=%s", error.smtp_code)
        raise HostError(
            "AUTH", "SMTP не принял логин или пароль. Для Gmail нужен пароль приложения."
        ) from error
    except smtplib.SMTPSenderRefused as error:
        logging.warning("SMTP sender refused: %s", error.smtp_code)
        raise HostError(
            "SEND", "SMTP отклонил адрес отправителя. Проверьте From."
        ) from error
    except smtplib.SMTPRecipientsRefused as error:
        logging.warning("SMTP recipients refused: %s", error.recipients)
        raise HostError(
            "SEND", "SMTP отклонил адрес получателя. Проверьте To."
        ) from error
    except smtplib.SMTPDataError as error:
        logging.warning("SMTP data error: %s", error.smtp_code)
        raise HostError("SEND", "SMTP отклонил письмо.") from error
    except smtplib.SMTPConnectError as error:
        logging.warning("SMTP connect error: %s", error.smtp_code)
        raise HostError("CONNECT", "Не удалось подключиться к SMTP.") from error
    except ssl.SSLError as error:
        logging.warning("SMTP TLS error: %s", error)
        raise HostError("TLS", "Ошибка TLS при подключении к SMTP.") from error
    except (smtplib.SMTPServerDisconnected, socket.timeout, TimeoutError) as error:
        logging.warning("SMTP disconnected/timeout: %s", error)
        raise HostError("CONNECT", "SMTP-сервер разорвал соединение или не ответил.") from error
    except OSError as error:
        logging.warning("SMTP network error: %s", error)
        raise HostError("CONNECT", f"Сетевая ошибка SMTP: {error}") from error
    except smtplib.SMTPException as error:
        logging.warning("SMTP exception: %s", error)
        raise HostError("SEND", "SMTP вернул ошибку.") from error
    finally:
        if server is not None:
            try:
                server.quit()
            except Exception:
                try:
                    server.close()
                except Exception:
                    pass


def imap_append(config: dict[str, Any], message: EmailMessage) -> str:
    """Append the message directly to the configured IMAP folder.

    This bypasses provider-specific delivery rules such as mail.ru's
    "INBOX/ToMyself" folder, which would otherwise hide self-sent messages
    from Delta Chat (it watches INBOX).
    """
    imap = config["imap"]
    host = imap["host"]
    port = int(imap["port"])
    security = imap["security"]
    username = imap["username"]
    password = imap["password"]
    folder = imap["folder"] or "INBOX"
    mailbox = folder
    if any(char.isspace() for char in folder):
        mailbox = '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'

    context = ssl.create_default_context()
    client: imaplib.IMAP4 | None = None
    try:
        if security == "ssl":
            client = imaplib.IMAP4_SSL(host, port, ssl_context=context)
        else:
            client = imaplib.IMAP4(host, port)
            client.starttls(ssl_context=context)
        client.login(username, password)
        raw = message.as_bytes(policy=policy.SMTP)
        typ, data = client.append(
            mailbox,
            r"(\Seen)",
            imaplib.Time2Internaldate(time.time()),
            raw,
        )
        if typ != "OK":
            raise HostError("IMAP_APPEND", f"IMAP APPEND вернул {typ}.")
        logging.info("IMAP APPEND to %s: %s", folder, data)
        return str(message.get("Message-ID") or "")
    except imaplib.IMAP4.error as error:
        text = str(error)
        logging.warning("IMAP error: %s", text)
        lowered = text.lower()
        if "auth" in lowered or "login" in lowered or "password" in lowered:
            raise HostError("AUTH", "IMAP не принял логин или пароль.") from error
        raise HostError("IMAP_APPEND", "IMAP отклонил APPEND.") from error
    except ssl.SSLError as error:
        logging.warning("IMAP TLS error: %s", error)
        raise HostError("TLS", "Ошибка TLS при подключении к IMAP.") from error
    except (OSError, TimeoutError) as error:
        logging.warning("IMAP network error: %s", error)
        raise HostError("CONNECT", f"Сетевая ошибка IMAP: {error}") from error
    finally:
        if client is not None:
            try:
                client.logout()
            except Exception:
                pass


def test_payload() -> dict[str, Any]:
    image = None
    if SAMPLE_IMAGE.exists():
        try:
            data = SAMPLE_IMAGE.read_bytes()
        except OSError:
            data = b""
        if data and len(data) <= MAX_INPUT_IMAGE_BYTES:
            image = {
                "mime": "image/jpeg",
                "base64": base64.b64encode(data).decode("ascii"),
                "width": 600,
                "height": 400,
            }
    return {
        "title": "ReadInDelta — проверка",
        "snippet": "Если вы видите это сообщение в Delta Chat → Saved Messages, отправка работает.",
        "url": "https://example.com/readindelta-test",
        "siteName": "ReadInDelta",
        "image": image,
    }


def handle(action: str, payload: dict[str, Any]) -> dict[str, Any]:
    if action == "ping":
        exists = CONFIG_PATH.exists()
        config = load_config()
        smtp = config.get("smtp", {})
        imap = config.get("imap", {})
        email = config.get("email", {})
        if config.get("delivery") == "imap":
            configured = bool(
                imap.get("host")
                and imap.get("username")
                and imap.get("password")
                and email.get("from")
            )
        else:
            configured = bool(
                smtp.get("host")
                and email.get("from")
                and (not smtp.get("username") or smtp.get("password"))
            )
        return {
            "ok": True,
            "version": VERSION,
            "configPath": str(CONFIG_PATH),
            "hasConfig": exists,
            "configured": configured,
        }

    if action == "getConfig":
        config = load_config(create=True)
        return {
            "ok": True,
            "config": public_config(config),
            "configPath": str(CONFIG_PATH),
        }

    if action == "setConfig":
        incoming = payload.get("config")
        if not isinstance(incoming, dict):
            raise HostError("BAD_PAYLOAD", "Не передан объект config.")
        config = load_config(create=True)
        merge_config(config, incoming)
        save_config(config)
        return {
            "ok": True,
            "config": public_config(config),
            "configPath": str(CONFIG_PATH),
        }

    if action in ("send", "test"):
        if not CONFIG_PATH.exists():
            raise HostError(
                "NOT_CONFIGURED",
                "Помощник ещё не настроен: заполните параметры доставки на странице настроек.",
            )
        config = validate_config(load_config())
        if action == "test":
            payload = test_payload()
        message, from_addr, to_addr, warning, attachment_bytes = build_message(
            config, payload
        )
        if config["delivery"] == "imap":
            message_id = imap_append(config, message)
        else:
            message_id = smtp_send(config, message, from_addr, to_addr)
        return {
            "ok": True,
            "messageId": message_id,
            "to": to_addr,
            "delivery": config["delivery"],
            "warning": warning,
            "attachmentBytes": attachment_bytes,
        }

    raise HostError("UNKNOWN_ACTION", f"Неизвестное действие: {action}")


def read_native_message() -> dict[str, Any] | None:
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("=I", header)
    if length <= 0 or length > MAX_NATIVE_BODY:
        raise HostError("PROTOCOL", "Неверная длина сообщения.")
    data = sys.stdin.buffer.read(length)
    if len(data) != length:
        raise HostError("PROTOCOL", "Сообщение обрезано.")
    try:
        parsed = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HostError("PROTOCOL", "Некорректный JSON.") from error
    if not isinstance(parsed, dict):
        raise HostError("PROTOCOL", "Сообщение должно быть JSON-объектом.")
    return parsed


def write_native_message(message: dict[str, Any]) -> None:
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("=I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def native_main() -> int:
    setup_logging()
    origin = sys.argv[1] if len(sys.argv) > 1 else ""
    logging.info("native host started, origin=%s", origin)

    try:
        message = read_native_message()
    except HostError as error:
        write_native_message(
            {"ok": False, "code": error.code, "error": error.message}
        )
        return 1
    except Exception:
        logging.exception("failed to read native message")
        write_native_message(
            {"ok": False, "code": "PROTOCOL", "error": "Ошибка протокола."}
        )
        return 1

    if message is None:
        return 1

    action = message.pop("action", None)
    try:
        if not isinstance(action, str):
            raise HostError("BAD_REQUEST", "Не передано действие.")
        response = handle(action, message)
    except HostError as error:
        logging.warning("host error: %s %s", error.code, error.message)
        response = {"ok": False, "code": error.code, "error": error.message}
    except Exception:
        logging.exception("unhandled host error")
        response = {
            "ok": False,
            "code": "INTERNAL",
            "error": "Внутренняя ошибка помощника.",
        }

    try:
        write_native_message(response)
    except Exception:
        logging.exception("failed to write native message")
        return 1
    return 0


def http_main(port: int) -> int:
    setup_logging()
    config = load_config(create=True)
    token = str(config.get("http", {}).get("token") or "")
    if not token:
        token = secrets.token_urlsafe(24)
        config["http"]["token"] = token
        save_config(config)

    class Handler(BaseHTTPRequestHandler):
        server_version = f"ReadInDelta/{VERSION}"

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header(
                "Access-Control-Allow-Headers", "Authorization, Content-Type"
            )
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Cache-Control", "no-store")

        def _json(self, status: int, body: dict[str, Any]) -> None:
            encoded = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            if self.path not in ("/rpc", "/"):
                self._json(404, {"ok": False, "code": "NOT_FOUND", "error": "Not found"})
                return

            auth = self.headers.get("Authorization", "")
            if auth != f"Bearer {token}":
                self._json(
                    401,
                    {"ok": False, "code": "HTTP_AUTH", "error": "Unauthorized"},
                )
                return

            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length <= 0 or length > MAX_HTTP_BODY:
                self._json(
                    413,
                    {"ok": False, "code": "BAD_REQUEST", "error": "Bad body size"},
                )
                return

            try:
                request = json.loads(self.rfile.read(length).decode("utf-8"))
                if not isinstance(request, dict):
                    raise ValueError("not an object")
                action = request.pop("action", None)
                if not isinstance(action, str):
                    raise HostError("BAD_REQUEST", "Не передано действие.")
                response = handle(action, request)
            except HostError as error:
                response = {
                    "ok": False,
                    "code": error.code,
                    "error": error.message,
                }
            except Exception:
                logging.exception("http request failed")
                response = {
                    "ok": False,
                    "code": "INTERNAL",
                    "error": "Внутренняя ошибка помощника.",
                }

            self._json(200, response)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            logging.info("http %s - %s", self.address_string(), format % args)

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(
        f"ReadInDelta helper listening on http://127.0.0.1:{port}/rpc",
        file=sys.stderr,
    )
    logging.info("http helper started on port %s", port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="ReadInDelta native messaging / HTTP helper"
    )
    parser.add_argument(
        "--http",
        action="store_true",
        help="run the localhost HTTP server instead of native messaging",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8765,
        help="HTTP port (default: 8765)",
    )
    parser.add_argument(
        "--init",
        action="store_true",
        help="create the config if missing and print its path/token",
    )

    # Chrome starts a native messaging host with the caller origin as the first
    # argument (and --parent-window=... on Windows). Those are not our options.
    argv = [
        arg
        for arg in sys.argv[1:]
        if "://" not in arg and not arg.startswith("--parent-window=")
    ]
    args = parser.parse_args(argv)

    if args.init:
        config = load_config(create=True)
        print(
            json.dumps(
                {
                    "configPath": str(CONFIG_PATH),
                    "httpToken": config["http"]["token"],
                },
                ensure_ascii=False,
            )
        )
        return 0

    if args.http:
        return http_main(args.port)

    return native_main()


if __name__ == "__main__":
    sys.exit(main())
