// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_mock_url_loader_request_interceptor.h"

#include <memory>
#include <string>
#include <string_view>
#include <utility>

#include "base/byte_size.h"
#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/web_contents.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "mojo/public/cpp/bindings/self_owned_receiver.h"
#include "mojo/public/cpp/system/data_pipe.h"
#include "mojo/public/cpp/system/data_pipe_producer.h"
#include "mojo/public/cpp/system/string_data_source.h"
#include "net/base/net_errors.h"
#include "net/http/http_request_headers.h"
#include "net/http/http_response_headers.h"
#include "net/http/http_util.h"
#include "services/network/public/cpp/parsed_headers.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/url_loader_completion_status.h"
#include "services/network/public/mojom/url_loader.mojom.h"
#include "services/network/public/mojom/url_response_head.mojom.h"

namespace mdr {

namespace {

class NavigationMockLoader : public network::mojom::URLLoader {
 public:
  NavigationMockLoader(
      mojo::PendingRemote<network::mojom::URLLoaderClient> client,
      const GURL& url,
      MdrCachedMockRule rule)
      : client_(std::move(client)) {
    const int code = rule.status_code > 0 ? rule.status_code : 200;
    std::string raw = "HTTP/1.1 " + base::NumberToString(code) + " OK\r\n";
    bool has_ct = false;
    if (!rule.headers_json.empty()) {
      if (auto parsed = base::JSONReader::ReadDict(
              rule.headers_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        for (const auto [k, v] : *parsed) {
          if (v.is_string()) {
            if (base::EqualsCaseInsensitiveASCII(k, "content-type")) {
              has_ct = true;
            }
            raw.append(k).append(": ").append(v.GetString()).append("\r\n");
          }
        }
      }
    }
    if (!has_ct) {
      std::string_view trimmed =
          base::TrimWhitespaceASCII(rule.body, base::TRIM_ALL);
      if (trimmed.starts_with('{') || trimmed.starts_with('[')) {
        raw.append("Content-Type: application/json; charset=utf-8\r\n");
      } else {
        raw.append("Content-Type: text/plain; charset=utf-8\r\n");
      }
    }
    raw.append("Content-Length: ")
        .append(base::NumberToString(rule.body.size()))
        .append("\r\n\r\n");

    auto head = network::mojom::URLResponseHead::New();
    head->headers = base::MakeRefCounted<net::HttpResponseHeaders>(
        net::HttpUtil::AssembleRawHeaders(raw));
    head->headers->GetMimeType(&head->mime_type);
    head->headers->GetCharset(&head->charset);
    head->content_length = static_cast<int64_t>(rule.body.size());
    head->parsed_headers =
        network::PopulateParsedHeaders(head->headers.get(), url);
    head->request_time = base::Time::Now();
    head->response_time = head->request_time;

    mojo::ScopedDataPipeProducerHandle prod;
    mojo::ScopedDataPipeConsumerHandle cons;
    if (mojo::CreateDataPipe(nullptr, prod, cons) != MOJO_RESULT_OK) {
      client_->OnComplete(network::URLLoaderCompletionStatus(net::ERR_FAILED));
      return;
    }

    client_->OnReceiveResponse(std::move(head), std::move(cons), std::nullopt);
    if (rule.body.empty()) {
      prod.reset();
      client_->OnComplete(network::URLLoaderCompletionStatus(net::OK));
      return;
    }

    body_len_ = rule.body.size();
    producer_ = std::make_unique<mojo::DataPipeProducer>(std::move(prod));
    auto source = std::make_unique<mojo::StringDataSource>(
        base::span<const char>(rule.body),
        mojo::StringDataSource::AsyncWritingMode::
            STRING_MAY_BE_INVALIDATED_BEFORE_COMPLETION);
    producer_->Write(std::move(source),
                     base::BindOnce(&NavigationMockLoader::OnWritten,
                                    weak_ptr_factory_.GetWeakPtr()));
  }

  ~NavigationMockLoader() override = default;

  void FollowRedirect(
      network::HttpRequestHeadersUpdateParams /*headers_update_params*/,
      const std::optional<GURL>& /*new_url*/) override {}
  void SetPriority(net::RequestPriority /*priority*/,
                   int32_t /*intra_priority_value*/) override {}

 private:
  void OnWritten(MojoResult res) {
    producer_.reset();
    network::URLLoaderCompletionStatus status(
        res == MOJO_RESULT_OK ? net::OK : net::ERR_FAILED);
    status.encoded_body_length =
        base::ByteSize(static_cast<uint64_t>(body_len_));
    status.decoded_body_length =
        base::ByteSize(static_cast<uint64_t>(body_len_));
    client_->OnComplete(status);
  }

  mojo::Remote<network::mojom::URLLoaderClient> client_;
  std::unique_ptr<mojo::DataPipeProducer> producer_;
  size_t body_len_ = 0;
  base::WeakPtrFactory<NavigationMockLoader> weak_ptr_factory_{this};
};

void StartMockNavigationLoader(
    MdrCachedMockRule rule,
    const network::ResourceRequest& request,
    mojo::PendingReceiver<network::mojom::URLLoader> loader,
    mojo::PendingRemote<network::mojom::URLLoaderClient> client) {
  mojo::MakeSelfOwnedReceiver(
      std::make_unique<NavigationMockLoader>(std::move(client), request.url,
                                             std::move(rule)),
      std::move(loader));
}

}  // namespace

MdrMockURLLoaderRequestInterceptor::MdrMockURLLoaderRequestInterceptor(
    content::FrameTreeNodeId frame_tree_node_id)
    : frame_tree_node_id_(frame_tree_node_id) {}

MdrMockURLLoaderRequestInterceptor::~MdrMockURLLoaderRequestInterceptor() =
    default;

void MdrMockURLLoaderRequestInterceptor::MaybeCreateLoader(
    const network::ResourceRequest& tentative_resource_request,
    content::BrowserContext* browser_context,
    LoaderCallback callback) {
  if (!browser_context ||
      !tentative_resource_request.url.SchemeIsHTTPOrHTTPS() ||
      (tentative_resource_request.request_initiator &&
       IsMatrixOrigin(*tentative_resource_request.request_initiator)) ||
      IsMatrixWindow(content::WebContents::FromFrameTreeNodeId(frame_tree_node_id_))) {
    std::move(callback).Run({});
    return;
  }

  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(browser_context);
  if (!core) {
    std::move(callback).Run({});
    return;
  }

  auto rule = core->MatchMockRule(tentative_resource_request.url,
                                  tentative_resource_request.method);
  if (!rule.has_value()) {
    std::move(callback).Run({});
    return;
  }
  const std::string kind = base::ToLowerASCII(rule->kind);
  if (!rule->redirect_url.empty() || kind == "redirect" || kind == "block" ||
      kind == "delay" || kind == "cors-bypass" || kind == "csp-bypass") {
    std::move(callback).Run({});
    return;
  }

  if (core->xray_telemetry()) {
    int tab_id = 0;
    if (content::WebContents* wc =
            content::WebContents::FromFrameTreeNodeId(frame_tree_node_id_)) {
      tab_id = sessions::SessionTabHelper::IdForTab(wc).id();
    }
    base::DictValue req_headers;
    net::HttpRequestHeaders::Iterator it(tentative_resource_request.headers);
    while (it.GetNext()) {
      req_headers.Set(base::ToLowerASCII(it.name()), it.value());
    }
    if (!req_headers.FindString("host") &&
        tentative_resource_request.url.has_host()) {
      req_headers.Set("host",
                      tentative_resource_request.url.has_port()
                          ? tentative_resource_request.url.GetHost() + ":" +
                                tentative_resource_request.url.GetPort()
                          : tentative_resource_request.url.GetHost());
    }
    const int status_code = rule->status_code > 0 ? rule->status_code : 200;
    core->xray_telemetry()->RecordResponse(
        tab_id, tentative_resource_request.url.spec(),
        tentative_resource_request.method, "mdr/mock", req_headers, nullptr,
        nullptr, static_cast<int64_t>(rule->body.size()), /*download_ms=*/0.0,
        /*from_cache=*/false, /*was_mocked=*/true, /*cors_bypassed=*/false,
        status_code);
  }

  std::move(callback).Run(
      base::BindOnce(&StartMockNavigationLoader, std::move(*rule)));
}

}  // namespace mdr
