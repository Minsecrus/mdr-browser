#!/bin/sh
# Adapted from Rave's deploy/stack/chat/bridge-start.sh (MIT, see LICENSE.rave).
# Each container sees only its own appservice configuration. There is no
# account-wide double puppeting or provisioning endpoint.
set -eu
: "${BRIDGE:?}"
CFG=${CHAT_CONFIG_DIR:-/config}
DATA=${BRIDGE_DATA:-/data}
. "$CFG/bridge.env"
BIN=${BRIDGE_BIN:-/usr/bin/$BINARY}
HOMESERVER_URL=http://matrix:8008
LISTEN=0.0.0.0
export BRIDGE SERVER_NAME OWNER_MXID PORT AS_TOKEN HS_TOKEN HOMESERVER_URL BRIDGE_URL LISTEN DATA

cp "$CFG/registration.yaml" "$DATA/registration.yaml"
[ -f "$DATA/config.yaml" ] || "$BIN" -e -c "$DATA/config.yaml"

yq -I4 e -i '
  .homeserver.address = strenv(HOMESERVER_URL) |
  .homeserver.domain = strenv(SERVER_NAME) |
  .homeserver.software = "standard" |
  .appservice.address = strenv(BRIDGE_URL) |
  .appservice.public_address = "" |
  .appservice.hostname = strenv(LISTEN) |
  .appservice.port = env(PORT) |
  .appservice.id = strenv(BRIDGE) |
  .appservice.bot.username = strenv(BRIDGE) + "bot" |
  .appservice.username_template = strenv(BRIDGE) + "_{{.}}" |
  .appservice.bot.avatar = "" |
  .appservice.as_token = strenv(AS_TOKEN) |
  .appservice.hs_token = strenv(HS_TOKEN) |
  .database.type = "sqlite3-fk-wal" |
  .database.uri = "file:" + strenv(DATA) + "/mautrix-" + strenv(BRIDGE) + ".db?_txlock=immediate" |
  .bridge.permissions = {} |
  .bridge.permissions[strenv(OWNER_MXID)] = "user" |
  .provisioning.shared_secret = "disable" |
  .matrix.federate_rooms = false |
  .matrix.message_status_events = true |
  .encryption.allow = false |
  .encryption.default = false |
  .encryption.require = false |
  .double_puppet.servers = {} |
  .double_puppet.secrets = {} |
  .logging.min_level = "info" |
  .logging.writers = [{"type": "stdout", "format": "pretty"}] |
  .backfill.enabled = true |
  .backfill.max_initial_messages = 100 |
  .backfill.max_catchup_messages = 500 |
  .backfill.threads.max_initial_messages = 50 |
  .backfill.queue.enabled = false
' "$DATA/config.yaml"
export WA_TEMPLATE='{{or .BusinessName .PushName .Phone .RedactedPhone "Unknown user"}}'
export SIGNAL_TEMPLATE='{{or .ProfileName .PhoneNumber .Username "Unknown user"}}'
case $BRIDGE in
  whatsapp) yq -I4 e -i '
    .network.displayname_template = strenv(WA_TEMPLATE) |
    .network.history_sync.max_initial_conversations = 100 |
    .network.history_sync.request_full_sync = false
  ' "$DATA/config.yaml" ;;
  signal) yq -I4 e -i '
    .network.device_name = "MDR Browser" |
    .network.displayname_template = strenv(SIGNAL_TEMPLATE)
  ' "$DATA/config.yaml" ;;
  telegram)
    # The app id and hash from my.telegram.org (.env).
    : "${TELEGRAM_API_ID:?TELEGRAM_API_ID is not set}" "${TELEGRAM_API_HASH:?TELEGRAM_API_HASH is not set}"
    export TELEGRAM_API_ID TELEGRAM_API_HASH
    yq -I4 e -i '
    .network.api_id = env(TELEGRAM_API_ID) |
    .network.api_hash = strenv(TELEGRAM_API_HASH) |
    .network.device_info.device_model = "MDR Browser" |
    .network.contact_names = false |
    .network.displayname_template = "{{ if .Deleted }}Deleted account{{ else }}{{ .FullName }}{{ end }}" |
    .network.sync.update_limit = 100 |
    .network.sync.create_limit = 100 |
    .network.sync.direct_chats = true
  ' "$DATA/config.yaml" ;;
  gmessages) yq -I4 e -i '
    .network.device_meta.os = "MDR Browser" |
    .network.initial_chat_sync_count = 100
  ' "$DATA/config.yaml" ;;
  facebook|instagram) yq -I4 e -i '
    .network.displayname_template = "{{or .DisplayName .Username \"Unknown user\"}}"
  ' "$DATA/config.yaml" ;;
  slack) yq -I4 e -i '
    .network.displayname_template = "{{or .Profile.DisplayName .Profile.RealName .Name}}{{if .IsBot}} (bot){{end}}"
  ' "$DATA/config.yaml" ;;
  linkedin) yq -I4 e -i '
    .network.displayname_template = "{{ with .Organization }}{{ . }}{{ else }}{{ .FirstName }} {{ .LastName }}{{ end }}" |
    .network.sync.create_limit = 100
  ' "$DATA/config.yaml" ;;
  bluesky) yq -I4 e -i '.network.displayname_template = "{{or .DisplayName .Handle}}"' "$DATA/config.yaml" ;;
  twitter) yq -I4 e -i '
    .network.displayname_template = "{{ .DisplayName }}" |
    .network.conversation_sync_limit = 100
  ' "$DATA/config.yaml" ;;
esac

# The upstream entrypoint sets correct database ownership and drops privileges.
[ "${1:-}" != "--prepare-only" ] || exit 0
exec /docker-run.sh
