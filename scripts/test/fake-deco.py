#!/usr/bin/python3
"""A pretend Deco with made-up units and devices, to test tl-router-ui-deco.

Runs in an OpenWrt container with the tl-router-ui-deco files (deco-check.sh does
this). It speaks the encrypted protocol of the real thing, over http on port 80.
The password is test1234. Every operation it gets is printed.
"""
import json
import re
import secrets
import sys
from base64 import b64decode, b64encode
from hashlib import md5
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, '/usr/lib/tl-router-ui-deco')
from Crypto.Cipher import AES  # noqa: E402

PASSWORD = 'test1234'


def prime(bits):
    while True:
        n = secrets.randbits(bits) | 1 | 3 << (bits - 2)
        if n % 65537 != 1 and all(pow(a, n - 1, n) == 1 for a in (2, 3, 5, 7, 11, 13)):
            return n


def key(bits):
    p, q = prime(bits // 2), prime(bits // 2)
    return p * q, pow(65537, -1, (p - 1) * (q - 1)), bits // 8


PWD, SIGN = key(1024), key(512)     # the sizes of a real Deco


def rsa(k, hexed):
    n, d, size = k
    out = b''
    for i in range(0, len(hexed), size * 2):
        block = pow(int(hexed[i:i + size * 2], 16), d, n).to_bytes(size, 'big')
        assert block[:2] == b'\0\2', 'bad padding'
        out += block[block.index(b'\0', 2) + 1:]
    return out.decode()


def b64(s):
    return b64encode(s.encode()).decode()


UNITS = [('02-DE-C0-00-00-01', 'Meterkast', 'X50', 'master'), ('02-DE-C0-00-00-02', 'Zolder', 'X50', 'slave'),
         ('02-DE-C0-00-00-03', 'Woonkamer', 'X50', 'slave'), ('02-DE-C0-00-00-04', 'Tuinkamer', 'M4R', 'slave')]
NAMES = ['Telefoon', 'Laptop', 'Televisie', 'Printer', 'Thermostaat', 'Deurbel', 'Tablet', 'Stekker', 'Speaker', 'Stofzuiger',
         'Spelcomputer', 'Wasmachine', 'Hue Bridge', 'Weerstation', '<b>Café</b> & "co"', 'Lamp gang', 'Lamp keuken', 'Camera', 'E-reader', 'Zonnepanelen']


def answer(path, form, op, params):
    if op != 'read':
        return {'error_code': -1, 'msg': 'the test expects reads only'}
    if form == 'device_list':
        return {'device_list': [{
            'mac': m, 'custom_nickname': b64('Deco ' + n), 'nickname': 'x', 'device_model': model, 'role': role, 'device_ip': f'192.168.1.{20 + i}',
            'software_ver': '1.11.1 Build 1', 'group_status': 'connected' if i < 3 else 'disconnected', 'inet_status': 'online',
            'connection_type': None if role == 'master' else ['wired'] if i == 1 else ['band5'], 'signal_level': {'band2_4': '2', 'band5': '3'}
        } for i, (m, n, model, role) in enumerate(UNITS)]}
    if form == 'client_list':
        unit = [u[0] for u in UNITS].index(params['device_mac'])
        return {'client_list': [{
            'mac': f'02-C1-1E-00-00-{i + 16:02X}', 'name': b64(n), 'ip': f'192.168.1.{100 + i}', 'online': i != 19, 'interface': 'guest' if i == 6 else 'main',
            'wire_type': 'wired' if i == 12 else 'wireless', 'connection_type': 'wired' if i == 12 else 'UNKNOWN' if i % 5 == 4 else 'band5' if i % 2 else 'band2_4',
            'down_speed': i * 7 % 40, 'up_speed': i % 4
        } for i, n in enumerate(NAMES) if i % 3 == unit]}
    if form == 'wlan':
        host = {'ssid': b64('Thuis'), 'password': b64('SECRET-WIFI'), 'enable': True}
        guest = {'ssid': b64('Gasten'), 'password': b64('SECRET-WIFI'), 'enable': False}
        return {'band2_4': {'host': {**host, 'channel': 8, 'channel_width': 'HT20'}, 'guest': guest},
                'band5_1': {'host': {**host, 'channel': 40, 'channel_width': 'HT80'}, 'guest': guest}}
    if form == 'performance':
        return {'cpu_usage': 0.14, 'mem_usage': 0.47}
    if form == 'mode':
        return {'workmode': 'FAP', 'sysmode': 'AP'}
    return None


class Deco(BaseHTTPRequestHandler):
    session = None

    def log_message(self, *_):
        pass

    def send(self, value, code=200):
        raw = json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        if self.session_cookie:
            self.send_header('Set-Cookie', 'sysauth=abc; path=/')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        self.session_cookie = False
        url = urlparse(self.path)
        form = parse_qs(url.query).get('form', [''])[0]
        body = parse_qs(self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode())
        if form == 'keys':
            return self.send({'error_code': 0, 'result': {'username': '', 'password': ['%x' % PWD[0], '10001']}})
        if form == 'auth':
            return self.send({'error_code': 0, 'result': {'seq': 1000, 'key': ['%x' % SIGN[0], '10001']}})
        sign = dict(p.split('=', 1) for p in rsa(SIGN, body['sign'][0]).split('&'))
        assert int(sign['s']) == 1000 + len(body['data'][0]), 'bad sequence'
        if form == 'login':
            Deco.session = (sign['k'].encode(), sign['i'].encode())
        k, iv = Deco.session
        plain = AES.new(k, AES.MODE_CBC, iv).decrypt(b64decode(body['data'][0]))
        data = json.loads(plain[:-plain[-1]])
        op, params = data.get('operation'), data.get('params') or {}
        print(f'{op} {form}', flush=True)
        if form == 'login':
            good = rsa(PWD, params['password']) == PASSWORD and sign['h'] == md5(('admin' + PASSWORD).encode()).hexdigest()
            self.session_cookie = good
            out = {'error_code': 0, 'result': {'stok': 'tok'}} if good else {'error_code': -5002, 'result': {'attemptsAllowed': 9}}
        elif form == 'logout':
            out = {'error_code': 0, 'result': {}}
        else:
            assert re.search(r'stok=tok/', url.path)
            found = answer(url.path, form, op, params)
            out = {'error_code': 1, 'msg': 'no such callback'} if found is None else found if 'error_code' in found else {'error_code': 0, 'result': found}
        raw = json.dumps(out).encode()
        raw += bytes([16 - len(raw) % 16]) * (16 - len(raw) % 16)
        self.send({'data': b64encode(AES.new(k, AES.MODE_CBC, iv).encrypt(raw)).decode()})


print('ready', flush=True)
ThreadingHTTPServer(('0.0.0.0', 80), Deco).serve_forever()
