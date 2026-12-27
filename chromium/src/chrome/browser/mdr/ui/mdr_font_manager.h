// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_FONT_MANAGER_H_
#define CHROME_BROWSER_MDR_UI_MDR_FONT_MANAGER_H_

#include <string>
#include <string_view>
#include <vector>

#include "base/callback_list.h"
#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"
#include "ui/gfx/font_list.h"

class Profile;

namespace mdr {

// Manages MDR Browser's 9 bundled curated variable/CJK TTF fonts plus
// user-imported local fonts, and applies them live across the 4 independent
// typography slots:
//   Slot 1: Browser Shell UI (gfx::FontList default + ResourceBundle reload)
//   Slot 2: Omnibox & Dynamic Status Pills (tabular-nums numeric FontList)
//   Slot 3: Reading Body (WebPreferences standard/sans-serif Latin + CJK)
//   Slot 4: Code & Technical Panels (WebPreferences monospace + ligatures)
class MdrFontManager {
 public:
  struct FontSlots {
    std::string ui_en = "Inter";
    std::string ui_zh = "Source Han Sans SC";
    int ui_size_px = 13;
    std::string numeric = "Inter";
    std::string reading_en = "Inter";
    std::string reading_zh = "LXGW WenKai";
    int reading_size_px = 16;
    std::string mono = "Maple Mono";
    int mono_size_px = 14;
    bool ligatures = true;

    bool operator==(const FontSlots&) const = default;
  };

  static MdrFontManager* GetInstance();

  MdrFontManager(const MdrFontManager&) = delete;
  MdrFontManager& operator=(const MdrFontManager&) = delete;

  // Extracts and caches the 9 bundled TTFs from mdr_assets.zip into
  // <UserDataDir>/MDR/fonts_cache/ and registers them privately with the OS
  // font engine (Win32 AddFontResourceExW(..., FR_PRIVATE, 0)) so both GDI and
  // Skia DirectWrite resolve them immediately on startup.
  void InitializeOnStartup();

  // Loads user-imported fonts from <ProfileDir>/MDR/fonts/ and applies the
  // profile's persisted 4-slot font configuration.
  void ApplyProfileFonts(Profile* profile);

  // Applies updated font settings live (Slot 1-4) from MdrSettingsSnapshot or
  // the nested `fonts` dictionary.
  void ApplyFontSettings(Profile* profile, const base::DictValue& font_dict);

  // Copies a user-selected font (.ttf/.otf) into <ProfileDir>/MDR/fonts/ and
  // registers it privately with the OS.
  void RegisterCustomFont(Profile* profile, const base::FilePath& source_path);

  // Maps an MDR font id/CSS name (e.g. "source-han-sans", "lxgw-wenkai",
  // "LXGW WenKai") to the Windows GDI/DirectWrite family name.
  static std::string ResolveOsFamilyName(std::string_view font_key);

  // Returns the current Slot 2 FontList for Omnibox & topbar numeric pills.
  gfx::FontList GetNumericFontList(int size_px = 12) const;

  // Returns the current Slot 1 FontList for MDR Views widgets.
  gfx::FontList GetUiFontList(int size_delta = 0) const;

  const FontSlots& current_slots() const { return slots_; }

  base::CallbackListSubscription AddFontsChangedCallback(
      base::RepeatingClosure callback);

 private:
  friend class base::NoDestructor<MdrFontManager>;
  MdrFontManager();
  ~MdrFontManager();

  void OnBundledFontsExtracted(std::vector<base::FilePath> font_paths);
  void OnProfileCustomFontsLoaded(std::vector<base::FilePath> font_paths);
  void RegisterFontPathsOnUiThread(const std::vector<base::FilePath>& paths);
  void ApplySlot1BrowserUi();
  void ApplySlots3And4WebPreferences(Profile* profile);

  bool startup_initialized_ = false;
  bool slot1_applied_ = false;
  FontSlots slots_;
  std::vector<base::FilePath> registered_font_paths_;
  base::RepeatingClosureList fonts_changed_callbacks_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_FONT_MANAGER_H_
