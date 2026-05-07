// 后端通信常量与工具：被 TerminalPane / AiPanel 共用
// 架构：server (默认 3001) 同时承担 /ws、/api/ai 与反代 Next.js (3000) —— 单端口入口
// 浏览器始终通过当前页面所在的 host:port 访问后端，无需关心局域网/公网/tunnel 差异
export const TOKEN =
  "7fcd45c24ce1c8106e3171c153b9255b7248c66006ca0ae05226e666829dad3d";

// URL 构建：始终走相对/同源路径
//   - SSR：占位（页面用 dynamic ssr:false，运行时只跑在浏览器）
//   - 浏览器：基于 window.location 拼出 http(s)://host[:port] 与 ws(s)://host[:port]
export function buildServerUrls() {
  if (typeof window === "undefined") {
    return {
      httpBase: "",
      wsBase: "",
    };
  }
  const { protocol, host } = window.location;
  const isHttps = protocol === "https:";
  return {
    httpBase: `${protocol}//${host}`,
    wsBase: `${isHttps ? "wss" : "ws"}://${host}/ws`,
  };
}

export interface AiResponse {
  result?: string;
  error?: string;
}

// 调用后端 /api/ai：复用单一接口
export async function runAi(
  prompt: string,
  signal?: AbortSignal,
): Promise<AiResponse> {
  const { httpBase } = buildServerUrls();
  try {
    const res = await fetch(`${httpBase}/api/ai`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({ prompt }),
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { error: `HTTP ${res.status}${text ? `: ${text}` : ""}` };
    }
    return (await res.json()) as AiResponse;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
