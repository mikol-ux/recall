import {
	type EmbeddingProvider,
	LocalHashEmbeddingProvider,
	OllamaEmbeddingProvider,
	OpenAIEmbeddingProvider,
} from "./embeddings.js";
import {
	LocalGroundedChatProvider,
	OllamaChatProvider,
	OpenAIChatProvider,
	ResilientLlmClient,
} from "./llm.js";

export * from "./chunker.js";
export * from "./embeddings.js";
export * from "./llm.js";

export interface AiConfig {
	openaiApiKey?: string;
	openaiChatModel?: string;
	openaiEmbedModel?: string;
	ollamaUrl?: string;
	ollamaChatModel?: string;
	ollamaEmbedModel?: string;
}

export interface AiServices {
	embeddings: EmbeddingProvider;
	llm: ResilientLlmClient;
}

export function createAiServices(config: AiConfig = {}): AiServices {
	const fallbackChat = new LocalGroundedChatProvider();

	if (config.openaiApiKey) {
		return {
			embeddings: new OpenAIEmbeddingProvider(
				config.openaiApiKey,
				config.openaiEmbedModel,
			),
			llm: new ResilientLlmClient(
				new OpenAIChatProvider(config.openaiApiKey, config.openaiChatModel),
				fallbackChat,
			),
		};
	}

	if (config.ollamaUrl) {
		return {
			embeddings: new OllamaEmbeddingProvider(
				config.ollamaUrl,
				config.ollamaEmbedModel,
			),
			llm: new ResilientLlmClient(
				new OllamaChatProvider(config.ollamaUrl, config.ollamaChatModel),
				fallbackChat,
			),
		};
	}

	return {
		embeddings: new LocalHashEmbeddingProvider(),
		llm: new ResilientLlmClient(fallbackChat, fallbackChat),
	};
}
