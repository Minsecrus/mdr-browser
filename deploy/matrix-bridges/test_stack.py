"""Offline wiring tests. Requires Compose v2, sh, mikefarah/yq v4, PyYAML and Python 3.11+.

If MDR_TEMPLATE_DIR is supplied, also apply the yq rules to local copies of
mautrix's bridge-template.yaml and <network>.yaml config examples.
"""
import json
import os
import re
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

import yaml

from check import BRIDGES, ROOT, compose, verify


class StackTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.hs = self.base / "hs"
        self.hs.mkdir()
        self.cfg = self.base / "config"
        self.bridges = self.base / "bridges"
        self.env = dict(os.environ, CHAT_BRIDGES=",".join(BRIDGES), MATRIX_PORT="18080",
                        TELEGRAM_API_ID="123456", TELEGRAM_API_HASH="1" * 32,
                        CHAT_CONFIG_DIR=self.cfg.as_posix(), CHAT_BRIDGE_ROOT=self.bridges.as_posix(),
                        CHAT_HS_DATA=self.hs.as_posix())

    def invoke(self, *args, **env):
        return subprocess.run(["sh", *args], cwd=ROOT, env={**self.env, **env},
                              capture_output=True, text=True, check=False)

    def initialize(self, **env):
        result = self.invoke("init.sh", **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        hs = tomllib.loads((self.cfg / "continuwuity.toml").read_text())["global"]
        self.assertFalse(hs["allow_federation"])
        self.assertFalse(hs["allow_registration"])
        return hs["admin_execute"]

    def test_compose_profiles(self):
        # Compose reads explicit --env-file instead of the operator's .env.
        env = self.base / "settings"
        for keys in (["signal", "whatsapp"], [], list(BRIDGES)):
            value = ",".join(keys) if keys else "none"
            env.write_text("CHAT_BRIDGES=" + value + "\nCOMPOSE_PROFILES=${CHAT_BRIDGES}\n"
                           "TELEGRAM_API_ID=123456\nTELEGRAM_API_HASH=" + "a" * 32 + "\n")
            services = json.loads(compose("--env-file", str(env), "config", "--format", "json"))["services"]
            self.assertEqual(verify(services), (18080, keys))
            if keys:
                del services["mautrix-" + keys[0]]
                self.assertRaises(ValueError, verify, services)

    def test_config_and_restart(self):
        first = self.initialize()
        self.assertEqual(len(first), len(BRIDGES))
        bootstrap = self.cfg / "continuwuity-admin.toml"
        cmds = tomllib.loads(bootstrap.read_text())["global"]["admin_execute"]
        self.assertEqual(len(cmds), 3)
        self.assertTrue(cmds[0].startswith("users create-user _mdr_admin "))
        self.assertTrue(cmds[1].startswith("users create-user mdr "))
        self.assertEqual(cmds[-1], "server shutdown")
        self.assertFalse(cmds[0].split()[-1] == cmds[1].split()[-1])
        self.assertEqual(len(cmds[1].split()[-1]), 40)
        (self.hs / "db").touch()
        self.assertTrue(first == self.initialize())
        self.assertEqual(tomllib.loads(bootstrap.read_text())["global"]["admin_execute"], ["server shutdown"])
        disabled = self.initialize(CHAT_BRIDGES="none")
        self.assertEqual(len(disabled), 2 * len(BRIDGES))
        for key in BRIDGES:
            self.assertIn("appservices unregister " + key, disabled)
        self.assertTrue(all("url: null" in cmd for cmd in disabled if cmd.startswith("appservices register")))
        single = self.initialize(CHAT_BRIDGES="signal")
        self.assertEqual(len(single), 2 * len(BRIDGES) - 1)
        self.assertNotIn("appservices unregister signal", single)
        for invalid in ({"CHAT_BRIDGES": "unknown"}, {"CHAT_BRIDGES": "signal,signal"},
                        {"CHAT_BRIDGES": "signal,,twitter"}, {"MATRIX_PORT": "18081"},
                        {"TELEGRAM_API_ID": ""}, {"TELEGRAM_API_HASH": ""}):
            self.assertNotEqual(self.invoke("init.sh", **invalid).returncode, 0)

    def test_bridge_configs(self):
        commands = self.initialize()
        tokens = set()
        for key in BRIDGES:
            folder = self.bridges / key
            data = self.base / ("data-" + key)
            data.mkdir()
            config = data / "config.yaml"
            template = "{}"
            if path := os.getenv("MDR_TEMPLATE_DIR"):
                network = "meta" if key in ("facebook", "instagram") else key
                template = (Path(path) / "bridge-template.yaml").read_text(encoding="utf-8")
                template += "\nnetwork:\n" + "\n".join("  " + line for line in
                    (Path(path) / (network + ".yaml")).read_text(encoding="utf-8").splitlines())
            config.write_text(template, encoding="utf-8")
            result = self.invoke("bridge-start.sh", "--prepare-only", BRIDGE=key,
                                 CHAT_CONFIG_DIR=folder.as_posix(), BRIDGE_DATA=data.as_posix())
            self.assertEqual(result.returncode, 0, result.stderr)
            cfg = yaml.safe_load(config.read_text(encoding="utf-8"))
            reg_text = (data / "registration.yaml").read_text()
            reg = yaml.safe_load(reg_text)
            self.assertTrue(any(reg_text.strip() in command for command in commands))
            self.assertEqual(cfg["bridge"]["permissions"], {"@mdr:127.0.0.1:18080": "user"})
            self.assertFalse(cfg["double_puppet"]["secrets"])
            self.assertEqual(cfg["provisioning"]["shared_secret"], "disable")
            self.assertEqual(cfg["appservice"]["bot"]["username"], key + "bot")
            self.assertEqual(cfg["homeserver"]["domain"], "127.0.0.1:18080")
            self.assertEqual(reg["url"], f'http://mautrix-{key}:{cfg["appservice"]["port"]}')
            self.assertEqual(reg["url"], cfg["appservice"]["address"])
            for field in ("as_token", "hs_token"):
                self.assertTrue(cfg["appservice"][field] == reg[field])
                tokens.add(reg[field])
            users = reg["namespaces"]["users"]
            self.assertTrue(re.fullmatch(users[0]["regex"], f"@{key}bot:127.0.0.1:18080"))
            self.assertTrue(re.fullmatch(users[1]["regex"], f"@{key}_1:127.0.0.1:18080"))
            self.assertFalse(any(re.fullmatch(u["regex"], "@mdr:127.0.0.1:18080") for u in users))
        self.assertEqual(len(tokens), len(BRIDGES) * 2)


if __name__ == "__main__":
    unittest.main()
