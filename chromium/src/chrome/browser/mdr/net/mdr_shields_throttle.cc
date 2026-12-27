// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_shields_throttle.h"

#include <cstdint>
#include <string_view>
#include <utility>

#include "base/functional/bind.h"
#include "base/location.h"
#include "base/no_destructor.h"
#include "base/sequence_checker.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"
#include "mojo/public/cpp/bindings/pending_remote.h"
#include "mojo/public/cpp/bindings/receiver_set.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "mojo/public/cpp/bindings/self_owned_receiver.h"
#include "net/base/net_errors.h"
#include "net/url_request/redirect_info.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/url_loader_completion_status.h"
#include "services/network/public/cpp/url_loader_factory_builder.h"
#include "services/network/public/mojom/url_loader.mojom.h"
#include "services/network/public/mojom/url_loader_factory.mojom.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr char kShieldsCancelReason[] = "MDR Shields";

bool IsInternalBrowserScheme(std::string_view scheme) {
  return scheme == "mdr" || scheme == "lab" || scheme == "chrome" ||
         scheme == "chrome-untrusted" || scheme == "devtools" ||
         scheme == "chrome-extension";
}

scoped_refptr<base::SequencedTaskRunner> GetShieldsSubresourceTaskRunner() {
  static base::NoDestructor<scoped_refptr<base::SequencedTaskRunner>> runner(
      base::ThreadPool::CreateSequencedTaskRunner(
          {base::TaskPriority::USER_BLOCKING,
           base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN}));
  return *runner;
}

// Minimal self-owned URLLoader that delivers ERR_BLOCKED_BY_CLIENT cleanly and
// destroys itself as soon as the renderer drops its loader pipe.
class MdrShieldsBlockedURLLoader : public network::mojom::URLLoader {
 public:
  static void SendBlocked(
      mojo::PendingReceiver<network::mojom::URLLoader> loader_receiver,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote) {
    auto impl =
        std::make_unique<MdrShieldsBlockedURLLoader>(std::move(client_remote));
    MdrShieldsBlockedURLLoader* raw = impl.get();
    mojo::MakeSelfOwnedReceiver(std::move(impl), std::move(loader_receiver));
    raw->client_->OnComplete(
        network::URLLoaderCompletionStatus(net::ERR_BLOCKED_BY_CLIENT));
  }

  explicit MdrShieldsBlockedURLLoader(
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote)
      : client_(std::move(client_remote)) {}
  ~MdrShieldsBlockedURLLoader() override = default;

  // network::mojom::URLLoader:
  void FollowRedirect(
      network::HttpRequestHeadersUpdateParams /*headers_update_params*/,
      const std::optional<GURL>& /*new_url*/) override {}
  void SetPriority(net::RequestPriority /*priority*/,
                   int32_t /*intra_priority_value*/) override {}

 private:
  mojo::Remote<network::mojom::URLLoaderClient> client_;
};

// Lightweight off-UI-thread URLLoaderFactory interceptor running exclusively on
// GetShieldsSubresourceTaskRunner(). Evaluates subresource requests against the
// immutable MdrShieldsEngine snapshot with zero UI-thread hops, zero header
// dictionary copying, and zero-copy URLLoaderClient forwarding when allowed.
class MdrShieldsSubresourceFactory : public network::mojom::URLLoaderFactory {
 public:
  static void CreateOnTaskRunner(
      scoped_refptr<MdrShieldsEngine::SharedState> state,
      int tab_id,
      std::string page_host,
      mojo::PendingReceiver<network::mojom::URLLoaderFactory> receiver,
      mojo::PendingRemote<network::mojom::URLLoaderFactory> target_factory) {
    // Self-owned: deletes itself once all receivers or target_factory
    // disconnect.
    new MdrShieldsSubresourceFactory(std::move(state), tab_id,
                                     std::move(page_host), std::move(receiver),
                                     std::move(target_factory));
  }

  MdrShieldsSubresourceFactory(const MdrShieldsSubresourceFactory&) = delete;
  MdrShieldsSubresourceFactory& operator=(const MdrShieldsSubresourceFactory&) =
      delete;

  // network::mojom::URLLoaderFactory:
  void CreateLoaderAndStart(
      mojo::PendingReceiver<network::mojom::URLLoader> loader,
      int32_t request_id,
      uint32_t options,
      const network::ResourceRequest& request,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client,
      const net::MutableNetworkTrafficAnnotationTag& traffic_annotation)
      override {
    DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);

    if (state_ && state_->IsGlobalEnabled() && request.url.is_valid() &&
        (request.url.SchemeIsHTTPOrHTTPS() || request.url.SchemeIsWSOrWSS())) {
      const MdrResourceType resource_type =
          MdrShieldsEngine::ResolveResourceType(request);
      MdrShieldsMatchResult result = state_->Evaluate(
          request.url, request.request_initiator, resource_type, page_host_);
      if (result.blocked) {
        const std::string_view initiator_host =
            (request.request_initiator && !request.request_initiator->opaque())
                ? std::string_view(request.request_initiator->host())
                : std::string_view();
        state_->RecordBlocked(tab_id_, request.url, page_host_, initiator_host,
                              resource_type, result.matched_rule);
        MdrShieldsBlockedURLLoader::SendBlocked(std::move(loader),
                                                std::move(client));
        return;
      }
    }

    if (target_factory_.is_bound()) {
      target_factory_->CreateLoaderAndStart(
          std::move(loader), request_id, options, request, std::move(client),
          traffic_annotation);
    }
  }

  void Clone(mojo::PendingReceiver<network::mojom::URLLoaderFactory> factory)
      override {
    DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
    receivers_.Add(this, std::move(factory));
  }

 private:
  MdrShieldsSubresourceFactory(
      scoped_refptr<MdrShieldsEngine::SharedState> state,
      int tab_id,
      std::string page_host,
      mojo::PendingReceiver<network::mojom::URLLoaderFactory> receiver,
      mojo::PendingRemote<network::mojom::URLLoaderFactory> target_factory)
      : state_(std::move(state)),
        tab_id_(tab_id),
        page_host_(std::move(page_host)),
        target_factory_(std::move(target_factory)) {
    receivers_.set_disconnect_handler(
        base::BindRepeating(&MdrShieldsSubresourceFactory::OnReceiverDisconnect,
                            base::Unretained(this)));
    target_factory_.set_disconnect_handler(
        base::BindOnce(&MdrShieldsSubresourceFactory::OnTargetDisconnect,
                       base::Unretained(this)));
    receivers_.Add(this, std::move(receiver));
  }

  ~MdrShieldsSubresourceFactory() override = default;

  void OnReceiverDisconnect() {
    DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
    if (receivers_.empty()) {
      delete this;
    }
  }

  void OnTargetDisconnect() {
    DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
    receivers_.Clear();
    delete this;
  }

  scoped_refptr<MdrShieldsEngine::SharedState> state_;
  const int tab_id_;
  const std::string page_host_;
  mojo::ReceiverSet<network::mojom::URLLoaderFactory> receivers_;
  mojo::Remote<network::mojom::URLLoaderFactory> target_factory_;
  SEQUENCE_CHECKER(sequence_checker_);
};

}  // namespace

// static
std::unique_ptr<MdrShieldsThrottle> MdrShieldsThrottle::MaybeCreate(
    MdrShieldsEngine* engine,
    content::WebContents* web_contents) {
  if (!engine || !engine->IsGlobalEnabled() || IsMatrixWindow(web_contents)) {
    return nullptr;
  }
  int tab_id = 0;
  std::string page_host;
  if (web_contents) {
    tab_id = sessions::SessionTabHelper::IdForTab(web_contents).id();
    const GURL& current_url = web_contents->GetLastCommittedURL();
    if (current_url.is_valid() && current_url.SchemeIsHTTPOrHTTPS()) {
      page_host = current_url.GetHost();
    }
  }
  return std::make_unique<MdrShieldsThrottle>(engine->shared_state(), tab_id,
                                              std::move(page_host));
}

// static
std::unique_ptr<MdrShieldsThrottle> MdrShieldsThrottle::MaybeCreate(
    MdrShieldsEngine* engine,
    int tab_id,
    std::string page_host) {
  if (!engine || !engine->IsGlobalEnabled()) {
    return nullptr;
  }
  return std::make_unique<MdrShieldsThrottle>(engine->shared_state(), tab_id,
                                              std::move(page_host));
}

// static
void MdrShieldsThrottle::MaybeProxySubresources(
    MdrShieldsEngine* engine,
    content::RenderFrameHost* frame,
    content::ContentBrowserClient::URLLoaderFactoryType type,
    const url::Origin& request_initiator,
    network::URLLoaderFactoryBuilder& factory_builder) {
  if (!engine || !engine->IsGlobalEnabled()) {
    return;
  }

  using FactoryType = content::ContentBrowserClient::URLLoaderFactoryType;
  if (type != FactoryType::kDocumentSubResource &&
      type != FactoryType::kWorkerSubResource &&
      type != FactoryType::kServiceWorkerSubResource) {
    return;
  }

  // Never intercept browser-internal WebUI or extension subresources.
  if (!request_initiator.opaque() &&
      IsInternalBrowserScheme(request_initiator.scheme())) {
    return;
  }

  int tab_id = 0;
  std::string page_host;
  if (frame) {
    if (content::WebContents* wc =
            content::WebContents::FromRenderFrameHost(frame)) {
      tab_id = sessions::SessionTabHelper::IdForTab(wc).id();
    }
    content::RenderFrameHost* outermost = frame->GetOutermostMainFrame();
    if (outermost && outermost != frame) {
      // Subframe: attribute to the top-level document's host so per-site pause
      // applies consistently across iframes on the page.
      const GURL& top_url = outermost->GetLastCommittedURL();
      if (top_url.is_valid() && IsInternalBrowserScheme(top_url.scheme())) {
        return;
      }
      if (top_url.is_valid() && top_url.SchemeIsHTTPOrHTTPS()) {
        page_host = top_url.GetHost();
      }
    }
  }

  if (page_host.empty() && !request_initiator.opaque() &&
      (request_initiator.scheme() == "http" ||
       request_initiator.scheme() == "https")) {
    page_host = request_initiator.host();
  }
  if (page_host.empty() && frame) {
    const GURL& frame_url = frame->GetLastCommittedURL();
    if (frame_url.is_valid() && frame_url.SchemeIsHTTPOrHTTPS()) {
      page_host = frame_url.GetHost();
    }
  }

  // Zero-overhead bypass when the site is paused in Shields.
  if (!page_host.empty() && engine->IsHostPaused(page_host)) {
    return;
  }

  auto [receiver, remote] = factory_builder.Append();
  GetShieldsSubresourceTaskRunner()->PostTask(
      FROM_HERE,
      base::BindOnce(&MdrShieldsSubresourceFactory::CreateOnTaskRunner,
                     engine->shared_state(), tab_id, std::move(page_host),
                     std::move(receiver), std::move(remote)));
}

MdrShieldsThrottle::MdrShieldsThrottle(
    scoped_refptr<MdrShieldsEngine::SharedState> state,
    int tab_id,
    std::string page_host)
    : state_(std::move(state)),
      tab_id_(tab_id),
      page_host_(std::move(page_host)) {}

MdrShieldsThrottle::~MdrShieldsThrottle() = default;

void MdrShieldsThrottle::DetachFromCurrentSequence() {}

void MdrShieldsThrottle::WillStartRequest(network::ResourceRequest* request,
                                          bool* /*defer*/) {
  if (!request || !state_ || !state_->IsGlobalEnabled()) {
    return;
  }
  // Match other internal WebUI subresources, including requests issued by a
  // worker with no WebContents. Block reports also feed the X-Ray recorder.
  if (request->request_initiator && IsMatrixOrigin(*request->request_initiator)) {
    state_ = nullptr;
    return;
  }
  if (!request->url.is_valid() ||
      (!request->url.SchemeIsHTTPOrHTTPS() &&
       !request->url.SchemeIsWSOrWSS())) {
    return;
  }

  resource_type_ = MdrShieldsEngine::ResolveResourceType(*request);
  initiator_ = request->request_initiator;

  // Reset per-tab blocked badge counter at the start of a top-level document
  // navigation, and update page_host_ to the navigating host.
  if (resource_type_ == MdrResourceType::kDocument) {
    if (tab_id_ > 0) {
      state_->ResetTabBlockedCount(tab_id_);
    }
    page_host_ = request->url.GetHost();
  } else if (page_host_.empty()) {
    if (request->request_initiator && !request->request_initiator->opaque()) {
      page_host_ = request->request_initiator->host();
    } else if (request->referrer.is_valid() &&
               request->referrer.SchemeIsHTTPOrHTTPS()) {
      page_host_ = request->referrer.GetHost();
    }
  }

  MdrShieldsMatchResult result = state_->Evaluate(
      request->url, initiator_, resource_type_, page_host_);
  if (result.blocked) {
    const std::string_view initiator_host =
        (initiator_ && !initiator_->opaque())
            ? std::string_view(initiator_->host())
            : std::string_view();
    state_->RecordBlocked(tab_id_, request->url, page_host_, initiator_host,
                          resource_type_, result.matched_rule);
    if (delegate_) {
      delegate_->CancelWithError(net::ERR_BLOCKED_BY_CLIENT,
                                 kShieldsCancelReason);
    }
  }
}

void MdrShieldsThrottle::WillRedirectRequest(
    net::RedirectInfo* redirect_info,
    const network::mojom::URLResponseHead& /*response_head*/,
    bool* /*defer*/,
    network::HttpRequestHeadersUpdateParams* /*headers_update_params*/) {
  if (!redirect_info || !state_ || !state_->IsGlobalEnabled()) {
    return;
  }
  if (!redirect_info->new_url.is_valid() ||
      (!redirect_info->new_url.SchemeIsHTTPOrHTTPS() &&
       !redirect_info->new_url.SchemeIsWSOrWSS())) {
    return;
  }

  if (resource_type_ == MdrResourceType::kDocument) {
    page_host_ = redirect_info->new_url.GetHost();
  }

  MdrShieldsMatchResult result = state_->Evaluate(
      redirect_info->new_url, initiator_, resource_type_, page_host_);
  if (result.blocked) {
    const std::string_view initiator_host =
        (initiator_ && !initiator_->opaque())
            ? std::string_view(initiator_->host())
            : std::string_view();
    state_->RecordBlocked(tab_id_, redirect_info->new_url, page_host_,
                          initiator_host, resource_type_, result.matched_rule);
    if (delegate_) {
      delegate_->CancelWithError(net::ERR_BLOCKED_BY_CLIENT,
                                 kShieldsCancelReason);
    }
  }
}

}  // namespace mdr
