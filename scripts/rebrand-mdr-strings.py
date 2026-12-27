#!/usr/bin/env python3
"""
Automated MDR Browser string & branding rebrander for Chromium 160 (all locales).

Uses Chromium's own GRIT parser (tools/grit) to:
  1. Rewrite visible "Chromium" brand references to "MDR Browser" in the 6
     desktop locale-pak GRD bundles and their included .grdp parts.
  2. Compute the exact GRIT 64-bit message fingerprint transition (old_id -> new_id)
     for every modified <message> node across all platforms/<if> branches.
  3. Synchronize ALL ~81 locale .xtb files for every bundle: remapping
     <translation id="old_id"> -> id="new_id" and rewriting Chromium brand text
     (including internal mnemonics like Chr&amp;omium, Czech/Slovak inflections
     Chromiu/Chromia/Chromiem, Burmese typo Chromiun, and Devanagari क्रोमियम).
  4. Preserve open-source attribution & non-brand terms:
     - <ph name="BEGIN_LINK_CHROMIUM">...Chromium...<ph name="END_LINK_CHROMIUM">
     - IDS_ABOUT_VERSION_COMPANY_NAME / IDS_ABOUT_VERSION_COPYRIGHT (The Chromium Authors)
     - ChromiumOS / Chromium OS strings
     - "Not used in Chromium. Placeholder..." strings
     - Chrome for Testing branches & XML comments/attributes/<ex> examples
  5. Update chrome/app/theme/chromium/BRANDING product metadata.

Usage:
  python scripts/rebrand-mdr-strings.py --dry-run
  python scripts/rebrand-mdr-strings.py --apply
"""

from __future__ import annotations

import argparse
import glob
import os
import re
import shutil
import sys
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHROMIUM_SRC = os.path.join(ROOT, 'chromium', 'src')
sys.path.insert(0, os.path.join(CHROMIUM_SRC, 'tools', 'grit'))

from grit import grd_reader  # noqa: E402
from grit.node import message as msg_node  # noqa: E402

BRAND = 'MDR Browser'

# The 6 root .grd bundles in chrome/chrome_repack_locales.gni that contain
# visible "Chromium" UI strings.
@dataclass(frozen=True)
class BundleSpec:
  grd_rel: str
  xtb_glob_rel: str
  # Remappings for messages that were ALREADY manually edited in .grd prior to
  # running this script (so their existing .xtb entries still carry the old id).
  extra_id_map: dict[str, str]


BUNDLES: list[BundleSpec] = [
    BundleSpec(
        grd_rel='chrome/app/chromium_strings.grd',
        xtb_glob_rel='chrome/app/resources/chromium_strings_*.xtb',
        extra_id_map={
            # IDS_BROWSER_WINDOW_TITLE_FORMAT: "PAGE_TITLE - Chromium" -> "PAGE_TITLE - MDR Browser"
            '3848258323044014972': '8394023359166499767',
            # IDS_APP_SHORTCUTS_SUBDIR_NAME: "Chromium Apps" -> "MDR Browser Apps"
            '459535195905078186': '8280499656782147020',
        },
    ),
    BundleSpec(
        grd_rel='chrome/app/generated_resources.grd',
        xtb_glob_rel='chrome/app/resources/generated_resources_*.xtb',
        extra_id_map={},
    ),
    BundleSpec(
        grd_rel='components/components_chromium_strings.grd',
        xtb_glob_rel='components/strings/components_chromium_strings_*.xtb',
        extra_id_map={},
    ),
    BundleSpec(
        grd_rel='components/components_strings.grd',
        xtb_glob_rel='components/strings/components_strings_*.xtb',
        extra_id_map={},
    ),
    BundleSpec(
        grd_rel='components/privacy_sandbox_strings.grd',
        xtb_glob_rel='components/strings/privacy_sandbox_strings_*.xtb',
        extra_id_map={},
    ),
    BundleSpec(
        grd_rel='extensions/strings/extensions_strings.grd',
        xtb_glob_rel='extensions/strings/extensions_strings_*.xtb',
        extra_id_map={},
    ),
]

# Messages that must NEVER be rewritten (OS name, legal copyright, license demo).
EXCLUDED_MESSAGE_NAMES: set[str] = {
    'IDS_SHORT_PRODUCT_OS_NAME',
    'IDS_ABOUT_VERSION_COMPANY_NAME',
    'IDS_ABOUT_VERSION_COPYRIGHT',
    'IDS_SETTINGS_GLIC_INLINE_CUE_MENU_PREVIEW_TEXT',
}

# Regexes for safe XML-preserving lexical rewriting
RE_MESSAGE_BLOCK = re.compile(
    r'(<message\b([^>]*)>)(.*?)(</message>)', re.DOTALL
)
RE_ATTR_NAME = re.compile(r'\bname="([^"]+)"')
RE_PART_FILE = re.compile(r'<part\b[^>]*\bfile="([^"]+)"')

# Split inside <message>...</message> into XML comments, <ph>...</ph> pairs,
# self-closing <ph .../> tags, or plain text segments.
RE_GRD_BODY_TOKEN = re.compile(
    r'(<!--.*?-->|<ph\b[^>]*>.*?</ph>|<ph\b[^>]*/>|<[^>]+>)', re.DOTALL
)
RE_XTB_BODY_TOKEN = re.compile(r'(<!--.*?-->|<ph\b[^>]*/>|<[^>]+>)', re.DOTALL)

RE_BEGIN_CHROMIUM_LINK = re.compile(
    r'^<ph\b[^>]*\bname="BEGIN_LINK_CHROMIUM"'
)
RE_END_CHROMIUM_LINK = re.compile(r'^<ph\b[^>]*\bname="END_LINK_CHROMIUM"')

# Internal-ampersand mnemonics like Chr&amp;omium, C&amp;hromium, Chromi&amp;um
RE_INTERNAL_AMP_CHROMIUM = re.compile(
    r'(?<![A-Za-z0-9_])'
    r'(?:C&amp;hromium|Ch&amp;romium|Chr&amp;omium|Chro&amp;mium|'
    r'Chrom&amp;ium|Chromi&amp;um|Chromiu&amp;m)'
    r'(?!\s*OS\b)(?!\s+Authors\b)'
)
# Standard Latin "Chromium" (works with CJK, punctuation, &amp;Chromium, and
# agglutinative suffixes like Finnish Chromiumin / Swedish Chromiums, while
# excluding ChromiumOS, Chromium OS, and Chromium Authors).
RE_LATIN_CHROMIUM = re.compile(
    r'(?<![A-Za-z0-9_])Chromium(?!\s*OS\b)(?!\s+Authors\b)'
)
# Czech / Slovak inflected stems (Chromiu, Chromia, Chromiem) and Burmese typo (Chromiun)
RE_INFLECTED_CHROMI = re.compile(r'\bChromi(?:em|u|a|un)\b')
# Hindi / Nepali / Marathi Devanagari transliteration
RE_DEVANAGARI_CHROMIUM = re.compile(r'क्रोमियम')

RE_TRANSLATION_BLOCK = re.compile(
    r'(<translation\s+([^>]*?\bid="(\d+)"[^>]*)>)(.*?)(</translation>)',
    re.DOTALL,
)

BRANDING_PATH = os.path.join(
    CHROMIUM_SRC, 'chrome', 'app', 'theme', 'chromium', 'BRANDING'
)
BRANDING_UPDATES: dict[str, str] = {
    'COMPANY_FULLNAME': BRAND,
    'COMPANY_SHORTNAME': BRAND,
    'PRODUCT_FULLNAME': BRAND,
    'PRODUCT_SHORTNAME': BRAND,
    'PRODUCT_INSTALLER_FULLNAME': f'{BRAND} Installer',
    'PRODUCT_INSTALLER_SHORTNAME': f'{BRAND} Installer',
}


def rewrite_text_chunk(text: str, brand: str, is_xtb: bool) -> str:
  text = RE_INTERNAL_AMP_CHROMIUM.sub(f'&amp;{brand}', text)
  text = RE_LATIN_CHROMIUM.sub(brand, text)
  if is_xtb:
    text = RE_INFLECTED_CHROMI.sub(brand, text)
    text = RE_DEVANAGARI_CHROMIUM.sub(brand, text)
  return text


def rewrite_xml_body(body: str, brand: str, is_xtb: bool) -> str:
  tokenizer = RE_XTB_BODY_TOKEN if is_xtb else RE_GRD_BODY_TOKEN
  tokens = tokenizer.split(body)
  in_chromium_link = False
  out: list[str] = []
  for idx, tok in enumerate(tokens):
    if idx % 2 == 1:
      # XML tag or comment: never mutate, only track BEGIN/END_LINK_CHROMIUM
      if RE_BEGIN_CHROMIUM_LINK.match(tok):
        in_chromium_link = True
      elif RE_END_CHROMIUM_LINK.match(tok):
        in_chromium_link = False
      out.append(tok)
    else:
      if in_chromium_link or not tok:
        out.append(tok)
      else:
        out.append(rewrite_text_chunk(tok, brand, is_xtb=is_xtb))
  return ''.join(out)


def rewrite_grd_or_grdp_content(content: str, brand: str) -> tuple[str, int]:
  changed_msgs = 0

  def _replace_msg(m: re.Match[str]) -> str:
    nonlocal changed_msgs
    open_tag, attrs, body, close_tag = m.groups()
    name_m = RE_ATTR_NAME.search(attrs)
    msg_name = name_m.group(1) if name_m else ''

    if msg_name in EXCLUDED_MESSAGE_NAMES:
      return m.group(0)
    if 'Not used in Chromium. Placeholder' in body:
      return m.group(0)

    new_body = rewrite_xml_body(body, brand, is_xtb=False)
    if new_body != body:
      changed_msgs += 1
      return f'{open_tag}{new_body}{close_tag}'
    return m.group(0)

  new_content = RE_MESSAGE_BLOCK.sub(_replace_msg, content)
  return new_content, changed_msgs


def collect_grd_tree_files(grd_path: str) -> list[str]:
  """Recursively collects a .grd file and all its <part file="..."/> files."""
  visited: list[str] = []
  seen: set[str] = set()

  def _walk(path: str) -> None:
    norm = os.path.normpath(os.path.abspath(path))
    if norm in seen or not os.path.exists(norm):
      return
    seen.add(norm)
    visited.append(norm)
    with open(norm, 'r', encoding='utf-8') as f:
      txt = f.read()
    # Strip comments before finding <part> tags
    txt_no_comments = re.sub(r'<!--.*?-->', '', txt, flags=re.DOTALL)
    base_dir = os.path.dirname(norm)
    for m in RE_PART_FILE.finditer(txt_no_comments):
      part_path = os.path.normpath(os.path.join(base_dir, m.group(1)))
      _walk(part_path)

  _walk(grd_path)
  return visited


def extract_grit_messages(grd_path: str) -> list[tuple[str, str, str, bool, str]]:
  """Parses a .grd with GRIT and returns ordered message metadata."""
  doc = grd_reader.Parse(grd_path, debug=False, skip_validation_checks=True)
  items: list[tuple[str, str, str, bool, str]] = []
  for node in doc:
    if isinstance(node, msg_node.MessageNode) and node.clique:
      items.append((
          node.attrs.get('name', ''),
          node.attrs.get('meaning', ''),
          node.clique.GetId(),
          node.IsTranslateable(),
          node.clique.GetMessage().GetPresentableContent(),
      ))
  return items


def compute_bundle_id_map(
    grd_path: str, rewritten_files: dict[str, str]
) -> tuple[dict[str, str], list[tuple[str, str, str, str, str]]]:
  """
  Computes exact old_id -> new_id mappings by parsing the real .grd before
  and parsing a mirrored temporary copy after rewriting.
  """
  before = extract_grit_messages(grd_path)

  # Mirror only the grd + its parts into a temp tree preserving relative layout
  all_files = collect_grd_tree_files(grd_path)
  common_root = os.path.commonpath([os.path.dirname(f) for f in all_files])

  with tempfile.TemporaryDirectory(prefix='mdr-grit-') as tmp_dir:
    for src_file in all_files:
      rel = os.path.relpath(src_file, common_root)
      dst_file = os.path.join(tmp_dir, rel)
      os.makedirs(os.path.dirname(dst_file), exist_ok=True)
      if src_file in rewritten_files:
        with open(dst_file, 'w', encoding='utf-8', newline='') as f:
          f.write(rewritten_files[src_file])
      else:
        shutil.copy2(src_file, dst_file)

    tmp_grd = os.path.join(tmp_dir, os.path.relpath(grd_path, common_root))
    after = extract_grit_messages(tmp_grd)

  if len(before) != len(after):
    raise RuntimeError(
        f'Message count mismatch for {grd_path}: {len(before)} vs {len(after)}'
    )

  id_map: dict[str, str] = {}
  transitions: list[tuple[str, str, str, str, str]] = []
  for (n1, m1, id1, tr1, c1), (n2, m2, id2, tr2, c2) in zip(before, after):
    if n1 != n2 or m1 != m2:
      raise RuntimeError(
          f'Message alignment mismatch in {grd_path}: ({n1},{m1}) vs ({n2},{m2})'
      )
    if id1 != id2:
      if id1 in id_map and id_map[id1] != id2:
        raise RuntimeError(
            f'Conflicting ID mapping in {grd_path}: {id1} -> {id_map[id1]} vs {id2} ({n1})'
        )
      id_map[id1] = id2
      transitions.append((n1, id1, id2, c1, c2))

  # Verify no unchanged message still uses an old_id that we are remapping!
  unchanged_ids = {id1 for (_, _, id1, _, _), (_, _, id2, _, _) in zip(before, after) if id1 == id2}
  overlap = unchanged_ids.intersection(id_map.keys())
  if overlap:
    raise RuntimeError(
        f'ID overlap between changed and unchanged messages in {grd_path}: {sorted(overlap)[:5]}'
    )

  return id_map, transitions


def rewrite_xtb_content(
    content: str, id_map: dict[str, str], brand: str
) -> tuple[str, int, int]:
  """
  Rewrites matching <translation id="old_id"> entries in an .xtb file.
  Returns (new_content, updated_count, deduped_count).
  """
  # Pre-scan all IDs currently present in this XTB so we never create duplicates.
  existing_ids = {m.group(3) for m in RE_TRANSLATION_BLOCK.finditer(content)}
  # IDs that will remain untouched (not being remapped away)
  static_ids = existing_ids - set(id_map.keys())
  emitted_new_ids: set[str] = set()

  updated = 0
  deduped = 0

  # Match entire line including trailing newline if we need to drop a duplicate
  line_re = re.compile(
      r'([ \t]*)<translation\s+([^>]*?\bid="(\d+)"[^>]*)>(.*?)</translation>(\r?\n)?',
      re.DOTALL,
  )

  def _replace_tr(m: re.Match[str]) -> str:
    nonlocal updated, deduped
    indent, attrs, tid, body, nl = m.groups()
    nl = nl or ''
    if tid not in id_map:
      return m.group(0)

    new_id = id_map[tid]
    if new_id in static_ids or new_id in emitted_new_ids:
      # Another translation with this exact target ID already exists in the file.
      deduped += 1
      return ''

    emitted_new_ids.add(new_id)
    new_attrs = re.sub(
        r'\bid="' + re.escape(tid) + r'"', f'id="{new_id}"', attrs, count=1
    )
    new_body = rewrite_xml_body(body, brand, is_xtb=True)
    updated += 1
    return f'{indent}<translation {new_attrs}>{new_body}</translation>{nl}'

  new_content = line_re.sub(_replace_tr, content)
  return new_content, updated, deduped


def rewrite_branding_file(brand_path: str, brand: str) -> tuple[str, str, int]:
  updates = {
      'COMPANY_FULLNAME': brand,
      'COMPANY_SHORTNAME': brand,
      'PRODUCT_FULLNAME': brand,
      'PRODUCT_SHORTNAME': brand,
      'PRODUCT_INSTALLER_FULLNAME': f'{brand} Installer',
      'PRODUCT_INSTALLER_SHORTNAME': f'{brand} Installer',
  }
  with open(brand_path, 'r', encoding='utf-8') as f:
    orig = f.read()
  lines = orig.splitlines(keepends=True)
  out_lines: list[str] = []
  changes = 0
  for line in lines:
    eol = '\r\n' if line.endswith('\r\n') else ('\n' if line.endswith('\n') else '')
    stripped = line[:-len(eol)] if eol else line
    if '=' in stripped:
      k, v = stripped.split('=', 1)
      if k in updates and v != updates[k]:
        out_lines.append(f'{k}={updates[k]}{eol}')
        changes += 1
        continue
    out_lines.append(line)
  return orig, ''.join(out_lines), changes


def main() -> int:
  parser = argparse.ArgumentParser(description='Rebrand Chromium UI strings to MDR Browser across all locales.')
  group = parser.add_mutually_exclusive_group(required=True)
  group.add_argument('--dry-run', action='store_true', help='Compute and verify all changes without writing files.')
  group.add_argument('--apply', action='store_true', help='Apply all verified changes to disk.')
  parser.add_argument('--brand', default=BRAND, help=f'Target brand name (default: {BRAND!r}).')
  parser.add_argument('--show-samples', type=int, default=5, help='Sample transitions to print per bundle.')
  args = parser.parse_args()

  brand = args.brand
  total_grd_files = 0
  total_grd_msgs = 0
  total_xtb_files = 0
  total_xtb_entries = 0
  total_xtb_deduped = 0

  pending_writes: list[tuple[str, str]] = []

  for spec in BUNDLES:
    grd_path = os.path.normpath(os.path.join(CHROMIUM_SRC, spec.grd_rel))
    tree_files = collect_grd_tree_files(grd_path)

    rewritten_grd_files: dict[str, str] = {}
    bundle_msg_changes = 0
    for fpath in tree_files:
      with open(fpath, 'r', encoding='utf-8') as f:
        orig = f.read()
      updated_txt, cnt = rewrite_grd_or_grdp_content(orig, brand)
      if cnt > 0:
        # Validate XML well-formedness for every modified .grd/.grdp
        ET.fromstring(updated_txt)
        rewritten_grd_files[fpath] = updated_txt
        bundle_msg_changes += cnt

    id_map, transitions = compute_bundle_id_map(grd_path, rewritten_grd_files)

    # Merge explicit remappings for pre-existing manual edits if needed
    for old_id, new_id in spec.extra_id_map.items():
      if old_id not in id_map:
        id_map[old_id] = new_id

    for fpath, content in rewritten_grd_files.items():
      pending_writes.append((fpath, content))

    xtb_paths = sorted(glob.glob(os.path.join(CHROMIUM_SRC, spec.xtb_glob_rel)))
    bundle_xtb_files = 0
    bundle_xtb_entries = 0
    bundle_xtb_deduped = 0

    for xtb_path in xtb_paths:
      with open(xtb_path, 'r', encoding='utf-8') as f:
        orig_xtb = f.read()
      new_xtb, u_cnt, d_cnt = rewrite_xtb_content(orig_xtb, id_map, brand)
      if u_cnt > 0 or d_cnt > 0:
        # Validate XML well-formedness AND zero duplicate IDs in every modified XTB
        root_el = ET.fromstring(new_xtb)
        seen_ids: set[str] = set()
        for child in root_el:
          if child.tag == 'translation':
            tid = child.attrib.get('id')
            if tid in seen_ids:
              raise RuntimeError(f'Duplicate translation id={tid} in {xtb_path}')
            seen_ids.add(tid)
        pending_writes.append((xtb_path, new_xtb))
        bundle_xtb_files += 1
        bundle_xtb_entries += u_cnt
        bundle_xtb_deduped += d_cnt

    total_grd_files += len(rewritten_grd_files)
    total_grd_msgs += bundle_msg_changes
    total_xtb_files += bundle_xtb_files
    total_xtb_entries += bundle_xtb_entries
    total_xtb_deduped += bundle_xtb_deduped

    print(
        f'[{spec.grd_rel}] grd/grdp files={len(rewritten_grd_files)}, '
        f'msgs={bundle_msg_changes}, id_map={len(id_map)}, '
        f'xtb_files={bundle_xtb_files}/{len(xtb_paths)}, '
        f'xtb_entries={bundle_xtb_entries}, deduped={bundle_xtb_deduped}'
    )
    for name, id1, id2, c1, c2 in transitions[: args.show_samples]:
      print(f'    {name}: {id1} -> {id2}')
      print(f'      - {c1[:100]!r}')
      print(f'      + {c2[:100]!r}')

  # BRANDING file
  _, new_branding, branding_changes = rewrite_branding_file(BRANDING_PATH, brand)
  if branding_changes > 0:
    pending_writes.append((BRANDING_PATH, new_branding))
  print(f'[chrome/app/theme/chromium/BRANDING] keys_changed={branding_changes}')

  print(
      f'\nTOTAL: grd/grdp_files={total_grd_files}, grd_msgs={total_grd_msgs}, '
      f'xtb_files={total_xtb_files}, xtb_entries={total_xtb_entries}, '
      f'xtb_deduped={total_xtb_deduped}, branding_keys={branding_changes}, '
      f'total_files_to_write={len(pending_writes)}'
  )

  if args.apply:
    for fpath, content in pending_writes:
      with open(fpath, 'w', encoding='utf-8', newline='') as f:
        f.write(content)
    print(f'APPLIED {len(pending_writes)} file writes successfully.')

    # Final post-write GRIT parse check on all 6 bundles
    print('Running post-apply GRIT parse validation...')
    for spec in BUNDLES:
      grd_path = os.path.normpath(os.path.join(CHROMIUM_SRC, spec.grd_rel))
      msgs = extract_grit_messages(grd_path)
      print(f'  OK {spec.grd_rel}: {len(msgs)} messages parsed cleanly.')
  else:
    print('DRY-RUN complete (no files modified).')

  return 0


if __name__ == '__main__':
  raise SystemExit(main())
