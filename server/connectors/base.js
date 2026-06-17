class AgentConnector {
  constructor(config) {
    this.id = config.id;
    this.label = config.label;
    this.provider = config.provider;
  }

  async chat(messages, options = {}) {
    throw new Error('chat() not implemented');
  }

  async listModels() {
    return [{ id: this.id, name: this.label }];
  }
}

module.exports = { AgentConnector };
