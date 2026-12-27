// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_TAB_FEATURE_H_
#define CHROME_BROWSER_MDR_UI_MDR_TAB_FEATURE_H_

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
#include "url/gurl.h"

class TabStripModel;

namespace mdr {

// Per-tab feature owned by tabs::TabFeatures providing:
//   1. Parent-child Trail tree opener tracking & native vertical Tree Tabs
//   2. 24h inactivity Auto-Archive into MdrDatabase + "Done" archive-and-close
//   3. Branching Tree History DAG preserving forward branches before Chromium
//      prunes them on back -> new navigation
//   4. Per-tab audio gain state
class MdrTabFeature : public content::WebContentsObserver {
 public:
  DECLARE_USER_DATA(MdrTabFeature);

  static constexpr int kMaxTreeDepth = 4;

  using TreeStateChangedCallback =
      base::RepeatingCallback<void(const TabStripModel*)>;

  struct BranchNode {
    std::string id;
    std::string parent_id;
    int nav_entry_id = 0;
    GURL url;
    std::string title;
    int64_t visited_at_ms = 0;
  };

  explicit MdrTabFeature(tabs::TabInterface& tab);
  MdrTabFeature(const MdrTabFeature&) = delete;
  MdrTabFeature& operator=(const MdrTabFeature&) = delete;
  ~MdrTabFeature() override;

  static MdrTabFeature* From(tabs::TabInterface* tab);
  static const MdrTabFeature* From(const tabs::TabInterface* tab);
  static MdrTabFeature* FromWebContents(content::WebContents* web_contents);

  // Registers a callback invoked whenever tree parent-child relationships or
  // collapse state change in any TabStripModel.
  static base::CallbackListSubscription RegisterTreeStateChangedCallback(
      TreeStateChangedCallback callback);

  // Archives this tab's title/URL into MdrDatabase ('mdr.tabs.archived') and
  // closes it cleanly ("Done" workflow).
  void ArchiveAndClose();

  // Serializes the tab's Branching History DAG for mdr://sidepanel.
  base::ListValue BuildBranchHistoryList() const;

  int tab_id() const;
  std::optional<int> parent_tab_id() const { return parent_tab_id_; }
  void ClearParentTabId();
  bool is_detaching() const { return is_detaching_; }

  // Native Vertical Tree Tabs queries & collapse controls:
  int GetTreeDepth(const TabStripModel* model) const;
  int CountDescendants(const TabStripModel* model) const;
  bool HasChildren(const TabStripModel* model) const;
  bool is_tree_collapsed() const { return tree_collapsed_; }
  void SetTreeCollapsed(bool collapsed);
  bool IsHiddenByCollapsedAncestor(const TabStripModel* model) const;
  bool IsDescendantOf(int ancestor_tab_id, const TabStripModel* model) const;
  // Returns open eligible ancestor tab IDs ordered from outermost root down to
  // immediate parent (used to render vertical tree connector hairlines).
  std::vector<int> GetTreeAncestorChain(const TabStripModel* model) const;

  // Subtree-aware Tab Group helpers: expands a set of tabs to include all
  // same-scope tree descendants (preserving TabStrip order, deduplicated) and
  // cleans up cross-group parent links after a group move completes.
  static std::vector<tabs::TabHandle> ExpandWithSameScopeDescendants(
      const TabStripModel* model,
      const std::vector<tabs::TabHandle>& tabs);
  static void ReconcileTreeAfterGroupMove(
      TabStripModel* model,
      const std::vector<tabs::TabHandle>& moved_tabs);

  base::TimeTicks last_active_time() const { return last_active_time_; }
  double audio_gain() const { return audio_gain_; }
  void set_audio_gain(double gain) { audio_gain_ = gain; }

  // content::WebContentsObserver:
  void DidStartNavigation(
      content::NavigationHandle* navigation_handle) override;
  void DidFinishNavigation(
      content::NavigationHandle* navigation_handle) override;
  void TitleWasSet(content::NavigationEntry* entry) override;
  void OnVisibilityChanged(content::Visibility visibility) override;

 private:
  void CaptureOpenerRelationship();
  bool ExpandCollapsedAncestors(TabStripModel* model);
  void ReparentChildrenOnClose(TabStripModel* model);
  void NotifyTreeStateChanged(const TabStripModel* model);
  void PreserveForwardBranchBeforePrune();
  void CheckAutoArchive();
  void OnTabActivated(tabs::TabInterface* tab);
  void OnTabDidInsert(tabs::TabInterface* tab);
  void OnTabWillDetach(tabs::TabInterface* tab,
                       tabs::TabInterface::DetachReason reason);
  void OnPinnedStateChanged(tabs::TabInterface* tab, bool new_pinned_state);
  void OnGroupChanged(tabs::TabInterface* tab,
                      std::optional<tab_groups::TabGroupId> new_group);
  void OnSplitChanged(tabs::TabInterface* tab,
                      std::optional<split_tabs::SplitTabId> new_split);
  void OnTabStructureStateChanged();
  void OnWillDiscardContents(tabs::TabInterface* tab,
                             content::WebContents* old_contents,
                             content::WebContents* new_contents);
  std::string FindNodeIdByNavEntryId(int nav_entry_id) const;

  raw_ptr<tabs::TabInterface> tab_;
  int cached_tab_id_ = 0;
  std::optional<int> parent_tab_id_;
  bool tree_collapsed_ = false;
  bool is_detaching_ = false;
  bool reparented_children_ = false;
  bool suppress_opener_parent_ = false;
  base::TimeTicks last_active_time_;
  double audio_gain_ = 1.0;

  std::vector<BranchNode> branch_nodes_;
  std::string current_branch_node_id_;
  int next_branch_seq_ = 1;

  base::RepeatingTimer auto_archive_timer_;
  base::CallbackListSubscription activated_sub_;
  base::CallbackListSubscription did_insert_sub_;
  base::CallbackListSubscription will_detach_sub_;
  base::CallbackListSubscription pinned_sub_;
  base::CallbackListSubscription group_sub_;
  base::CallbackListSubscription split_sub_;
  base::CallbackListSubscription discard_sub_;
  ui::ScopedUnownedUserData<MdrTabFeature> scoped_unowned_user_data_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_TAB_FEATURE_H_
