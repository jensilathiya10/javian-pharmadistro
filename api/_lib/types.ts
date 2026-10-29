import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The small slice of a request/response that the /api functions use. It is deliberately defined here instead of importing the Vercel package, so the
 * functions run unchanged on Vercel, on the self-host Node process, or in tests, and no extra development dependency is needed.
 */
export type ApiRequest = IncomingMessage & {
  query: Record<string, string | string[] | undefined>;
  body?: unknown;
};
export type ApiResponse = ServerResponse & {
  status(code: number): ApiResponse;
  json(body: unknown): ApiResponse;
  send(body: unknown): ApiResponse;
};
