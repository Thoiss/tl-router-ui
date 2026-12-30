from collections import namedtuple

_PublicKey = namedtuple('_PublicKey', 'n e')


def construct(parts):
    return _PublicKey(*parts)
