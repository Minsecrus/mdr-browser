// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_tab_feature.h"

#include <algorithm>
#include <utility>

#include "base/containers/flat_set.h"
#include "base/functional/bind.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_model.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"

namespace mdr {

namespace {

constexpr base::TimeDelta kAutoArchiveInactivityThreshold = base::Hours(24);
constexpr base::TimeDelta kAutoArchiveCheckInterval = base::Minutes(30);
constexpr size_t kMaxBranchNodesPerTab = 200;
constexpr size_t kMaxArchivedTabsStored = 100;

base::RepeatingCallbackList<void(const TabStripModel*)>&
GetTreeStateChangedCallbackList() {
  static base::NoDestructor<
      base::RepeatingCallbackList<void(const TabStripModel*)>>
      list;
  return *list;
}

bool IsEligibleTreeTab(const tabs::TabInterface* tab) {
  if (!tab || tab->IsPinned() || tab->IsSplit()) {
    return false;
  }
  const MdrTabFeature* feature = MdrTabFeature::From(tab);
  if (feature && feature->is_detaching()) {
    return false;
  }
  return true;
}

// Tree edges stay strictly within the same container scope: ungrouped tabs link
// with ungrouped tabs, and grouped tabs link with siblings inside the same
// Tab Group. Cross-group edges are ignored visually and detached on moves.
bool IsSameTreeScope(const tabs::TabInterface* a, const tabs::TabInterface* b) {
  return IsEligibleTreeTab(a) && IsEligibleTreeTab(b) &&
         a->GetGroup() == b->GetGroup();
}

tabs::TabInterface* FindTabById(const TabStripModel* model, int target_id) {
  if (!model || target_id <= 0) {
    return nullptr;
  }
  for (int i = 0; i < model->count(); ++i) {
    tabs::TabInterface* tab = model->GetTabAtIndex(i);
    if (!tab) {
      continue;
    }
    const MdrTabFeature* feature = MdrTabFeature::From(tab);
    if (feature && feature->tab_id() == target_id) {
      return tab;
    }
  }
  return nullptr;
}

void AppendArchivedTabToDb(MdrCoreService* core,
                           std::string title,
                           std::string url) {
  if (!core || url.empty()) {
    return;
  }
  const double now_ms =
      static_cast<double>(base::Time::Now().InMillisecondsSinceUnixEpoch());
  core->db()
      .AsyncCall(&MdrDatabase::GetPreference)
      .WithArgs(std::string("mdr.tabs.archived"))
      .Then(base::BindOnce(
          [](base::WeakPtr<MdrCoreService> svc, std::string t, std::string u,
             double ts, base::Value existing) {
            if (!svc) {
              return;
            }
            base::ListValue archived;
            base::DictValue item;
            item.Set("title", std::move(t));
            item.Set("url", std::move(u));
            item.Set("archivedAt", ts);
            archived.Append(std::move(item));
            if (existing.is_list()) {
              for (auto& old : existing.GetList()) {
                if (archived.size() >= kMaxArchivedTabsStored) {
                  break;
                }
                archived.Append(old.Clone());
              }
            }
            svc->db()
                .AsyncCall(base::IgnoreResult(&MdrDatabase::SetPreference))
                .WithArgs(std::string("mdr.tabs.archived"),
                          base::Value(std::move(archived)));
          },
          core->GetWeakPtr(), std::move(title), std::move(url), now_ms));
}

}  // namespace

DEFINE_USER_DATA(MdrTabFeature);

// static
MdrTabFeature* MdrTabFeature::From(tabs::TabInterface* tab) {
  return tab ? Get(tab->GetUnownedUserDataHost()) : nullptr;
}

// static
const MdrTabFeature* MdrTabFeature::From(const tabs::TabInterface* tab) {
  return tab ? Get(tab->GetUnownedUserDataHost()) : nullptr;
}

// static
MdrTabFeature* MdrTabFeature::FromWebContents(
    content::WebContents* web_contents) {
  if (!web_contents) {
    return nullptr;
  }
  tabs::TabInterface* tab =
      tabs::TabInterface::MaybeGetFromContents(web_contents);
  return From(tab);
}

// static
base::CallbackListSubscription MdrTabFeature::RegisterTreeStateChangedCallback(
    TreeStateChangedCallback callback) {
  return GetTreeStateChangedCallbackList().Add(std::move(callback));
}

MdrTabFeature::MdrTabFeature(tabs::TabInterface& tab)
    : content::WebContentsObserver(tab.GetContents()),
      tab_(&tab),
      last_active_time_(base::TimeTicks::Now()),
      scoped_unowned_user_data_(tab.GetUnownedUserDataHost(), *this) {
  if (content::WebContents* wc = tab.GetContents()) {
    const SessionID id = sessions::SessionTabHelper::IdForTab(wc);
    if (id.is_valid()) {
      cached_tab_id_ = id.id();
    }
  }

  CaptureOpenerRelationship();

  activated_sub_ = tab.RegisterDidActivate(base::BindRepeating(
      &MdrTabFeature::OnTabActivated, base::Unretained(this)));
  did_insert_sub_ = tab.RegisterDidInsert(base::BindRepeating(
      &MdrTabFeature::OnTabDidInsert, base::Unretained(this)));
  will_detach_sub_ = tab.RegisterWillDetach(base::BindRepeating(
      &MdrTabFeature::OnTabWillDetach, base::Unretained(this)));
  pinned_sub_ = tab.RegisterPinnedStateChanged(base::BindRepeating(
      &MdrTabFeature::OnPinnedStateChanged, base::Unretained(this)));
  group_sub_ = tab.RegisterGroupChanged(base::BindRepeating(
      &MdrTabFeature::OnGroupChanged, base::Unretained(this)));
  split_sub_ = tab.RegisterSplitChanged(base::BindRepeating(
      &MdrTabFeature::OnSplitChanged, base::Unretained(this)));
  discard_sub_ = tab.RegisterWillDiscardContents(base::BindRepeating(
      &MdrTabFeature::OnWillDiscardContents, base::Unretained(this)));

  auto_archive_timer_.Start(FROM_HERE, kAutoArchiveCheckInterval, this,
                            &MdrTabFeature::CheckAutoArchive);
}

MdrTabFeature::~MdrTabFeature() {
  auto_archive_timer_.Stop();
  if (!reparented_children_ && tab_) {
    is_detaching_ = true;
    BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface();
    TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
    ReparentChildrenOnClose(model);
  }
  Observe(nullptr);
}

int MdrTabFeature::tab_id() const {
  if (tab_ && tab_->GetContents()) {
    const SessionID id =
        sessions::SessionTabHelper::IdForTab(tab_->GetContents());
    if (id.is_valid()) {
      return id.id();
    }
  }
  return cached_tab_id_;
}

void MdrTabFeature::ClearParentTabId() {
  parent_tab_id_.reset();
}

// static
std::vector<tabs::TabHandle> MdrTabFeature::ExpandWithSameScopeDescendants(
    const TabStripModel* model,
    const std::vector<tabs::TabHandle>& tabs) {
  if (!model || tabs.empty()) {
    return tabs;
  }

  base::flat_set<const tabs::TabInterface*> seed_tabs;
  base::flat_set<int> seed_ids;
  for (tabs::TabHandle handle : tabs) {
    if (const tabs::TabInterface* tab = handle.Get()) {
      seed_tabs.insert(tab);
      if (IsEligibleTreeTab(tab)) {
        if (const MdrTabFeature* feature = From(tab);
            feature && feature->tab_id() > 0) {
          seed_ids.insert(feature->tab_id());
        }
      }
    }
  }
  if (seed_ids.empty()) {
    return tabs;
  }

  std::vector<tabs::TabHandle> expanded;
  expanded.reserve(tabs.size() * 2);
  for (int i = 0; i < model->count(); ++i) {
    tabs::TabInterface* candidate = model->GetTabAtIndex(i);
    if (!candidate) {
      continue;
    }
    if (seed_tabs.contains(candidate)) {
      expanded.push_back(candidate->GetHandle());
      continue;
    }
    if (!IsEligibleTreeTab(candidate)) {
      continue;
    }
    const MdrTabFeature* feature = From(candidate);
    if (!feature) {
      continue;
    }
    for (int ancestor_id : seed_ids) {
      if (feature->IsDescendantOf(ancestor_id, model)) {
        expanded.push_back(candidate->GetHandle());
        break;
      }
    }
  }

  return expanded.empty() ? tabs : expanded;
}

// static
void MdrTabFeature::ReconcileTreeAfterGroupMove(
    TabStripModel* model,
    const std::vector<tabs::TabHandle>& moved_tabs) {
  if (!model) {
    return;
  }

  for (tabs::TabHandle handle : moved_tabs) {
    tabs::TabInterface* tab = handle.Get();
    if (!tab) {
      continue;
    }
    MdrTabFeature* feature = From(tab);
    if (!feature) {
      continue;
    }
    if (feature->parent_tab_id_.has_value()) {
      tabs::TabInterface* parent_tab =
          FindTabById(model, *feature->parent_tab_id_);
      if (!parent_tab || !IsSameTreeScope(tab, parent_tab)) {
        // Parent remained in a different group/scope: detach so this moved tab
        // becomes a clean root in its new container.
        feature->parent_tab_id_.reset();
        if (parent_tab) {
          if (MdrTabFeature* parent_feature = From(parent_tab);
              parent_feature && parent_feature->tree_collapsed_ &&
              !parent_feature->HasChildren(model)) {
            parent_feature->tree_collapsed_ = false;
          }
        }
      }
    }
    if (feature->tree_collapsed_ && !feature->HasChildren(model)) {
      feature->tree_collapsed_ = false;
    }
  }

  GetTreeStateChangedCallbackList().Notify(model);
}

std::vector<int> MdrTabFeature::GetTreeAncestorChain(
    const TabStripModel* model) const {
  std::vector<int> ancestors;
  if (!model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return ancestors;
  }

  base::flat_set<int> visited;
  if (const int self_id = tab_id(); self_id > 0) {
    visited.insert(self_id);
  }

  std::optional<int> cur_parent_id = parent_tab_id_;
  while (cur_parent_id.has_value() && *cur_parent_id > 0) {
    if (!visited.insert(*cur_parent_id).second) {
      break;  // Cycle guard.
    }
    const tabs::TabInterface* parent_tab = FindTabById(model, *cur_parent_id);
    if (!parent_tab || !IsSameTreeScope(tab_, parent_tab)) {
      break;
    }
    ancestors.push_back(*cur_parent_id);
    const MdrTabFeature* parent_feature = From(parent_tab);
    cur_parent_id =
        parent_feature ? parent_feature->parent_tab_id() : std::nullopt;
  }

  std::reverse(ancestors.begin(), ancestors.end());
  return ancestors;
}

int MdrTabFeature::GetTreeDepth(const TabStripModel* model) const {
  if (!model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return 0;
  }
  const int depth = static_cast<int>(GetTreeAncestorChain(model).size());
  return std::min(depth, kMaxTreeDepth);
}

bool MdrTabFeature::IsDescendantOf(int ancestor_tab_id,
                                   const TabStripModel* model) const {
  if (ancestor_tab_id <= 0 || !model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return false;
  }
  const int self_id = tab_id();
  if (self_id == ancestor_tab_id) {
    return false;
  }

  base::flat_set<int> visited;
  if (self_id > 0) {
    visited.insert(self_id);
  }

  std::optional<int> cur_parent_id = parent_tab_id_;
  while (cur_parent_id.has_value() && *cur_parent_id > 0) {
    if (!visited.insert(*cur_parent_id).second) {
      return false;  // Cycle guard.
    }
    const tabs::TabInterface* parent_tab = FindTabById(model, *cur_parent_id);
    if (!parent_tab || !IsSameTreeScope(tab_, parent_tab)) {
      return false;
    }
    if (*cur_parent_id == ancestor_tab_id) {
      return true;
    }
    const MdrTabFeature* parent_feature = From(parent_tab);
    cur_parent_id =
        parent_feature ? parent_feature->parent_tab_id() : std::nullopt;
  }
  return false;
}

int MdrTabFeature::CountDescendants(const TabStripModel* model) const {
  if (!model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return 0;
  }
  const int my_id = tab_id();
  if (my_id <= 0) {
    return 0;
  }

  int count = 0;
  for (int i = 0; i < model->count(); ++i) {
    const tabs::TabInterface* other = model->GetTabAtIndex(i);
    if (!other || other == tab_ || !IsSameTreeScope(tab_, other)) {
      continue;
    }
    const MdrTabFeature* other_feature = From(other);
    if (other_feature && other_feature->IsDescendantOf(my_id, model)) {
      ++count;
    }
  }
  return count;
}

bool MdrTabFeature::HasChildren(const TabStripModel* model) const {
  if (!model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return false;
  }
  const int my_id = tab_id();
  if (my_id <= 0) {
    return false;
  }

  for (int i = 0; i < model->count(); ++i) {
    const tabs::TabInterface* other = model->GetTabAtIndex(i);
    if (!other || other == tab_ || !IsSameTreeScope(tab_, other)) {
      continue;
    }
    const MdrTabFeature* other_feature = From(other);
    if (other_feature && other_feature->parent_tab_id().has_value() &&
        *other_feature->parent_tab_id() == my_id) {
      return true;
    }
  }
  return false;
}

void MdrTabFeature::SetTreeCollapsed(bool collapsed) {
  if (tree_collapsed_ == collapsed) {
    return;
  }

  BrowserWindowInterface* bwi =
      tab_ ? tab_->GetBrowserWindowInterface() : nullptr;
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  if (collapsed && model && tab_) {
    // If the currently active tab is a descendant of this parent, activate the
    // parent tab first so the active tab is never hidden.
    const tabs::TabInterface* active_tab = model->GetActiveTab();
    const int my_id = tab_id();
    if (active_tab && active_tab != tab_ && my_id > 0) {
      const MdrTabFeature* active_feature = From(active_tab);
      if (active_feature && active_feature->IsDescendantOf(my_id, model)) {
        const int parent_index = model->GetIndexOfTab(tab_);
        if (parent_index != TabStripModel::kNoTab) {
          model->ActivateTabAt(parent_index);
        }
      }
    }
  }

  tree_collapsed_ = collapsed;
  if (model) {
    NotifyTreeStateChanged(model);
  }
}

bool MdrTabFeature::IsHiddenByCollapsedAncestor(
    const TabStripModel* model) const {
  if (!model || !tab_ || !IsEligibleTreeTab(tab_)) {
    return false;
  }

  base::flat_set<int> visited;
  if (const int self_id = tab_id(); self_id > 0) {
    visited.insert(self_id);
  }

  std::optional<int> cur_parent_id = parent_tab_id_;
  while (cur_parent_id.has_value() && *cur_parent_id > 0) {
    if (!visited.insert(*cur_parent_id).second) {
      return false;  // Cycle guard.
    }
    const tabs::TabInterface* parent_tab = FindTabById(model, *cur_parent_id);
    if (!parent_tab || !IsSameTreeScope(tab_, parent_tab)) {
      return false;
    }
    const MdrTabFeature* parent_feature = From(parent_tab);
    if (!parent_feature) {
      return false;
    }
    if (parent_feature->is_tree_collapsed()) {
      return true;
    }
    cur_parent_id = parent_feature->parent_tab_id();
  }
  return false;
}

void MdrTabFeature::CaptureOpenerRelationship() {
  if (!tab_ || suppress_opener_parent_) {
    return;
  }
  if (cached_tab_id_ <= 0 && tab_->GetContents()) {
    const SessionID self_id =
        sessions::SessionTabHelper::IdForTab(tab_->GetContents());
    if (self_id.is_valid()) {
      cached_tab_id_ = self_id.id();
    }
  }

  BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface();
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  if (!model) {
    return;
  }
  const int index = model->GetIndexOfTab(tab_);
  if (index == TabStripModel::kNoTab) {
    return;
  }

  // Chromium attaches an ephemeral "quick look-up" opener (marked with
  // `reset_opener_on_active_tab_change`) to standalone new tabs — such as
  // clicking the sidebar '+' button, pressing Ctrl+T, or opening a top-level
  // tab via AddTabAt — solely so closing it right away returns focus to the
  // previous tab. Keep those standalone tabs as root tree nodes.
  if (static_cast<const tabs::TabModel*>(tab_)
          ->reset_opener_on_active_tab_change()) {
    suppress_opener_parent_ = true;
    return;
  }

  tabs::TabInterface* opener = model->GetOpenerOfTabAt(index);
  if (!opener) {
    if (content::WebContents* wc = tab_->GetContents()) {
      content::WebContents* opener_wc = nullptr;
      if (content::RenderFrameHost* opener_rfh = wc->GetOpener()) {
        opener_wc = content::WebContents::FromRenderFrameHost(opener_rfh);
      }
      if (!opener_wc && wc->HasLiveOriginalOpenerChain()) {
        opener_wc = wc->GetFirstWebContentsInLiveOriginalOpenerChain();
      }
      if (opener_wc && opener_wc != wc) {
        const int opener_index = model->GetIndexOfWebContents(opener_wc);
        if (opener_index != TabStripModel::kNoTab) {
          opener = model->GetTabAtIndex(opener_index);
        }
      }
    }
  }

  if (!opener || opener == tab_ || !opener->GetContents() ||
      !IsSameTreeScope(tab_, opener)) {
    return;
  }

  const SessionID id =
      sessions::SessionTabHelper::IdForTab(opener->GetContents());
  const int self_id = tab_id();
  if (!id.is_valid() || id.id() == self_id) {
    return;
  }

  // Cycle guard: never link to a tab that is already our own descendant.
  if (MdrTabFeature* opener_feature = From(opener);
      opener_feature && self_id > 0 &&
      opener_feature->IsDescendantOf(self_id, model)) {
    return;
  }

  if (parent_tab_id_.has_value() && *parent_tab_id_ == id.id()) {
    return;
  }

  parent_tab_id_ = id.id();
  ExpandCollapsedAncestors(model);
  NotifyTreeStateChanged(model);
}

bool MdrTabFeature::ExpandCollapsedAncestors(TabStripModel* model) {
  if (!model || !tab_) {
    return false;
  }

  base::flat_set<int> visited;
  if (const int self_id = tab_id(); self_id > 0) {
    visited.insert(self_id);
  }

  bool expanded_any = false;
  std::optional<int> cur_parent_id = parent_tab_id_;
  while (cur_parent_id.has_value() && *cur_parent_id > 0) {
    if (!visited.insert(*cur_parent_id).second) {
      break;
    }
    tabs::TabInterface* parent_tab = FindTabById(model, *cur_parent_id);
    if (!parent_tab || !IsSameTreeScope(tab_, parent_tab)) {
      break;
    }
    MdrTabFeature* parent_feature = From(parent_tab);
    if (!parent_feature) {
      break;
    }
    if (parent_feature->tree_collapsed_) {
      parent_feature->tree_collapsed_ = false;
      expanded_any = true;
    }
    cur_parent_id = parent_feature->parent_tab_id();
  }

  return expanded_any;
}

void MdrTabFeature::ReparentChildrenOnClose(TabStripModel* model) {
  if (reparented_children_) {
    return;
  }
  reparented_children_ = true;

  if (!model || !tab_) {
    return;
  }
  const int my_id = tab_id();
  if (my_id <= 0) {
    return;
  }

  const std::optional<tab_groups::TabGroupId> my_group = tab_->GetGroup();
  std::optional<int> new_parent_id = parent_tab_id_;
  if (new_parent_id.has_value()) {
    tabs::TabInterface* grand_parent = FindTabById(model, *new_parent_id);
    if (*new_parent_id == my_id || !grand_parent ||
        grand_parent->GetGroup() != my_group) {
      new_parent_id.reset();
    }
  }

  bool reparented_any = false;
  for (int i = 0; i < model->count(); ++i) {
    tabs::TabInterface* other = model->GetTabAtIndex(i);
    if (!other || other == tab_ || other->GetGroup() != my_group) {
      continue;
    }
    MdrTabFeature* other_feature = From(other);
    if (other_feature && other_feature->parent_tab_id_.has_value() &&
        *other_feature->parent_tab_id_ == my_id) {
      other_feature->parent_tab_id_ = new_parent_id;
      reparented_any = true;
    }
  }

  // If this tab was the last remaining child of a collapsed parent, reset that
  // parent's collapsed flag so it never stays stuck collapsed with 0 children.
  if (parent_tab_id_.has_value()) {
    if (tabs::TabInterface* parent_tab = FindTabById(model, *parent_tab_id_);
        parent_tab && parent_tab->GetGroup() == my_group) {
      if (MdrTabFeature* parent_feature = From(parent_tab);
          parent_feature && parent_feature->tree_collapsed_ &&
          !parent_feature->HasChildren(model)) {
        parent_feature->tree_collapsed_ = false;
      }
    }
  }

  if (reparented_any || parent_tab_id_.has_value()) {
    NotifyTreeStateChanged(model);
  }
}

void MdrTabFeature::NotifyTreeStateChanged(const TabStripModel* model) {
  if (!model) {
    return;
  }
  GetTreeStateChangedCallbackList().Notify(model);
}

void MdrTabFeature::OnTabActivated(tabs::TabInterface* /*tab*/) {
  last_active_time_ = base::TimeTicks::Now();
  if (tab_) {
    if (BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface()) {
      if (TabStripModel* model = bwi->GetTabStripModel()) {
        if (ExpandCollapsedAncestors(model)) {
          NotifyTreeStateChanged(model);
        }
      }
    }
  }
}

void MdrTabFeature::OnTabDidInsert(tabs::TabInterface* /*tab*/) {
  is_detaching_ = false;
  reparented_children_ = false;

  if (cached_tab_id_ <= 0 && tab_ && tab_->GetContents()) {
    const SessionID id =
        sessions::SessionTabHelper::IdForTab(tab_->GetContents());
    if (id.is_valid()) {
      cached_tab_id_ = id.id();
    }
  }

  BrowserWindowInterface* bwi =
      tab_ ? tab_->GetBrowserWindowInterface() : nullptr;
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  if (!model) {
    return;
  }

  // If this tab moved from another window, drop any parent ID that does not
  // exist in the destination TabStripModel.
  if (parent_tab_id_.has_value() && !FindTabById(model, *parent_tab_id_)) {
    parent_tab_id_.reset();
  }

  if (!parent_tab_id_.has_value()) {
    CaptureOpenerRelationship();
  } else {
    ExpandCollapsedAncestors(model);
    NotifyTreeStateChanged(model);
  }
}

void MdrTabFeature::OnTabWillDetach(tabs::TabInterface* /*tab*/,
                                    tabs::TabInterface::DetachReason /*reason*/) {
  is_detaching_ = true;
  BrowserWindowInterface* bwi =
      tab_ ? tab_->GetBrowserWindowInterface() : nullptr;
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  ReparentChildrenOnClose(model);
}

void MdrTabFeature::OnPinnedStateChanged(tabs::TabInterface* /*tab*/,
                                         bool /*new_pinned_state*/) {
  OnTabStructureStateChanged();
}

void MdrTabFeature::OnGroupChanged(
    tabs::TabInterface* /*tab*/,
    std::optional<tab_groups::TabGroupId> /*new_group*/) {
  OnTabStructureStateChanged();
}

void MdrTabFeature::OnSplitChanged(
    tabs::TabInterface* /*tab*/,
    std::optional<split_tabs::SplitTabId> /*new_split*/) {
  OnTabStructureStateChanged();
}

void MdrTabFeature::OnTabStructureStateChanged() {
  if (!tab_) {
    return;
  }
  BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface();
  if (TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr) {
    NotifyTreeStateChanged(model);
  }
}

void MdrTabFeature::OnWillDiscardContents(tabs::TabInterface* /*tab*/,
                                          content::WebContents* /*old_wc*/,
                                          content::WebContents* new_contents) {
  Observe(new_contents);
  if (new_contents) {
    const SessionID id = sessions::SessionTabHelper::IdForTab(new_contents);
    if (id.is_valid()) {
      cached_tab_id_ = id.id();
    }
  }
}

void MdrTabFeature::OnVisibilityChanged(content::Visibility visibility) {
  if (visibility == content::Visibility::VISIBLE) {
    last_active_time_ = base::TimeTicks::Now();
  }
}

void MdrTabFeature::DidStartNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      navigation_handle->IsSameDocument()) {
    return;
  }
  // If the user navigated back and is now starting a new branch navigation,
  // snapshot the forward NavigationEntries before Chromium prunes them!
  PreserveForwardBranchBeforePrune();
}

void MdrTabFeature::PreserveForwardBranchBeforePrune() {
  content::WebContents* wc = web_contents();
  if (!wc) {
    return;
  }
  content::NavigationController& controller = wc->GetController();
  if (!controller.CanGoForward()) {
    return;
  }
  const int current_idx = controller.GetLastCommittedEntryIndex();
  const int count = controller.GetEntryCount();
  if (current_idx < 0 || current_idx + 1 >= count) {
    return;
  }

  std::string parent_id = current_branch_node_id_;
  if (content::NavigationEntry* cur_entry =
          controller.GetEntryAtIndex(current_idx)) {
    std::string existing_cur = FindNodeIdByNavEntryId(cur_entry->GetUniqueID());
    if (!existing_cur.empty()) {
      parent_id = existing_cur;
    }
  }

  for (int i = current_idx + 1; i < count; ++i) {
    content::NavigationEntry* entry = controller.GetEntryAtIndex(i);
    if (!entry || !entry->GetURL().is_valid()) {
      continue;
    }
    std::string existing = FindNodeIdByNavEntryId(entry->GetUniqueID());
    if (!existing.empty()) {
      parent_id = existing;
      continue;
    }
    BranchNode node;
    node.id = "b_" + base::NumberToString(next_branch_seq_++);
    node.parent_id = parent_id;
    node.nav_entry_id = entry->GetUniqueID();
    node.url = entry->GetURL();
    node.title = base::UTF16ToUTF8(entry->GetTitleForDisplay());
    node.visited_at_ms = base::Time::Now().InMillisecondsSinceUnixEpoch();
    parent_id = node.id;
    branch_nodes_.push_back(std::move(node));
  }

  if (branch_nodes_.size() > kMaxBranchNodesPerTab) {
    branch_nodes_.erase(
        branch_nodes_.begin(),
        branch_nodes_.begin() + (branch_nodes_.size() - kMaxBranchNodesPerTab));
  }
}

void MdrTabFeature::DidFinishNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      !navigation_handle->HasCommitted()) {
    return;
  }
  if (!parent_tab_id_.has_value()) {
    CaptureOpenerRelationship();
  }

  content::WebContents* wc = web_contents();
  if (!wc) {
    return;
  }
  content::NavigationEntry* entry = wc->GetController().GetLastCommittedEntry();
  if (!entry || !entry->GetURL().is_valid()) {
    return;
  }

  const int unique_id = entry->GetUniqueID();
  std::string existing = FindNodeIdByNavEntryId(unique_id);
  if (!existing.empty()) {
    current_branch_node_id_ = existing;
    return;
  }

  BranchNode node;
  node.id = "b_" + base::NumberToString(next_branch_seq_++);
  node.parent_id = current_branch_node_id_;
  node.nav_entry_id = unique_id;
  node.url = entry->GetURL();
  node.title = base::UTF16ToUTF8(entry->GetTitleForDisplay());
  node.visited_at_ms = base::Time::Now().InMillisecondsSinceUnixEpoch();
  current_branch_node_id_ = node.id;
  branch_nodes_.push_back(std::move(node));

  if (branch_nodes_.size() > kMaxBranchNodesPerTab) {
    branch_nodes_.erase(branch_nodes_.begin());
  }
}

void MdrTabFeature::TitleWasSet(content::NavigationEntry* entry) {
  if (!entry) {
    return;
  }
  const int uid = entry->GetUniqueID();
  for (auto& node : branch_nodes_) {
    if (node.nav_entry_id == uid) {
      node.title = base::UTF16ToUTF8(entry->GetTitleForDisplay());
      break;
    }
  }
}

std::string MdrTabFeature::FindNodeIdByNavEntryId(int nav_entry_id) const {
  for (const auto& node : branch_nodes_) {
    if (node.nav_entry_id == nav_entry_id) {
      return node.id;
    }
  }
  return {};
}

base::ListValue MdrTabFeature::BuildBranchHistoryList() const {
  base::ListValue list;
  for (const auto& node : branch_nodes_) {
    base::DictValue d;
    d.Set("id", node.id);
    if (!node.parent_id.empty()) {
      d.Set("parentId", node.parent_id);
    }
    d.Set("title", node.title.empty() ? node.url.spec() : node.title);
    d.Set("url", node.url.spec());
    d.Set("current", node.id == current_branch_node_id_);
    d.Set("visitedAt", static_cast<double>(node.visited_at_ms));
    list.Append(std::move(d));
  }
  return list;
}

void MdrTabFeature::ArchiveAndClose() {
  content::WebContents* wc = web_contents();
  if (!wc || !tab_) {
    return;
  }
  const GURL url = wc->GetLastCommittedURL();
  const std::string title = base::UTF16ToUTF8(wc->GetTitle());
  if (MdrCoreService* core =
          MdrCoreServiceFactory::GetForBrowserContext(wc->GetBrowserContext());
      core && url.is_valid() && !url.SchemeIs("mdr")) {
    AppendArchivedTabToDb(core, title.empty() ? url.spec() : title, url.spec());
  }

  BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface();
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  if (!model || model->count() <= 1) {
    return;
  }
  const int index = model->GetIndexOfTab(tab_);
  if (index != TabStripModel::kNoTab) {
    model->CloseWebContentsAt(index, TabCloseTypes::CLOSE_NONE);
  }
}

void MdrTabFeature::CheckAutoArchive() {
  content::WebContents* wc = web_contents();
  if (!wc || !tab_) {
    return;
  }
  if (tab_->IsActivated() || wc->IsCurrentlyAudible() ||
      wc->GetVisibility() == content::Visibility::VISIBLE) {
    last_active_time_ = base::TimeTicks::Now();
    return;
  }
  if (base::TimeTicks::Now() - last_active_time_ <
      kAutoArchiveInactivityThreshold) {
    return;
  }

  BrowserWindowInterface* bwi = tab_->GetBrowserWindowInterface();
  TabStripModel* model = bwi ? bwi->GetTabStripModel() : nullptr;
  if (!model || model->count() <= 1) {
    return;
  }
  const int index = model->GetIndexOfTab(tab_);
  if (index == TabStripModel::kNoTab || model->IsTabPinned(index)) {
    return;
  }
  if (wc->GetLastCommittedURL().SchemeIs("mdr")) {
    return;
  }

  ArchiveAndClose();
}

}  // namespace mdr
