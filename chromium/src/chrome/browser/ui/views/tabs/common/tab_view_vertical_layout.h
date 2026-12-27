// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_UI_VIEWS_TABS_COMMON_TAB_VIEW_VERTICAL_LAYOUT_H_
#define CHROME_BROWSER_UI_VIEWS_TABS_COMMON_TAB_VIEW_VERTICAL_LAYOUT_H_

#include <optional>
#include <vector>

#include "chrome/browser/ui/views/tabs/common/tab_view.h"

enum class TabStripOrientation;

namespace views {
struct ProposedLayout;
}

class TabViewVerticalLayout : public TabView::LayoutManager {
 public:
  // Leading geometry for the vertical tree expand/collapse chevron button.
  // `kTreeToggleCenterOffsetX` resolves to an integer + 0.5px so the 1px Skia
  // tree connector trunk aligns dead-center under the chevron with 0px error.
  static constexpr int kTreeToggleLeadingInset = 2;
  static constexpr int kTreeToggleWidth = 15;
  static constexpr int kTreeToggleHeight = 16;
  static constexpr int kTreeToggleIconGap = 3;
  static constexpr float kTreeToggleCenterOffsetX =
      kTreeToggleLeadingInset + kTreeToggleWidth * 0.5f;

  TabViewVerticalLayout();
  TabViewVerticalLayout(const TabViewVerticalLayout&) = delete;
  TabViewVerticalLayout& operator=(const TabViewVerticalLayout&) = delete;
  ~TabViewVerticalLayout() override;

  // views::LayoutManagerBase:
  gfx::Size GetPreferredSize(const views::View* host) const override;
  gfx::Size GetPreferredSize(
      const views::View* host,
      const views::SizeBounds& available_size) const override;

 protected:
  // views::LayoutManagerBase:
  void OnInstalled(views::View* host) override;
  views::ProposedLayout CalculateProposedLayout(
      const views::SizeBounds& size_bounds) const override;

 private:
  struct TabChildConfig {
    raw_ptr<views::View> view = nullptr;
    int min_width = 0;
    int padding = 0;
    bool align_leading = false;
    bool expand = false;
    // Some alert indicators need to decorate the close button when the tab
    // strip is collapsed. In that case, center the child and set a size of (0,
    // 0).
    bool decorate_on_collapse = false;
    // If true, reserve the child's preferred width (at least `min_width`)
    // instead of a fixed `min_width` (e.g. variable-width tree count pill).
    bool use_preferred_width = false;
    // If set on a leading child, anchor it at this exact leading inset inside
    // the TabView (ahead of `GetContentsInsets().left()`).
    std::optional<int> fixed_leading_inset;
  };

  gfx::Rect GetChildBounds(const gfx::Rect& container,
                           const TabChildConfig& config,
                           const bool center) const;

  // Calculates the visibility of child view based on various states.
  bool IsChildVisible(const views::View* child, const int width) const;

  // Ordered vector of children to be rendered in the tab.
  std::vector<TabChildConfig> tab_children_configs_;
};

#endif  // CHROME_BROWSER_UI_VIEWS_TABS_COMMON_TAB_VIEW_VERTICAL_LAYOUT_H_
