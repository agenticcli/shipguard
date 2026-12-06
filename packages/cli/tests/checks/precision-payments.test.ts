/**
 * Precision (Dec 2026): payment webhook findings. fp-* fired on 0.13.x and must not now; tp-* must keep firing.
 * Webhook checks need the signature verifier in the file or in what it imports (one hop); a checkout route,
 * a DTO or a Nest module is not a webhook.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { payments } from '../../src/checks/payments.js'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['payment_webhook_without_signature_check'],
  report: {},
} as unknown as Policy
const ids = (files: FileInfo[]) => payments.run(files, POLICY).map((f) => f.id)
const sig = (files: FileInfo[]) => payments.run(files, POLICY).filter((f) => f.id === 'payment_webhook_without_signature_check')

const VERIFIED_NEXT = `
import Stripe from 'stripe'
export async function POST(req: Request) {
  const body = await req.text()
  const signature = req.headers.get('stripe-signature')!
  try {
    const event = stripeClient.webhooks.constructEventAsync(body, signature, process.env.WHSEC!)
    switch (event.type) { case 'checkout.session.completed': await upsertOrder(event.id); break }
  } catch (e) { return new Response('bad', { status: 400 }) }
  return new Response('ok')
}`

describe('payments precision: false alarms that must not fire', () => {
  it('fp-001: a checkout route that creates a session is not a webhook', () => {
    const f = file('app/api/stripe/checkout/route.ts', `import Stripe from 'stripe'
export async function POST(req: Request) {
  try { const s = await stripe.checkout.sessions.create({ mode: 'payment' }); return Response.json({ url: s.url }) }
  catch (e) { return new Response('err', { status: 500 }) }
}`)
    expect(sig([f])).toEqual([])
    expect(ids([f])).not.toContain('missing_idempotency')
  })

  it('fp-002/003: DTO and module files are not handlers', () => {
    expect(ids([file('app/api/webhooks/stripe/stripe-webhook.dto.ts', 'export class StripeWebhookDto { type!: string }')])).toEqual([])
    expect(ids([file('src/api/billing/billing.module.ts', "@Module({ controllers: [BillingController] }) export class BillingModule {}")])).toEqual([])
  })

  it('fp-004: a route that re-exports a handler whose target verifies the signature', () => {
    const route = file('app/api/webhooks/stripe/route.ts', `export { POST } from "@/lib/stripe-handler"`)
    const target = file('lib/stripe-handler.ts', VERIFIED_NEXT)
    expect(sig([route, target])).toEqual([])
  })


  it('fp-004c: a handler that calls a verifier imported from a local helper (one hop)', () => {
    const route = file('app/api/webhooks/stripe/route.ts', `import { verifyStripe } from '../../../../lib/verify'
export async function POST(req: Request) { const event = await verifyStripe(req); return Response.json({ ok: event.type }) }`)
    const helper = file('lib/verify.ts', `export async function verifyStripe(req: Request) { return stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.W!) }`)
    expect(sig([route, helper])).toEqual([])
  })

  it('fp-006: svix-style verification', () => {
    const f = file('app/api/webhooks/stripe/route.ts', `import { Webhook } from 'svix'
export async function POST(req: Request) {
  const body = await req.text()
  const wh = new Webhook(process.env.SECRET!)
  const evt = wh.verify(body, { 'svix-signature': req.headers.get('svix-signature')! })
  return Response.json({ type: evt.type })
}`)
    expect(sig([f])).toEqual([])
  })

  it('fp-007: constructEventAsync on a non-`stripe` receiver', () => {
    expect(sig([file('app/api/webhooks/stripe/route.ts', VERIFIED_NEXT)])).toEqual([])
  })

  it('fp-008: Python Webhook.construct_event with a Django-style signature header', () => {
    const f = file('app/api/webhooks.py', `import stripe
def stripe_webhook(request):
    sig = request.META['HTTP_STRIPE_SIGNATURE']
    try:
        event = stripe.Webhook.construct_event(request.body, sig, SECRET)
    except Exception:
        return HttpResponse(status=400)
    ProcessedEvent.objects.get_or_create(event_id=event['id'])
    return HttpResponse(status=200)
`)
    expect(ids([f])).toEqual([])
  })

  it('fp-009/010/012: error handling by try/except, .catch() or a wrapper is accepted', () => {
    const base = (body: string) => file('app/api/payments/route.ts', body)
    expect(ids([file('app/api/payments.py', 'def pay(r):\n    try:\n        charge()\n    except Exception:\n        raise\n')])).not.toContain('missing_error_handling')
    expect(ids([base('export async function POST() { return charge().catch((e) => Response.json({ e }, { status: 500 })) }')])).not.toContain('missing_error_handling')
    expect(ids([base('export const POST = withErrorHandler(async () => Response.json({ ok: 1 }))')])).not.toContain('missing_error_handling')
  })

  it('fp-011: ON CONFLICT / upsert / event id storage counts as idempotency', () => {
    const body = (extra: string) => `${VERIFIED_NEXT.replace('upsertOrder(event.id)', 'noop()')}\n${extra}`
    for (const extra of ['// INSERT ... ON CONFLICT (event_id) DO NOTHING', 'await db.webhookEvents.upsert({})', 'if (alreadyProcessed(evt)) return', 'const eventId = evt.id']) {
      expect(ids([file('app/api/webhooks/stripe/route.ts', body(extra))]), extra).not.toContain('missing_idempotency')
    }
  })
})

describe('payments precision: real flaws that must still fire', () => {
  it('tp-001: an App Router webhook that reads event.type and never verifies', () => {
    const f = file('app/api/webhooks/stripe/route.ts', `export async function POST(req: Request) {
  const event = await req.json()
  if (event.type === 'checkout.session.completed') await fulfil(event.data.object)
  return Response.json({ ok: true })
}`)
    const hit = sig([f])
    expect(hit).toHaveLength(1)
    expect(hit[0].severity).toBe('critical')
    expect(hit[0].blocking).toBe(true)
  })

  it('tp-002: a pages-router default-export handler with no verification', () => {
    const f = file('pages/api/webhooks/stripe.ts', `export default async function handler(req, res) {
  const event = req.body
  if (event.type === 'invoice.paid') await markPaid(event)
  res.status(200).json({ received: true })
}`)
    expect(sig([f])).toHaveLength(1)
  })

  it('tp-003: a path that only says "stripe" but handles events, unverified, still fires', () => {
    const f = file('app/api/stripe/route.ts', `export async function POST(req: Request) {
  const event = await req.json()
  switch (event.type) { case 'payment_intent.succeeded': await grant(event); break }
  return Response.json({})
}`)
    expect(sig([f])).toHaveLength(1)
  })

  it('tp-004: a webhook that reads stripe-signature but never verifies it', () => {
    const f = file('app/api/webhooks/stripe/route.ts', `export async function POST(req: Request) {
  const signature = req.headers.get('stripe-signature')
  const event = JSON.parse(await req.text())
  await handle(event, signature)
  return Response.json({})
}`)
    expect(sig([f])).toHaveLength(1)
  })

  it('tp-005: a re-export whose scanned target does NOT verify still fires', () => {
    const route = file('app/api/webhooks/stripe/route.ts', `export { POST } from "@/lib/stripe-handler"`)
    const target = file('lib/stripe-handler.ts', `export async function POST(req: Request) { const e = await req.json(); await grant(e); return Response.json({}) }`)
    expect(sig([route, target]).map((x) => x.file)).toEqual(['app/api/webhooks/stripe/route.ts'])
  })

  // WP-02 holes (tb-0042): an idiom that sits near the real thing must not count as the real thing.
  it('tp-008: timingSafeEqual that compares a bearer token (no HMAC computed) is not a signature check', () => {
    const f = file('app/api/webhooks/stripe/route.ts', `import { timingSafeEqual } from 'crypto'
export async function POST(req: Request) {
  const token = req.headers.get('authorization') ?? ''
  const unused = req.headers.get('stripe-signature')
  if (!timingSafeEqual(Buffer.from(token), Buffer.from(process.env.HOOK_TOKEN!))) return new Response('no', { status: 401 })
  const event = await req.json()
  await grant(event)
  return Response.json({})
}`)
    expect(sig([f])).toHaveLength(1)
  })

  it('tp-008b: Python compare_digest on a plain token (no hmac.new) is not a signature check', () => {
    const f = file('app/api/webhooks.py', `import secrets
def stripe_webhook(request):
    sig = request.META['HTTP_STRIPE_SIGNATURE']
    if not secrets.compare_digest(request.headers['X-Token'], SHARED):
        return HttpResponse(status=401)
    event = json.loads(request.body)
    return HttpResponse(status=200)
`)
    expect(sig([f])).toHaveLength(1)
  })

  it('fp-013: a hand-written HMAC with timingSafeEqual / compare_digest is still accepted', () => {
    const node = file('app/api/webhooks/stripe/route.ts', `import { createHmac, timingSafeEqual } from 'crypto'
export async function POST(req: Request) {
  const body = await req.text()
  const sig = req.headers.get('stripe-signature')!
  const want = createHmac('sha256', process.env.WHSEC!).update(body).digest()
  if (!timingSafeEqual(want, Buffer.from(sig, 'hex'))) return new Response('bad', { status: 400 })
  return Response.json({})
}`)
    const py = file('app/api/webhooks.py', `import hmac, hashlib
def stripe_webhook(request):
    sig = request.META['HTTP_STRIPE_SIGNATURE']
    want = hmac.new(KEY, request.body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(want, sig):
        return HttpResponse(status=400)
`)
    expect(sig([node])).toEqual([])
    expect(sig([py])).toEqual([])
  })

  it('tp-009: a .catch() that swallows the error (empty handler) is not error handling', () => {
    for (const body of [
      'export async function POST() { await charge().catch(() => {}); return Response.json({}) }',
      'export async function POST() { await charge().catch(function () {}); return Response.json({}) }',
      'export async function POST() { await charge().catch((e) => null); return Response.json({}) }',
    ]) {
      const hit = payments.run([file('app/api/payments/route.ts', body)], POLICY).filter((x) => x.id === 'missing_error_handling')
      expect(hit, body).toHaveLength(1)
    }
  })

  it('tp-010: an upsert or ON CONFLICT that is not about the event id is not duplicate-delivery handling', () => {
    const base = VERIFIED_NEXT.replace('upsertOrder(event.id)', 'noop()')
    for (const extra of ['await prisma.order.upsert({ where: { id: session.id }, update: {}, create: {} })', 'await sql`INSERT INTO orders (id) VALUES (1) ON CONFLICT (id) DO NOTHING`', 'await User.findOneAndUpdate({ email }, { paid: true })']) {
      expect(ids([file('app/api/webhooks/stripe/route.ts', `${base}\n${extra}`)]), extra).toContain('missing_idempotency')
    }
  })

  it('tp-011: a re-export of a file that is not in the scan (--changed) is reported, LOW and not blocking', () => {
    const hit = sig([file('app/api/webhooks/stripe/route.ts', `export { POST } from "@/lib/missing-handler"`)])
    expect(hit).toHaveLength(1)
    expect(hit[0].confidence).toBe('LOW')
    expect(hit[0].blocking).toBe(false)
    expect(hit[0].severity).toBe('medium')
    expect(hit[0].title).toMatch(/re-exports/i)
  })

  it('tp-006: a payment route with no try/catch, wrapper or .catch is still reported (LOW)', () => {
    const f = file('app/api/payments/route.ts', 'export async function POST() { await charge(); return Response.json({}) }')
    const hit = payments.run([f], POLICY).filter((x) => x.id === 'missing_error_handling')
    expect(hit).toHaveLength(1)
    expect(hit[0].severity).toBe('low')
  })

  it('tp-007: a webhook with no event-id storage, upsert or conflict handling is still reported (LOW)', () => {
    const f = file('app/api/webhooks/stripe/route.ts', `export async function POST(req: Request) {
  const body = await req.text()
  try { const event = stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, process.env.W!); await fulfil(event.data.object) } catch (e) { return new Response('x', { status: 400 }) }
  return Response.json({})
}`)
    expect(payments.run([f], POLICY).filter((x) => x.id === 'missing_idempotency')).toHaveLength(1)
  })
})
