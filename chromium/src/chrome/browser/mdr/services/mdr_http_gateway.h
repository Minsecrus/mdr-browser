// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_HTTP_GATEWAY_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_HTTP_GATEWAY_H_

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"

namespace network {
class SharedURLLoaderFactory;
class SimpleURLLoader;
}  // namespace network

namespace mdr {

struct MdrHttpRequest {
  MdrHttpRequest();
  MdrHttpRequest(MdrHttpRequest&&);
  MdrHttpRequest& operator=(MdrHttpRequest&&);
  ~MdrHttpRequest();

  std::string method = "GET";
  std::string url;
  std::vector<std::pair<std::string, std::string>> headers;
  std::string body;
  std::string content_type;
  int timeout_ms = 30000;
};

struct MdrHttpResponse {
  MdrHttpResponse();
  MdrHttpResponse(MdrHttpResponse&&);
  MdrHttpResponse& operator=(MdrHttpResponse&&);
  ~MdrHttpResponse();

  int status = 0;
  std::string status_text;
  std::string final_url;
  base::DictValue headers;
  std::string body;
  std::string error;
};

struct MdrAiTarget {
  std::string id;
  std::string kind;      // openai, anthropic, gemini, deepseek, ollama, custom
  std::string base_url;
  std::string model;
  std::string api_key;   // Decrypted in browser memory only; never returned to UI
};

struct MdrAiChatMessage {
  std::string role;
  std::string content;
};

struct MdrAiChatResult {
  MdrAiChatResult();
  MdrAiChatResult(MdrAiChatResult&&);
  MdrAiChatResult& operator=(MdrAiChatResult&&);
  ~MdrAiChatResult();

  std::string text;
  int prompt_tokens = 0;
  int completion_tokens = 0;
  std::string provider_id;
  std::string error;
};

// Browser-process CORS-free HTTP & SSE streaming gateway powering:
// - BYOK AI providers (OpenAI/Anthropic/Gemini/DeepSeek/Ollama) + fallback
// - GM_xmlhttpRequest for UserScripts
// - Independent local Mihomo REST API proxy
// - Offline-first RSS/Atom fetcher & XML parser
// - Hitokoto online quote fetcher
class MdrHttpGateway {
 public:
  using HttpCallback = base::OnceCallback<void(MdrHttpResponse)>;
  using AiChunkCallback = base::RepeatingCallback<void(const std::string& delta)>;
  using AiDoneCallback = base::OnceCallback<void(MdrAiChatResult)>;

  explicit MdrHttpGateway(
      scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory);
  MdrHttpGateway(const MdrHttpGateway&) = delete;
  MdrHttpGateway& operator=(const MdrHttpGateway&) = delete;
  ~MdrHttpGateway();

  // Executes a buffered HTTP request from the browser process (CORS-free).
  void SendRequest(MdrHttpRequest request, HttpCallback callback);

  // Executes a streaming AI chat across an ordered list of fallback targets
  // (automatically falling back on 429 / 5xx / transport errors before tokens
  // are emitted).
  void StreamAiChat(std::vector<MdrAiTarget> targets,
                    std::vector<MdrAiChatMessage> messages,
                    AiChunkCallback chunk_callback,
                    AiDoneCallback done_callback);

  // Parses RSS 2.0 or Atom 1.0 XML into a list of FeedItem dicts matching
  // mdr-bridge.ts (`id`, `title`, `link`, `summary`, `publishedAt`, `read`).
  static base::ListValue ParseRssOrAtomXml(std::string_view xml,
                                           const std::string& feed_id);

 private:
  class AiStreamSession;

  void OnBufferedComplete(uint64_t id,
                          HttpCallback callback,
                          std::optional<std::string> body);
  void OnAiSessionDone(uint64_t id);

  scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory_;
  uint64_t next_id_ = 1;
  base::flat_map<uint64_t, std::unique_ptr<network::SimpleURLLoader>>
      active_loaders_;
  base::flat_map<uint64_t, std::unique_ptr<AiStreamSession>> active_streams_;
  base::WeakPtrFactory<MdrHttpGateway> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_HTTP_GATEWAY_H_
