#!/bin/sh
# Adapted from Rave's deploy/stack/chat/init.sh (MIT, see LICENSE.rave).
# The homeserver is the only service published on the local loopback port.
# Only this offline initializer sees both server config and bridge volumes.
set -eu
set -f
umask 077

CFG=${CHAT_CONFIG_DIR:-/chat-config}
BRIDGE_ROOT=${CHAT_BRIDGE_ROOT:-/bridges}
HS_DATA=${CHAT_HS_DATA:-/hs-data}
HS_DATABASE=/var/lib/continuwuity
PORT=${MATRIX_PORT:-18080}
case "$PORT" in
  *[!0-9]*|0*) echo "Invalid MATRIX_PORT" >&2; exit 1 ;;
esac
if [ "${#PORT}" -gt 5 ] || [ "$PORT" -lt 1024 ] || [ "$PORT" -gt 65535 ]; then
  echo "MATRIX_PORT must be 1024..65535" >&2; exit 1
fi
SERVER_NAME=127.0.0.1:$PORT
OWNER=mdr
ADMIN_LOCALPART=_mdr_admin

# id | appservice port | binary
KNOWN_BRIDGES='whatsapp|29318|mautrix-whatsapp
signal|29328|mautrix-signal
telegram|29317|mautrix-telegram
gmessages|29336|mautrix-gmessages
slack|29335|mautrix-slack
facebook|29319|mautrix-meta
instagram|29330|mautrix-meta
linkedin|29341|mautrix-linkedin
bluesky|29340|mautrix-bluesky
twitter|29327|mautrix-twitter'

fail() { echo "chat-init: $*" >&2; exit 1; }
# Require an exact list. An undeployed or misspelled network must not be
# reported as configured.
WANTED=${CHAT_BRIDGES:-none}
[ "$WANTED" != none ] || WANTED=""
case "$WANTED" in *[!a-z,]*|,*|*,|*,,*) fail "invalid CHAT_BRIDGES" ;; esac
NAMES=""
for id in $(printf '%s' "$WANTED" | tr ',' ' '); do
  printf '%s\n' "$KNOWN_BRIDGES" | grep -q "^$id|" || fail "unknown bridge $id"
  case " $NAMES " in *" $id "*) fail "duplicate bridge $id" ;; esac
  if [ "$id" = telegram ]; then
    printf '%s\n' "${TELEGRAM_API_ID:-}" | grep -Eq '^[1-9][0-9]{0,9}$' || fail "set TELEGRAM_API_ID"
    printf '%s\n' "${TELEGRAM_API_HASH:-}" | grep -Eq '^[a-fA-F0-9]{32}$' || fail "set TELEGRAM_API_HASH"
  fi
  NAMES="$NAMES $id"
done

[ -d "$HS_DATA" ] || fail "missing Matrix volume"
HS_CONTENT=$(ls -A "$HS_DATA")
mkdir -p "$CFG/secrets"
if [ -s "$CFG/server-name" ]; then
  [ "$(cat "$CFG/server-name")" = "$SERVER_NAME" ] || fail "restore the original MATRIX_PORT"
elif [ -n "$HS_CONTENT" ]; then
  fail "restore the original chat-config volume with matrix-data"
else
  printf '%s\n' "$SERVER_NAME" >"$CFG/server-name"
fi

secret() {
  f=$CFG/secrets/$1
  if [ ! -s "$f" ]; then
    head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40 >"$f.tmp"
    [ "$(wc -c <"$f.tmp")" -eq 40 ] || fail "no randomness"
    mv "$f.tmp" "$f"
  fi
  cat "$f"
}

put() {
  cat >"$1.tmp"
  mv "$1.tmp" "$1"
}

esc_domain=$(printf '%s' "$SERVER_NAME" | sed 's/\./\\./g')
admin_cmds=""
while IFS='|' read -r id port binary; do
  dir="$BRIDGE_ROOT/$id"
  mkdir -p "$dir"
  case " $NAMES " in
    *" $id "*) ;;
    *)
      # Continuwuity persists registrations, including tokens, across restarts.
      # Unregistering a missing ID would fail the next boot. Install a null
      # endpoint first so this also works after an interrupted first start.
      if [ -s "$dir/registration.yaml" ]; then
        admin_cmds="$admin_cmds'''appservices register
\`\`\`
$(sed 's/^url:.*/url: null/' "$dir/registration.yaml")
\`\`\`''',
\"appservices unregister $id\",
"
        # Do not let a disabled Compose profile reuse its previous settings.
        printf '%s\n' 'echo "Bridge disabled in CHAT_BRIDGES" >&2; exit 1' | put "$dir/bridge.env"
      fi
      continue ;;
  esac

  as_token=$(secret "${id}_as_token")
  hs_token=$(secret "${id}_hs_token")
  sender=$(secret "${id}_sender" | tr 'A-Z' 'a-z')
  bridge_url=http://mautrix-$id:$port
  put "$dir/registration.yaml" <<EOF
id: $id
url: $bridge_url
as_token: "$as_token"
hs_token: "$hs_token"
sender_localpart: "$sender"
rate_limited: false
namespaces:
  users:
  - regex: '^@${id}bot:${esc_domain}\$'
    exclusive: true
  - regex: '^@${id}_.*:${esc_domain}\$'
    exclusive: true
  aliases: []
  rooms: []
de.sorunome.msc2409.push_ephemeral: true
receive_ephemeral: true
EOF

  put "$dir/bridge.env" <<EOF
SERVER_NAME='$SERVER_NAME'
OWNER_MXID='@$OWNER:$SERVER_NAME'
PORT='$port'
AS_TOKEN='$as_token'
HS_TOKEN='$hs_token'
BINARY='$binary'
BRIDGE_URL='$bridge_url'
EOF
  # Continuwuity replaces a previous registration with the same ID.
  admin_cmds="$admin_cmds'''appservices register
\`\`\`
$(cat "$dir/registration.yaml")
\`\`\`''',
"
done <<EOF
$KNOWN_BRIDGES
EOF

hs_config() {
  cat <<EOF
[global]
server_name = "$SERVER_NAME"
database_path = "$1"
address = ["0.0.0.0"]
port = 8008
allow_federation = false
trusted_servers = []
allow_announcements_check = false
allow_registration = false
max_request_size = 52428800
new_user_displayname_suffix = ""
admin_execute = [
$2]
admin_execute_errors_ignore = false
EOF
}

hs_config "$HS_DATABASE" "$admin_cmds" | put "$CFG/continuwuity.toml"
if [ -z "$HS_CONTENT" ]; then
  # Continuwuity makes its first user an admin. Never give that role to the
  # normal client account. Do not stream these credentials to compose logs.
  admin_password=$(secret admin_password)
  owner_password=$(secret initial_password)
  hs_config "$HS_DATABASE" "\"users create-user $ADMIN_LOCALPART $admin_password\",
\"users create-user $OWNER $owner_password\",
\"server shutdown\",
" | put "$CFG/continuwuity-admin.toml"
else
  # On restarts, do not open the active Matrix database a second time.
  hs_config "/noop/db" "\"server shutdown\",
" | put "$CFG/continuwuity-admin.toml"
fi
echo "chat-init: @$OWNER:$SERVER_NAME, bridges:${NAMES:- none}"
