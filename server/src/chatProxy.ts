import type { Request, Response } from "express";
import nodeFetch from "node-fetch";

export default async function chatProxy(req: Request, res: Response) {
  try {
    const { messages, tools, model, apiKey } = req.body;

    if (!apiKey) {
      res.status(400).json({ error: "Missing apiKey" });
      return;
    }

    if (!messages || !Array.isArray(messages)) {
      res.status(400).json({ error: "Missing messages array" });
      return;
    }

    const body: Record<string, unknown> = {
      model: model || "gpt-4o",
      messages,
    };

    if (tools && tools.length > 0) {
      body.tools = tools;
    }

    const response = await nodeFetch(
      "https://api.openai.com/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      },
    );

    const data = await response.json();

    if (!response.ok) {
      res.status(response.status).json(data);
      return;
    }

    res.json(data);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: message });
  }
}
