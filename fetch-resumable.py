#!/usr/bin/env python3
"""True 8 MiB chunk-resumable multi-stream HTTP downloader using curl.exe.

Every completed 8 MiB chunk is verified for exact byte length and persisted on disk,
so proxy drops, crashes, or switching nodes NEVER lose already-downloaded chunks.
"""

import argparse
import concurrent.futures
import hashlib
import math
import os
import subprocess
import sys
import threading
import time
import urllib.request
import winreg

CHUNK_SIZE = 8 * 1024 * 1024  # 8 MiB per chunk


def detect_wininet_proxy() -> str | None:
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


def get_remote_size(url: str, proxy: str | None) -> int:
    cmd = ["curl.exe", "-sSI", "-L", "--connect-timeout", "15", "--max-time", "30"]
    if proxy:
        cmd += ["-x", proxy]
    cmd.append(url)
    out = subprocess.check_output(cmd, text=True, stderr=subprocess.STDOUT)
    length = None
    for line in out.splitlines():
        if line.lower().startswith("content-length:"):
            val = line.split(":", 1)[1].strip()
            if val.isdigit():
                length = int(val)
    if not length:
        raise RuntimeError(f"Could not determine Content-Length for {url}:\n{out}")
    return length


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            buf = f.read(4 * 1024 * 1024)
            if not buf:
                break
            h.update(buf)
    return h.hexdigest().lower()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, default=0, help="Expected total size in bytes (optional)")
    ap.add_argument("--sha256", default="", help="Expected SHA256 hex digest (optional)")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--chunk-mb", type=int, default=8)
    ap.add_argument("--proxy", default="auto", help="Proxy URL, 'auto', or 'none'")
    args = ap.parse_args()

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    chunk_size = args.chunk_mb * 1024 * 1024

    if args.proxy == "auto":
        proxy = detect_wininet_proxy()
    elif args.proxy == "none":
        proxy = None
    else:
        proxy = args.proxy

    total_size = args.size or get_remote_size(args.url, proxy)
    expected_sha = args.sha256.strip().lower()

    # Skip if final file already exists and matches
    if os.path.isfile(out_path) and os.path.getsize(out_path) == total_size:
        if not expected_sha:
            print(f"[DONE] Already downloaded: {out_path} ({total_size} bytes)", flush=True)
            return 0
        print(f"[VERIFY] Checking existing file SHA256: {out_path} ...", flush=True)
        got = sha256_file(out_path)
        if got == expected_sha:
            print(f"[DONE] Verified existing file SHA256 OK: {got}", flush=True)
            return 0
        print(f"[WARN] Existing file SHA256 mismatch ({got}), re-downloading.", flush=True)

    chunks_dir = out_path + ".chunks"
    os.makedirs(chunks_dir, exist_ok=True)

    num_chunks = math.ceil(total_size / chunk_size)
    pending: list[tuple[int, int, int, int]] = []
    already_bytes = 0
    already_chunks = 0

    for idx in range(num_chunks):
        start = idx * chunk_size
        end = min(total_size - 1, start + chunk_size - 1)
        expected_len = end - start + 1
        part_path = os.path.join(chunks_dir, f"part_{idx:05d}.bin")
        if os.path.isfile(part_path) and os.path.getsize(part_path) == expected_len:
            already_bytes += expected_len
            already_chunks += 1
        else:
            pending.append((idx, start, end, expected_len))

    print(
        f"[START] {os.path.basename(out_path)} | total={total_size/1048576:.1f} MiB | "
        f"chunks={num_chunks} ({args.chunk_mb} MiB/chunk) | workers={args.workers} | "
        f"resumed={already_chunks}/{num_chunks} ({already_bytes/1048576:.1f} MiB) | proxy={proxy or 'direct'}",
        flush=True,
    )

    lock = threading.Lock()
    done_chunks = already_chunks
    done_bytes = already_bytes
    session_bytes = 0
    retries_total = 0
    t0 = time.monotonic()
    last_report = t0

    def report(force: bool = False) -> None:
        nonlocal last_report
        now = time.monotonic()
        if not force and (now - last_report) < 5.0:
            return
        last_report = now
        elapsed = max(0.001, now - t0)
        rate = session_bytes / elapsed  # B/s
        rem_bytes = total_size - done_bytes
        eta_min = (rem_bytes / rate / 60.0) if rate > 1024 else 999.9
        pct = (done_bytes / total_size) * 100.0
        print(
            f"[{time.strftime('%H:%M:%S')}] {done_chunks}/{num_chunks} chunks | "
            f"{done_bytes/1048576:.1f}/{total_size/1048576:.1f} MiB ({pct:.1f}%) | "
            f"avg {rate/1048576:.2f} MiB/s | retries={retries_total} | ETA {eta_min:.1f}m",
            flush=True,
        )

    def fetch_chunk(task: tuple[int, int, int, int]) -> None:
        nonlocal done_chunks, done_bytes, session_bytes, retries_total
        idx, start, end, expected_len = task
        part_path = os.path.join(chunks_dir, f"part_{idx:05d}.bin")
        tmp_path = os.path.join(chunks_dir, f"part_{idx:05d}.tmp")

        max_attempts = 25
        for attempt in range(1, max_attempts + 1):
            cur_proxy = detect_wininet_proxy() if args.proxy == "auto" else proxy
            cmd = [
                "curl.exe",
                "-sS",
                "-L",
                "--fail",
                "-r",
                f"{start}-{end}",
                "--connect-timeout",
                "15",
                "--max-time",
                "120",
                "--speed-limit",
                "15000",
                "--speed-time",
                "25",
                "-o",
                tmp_path,
            ]
            if cur_proxy:
                cmd += ["-x", cur_proxy]
            cmd.append(args.url)

            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if res.returncode == 0 and os.path.isfile(tmp_path) and os.path.getsize(tmp_path) == expected_len:
                os.replace(tmp_path, part_path)
                with lock:
                    done_chunks += 1
                    done_bytes += expected_len
                    session_bytes += expected_len
                    report(force=(done_chunks == num_chunks))
                return

            if os.path.isfile(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            with lock:
                retries_total += 1
            if attempt == max_attempts:
                err = res.stderr.decode("utf-8", errors="replace").strip()
                raise RuntimeError(f"Chunk {idx} ({start}-{end}) failed after {max_attempts} attempts: {err}")
            time.sleep(min(8, attempt * 1.5))

    if pending:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(fetch_chunk, t) for t in pending]
            for fut in concurrent.futures.as_completed(futs):
                fut.result()

    # Merge chunks sequentially + compute SHA256 on the fly
    print(f"[MERGE] Merging {num_chunks} verified chunks into {out_path} ...", flush=True)
    tmp_out = out_path + ".merging"
    h = hashlib.sha256()
    written = 0
    with open(tmp_out, "wb") as dst:
        for idx in range(num_chunks):
            part_path = os.path.join(chunks_dir, f"part_{idx:05d}.bin")
            with open(part_path, "rb") as src:
                while True:
                    buf = src.read(4 * 1024 * 1024)
                    if not buf:
                        break
                    dst.write(buf)
                    h.update(buf)
                    written += len(buf)

    if written != total_size:
        raise RuntimeError(f"Merged size mismatch: got {written}, expected {total_size}")

    got_sha = h.hexdigest().lower()
    if expected_sha and got_sha != expected_sha:
        os.remove(tmp_out)
        raise RuntimeError(f"SHA256 mismatch! got={got_sha}, expected={expected_sha}")

    os.replace(tmp_out, out_path)
    print(f"[VERIFIED] {out_path} ({written} bytes) | SHA256={got_sha}", flush=True)

    # Clean up chunks after full SHA256 verification
    for idx in range(num_chunks):
        try:
            os.remove(os.path.join(chunks_dir, f"part_{idx:05d}.bin"))
        except OSError:
            pass
    try:
        os.rmdir(chunks_dir)
    except OSError:
        pass

    print("[ALL DONE]", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
