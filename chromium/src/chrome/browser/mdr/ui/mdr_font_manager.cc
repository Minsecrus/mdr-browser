// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_font_manager.h"

#include <algorithm>
#include <array>
#include <optional>
#include <ranges>
#include <utility>

#include "base/files/file_enumerator.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/thread_pool.h"
#include "build/build_config.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/chrome_paths.h"
#include "chrome/common/pref_names.h"
#include "components/prefs/pref_service.h"
#include "ui/base/resource/resource_bundle.h"
#include "ui/gfx/font.h"
#include "ui/gfx/font_list.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>
#endif

namespace mdr {

namespace {

struct BundledFontSpec {
  const char* id;
  const char* css_family;
  const char* win_family;
  const char* asset_path;
  const char* cache_filename;
};

constexpr std::array<BundledFontSpec, 9> kBundledFonts = {{
    {"inter", "Inter", "Inter", "assets/fonts/Inter-Variable.ttf",
     "Inter-Variable.ttf"},
    {"quicksand", "Quicksand", "Quicksand",
     "assets/fonts/Quicksand-Variable.ttf", "Quicksand-Variable.ttf"},
    {"outfit", "Outfit", "Outfit", "assets/fonts/Outfit-Variable.ttf",
     "Outfit-Variable.ttf"},
    {"maple-mono", "Maple Mono", "Maple Mono",
     "assets/fonts/MapleMono-Variable.ttf", "MapleMono-Variable.ttf"},
    {"fira-code", "Fira Code", "Fira Code",
     "assets/fonts/FiraCode-Variable.ttf", "FiraCode-Variable.ttf"},
    {"jetbrains-mono", "JetBrains Mono", "JetBrains Mono",
     "assets/fonts/JetBrainsMono-Variable.ttf", "JetBrainsMono-Variable.ttf"},
    {"source-han-sans", "Source Han Sans SC", "Noto Sans SC",
     "assets/fonts/NotoSansSC-Variable.ttf", "NotoSansSC-Variable.ttf"},
    {"harmonyos-sans", "HarmonyOS Sans SC", "HarmonyOS Sans SC",
     "assets/fonts/HarmonyOSSansSC-Regular.ttf",
     "HarmonyOSSansSC-Regular.ttf"},
    {"lxgw-wenkai", "LXGW WenKai", "LXGW WenKai Lite",
     "assets/fonts/LXGWWenKai-Regular.ttf", "LXGWWenKai-Regular.ttf"},
}};

std::vector<base::FilePath> ExtractBundledFontsBlocking() {
  std::vector<base::FilePath> out;
  base::FilePath user_data_dir;
  if (!base::PathService::Get(chrome::DIR_USER_DATA, &user_data_dir) ||
      user_data_dir.empty()) {
    base::PathService::Get(base::DIR_TEMP, &user_data_dir);
  }
  const base::FilePath cache_dir =
      user_data_dir.Append(FILE_PATH_LITERAL("MDR"))
          .Append(FILE_PATH_LITERAL("fonts_cache"));
  if (!base::CreateDirectory(cache_dir)) {
    return out;
  }

  for (const auto& spec : kBundledFonts) {
    const base::FilePath target =
        cache_dir.Append(base::FilePath::FromUTF8Unsafe(spec.cache_filename));
    bool ready = false;
    if (base::PathExists(target)) {
      base::File::Info info;
      if (base::GetFileInfo(target, &info) && info.size > 1024) {
        ready = true;
      }
    }
    if (!ready) {
      if (auto bytes = MdrAssetsDataSource::LoadAssetBlocking(spec.asset_path);
          bytes.has_value() && !bytes->empty()) {
        ready = base::WriteFile(target, *bytes);
      }
    }
    if (ready) {
      out.push_back(target);
    }
  }
  return out;
}

std::vector<base::FilePath> ScanProfileCustomFontsBlocking(
    const base::FilePath& profile_dir) {
  std::vector<base::FilePath> out;
  if (profile_dir.empty()) {
    return out;
  }
  const base::FilePath fonts_dir = profile_dir.Append(FILE_PATH_LITERAL("MDR"))
                                       .Append(FILE_PATH_LITERAL("fonts"));
  if (!base::DirectoryExists(fonts_dir)) {
    return out;
  }
  base::FileEnumerator enumerator(fonts_dir, /*recursive=*/false,
                                  base::FileEnumerator::FILES);
  for (base::FilePath item = enumerator.Next(); !item.empty();
       item = enumerator.Next()) {
    const std::string ext =
        base::ToLowerASCII(item.Extension().empty()
                               ? std::string()
                               : base::FilePath(item.Extension()).AsUTF8Unsafe());
    if (ext == ".ttf" || ext == ".otf" || ext == ".ttc") {
      out.push_back(item);
    }
  }
  return out;
}

std::optional<base::FilePath> CopyCustomFontBlocking(
    const base::FilePath& profile_dir,
    const base::FilePath& source_path) {
  if (profile_dir.empty() || source_path.empty() ||
      !base::PathExists(source_path)) {
    return std::nullopt;
  }
  const base::FilePath fonts_dir = profile_dir.Append(FILE_PATH_LITERAL("MDR"))
                                       .Append(FILE_PATH_LITERAL("fonts"));
  if (!base::CreateDirectory(fonts_dir)) {
    return std::nullopt;
  }
  const base::FilePath dest = fonts_dir.Append(source_path.BaseName());
  if (dest != source_path) {
    if (!base::CopyFile(source_path, dest)) {
      return source_path;
    }
  }
  return dest;
}

std::string FindFirstString(const base::DictValue& dict,
                            std::initializer_list<std::string_view> keys,
                            const std::string& fallback) {
  for (std::string_view key : keys) {
    if (const std::string* val = dict.FindString(key);
        val && !val->empty()) {
      return *val;
    }
  }
  return fallback;
}

int FindFirstInt(const base::DictValue& dict,
                 std::initializer_list<std::string_view> keys,
                 int fallback) {
  for (std::string_view key : keys) {
    if (auto v = dict.FindInt(key)) {
      return *v;
    }
    if (auto v = dict.FindDouble(key)) {
      return static_cast<int>(*v + 0.5);
    }
  }
  return fallback;
}

}  // namespace

// static
MdrFontManager* MdrFontManager::GetInstance() {
  static base::NoDestructor<MdrFontManager> instance;
  return instance.get();
}

MdrFontManager::MdrFontManager() = default;
MdrFontManager::~MdrFontManager() = default;

// static
std::string MdrFontManager::ResolveOsFamilyName(std::string_view font_key) {
  std::string_view trimmed = base::TrimWhitespaceASCII(font_key, base::TRIM_ALL);
  while (trimmed.size() >= 2 &&
         ((trimmed.front() == '\'' && trimmed.back() == '\'') ||
          (trimmed.front() == '"' && trimmed.back() == '"'))) {
    trimmed.remove_prefix(1);
    trimmed.remove_suffix(1);
    trimmed = base::TrimWhitespaceASCII(trimmed, base::TRIM_ALL);
  }
  if (trimmed.empty()) {
    return "Inter";
  }
  const std::string lower = base::ToLowerASCII(trimmed);
  if (lower == "noto-sans-sc" || lower == "noto sans sc" ||
      lower == "source-han-sans" || lower == "source han sans sc") {
    return "Noto Sans SC";
  }
  if (lower == "lxgw-wenkai-lite" || lower == "lxgw wenkai lite") {
    return "LXGW WenKai Lite";
  }
  if (lower == "ibm-plex-sans" || lower == "ibm plex sans") {
    return "IBM Plex Sans";
  }
  for (const auto& spec : kBundledFonts) {
    if (lower == spec.id || lower == base::ToLowerASCII(spec.css_family) ||
        lower == base::ToLowerASCII(spec.win_family)) {
      return spec.win_family;
    }
  }
  return std::string(trimmed);
}

void MdrFontManager::InitializeOnStartup() {
  if (startup_initialized_) {
    return;
  }
  startup_initialized_ = true;

  // Extract bundled fonts synchronously if already cached, or asynchronously
  // on a background MayBlock sequence so first launch never stalls startup.
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
       base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
      base::BindOnce(&ExtractBundledFontsBlocking),
      base::BindOnce(&MdrFontManager::OnBundledFontsExtracted,
                     base::Unretained(this)));
}

void MdrFontManager::OnBundledFontsExtracted(
    std::vector<base::FilePath> font_paths) {
  RegisterFontPathsOnUiThread(font_paths);
  ApplySlot1BrowserUi();
}

void MdrFontManager::OnProfileCustomFontsLoaded(
    std::vector<base::FilePath> font_paths) {
  if (font_paths.empty()) {
    return;
  }
  RegisterFontPathsOnUiThread(font_paths);
  ApplySlot1BrowserUi();
}

void MdrFontManager::RegisterFontPathsOnUiThread(
    const std::vector<base::FilePath>& paths) {
  for (const auto& path : paths) {
    if (std::ranges::contains(registered_font_paths_, path)) {
      continue;
    }
#if BUILDFLAG(IS_WIN)
    // FR_PRIVATE registers the font privately for this process across both
    // Win32 GDI and Skia DirectWrite without polluting system-wide fonts.
    ::AddFontResourceExW(path.value().c_str(), FR_PRIVATE, nullptr);
#endif
    registered_font_paths_.push_back(path);
  }
}

void MdrFontManager::ApplyProfileFonts(Profile* profile) {
  if (!profile) {
    return;
  }
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&ScanProfileCustomFontsBlocking, profile->GetPath()),
      base::BindOnce(&MdrFontManager::OnProfileCustomFontsLoaded,
                     base::Unretained(this)));

  if (PrefService* pref_service = profile->GetPrefs()) {
    base::DictValue snap = prefs::GetSettingsSnapshot(pref_service);
    if (const base::DictValue* fonts = snap.FindDict("fonts")) {
      const bool was_applied = slot1_applied_;
      ApplyFontSettings(profile, *fonts);
      if (was_applied) {
        ApplySlots3And4WebPreferences(profile);
      }
    } else {
      ApplySlot1BrowserUi();
      ApplySlots3And4WebPreferences(profile);
    }
  }
}

void MdrFontManager::ApplyFontSettings(Profile* profile,
                                       const base::DictValue& font_dict) {
  const base::DictValue* fonts = font_dict.FindDict("fonts");
  const base::DictValue& src = fonts ? *fonts : font_dict;

  FontSlots next = slots_;
  next.ui_en = FindFirstString(src, {"uiEn", "uiSans"}, next.ui_en);
  next.ui_zh = FindFirstString(src, {"uiZh", "cjk"}, next.ui_zh);
  next.ui_size_px =
      std::clamp(FindFirstInt(src, {"uiSize"}, next.ui_size_px), 11, 18);

  next.numeric = FindFirstString(src, {"numeric", "uiEn", "uiSans"},
                                 next.numeric);

  next.reading_en =
      FindFirstString(src, {"readingEn", "readingBody"}, next.reading_en);
  next.reading_zh =
      FindFirstString(src, {"readingZh", "cjk"}, next.reading_zh);
  next.reading_size_px = std::clamp(
      FindFirstInt(src, {"readingSize", "baseSizePx"}, next.reading_size_px),
      12, 28);

  next.mono = FindFirstString(src, {"mono"}, next.mono);
  next.mono_size_px = std::clamp(
      FindFirstInt(src, {"monoSize", "monoSizePx"}, next.mono_size_px), 10,
      22);
  next.ligatures = src.FindBool("ligatures").value_or(next.ligatures);

  if (slot1_applied_ && next == slots_) {
    return;
  }
  slots_ = std::move(next);

  ApplySlot1BrowserUi();
  ApplySlots3And4WebPreferences(profile);
}

void MdrFontManager::RegisterCustomFont(Profile* profile,
                                        const base::FilePath& source_path) {
  if (!profile || source_path.empty()) {
    return;
  }
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&CopyCustomFontBlocking, profile->GetPath(), source_path),
      base::BindOnce(
          [](MdrFontManager* self, std::optional<base::FilePath> dest) {
            if (dest.has_value()) {
              self->RegisterFontPathsOnUiThread({*dest});
              self->fonts_changed_callbacks_.Notify();
            }
          },
          base::Unretained(this)));
}

void MdrFontManager::ApplySlot1BrowserUi() {
  slot1_applied_ = true;
  const std::string en_family = ResolveOsFamilyName(slots_.ui_en);
  const std::string zh_family = ResolveOsFamilyName(slots_.ui_zh);
  std::string description = en_family;
  if (!zh_family.empty() && zh_family != en_family) {
    description += ", " + zh_family;
  }
  description += ", Segoe UI, " + base::NumberToString(slots_.ui_size_px) + "px";

  gfx::FontList::SetDefaultFontDescription(description);
  if (ui::ResourceBundle::HasSharedInstance()) {
    ui::ResourceBundle::GetSharedInstance().ReloadFonts();
  }
  fonts_changed_callbacks_.Notify();
}

void MdrFontManager::ApplySlots3And4WebPreferences(Profile* profile) {
  if (!profile || !profile->GetPrefs()) {
    return;
  }
  PrefService* pref_service = profile->GetPrefs();
  const std::string reading_en = ResolveOsFamilyName(slots_.reading_en);
  const std::string reading_zh = ResolveOsFamilyName(slots_.reading_zh);
  const std::string mono = ResolveOsFamilyName(slots_.mono);

  // Slot 3: Reading body standard/sans-serif Latin + Simplified/Traditional CJK.
  pref_service->SetString(::prefs::kWebKitStandardFontFamily, reading_en);
  pref_service->SetString(::prefs::kWebKitSansSerifFontFamily, reading_en);
  pref_service->SetString(::prefs::kWebKitStandardFontFamilySimplifiedHan,
                          reading_zh);
  pref_service->SetString(::prefs::kWebKitSansSerifFontFamilySimplifiedHan,
                          reading_zh);
  pref_service->SetString(::prefs::kWebKitStandardFontFamilyTraditionalHan,
                          reading_zh);
  pref_service->SetInteger(::prefs::kWebKitDefaultFontSize,
                           slots_.reading_size_px);

  // Slot 4: Monospace coding font & size (ligatures are propagated to WebUI and
  // page agent via MdrSettingsSnapshot / settings:changed).
  pref_service->SetString(::prefs::kWebKitFixedFontFamily, mono);
  pref_service->SetString(::prefs::kWebKitFixedFontFamilySimplifiedHan, mono);
  pref_service->SetString(::prefs::kWebKitFixedFontFamilyTraditionalHan, mono);
  pref_service->SetInteger(::prefs::kWebKitDefaultFixedFontSize,
                           slots_.mono_size_px);
}

gfx::FontList MdrFontManager::GetNumericFontList(int size_px) const {
  const std::string numeric_family = ResolveOsFamilyName(slots_.numeric);
  const std::string zh_family = ResolveOsFamilyName(slots_.ui_zh);
  std::vector<std::string> names = {numeric_family};
  if (!zh_family.empty() && zh_family != numeric_family) {
    names.push_back(zh_family);
  }
  names.emplace_back("Segoe UI");
  return gfx::FontList(names, gfx::Font::NORMAL, size_px,
                       gfx::Font::Weight::MEDIUM);
}

gfx::FontList MdrFontManager::GetUiFontList(int size_delta) const {
  const std::string en_family = ResolveOsFamilyName(slots_.ui_en);
  const std::string zh_family = ResolveOsFamilyName(slots_.ui_zh);
  std::vector<std::string> names = {en_family};
  if (!zh_family.empty() && zh_family != en_family) {
    names.push_back(zh_family);
  }
  names.emplace_back("Segoe UI");
  return gfx::FontList(names, gfx::Font::NORMAL,
                       std::max(10, slots_.ui_size_px + size_delta),
                       gfx::Font::Weight::NORMAL);
}

base::CallbackListSubscription MdrFontManager::AddFontsChangedCallback(
    base::RepeatingClosure callback) {
  return fonts_changed_callbacks_.Add(std::move(callback));
}

}  // namespace mdr
