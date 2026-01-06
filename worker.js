// ChatGPT Francais Worker - OpenAI Compatible Proxy
// Proxies requests to chatgptfrancais.org free AI chat

const CONFIG = {
  VERSION: "1.0.0",
  BASE_URL: "https://chatgptfrancais.org",
  AJAX_ENDPOINT: "/wp-admin/admin-ajax.php",
  POST_ID: "2868",
  MODELS: {
    "gpt-5-nano": { botId: "2745", name: "GPT-5 Nano" },
    "gpt-5": { botId: "3084", name: "GPT-5" }
  },
  DEFAULT_MODEL: "gpt-5"
};

// Cache for nonces per bot
const nonceCache = {};

function getBotId(model) {
  const modelConfig = CONFIG.MODELS[model] || CONFIG.MODELS[CONFIG.DEFAULT_MODEL];
  return modelConfig.botId;
}

function generateUUID() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : r & 3 | 8).toString(16);
  });
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };
}

// Get fresh nonce from the site
async function getNonce(botId) {
  const now = Date.now();
  
  // Return cached nonce if still valid (cache for 10 minutes)
  if (nonceCache[botId] && now < nonceCache[botId].expiry) {
    return nonceCache[botId].nonce;
  }
  
  try {
    const formData = new FormData();
    formData.append("action", "aipkit_get_frontend_chat_nonce");
    formData.append("bot_id", botId);
    
    const resp = await fetch(`${CONFIG.BASE_URL}${CONFIG.AJAX_ENDPOINT}`, {
      method: "POST",
      body: formData
    });
    
    const json = await resp.json();
    
    if (json.success && json.data?.nonce) {
      nonceCache[botId] = {
        nonce: json.data.nonce,
        expiry: now + 10 * 60 * 1000 // 10 minutes
      };
      console.log("Got fresh nonce for bot", botId, ":", json.data.nonce);
      return json.data.nonce;
    }
    
    throw new Error("Failed to get nonce");
  } catch (e) {
    console.error("Nonce error:", e);
    throw e;
  }
}

function formatMessages(messages) {
  const lastUserMsg = messages.filter(m => m.role === "user").pop();
  const systemMsgs = messages.filter(m => m.role === "system");
  const history = messages.slice(0, -1);
  
  let content = "";
  
  if (systemMsgs.length > 0) {
    content += "System: " + systemMsgs.map(m => m.content).join("\n") + "\n\n";
  }
  
  if (history.length > 1) {
    content += "Previous conversation:\n";
    for (const msg of history) {
      if (msg.role !== "system") {
        content += `${msg.role === "user" ? "User" : "Assistant"}: ${msg.content}\n`;
      }
    }
    content += "\nCurrent question: ";
  }
  
  content += lastUserMsg?.content || "";
  return content;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    
    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }
    
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return handleWebUI();
    }
    
    if (url.pathname === "/v1/models") {
      return handleModels();
    }
    
    if (url.pathname === "/v1/chat/completions") {
      return handleChat(request);
    }
    
    return new Response(JSON.stringify({ error: "Not Found" }), {
      status: 404,
      headers: { ...corsHeaders(), "Content-Type": "application/json" }
    });
  }
};

function handleModels() {
  const models = [
    { id: "gpt-5-nano", object: "model", owned_by: "chatgptfrancais" },
    { id: "gpt-5", object: "model", owned_by: "chatgptfrancais" }
  ];
  return new Response(JSON.stringify({ object: "list", data: models }), {
    headers: { ...corsHeaders(), "Content-Type": "application/json" }
  });
}

async function handleChat(request) {
  try {
    const body = await request.json();
    const messages = body.messages || [];
    const stream = body.stream === true;
    const model = body.model || CONFIG.DEFAULT_MODEL;
    
    const botId = getBotId(model);
    const content = formatMessages(messages);
    const nonce = await getNonce(botId);
    const sessionId = generateUUID();
    const conversationId = generateUUID();
    
    const formData = new FormData();
    formData.append("action", "aipkit_frontend_chat_message");
    formData.append("_ajax_nonce", nonce);
    formData.append("bot_id", botId);
    formData.append("session_id", sessionId);
    formData.append("conversation_uuid", conversationId);
    formData.append("post_id", CONFIG.POST_ID);
    formData.append("message", content);
    
    console.log("Sending message to model:", model, "botId:", botId, "length:", content.length);
    
    const upstreamResp = await fetch(`${CONFIG.BASE_URL}${CONFIG.AJAX_ENDPOINT}`, {
      method: "POST",
      body: formData
    });
    
    const json = await upstreamResp.json();
    
    if (!json.success) {
      // Nonce might be expired, clear cache and retry once
      delete nonceCache[botId];
      
      const newNonce = await getNonce(botId);
      formData.set("_ajax_nonce", newNonce);
      
      const retryResp = await fetch(`${CONFIG.BASE_URL}${CONFIG.AJAX_ENDPOINT}`, {
        method: "POST",
        body: formData
      });
      
      const retryJson = await retryResp.json();
      if (!retryJson.success) {
        return new Response(JSON.stringify({ error: retryJson.data || "Upstream error" }), {
          status: 500,
          headers: { ...corsHeaders(), "Content-Type": "application/json" }
        });
      }
      
      return formatResponse(retryJson.data.reply, stream, model);
    }
    
    return formatResponse(json.data.reply, stream, model);
    
  } catch (e) {
    console.error("Chat error:", e);
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { ...corsHeaders(), "Content-Type": "application/json" }
    });
  }
}

function formatResponse(reply, stream, model) {
  const completionID = `chatcmpl-${generateUUID().substring(0, 29)}`;
  
  if (stream) {
    return handleStreamResponse(reply, completionID, model);
  }
  
  return new Response(JSON.stringify({
    id: completionID,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  }), { headers: { ...corsHeaders(), "Content-Type": "application/json" } });
}

function handleStreamResponse(reply, completionID, model) {
  const encoder = new TextEncoder();
  
  const stream = new ReadableStream({
    async start(controller) {
      // Send role chunk
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({
        id: completionID,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
      })}\n\n`));
      
      // Simulate streaming by chunking the response
      const chunkSize = 4;
      for (let i = 0; i < reply.length; i += chunkSize) {
        const chunk = reply.slice(i, i + chunkSize);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          id: completionID,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }]
        })}\n\n`));
        
        // Small delay for realistic streaming feel
        await new Promise(r => setTimeout(r, 15));
      }
      
      // Send final chunk
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({
        id: completionID,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
      })}\n\n`));
      
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  });
  
  return new Response(stream, {
    headers: { ...corsHeaders(), "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }
  });
}


function handleWebUI() {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ChatGPT Francais API (v${CONFIG.VERSION})</title>
  <style>
    :root { --bg: #0d1117; --panel: #161b22; --text: #c9d1d9; --accent: #3b82f6; --border: #30363d; }
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 40px 20px; }
    .container { max-width: 700px; width: 100%; }
    h1 { color: var(--accent); margin-bottom: 10px; }
    .badge { background: var(--accent); color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 12px; margin-left: 10px; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 20px; margin: 20px 0; }
    .label { font-size: 12px; color: #8b949e; margin-bottom: 5px; }
    input, textarea, select { width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--text); padding: 10px; border-radius: 4px; box-sizing: border-box; font-family: monospace; }
    select { cursor: pointer; }
    button { background: var(--accent); color: #fff; border: none; padding: 12px 24px; border-radius: 4px; cursor: pointer; font-weight: bold; width: 100%; margin-top: 10px; }
    button:hover { opacity: 0.9; }
    .output { background: #000; border-radius: 4px; padding: 15px; margin-top: 20px; white-space: pre-wrap; font-family: monospace; font-size: 13px; max-height: 400px; overflow-y: auto; }
    .info { font-size: 12px; color: #6e7681; margin-top: 10px; }
    .row { display: flex; gap: 10px; margin-bottom: 10px; }
    .row > div { flex: 1; }
  </style>
</head>
<body>
  <div class="container">
    <h1>ChatGPT Francais API <span class="badge">v${CONFIG.VERSION}</span></h1>
    <p style="color: #8b949e;">OpenAI-compatible API proxy for ChatGPT Francais</p>
    
    <div class="card">
      <div class="label">API Endpoint</div>
      <input type="text" id="apiUrl" readonly onclick="this.select()">
      <div class="info">Use with any OpenAI-compatible client. API key can be anything.</div>
    </div>
    
    <div class="card">
      <div class="row">
        <div>
          <div class="label">Model</div>
          <select id="model">
            <option value="gpt-5">GPT-5</option>
            <option value="gpt-5-nano">GPT-5 Nano</option>
          </select>
        </div>
      </div>
      <div class="label">Message</div>
      <textarea id="prompt" rows="3">Bonjour, présente-toi brièvement.</textarea>
      <button onclick="sendChat()">Send Message</button>
    </div>
    
    <div class="output" id="output">Ready to test...</div>
  </div>
  <script>
    document.getElementById('apiUrl').value = location.origin + '/v1';
    
    async function sendChat() {
      const output = document.getElementById('output');
      const prompt = document.getElementById('prompt').value;
      const model = document.getElementById('model').value;
      output.textContent = 'Sending to ' + model + '...';
      
      try {
        const response = await fetch('/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: model,
            messages: [{ role: 'user', content: prompt }],
            stream: true
          })
        });
        
        if (!response.ok) {
          output.textContent = 'Error: ' + await response.text();
          return;
        }
        
        output.textContent = '';
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\\n');
          buffer = lines.pop();
          for (const line of lines) {
            if (line.startsWith('data: ') && line !== 'data: [DONE]') {
              try {
                const data = JSON.parse(line.slice(6));
                if (data.choices?.[0]?.delta?.content) {
                  output.textContent += data.choices[0].delta.content;
                }
              } catch {}
            }
          }
        }
      } catch (e) {
        output.textContent = 'Error: ' + e.message;
      }
    }
  </script>
</body>
</html>`;
  return new Response(html, { headers: { ...corsHeaders(), "Content-Type": "text/html" } });
}
