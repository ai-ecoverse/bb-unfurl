// A local stand-in for the internet: one HTTP server on 127.0.0.1 that
// answers by Host header, so tests fetch `https://blog.example-news.dev/…`
// and never touch the network.
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const SITES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "sites");

export function site(file: string): Buffer {
  return readFileSync(path.join(SITES, file));
}

export type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void;

export interface FixtureServer {
  port: number;
  hits: string[];
  route(hostAndPath: string, handler: Handler): void;
  /** Serve a fixture file at `host/path` with a content type. */
  file(hostAndPath: string, file: string, contentType: string, extra?: { gzip?: boolean; status?: number }): void;
  net: {
    transport: (url: URL) => URL;
    resolve: (hostname: string) => Promise<{ address: string; family: 4 | 6 }[]>;
    allowAddress: (address: string) => boolean;
    allowedPorts: ReadonlySet<number>;
  };
  close(): Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const routes = new Map<string, Handler>();
  const hits: string[] = [];
  const server = http.createServer((request, response) => {
    const host = (request.headers.host ?? "").replace(/:\d+$/, "");
    const key = `${host}${request.url ?? "/"}`;
    hits.push(key);
    const handler = routes.get(key) ?? routes.get(`${host}${(request.url ?? "/").split("?")[0]}`);
    if (handler === undefined) {
      response.writeHead(404, { "content-type": "text/html" });
      response.end("<html><head><title>Not found</title></head></html>");
      return;
    }
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    hits,
    route(hostAndPath, handler) {
      routes.set(hostAndPath, handler);
    },
    file(hostAndPath, file, contentType, extra = {}) {
      routes.set(hostAndPath, (_request, response) => {
        let body = site(file);
        const headers: Record<string, string> = { "content-type": contentType };
        if (extra.gzip) {
          body = zlib.gzipSync(body);
          headers["content-encoding"] = "gzip";
        }
        headers["content-length"] = String(body.length);
        response.writeHead(extra.status ?? 200, headers);
        response.end(body);
      });
    },
    net: {
      // https://host/x is answered by http://host:<port>/x on this server.
      transport: (url) => {
        const local = new URL(url);
        local.protocol = "http:";
        local.port = String(port);
        return local;
      },
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowAddress: () => true,
      allowedPorts: new Set([80, 443, port]),
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
