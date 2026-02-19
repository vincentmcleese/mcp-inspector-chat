import { useState, useRef, useEffect, useCallback } from "react";
import { TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, Send, Settings, X } from "lucide-react";
import {
  Tool,
  CompatibilityCallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getToolUiResourceUri } from "@modelcontextprotocol/ext-apps/app-bridge";
import AppRenderer from "./AppRenderer";

interface ChatTabProps {
  sandboxPath: string;
  tools: Tool[];
  callTool: (
    name: string,
    params: Record<string, unknown>,
    metadata?: Record<string, unknown>,
    runAsTask?: boolean,
  ) => Promise<CompatibilityCallToolResult>;
  mcpClient: Client | null;
}

interface ChatMessage {
  role: "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  name?: string;
  // UI metadata
  _toolResults?: ToolCallResult[];
  _loading?: boolean;
}

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface ToolCallResult {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: CompatibilityCallToolResult;
  loading: boolean;
  error?: string;
  hasWidget?: boolean;
}

const MODELS = ["gpt-4o", "gpt-4o-mini", "gpt-4.1"];
const API_KEY_STORAGE_KEY = "mcp-inspector-openai-api-key";
const MODEL_STORAGE_KEY = "mcp-inspector-openai-model";

export default function ChatTab({
  sandboxPath,
  tools,
  callTool,
  mcpClient,
}: ChatTabProps) {
  const [apiKey, setApiKey] = useState(
    () => localStorage.getItem(API_KEY_STORAGE_KEY) || "",
  );
  const [model, setModel] = useState(
    () => localStorage.getItem(MODEL_STORAGE_KEY) || "gpt-4o",
  );
  const [showSettings, setShowSettings] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    localStorage.setItem(API_KEY_STORAGE_KEY, apiKey);
  }, [apiKey]);

  useEffect(() => {
    localStorage.setItem(MODEL_STORAGE_KEY, model);
  }, [model]);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
  }, [messages]);

  const openaiTools = tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description || "",
      parameters: tool.inputSchema,
    },
  }));

  const chatComplete = useCallback(
    async (msgs: ChatMessage[]) => {
      // Strip UI metadata from messages before sending
      const apiMessages = msgs.map(({ _toolResults, _loading, ...m }) => m);

      const proxyUrl = sandboxPath.replace(/\/sandbox$/, "/chat");
      const res = await fetch(proxyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: apiMessages,
          tools: openaiTools.length > 0 ? openaiTools : undefined,
          model,
          apiKey,
        }),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Chat API error: ${res.status} ${text}`);
      }

      return res.json();
    },
    [openaiTools, model, apiKey, sandboxPath],
  );

  const handleSend = useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed || loading) return;

    setInput("");
    const userMsg: ChatMessage = { role: "user", content: trimmed };
    let conversation = [...messages, userMsg];
    setMessages([
      ...conversation,
      { role: "assistant", content: null, _loading: true },
    ]);
    setLoading(true);

    try {
      let data = await chatComplete(conversation);
      let choice = data.choices?.[0]?.message;

      // Tool call loop
      while (choice?.tool_calls && choice.tool_calls.length > 0) {
        const assistantMsg: ChatMessage = {
          role: "assistant",
          content: choice.content,
          tool_calls: choice.tool_calls,
          _toolResults: choice.tool_calls.map((tc: OpenAIToolCall) => ({
            toolCallId: tc.id,
            toolName: tc.function.name,
            args: JSON.parse(tc.function.arguments || "{}"),
            loading: true,
          })),
        };
        conversation = [...conversation, assistantMsg];
        setMessages([
          ...conversation,
          { role: "assistant", content: null, _loading: true },
        ]);

        // Execute all tool calls
        const toolMessages: ChatMessage[] = [];
        const toolResults: ToolCallResult[] = [];

        for (const tc of choice.tool_calls as OpenAIToolCall[]) {
          const args = JSON.parse(tc.function.arguments || "{}");
          let result: CompatibilityCallToolResult | undefined;
          let error: string | undefined;

          try {
            result = await callTool(tc.function.name, args);
          } catch (e: unknown) {
            error = e instanceof Error ? e.message : String(e);
          }

          const mcpTool = tools.find((t) => t.name === tc.function.name);
          const hasWidget = mcpTool ? !!getToolUiResourceUri(mcpTool) : false;

          toolResults.push({
            toolCallId: tc.id,
            toolName: tc.function.name,
            args,
            result,
            loading: false,
            error,
            hasWidget,
          });

          const content =
            error ||
            ((
              result?.content as
                | Array<{ type: string; text?: string }>
                | undefined
            )
              ?.map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
              .join("\n") ??
              "No result");

          toolMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.function.name,
            content,
          });
        }

        // Update assistant message with results
        assistantMsg._toolResults = toolResults;
        conversation = [...conversation, ...toolMessages];
        setMessages([
          ...conversation,
          { role: "assistant", content: null, _loading: true },
        ]);

        // Get next response
        data = await chatComplete(conversation);
        choice = data.choices?.[0]?.message;
      }

      // Final assistant message
      const finalMsg: ChatMessage = {
        role: "assistant",
        content: choice?.content || "(no response)",
      };
      conversation = [...conversation, finalMsg];
      setMessages(conversation);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      setMessages([
        ...conversation,
        { role: "assistant", content: `Error: ${errMsg}` },
      ]);
    } finally {
      setLoading(false);
    }
  }, [input, loading, messages, chatComplete, callTool, tools]);

  const renderToolResults = (results: ToolCallResult[]) => {
    return results.map((tr) => (
      <div
        key={tr.toolCallId}
        className="my-2 rounded border border-border bg-muted/50 p-3 text-sm"
      >
        <div className="font-medium flex items-center gap-2">
          <span className="text-blue-600 dark:text-blue-400">
            🔧 {tr.toolName}
          </span>
          {tr.loading && <Loader2 className="h-3 w-3 animate-spin" />}
          {tr.error && (
            <span className="text-red-500 text-xs">Error: {tr.error}</span>
          )}
        </div>
        <div className="text-xs text-muted-foreground mt-1">
          Args: {JSON.stringify(tr.args)}
        </div>
        {tr.result && !tr.hasWidget && (
          <div className="mt-2 text-xs whitespace-pre-wrap">
            {(
              tr.result.content as
                | Array<{ type: string; text?: string }>
                | undefined
            )?.map((c, i: number) =>
              c.type === "text" ? (
                <span key={i}>{c.text}</span>
              ) : (
                <span key={i}>[{c.type}]</span>
              ),
            )}
          </div>
        )}
        {tr.result && tr.hasWidget && (
          <div className="mt-2">
            <AppRenderer
              sandboxPath={sandboxPath}
              tool={tools.find((t) => t.name === tr.toolName)!}
              mcpClient={mcpClient}
              toolInput={tr.args}
              toolResult={tr.result}
              onNotification={() => {}}
            />
          </div>
        )}
      </div>
    ));
  };

  if (!apiKey || showSettings) {
    return (
      <TabsContent value="chat" className="p-4">
        <div className="max-w-md mx-auto space-y-4">
          <h3 className="text-lg font-semibold">Chat Settings</h3>
          <div>
            <label className="text-sm font-medium">OpenAI API Key</label>
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              className="mt-1"
            />
          </div>
          <div>
            <label className="text-sm font-medium">Model</label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODELS.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {showSettings && (
            <Button variant="outline" onClick={() => setShowSettings(false)}>
              Back to Chat
            </Button>
          )}
        </div>
      </TabsContent>
    );
  }

  return (
    <TabsContent value="chat" className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-2 border-b">
        <span className="text-sm text-muted-foreground">
          Model: {model} | Tools: {tools.length}
        </span>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMessages([])}
            disabled={messages.length === 0}
          >
            <X className="h-4 w-4 mr-1" /> Clear
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowSettings(true)}
          >
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 && (
          <div className="text-center text-muted-foreground mt-8">
            Send a message to start chatting. The AI can use {tools.length} MCP
            tool{tools.length !== 1 ? "s" : ""}.
          </div>
        )}
        {messages.map((msg, i) => {
          if (msg._loading) {
            return (
              <div key={i} className="flex justify-start">
                <div className="bg-muted rounded-lg px-4 py-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              </div>
            );
          }

          if (msg.role === "tool") return null; // tool results shown inline on assistant msg

          const isUser = msg.role === "user";
          return (
            <div
              key={i}
              className={`flex ${isUser ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[80%] rounded-lg px-4 py-2 ${
                  isUser ? "bg-primary text-primary-foreground" : "bg-muted"
                }`}
              >
                {msg.content && (
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                )}
                {msg._toolResults && renderToolResults(msg._toolResults)}
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t p-4">
        <div className="flex gap-2">
          <Textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Type a message..."
            className="min-h-[44px] max-h-[120px] resize-none"
            rows={1}
          />
          <Button onClick={handleSend} disabled={loading || !input.trim()}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>
    </TabsContent>
  );
}
