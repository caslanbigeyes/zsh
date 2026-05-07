import express, { type Request, type Response } from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import httpProxy from "http-proxy";
import type { Socket } from "net";
import type { IncomingMessage } from "http";
import { createTerminal } from "./terminal";
import { runAI } from "./ai";

const TOKEN = "7fcd45c24ce1c8106e3171c153b9255b7248c66006ca0ae05226e666829dad3d";
const PORT = Number(process.env.PORT) || 3001;
// Next.js dev server 地址；若用户 Next.js 跑在别处，可通过 env 覆盖
const NEXT_DEV_TARGET = process.env.NEXT_DEV_TARGET || "http://127.0.0.1:3000";

const app = express();
app.use(cors());
app.use(express.json());

// ------ AI HTTP 接口（鉴权 + 透传 Claude CLI）------
app.post("/api/ai", async (req: Request, res: Response) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return res.status(401).send("Unauthorized");
  }
  const { prompt } = req.body ?? {};
  if (typeof prompt !== "string" || !prompt.trim()) {
    return res.status(400).json({ error: "prompt 必须是非空字符串" });
  }
  try {
    const result = await runAI(prompt);
    res.json({ result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// ------ 反向代理：所有非 /api/* 请求转发给 Next.js dev server ------
// 目的：单一公网入口（cloudflared 只需暴露 PORT），避免 3000/3001 双端口
const proxy = httpProxy.createProxyServer({
  target: NEXT_DEV_TARGET,
  ws: false, // WebSocket upgrade 我们自己接管
  changeOrigin: true,
  xfwd: true,
});

proxy.on("error", (err, _req, res) => {
  console.error("[proxy] HTTP error:", (err as Error).message);
  const r = res as Response;
  if (r && typeof r.writeHead === "function" && !r.headersSent) {
    try {
      r.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      r.end("Bad Gateway: Next.js dev server unreachable\n");
    } catch {
      /* ignore */
    }
  }
});

app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  proxy.web(req, res);
});

const server = app.listen(PORT, () => {
  console.log(`[server] listening on http://0.0.0.0:${PORT}`);
  console.log(`  - 终端 WS:  ws://<host>:${PORT}/ws`);
  console.log(`  - AI HTTP:  POST /api/ai`);
  console.log(`  - 其余请求 -> 反代 ${NEXT_DEV_TARGET}`);
});

// ------ 终端 WebSocket（手动接管 upgrade，路径绑定 /ws）------
const wss = new WebSocketServer({ noServer: true });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const token = url.searchParams.get("token");
  if (token !== TOKEN) {
    ws.close(1008, "Unauthorized");
    return;
  }

  const term = createTerminal((data) => {
    ws.send(JSON.stringify({ type: "output", data }));
  });

  ws.on("message", (msg) => {
    try {
      const { type, data } = JSON.parse(msg.toString());
      if (type === "input") term.write(data);
    } catch {
      /* 忽略畸形 payload */
    }
  });

  ws.on("close", () => {
    try {
      term.kill();
    } catch {
      /* ignore */
    }
  });
});

server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  if (pathname === "/ws") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
    return;
  }
  // 其他 upgrade（Next.js HMR /_next/webpack-hmr 等）走代理
  proxy.ws(req, socket, head);
});

proxy.on("error", (err) => {
  // 二次保险：WS 代理失败时静默关闭，避免 socket 泄漏
  console.error("[proxy] WS error:", (err as Error).message);
});
