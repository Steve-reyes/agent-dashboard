const { AgentConnector } = require('./base.js');

class HermesConnector extends AgentConnector {
  constructor(config) {
    super(config);
    this.apiKey = config.api_key || '';
    this.model = config.model || 'hermes-3-llama-3.1-70b';
    this.baseUrl = (config.base_url || 'https://api.nousresearch.com/v1').replace(/\/+$/, '');
  }

  async chat(messages, options = {}) {
    const body = {
      model: this.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      stream: options.stream ?? true,
      max_tokens: options.maxTokens || 4096,
    };

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Hermes error ${res.status}: ${err}`);
    }

    if (options.stream) {
      return { stream: res.body };
    }

    const data = await res.json();
    return { content: data?.choices?.[0]?.message?.content || '' };
  }
}

module.exports = { HermesConnector };
