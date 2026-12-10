// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off -- the route test drives real HTTP requests so it can set the Host and proxy headers a browser or Tailscale Serve would send, and sets the public-origin env var the route reads.
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BOT_MCP_ENDPOINT_PATH,
  BOT_MCP_OAUTH_CALLBACK_PATH,
  BOT_MCP_THREAD_HEADER,
} from "@t3tools/bot-core/constants";
import * as BotMcpConnectionsService from "@t3tools/bot-core/mcp/connections";
import * as BotRegistryService from "@t3tools/bot-core/registry/BotRegistryService";
import { loadBotMcpMasterSecret } from "@t3tools/bot-core/server/BotPlatformShared";
import { mintBotMcpToken } from "@t3tools/bot-core/mcp/system";
import {
  BotId,
  BotMcpConnectionId,
  BotSignInCardId,
  ThreadId,
  type BotProfile,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import * as NodeHttp from "node:http";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as BotMcpRoute from "./BotMcpRoute.ts";
import * as BotPlatformServer from "./BotPlatformServer.ts";

const CONFIG_PORT = 5733;
const CALLBACK_QUERY = "?code=code-1&state=state-1";

const connectedCard = {
  id: BotSignInCardId.make("card-1"),
  connectionId: BotMcpConnectionId.make("connection-1"),
  botId: null,
  threadId: null,
  serviceName: "Notion",
  providerDomain: "issuer.example.com",
  state: "connected",
  createdAt: "2024-01-01T00:00:00.000Z",
  expiresAt: "2024-01-01T00:10:00.000Z",
  completedAt: "2024-01-01T00:00:01.000Z",
  error: null,
} as const;

interface HttpResponse {
  readonly status: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}

const httpRequest = (input: {
  readonly port: number;
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | undefined;
}): Effect.Effect<HttpResponse> =>
  Effect.promise(
    () =>
      new Promise<HttpResponse>((resolve, reject) => {
        const request = NodeHttp.request(
          {
            host: "127.0.0.1",
            port: input.port,
            method: input.method,
            path: input.path,
            headers: input.headers ?? {},
          },
          (response) => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
              body += chunk;
            });
            response.on("end", () =>
              resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
            );
          },
        );
        request.on("error", reject);
        request.end(input.body);
      }),
  );

const withBotMcpRoute = (
  run: (input: {
    readonly port: number;
    readonly callbackUrls: ReadonlyArray<string>;
  }) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const callbackUrls: Array<string> = [];
    const connections = Layer.mock(BotMcpConnectionsService.BotMcpConnectionsService)({
      finishSignInByCallbackUrl: (callback) =>
        Effect.sync(() => {
          callbackUrls.push(callback.callbackUrl);
          return connectedCard;
        }),
    });
    const config = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.map(ServerConfig.ServerConfig, (service) =>
        ServerConfig.make({ ...service, port: CONFIG_PORT }),
      ),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-mcp-route-" })));
    const mocks = Layer.mergeAll(
      config,
      connections,
      Layer.mock(BotRegistryService.BotRegistryService)({}),
      SecureRandom.layerWebCrypto,
    );
    yield* HttpRouter.serve(BotMcpRoute.layer.pipe(HttpRouter.provideRequest(mocks)), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.build);
    const server = yield* HttpServer.HttpServer;
    const port = Number(new URL(HttpServer.formatAddress(server.address)).port);
    yield* run({ port, callbackUrls });
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));

const withPublicOrigin = <A, E>(
  value: string | undefined,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.T3_BOT_OAUTH_PUBLIC_ORIGIN;
      if (value === undefined) delete process.env.T3_BOT_OAUTH_PUBLIC_ORIGIN;
      else process.env.T3_BOT_OAUTH_PUBLIC_ORIGIN = value;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.T3_BOT_OAUTH_PUBLIC_ORIGIN;
        else process.env.T3_BOT_OAUTH_PUBLIC_ORIGIN = previous;
      }),
  );

const callbackPath = `${BOT_MCP_OAUTH_CALLBACK_PATH}${CALLBACK_QUERY}`;

describe("resolveBotOAuthRedirectUri", () => {
  it("falls back to the loopback listener without a public origin", () => {
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({ port: 3773 }),
      `http://127.0.0.1:3773${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({ port: 3773, publicOrigin: undefined }),
      `http://127.0.0.1:3773${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
  });

  it("uses a normalized HTTPS public origin", () => {
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({
        port: 3773,
        publicOrigin: "https://box.tail123.ts.net",
      }),
      `https://box.tail123.ts.net${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({
        port: 3773,
        publicOrigin: "  HTTPS://Bot.Example.com:8443/  ",
      }),
      `https://bot.example.com:8443${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({
        port: 3773,
        publicOrigin: "http://127.0.0.1:5733",
      }),
      `http://127.0.0.1:5733${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
  });

  it.each([
    "http://bot.example.com",
    "https://bot.example.com/oauth/callback",
    "https://user:secret@bot.example.com",
    "https://bot.example.com?tenant=1",
    "https://bot.example.com#fragment",
    "ftp://bot.example.com",
    "not a url",
    "",
  ])("rejects %s and keeps the loopback callback", (publicOrigin) => {
    assert.strictEqual(
      BotMcpRoute.resolveBotOAuthRedirectUri({ port: 3773, publicOrigin }),
      `http://127.0.0.1:3773${BOT_MCP_OAUTH_CALLBACK_PATH}`,
    );
  });
});

describe("GET /bot/mcp/oauth/callback", () => {
  it.effect("finishes a loopback callback against the loopback listener", () =>
    withBotMcpRoute(({ port, callbackUrls }) =>
      Effect.gen(function* () {
        const response = yield* httpRequest({
          port,
          method: "GET",
          path: callbackPath,
          headers: { host: `127.0.0.1:${CONFIG_PORT}` },
        });
        assert.strictEqual(response.status, 200);
        assert.strictEqual(response.headers["cache-control"], "no-store");
        assert.strictEqual(response.headers["content-security-policy"], "default-src 'none'");
        assert.deepStrictEqual(callbackUrls, [`http://127.0.0.1:${CONFIG_PORT}${callbackPath}`]);
      }),
    ),
  );

  it.effect("accepts a Tailscale Serve callback for a *.ts.net host", () =>
    withBotMcpRoute(({ port, callbackUrls }) =>
      Effect.gen(function* () {
        const response = yield* httpRequest({
          port,
          method: "GET",
          path: callbackPath,
          headers: {
            host: "box.tail123.ts.net:5733",
            "x-forwarded-proto": "https",
            "x-forwarded-host": "box.tail123.ts.net:5733",
          },
        });
        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(callbackUrls, [`https://box.tail123.ts.net:5733${callbackPath}`]);
      }),
    ),
  );

  it.effect("accepts a proxied Tailscale callback that arrives on loopback", () =>
    withBotMcpRoute(({ port, callbackUrls }) =>
      Effect.gen(function* () {
        const response = yield* httpRequest({
          port,
          method: "GET",
          path: callbackPath,
          headers: {
            host: `127.0.0.1:${CONFIG_PORT}`,
            "x-forwarded-proto": "HTTPS, http",
            "x-forwarded-host": "box.tail123.ts.net",
          },
        });
        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(callbackUrls, [`https://box.tail123.ts.net${callbackPath}`]);
      }),
    ),
  );

  it.effect("accepts a callback for the configured public origin", () =>
    withPublicOrigin(
      "https://bots.example.com",
      withBotMcpRoute(({ port, callbackUrls }) =>
        Effect.gen(function* () {
          const response = yield* httpRequest({
            port,
            method: "GET",
            path: callbackPath,
            headers: {
              host: "bots.example.com",
              "x-forwarded-proto": "https",
              "x-forwarded-host": "bots.example.com",
            },
          });
          assert.strictEqual(response.status, 200);
          assert.deepStrictEqual(callbackUrls, [`https://bots.example.com${callbackPath}`]);
        }),
      ),
    ),
  );

  it.effect("rejects untrusted hosts and plain HTTP remote callbacks", () =>
    withPublicOrigin(
      "https://bots.example.com",
      withBotMcpRoute(({ port, callbackUrls }) =>
        Effect.gen(function* () {
          const rejected = [
            {
              host: "evil.example.com",
              "x-forwarded-proto": "https",
              "x-forwarded-host": "evil.example.com",
            },
            { host: "box.tail123.ts.net:5733", "x-forwarded-proto": "http" },
            { host: "evil.example.com" },
            {
              host: "box.tail123.ts.net",
              "x-forwarded-proto": "https",
              "x-forwarded-host": "other.example.com",
            },
            {
              host: `127.0.0.1:${CONFIG_PORT}`,
              "x-forwarded-proto": "https",
              "x-forwarded-host": "evil.example.com",
            },
            { host: "bots.example.com" },
          ];
          for (const headers of rejected) {
            const response = yield* httpRequest({
              port,
              method: "GET",
              path: callbackPath,
              headers,
            });
            assert.strictEqual(response.status, 403, JSON.stringify(headers));
            assert.strictEqual(
              (JSON.parse(response.body) as { error: string }).error,
              "bot_mcp_loopback_only",
            );
            assert.strictEqual(response.headers["cache-control"], "no-store");
          }
          assert.deepStrictEqual(callbackUrls, []);
        }),
      ),
    ),
  );
});

describe("/bot/mcp stays loopback-only", () => {
  it.effect("refuses remote and cross-origin JSON-RPC requests", () =>
    withBotMcpRoute(({ port }) =>
      Effect.gen(function* () {
        const remoteHeaders = {
          host: "box.tail123.ts.net:5733",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "box.tail123.ts.net:5733",
        };
        for (const method of ["POST", "GET", "DELETE"]) {
          const response = yield* httpRequest({
            port,
            method,
            path: BOT_MCP_ENDPOINT_PATH,
            headers: remoteHeaders,
            body: method === "POST" ? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' : undefined,
          });
          assert.strictEqual(response.status, 403, method);
          assert.strictEqual(
            (JSON.parse(response.body) as { error: string }).error,
            "bot_mcp_loopback_only",
          );
        }

        const crossOrigin = yield* httpRequest({
          port,
          method: "POST",
          path: BOT_MCP_ENDPOINT_PATH,
          headers: { host: `127.0.0.1:${CONFIG_PORT}`, origin: "https://evil.example.com" },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        });
        assert.strictEqual(crossOrigin.status, 403);
      }),
    ),
  );

  it.effect("keeps loopback POST parsing and GET/DELETE 405 behaviour", () =>
    withBotMcpRoute(({ port }) =>
      Effect.gen(function* () {
        const loopback = { host: `127.0.0.1:${CONFIG_PORT}` };
        const unparsable = yield* httpRequest({
          port,
          method: "POST",
          path: BOT_MCP_ENDPOINT_PATH,
          headers: loopback,
          body: "not json",
        });
        assert.strictEqual(unparsable.status, 400);
        assert.strictEqual(
          (JSON.parse(unparsable.body) as { error: { code: number } }).error.code,
          -32700,
        );
        for (const method of ["GET", "DELETE"]) {
          const response = yield* httpRequest({
            port,
            method,
            path: BOT_MCP_ENDPOINT_PATH,
            headers: loopback,
          });
          assert.strictEqual(response.status, 405, method);
          assert.strictEqual(response.headers.allow, "POST");
        }
      }),
    ),
  );
});

/**
 * Serves `/bot/mcp` with a live bot platform so the per-session caller-thread header can be
 * exercised end to end: the route must verify the header against the authenticated bot.
 */
const withBotMcpRouteAndPlatform = (
  run: (input: {
    readonly port: number;
    readonly botId: BotId;
    readonly masterSecret: string;
    readonly ticketCalls: Array<string>;
  }) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const botId = BotId.make("bot-route-test");
    const ticketCalls: Array<string> = [];
    const bot = {
      id: botId,
      name: "Route Bot",
      deletedAt: null,
    } as unknown as BotProfile;
    const botPlatform = Layer.mock(BotPlatformServer.BotPlatformServer)({
      resolveBotCallerThread: ({ botId: callerBotId, threadId }) =>
        Effect.succeed(
          callerBotId === botId && threadId === ThreadId.make("thread-ticket-1") ? threadId : null,
        ),
      botMcpRuntime: {
        tickets: {
          create: (input: { readonly callerThreadId?: ThreadId | undefined }) =>
            Effect.sync(() => {
              ticketCalls.push(input.callerThreadId ?? "none");
              return { ticket: { number: 1 } };
            }),
          list: () => Effect.succeed({ tickets: [] }),
          read: () => Effect.succeed({}),
          send: () => Effect.succeed({}),
          update: () => Effect.succeed({}),
        },
      } as unknown as BotPlatformServer.BotPlatformServer["Service"]["botMcpRuntime"],
      t3AppBridge: {} as unknown as BotPlatformServer.BotPlatformServer["Service"]["t3AppBridge"],
      subscribe: Stream.empty,
    });
    // Build the test config once so the route and this test share one state directory.
    const configContext = yield* Layer.build(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-mcp-route-" }),
    );
    const serverConfig = Context.get(configContext, ServerConfig.ServerConfig);
    const config = Layer.succeed(
      ServerConfig.ServerConfig,
      ServerConfig.make({ ...serverConfig, port: CONFIG_PORT }),
    );
    const registry = Layer.mock(BotRegistryService.BotRegistryService)({
      listBots: () => Effect.succeed({ bots: [bot] }),
    });
    const mocks = Layer.mergeAll(
      config,
      Layer.mock(BotMcpConnectionsService.BotMcpConnectionsService)({}),
      registry,
      botPlatform,
      SecureRandom.layerWebCrypto,
    );
    yield* HttpRouter.serve(BotMcpRoute.layer.pipe(HttpRouter.provideRequest(mocks)), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.build);
    const server = yield* HttpServer.HttpServer;
    const port = Number(new URL(HttpServer.formatAddress(server.address)).port);
    const masterSecret = yield* loadBotMcpMasterSecret(serverConfig.stateDir);
    yield* run({ port, botId, masterSecret, ticketCalls });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        NodeHttpServer.layerTest,
        Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto),
      ),
    ),
  );

describe("POST /bot/mcp caller thread header", () => {
  it.effect("binds a verified x-t3-bot-thread-id header to the ticket tool call", () =>
    withBotMcpRouteAndPlatform(({ port, botId, masterSecret, ticketCalls }) =>
      Effect.gen(function* () {
        const response = yield* httpRequest({
          port,
          method: "POST",
          path: BOT_MCP_ENDPOINT_PATH,
          headers: {
            host: `127.0.0.1:${CONFIG_PORT}`,
            authorization: `Bearer ${mintBotMcpToken(masterSecret, botId)}`,
            [BOT_MCP_THREAD_HEADER]: "thread-ticket-1",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "bot_ticket_create", arguments: { title: "From the ticket" } },
          }),
        });
        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(ticketCalls, ["thread-ticket-1"]);
      }),
    ),
  );

  it.effect("rejects a spoofed header naming a thread this bot does not own", () =>
    withBotMcpRouteAndPlatform(({ port, botId, masterSecret, ticketCalls }) =>
      Effect.gen(function* () {
        for (const spoofed of ["thread-main-of-another-bot", "thread-ticket-2"]) {
          const response = yield* httpRequest({
            port,
            method: "POST",
            path: BOT_MCP_ENDPOINT_PATH,
            headers: {
              host: `127.0.0.1:${CONFIG_PORT}`,
              authorization: `Bearer ${mintBotMcpToken(masterSecret, botId)}`,
              [BOT_MCP_THREAD_HEADER]: spoofed,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "bot_ticket_create", arguments: { title: "Spoofed" } },
            }),
          });
          // The call still succeeds, but it carries no caller thread: wakeups fall back to Main
          // instead of being steered into another bot's thread.
          assert.strictEqual(response.status, 200, spoofed);
        }
        assert.deepStrictEqual(ticketCalls, ["none", "none"]);
      }),
    ),
  );

  it.effect("ignores the header when the bearer token is invalid", () =>
    withBotMcpRouteAndPlatform(({ port, ticketCalls }) =>
      Effect.gen(function* () {
        const response = yield* httpRequest({
          port,
          method: "POST",
          path: BOT_MCP_ENDPOINT_PATH,
          headers: {
            host: `127.0.0.1:${CONFIG_PORT}`,
            authorization: "Bearer not-a-real-token",
            [BOT_MCP_THREAD_HEADER]: "thread-ticket-1",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "bot_ticket_create", arguments: { title: "Unauthorized" } },
          }),
        });
        assert.strictEqual(response.status, 401);
        assert.deepStrictEqual(ticketCalls, []);
      }),
    ),
  );
});
