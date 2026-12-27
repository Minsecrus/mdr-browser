// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_proxying_url_loader_factory.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/byte_size.h"
#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/memory/self_deleting.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "mojo/public/cpp/bindings/self_owned_receiver.h"
#include "mojo/public/cpp/system/data_pipe.h"
#include "mojo/public/cpp/system/data_pipe_producer.h"
#include "mojo/public/cpp/system/string_data_source.h"
#include "net/base/load_timing_info.h"
#include "net/base/net_errors.h"
#include "net/http/http_request_headers.h"
#include "net/http/http_response_headers.h"
#include "net/http/http_util.h"
#include "net/http/http_version.h"
#include "net/url_request/redirect_info.h"
#include "services/network/public/cpp/parsed_headers.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/url_loader_completion_status.h"
#include "services/network/public/cpp/url_loader_factory_builder.h"
#include "services/network/public/mojom/early_hints.mojom.h"
#include "services/network/public/mojom/url_loader.mojom.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "url/gurl.h"

namespace mdr {

namespace {

base::DictValue CaptureRequestHeaders(const network::ResourceRequest& request) {
  base::DictValue dict;
  auto collect = [&](const net::HttpRequestHeaders& hdrs) {
    net::HttpRequestHeaders::Iterator it(hdrs);
    while (it.GetNext()) {
      const std::string lower = base::ToLowerASCII(it.name());
      if (const std::string* prev = dict.FindString(lower)) {
        if (*prev != it.value()) {
          dict.Set(lower, *prev + ", " + it.value());
        }
      } else {
        dict.Set(lower, it.value());
      }
    }
  };
  collect(request.headers);
  collect(request.cors_exempt_headers);
  if (!dict.FindString("host") && request.url.has_host()) {
    dict.Set("host", request.url.has_port()
                         ? request.url.GetHost() + ":" + request.url.GetPort()
                         : request.url.GetHost());
  }
  if (!dict.FindString("origin") && request.request_initiator &&
      !request.request_initiator->opaque()) {
    dict.Set("origin", request.request_initiator->Serialize());
  }
  if (!dict.FindString("referer") && request.referrer.is_valid()) {
    dict.Set("referer", request.referrer.spec());
  }
  return dict;
}

std::string ResolveProtocol(const network::mojom::URLResponseHead& head) {
  const std::string& alpn = head.alpn_negotiated_protocol;
  const std::string lower = base::ToLowerASCII(alpn);
  if (!alpn.empty() && lower != "unknown" && lower != "unspecified") {
    return alpn;
  }
  if (head.headers) {
    const net::HttpVersion ver = head.headers->GetHttpVersion();
    if (ver.major_value() > 0) {
      if (ver.major_value() == 2) {
        return "h2";
      }
      if (ver.major_value() == 3) {
        return "h3";
      }
      return "http/" + base::NumberToString(ver.major_value()) + "." +
             base::NumberToString(ver.minor_value());
    }
  }
  return "http/1.1";
}

// Self-owned synthetic response loader used for local Mock rules and synthetic
// CORS OPTIONS 204 preflight replies.
class MdrSyntheticResponseLoader : public network::mojom::URLLoader {
 public:
  static void SendError(
      mojo::PendingReceiver<network::mojom::URLLoader> loader_receiver,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote,
      int net_error) {
    auto impl = std::make_unique<MdrSyntheticResponseLoader>(
        std::move(client_remote));
    MdrSyntheticResponseLoader* raw = impl.get();
    mojo::MakeSelfOwnedReceiver(std::move(impl), std::move(loader_receiver));
    raw->client_->OnComplete(network::URLLoaderCompletionStatus(net_error));
  }

  static void Send(
      mojo::PendingReceiver<network::mojom::URLLoader> loader_receiver,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote,
      const GURL& url,
      int status_code,
      const std::string& headers_json,
      const std::string& body,
      bool inject_permissive_cors,
      const std::string& request_origin) {
    auto impl = std::make_unique<MdrSyntheticResponseLoader>(
        std::move(client_remote));
    MdrSyntheticResponseLoader* raw = impl.get();
    mojo::MakeSelfOwnedReceiver(std::move(impl), std::move(loader_receiver));
    raw->Deliver(url, status_code, headers_json, body, inject_permissive_cors,
                 request_origin);
  }

  explicit MdrSyntheticResponseLoader(
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote)
      : client_(std::move(client_remote)) {}
  ~MdrSyntheticResponseLoader() override = default;

  // network::mojom::URLLoader:
  void FollowRedirect(
      network::HttpRequestHeadersUpdateParams /*headers_update_params*/,
      const std::optional<GURL>& /*new_url*/) override {}
  void SetPriority(net::RequestPriority /*priority*/,
                   int32_t /*intra_priority_value*/) override {}

 private:
  void Deliver(const GURL& url,
               int status_code,
               const std::string& headers_json,
               const std::string& body,
               bool inject_permissive_cors,
               const std::string& request_origin) {
    const int code = status_code > 0 ? status_code : 200;
    std::string raw_headers =
        "HTTP/1.1 " + base::NumberToString(code) + " OK\r\n";

    bool has_content_type = false;
    if (!headers_json.empty()) {
      if (auto parsed = base::JSONReader::ReadDict(
              headers_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        for (const auto [k, v] : *parsed) {
          if (v.is_string()) {
            if (base::EqualsCaseInsensitiveASCII(k, "content-type")) {
              has_content_type = true;
            }
            raw_headers.append(k).append(": ").append(v.GetString()).append("\r\n");
          }
        }
      }
    }
    if (!has_content_type && !body.empty()) {
      raw_headers.append("Content-Type: application/json; charset=utf-8\r\n");
    }
    if (inject_permissive_cors) {
      raw_headers.append("Access-Control-Allow-Origin: ")
          .append(request_origin.empty() ? "*" : request_origin)
          .append("\r\n");
      raw_headers.append("Access-Control-Allow-Methods: *\r\n");
      raw_headers.append("Access-Control-Allow-Headers: *\r\n");
      raw_headers.append("Access-Control-Allow-Credentials: true\r\n");
    }
    raw_headers.append("Content-Length: ")
        .append(base::NumberToString(body.size()))
        .append("\r\n\r\n");

    auto head = network::mojom::URLResponseHead::New();
    head->headers = base::MakeRefCounted<net::HttpResponseHeaders>(
        net::HttpUtil::AssembleRawHeaders(raw_headers));
    head->headers->GetMimeType(&head->mime_type);
    head->headers->GetCharset(&head->charset);
    head->content_length = static_cast<int64_t>(body.size());
    head->parsed_headers =
        network::PopulateParsedHeaders(head->headers.get(), url);
    head->request_time = base::Time::Now();
    head->response_time = head->request_time;

    if (body.empty()) {
      mojo::ScopedDataPipeProducerHandle prod;
      mojo::ScopedDataPipeConsumerHandle cons;
      if (mojo::CreateDataPipe(nullptr, prod, cons) == MOJO_RESULT_OK) {
        prod.reset();
        client_->OnReceiveResponse(std::move(head), std::move(cons),
                                   std::nullopt);
      }
      client_->OnComplete(network::URLLoaderCompletionStatus(net::OK));
      return;
    }

    MojoCreateDataPipeOptions pipe_opts = {};
    pipe_opts.struct_size = sizeof(pipe_opts);
    pipe_opts.flags = MOJO_CREATE_DATA_PIPE_FLAG_NONE;
    pipe_opts.element_num_bytes = 1;
    pipe_opts.capacity_num_bytes =
        static_cast<uint32_t>(std::min<size_t>(body.size(), 64 * 1024));

    mojo::ScopedDataPipeProducerHandle prod;
    mojo::ScopedDataPipeConsumerHandle cons;
    if (mojo::CreateDataPipe(&pipe_opts, prod, cons) != MOJO_RESULT_OK) {
      client_->OnComplete(network::URLLoaderCompletionStatus(net::ERR_FAILED));
      return;
    }

    client_->OnReceiveResponse(std::move(head), std::move(cons), std::nullopt);

    body_size_ = body.size();
    producer_ = std::make_unique<mojo::DataPipeProducer>(std::move(prod));
    auto source = std::make_unique<mojo::StringDataSource>(
        base::span<const char>(body),
        mojo::StringDataSource::AsyncWritingMode::
            STRING_MAY_BE_INVALIDATED_BEFORE_COMPLETION);
    producer_->Write(
        std::move(source),
        base::BindOnce(&MdrSyntheticResponseLoader::OnWriteComplete,
                       weak_ptr_factory_.GetWeakPtr()));
  }

  void OnWriteComplete(MojoResult result) {
    producer_.reset();
    network::URLLoaderCompletionStatus status(
        result == MOJO_RESULT_OK ? net::OK : net::ERR_FAILED);
    status.encoded_body_length =
        base::ByteSize(static_cast<uint64_t>(body_size_));
    status.decoded_body_length =
        base::ByteSize(static_cast<uint64_t>(body_size_));
    client_->OnComplete(status);
  }

  mojo::Remote<network::mojom::URLLoaderClient> client_;
  std::unique_ptr<mojo::DataPipeProducer> producer_;
  size_t body_size_ = 0;
  base::WeakPtrFactory<MdrSyntheticResponseLoader> weak_ptr_factory_{this};
};

// Lightweight URLLoaderClient interceptor capturing X-Ray timing/headers and
// applying optional per-host CORS/CSP bypass header rewriting.
class MdrObservingURLLoaderClient : public network::mojom::URLLoaderClient {
 public:
  static mojo::PendingRemote<network::mojom::URLLoaderClient> Wrap(
      base::WeakPtr<content::BrowserContext> browser_context,
      int tab_id,
      const GURL& url,
      const std::string& method,
      const std::string& request_origin,
      base::DictValue request_headers,
      bool bypass_cors_csp,
      bool record_telemetry,
      mojo::PendingRemote<network::mojom::URLLoaderClient> downstream_client) {
    mojo::PendingRemote<network::mojom::URLLoaderClient> proxy_remote;
    auto impl = std::make_unique<MdrObservingURLLoaderClient>(
        std::move(browser_context), tab_id, url, method, request_origin,
        std::move(request_headers), bypass_cors_csp, record_telemetry,
        std::move(downstream_client));
    mojo::MakeSelfOwnedReceiver(std::move(impl),
                                proxy_remote.InitWithNewPipeAndPassReceiver());
    return proxy_remote;
  }

  MdrObservingURLLoaderClient(
      base::WeakPtr<content::BrowserContext> browser_context,
      int tab_id,
      const GURL& url,
      const std::string& method,
      const std::string& request_origin,
      base::DictValue request_headers,
      bool bypass_cors_csp,
      bool record_telemetry,
      mojo::PendingRemote<network::mojom::URLLoaderClient> downstream_client)
      : browser_context_(std::move(browser_context)),
        tab_id_(tab_id),
        url_(url),
        method_(method),
        request_origin_(request_origin),
        request_headers_(std::move(request_headers)),
        bypass_cors_csp_(bypass_cors_csp),
        record_telemetry_(record_telemetry),
        downstream_(std::move(downstream_client)) {}

  ~MdrObservingURLLoaderClient() override {
    if (record_telemetry_ && response_received_ && !recorded_) {
      const int64_t fallback_size =
          transfer_size_ > 0 ? transfer_size_ : std::max<int64_t>(0, content_length_);
      FlushTelemetry(fallback_size, 0.0);
    }
  }

  void OnReceiveEarlyHints(
      network::mojom::EarlyHintsPtr early_hints) override {
    downstream_->OnReceiveEarlyHints(std::move(early_hints));
  }

  void OnReceiveResponse(
      network::mojom::URLResponseHeadPtr head,
      mojo::ScopedDataPipeConsumerHandle body,
      std::optional<mojo_base::BigBuffer> cached_metadata) override {
    if (head && head->headers && bypass_cors_csp_) {
      auto mutable_headers =
          base::MakeRefCounted<net::HttpResponseHeaders>(
              head->headers->raw_headers());
      mutable_headers->RemoveHeader("content-security-policy");
      mutable_headers->RemoveHeader("content-security-policy-report-only");
      mutable_headers->RemoveHeader("x-frame-options");
      mutable_headers->RemoveHeader("access-control-allow-origin");
      mutable_headers->AddHeader(
          "Access-Control-Allow-Origin",
          request_origin_.empty() ? "*" : request_origin_);
      mutable_headers->RemoveHeader("access-control-allow-credentials");
      mutable_headers->AddHeader("Access-Control-Allow-Credentials", "true");
      head->headers = std::move(mutable_headers);
      head->parsed_headers =
          network::PopulateParsedHeaders(head->headers.get(), url_);
    }

    if (record_telemetry_ && head) {
      response_received_ = true;
      response_received_time_ = base::TimeTicks::Now();
      saved_protocol_ = ResolveProtocol(*head);
      saved_headers_ = head->headers;
      saved_timing_ = head->load_timing;
      saved_from_cache_ = head->was_fetched_via_cache;
      content_length_ = head->content_length;
    }

    downstream_->OnReceiveResponse(std::move(head), std::move(body),
                                   std::move(cached_metadata));
  }

  void OnReceiveRedirect(const net::RedirectInfo& redirect_info,
                         network::mojom::URLResponseHeadPtr head) override {
    url_ = redirect_info.new_url;
    method_ = redirect_info.new_method;
    if (record_telemetry_ && url_.has_host()) {
      request_headers_.Set(
          "host", url_.has_port() ? url_.GetHost() + ":" + url_.GetPort()
                                  : url_.GetHost());
    }
    downstream_->OnReceiveRedirect(redirect_info, std::move(head));
  }

  void OnUploadProgress(int64_t current_position,
                        int64_t total_size,
                        OnUploadProgressCallback callback) override {
    downstream_->OnUploadProgress(current_position, total_size,
                                  std::move(callback));
  }

  void OnTransferSizeUpdated(int32_t transfer_size_diff) override {
    if (record_telemetry_ && transfer_size_diff > 0) {
      transfer_size_ += transfer_size_diff;
    }
    downstream_->OnTransferSizeUpdated(transfer_size_diff);
  }

  void OnComplete(const network::URLLoaderCompletionStatus& status) override {
    if (record_telemetry_ && response_received_ && !recorded_) {
      int64_t final_size =
          static_cast<int64_t>(status.encoded_data_length.InBytes());
      if (final_size <= 0) {
        final_size = transfer_size_;
      }
      if (final_size <= 0) {
        final_size = static_cast<int64_t>(status.encoded_body_length.InBytes());
      }
      if (final_size <= 0) {
        final_size = static_cast<int64_t>(status.decoded_body_length.InBytes());
      }
      if (final_size <= 0 && content_length_ > 0) {
        final_size = content_length_;
      }
      double download_ms = 0.0;
      if (!response_received_time_.is_null()) {
        download_ms = std::max(
            0.0, (base::TimeTicks::Now() - response_received_time_)
                     .InMillisecondsF());
      }
      FlushTelemetry(final_size, download_ms);
    }
    downstream_->OnComplete(status);
  }

 private:
  void FlushTelemetry(int64_t size_bytes, double download_ms) {
    recorded_ = true;
    if (!record_telemetry_ || !browser_context_) {
      return;
    }
    if (MdrCoreService* core = MdrCoreServiceFactory::GetForBrowserContext(
            browser_context_.get())) {
      if (core->xray_telemetry() && core->xray_telemetry()->IsActive()) {
        core->xray_telemetry()->RecordResponse(
            tab_id_, url_.spec(), method_, saved_protocol_, request_headers_,
            saved_headers_.get(), &saved_timing_, size_bytes, download_ms,
            saved_from_cache_, /*was_mocked=*/false, bypass_cors_csp_);
      }
    }
  }

  base::WeakPtr<content::BrowserContext> browser_context_;
  const int tab_id_;
  GURL url_;
  std::string method_;
  std::string request_origin_;
  base::DictValue request_headers_;
  const bool bypass_cors_csp_;
  const bool record_telemetry_;
  bool response_received_ = false;
  bool recorded_ = false;
  std::string saved_protocol_;
  scoped_refptr<net::HttpResponseHeaders> saved_headers_;
  net::LoadTimingInfo saved_timing_;
  bool saved_from_cache_ = false;
  int64_t content_length_ = -1;
  int64_t transfer_size_ = 0;
  base::TimeTicks response_received_time_;
  mojo::Remote<network::mojom::URLLoaderClient> downstream_;
};

}  // namespace

// static
bool MdrProxyingURLLoaderFactory::HasActiveMockOrCorsRules(
    const std::vector<MdrCachedMockRule>& mock_rules,
    bool has_cors_bypass_hosts) {
  if (has_cors_bypass_hosts) {
    return true;
  }
  for (const auto& rule : mock_rules) {
    if (rule.enabled && !rule.url_pattern.empty()) {
      return true;
    }
  }
  return false;
}

// static
bool MdrProxyingURLLoaderFactory::ShouldProxyRequests(
    const MdrXrayTelemetryService* xray_telemetry,
    bool has_active_mock_or_cors_rules) {
  if (has_active_mock_or_cors_rules) {
    return true;
  }
  return xray_telemetry && xray_telemetry->IsActive();
}

// static
void MdrProxyingURLLoaderFactory::MaybeProxyRequest(
    content::BrowserContext* browser_context,
    content::RenderFrameHost* frame,
    content::ContentBrowserClient::URLLoaderFactoryType type,
    network::URLLoaderFactoryBuilder& factory_builder) {
  // Matrix requests can contain credentials and private conversation metadata.
  // Never attach the MDR debugging, recording, or mock-response factory.
  if (!browser_context ||
      (frame && IsMatrixWindow(content::WebContents::FromRenderFrameHost(frame)))) {
    return;
  }
  if (type != content::ContentBrowserClient::URLLoaderFactoryType::kNavigation &&
      type != content::ContentBrowserClient::URLLoaderFactoryType::
                  kDocumentSubResource) {
    return;
  }
  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(browser_context);
  if (!core || !core->ShouldProxyNetworkRequests()) {
    return;
  }

  int tab_id = 0;
  if (frame) {
    if (content::WebContents* wc =
            content::WebContents::FromRenderFrameHost(frame)) {
      tab_id = sessions::SessionTabHelper::IdForTab(wc).id();
    }
  }

  auto [receiver, remote] = factory_builder.Append();
  base::MakeSelfDeleting<MdrProxyingURLLoaderFactory>(
      browser_context, tab_id, std::move(receiver), std::move(remote));
}

MdrProxyingURLLoaderFactory::MdrProxyingURLLoaderFactory(
    content::BrowserContext* browser_context,
    int tab_id,
    mojo::PendingReceiver<network::mojom::URLLoaderFactory> factory_receiver,
    mojo::PendingRemote<network::mojom::URLLoaderFactory> target_factory,
    base::SelfDeletingPassKey pass_key)
    : network::SelfDeletingURLLoaderFactory(std::move(factory_receiver),
                                            pass_key),
      browser_context_(browser_context ? browser_context->GetWeakPtr()
                                       : nullptr),
      tab_id_(tab_id),
      target_factory_(std::move(target_factory)) {
  target_factory_.set_disconnect_handler(
      base::BindOnce(&MdrProxyingURLLoaderFactory::OnTargetFactoryError,
                     base::Unretained(this)));
}

MdrProxyingURLLoaderFactory::~MdrProxyingURLLoaderFactory() = default;

void MdrProxyingURLLoaderFactory::OnTargetFactoryError() {
  DisconnectReceiversAndDestroy();
}

void MdrProxyingURLLoaderFactory::ForwardToTarget(
    mojo::PendingReceiver<network::mojom::URLLoader> loader,
    int32_t request_id,
    uint32_t options,
    network::ResourceRequest request,
    mojo::PendingRemote<network::mojom::URLLoaderClient> client,
    net::MutableNetworkTrafficAnnotationTag traffic_annotation) {
  if (!target_factory_.is_bound()) {
    return;
  }
  target_factory_->CreateLoaderAndStart(std::move(loader), request_id, options,
                                        request, std::move(client),
                                        traffic_annotation);
}

void MdrProxyingURLLoaderFactory::CreateLoaderAndStart(
    mojo::PendingReceiver<network::mojom::URLLoader> loader,
    int32_t request_id,
    uint32_t options,
    const network::ResourceRequest& request,
    mojo::PendingRemote<network::mojom::URLLoaderClient> client,
    const net::MutableNetworkTrafficAnnotationTag& traffic_annotation) {
  // Also cover requests from a shared factory without a live frame.
  if (!request.url.SchemeIsHTTPOrHTTPS() || !browser_context_ ||
      (request.request_initiator && IsMatrixOrigin(*request.request_initiator))) {
    target_factory_->CreateLoaderAndStart(std::move(loader), request_id,
                                          options, request, std::move(client),
                                          traffic_annotation);
    return;
  }

  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(browser_context_.get());
  if (!core) {
    target_factory_->CreateLoaderAndStart(std::move(loader), request_id,
                                          options, request, std::move(client),
                                          traffic_annotation);
    return;
  }

  MdrXrayTelemetryService* xray = core->xray_telemetry();
  const bool xray_active = xray && xray->IsActive();
  auto rule = core->MatchMockRule(request.url, request.method);
  const bool bypass_cors = core->ShouldBypassCorsCsp(request.url);

  // Zero-overhead fast-path (ADR-0002 D2): when no mock rule matches, no
  // CORS/CSP bypass applies, and X-Ray telemetry is inactive, skip
  // CaptureRequestHeaders() and MdrObservingURLLoaderClient::Wrap() completely
  // and forward |client| zero-copy.
  if (!rule.has_value() && !bypass_cors && !xray_active) {
    target_factory_->CreateLoaderAndStart(std::move(loader), request_id,
                                          options, request, std::move(client),
                                          traffic_annotation);
    return;
  }

  const std::string request_origin =
      (rule.has_value() || bypass_cors) && request.request_initiator
          ? request.request_initiator->Serialize()
          : std::string();
  base::DictValue request_headers =
      xray_active ? CaptureRequestHeaders(request) : base::DictValue();

  // 1. Check active Local Mock / Redirect / Block / Delay rules.
  if (rule.has_value()) {
    const std::string kind = base::ToLowerASCII(rule->kind);
    if (kind == "block") {
      if (xray_active) {
        xray->RecordResponse(
            tab_id_, request.url.spec(), request.method, "mdr/block",
            request_headers, nullptr, nullptr, /*size_bytes=*/0,
            /*download_ms=*/0.0, /*from_cache=*/false, /*was_mocked=*/true,
            bypass_cors, /*status_override=*/0);
      }
      MdrSyntheticResponseLoader::SendError(
          std::move(loader), std::move(client), net::ERR_BLOCKED_BY_CLIENT);
      return;
    }

    if (kind == "redirect" || !rule->redirect_url.empty()) {
      GURL target_url(rule->redirect_url);
      if (target_url.is_valid()) {
        network::ResourceRequest redirected = request;
        redirected.url = target_url;
        auto downstream_client =
            (bypass_cors || xray_active)
                ? MdrObservingURLLoaderClient::Wrap(
                      browser_context_, tab_id_, target_url, redirected.method,
                      request_origin, std::move(request_headers), bypass_cors,
                      xray_active, std::move(client))
                : std::move(client);
        target_factory_->CreateLoaderAndStart(
            std::move(loader), request_id, options, redirected,
            std::move(downstream_client), traffic_annotation);
        return;
      }
    }

    if (kind == "delay" && rule->body.empty() && rule->delay_ms > 0) {
      auto downstream_client =
          (bypass_cors || xray_active)
              ? MdrObservingURLLoaderClient::Wrap(
                    browser_context_, tab_id_, request.url, request.method,
                    request_origin, std::move(request_headers), bypass_cors,
                    xray_active, std::move(client))
              : std::move(client);
      const int delay_ms = std::clamp(rule->delay_ms, 1, 30000);
      base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
          FROM_HERE,
          base::BindOnce(&MdrProxyingURLLoaderFactory::ForwardToTarget,
                         weak_ptr_factory_.GetWeakPtr(), std::move(loader),
                         request_id, options, request,
                         std::move(downstream_client), traffic_annotation),
          base::Milliseconds(delay_ms));
      return;
    }

    const int status_code = rule->status_code > 0 ? rule->status_code : 200;
    if (xray_active) {
      xray->RecordResponse(
          tab_id_, request.url.spec(), request.method, "mdr/mock",
          request_headers, nullptr, nullptr,
          static_cast<int64_t>(rule->body.size()), /*download_ms=*/0.0,
          /*from_cache=*/false, /*was_mocked=*/true, bypass_cors, status_code);
    }
    MdrSyntheticResponseLoader::Send(std::move(loader), std::move(client),
                                     request.url, status_code,
                                     rule->headers_json, rule->body,
                                     /*inject_permissive_cors=*/true,
                                     request_origin);
    return;
  }

  // 2. Synthetic OPTIONS 204 preflight when CORS bypass is enabled for host.
  if (bypass_cors && request.method == "OPTIONS") {
    if (xray_active) {
      xray->RecordResponse(
          tab_id_, request.url.spec(), request.method, "mdr/cors-preflight",
          request_headers, nullptr, nullptr, /*size_bytes=*/0,
          /*download_ms=*/0.0, /*from_cache=*/false, /*was_mocked=*/true,
          /*cors_bypassed=*/true, /*status_override=*/204);
    }
    MdrSyntheticResponseLoader::Send(
        std::move(loader), std::move(client), request.url, 204, "{}", "",
        /*inject_permissive_cors=*/true, request_origin);
    return;
  }

  // 3. Forward to real network stack while capturing X-Ray telemetry and/or
  // applying per-host CORS/CSP bypass header rewriting.
  auto wrapped_client = MdrObservingURLLoaderClient::Wrap(
      browser_context_, tab_id_, request.url, request.method, request_origin,
      std::move(request_headers), bypass_cors, xray_active, std::move(client));
  target_factory_->CreateLoaderAndStart(
      std::move(loader), request_id, options, request,
      std::move(wrapped_client), traffic_annotation);
}

}  // namespace mdr
