"""Validate the selected Compose services without printing any secrets."""
import argparse
import json
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BRIDGES = ("whatsapp", "signal", "telegram", "gmessages", "slack", "facebook",
           "instagram", "linkedin", "bluesky", "twitter")


def require(valid, message):
    if not valid:
        raise ValueError(message)


def compose(*args):
    exe = ["docker", "compose"] if shutil.which("docker") else ["docker-compose"]
    proc = subprocess.run([*exe, *args], capture_output=True, cwd=ROOT, check=False)
    require(proc.returncode == 0, "Compose failed. Run docker compose config --quiet or check the Docker daemon.")
    return proc.stdout.decode("utf-8")


def verify(services):
    init = services["chat-init"]
    env = init["environment"]
    port = int(env["MATRIX_PORT"])
    require(1024 <= port <= 65535, "MATRIX_PORT must be 1024..65535")
    ids = [] if env["CHAT_BRIDGES"] == "none" else env["CHAT_BRIDGES"].split(",")
    require(len(ids) == len(set(ids)) and set(ids) <= set(BRIDGES), "Invalid CHAT_BRIDGES list")
    expected = {"chat-init", "matrix-admin", "matrix", *("mautrix-" + key for key in ids)}
    require(set(services) == expected, "CHAT_BRIDGES and the active Compose profiles differ. Check .env")
    for name, service in services.items():
        if name != "matrix":
            require(not service.get("ports"), "Unexpected public port on " + name)
        else:
            ports = service["ports"]
            require(len(ports) == 1 and ports[0]["host_ip"] == "127.0.0.1" and
                    int(ports[0]["published"]) == port and ports[0]["target"] == 8008,
                    "Matrix must bind to the configured loopback port")
    require(services["matrix-admin"]["logging"]["driver"] == "none", "Bootstrap logging must be disabled")
    volumes = {v["target"]: v["source"] for v in init["volumes"]}
    for key in ids:
        srv = services["mautrix-" + key]
        require(srv["environment"]["BRIDGE"] == key, "Wrong service name for " + key)
        mounts = {v["target"]: v for v in srv["volumes"]}
        require(set(mounts) == {"/stack/bridge-start.sh", "/config", "/data"}
                and mounts["/config"]["read_only"]
                and volumes["/bridges/" + key] == mounts["/config"]["source"] == key + "-config"
                and mounts["/data"]["source"] == key + "-data", "Check volume isolation for " + key)
        if key == "telegram":
            require(re.fullmatch("[1-9][0-9]{0,9}", env["TELEGRAM_API_ID"]) and
                    re.fullmatch("[a-fA-F0-9]{32}", env["TELEGRAM_API_HASH"]),
                    "Set TELEGRAM_API_ID and TELEGRAM_API_HASH before enabling Telegram")
    return port, ids


def live_check(port, ids):
    running = set(compose("ps", "--services", "--filter", "status=running").splitlines())
    expected = {"matrix", *("mautrix-" + key for key in ids)}
    require(expected == running, "Running services differ: " + " ".join(sorted(expected ^ running)))
    # Never use a system proxy for this local readiness probe.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    base = f"http://127.0.0.1:{port}/_matrix/client/"
    for path, field in (("versions", "versions"), ("v3/login", "flows")):
        with opener.open(base + path, timeout=5) as response:
            data = json.load(response)
        require(data.get(field), "No Matrix response at " + path)
    require(any(flow.get("type") == "m.login.password" for flow in data["flows"]),
            "Password login is unavailable")
    print("Matrix answered. Selected containers are running. Remote sign-ins were not tested.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Check the containers and loopback Matrix API")
    args = parser.parse_args()
    require((ROOT / ".env").is_file(), "Copy .env.example to .env and select CHAT_BRIDGES")
    port, ids = verify(json.loads(compose("config", "--format", "json"))["services"])
    print(f"Configuration OK: http://127.0.0.1:{port} / mdr")
    for key in ids:
        print(f"  @{key}bot:127.0.0.1:{port}")
    if args.live:
        live_check(port, ids)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f"Check failed: {error}", file=sys.stderr)
        sys.exit(1)
