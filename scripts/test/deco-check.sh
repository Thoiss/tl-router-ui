#!/bin/sh
# usage: scripts/test/deco-check.sh [name] [hostport] [image]
# Boots a clean OpenWrt with TL Router UI and the files of tl-router-ui-deco, and a
# second one that plays the Deco (fake-deco.py), then checks the chain: sign-in,
# reading, the ubus helper, its grants, a wrong password, nothing but reads. Both stay up:
#   http://127.0.0.1:<hostport>/tl-router-ui/#deco   login ut / test1234
#   docker rm -f <name> <name>-fake                  when done
# An image that has the Python packages already saves the download.
N=${1:-deco-test}
P=${2:-18081}
IMG=${3:-ghcr.io/openwrt/rootfs:x86_64-25.12.7}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
F=$N-fake
fail=0

ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1: expected '$3', got '$2'"; }
# OpenWrt's download servers sometimes cut a file off, and apk then still ends with 0.
python_packages() {
  docker exec "$1" sh -c '
    want="import requests, ssl; from cryptography.hazmat.primitives.ciphers import Cipher"
    python3 -c "$want" 2>/dev/null && exit
    for i in 1 2 3 4 5; do
      apk update >/dev/null 2>&1; apk add python3-light python3-requests python3-cryptography >/dev/null 2>&1; apk fix >/dev/null 2>&1
      python3 -c "$want" 2>/dev/null && exit
    done; exit 1' || { echo "could not install Python in $1" >&2; exit 1; }
}
files() { # the same modes as openwrt/Makefile
  docker cp "$ROOT/openwrt/files-deco/." "$1:/" >/dev/null
  docker exec "$1" sh -c 'chmod 755 /usr/sbin/tl-router-ui-deco /usr/libexec/rpcd/untangled.deco /etc/init.d/tl-router-ui-deco; chmod 644 /usr/share/rpcd/acl.d/untangled-deco.json'
}
rpc() { # rpc <session> <method> <json>, through uhttpd as the browser does
  curl -s -m 20 "http://127.0.0.1:$P/ubus" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"untangled.deco\",\"$2\",$3]}"
}
get() { python3 -I -c '
import json, sys
r = json.load(sys.stdin); r = r.get("result", [r.get("error", {}).get("code")]); d = r[1] if len(r) > 1 else r[0]
print(eval(sys.argv[1], {"d": d}))' "$1"; }
settle() { # wait for the reading that was just asked for
  for _ in $(seq 40); do
    sleep 1; S=$(rpc "$SID" status '{}')
    [ "$(echo "$S" | get 'd["tried"] > 0 and not d["running"] and d["error"] == "'"$1"'"')" = True ] && return
  done
  echo "  (no result in 40 s: $(echo "$S" | cut -c1-300))"
}

sh "$HERE/router-boot.sh" "$N" "$P" "$IMG" || exit 1
docker run -d --name "$F" "$IMG" sh -c 'mkdir -p /var/lock /var/run; while :; do [ -e /root/go ] && python3 /root/fake-deco.py; sleep 1; done' >/dev/null || exit 1
python_packages "$N"; python_packages "$F"
files "$N"; files "$F"
docker cp "$HERE/fake-deco.py" "$F:/root/" >/dev/null
docker exec "$F" touch /root/go
docker exec "$N" sh -c 'sh /etc/uci-defaults/93-tl-router-ui-deco; /etc/init.d/rpcd restart; sleep 2'
DECO=$(docker inspect "$F" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
for _ in $(seq 20); do docker logs "$F" 2>&1 | grep -q ready && break; sleep 1; done

SID=$(docker exec "$N" ubus call session login '{"username":"ut","password":"test1234"}' | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ubus_rpc_session"])')
[ -n "$SID" ] || { echo "cannot sign in" >&2; exit 1; }

echo "--- before set-up"
is "status says it is not set up" "$(rpc "$SID" status '{}' | get 'd["configured"]')" False
is "no session, no status" "$(rpc 00000000000000000000000000000000 status '{}' | get d)" -32002
is "a command as address is refused" "$(rpc "$SID" configure '{"host":"1.2.3.4;reboot","password":"x"}' | get 'd["field"]')" host
is "an empty password is refused" "$(rpc "$SID" configure "{\"host\":\"$DECO\",\"password\":\"\"}" | get 'd["field"]')" password

docker exec "$N" sh -c 'uci set rpcd.ro=login; uci set rpcd.ro.username=ro; uci set rpcd.ro.password="\$p\$root"
  uci add_list rpcd.ro.read=untangled-readonly; uci add_list rpcd.ro.write=untangled-readonly; uci commit rpcd'
RO=$(docker exec "$N" ubus call session login '{"username":"ro","password":"test1234"}' | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ubus_rpc_session"])')
is "a read-only login can sign in" "${#RO}" 32
for m in status configure refresh forget; do is "but gets no $m" "$(rpc "$RO" $m '{}' | get d)" -32002; done

echo "--- a wrong password"
rpc "$SID" configure "{\"host\":\"$DECO\",\"password\":\"wrong\"}" >/dev/null; settle login
is "it says the password is refused" "$(echo "$S" | get 'd["error"]')" login
is "it tried once" "$(docker logs "$F" 2>&1 | grep -c '^login')" 1
docker exec "$N" /usr/sbin/tl-router-ui-deco
is "the service does not try again" "$(docker logs "$F" 2>&1 | grep -c '^login')" 1

echo "--- the right password"
rpc "$SID" configure "{\"host\":\"$DECO\",\"password\":\"test1234\"}" >/dev/null; settle ''
is "no error" "$(echo "$S" | get 'd["error"]')" ''
is "4 units, the main one first" "$(echo "$S" | get '[len(d["data"]["nodes"]), d["data"]["nodes"][0]["name"]]')" "[4, 'Deco Meterkast']"
is "19 devices online" "$(echo "$S" | get 'len(d["data"]["clients"])')" 19
is "a device is on the right unit" "$(echo "$S" | get '[(c["node"][-1], c["link"], c["sure"]) for c in d["data"]["clients"] if c["name"] == "Laptop"]')" "[('2', '5 GHz', True)]"
is "without a band it is not certain" "$(echo "$S" | get 'sum(not c["sure"] for c in d["data"]["clients"])')" 3
is "and then it is still called wireless" "$(echo "$S" | get '[c["link"] for c in d["data"]["clients"] if not c["sure"]]')" "['wifi', 'wifi', 'wifi']"
is "it remembers where devices were" "$(echo "$S" | get '[len(d["last"]), d["last"]["02:c1:1e:00:00:11"]["node"]]')" "[19, '02:de:c0:00:00:02']"
is "Wi-Fi channels" "$(echo "$S" | get '[w["channel"] for w in d["data"]["wifi"]]')" '[8, 40]'
is "a unit that is off" "$(echo "$S" | get '[n["name"] for n in d["data"]["nodes"] if not n["online"]]')" "['Deco Tuinkamer']"
is "the Deco got reads only" "$(docker logs "$F" 2>&1 | grep -vcE '^(ready|login login|logout logout|read [a-z0-9_]+)$')" 0
is "it signs out" "$(docker logs "$F" 2>&1 | grep -c '^logout')" 1

echo "--- secrets"
is "no password in the answer" "$(echo "$S" | grep -cE 'test1234|SECRET')" 0
is "no Wi-Fi password in the state file" "$(docker exec "$N" grep -c SECRET /var/run/tl-router-ui-deco/state.json)" 0
is "only root reads the settings" "$(docker exec "$N" ls -l /etc/untangled-deco.json /var/run/tl-router-ui-deco/state.json | cut -c1-10 | sort -u)" '-rw-------'
is "the browser cannot read the settings file" "$(docker exec "$N" ubus call file read "{\"ubus_rpc_session\":\"$SID\",\"path\":\"/etc/untangled-deco.json\"}" 2>&1 | grep -c -i 'denied')" 1
is "a new address needs the password again" "$(rpc "$SID" configure '{"host":"192.0.2.1","password":""}' | get 'd["field"]')" password

echo "--- the Deco goes away"
docker exec "$F" rm /root/go; docker exec "$F" sh -c 'kill $(pgrep -f fake-deco.py)'
rpc "$SID" refresh '{}' >/dev/null; settle unreachable
is "it says so" "$(echo "$S" | get 'd["error"]')" unreachable
is "the last list stays" "$(echo "$S" | get 'len(d["data"]["clients"])')" 19
docker exec "$F" touch /root/go; sleep 3
rpc "$SID" refresh '{}' >/dev/null; settle ''
is "and it recovers" "$(echo "$S" | get 'd["error"]')" ''

echo "--- disconnect"
rpc "$SID" forget '{}' >/dev/null
is "settings are gone" "$(docker exec "$N" ls /etc/untangled-deco.json 2>/dev/null | wc -l)" 0
is "status says it is not set up" "$(rpc "$SID" status '{}' | get 'd["configured"]')" False

[ $fail = 0 ] && echo "=== DECO OK ===" || echo "=== DECO FAILURES ==="
echo "try it: http://127.0.0.1:$P/tl-router-ui/#deco  (ut / test1234)   pretend Deco: $DECO, password test1234"
exit $fail
