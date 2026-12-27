// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_file_url_loader_factory.h"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "base/byte_size.h"
#include "base/files/file.h"
#include "base/files/file_path.h"
#include "base/functional/bind.h"
#include "base/memory/self_deleting.h"
#include "base/strings/string_number_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/webui/mdr_file_registry.h"
#include "chrome/common/mdr/mdr_file_extensions.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/web_ui_url_loader_factory.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "mojo/public/cpp/bindings/self_owned_receiver.h"
#include "mojo/public/cpp/system/data_pipe.h"
#include "mojo/public/cpp/system/data_pipe_producer.h"
#include "mojo/public/cpp/system/file_data_source.h"
#include "net/base/net_errors.h"
#include "net/http/http_byte_range.h"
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

// Streams a local file (full or HTTP 206 byte range) directly from disk into a
// Mojo data pipe on a MayBlock sequence without copying the file into RAM.
class MdrFileRangeLoader : public network::mojom::URLLoader {
 public:
  static void StartOnIoSequence(
      base::FilePath file_path,
      GURL request_url,
      std::string range_header,
      bool is_head,
      mojo::PendingReceiver<network::mojom::URLLoader> loader_receiver,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client_remote) {
    auto impl = std::make_unique<MdrFileRangeLoader>(std::move(client_remote));
    MdrFileRangeLoader* raw = impl.get();
    mojo::MakeSelfOwnedReceiver(std::move(impl), std::move(loader_receiver));
    raw->OpenAndStream(file_path, request_url, range_header, is_head);
  }

  explicit MdrFileRangeLoader(
      mojo::PendingRemote<network::mojom::URLLoaderClient> client)
      : client_(std::move(client)) {}
  ~MdrFileRangeLoader() override = default;

  // network::mojom::URLLoader:
  void FollowRedirect(
      network::HttpRequestHeadersUpdateParams /*headers_update_params*/,
      const std::optional<GURL>& /*new_url*/) override {}
  void SetPriority(net::RequestPriority /*priority*/,
                   int32_t /*intra_priority_value*/) override {}

 private:
  void OpenAndStream(const base::FilePath& file_path,
                     const GURL& request_url,
                     const std::string& range_header,
                     bool is_head) {
    base::File file(file_path, base::File::FLAG_OPEN | base::File::FLAG_READ);
    if (!file.IsValid()) {
      client_->OnComplete(
          network::URLLoaderCompletionStatus(net::ERR_FILE_NOT_FOUND));
      return;
    }

    base::File::Info info;
    if (!file.GetInfo(&info) || info.is_directory) {
      client_->OnComplete(
          network::URLLoaderCompletionStatus(net::ERR_ACCESS_DENIED));
      return;
    }

    const int64_t total_size = info.size;
    bool is_partial = false;
    int64_t first_byte = 0;
    int64_t last_byte = total_size > 0 ? total_size - 1 : 0;

    if (!range_header.empty()) {
      std::vector<net::HttpByteRange> ranges;
      if (!net::HttpUtil::ParseRangeHeader(range_header, &ranges) ||
          ranges.size() != 1 || !ranges[0].ComputeBounds(total_size)) {
        client_->OnComplete(network::URLLoaderCompletionStatus(
            net::ERR_REQUEST_RANGE_NOT_SATISFIABLE));
        return;
      }
      is_partial = true;
      first_byte = ranges[0].first_byte_position();
      last_byte = ranges[0].last_byte_position();
    }

    const int64_t response_length =
        total_size == 0 ? 0 : (last_byte - first_byte + 1);
    const std::string ext = ExtractNormalizedExtension(file_path);
    const std::string_view mime = GetMimeTypeForExtension(ext);

    std::string raw_headers =
        is_partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n";
    raw_headers.append("Content-Type: ").append(mime).append("\r\n");
    raw_headers.append("Accept-Ranges: bytes\r\n");
    raw_headers.append("Content-Length: ")
        .append(base::NumberToString(response_length))
        .append("\r\n");
    if (is_partial && total_size > 0) {
      raw_headers.append("Content-Range: bytes ")
          .append(base::NumberToString(first_byte))
          .append("-")
          .append(base::NumberToString(last_byte))
          .append("/")
          .append(base::NumberToString(total_size))
          .append("\r\n");
    }
    raw_headers.append("Access-Control-Allow-Origin: *\r\n");
    raw_headers.append(
        "Access-Control-Expose-Headers: Content-Length, Content-Range, "
        "Accept-Ranges\r\n");
    raw_headers.append("Cache-Control: no-store\r\n\r\n");

    auto head = network::mojom::URLResponseHead::New();
    head->headers = base::MakeRefCounted<net::HttpResponseHeaders>(
        net::HttpUtil::AssembleRawHeaders(raw_headers));
    head->headers->GetMimeType(&head->mime_type);
    head->headers->GetCharset(&head->charset);
    head->content_length = response_length;
    head->parsed_headers =
        network::PopulateParsedHeaders(head->headers.get(), request_url);
    head->request_time = base::Time::Now();
    head->response_time = head->request_time;

    MojoCreateDataPipeOptions pipe_opts = {};
    pipe_opts.struct_size = sizeof(pipe_opts);
    pipe_opts.flags = MOJO_CREATE_DATA_PIPE_FLAG_NONE;
    pipe_opts.element_num_bytes = 1;
    pipe_opts.capacity_num_bytes = 256 * 1024;

    mojo::ScopedDataPipeProducerHandle prod;
    mojo::ScopedDataPipeConsumerHandle cons;
    if (mojo::CreateDataPipe(&pipe_opts, prod, cons) != MOJO_RESULT_OK) {
      client_->OnComplete(network::URLLoaderCompletionStatus(net::ERR_FAILED));
      return;
    }

    client_->OnReceiveResponse(std::move(head), std::move(cons), std::nullopt);

    if (is_head || response_length <= 0) {
      prod.reset();
      client_->OnComplete(network::URLLoaderCompletionStatus(net::OK));
      return;
    }

    auto file_source = std::make_unique<mojo::FileDataSource>(std::move(file));
    file_source->SetRange(static_cast<uint64_t>(first_byte),
                          static_cast<uint64_t>(last_byte + 1));

    bytes_expected_ = response_length;
    producer_ = std::make_unique<mojo::DataPipeProducer>(std::move(prod));
    producer_->Write(
        std::move(file_source),
        base::BindOnce(&MdrFileRangeLoader::OnStreamComplete,
                       weak_ptr_factory_.GetWeakPtr()));
  }

  void OnStreamComplete(MojoResult result) {
    producer_.reset();
    network::URLLoaderCompletionStatus status(
        result == MOJO_RESULT_OK ? net::OK : net::ERR_FAILED);
    const uint64_t byte_count =
        bytes_expected_ > 0 ? static_cast<uint64_t>(bytes_expected_) : 0ULL;
    status.encoded_body_length = base::ByteSize(byte_count);
    status.decoded_body_length = base::ByteSize(byte_count);
    client_->OnComplete(status);
  }

  mojo::Remote<network::mojom::URLLoaderClient> client_;
  std::unique_ptr<mojo::DataPipeProducer> producer_;
  int64_t bytes_expected_ = 0;
  base::WeakPtrFactory<MdrFileRangeLoader> weak_ptr_factory_{this};
};

}  // namespace

// static
mojo::PendingRemote<network::mojom::URLLoaderFactory>
MdrFileURLLoaderFactory::CreateForFrame(
    content::BrowserContext* browser_context,
    content::RenderFrameHost* frame_host,
    const url::Origin& request_initiator_origin_lock) {
  mojo::PendingRemote<network::mojom::URLLoaderFactory> pending_remote;
  mojo::PendingRemote<network::mojom::URLLoaderFactory> fallback =
      content::CreateWebUIURLLoaderFactory(frame_host, kMdrScheme, {},
                                           request_initiator_origin_lock);
  base::MakeSelfDeleting<MdrFileURLLoaderFactory>(
      browser_context, request_initiator_origin_lock, std::move(fallback),
      pending_remote.InitWithNewPipeAndPassReceiver());
  return pending_remote;
}

// static
mojo::PendingRemote<network::mojom::URLLoaderFactory>
MdrFileURLLoaderFactory::CreateForWorker(
    content::BrowserContext* browser_context,
    const url::Origin& request_initiator_origin_lock) {
  mojo::PendingRemote<network::mojom::URLLoaderFactory> pending_remote;
  mojo::PendingRemote<network::mojom::URLLoaderFactory> fallback =
      content::CreateWebUIURLLoaderFactoryForWorker(
          browser_context, kMdrScheme, {}, request_initiator_origin_lock);
  base::MakeSelfDeleting<MdrFileURLLoaderFactory>(
      browser_context, request_initiator_origin_lock, std::move(fallback),
      pending_remote.InitWithNewPipeAndPassReceiver());
  return pending_remote;
}

MdrFileURLLoaderFactory::MdrFileURLLoaderFactory(
    content::BrowserContext* browser_context,
    const url::Origin& request_initiator_origin_lock,
    mojo::PendingRemote<network::mojom::URLLoaderFactory>
        fallback_webui_factory,
    mojo::PendingReceiver<network::mojom::URLLoaderFactory> factory_receiver,
    base::SelfDeletingPassKey pass_key)
    : network::SelfDeletingURLLoaderFactory(std::move(factory_receiver),
                                            pass_key),
      browser_context_(browser_context ? browser_context->GetWeakPtr()
                                       : nullptr),
      request_initiator_origin_lock_(request_initiator_origin_lock),
      fallback_webui_factory_(std::move(fallback_webui_factory)) {}

MdrFileURLLoaderFactory::~MdrFileURLLoaderFactory() = default;

void MdrFileURLLoaderFactory::CreateLoaderAndStart(
    mojo::PendingReceiver<network::mojom::URLLoader> loader,
    int32_t request_id,
    uint32_t options,
    const network::ResourceRequest& request,
    mojo::PendingRemote<network::mojom::URLLoaderClient> client,
    const net::MutableNetworkTrafficAnnotationTag& traffic_annotation) {
  if (!request.url.SchemeIs(kMdrScheme) || request.url.host() != kMdrFileHost) {
    if (fallback_webui_factory_.is_bound()) {
      fallback_webui_factory_->CreateLoaderAndStart(
          std::move(loader), request_id, options, request, std::move(client),
          traffic_annotation);
      return;
    }
    mojo::Remote<network::mojom::URLLoaderClient>(std::move(client))
        ->OnComplete(network::URLLoaderCompletionStatus(net::ERR_FAILED));
    return;
  }

  // Matrix is an isolated WebUI: it can only receive files selected through
  // the native chooser, never read tokens from the browser's file registry.
  if (!IsMdrScheme(request_initiator_origin_lock_.scheme()) ||
      request_initiator_origin_lock_.host() == kMdrMatrixHost ||
      !browser_context_) {
    mojo::Remote<network::mojom::URLLoaderClient>(std::move(client))
        ->OnComplete(
            network::URLLoaderCompletionStatus(net::ERR_ACCESS_DENIED));
    return;
  }

  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(browser_context_.get());
  if (!core || !core->file_registry()) {
    mojo::Remote<network::mojom::URLLoaderClient>(std::move(client))
        ->OnComplete(network::URLLoaderCompletionStatus(net::ERR_FAILED));
    return;
  }

  std::optional<base::FilePath> resolved =
      core->file_registry()->ResolveRequestPath(request.url.path());
  if (!resolved.has_value()) {
    mojo::Remote<network::mojom::URLLoaderClient>(std::move(client))
        ->OnComplete(
            network::URLLoaderCompletionStatus(net::ERR_FILE_NOT_FOUND));
    return;
  }

  std::string range_header =
      request.headers.GetHeader(net::HttpRequestHeaders::kRange)
          .value_or(std::string());
  const bool is_head = request.method == "HEAD";

  // Stream file directly on a MayBlock sequence so UI thread never touches disk.
  base::ThreadPool::CreateSequencedTaskRunner(
      {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN})
      ->PostTask(FROM_HERE,
                 base::BindOnce(&MdrFileRangeLoader::StartOnIoSequence,
                                std::move(*resolved), request.url,
                                std::move(range_header), is_head,
                                std::move(loader), std::move(client)));
}

}  // namespace mdr
