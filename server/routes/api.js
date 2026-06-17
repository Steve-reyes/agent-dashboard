const { OpenAILikeConnector } = require('../connectors/openai-like.js');
const { GeminiConnector } = require('../connectors/gemini.js');
const { HermesConnector } = require('../connectors/hermes.js');
const crypto = require('crypto');

const connectors = new Map();

function getOrCreateConnector(db, agentId) {
  if (connectors.has(agentId)) return connectors.get(agentId);

  const row = db.prepare('SELECT * FROM agent_configs WHERE id = ?').get(agentId);
  if (!row) return null;

  let conn;
  switch (row.provider) {
    case 'gemini':
      conn = new GeminiConnector(row);
      break;
    case 'hermes':
      conn = new HermesConnector(row);
      break;
    default:
      conn = new OpenAILikeConnector(row);
  }

  connectors.set(agentId, conn);
  return conn;
}

function resetConnector(agentId) {
  connectors.delete(agentId);
}

function broadcast(db, convoId, data) {
  // Broadcast to all connected WS clients (single-user dashboard)
  // Client filters by conversation_id in the message
  const wss = globalThis.__wss;
  if (!wss) return;
  const msg = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      try { client.send(msg); } catch {}
    }
  }
}

function apiRouter(express) {
  const router = express.Router();

  router.get('/agents', (req, res) => {
    const db = req.app.get('db');
    const agents = db.prepare('SELECT id, label, provider, model, base_url, system_prompt, enabled FROM agent_configs ORDER BY created_at').all();
    // mask api_key in response
    const masked = agents.map(a => ({ ...a, api_key: a.api_key ? '***' : null }));
    res.json(masked);
  });

  router.post('/agents', (req, res) => {
    const db = req.app.get('db');
    const { id, label, provider, base_url, api_key, model, system_prompt } = req.body;
    if (!id || !label || !provider) return res.status(400).json({ error: 'id, label, provider required' });

    db.prepare(`INSERT OR REPLACE INTO agent_configs (id, label, provider, base_url, api_key, model, system_prompt, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`).run(id, label, provider, base_url, api_key, model, system_prompt || null);

    resetConnector(id);
    res.json({ ok: true });
  });

  router.put('/agents/:id', (req, res) => {
    const db = req.app.get('db');
    const { label, provider, base_url, api_key, model, system_prompt } = req.body;
    if (!label || !provider) return res.status(400).json({ error: 'label, provider required' });

    // preserve existing api_key if not changing
    let key = api_key;
    if (!key || key === '***') {
      const existing = db.prepare('SELECT api_key FROM agent_configs WHERE id = ?').get(req.params.id);
      key = existing ? existing.api_key : key;
    }

    db.prepare(`UPDATE agent_configs SET label = ?, provider = ?, base_url = ?, api_key = ?, model = ?, system_prompt = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(label, provider, base_url, key, model, system_prompt || null, req.params.id);

    resetConnector(req.params.id);
    res.json({ ok: true });
  });

  router.delete('/agents/:id', (req, res) => {
    const db = req.app.get('db');
    db.prepare('DELETE FROM agent_configs WHERE id = ?').run(req.params.id);
    resetConnector(req.params.id);
    res.json({ ok: true });
  });

  router.get('/conversations', (req, res) => {
    const db = req.app.get('db');
    const { agent_id, limit = 20 } = req.query;
    let rows;
    if (agent_id) {
      rows = db.prepare('SELECT * FROM conversations WHERE agent_id = ? ORDER BY updated_at DESC LIMIT ?').all(agent_id, Number(limit));
    } else {
      rows = db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?').all(Number(limit));
    }
    res.json(rows);
  });

  router.post('/conversations', (req, res) => {
    const db = req.app.get('db');
    const { agent_id, title = '' } = req.body;
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO conversations (id, agent_id, title) VALUES (?, ?, ?)').run(id, agent_id, title);
    res.json({ id, agent_id, title });
  });

  router.get('/conversations/:id/messages', (req, res) => {
    const db = req.app.get('db');
    const msgs = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id').all(req.params.id);
    res.json(msgs);
  });

  router.delete('/conversations/:id', (req, res) => {
    const db = req.app.get('db');
    db.prepare('DELETE FROM conversations WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  router.post('/chat', async (req, res) => {
    const db = req.app.get('db');
    const { conversation_id, agent_id, message } = req.body;
    if (!agent_id || !message) return res.status(400).json({ error: 'agent_id and message required' });

    let convoId = conversation_id;
    if (!convoId) {
      convoId = crypto.randomUUID();
      db.prepare('INSERT INTO conversations (id, agent_id) VALUES (?, ?)').run(convoId, agent_id);
    } else {
      // Ensure the conversation exists
      const existing = db.prepare('SELECT id FROM conversations WHERE id = ?').get(convoId);
      if (!existing) {
        db.prepare('INSERT INTO conversations (id, agent_id) VALUES (?, ?)').run(convoId, agent_id);
      }
    }

    db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)').run(convoId, 'user', message);
    db.prepare('UPDATE conversations SET updated_at = datetime(\'now\') WHERE id = ?').run(convoId);

    const history = db.prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id').all(convoId);
    // prepend system prompt from agent config
    const agentCfg = db.prepare("SELECT system_prompt FROM agent_configs WHERE id = ?").get(agent_id);
    const sysPrompt = agentCfg?.system_prompt;
    if (sysPrompt) {
      history.unshift({ role: "system", content: sysPrompt });
    }

    const connector = getOrCreateConnector(db, agent_id);
    if (!connector) return res.status(404).json({ error: 'agent not found' });

    try {
      const fullContent = [];
      const result = await connector.chat(history, { stream: true });

      if (result.stream) {
        const reader = result.stream.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const processStream = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                if (line.startsWith('data: ')) {
                  const data = line.slice(6).trim();
                  if (data === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(data);
                    const text = parsed?.choices?.[0]?.delta?.content || parsed?.choices?.[0]?.text || '';
                    if (text) {
                      fullContent.push(text);
                      broadcast(db, convoId, { type: 'chunk', conversation_id: convoId, content: text });
                    }
                  } catch {}
                }
              }
            }
          } finally {
            const finalContent = fullContent.join('');
            db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)').run(convoId, 'assistant', finalContent);
            broadcast(db, convoId, { type: 'done', conversation_id: convoId, content: finalContent });
          }
        };

        processStream();
        res.json({ conversation_id: convoId, streaming: true });
      } else {
        const content = result.content || '';
        db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)').run(convoId, 'assistant', content);
        broadcast(db, convoId, { type: 'done', conversation_id: convoId, content });
        res.json({ conversation_id: convoId, content });
      }
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { apiRouter };
