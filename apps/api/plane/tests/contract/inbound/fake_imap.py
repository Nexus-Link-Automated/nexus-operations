# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A faithful fake of the `imaplib` calls `plane.inbound.imap` makes, answering as a real server does."""

import imaplib
import re


class Mailbox:
    def __init__(self, password="s3cret", capabilities=("IMAP4REV1",)):
        self.password = password
        self.capabilities = tuple(capabilities)
        self.folders: dict[str, list[dict]] = {"INBOX": []}
        self.next_uid = 1
        self.calls: list[tuple] = []
        self.fail_on: str | None = None

    def deliver(self, raw: bytes, folder="INBOX", seen=False) -> int:
        uid = self.next_uid
        self.next_uid += 1
        self.folders.setdefault(folder, []).append({"uid": uid, "raw": raw, "flags": {"\\Seen"} if seen else set()})
        return uid

    def unseen(self, folder="INBOX"):
        return [m for m in self.folders.get(folder, []) if "\\Seen" not in m["flags"]]


def _unquote(name: str) -> str:
    return name[1:-1].replace('\\"', '"').replace("\\\\", "\\") if name.startswith('"') else name


class FakeIMAP:
    """Built as `IMAP4_SSL(host, port, address=..., ssl_context=..., timeout=...)` or `IMAP4(...)`."""

    mailbox: Mailbox = None  # set by the fixture
    instances: list = []

    def __init__(self, host, port, **kwargs):
        self.host, self.port, self.kwargs = host, port, kwargs
        self.box = FakeIMAP.mailbox
        self.selected = None
        self.readonly = False
        self.logged_in = False
        self.tls = "ssl_context" in kwargs
        self.capabilities = self.box.capabilities
        FakeIMAP.instances.append(self)
        if self.box.fail_on == "connect":
            raise ConnectionRefusedError(111, "Connection refused")

    def _log(self, *call):
        self.box.calls.append(call)
        if self.box.fail_on == call[0]:
            raise imaplib.IMAP4.abort(f"{call[0]} broke")

    def starttls(self, ssl_context=None):
        self._log("starttls")
        self.tls = True
        return "OK", [b"Begin TLS negotiation now"]

    def login(self, user, password):
        self._log("login", user)
        if not self.tls:
            raise imaplib.IMAP4.error("LOGIN refused without TLS")
        if password != self.box.password:
            raise imaplib.IMAP4.error("[AUTHENTICATIONFAILED] Invalid credentials (Failure)")
        self.logged_in = True
        return "OK", [b"Logged in"]

    def select(self, mailbox="INBOX", readonly=False):
        self._log("select", mailbox, readonly)
        name = _unquote(mailbox)
        if name not in self.box.folders:
            return "NO", [b"[NONEXISTENT] Unknown Mailbox"]
        self.selected, self.readonly = name, readonly
        return "OK", [str(len(self.box.folders[name])).encode()]

    def _find(self, uid):
        uid = int(uid)
        for message in self.box.folders[self.selected]:
            if message["uid"] == uid:
                return message
        return None

    def uid(self, command, *args):
        self._log("uid", command, *args)
        if self.box.fail_on == command.lower():
            raise imaplib.IMAP4.abort(f"{command} broke: connection lost")
        command = command.upper()
        if command == "SEARCH":
            assert args[-1] == "UNSEEN"
            return "OK", [b" ".join(str(m["uid"]).encode() for m in self.box.unseen(self.selected))]
        message = self._find(args[0])
        if message is None:
            return "OK", [None]
        if command == "FETCH":
            what = args[1]
            if what == "(RFC822.SIZE)":
                return "OK", [f"1 (UID {message['uid']} RFC822.SIZE {len(message['raw'])})".encode()]
            if what == "(BODY.PEEK[])":
                raw = message["raw"]
                return "OK", [(f"1 (UID {message['uid']} BODY[] {{{len(raw)}}}".encode(), raw), b")"]
            if what == "(BODY.PEEK[HEADER])":
                header = message["raw"].split(b"\r\n\r\n", 1)[0] + b"\r\n\r\n"
                return "OK", [(f"1 (UID {message['uid']} BODY[HEADER] {{{len(header)}}}".encode(), header), b")"]
            raise AssertionError(f"unexpected fetch {what}")
        if self.readonly:
            return "NO", [b"Mailbox is read-only"]
        if command == "STORE":
            assert args[1] == "+FLAGS"
            message["flags"] |= set(re.findall(r"\\\w+", args[2]))
            return "OK", [b"1 (FLAGS (\\Seen))"]
        if command in ("COPY", "MOVE"):
            target = _unquote(args[1])
            if target not in self.box.folders:
                return "NO", [b"[TRYCREATE] Mailbox doesn't exist"]
            self.box.folders[target].append({**message, "flags": set(message["flags"])})
            if command == "MOVE":
                self.box.folders[self.selected].remove(message)
            return "OK", [b"Done"]
        raise AssertionError(f"unexpected uid command {command}")

    def expunge(self):
        self._log("expunge")
        self.box.folders[self.selected] = [m for m in self.box.folders[self.selected] if "\\Deleted" not in m["flags"]]
        return "OK", [None]

    def logout(self):
        self._log("logout")
        return "BYE", [b"Logging out"]
