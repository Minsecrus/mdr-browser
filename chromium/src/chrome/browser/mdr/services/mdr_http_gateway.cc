// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_http_gateway.h"

#include <algorithm>
#include <utility>

#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/hash/sha1.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "net/base/net_errors.h"
#include "net/http/http_request_headers.h"
#include "net/http/http_response_headers.h"
#include "net/traffic_annotation/network_traffic_annotation.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/shared_url_loader_factory.h"
#include "services/network/public/cpp/simple_url_loader.h"
#include "services/network/public/cpp/simple_url_loader_stream_consumer.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr net::NetworkTrafficAnnotationTag kMdrGatewayTrafficAnnotation =
    net::DefineNetworkTrafficAnnotation("mdr_http_gateway", R"(
        semantics {
          sender: "MDR Browser HTTP Gateway"
          description:
            "Executes user-initiated requests for BYOK AI providers, "
            "UserScript GM_xmlhttpRequest, local Mihomo proxy REST API, "
            "RSS feed polling, and Hitokoto quotes."
          trigger:
            "User action in mdr:// WebUI or installed UserScript."
          data:
            "User-configured prompt, request payload, or API endpoint."
          destination: OTHER
          internal {
            contacts {
              owners: "//chrome/browser/mdr/OWNERS"
            }
          }
          user_data {
            type: USER_CONTENT
          }
          last_reviewed: "2026-12-15"
        }
        policy {
          cookies_allowed: NO
          setting: "Controlled by user configuration in mdr://settings."
          policy_exception_justification:
            "User-configured local browser gateway."
        })");

std::string TrimTrailingSlash(std::string url) {
  while (!url.empty() && url.back() == '/') {
    url.pop_back();
  }
  return url;
}

std::string UnescapeXmlEntities(std::string_view input) {
  std::string out(input);
  base::ReplaceSubstringsAfterOffset(&out, 0, "<![CDATA[", "");
  base::ReplaceSubstringsAfterOffset(&out, 0, "]]>", "");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&amp;", "&");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&lt;", "<");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&gt;", ">");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&quot;", "\"");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&apos;", "'");
  base::ReplaceSubstringsAfterOffset(&out, 0, "&#39;", "'");
  return std::string(base::TrimWhitespaceASCII(out, base::TRIM_ALL));
}

std::string ExtractXmlTag(std::string_view block, std::string_view tag) {
  const std::string open_prefix = "<" + std::string(tag);
  const std::string close_tag = "</" + std::string(tag) + ">";
  size_t pos = block.find(open_prefix);
  while (pos != std::string_view::npos) {
    const size_t after = pos + open_prefix.size();
    if (after < block.size() &&
        (block[after] == '>' || block[after] == ' ' || block[after] == '\t' ||
         block[after] == '\r' || block[after] == '\n')) {
      const size_t gt = block.find('>', after);
      if (gt == std::string_view::npos) {
        return {};
      }
      if (gt > after && block[gt - 1] == '/') {
        return {};
      }
      const size_t end = block.find(close_tag, gt + 1);
      if (end == std::string_view::npos) {
        return {};
      }
      return UnescapeXmlEntities(block.substr(gt + 1, end - (gt + 1)));
    }
    pos = block.find(open_prefix, after);
  }
  return {};
}

std::string ExtractAtomLinkHref(std::string_view block) {
  size_t pos = block.find("<link");
  while (pos != std::string_view::npos) {
    const size_t gt = block.find('>', pos);
    if (gt == std::string_view::npos) {
      break;
    }
    std::string_view tag = block.substr(pos, gt - pos + 1);
    const size_t href = tag.find("href=");
    if (href != std::string_view::npos && href + 6 < tag.size()) {
      const char quote = tag[href + 5];
      if (quote == '"' || quote == '\'') {
        const size_t end_q = tag.find(quote, href + 6);
        if (end_q != std::string_view::npos) {
          return UnescapeXmlEntities(tag.substr(href + 6, end_q - (href + 6)));
        }
      }
    }
    pos = block.find("<link", gt + 1);
  }
  return ExtractXmlTag(block, "link");
}

}  // namespace

MdrHttpRequest::MdrHttpRequest() = default;
MdrHttpRequest::MdrHttpRequest(MdrHttpRequest&&) = default;
MdrHttpRequest& MdrHttpRequest::operator=(MdrHttpRequest&&) = default;
MdrHttpRequest::~MdrHttpRequest() = default;

MdrHttpResponse::MdrHttpResponse() = default;
MdrHttpResponse::MdrHttpResponse(MdrHttpResponse&&) = default;
MdrHttpResponse& MdrHttpResponse::operator=(MdrHttpResponse&&) = default;
MdrHttpResponse::~MdrHttpResponse() = default;

MdrAiChatResult::MdrAiChatResult() = default;
MdrAiChatResult::MdrAiChatResult(MdrAiChatResult&&) = default;
MdrAiChatResult& MdrAiChatResult::operator=(MdrAiChatResult&&) = default;
MdrAiChatResult::~MdrAiChatResult() = default;

// ── Streaming AI Session with Fallback ──────────────────────────────────────

class MdrHttpGateway::AiStreamSession
    : public network::SimpleURLLoaderStreamConsumer {
 public:
  AiStreamSession(
      scoped_refptr<network::SharedURLLoaderFactory> factory,
      std::vector<MdrAiTarget> targets,
      std::vector<MdrAiChatMessage> messages,
      AiChunkCallback chunk_cb,
      AiDoneCallback done_cb,
      base::OnceClosure cleanup_cb)
      : factory_(std::move(factory)),
        targets_(std::move(targets)),
        messages_(std::move(messages)),
        chunk_cb_(std::move(chunk_cb)),
        done_cb_(std::move(done_cb)),
        cleanup_cb_(std::move(cleanup_cb)) {}

  ~AiStreamSession() override = default;

  void Start() { StartAttempt(0); }

 private:
  void StartAttempt(size_t index) {
    if (index >= targets_.size()) {
      MdrAiChatResult res;
      res.error = last_error_.empty() ? "No enabled AI provider available"
                                      : last_error_;
      Finish(std::move(res));
      return;
    }

    current_index_ = index;
    sse_buffer_.clear();
    raw_body_.clear();
    accumulated_text_.clear();
    prompt_tokens_ = 0;
    completion_tokens_ = 0;

    const MdrAiTarget& target = targets_[index];
    auto req = std::make_unique<network::ResourceRequest>();
    req->method = "POST";
    req->credentials_mode = network::mojom::CredentialsMode::kOmit;

    std::string payload_json;
    const std::string base_url = TrimTrailingSlash(target.base_url);

    if (target.kind == "anthropic") {
      req->url = GURL(base_url.ends_with("/messages")
                          ? base_url
                          : base_url + "/v1/messages");
      if (!target.api_key.empty()) {
        req->headers.SetHeader("x-api-key", target.api_key);
      }
      req->headers.SetHeader("anthropic-version", "2023-06-01");

      base::DictValue body;
      body.Set("model", target.model);
      body.Set("max_tokens", 4096);
      body.Set("stream", true);
      std::string system_prompt;
      base::ListValue msg_list;
      for (const auto& m : messages_) {
        if (m.role == "system") {
          if (!system_prompt.empty()) {
            system_prompt.append("\n");
          }
          system_prompt.append(m.content);
        } else {
          base::DictValue item;
          item.Set("role", m.role == "assistant" ? "assistant" : "user");
          item.Set("content", m.content);
          msg_list.Append(std::move(item));
        }
      }
      if (!system_prompt.empty()) {
        body.Set("system", system_prompt);
      }
      body.Set("messages", std::move(msg_list));
      payload_json = base::WriteJson(body).value_or("{}");
    } else if (target.kind == "gemini") {
      const std::string root =
          base_url.empty() ? "https://generativelanguage.googleapis.com"
                           : base_url;
      req->url = GURL(root + "/v1beta/models/" + target.model +
                      ":streamGenerateContent?alt=sse");
      if (!target.api_key.empty()) {
        req->headers.SetHeader("x-goog-api-key", target.api_key);
      }

      base::DictValue body;
      base::ListValue contents;
      for (const auto& m : messages_) {
        base::DictValue part;
        part.Set("text", m.content);
        base::ListValue parts;
        parts.Append(std::move(part));
        base::DictValue content;
        content.Set("role", m.role == "assistant" ? "model" : "user");
        content.Set("parts", std::move(parts));
        contents.Append(std::move(content));
      }
      body.Set("contents", std::move(contents));
      payload_json = base::WriteJson(body).value_or("{}");
    } else {
      // OpenAI, DeepSeek, Ollama, Custom (OpenAI-compatible Chat Completions).
      const std::string root =
          base_url.empty() ? "http://127.0.0.1:11434/v1" : base_url;
      req->url = GURL(root.ends_with("/chat/completions")
                          ? root
                          : root + "/chat/completions");
      if (!target.api_key.empty()) {
        req->headers.SetHeader("Authorization", "Bearer " + target.api_key);
      }

      base::DictValue body;
      body.Set("model", target.model);
      body.Set("stream", true);
      base::ListValue msg_list;
      for (const auto& m : messages_) {
        base::DictValue item;
        item.Set("role", m.role);
        item.Set("content", m.content);
        msg_list.Append(std::move(item));
      }
      body.Set("messages", std::move(msg_list));
      payload_json = base::WriteJson(body).value_or("{}");
    }

    if (!req->url.is_valid()) {
      last_error_ = "Invalid AI provider URL: " + target.base_url;
      StartAttempt(index + 1);
      return;
    }

    loader_ = network::SimpleURLLoader::Create(std::move(req),
                                               kMdrGatewayTrafficAnnotation);
    loader_->AttachStringForUpload(payload_json, "application/json");
    loader_->SetAllowHttpErrorResults(true);
    loader_->SetTimeoutDuration(base::Seconds(90));
    loader_->DownloadAsStream(factory_.get(), this);
  }

  // network::SimpleURLLoaderStreamConsumer:
  void OnDataReceived(std::string_view string_piece,
                      base::OnceClosure resume) override {
    raw_body_.append(string_piece);
    sse_buffer_.append(string_piece);

    size_t nl = 0;
    while ((nl = sse_buffer_.find('\n')) != std::string::npos) {
      std::string line = sse_buffer_.substr(0, nl);
      sse_buffer_.erase(0, nl + 1);
      if (!line.empty() && line.back() == '\r') {
        line.pop_back();
      }
      ProcessSseLine(line);
    }
    std::move(resume).Run();
  }

  void OnComplete(bool success) override {
    const int status =
        (loader_ && loader_->ResponseInfo() && loader_->ResponseInfo()->headers)
            ? loader_->ResponseInfo()->headers->response_code()
            : 0;
    const int net_err = loader_ ? loader_->NetError() : net::ERR_FAILED;
    loader_.reset();

    const bool retryable_status =
        !success || status == 429 || (status >= 500 && status <= 599) ||
        status == 0;
    if (retryable_status && accumulated_text_.empty() &&
        current_index_ + 1 < targets_.size()) {
      last_error_ =
          "Provider " + targets_[current_index_].id + " failed (HTTP " +
          base::NumberToString(status) + ", net=" +
          net::ErrorToShortString(net_err) + ")";
      StartAttempt(current_index_ + 1);
      return;
    }

    // Fallback non-streaming JSON response parsing (e.g. provider ignored
    // stream=true).
    if (accumulated_text_.empty() && !raw_body_.empty() && status >= 200 &&
        status < 300) {
      ParseJsonPayload(raw_body_);
    }

    MdrAiChatResult result;
    result.provider_id = targets_[current_index_].id;
    result.text = std::move(accumulated_text_);
    result.prompt_tokens = prompt_tokens_;
    result.completion_tokens = completion_tokens_;
    if (result.text.empty() && (status < 200 || status >= 300)) {
      result.error = "HTTP " + base::NumberToString(status) + ": " +
                     raw_body_.substr(0, 400);
    }
    Finish(std::move(result));
  }

  void OnRetry(base::OnceClosure start_retry) override {
    sse_buffer_.clear();
    raw_body_.clear();
    accumulated_text_.clear();
    std::move(start_retry).Run();
  }

  void ProcessSseLine(std::string_view line) {
    if (!line.starts_with("data:")) {
      return;
    }
    std::string_view data =
        base::TrimWhitespaceASCII(line.substr(5), base::TRIM_ALL);
    if (data.empty() || data == "[DONE]") {
      return;
    }
    ParseJsonPayload(data);
  }

  void ParseJsonPayload(std::string_view json_str) {
    auto parsed =
        base::JSONReader::ReadDict(json_str, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
    if (!parsed) {
      return;
    }
    std::string delta;

    // OpenAI / DeepSeek / Ollama streaming or non-streaming.
    if (const base::ListValue* choices = parsed->FindList("choices")) {
      if (!choices->empty() && (*choices)[0].is_dict()) {
        const base::DictValue& c0 = (*choices)[0].GetDict();
        if (const base::DictValue* d = c0.FindDict("delta")) {
          if (const std::string* s = d->FindString("content")) {
            delta = *s;
          }
        } else if (const base::DictValue* m = c0.FindDict("message")) {
          if (const std::string* s = m->FindString("content")) {
            delta = *s;
          }
        }
      }
    }

    // Anthropic SSE delta.
    if (delta.empty()) {
      if (const base::DictValue* d = parsed->FindDict("delta")) {
        if (const std::string* s = d->FindString("text")) {
          delta = *s;
        }
      } else if (const base::ListValue* content = parsed->FindList("content")) {
        if (!content->empty() && (*content)[0].is_dict()) {
          if (const std::string* s = (*content)[0].GetDict().FindString("text")) {
            delta = *s;
          }
        }
      }
    }

    // Gemini SSE candidate text.
    if (delta.empty()) {
      if (const base::ListValue* cands = parsed->FindList("candidates")) {
        if (!cands->empty() && (*cands)[0].is_dict()) {
          if (const base::DictValue* cont =
                  (*cands)[0].GetDict().FindDict("content")) {
            if (const base::ListValue* parts = cont->FindList("parts")) {
              if (!parts->empty() && (*parts)[0].is_dict()) {
                if (const std::string* s =
                        (*parts)[0].GetDict().FindString("text")) {
                  delta = *s;
                }
              }
            }
          }
        }
      }
    }

    // Usage metadata across OpenAI / Anthropic / Gemini.
    if (const base::DictValue* usage = parsed->FindDict("usage")) {
      if (auto pt = usage->FindInt("prompt_tokens")) {
        prompt_tokens_ = *pt;
      } else if (auto it = usage->FindInt("input_tokens")) {
        prompt_tokens_ = *it;
      }
      if (auto ct = usage->FindInt("completion_tokens")) {
        completion_tokens_ = *ct;
      } else if (auto ot = usage->FindInt("output_tokens")) {
        completion_tokens_ = *ot;
      }
    } else if (const base::DictValue* meta = parsed->FindDict("usageMetadata")) {
      if (auto pt = meta->FindInt("promptTokenCount")) {
        prompt_tokens_ = *pt;
      }
      if (auto ct = meta->FindInt("candidatesTokenCount")) {
        completion_tokens_ = *ct;
      }
    }

    if (!delta.empty()) {
      accumulated_text_.append(delta);
      if (chunk_cb_) {
        chunk_cb_.Run(delta);
      }
    }
  }

  void Finish(MdrAiChatResult result) {
    auto done = std::move(done_cb_);
    auto cleanup = std::move(cleanup_cb_);
    if (done) {
      std::move(done).Run(std::move(result));
    }
    if (cleanup) {
      std::move(cleanup).Run();
    }
  }

  scoped_refptr<network::SharedURLLoaderFactory> factory_;
  std::vector<MdrAiTarget> targets_;
  std::vector<MdrAiChatMessage> messages_;
  AiChunkCallback chunk_cb_;
  AiDoneCallback done_cb_;
  base::OnceClosure cleanup_cb_;

  size_t current_index_ = 0;
  std::unique_ptr<network::SimpleURLLoader> loader_;
  std::string sse_buffer_;
  std::string raw_body_;
  std::string accumulated_text_;
  std::string last_error_;
  int prompt_tokens_ = 0;
  int completion_tokens_ = 0;
};

// ── MdrHttpGateway ──────────────────────────────────────────────────────────

MdrHttpGateway::MdrHttpGateway(
    scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory)
    : url_loader_factory_(std::move(url_loader_factory)) {}

MdrHttpGateway::~MdrHttpGateway() = default;

void MdrHttpGateway::SendRequest(MdrHttpRequest request,
                                 HttpCallback callback) {
  GURL gurl(request.url);
  if (!url_loader_factory_ || !gurl.is_valid() ||
      (!gurl.SchemeIsHTTPOrHTTPS())) {
    MdrHttpResponse resp;
    resp.error = "Invalid HTTP/HTTPS URL: " + request.url;
    std::move(callback).Run(std::move(resp));
    return;
  }

  auto resource_request = std::make_unique<network::ResourceRequest>();
  resource_request->url = gurl;
  resource_request->method =
      request.method.empty() ? "GET" : base::ToUpperASCII(request.method);
  resource_request->credentials_mode = network::mojom::CredentialsMode::kOmit;
  for (const auto& [k, v] : request.headers) {
    if (!k.empty()) {
      resource_request->headers.SetHeader(k, v);
    }
  }

  auto loader = network::SimpleURLLoader::Create(
      std::move(resource_request), kMdrGatewayTrafficAnnotation);
  loader->SetAllowHttpErrorResults(true);
  loader->SetTimeoutDuration(
      base::Milliseconds(std::clamp(request.timeout_ms, 1000, 120000)));
  if (!request.body.empty()) {
    loader->AttachStringForUpload(
        request.body, request.content_type.empty() ? "application/json"
                                                   : request.content_type);
  }

  const uint64_t id = next_id_++;
  network::SimpleURLLoader* raw_loader = loader.get();
  active_loaders_.emplace(id, std::move(loader));

  raw_loader->DownloadToString(
      url_loader_factory_.get(),
      base::BindOnce(&MdrHttpGateway::OnBufferedComplete,
                     weak_ptr_factory_.GetWeakPtr(), id, std::move(callback)),
      network::SimpleURLLoader::kMaxBoundedStringDownloadSize);
}

void MdrHttpGateway::OnBufferedComplete(uint64_t id,
                                        HttpCallback callback,
                                        std::optional<std::string> body) {
  auto it = active_loaders_.find(id);
  if (it == active_loaders_.end()) {
    return;
  }
  std::unique_ptr<network::SimpleURLLoader> loader = std::move(it->second);
  active_loaders_.erase(it);

  MdrHttpResponse resp;
  resp.final_url = loader->GetFinalURL().spec();
  if (loader->ResponseInfo() && loader->ResponseInfo()->headers) {
    const net::HttpResponseHeaders* hdrs = loader->ResponseInfo()->headers.get();
    resp.status = hdrs->response_code();
    resp.status_text = hdrs->GetStatusText();
    size_t iter = 0;
    std::string name;
    std::string value;
    while (hdrs->EnumerateHeaderLines(&iter, &name, &value)) {
      resp.headers.Set(base::ToLowerASCII(name), value);
    }
  }
  if (body.has_value()) {
    resp.body = std::move(*body);
  }
  if (loader->NetError() != net::OK && resp.status == 0) {
    resp.error = net::ErrorToShortString(loader->NetError());
  }
  std::move(callback).Run(std::move(resp));
}

void MdrHttpGateway::StreamAiChat(std::vector<MdrAiTarget> targets,
                                  std::vector<MdrAiChatMessage> messages,
                                  AiChunkCallback chunk_callback,
                                  AiDoneCallback done_callback) {
  if (!url_loader_factory_ || targets.empty()) {
    MdrAiChatResult res;
    res.error = "No AI provider configured";
    std::move(done_callback).Run(std::move(res));
    return;
  }

  const uint64_t id = next_id_++;
  auto session = std::make_unique<AiStreamSession>(
      url_loader_factory_, std::move(targets), std::move(messages),
      std::move(chunk_callback), std::move(done_callback),
      base::BindOnce(&MdrHttpGateway::OnAiSessionDone,
                     weak_ptr_factory_.GetWeakPtr(), id));
  AiStreamSession* raw = session.get();
  active_streams_.emplace(id, std::move(session));
  raw->Start();
}

void MdrHttpGateway::OnAiSessionDone(uint64_t id) {
  active_streams_.erase(id);
}

// static
base::ListValue MdrHttpGateway::ParseRssOrAtomXml(std::string_view xml,
                                                  const std::string& feed_id) {
  base::ListValue items;
  const int64_t now_ms = base::Time::Now().InMillisecondsSinceUnixEpoch();

  auto parse_blocks = [&](std::string_view open_tag,
                          std::string_view close_tag, bool is_atom) {
    size_t pos = 0;
    while (items.size() < 100) {
      size_t start = xml.find(open_tag, pos);
      if (start == std::string_view::npos) {
        break;
      }
      size_t end = xml.find(close_tag, start);
      if (end == std::string_view::npos) {
        break;
      }
      std::string_view block = xml.substr(start, end - start + close_tag.size());
      pos = end + close_tag.size();

      std::string title = ExtractXmlTag(block, "title");
      std::string link =
          is_atom ? ExtractAtomLinkHref(block) : ExtractXmlTag(block, "link");
      std::string summary =
          is_atom ? ExtractXmlTag(block, "summary")
                  : ExtractXmlTag(block, "description");
      if (summary.empty()) {
        summary = ExtractXmlTag(block, "content");
      }
      std::string guid =
          is_atom ? ExtractXmlTag(block, "id") : ExtractXmlTag(block, "guid");
      if (guid.empty()) {
        guid = !link.empty() ? link : title;
      }
      std::string date_str =
          is_atom ? ExtractXmlTag(block, "updated")
                  : ExtractXmlTag(block, "pubDate");
      if (date_str.empty() && is_atom) {
        date_str = ExtractXmlTag(block, "published");
      }

      int64_t published_ms = now_ms;
      base::Time parsed_time;
      if (!date_str.empty() &&
          base::Time::FromString(date_str.c_str(), &parsed_time)) {
        published_ms = parsed_time.InMillisecondsSinceUnixEpoch();
      }

      if (title.empty() && link.empty()) {
        continue;
      }
      auto digest = base::SHA1Hash(base::as_byte_span(feed_id + "|" + guid));
      const std::string item_id = base::HexEncodeLower(digest);

      base::DictValue item;
      item.Set("id", item_id);
      item.Set("feedId", feed_id);
      item.Set("title", title.empty() ? link : title);
      item.Set("link", link);
      item.Set("summary", summary.substr(0, 2000));
      item.Set("publishedAt", static_cast<double>(published_ms));
      item.Set("read", false);
      items.Append(std::move(item));
    }
  };

  parse_blocks("<item", "</item>", /*is_atom=*/false);
  if (items.empty()) {
    parse_blocks("<entry", "</entry>", /*is_atom=*/true);
  }
  return items;
}

}  // namespace mdr
