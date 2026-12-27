#!/usr/bin/env python3
"""Extract official Chromium 160.0.8195.19 tarball and sync exact Windows x64
GCS / CIPD binary toolchains + required hooks so `gn gen` & `autoninja` work cleanly.
"""

import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
import time
import winreg
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
DEPOT_TOOLS = os.path.join(ROOT, "depot_tools")
CHROMIUM_DIR = os.path.join(ROOT, "chromium")
SRC_DIR = os.path.join(CHROMIUM_DIR, "src")
DOWNLOADS_DIR = os.path.join(ROOT, "downloads")
TARBALL = os.path.join(DOWNLOADS_DIR, "chromium-160.0.8195.19.tar.xz")
FETCH_SCRIPT = os.path.join(ROOT, "fetch-resumable.py")

SKIP_GCS_PREFIXES = (
    "src/third_party/node/linux",
    "src/base/tracing/test/data",
    "src/third_party/blink/renderer/core/css/perftest_data",
    "src/tools/perf/page_sets/maps_perf_test/dataset",
    "src/third_party/opus/tests/resources",
)

SKIP_CIPD_SUBSTRINGS = (
    "linux-amd64",
    "windows-arm64",
    "win_arm64",
    "windows_386",
    "win_x86",  # skips win_x86 unless win_x86_64
)


def detect_proxy() -> str | None:
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enable, _ = winreg.QueryValueEx(key, "ProxyEnable")
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
            if enable == 1 and server and "=" not in server:
                return server if server.startswith(("http://", "https://")) else f"http://{server}"
    except Exception:
        pass
    return None


def step(msg: str) -> None:
    print(f"\n[{time.strftime('%H:%M:%S')}] === {msg} ===", flush=True)


def run_cmd(cmd: list[str], cwd: str | None = None, env: dict | None = None) -> None:
    print("  $", " ".join(cmd), flush=True)
    res = subprocess.run(cmd, cwd=cwd, env=env)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed (exit={res.returncode}): {' '.join(cmd)}")


def is_tar_magic(path: str) -> bool:
    try:
        with open(path, "rb") as f:
            head = f.read(6)
        if head.startswith(b"\xfd7zXZ\x00") or head.startswith(b"\x1f\x8b"):
            return True
    except OSError:
        return False
    return tarfile.is_tarfile(path)


def extract_tarball() -> None:
    marker = os.path.join(SRC_DIR, ".mdr_tarball_160.0.8195.19_ok")
    if os.path.isfile(marker) and os.path.isfile(os.path.join(SRC_DIR, "DEPS")):
        print("Tarball already extracted, skipping.", flush=True)
        return
    if not os.path.isfile(TARBALL):
        raise FileNotFoundError(f"Tarball not found: {TARBALL}")

    step("Step 1/4: Extracting chromium-160.0.8195.19.tar.xz -> chromium/src (takes ~3-6 min)")
    os.makedirs(SRC_DIR, exist_ok=True)
    run_cmd(["tar.exe", "-xf", TARBALL, "-C", SRC_DIR, "--strip-components=1"])
    if not os.path.isfile(os.path.join(SRC_DIR, "DEPS")):
        raise RuntimeError("Extraction finished but chromium/src/DEPS not found!")
    with open(marker, "w", encoding="utf-8") as f:
        f.write("160.0.8195.19\n")
    print("Extraction OK!", flush=True)


def load_deps():
    sys.path.insert(0, DEPOT_TOOLS)
    import gclient_eval  # type: ignore

    deps_file = os.path.join(SRC_DIR, "DEPS")
    with open(deps_file, "r", encoding="utf-8") as f:
        parsed = gclient_eval.Parse(f.read(), "DEPS")

    vars_dict = {
        "checkout_android": False,
        "checkout_chromeos": False,
        "checkout_fuchsia": False,
        "checkout_ios": False,
        "checkout_linux": False,
        "checkout_mac": False,
        "checkout_win": True,
        "checkout_arm": False,
        "checkout_arm64": False,
        "checkout_x86": False,
        "checkout_x64": True,
        "checkout_mips": False,
        "checkout_mips64": False,
        "checkout_ppc": False,
        "checkout_s390": False,
        "checkout_riscv64": False,
        "checkout_loong64": False,
        "host_os": "win",
        "host_cpu": "x64",
        "process_all_deps": False,
        "non_git_source": True,
    }
    for k, v in parsed.get("vars", {}).items():
        vars_dict[k] = v
    vars_dict["checkout_configuration"] = "small"
    vars_dict["checkout_pgo_profiles"] = False
    return gclient_eval, parsed, vars_dict


def sync_gcs(gclient_eval, parsed, vars_dict, proxy: str | None) -> None:
    step("Step 2/4: Syncing Windows x64 GCS prebuilt binaries (Clang, Rust, Node, etc.)")
    gcs_cache = os.path.join(DOWNLOADS_DIR, "gcs")
    os.makedirs(gcs_cache, exist_ok=True)

    for rel_dir, entry in parsed.get("deps", {}).items():
        if not hasattr(entry, "get") or entry.get("dep_type") != "gcs":
            continue
        if any(rel_dir.startswith(p) for p in SKIP_GCS_PREFIXES):
            continue
        cond = entry.get("condition")
        if cond and not gclient_eval.EvaluateCondition(cond, vars_dict):
            continue

        bucket = entry["bucket"]
        dest_dir = os.path.join(CHROMIUM_DIR, rel_dir.replace("/", os.sep))
        os.makedirs(dest_dir, exist_ok=True)

        for obj in entry.get("objects", []):
            ocond = obj.get("condition")
            if ocond and not gclient_eval.EvaluateCondition(ocond, vars_dict):
                continue

            obj_name = obj["object_name"]
            sha = obj["sha256sum"].lower()
            size_bytes = int(obj["size_bytes"])
            out_file = obj.get("output_file")
            stamp = os.path.join(dest_dir, f".mdr_gcs_{sha[:16]}.ok")
            if os.path.isfile(stamp):
                print(f"  [SKIP] {rel_dir} ({os.path.basename(obj_name)}) already synced", flush=True)
                continue

            url = f"https://storage.googleapis.com/{bucket}/{obj_name}"
            local_name = out_file if out_file else os.path.basename(obj_name)
            dl_path = os.path.join(gcs_cache, f"{sha[:12]}_{os.path.basename(local_name)}")

            print(f"  [GCS] {rel_dir} ({size_bytes/1048576:.1f} MiB) <- {obj_name}", flush=True)
            workers = 12 if size_bytes >= 32 * 1024 * 1024 else 4
            chunk_mb = 8 if size_bytes >= 32 * 1024 * 1024 else 4
            run_cmd([
                sys.executable, "-u", FETCH_SCRIPT,
                "--url", url,
                "--out", dl_path,
                "--size", str(size_bytes),
                "--sha256", sha,
                "--workers", str(workers),
                "--chunk-mb", str(chunk_mb),
                "--proxy", proxy or "none",
            ])

            no_extract = bool(out_file and "no-extract" in out_file)
            if not no_extract and is_tar_magic(dl_path):
                print(f"  [EXTRACT] tar -> {dest_dir}", flush=True)
                run_cmd(["tar.exe", "-xf", dl_path, "-C", dest_dir])
            elif not no_extract and zipfile.is_zipfile(dl_path):
                print(f"  [EXTRACT] zip -> {dest_dir}", flush=True)
                with zipfile.ZipFile(dl_path) as zf:
                    zf.extractall(dest_dir)
            else:
                target_file = os.path.join(dest_dir, out_file or os.path.basename(obj_name))
                os.makedirs(os.path.dirname(target_file), exist_ok=True)
                shutil.copy2(dl_path, target_file)

            with open(stamp, "w", encoding="utf-8") as f:
                f.write(sha + "\n")


def should_skip_cipd(rel_dir: str, pkg_name: str) -> bool:
    text = f"{rel_dir} {pkg_name}".lower()
    if "linux-amd64" in text or "windows-arm64" in text or "win_arm64" in text or "windows_386" in text:
        return True
    if "win_x86" in text and "win_x86_64" not in text:
        return True
    if "updater/" in text or "enterprise_companion/" in text or "variations/test_data" in text or "skia_goldctl" in text or "luci-go" in text or "resultdb" in text or "apache-" in text:
        return True
    return False


def sync_cipd(gclient_eval, parsed, vars_dict, env: dict) -> None:
    step("Step 3/4: Syncing Windows x64 CIPD build tools (gn, ninja, siso, wtl, webview2, 7z, typescript, etc.)")
    lines = ["$ParanoidMode CheckPresence", ""]
    count = 0
    for rel_dir, entry in parsed.get("deps", {}).items():
        if not hasattr(entry, "get") or entry.get("dep_type") != "cipd":
            continue
        cond = entry.get("condition")
        if cond and not gclient_eval.EvaluateCondition(cond, vars_dict):
            continue
        pkgs = []
        for p in entry.get("packages", []):
            name = p["package"].replace("${platform}", "windows-amd64")
            ver = p["version"]
            if should_skip_cipd(rel_dir, name):
                continue
            pkgs.append((name, ver))
        if not pkgs:
            continue
        lines.append(f"@Subdir {rel_dir}")
        for name, ver in pkgs:
            lines.append(f"{name} {ver}")
            count += 1
        lines.append("")

    # Also include essential Windows CIPD tools declared inside recursedeps (devtools-frontend, dawn)
    extra_cipd = [
        ("src/third_party/devtools-frontend/src/third_party/esbuild", "infra/3pp/tools/esbuild/windows-amd64", "version:3@0.28.2.chromium.2"),
        ("src/third_party/devtools-frontend/src/third_party/typescript/windows-amd64/src", "chromium/third_party/typescript/windows-amd64", "version:2@7.0.2"),
        ("src/third_party/dawn/third_party/agility-sdk/src", "chromium/third_party/agility-sdk", "version:2@1.722.0-preview"),
        ("src/third_party/dawn/tools/golang/windows-amd64", "infra/3pp/tools/go/windows-amd64", "version:3@1.26.6"),
        ("src/third_party/dawn/third_party/direct3d-warp/bin", "infra/3pp/direct3d-warp", "version:3@1.0.21.chromium.1"),
    ]
    for sub, pkg, ver in extra_cipd:
        lines.append(f"@Subdir {sub}")
        lines.append(f"{pkg} {ver}")
        lines.append("")
        count += 1

    ensure_path = os.path.join(DOWNLOADS_DIR, "windows_cipd.ensure")
    with open(ensure_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"Generated CIPD ensure file with {count} packages: {ensure_path}", flush=True)

    cipd_cache = os.path.join(DOWNLOADS_DIR, "cipd_cache")
    os.makedirs(cipd_cache, exist_ok=True)
    cipd_bat = os.path.join(DEPOT_TOOLS, "cipd.bat")
    run_cmd([cipd_bat, "ensure", "-root", CHROMIUM_DIR, "-cache-dir", cipd_cache, "-ensure-file", ensure_path], env=env)

    # Remove Linux ELF python3 leftovers from official tarball so Windows gn.exe resolves python3.exe
    py_bin = os.path.join(SRC_DIR, "third_party", "cpython3", "host", "bin")
    for leftover in ("python3", "python3.11"):
        lp = os.path.join(py_bin, leftover)
        if os.path.isfile(lp):
            os.remove(lp)


def run_hooks(env: dict, proxy: str | None) -> None:
    step("Step 4/4: Running essential Windows hooks (rc.exe, vs_toolchain, siso, LASTCHANGE)")

    # 1. rc.exe via sha1 file (direct GCS download using our reliable resumable fetcher!)
    rc_sha1_file = os.path.join(SRC_DIR, "build", "toolchain", "win", "rc", "win", "rc.exe.sha1")
    rc_exe = os.path.join(SRC_DIR, "build", "toolchain", "win", "rc", "win", "rc.exe")
    if os.path.isfile(rc_sha1_file) and not os.path.isfile(rc_exe):
        sha1 = open(rc_sha1_file, "r", encoding="utf-8").read().strip()
        url = f"https://storage.googleapis.com/chromium-browser-clang/rc/{sha1}"
        print(f"  [rc_win] Downloading rc.exe ({sha1}) ...", flush=True)
        cmd = ["curl.exe", "-sS", "-L", "--fail", "--max-time", "60", "-o", rc_exe]
        if proxy:
            cmd += ["-x", proxy]
        cmd.append(url)
        run_cmd(cmd)

    # 2. Check vs_toolchain.py (local VS 2026 + Windows 11 SDK 10.0.28000)
    run_cmd([sys.executable, os.path.join(SRC_DIR, "build", "vs_toolchain.py"), "update"], cwd=CHROMIUM_DIR, env=env)

    # 3. Verify LASTCHANGE (official tarball normally already includes it!)
    lastchange = os.path.join(SRC_DIR, "build", "util", "LASTCHANGE")
    if os.path.isfile(lastchange):
        print("  [OK] build/util/LASTCHANGE already present:", open(lastchange).read().strip(), flush=True)
    else:
        run_cmd([sys.executable, os.path.join(SRC_DIR, "build", "util", "lastchange.py"), "-o", lastchange], cwd=CHROMIUM_DIR, env=env)

    # 4. Verify key binaries exist
    step("Verifying all critical Windows build binaries")
    checks = [
        os.path.join(SRC_DIR, "buildtools", "win", "gn.exe"),
        os.path.join(SRC_DIR, "third_party", "ninja", "ninja.exe"),
        os.path.join(SRC_DIR, "third_party", "llvm-build", "Release+Asserts", "bin", "clang-cl.exe"),
        os.path.join(SRC_DIR, "third_party", "rust-toolchain", "bin", "rustc.exe"),
        os.path.join(SRC_DIR, "third_party", "node", "win", "node.exe"),
        rc_exe,
    ]
    all_ok = True
    for c in checks:
        ok = os.path.isfile(c)
        print(f"  [{'OK' if ok else 'MISSING'}] {c}", flush=True)
        if not ok:
            all_ok = False
    if not all_ok:
        raise RuntimeError("Some critical build binaries are missing! Check logs above.")
    print("\nALL CHROMIUM 160.0.8195.19 SOURCES & WINDOWS TOOLCHAINS READY!", flush=True)


def main() -> int:
    proxy = detect_proxy()
    env = os.environ.copy()
    env["PATH"] = DEPOT_TOOLS + ";" + env.get("PATH", "")
    env["DEPOT_TOOLS_WIN_TOOLCHAIN"] = "0"
    env["DEPOT_TOOLS_UPDATE"] = "0"
    env["GYP_MSVS_VERSION"] = "2026"
    env["vs2026_install"] = r"D:\Software\VS\1"
    env["GYP_MSVS_OVERRIDE_PATH"] = r"D:\Software\VS\1"
    env["WINDOWSSDKDIR"] = r"D:\Windows Kits\10"
    if proxy:
        env["HTTP_PROXY"] = proxy
        env["HTTPS_PROXY"] = proxy
        env["NO_PROXY"] = "localhost,127.0.0.1"

    extract_tarball()
    gclient_eval, parsed, vars_dict = load_deps()
    sync_gcs(gclient_eval, parsed, vars_dict, proxy)
    sync_cipd(gclient_eval, parsed, vars_dict, env)
    run_hooks(env, proxy)
    return 0


if __name__ == "__main__":
    sys.exit(main())
