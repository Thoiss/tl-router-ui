"""The few parts of pycryptodome that the Deco client uses, on python3-cryptography.

OpenWrt has no pycryptodome package. With this the package needs no compiled code
of its own, so one package fits every router, and OpenWrt updates the encryption.
"""


def not_here(name):
    """Stands in for what only other router types use."""
    def stop(*_args, **_kwargs):
        raise NotImplementedError(f'{name} is not part of tl-router-ui-deco')
    return stop
