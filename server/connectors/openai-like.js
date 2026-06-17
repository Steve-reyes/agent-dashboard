const { AgentConnector } = require('./base.js');

class OpenAILikeConnector extends AgentConnector {
  constructor(config) {
    super(config);
    this.baseUrl = (config.base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.apiKey = config.api_key || '';
    this.model = config.model || 'gpt-4o';
  }

  async chat(messages, options = {}) {
    const body = {
      model: this.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      stream: options.stream ?? true,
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
      throw new Error(`API error ${res.status}: ${err}`);
    }

    if (options.stream) {
      return { stream: res.body };
    }

    const data = await res.json();
    return { content: data.choices?.[0]?.message?.content || '' };
  }

  async listModels() {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${this.apiKey}` },
      });
      if (!res.ok) return [{ id: this.model, name: this.label }];
      const data = await res.json();
      return (data.data || []).map(m => ({ id: m.id, name: m.id }));
    } catch {
      return [{ id: this.model, name: this.label }];
    }
  }
}

module.exports = { OpenAILikeConnector };
