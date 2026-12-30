from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

block_size = 16
MODE_CBC = 2
MODE_GCM = 11


class _CBC:
    def __init__(self, key, iv):
        self._cipher = Cipher(algorithms.AES(key), modes.CBC(iv))

    def encrypt(self, data):
        c = self._cipher.encryptor()
        return c.update(data) + c.finalize()

    def decrypt(self, data):
        c = self._cipher.decryptor()
        return c.update(data) + c.finalize()


def new(key, mode, iv=None, **_kwargs):
    if mode != MODE_CBC:
        raise NotImplementedError('only AES-CBC is part of tl-router-ui-deco')
    return _CBC(key, iv)
