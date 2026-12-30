import { NextRequest, NextResponse } from 'next/server';
import { sql } from '../../../../lib/db';
import { approvePaymentSchema, isRateSafe } from '../../../../lib/ledger-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PI_API_BASE = 'https://api.minepi.com/v2/payments';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postPiWithRetry(url: string, apiKey: string, body?: unknown): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        return response;
      }

      lastError = new Error(`Upstream status ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    if (attempt < MAX_RETRIES) {
      await sleep(250 * (attempt + 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Upstream request failed');
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json().catch(() => null);
    const parsed = approvePaymentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const data = parsed.data;
    if (!isRateSafe(data.currentRate, data.minAcceptableRate)) {
      return NextResponse.json(
        { error: 'Rate below protection threshold' },
        { status: 409 }
      );
    }

    const apiKey = process.env.PI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json({ error: 'Server Pi key missing' }, { status: 500 });
    }

    const existing = await sql`
      SELECT id, status, idempotency_key
      FROM payment_intents
      WHERE pi_payment_id = ${data.paymentId}
      LIMIT 1
    `;

    if (existing.length > 0) {
      const currentStatus = String(existing[0].status);
      if (currentStatus === 'approved' || currentStatus === 'completed') {
        return NextResponse.json({
          approved: true,
          status: currentStatus,
          idempotent: true,
        });
      }
    }

    const piRes = await postPiWithRetry(
      `${PI_API_BASE}/${encodeURIComponent(data.paymentId)}/approve`,
      apiKey
    );

    if (!piRes.ok) {
      const detail = await piRes.text().catch(() => '');
      return NextResponse.json(
        { error: 'Pi approve failed', detail: detail.slice(0, 200) },
        { status: 502 }
      );
    }

    const users = await sql`
      INSERT INTO users (pi_uid, username)
      VALUES (${data.piUid}, ${data.username})
      ON CONFLICT (pi_uid) DO UPDATE SET username = EXCLUDED.username
      RETURNING id
    `;
    const userId = users[0]?.id;
    if (!userId) {
      return NextResponse.json({ error: 'User upsert failed' }, { status: 500 });
    }

    await sql`
      INSERT INTO payment_intents (
        pi_payment_id, user_id, network, symbol, amount,
        min_acceptable_rate, idempotency_key, status
      )
      VALUES (
        ${data.paymentId}, ${userId}, ${data.network}, ${data.symbol}, ${data.amount},
        ${data.minAcceptableRate}, ${data.idempotencyKey}, 'approved'
      )
      ON CONFLICT (pi_payment_id) DO UPDATE
      SET status = CASE
            WHEN payment_intents.status = 'completed' THEN 'completed'
            ELSE 'approved'
          END,
          updated_at = NOW()
    `;

    return NextResponse.json({ approved: true, status: 'approved' });
  } catch {
    return NextResponse.json({ error: 'Approval error' }, { status: 500 });
  }
}
