// OpenAI-compatible mock. The last user prompt picks the behaviour, so tests can put a real
// session into any state: "hang", "permission", "question", "error", anything else answers.
import http from "node:http";

const text = (content) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");

export async function startMockLlm() {
  const hanging = new Set();
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
    const { messages = [], tools = [] } = JSON.parse(body);
    const lastUser = messages.findLastIndex((message) => message.role === "user");
    const prompt = text(messages[lastUser]?.content);
    const answered = messages.slice(lastUser + 1).some((message) => message.role === "tool");

    if (tools.length && /\berror\b/.test(prompt)) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "mock failure", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) =>
      res.write(`data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    const call = (name, args) => {
      send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
      send({}, "tool_calls");
    };
    if (tools.length && !answered && /\bhang\b/.test(prompt)) {
      send({ role: "assistant", content: "Working" });
      hanging.add(res);
      res.on("close", () => hanging.delete(res));
      return;
    }
    if (tools.length && !answered && /\bpermission\b/.test(prompt)) call("shell", { command: "touch asked.txt", description: "Touch a file" });
    else if (tools.length && !answered && /\bquestion\b/.test(prompt))
      call("question", { questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }] }] });
    else {
      // As a real model would: a run that ends at once can pass before the app reports it as busy.
      await new Promise((resolve) => setTimeout(resolve, 400));
      send({ role: "assistant", content: "Done." });
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    // Lets every hanging turn finish.
    release() {
      for (const res of hanging) {
        res.write(`data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      }
    },
    stop() {
      server.closeAllConnections();
      server.close();
    },
  };
}
