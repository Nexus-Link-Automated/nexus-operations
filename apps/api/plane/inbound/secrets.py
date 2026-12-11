# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Channel secrets at rest.

The IMAP password and the Mailgun signing key must be read back, so they are encrypted with the instance key (the
helpers instance configuration uses). The webhook token only has to be checked, so only its SHA-256 is kept.
"""

import hashlib
import hmac
import secrets as _secrets

from plane.license.utils.encryption import decrypt_data_strict, encrypt_data_strict

TOKEN_PREFIX = "inb_"


def encrypt(value: str) -> str:
    return encrypt_data_strict(value) if value else ""


def decrypt(value: str) -> str:
    return decrypt_data_strict(value) if value else ""


def new_token() -> str:
    return TOKEN_PREFIX + _secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256((token or "").encode()).hexdigest()


def token_matches(token: str, stored_hash: str) -> bool:
    if not token or not stored_hash:
        return False
    return hmac.compare_digest(hash_token(token), stored_hash)
