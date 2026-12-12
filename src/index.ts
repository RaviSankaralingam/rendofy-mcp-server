#!/usr/bin/env node
import { createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import specsJson from './generated-specs.json' with { type: 'json' };

type Specs = typeof specsJson;
type JsonObject = Record<string, unknown>;
type IntakeResponse = {
  status: number;
  statusText: string;
  body: unknown;
  retryAfter: string | null;
};

export const specs = specsJson as Specs;

export function getSpecsAndPricing() {
  return {
    plans: specs.plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      priceUsd: plan.priceUsd,
      billingCycle: plan.billingCycle,
      concurrentSlots: plan.concurrentSlots,
      monthlyRenderCap: plan.monthlyRenderCap,
      features: plan.features,
    })),
    queue: {
      maxPendingJobsBeyondCapacity: specs.limitsAndQueue.maxQueuedJobs,
      overflowHttpStatus: specs.limitsAndQueue.overflowHttpStatus,
      retryAfterSeconds: specs.limitsAndQueue.retryAfterSeconds,
      notes: specs.limitsAndQueue.notes,
    },
    reportedCallbackDeliveryMetrics: {
      ...specs.benchmarks.reportedValues,
      qualification: specs.benchmarks.reportedValues.label,
    },
    verifiedCapabilities: specs.capabilitiesAndCaveats.verifiedCapabilities,
    explicitCaveats: specs.capabilitiesAndCaveats.explicitCaveats,
  };
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
): boolean {
  const values = new Map<string, string>();
  for (const part of signatureHeader.split(',')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    values.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }

  const timestamp = values.get('t');
  const signature = values.get('v1');
  if (!timestamp || !/^\d+$/.test(timestamp) || !signature || !/^[a-f\d]{64}$/i.test(signature)) return false;

  const expected = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawBody, 'utf8')
    .digest();
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function responseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export async function submitRenderRequest(
  input: {
    payload: JsonObject;
    callbackUrl: string;
    apiKey: string;
    baseUrl?: string;
    idempotencyKey?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<IntakeResponse> {
  const baseUrl = input.baseUrl ?? process.env.RENDOFY_API_BASE_URL ?? specs.api.baseUrl;
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') {
    throw new Error('RENDOFY_API_BASE_URL must use HTTPS (localhost allowed for tests).');
  }
  const endpointPath = new URL(specs.api.intakeEndpoint.split(' ').at(-1)!, `${specs.api.baseUrl}/`).pathname;
  const endpoint = new URL(endpointPath, base);
  const callback = new URL(input.callbackUrl);
  if (callback.protocol !== 'https:') throw new Error('callback_url must use HTTPS.');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      api_key: input.apiKey,
      callback_url: callback.toString(),
      payload: input.payload,
    }),
  });

  return {
    status: response.status,
    statusText: response.statusText,
    body: responseBody(await response.text()),
    retryAfter: response.headers.get('Retry-After'),
  };
}

export function formatRenderResult(result: IntakeResponse): { text: string; isError: boolean } {
  if (result.status === specs.api.asyncStatusCode) {
    return { text: JSON.stringify(result.body ?? {}, null, 2), isError: false };
  }
  if (result.status === specs.limitsAndQueue.overflowHttpStatus) {
    const retryAfter = result.retryAfter ?? String(specs.limitsAndQueue.retryAfterSeconds);
    return {
      text: [
        `HTTP 429 Too Many Requests. Wait ${retryAfter} seconds (Retry-After: ${retryAfter}) before retrying.`,
        `Queue buffer allows up to ${specs.limitsAndQueue.maxQueuedJobs} pending jobs beyond plan concurrent capacity.`,
        `Response: ${JSON.stringify(result.body)}`,
      ].join('\n'),
      isError: true,
    };
  }
  return {
    text: `Render intake returned HTTP ${result.status} ${result.statusText}. Response: ${JSON.stringify(result.body)}`,
    isError: true,
  };
}

export function getApiReference(): string {
  const api = specs.api;
  const examples = {
    request: { api_key: '$RENDOFY_API_KEY', callback_url: 'https://automation.example.com/rendofy/callback', payload: { quote: 'Render this title card', author: 'Example' } },
    accepted202: { status: 'queued', job_id: 'job_example', queue_position: 1, estimated_completion_ms: 2000 },
    completedCallback: { status: 'completed', job_id: 'job_example', video_url: 'https://example.com/render.mp4' },
    failedCallback: { status: 'failed', job_id: 'job_example', error: 'Render failed' },
  };

  return [
    '# Rendofy API reference',
    '',
    `Canonical render intake: ${api.intakeEndpoint}`,
    `Request JSON fields: ${api.requestFields.join(', ')}. API key belongs in JSON body.`,
    `Accepted response: HTTP ${api.asyncStatusCode} with fields ${api.acceptedResponseFields.join(', ')}. HTTP 202 means queued; callback reports completion or failure.`,
    `Queue: up to ${specs.limitsAndQueue.maxQueuedJobs} pending jobs beyond plan capacity; overflow HTTP ${specs.limitsAndQueue.overflowHttpStatus} with Retry-After: ${specs.limitsAndQueue.retryAfterSeconds}.`,
    `Callback signature: ${api.signatureHeader}, ${api.signatureAlgorithm}, format ${api.callbackSignatureFormat}, signed bytes ${api.callbackSigningInput}. Verify exact raw bytes before JSON parsing.`,
    `Other documented endpoint: ${api.statusEndpoint} (health check only; not render-status polling). No production alias to /v1/renders is verified.`,
    '',
    '```json',
    JSON.stringify(examples, null, 2),
    '```',
  ].join('\n');
}

export function createRendofyMcpServer(fetchImpl: typeof fetch = fetch): McpServer {
  const server = new McpServer({ name: 'rendofy-mcp-server', version: '0.1.0' });

  server.registerTool('rendofy_submit_render', {
    title: 'Submit Rendofy render',
    description: `Submit asynchronous render to ${specs.api.intakeEndpoint}. Requires RENDOFY_API_KEY. HTTP 202 means accepted, not complete.`,
    inputSchema: z.object({
      payload: z.record(z.string(), z.unknown()).describe('Render JSON accepted by your Rendofy account template.'),
      callback_url: z.string().url().optional().describe('HTTPS callback URL; falls back to RENDOFY_CALLBACK_URL.'),
      idempotency_key: z.string().min(1).max(255).optional().describe('Optional documented Idempotency-Key header.'),
      idempotency_note: z.string().max(500).optional().describe('Local note only; not sent to Rendofy.'),
    }),
  }, async ({ payload, callback_url, idempotency_key }) => {
    const apiKey = process.env.RENDOFY_API_KEY;
    if (!apiKey) throw new Error('RENDOFY_API_KEY is required to submit renders.');
    const callbackUrl = callback_url ?? process.env.RENDOFY_CALLBACK_URL;
    if (!callbackUrl) throw new Error('Provide callback_url or set RENDOFY_CALLBACK_URL.');
    const result = await submitRenderRequest({
      payload,
      callbackUrl,
      apiKey,
      ...(process.env.RENDOFY_API_BASE_URL ? { baseUrl: process.env.RENDOFY_API_BASE_URL } : {}),
      ...(idempotency_key ? { idempotencyKey: idempotency_key } : {}),
    }, fetchImpl);
    const formatted = formatRenderResult(result);
    return { content: [{ type: 'text', text: formatted.text }], isError: formatted.isError };
  });

  server.registerTool('rendofy_verify_webhook_signature', {
    title: 'Verify Rendofy webhook signature',
    description: 'Verify Rendofy-Signature HMAC-SHA256 over timestamp + dot + exact raw request body.',
    inputSchema: z.object({
      raw_body: z.string().describe('Exact raw request body text, before JSON parsing.'),
      signature_header: z.string().describe('Rendofy-Signature header, t=<unix-seconds>,v1=<hex-hmac>.'),
      webhook_secret: z.string().min(1).optional().describe('Falls back to RENDOFY_WEBHOOK_SECRET.'),
    }),
  }, async ({ raw_body, signature_header, webhook_secret }) => {
    const secret = webhook_secret ?? process.env.RENDOFY_WEBHOOK_SECRET;
    if (!secret) throw new Error('Provide webhook_secret or set RENDOFY_WEBHOOK_SECRET.');
    const result = { valid: verifyWebhookSignature(raw_body, signature_header, secret), algorithm: 'HMAC-SHA256' as const };
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
  });

  server.registerTool('rendofy_get_specs_and_pricing', {
    title: 'Read Rendofy specs and pricing',
    description: 'Return generated plan prices, concurrent slots, queue limits, reported callback metrics, verified capabilities, and caveats from data/specs.json.',
    inputSchema: z.object({}),
  }, async () => {
    const result = getSpecsAndPricing();
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
  });

  server.registerResource('api-reference', 'rendofy://docs/api-reference', {
    title: 'Rendofy API reference',
    description: 'Complete documented render-intake contract, asynchronous response, callback signature rules, queue guidance, and payload examples.',
    mimeType: 'text/markdown',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: getApiReference() }] }));

  return server;
}

export async function main(): Promise<void> {
  const server = createRendofyMcpServer();
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
