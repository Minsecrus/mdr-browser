"""Verify the local Windows Release installer without running setup or using personal profiles."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / 'chromium/src'
OUT = SRC / 'out/Release'
SEVEN = SRC / 'third_party/lzma_sdk/bin/win64/7zz.exe'


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(archive, directory):
    subprocess.run([SEVEN, 'x', '-bd', '-o' + str(directory), archive], check=True,
                   stdout=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client', action='store_true',
                        help='Run native UI flows with the extracted browser against a fresh local serve.mjs.')
    args = parser.parse_args()
    version = dict(s.split('=', 1) for s in (SRC / 'chrome/VERSION').read_text().splitlines())
    label = '.'.join(version[k] for k in ['MAJOR', 'MINOR', 'BUILD', 'PATCH'])
    exe = ROOT / 'dist' / f'MDR-Browser-Setup-{label}-x64.exe'
    check(re.fullmatch(r'\d+\.\d+\.\d+\.\d+', label), 'Invalid version')
    check(re.search(r'(?m)^\s*is_official_build\s*=\s*false\b', (OUT / 'args.gn').read_text(encoding='utf-8-sig')),
          'Not a non-Official Release build')
    digest = sha(exe)
    check(digest == sha(OUT / 'mini_installer.exe'), 'Installer copy mismatch')
    print(exe.name, exe.stat().st_size, 'bytes', digest, flush=True)
    with tempfile.TemporaryDirectory(prefix='mdr-package-') as directory:
        temp = Path(directory)
        unpack(exe, temp)
        archive = temp / 'chrome.7z'
        check(sha(archive) == sha(OUT / 'chrome.7z'), 'Embedded archive mismatch')
        unpack(archive, temp)
        root = temp / 'Chrome-bin'
        build = root / label
        check(sha(root / 'chrome.exe') == sha(OUT / 'chrome.exe'), 'Executable mismatch')
        for file in ('chrome.dll', 'mdr_assets.zip', 'mihomo/mihomo.exe', 'mihomo/wintun.dll',
                     'mihomo/geoip.metadb', 'mihomo/geosite.dat'):
            check(sha(build / file) == sha(OUT / file), f'Installer payload mismatch for {file}')
        with zipfile.ZipFile(build / 'mdr_assets.zip') as bundle:
            entries = bundle.namelist()
            check(bundle.testzip() is None, 'Asset CRC failed')
            for entry in ('matrix.html', 'assets/licenses/rave/LICENSE.txt', 'assets/licenses/rave/NOTICE.txt',
                          'assets/licenses/matrix-js-sdk.txt', 'assets/licenses/matrix-crypto.txt'):
                check(entry in entries, f'Missing {entry}')
            for pattern in (r'^static/matrix-[\w-]+\.js$', r'/matrix_sdk_crypto_wasm_bg-[\w-]+\.wasm$'):
                check(any(re.search(pattern, e) for e in entries), 'Missing ' + pattern)
            for entry in entries:
                check(not re.search(r'(^|/)(\.env|\.matrix-server|\.matrix-test|profile|matrix-test)(/|$)', entry),
                      'Unexpected test or local file')
                if entry.endswith(('.js', '.html', '.json')):
                    check(b'Mdr_Demo_2026!' not in bundle.read(entry), 'Unexpected fixture in ' + entry)
            print('PASS: extracted executable, libraries, Mihomo and', len(entries), 'WebUI assets', flush=True)
        if args.client:
            env = dict(os.environ, MDR_MATRIX_TEST_BROWSER=str(root / 'chrome.exe'))
            for test in (['client.mjs', '--accounts'], ['client.mjs'], ['client.mjs', '--features'], ['oauth.mjs'], ['background.mjs'], ['attachments.mjs']):
                subprocess.run(['node', 'scripts/matrix-test/' + test[0], *test[1:]],
                               cwd=ROOT, env=env, check=True)


if __name__ == '__main__':
    main()
