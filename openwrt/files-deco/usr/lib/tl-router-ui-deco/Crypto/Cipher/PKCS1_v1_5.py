"""RSA encryption with PKCS#1 v1.5 padding (RFC 8017, 7.2.1), public key only.

Written out because a Deco signs with a 512-bit key, which python3-cryptography
refuses. That key size is the choice of the Deco, not ours.
"""
from os import urandom


class _Cipher:
    def __init__(self, key):
        self._key = key

    def encrypt(self, message):
        size = (self._key.n.bit_length() + 7) // 8
        fill = size - len(message) - 3
        if fill < 8:
            raise ValueError('Plaintext is too long.')
        padding = b''
        while len(padding) < fill:
            padding += urandom(fill - len(padding)).replace(b'\0', b'')
        block = b'\0\2' + padding + b'\0' + message
        return pow(int.from_bytes(block, 'big'), self._key.e, self._key.n).to_bytes(size, 'big')


def new(key):
    return _Cipher(key)
