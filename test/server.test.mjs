import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  formatRenderResult,
  getApiReference,
  getSpecsAndPricing,
  submitRenderRequest,
  verifyWebhookSignature,
} from '../dist/index.js';

test('spec tool exposes all documented tiers, concurrency, reported metrics, and caveats', () => {
  const result = getSpecsAndPricing();
  assert.deepEqual(result.plans.map((plan) => plan.name), [
    'Free Sandbox', 'Prototyping Pass', 'Starter', 'Growth', 'Scale',
  ]);
  assert.deepEqual(result.plans.map((plan) => plan.concurrentSlots), [1, 1, 2, 5, 10]);
  assert.equal(result.queue.maxPendingJobsBeyondCapacity, 20);
  assert.equal(result.queue.overflowHttpStatus, 429);
  assert.equal(result.queue.retryAfterSeconds, 5);
  assert.equal(result.reportedCallbackDeliveryMetrics.p50CallbackDeliverySeconds, 5.2);
  assert.match(result.reportedCallbackDeliveryMetrics.qualification, /not independently reproducible/i);
  assert.ok(result.explicitCaveats.length > 0);
  assert.match(getApiReference(), /POST https:\/\/api\.rendofy\.com\/webhook\/render-intake/);
  assert.match(getApiReference(), /GET \/health \(health check only/);
  assert.doesNotMatch(getApiReference(), /GET GET \/health/);
});

test('webhook signature verification accepts valid HMAC and rejects altered body or signature', () => {
  const rawBody = '{"status":"completed","job_id":"job_42"}';
  const secret = 'test-webhook-secret';
  const timestamp = '1797091200';
  const digest = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const header = `t=${timestamp},v1=${digest}`;

  assert.equal(verifyWebhookSignature(rawBody, header, secret), true);
  assert.equal(verifyWebhookSignature(`${rawBody} `, header, secret), false);
  assert.equal(verifyWebhookSignature(rawBody, `t=${timestamp},v1=${'0'.repeat(64)}`, secret), false);
  assert.equal(verifyWebhookSignature(rawBody, 'invalid', secret), false);
});

test('render intake posts canonical JSON envelope and returns HTTP 202 body', async () => {
  let request;
  const result = await submitRenderRequest({
    apiKey: 'test-api-key',
    callbackUrl: 'https://hooks.example.test/rendofy',
    payload: { title: 'Test title' },
    idempotencyKey: 'request-123',
  }, async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ status: 'queued', job_id: 'job_123' }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  assert.equal(request.url, 'https://api.rendofy.com/webhook/render-intake');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers['Idempotency-Key'], 'request-123');
  assert.deepEqual(JSON.parse(request.init.body), {
    api_key: 'test-api-key',
    callback_url: 'https://hooks.example.test/rendofy',
    payload: { title: 'Test title' },
  });
  assert.deepEqual(result.body, { status: 'queued', job_id: 'job_123' });
  assert.equal(formatRenderResult(result).isError, false);
  assert.match(formatRenderResult(result).text, /"job_id": "job_123"/);
});

test('HTTP 429 response includes Retry-After and queue guidance without network calls', async () => {
  let calls = 0;
  const result = await submitRenderRequest({
    apiKey: 'test-api-key',
    callbackUrl: 'https://hooks.example.test/rendofy',
    payload: { title: 'Test title' },
  }, async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: 'queue_full' }), {
      status: 429,
      headers: { 'Retry-After': '5', 'Content-Type': 'application/json' },
    });
  });

  const formatted = formatRenderResult(result);
  assert.equal(calls, 1);
  assert.equal(formatted.isError, true);
  assert.match(formatted.text, /HTTP 429 Too Many Requests/);
  assert.match(formatted.text, /Retry-After: 5/);
  assert.match(formatted.text, /20 pending jobs/);
});
