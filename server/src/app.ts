import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { config, features } from "./config.js";
import { openDatabase } from "./db.js";
import { logger } from "./log.js";
import { registerApi } from "./api/routes.js";
import { registerSockets } from "./api/sockets.js";
import { registerRelay } from "./relay/server.js";
import { registerTwilioRoutes } from "./twilio/routes.js";

const log = logger("app");

export async function buildServer() {
  openDatabase();
  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 256 * 1024 });

  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(formbody);
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    reply.header("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
    return payload;
  });

  await registerApi(app);
  await registerSockets(app);
  await registerRelay(app);
  await registerTwilioRoutes(app);

  const webDist = resolve(config.WEB_DIST_DIR);
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      // Hashed build assets never change; the HTML shell must always be revalidated.
      setHeaders: (res, filePath) => {
        res.header("cache-control", /[\\/]assets[\\/]/.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    // Single-page app: unknown page routes serve index.html. Missing files (paths with an
    // extension, such as a stale /assets/*.js) get a real 404 instead of HTML.
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split("?")[0] ?? "";
      const isPage = !/\.[a-z0-9]+$/i.test(path) && !/^\/(api|twilio|ws|relay)(\/|$)/.test(path);
      if (req.method === "GET" && isPage) return reply.header("cache-control", "no-cache").sendFile("index.html");
      return reply.code(404).send({ error: "Not found" });
    });
  } else {
    log.info(`web build not found at ${webDist}; serving API only`);
  }

  app.setErrorHandler((err, _req, reply) => {
    log.error("unhandled request error", err);
    void reply.code((err as { statusCode?: number }).statusCode ?? 500).send({ error: "Something went wrong on our side." });
  });

  return app;
}
