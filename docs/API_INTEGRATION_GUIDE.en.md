# Model provider integration guide

[Open model settings](/settings#models) · [Open the task queue](/jobs) · [Download the English Markdown guide](/api/v1/help/providers.md?locale=en)

## Choose a provider and protocol

In Settings, open **Model services → Add provider**. A provider stores a shared base URL and API key. Set the default protocol for catalog discovery and new models. Each model can override its protocol and declare text, vision, or speech capability.

| Preset                          | Base URL                                                  | Protocol                                                                                     |
| ------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| OpenAI                          | `https://api.openai.com/v1`                               | Chat Completions. Select Responses or Audio Transcriptions for models using those endpoints. |
| Anthropic Claude                | `https://api.anthropic.com`                               | Messages                                                                                     |
| Google Gemini                   | `https://generativelanguage.googleapis.com/v1beta/openai` | Chat Completions                                                                             |
| DeepSeek                        | `https://api.deepseek.com`                                | Chat Completions, JSON mode                                                                  |
| Alibaba Cloud DashScope         | `https://dashscope.aliyuncs.com/compatible-mode/v1`       | Chat Completions. Check your region and key.                                                 |
| SiliconFlow                     | `https://api.siliconflow.cn/v1`                           | Chat Completions for text and vision, Audio Transcriptions for SenseVoice.                   |
| OpenRouter                      | `https://openrouter.ai/api/v1`                            | Chat Completions                                                                             |
| Ollama                          | `http://127.0.0.1:11434/v1`                               | Chat Completions. On the server machine, pull the model and leave the key blank.             |
| Custom gateway or transcription | Use the URL from your provider                            | Select the protocol the service actually implements.                                         |

Use one SiliconFlow profile for DeepSeek-V3 and Qwen2.5-VL over Chat Completions and SenseVoiceSmall over Audio Transcriptions. Similarly, one OpenAI profile can use Chat Completions, Responses, and Audio Transcriptions. Use separate profiles when endpoints need different base URLs or keys. [SiliconFlow model catalog](https://siliconflow.readme.io/reference/retrieve-a-list-of-models) [OpenAI transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text)

Fetch models or enter the exact IDs manually. **Recommended** lists recognized text, multimodal, and transcription models. The editor uses catalog metadata first and model names when metadata is missing. Check the suggested capabilities and request path per model. **Needs review** contains IDs that need manual configuration. **Unsupported** shows speech synthesis, embeddings, rerankers, and image or video generation with disabled selection.

Paste the raw API key. For local loopback Chat Completions a key is optional. Requests originate on the computer running EarScribe. Use the provider's HTTP or HTTPS base URL with its version prefix. You may also paste a full operation URL. The selected model determines which operation path EarScribe uses, including `/v1/messages` or `/audio/transcriptions`.

## Assign models and switch providers

- **Quick apply** selects the provider's matching default text, subtitle vision, or cloud transcription model. An explicitly assigned translation, cloze, or summary model keeps its assignment.
- Expand **Model assignments** to mix providers by feature. Translation, cloze, summaries, and subtitle vision can follow the default. For subtitle vision, the selected model must accept images. Cloud transcription has its own assignment.
- Chat Completions models can inherit the provider's structured output setting or select **Strict JSON Schema**, **JSON mode**, or **Prompt only**. EarScribe validates the structure in every mode. For a rejected `json_schema` request, try JSON mode where the provider supports it.
- Profile JSON includes model-level overrides and feature assignments. A model without a protocol field in an existing v2 configuration or v1 template inherits the provider's default. Import merges profiles and retains stored keys for matching records. Enter a key for new profiles where required. Templates and data backups omit keys.

## Test a connection

The provider card tests one configured model. To test a particular model, open the provider editor. The text test checks a small structured JSON response. The speech test sends one second of silence to the transcription endpoint. Both send requests to the selected provider. Listing models is a separate check. For vision, also run a small subtitle preview in a material editor to verify image handling. For real speech audio, verify the returned text and timestamps before using them in your material.

## MinerU document parsing

1. Sign in to [MinerU](https://mineru.net) and create an API token.
2. In the MinerU card, use **Use the official URL** to fill `https://mineru.net/api/v4`. Leave off `/extract/task`.
3. Paste the raw token into the API key field. Omit the `Bearer` prefix.
4. Choose **VLM** for complicated layouts and scanned pages, or **Pipeline** for standard OCR. Select **Test connection**, then save. The test uses the address and token in the form and uploads no document.

Self-hosted MinerU must implement the cloud v4 async task, signed upload, polling, and result ZIP protocol. A server providing only `/file_parse` requires an adapter. To parse a document, open **Discover → Document parsing** and upload a supported file or enter a public document URL. The result then goes to transcript review. Video subtitles and speech transcription have their own configurations. [MinerU v4 API documentation](https://mineru.net/doc/docs/index_en/)

## Troubleshooting

| Symptom                               | Check                                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401 or 403                            | Check the key or MinerU token, region, and model permissions.                                                                                                  |
| 404                                   | Check the protocol, version prefix, and endpoint.                                                                                                              |
| Structured output fails               | Check that the model returns valid JSON matching the task schema. For Chat Completions, try JSON mode if the provider rejects strict schemas.                  |
| Vision fails after a text test passes | Check image capability and the gateway's support for multiple images.                                                                                          |
| Speech response has no timestamps     | Check the response and exact model ID. The `whisper-1` adapter requests word timestamps explicitly.                                                            |
| Timeout                               | Verify connectivity from the server machine to the provider. The download proxy handles supported downloads, while model API requests use their own endpoints. |

Local tasks and their failure details appear in the task queue. Retry explicitly after correcting the configuration. Rule-based cloze, dictation grading, review, and importing existing transcripts can run without a model service.
